import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { config, ROOT_DIR } from './config.js';
import { db, purgeExpiredDevAuth, purgeExpiredOAuth, purgeExpiredSessions, now } from './db.js';
import { purgeExpiredEmailCodes } from './lib/email-code.js';
import {
  HttpError,
  applySecurityHeaders,
  checkOrigin,
  clientIp,
  isSafeMethod,
  notFound,
  parseCookies,
  readJsonBody,
  sendJson,
  serveFile,
} from './lib/http.js';
import { SESSION_COOKIE, hashPassword, sessionCookie, userFromToken } from './lib/auth.js';
import { purgeOldVisits, recordVisit } from './lib/visits.js';
import { settleDueQuestions } from './lib/questions.js';
import { cdnBase, rewritePageHtml } from './lib/cdn.js';
import registerAuth from './routes/auth.js';
import registerBoards from './routes/boards-threads.js';
import registerUsers from './routes/users.js';
import registerSearch from './routes/search.js';
import registerAdmin from './routes/admin.js';
import registerCommunity from './routes/community.js';
import registerFriends from './routes/friends.js';
import registerSupport from './routes/support.js';
import registerFeedback from './routes/feedback.js';
import registerMail from './routes/mail.js';
import registerContentTranslations from './routes/content-translations.js';
import registerQuiz from './routes/quiz.js';
import registerLobby from './routes/lobby.js';
import registerPlayerStats from './routes/player-stats.js';
import registerPlaytime from './routes/playtime.js';
import registerGroups from './routes/groups.js';
import registerHuman from './routes/human.js';
import registerReleases from './routes/releases.js';
import registerNotice from './routes/notice.js';
import registerSurveys from './routes/surveys.js';
import registerPoints from './routes/points.js';
import registerMedals from './routes/medals.js';
import registerActivity from './routes/activity.js';
import registerPay from './routes/pay.js';
import registerComments from './routes/comments.js';
import registerClaims from './routes/claims.js';
import registerCollections from './routes/collections.js';
import registerOAuth from './routes/oauth.js';
import registerQrLogin from './routes/qrlogin.js';
import registerDev from './routes/dev.js';
import registerAppDiagnostics from './routes/app-diagnostics.js';
import registerServerAdmin from './routes/server-admin.js';
import { isVerified } from './lib/human-check.js';
import { isCrawlerUA } from './lib/crawler.js';
import { renderCrawlerPage, renderSitemapXml } from './lib/ssr.js';
import { initAnnouncements, syncAnnouncementFile } from './lib/announcements.js';
import { ensureActivityAnnouncement } from './lib/activity.js';
import { handleReleaseFileRequest, initReleases } from './lib/releases.js';
import { ensureAllSupportFriends, supportUserId } from './lib/support.js';
import { ensureAllOfficialGroupMembers } from './lib/official-group.js';
import { settleRecentDays } from './lib/creator-pool.js';
import { ensureOfficialDevPlatformApp } from './lib/dev.js';
import { startMailInboxPolling } from './lib/mail-inbox.js';
import { startSmtpInbound } from './lib/smtp-in.js';
import { startMembershipReminderTimer } from './lib/member-reminder.js';

const VERSION = '0.1.0';

// ---------------------------------------------------------------- 路由表

function createRouter() {
  const routes = [];

  const add = (method, pattern, handler) => {
    const keys = [];
    const source = pattern.replace(/\/:([A-Za-z0-9_]+)/g, (_, key) => {
      keys.push(key);
      return '/([^/]+)';
    });
    routes.push({ method, regex: new RegExp(`^${source}$`), keys, handler });
  };

  const router = {
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    put: (pattern, handler) => add('PUT', pattern, handler),
    patch: (pattern, handler) => add('PATCH', pattern, handler),
    delete: (pattern, handler) => add('DELETE', pattern, handler),
    match(method, pathname) {
      for (const route of routes) {
        if (route.method !== method) continue;
        const found = route.regex.exec(pathname);
        if (!found) continue;
        const params = Object.create(null);
        try {
          route.keys.forEach((key, index) => {
            params[key] = decodeURIComponent(found[index + 1]);
          });
        } catch {
          throw new HttpError(400, '请求地址不正确', 'bad_request');
        }
        return { handler: route.handler, params };
      }
      return null;
    },
  };
  return router;
}

const router = createRouter();
for (const register of [registerAuth, registerBoards, registerUsers, registerSearch, registerAdmin, registerCommunity, registerFriends, registerGroups, registerSupport, registerFeedback, registerMail, registerContentTranslations, registerQuiz, registerLobby, registerPlayerStats, registerPlaytime, registerHuman, registerReleases, registerNotice, registerSurveys, registerPoints, registerMedals, registerActivity, registerPay, registerComments, registerClaims, registerCollections, registerOAuth, registerQrLogin, registerDev, registerAppDiagnostics, registerServerAdmin]) {
  register(router);
}

// ---------------------------------------------------------------- 工具

/** 首次启动且配置了引导管理员时创建它 */
function bootstrapAdmin() {
  const admins = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;
  if (admins > 0) return;
  const { adminBootstrapUser: name, adminBootstrapPass: pass } = config;
  if (!name || !pass) {
    // 官方客服不算真实用户，不参与「第一个注册的人当管理员」的判断
    const total = db.prepare('SELECT COUNT(*) AS n FROM users WHERE id != ?').get(supportUserId()).n;
    if (total === 0) {
      console.log('[论坛] 还没有任何用户：第一个注册的账号会自动成为管理员。');
    }
    return;
  }
  const timestamp = now();
  db.prepare(
    `INSERT INTO users (username, display_name, pass_hash, role, created_at, last_seen_at)
     VALUES (?, ?, ?, 'admin', ?, ?)`,
  ).run(name, name, hashPassword(pass), timestamp, timestamp);
  console.log(`[论坛] 已创建引导管理员：${name}`);
}

function logRequest(req, res, startedAt) {
  if (!config.logRequests) return;
  const ms = Date.now() - startedAt;
  const status = res.statusCode;
  console.log(`${status} ${req.method} ${req.url} ${ms}ms`);
}

/** 人机验证门禁的例外：验证接口本身、健康检查、版本发布下发（官网与启动器要用） */
function humanGateExempt(pathname) {
  return (
    pathname.startsWith('/api/human/') ||
    pathname === '/api/health' ||
    pathname.startsWith('/api/app/') ||
    // 人数统计是启动器 / 官网定时上报和拉趋势用的公开接口，不带登录态，也不该被滑块拦住
    pathname.startsWith('/api/player-stats/') ||
    // 支付方回调来自服务器而不是浏览器，过不了滑块，只能靠签名把关
    pathname === '/api/pay/notify' ||
    // 第三方登录：登录页和启动器要先拿到可选方式、设备码，授权回调也不能被滑块拦住
    pathname.startsWith('/api/auth/oauth/') ||
    // 手机扫码登录：发生在电脑端登录之前，电脑还没有任何验证态，过不了滑块，
    // 只能等手机确认后再由服务端下发会话；票据本身 3 分钟就过期，不进 URL 也不进日志
    pathname.startsWith('/api/auth/qr/') ||
    // 开发者平台：第三方服务器拿授权码换令牌、读资料、撤销、调能力接口，过不了滑块。
    // 控制台接口与授权页仍走滑块，只有下面这几个给服务器 / SDK 用的口子放行。
    pathname === '/api/dev/oauth/token' ||
    pathname === '/api/dev/oauth/userinfo' ||
    pathname === '/api/dev/oauth/revoke' ||
    pathname.startsWith('/api/dev/v1/') ||
    // 注册页要先知道「要不要邮箱验证」才能画表单，这个接口只读、没有副作用
    pathname === '/api/auth/register/policy' ||
    // 资源文件直下：下载线程不带登录态 / 人机令牌，服务端计数后 302 到公开文件
    (pathname.startsWith('/api/forum-resources/versions/') && pathname.endsWith('/file'))
  );
}

/** 把 /a/b?x=1 收成只允许站内相对路径，防止验证页把人送去站外 */
function safeNext(target) {
  const value = String(target || '');
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('\\')) return '/';
  if (value.startsWith('/verify.html')) return '/';
  return value;
}

function resolveCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return;
  const normalized = String(origin).replace(/\/+$/, '');
  const allowed =
    config.allowedOrigins.includes(normalized) ||
    (config.publicOrigin && normalized === config.publicOrigin) ||
    normalized.endsWith(`//${req.headers.host}`);
  if (!allowed) return;
  res.setHeader('access-control-allow-origin', normalized);
  res.setHeader('access-control-allow-credentials', 'true');
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type');
}

// ---------------------------------------------------------------- 主处理

async function handle(req, res) {
  const startedAt = Date.now();
  res.on('finish', () => logRequest(req, res, startedAt));

  // 每个请求一个 CSP nonce：发 HTML 时补到内联脚本上（见 cdn.js）
  const nonce = crypto.randomBytes(16).toString('base64');
  applySecurityHeaders(res, { nonce });
  resolveCors(req, res);

  // 超长地址直接拒掉，不解析也不写日志，免得被拿来刷磁盘 / 占内存
  if (!req.url || req.url.length > 4096) {
    sendJson(res, 414, { error: '请求地址太长了', code: 'uri_too_long' });
    return;
  }
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { error: '请求地址不正确', code: 'bad_request' });
    return;
  }
  const pathname = url.pathname;
  const ip = clientIp(req);
  const cookies = parseCookies(req.headers.cookie);
  const token = cookies[SESSION_COOKIE] || '';
  const user = userFromToken(token);

  // 老的论坛会话之前只有主机级 Cookie；启用父域后，页面请求时顺手补一个父域 Cookie，
  // 这样已经在论坛登录的用户打开皮肤站也能直接是登录状态，不用再登一次。
  if (user && config.cookieDomain && !res.getHeader('set-cookie')
      && (pathname === '/' || pathname.endsWith('.html') || pathname === '/api/me')) {
    sessionCookie(res, token, user.expires_at);
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === '/api/health') {
    sendJson(res, 200, { ok: true, service: 'blockbox-forum', version: VERSION, time: now() });
    return;
  }

  // 第三方登录的起点 / 回调不是 JSON 接口：直接 302 去服务商或回站内，
  // 所以和 /api/ 共用路由表，但跳过 JSON 响应和人机验证门禁。
  const isApiRequest = pathname.startsWith('/api/');
  const isOAuthPage =
    pathname.startsWith('/oauth/start/') || pathname.startsWith('/oauth/callback/');

  if (isApiRequest || isOAuthPage) {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const matched = router.match(method, pathname);
    if (!matched) throw notFound(isApiRequest ? '接口不存在' : '页面不存在');

    if (!isSafeMethod(method) && !checkOrigin(req.headers)) {
      throw new HttpError(403, '请求来源不被允许', 'bad_origin');
    }

    // 人机验证门禁：没过验证之前，除了验证接口一律不放行。
    // 客户端看到 human_required 就该去弹滑块，过了之后把令牌带上重发。
    if (isApiRequest && !humanGateExempt(pathname) && !isVerified(cookies, req.headers)) {
      throw new HttpError(403, '请先完成人机验证', 'human_required');
    }

    let cachedBody;
    const ctx = {
      req,
      res,
      url,
      params: matched.params,
      user,
      token,
      cookies,
      ip,
      userAgent: String(req.headers['user-agent'] || ''),
      async json() {
        if (cachedBody !== undefined) return cachedBody;
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (type && type !== 'application/json') {
          throw new HttpError(415, '请求内容必须是 application/json', 'unsupported_media_type');
        }
        cachedBody = await readJsonBody(req);
        return cachedBody;
      },
    };

    const payload = await matched.handler(ctx);
    if (res.writableEnded) return;
    if (isOAuthPage) return;
    sendJson(res, 200, payload ?? { ok: true });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') throw notFound('页面不存在');

  // 版本安装包：/releases/files/<版本>/<文件名>，公开直链（官网一键下载、启动器应用内更新）。
  // 带下载令牌或已过人机验证才放行；浏览器没验证会先被引去滑块页，过完回跳继续下载。
  if (pathname.startsWith('/releases/files/')) {
    const parts = pathname.slice('/releases/files/'.length).split('/').map((part) => decodeURIComponent(part));
    if (parts.length === 2 && (await handleReleaseFileRequest(res, { version: parts[0], filename: parts[1], cookies, headers: req.headers, searchParams: url.searchParams }))) {
      return;
    }
    res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    res.end('文件不存在');
    return;
  }

  if (pathname.startsWith('/uploads/')) {
    const relative = pathname.slice('/uploads'.length);
    // safeUploads：只给图片按原类型显示；其它上传文件（聊天附件 / 资料 / 日志…）
    // 一律当二进制附件下载 + CSP sandbox，上传的 .html / .svg 没法在论坛域名下执行
    const uploadOptions = { immutable: true, publicResource: true, safeUploads: true };
    if (await serveFile(res, config.uploadDir, relative, uploadOptions)) return;
    // 缩略图缺失时（比如老图或没装 sharp 的 JPEG）退回原图，不报 404
    if (pathname.startsWith('/uploads/thumbs/')) {
      const original = `/${path.basename(pathname)}`;
      if (await serveFile(res, config.uploadDir, original, uploadOptions)) return;
    }
    throw notFound('文件不存在');
  }

  // 论坛自己的 sitemap.xml：谁来都给（robots.txt 登记过，站长平台也会直接来拉）
  if (pathname === '/sitemap.xml') {
    res.writeHead(200, {
      'content-type': 'application/xml; charset=utf-8',
      'cache-control': 'public, max-age=600',
    });
    res.end(renderSitemapXml());
    return;
  }

  // 搜索引擎与链接预览机器人：直接回服务端渲染的只读页（ssr.js），不进滑块门禁。
  // robots.txt 只放行了首页 / 板块 / 帖子这三个只读地址，后台、发帖、账号等
  // 路径仍然照旧被引去验证页，不会因为识别出爬虫就多放行任何东西。
  if (isCrawlerUA(req.headers['user-agent'])) {
    const rendered = renderCrawlerPage(pathname, url.searchParams);
    if (rendered) {
      const body = rendered.type.startsWith('text/html') ? rewritePageHtml(rendered.body, nonce) : rendered.body;
      res.writeHead(rendered.status, {
        'content-type': rendered.type,
        'cache-control': 'public, max-age=300',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
      return;
    }
  }

  // 人机验证：页面先过验证再给看，静态资源不拦，免得验证页自己也打不开
  // （robots.txt 也不拦：搜索引擎要先读它才知道论坛哪些页面能抓）
  if (
    config.humanCheck.enabled &&
    !pathname.startsWith('/assets/') &&
    // 开发者平台的样式 / 脚本同样不能拦，否则验证前的 302 会把 JS 当成 HTML 发出去
    !pathname.startsWith('/dev/assets/') &&
    !pathname.startsWith('/oauth/') &&
    pathname !== '/verify.html' &&
    pathname !== '/robots.txt' &&
    // 扫码登录落地页：手机用系统相机扫完会直接开这个页面看提示，
    // 它本身只是一段静态说明、不读任何数据，没必要先拦一道滑块
    pathname !== '/qrlogin.html' &&
    !isVerified(cookies, req.headers)
  ) {
    // 带上 ?lang=：从外文分享链接进来的访客，验证页也要保持同一语言
    const lang = url.searchParams.get('lang') || '';
    const langQuery = lang ? `&lang=${encodeURIComponent(lang)}` : '';
    res.writeHead(302, {
      location: `/verify.html?next=${encodeURIComponent(safeNext(pathname + url.search))}${langQuery}`,
      'cache-control': 'no-store',
    });
    res.end();
    return;
  }

  const immutable = pathname.startsWith('/assets/');
  if (
    await serveFile(res, config.webDir, pathname, {
      immutable,
      publicResource: immutable,
      rewrite: (html) => rewritePageHtml(html, nonce),
    })
  ) {
    // 只有正常打开的页面才计入访问量（静态资源、404 都不算）
    if (!immutable) {
      recordVisit({
        path: pathname,
        ip,
        userAgent: String(req.headers['user-agent'] || ''),
        userId: user ? user.id : 0,
        ref: String(req.headers.referer || ''),
      });
    }
    return;
  }

  // 页面找不到：给一个 404 页面，而不是纯文本
  const notFoundPage = path.join(config.webDir, '404.html');
  if (fs.existsSync(notFoundPage)) {
    const html = rewritePageHtml(await fs.promises.readFile(notFoundPage, 'utf8'), nonce);
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return;
  }
  throw notFound('页面不存在');
}

// ---------------------------------------------------------------- 启动

export function createServer() {
  // 超时 / 头部大小 / 单连接请求数都在这一层兜住：慢速攻击（Slowloris）连不满整包
  // 头，到点就被断开；请求头最大 16 KB，压缩炸弹式的超大 Cookie / 头放不进来。
  return http.createServer(
    {
      maxHeaderSize: 16 * 1024,
      headersTimeout: 20_000,
      requestTimeout: 600_000,
      keepAliveTimeout: 5_000,
      maxRequestsPerSocket: 1000,
    },
    (req, res) => {
      handle(req, res).catch((error) => {
        if (res.writableEnded) return;
        if (error instanceof HttpError) {
          // 少数接口会带附加字段（如开发者平台的 capability_required 要带 capability），
          // 统一放在 error.extra 里，这里一并写进 JSON，不改变原有 {error, code} 形状
          const extra = error.extra && typeof error.extra === 'object' ? error.extra : null;
          sendJson(res, error.status, { error: error.message, code: error.code, ...(extra || {}) });
          return;
        }
        console.error('[论坛] 未处理的错误：', error);
        sendJson(res, 500, { error: '服务器开小差了，请稍后再试', code: 'internal_error' });
      });
    },
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(ROOT_DIR, 'server', 'index.js');

if (isMain) {
  bootstrapAdmin();
  // 官方客服账号 + 给所有老玩家补上「默认好友」关系
  ensureAllSupportFriends();
  // 官方全用户群 + 给所有老玩家补上成员关系（依赖官方客服账号已存在）
  ensureAllOfficialGroupMembers();
  // 统一登录：确保「方块盒子开发者平台」trusted 应用存在（幂等，首次启动自动登记）
  try {
    const official = ensureOfficialDevPlatformApp();
    if (official) {
      console.log(
        `[论坛] 开发者平台官方应用${official.created ? '已创建' : '已就绪'}：client_id=${official.app.client_id}`,
      );
    } else {
      console.log('[论坛] 开发者平台官方应用待创建：还没有任何用户，注册出第一个账号后重启即会补上');
    }
  } catch (error) {
    console.error('[论坛] 开发者平台官方应用初始化失败（不影响论坛启动）：', error.message);
  }
  initAnnouncements();
  // 活动上线时自动往首页公告栏补一条通知（只补一次，运营删掉后不会反复出现）
  if (ensureActivityAnnouncement()) syncAnnouncementFile();
  initReleases();
  // 邮件收件：配了 IMAP 才开始定时收信，没配就只保留后台已有的邮件
  startMailInboxPolling();
  // 服务器直接收信：SMTP_IN_ENABLED=1 时按 MX 记录监听 25 端口收 support@ 的邮件
  startSmtpInbound();
  // 会员到期提醒：到期前 3 天（可配置）发站内信 + 邮件，开机补跑一轮，之后每 6 小时扫一次
  startMembershipReminderTimer();
  purgeExpiredSessions();
  purgeOldVisits();
  purgeExpiredEmailCodes();
  purgeExpiredOAuth();
  purgeExpiredDevAuth();
  // 启动时先补一轮「到期未采纳」的有奖问答：停机期间到期的也照常结算，不会一直挂着
  settleDueQuestions();
  // 创作者流量池：把停机期间漏掉的最近几天补结算（已结算的日期不会重复发）
  try {
    const settled = settleRecentDays(7);
    if (settled.length > 0) {
      for (const item of settled) {
        console.log(`[创作池] 已补结算 ${item.day}：¥${(item.pool_cents / 100).toFixed(2)} → ${item.creators} 位作者`);
      }
    }
  } catch (error) {
    console.error('[创作池] 启动补结算失败：', error.message);
  }

  const server = createServer();
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`[论坛] 端口 ${config.port} 已被占用：可能已经开着一个了，或换个 PORT 再试。`);
    } else if (error.code === 'EACCES') {
      console.error(`[论坛] 没有权限监听 ${config.port} 端口（1024 以下需要管理员权限）。`);
    } else {
      console.error('[论坛] 启动失败：', error);
    }
    process.exit(1);
  });

  server.listen(config.port, config.host, () => {
    const shown = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
    console.log(`[论坛] 已启动：http://${shown}:${config.port}`);
    console.log(`[论坛] 数据库：${config.dbPath}`);
    console.log(`[论坛] 页面目录：${config.webDir}`);
    if (cdnBase) {
      console.log(`[论坛] 公开资源走 CDN：${cdnBase}（/assets/ 与 /uploads/）`);
    } else if (process.env.CDN_BASE) {
      console.warn('[论坛] CDN_BASE 填得不对：只写 https://域名[:端口]，不能带路径，已忽略');
    }
  });

  const timer = setInterval(() => {
    purgeExpiredSessions();
    purgeOldVisits();
    purgeExpiredEmailCodes();
    purgeExpiredOAuth();
    purgeExpiredDevAuth();
  }, 6 * 60 * 60 * 1000);
  timer.unref();

  // 有奖问答：10 分钟扫一次「到 30 天还没采纳」的，按点赞最多的回答自动发赏金
  const questionTimer = setInterval(() => {
    try {
      settleDueQuestions();
    } catch (error) {
      console.error('[论坛] 有奖问答自动结算任务出错：', error.message);
    }
  }, 10 * 60 * 1000);
  questionTimer.unref();

  // 创作者流量池：每小时检查一次「昨天还没结算的」，结算过就跳过；
  // 用「按天去重」而不是死等到 00:10，服务器重启 / 时区抖动都不会漏发或重发。
  const poolTimer = setInterval(() => {
    try {
      const settled = settleRecentDays(7);
      for (const item of settled) {
        console.log(
          `[创作池] 已结算 ${item.day}：¥${(item.pool_cents / 100).toFixed(2)} → ${item.creators} 位作者`,
        );
      }
    } catch (error) {
      console.error('[创作池] 定时结算出错：', error.message);
    }
  }, 60 * 60 * 1000);
  poolTimer.unref();

  const shutdown = (signal) => {
    console.log(`[论坛] 收到 ${signal}，正在退出…`);
    server.close(() => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
