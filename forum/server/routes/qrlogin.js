import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { HttpError, badRequest, forbidden } from '../lib/http.js';
import { enforce } from '../lib/rate-limit.js';
import { bool, text } from '../lib/validate.js';
import { createSession, destroySession, hashSessionToken, publicUser, requireUser, sessionCookie } from '../lib/auth.js';
import {
  buildAuthorizeUrl,
  createOAuthState,
  isProviderEnabled,
  pickQauthDetailType,
  providerMeta,
  requestOrigin,
  safeNext,
  WECHAT_IN_APP_DETAILS,
} from '../lib/oauth.js';
import { config } from '../config.js';

/**
 * 电脑端用手机扫码登录。
 *
 * 票据（ticket）本身就是凭据，和启动器设备码一个道理：所以两个轮询 / 确认接口
 * 都把它放在 POST body 里，不放 URL，免得凭据跟着访问日志留下来。
 * 二维码里的地址只指向静态落地页，手机端扫到的是 ticket，真正的扫码 / 确认走接口。
 */

/** 二维码存活时间（秒）：电脑端最迟要在这之前完成扫码和确认 */
const QR_TICKET_TTL = 180;
/** 过期票据再多留一小时才删：刚过期的轮询还能认出「已过期」，不会突然变成查无此码 */
const QR_TICKET_KEEP = 3600;

/** 电脑端轮询看到的提示（电脑上刷新二维码即可） */
const POLL_EXPIRED = '二维码已过期，请刷新后重新扫码';
/** 手机端看到的提示（这时人就在电脑旁边，直接说回电脑上刷新） */
const PHONE_EXPIRED = '二维码已过期，请在电脑上刷新后重新扫码';

/** 从 QuickAuth / 微信的报错正文里抠出 errcode、errmsg；抠不到就给截断后的原话 */
function describeQauthFailure(body) {
  const text = String(body || '').trim();
  if (!text) return '';
  const errcode = (text.match(/"errcode"\s*:\s*(-?\d+)/i) || [])[1] || '';
  const errmsg = (text.match(/"errmsg"\s*:\s*"([^"]{0,160})"/i) || [])[1] || '';
  const code = (text.match(/"code"\s*:\s*(-?\d+)/i) || [])[1] || '';
  const msg = (text.match(/"msg"\s*:\s*"([^"]{0,160})"/i) || [])[1] || '';
  const parts = [];
  if (errcode) parts.push(`errcode=${errcode}`);
  if (errmsg) parts.push(errmsg);
  if (!errcode && code) parts.push(`code=${code}`);
  if (!errmsg && msg) parts.push(msg);
  if (parts.length) return parts.join(' ');
  // 不是 JSON：网关/服务商回的一句话，别把整页 HTML 塞进日志
  return text.length <= 120 && !text.includes('<') ? text : '';
}

/** 把常见失败翻译成人话，给用户一句能照着做的提示 */
function friendlyWechatUnavailable(raw) {
  const value = String(raw || '');
  if (/85412|personal entity not verified/i.test(value)) return 'QuickAuth 的小程序还没完成主体认证';
  if (/85411/.test(value)) return 'QuickAuth 的小程序未认证，微信不给生成二维码';
  if (/订阅|会员|subscri/i.test(value)) return 'QuickAuth 订阅已到期';
  const code = (value.match(/errcode=(-?\d+)/) || [])[1] || '';
  if (code) return `QuickAuth 返回错误 ${code}`;
  return raw || 'QuickAuth 暂时不可用';
}

/** 32 字节随机串转 base64url，只会出现 [A-Za-z0-9_-]，原样拼进 URL 不用再转义 */
function newTicket() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * 票据格式不合法（空、太短、被人手改过）等同于「没有这张票」：
 * 各接口都按过期处理，客户端只需要认 expired 一个分支，不会冒出额外的 400 分支。
 */
function readTicket(value) {
  try {
    return text(value, { field: '二维码票据', min: 16, max: 128 });
  } catch {
    return '';
  }
}

/** 取一张还活着的票据；不存在 / 已过期都返回 null，措辞交给调用方 */
function liveTicket(ticket) {
  if (!ticket) return null;
  const row = db.prepare('SELECT * FROM qr_login_tickets WHERE ticket = ?').get(ticket);
  if (!row) return null;
  return Number(row.expires_at) > now() ? row : null;
}

/** 剩余有效秒数，客户端拿它画倒计时；过期就停在 0，不给负数 */
const expiresIn = (row) => Math.max(0, Number(row.expires_at) - now());

/** 票据上的账号（扫码的人）；账号被注销后返回 null */
const userRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id) || 0) || null;

export default function register(router) {
  // 电脑端发起：生成票据 + 二维码地址，手机扫这个地址就能把票据带进手机端
  router.post('/api/auth/qr/create', async (ctx) => {
    enforce(`qr-create:${ctx.ip}`, 20, 10 * 60 * 1000, '发起扫码登录太频繁');

    const body = await ctx.json();
    // 设备名只用来在手机上提示「哪台电脑正在登录」，不参与鉴权，所以超长直接截断而不是报错
    const rawDevice = typeof body.device === 'string' ? body.device.slice(0, 80) : '';
    const device = text(rawDevice, { field: '设备名', max: 80, optional: true });

    const timestamp = now();
    // 顺手清掉过期票据，否则这张表会随扫码次数一直变长（留着最近一小时的，方便刚过期还能报「已过期」）
    db.prepare('DELETE FROM qr_login_tickets WHERE expires_at < ?').run(timestamp - QR_TICKET_KEEP);

    const ticket = newTicket();
    db.prepare(
      `INSERT INTO qr_login_tickets (ticket, device, status, ip, ua, created_at, expires_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
    ).run(
      ticket,
      device,
      String(ctx.ip).slice(0, 64),
      String(ctx.userAgent).slice(0, 200),
      timestamp,
      timestamp + QR_TICKET_TTL,
    );

    const origin = requestOrigin(ctx.req).replace(/\/+$/, '');
    return {
      ticket,
      scan_url: `${origin}/qrlogin.html?t=${ticket}`,
      expires_in: QR_TICKET_TTL,
    };
  });

  /**
   * 扫码落地页（手机用微信扫开的那一页）用它判断「这个浏览器登录了没」。
   *
   * 不能直接用 /api/me：那个接口在人机验证门禁里面，微信里扫进来的浏览器没有验证令牌，
   * 一进页面就被 403 human_required 挡掉。页面于是永远以为没登录 —— 微信里点了「允许」、
   * 会话也已经种下，却一直不出现「确认登录这台电脑」，电脑上自然永远登不进去。
   * 扫码相关接口本来就在门禁例外名单里（见 index.js 的 humanGateExempt），这里同理。
   */
  router.get('/api/auth/qr/me', async (ctx) => ({
    user: ctx.user ? publicUser(ctx.user, { self: true }) : null,
  }));

  // 电脑端轮询结果：票据在 body 里（见文件头注释），按状态分支回 200，不用 404
  router.post('/api/auth/qr/status', async (ctx) => {
    enforce(`qr-status:${ctx.ip}`, 120, 60 * 1000, '刷新太频繁');

    const body = await ctx.json();
    const row = liveTicket(readTicket(body.ticket));
    if (!row) return { status: 'expired', message: POLL_EXPIRED };

    // channel=wechat：这张通用码被微信扫过，电脑端要改摆微信专用码
    const channel = String(row.scan_channel || '');

    if (row.status === 'pending') {
      return { status: 'pending', channel, expires_in: expiresIn(row) };
    }

    const scanner = userRow(row.user_id);

    if (row.status === 'scanned') {
      // 扫码的账号中途注销了：这张票已经没人能确认，让电脑端刷新重来
      if (!scanner) return { status: 'expired', message: POLL_EXPIRED };
      return {
        status: 'scanned',
        channel,
        user_name: scanner.display_name || scanner.username,
        expires_in: expiresIn(row),
      };
    }

    if (row.status === 'confirmed') {
      // 确认之后才被封禁 / 注销的账号：令牌不交出去，电脑端据此提示换号登录
      if (!scanner || scanner.status === 'banned') {
        return { status: 'rejected', expires_in: 0, message: '账号不可用' };
      }
      return { status: 'confirmed', token: row.session_token, user: publicUser(scanner, { self: true }) };
    }

    if (row.status === 'rejected') return { status: 'rejected', message: '已在手机上取消登录' };

    return { status: 'expired', message: POLL_EXPIRED };
  });

  // 通用码被微信扫了：只做标记（票据本身不动，随后用方块盒子手机端再扫一次照常能用）。
  // 电脑端轮询到 channel=wechat 就改摆「微信专用码」，手机端则提示扫错了。
  router.post('/api/auth/qr/wechat', async (ctx) => {
    enforce(`qr-wechat:${ctx.ip}`, 30, 10 * 60 * 1000, '操作太频繁');

    const body = await ctx.json();
    const ticket = readTicket(body.ticket);
    const row = liveTicket(ticket);
    if (!row || row.status === 'confirmed' || row.status === 'rejected') {
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }

    db.prepare(`UPDATE qr_login_tickets SET scan_channel = 'wechat' WHERE ticket = ?`).run(ticket);
    return { ok: true, status: 'wechat' };
  });

  // 电脑端要一张「微信专用码」：向 QuickAuth 要一张扫码页，把二维码和 qid 带回去。
  // 扫码授权完成后，桌面端拿 qid 问下面的 wechat-status，拿到回调地址再跳过去登录。
  //
  // 扫码页优先要「小程序方式」：微信扫完直接进 QuickAuth 的授权小程序，点一下「允许」就完事，
  // 不用在浏览器里再点网页按钮。小程序方式要求 QuickAuth 应用主体已认证，没认证时微信会
  // 回 errcode 85412（personal entity not verified）、页面里根本没有码，这时自动退到公众号 /
  // 开放平台那张网页码，登录照常——认证一过就自动改走小程序，不用再动配置。
  router.get('/api/auth/qr/wechat-code', async (ctx) => {
    enforce(`qr-wx-code:${ctx.ip}`, 30, 10 * 60 * 1000, '操作太频繁');

    const provider = 'wechat';
    if (!isProviderEnabled(provider)) {
      throw badRequest('微信登录还没有配置，暂时只能扫码或用其它方式登录', 'oauth_disabled');
    }

    const origin = requestOrigin(ctx.req).replace(/\/+$/, '');
    const redirectUri = `${origin}/oauth/callback/${provider}`;
    // 这次扫码要登录到哪个页面：交给回调那一步带回去
    const state = createOAuthState({
      provider,
      redirectUri,
      nextPath: safeNext(ctx.url.searchParams.get('next') || '/'),
      deviceCode: '',
      bindUserId: 0,
      pkceVerifier: '',
    });

    // 先用探测好的方式（默认小程序），拿不到码再按公众号 → 开放平台 → 不指定 挨个试。
    // 微信内置浏览器里当普通浏览器处理：只用公众号网页授权，不碰小程序。
    const meta = providerMeta(provider);
    const inWeChat = /MicroMessenger/i.test(ctx.userAgent || '');
    const candidates = inWeChat
      ? WECHAT_IN_APP_DETAILS.slice()
      : [await pickQauthDetailType(meta, ''), 'offiaccount', 'oplatform', ''].filter(
          (item, index, list) => list.indexOf(item) === index,
        );

    let html = '';
    let detailType = '';
    let quickAuthError = '';
    for (const candidate of candidates) {
      const authorizeUrl = buildAuthorizeUrl(provider, state, redirectUri, '', candidate);
      try {
        const res = await fetch(authorizeUrl, {
          headers: {
            // 桌面 UA 才会拿到带二维码的扫码页（微信 UA 拿到的是静默授权壳）
            'user-agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
            accept: 'text/html,application/xhtml+xml',
          },
          signal: AbortSignal.timeout(8000),
          redirect: 'follow',
        });
        const body = await res.text();
        if (/id="qid"/i.test(body) && /src="data:image\//i.test(body)) {
          html = body;
          detailType = candidate;
          break;
        }
        // 没出码：把 QuickAuth / 微信的原话记下来（errcode、errmsg），失败时能说清原因
        if (!quickAuthError) quickAuthError = describeQauthFailure(body);
      } catch {
        /* 这一种方式连不上，换下一个 */
      }
    }
    if (!html) {
      if (quickAuthError) {
        console.warn(`[论坛] 微信取码失败：${quickAuthError}（已试 ${candidates.join(' → ')}）`);
      }
      const hint = friendlyWechatUnavailable(quickAuthError);
      throw new HttpError(
        502,
        `微信扫码暂时用不了（${hint}），请用 QQ、GitHub 或账号密码登录`,
        'wechat_unavailable',
      );
    }

    // 页面里是 <input id="qid" value="…">，二维码是 src="data:image/jpg; base64,…"
    const qid = (html.match(/id="qid"[^>]*value="([0-9a-f]{32})"/i) || [])[1] || '';
    const image = html.match(/src="data:(image\/[a-z]+);\s*base64,([A-Za-z0-9+/=\s]+)"/i) || [];
    if (!qid || !image[2]) {
      throw new HttpError(502, '微信扫码页暂时打不开，请稍后再试', 'wechat_unavailable');
    }
    // 取码方式和预期不一致时留一行日志，出问题好查（比如小程序没认证被退回公众号）
    const expected = candidates[0];
    if (detailType !== expected) {
      console.warn(`[论坛] 微信扫码方式 ${expected || '(默认)'} 出不来码，已改用 ${detailType || '(QuickAuth 默认)'}`);
    }

    // 二维码里编的地址就是 QuickAuth 的「扫码后打开」页面：手机上直接跳过去，
    // 就能在微信里点一下「允许」完成授权（页面里一般写死了，保险起见先看能不能抠出来）
    const apiBase = String(
      (config.oauth.qauth && config.oauth.qauth.apiBase) || 'https://api.qauth.cn',
    ).replace(/\/+$/, '');
    const inHtml = (html.match(/https?:\/\/[^"'\s]*\/oauth\/wechat\?qid=[0-9a-f]{32}/i) || [])[0] || '';

    return {
      qid,
      image: `data:${image[1]};base64,${image[2].replace(/\s+/g, '')}`,
      scan_url: inHtml || `${apiBase}/oauth/wechat?qid=${qid}`,
      expires_in: 300,
      // 'miniprogram' 表示这张码扫完会进小程序；客户端不用它也能登，只是方便排查
      detail: detailType || 'offiaccount',
    };
  });

  // 微信专用码扫了没有：透传 QuickAuth 的扫码状态，只把「指向本站的回调」放行
  router.get('/api/auth/qr/wechat-status', async (ctx) => {
    enforce(`qr-wx-state:${ctx.ip}`, 120, 60 * 1000, '刷新太频繁');

    const qid = String(ctx.url.searchParams.get('qid') || '').trim();
    if (!/^[0-9a-f]{32}$/i.test(qid)) throw badRequest('二维码参数不对', 'bad_qid');

    const apiBase = String((config.oauth.qauth && config.oauth.qauth.apiBase) || 'https://api.qauth.cn').replace(/\/+$/, '');
    let payload = null;
    try {
      const res = await fetch(`${apiBase}/oauth/state?qid=${encodeURIComponent(qid)}`, {
        headers: {
          'user-agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36',
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(6000),
      });
      payload = await res.json();
    } catch {
      return { state: 'pending' };   // 网络抖一下当成还没扫，下一轮再问
    }

    const inner = payload && payload.res ? payload.res : {};
    const origin = requestOrigin(ctx.req).replace(/\/+$/, '');
    const redirect = typeof inner.redirect === 'string' ? inner.redirect : '';
    return {
      state: String(inner.state || 'pending'),
      // 只认回跳到本站的地址，避免被人塞站外链接
      redirect: redirect.startsWith(`${origin}/`) ? redirect : '',
    };
  });

  // 手机端扫码：把票据标成 scanned，并记下是谁扫的、从哪扫的；
  // 电脑端靠这一步把二维码翻成「已扫码，请在手机上确认」
  router.post('/api/auth/qr/scan', async (ctx) => {
    const user = requireUser(ctx.user);
    enforce(`qr-scan:${user.id}`, 30, 10 * 60 * 1000, '扫码太频繁');

    const body = await ctx.json();
    const ticket = readTicket(body.ticket);
    const row = liveTicket(ticket);
    // 已确认 / 已拒绝的票都用过了，同一张码不能换第二次登录
    if (!row || row.status === 'confirmed' || row.status === 'rejected') {
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }
    if (Number(row.user_id) && Number(row.user_id) !== Number(user.id)) {
      throw badRequest('这张二维码已经被别的账号扫描', 'qr_taken');
    }
    // 封禁账号不能把电脑端登进去；在这儿挡住，免得等到确认时才发现
    if (user.status === 'banned') throw forbidden('该账号已被封禁，如有疑问请联系管理员', 'banned');

    db.prepare(
      `UPDATE qr_login_tickets
          SET status = 'scanned', user_id = ?, scanned_at = ?, scan_ip = ?, scan_ua = ?
        WHERE ticket = ?`,
    ).run(
      user.id,
      now(),
      String(ctx.ip).slice(0, 64),
      String(ctx.userAgent).slice(0, 200),
      ticket,
    );

    return {
      ok: true,
      ticket,
      device: row.device || '',
      ip: row.ip || '',
      expires_in: expiresIn(row),
      user: publicUser(user, { self: true }),
    };
  });

  // 手机端点确认 / 拒绝：确认时替扫码的账号新建一个会话，令牌存进票据，
  // 由电脑端轮询 status 取走。手机自己不种 Cookie —— 手机上本来就有自己的会话。
  router.post('/api/auth/qr/confirm', async (ctx) => {
    const user = requireUser(ctx.user);
    enforce(`qr-confirm:${user.id}`, 60, 10 * 60 * 1000, '操作太频繁');

    const body = await ctx.json();
    // approve 不传按「同意」处理：手机端点确认时通常不带额外参数
    const approve = bool(body.approve, { field: '确认结果', fallback: true });
    const ticket = readTicket(body.ticket);
    const row = liveTicket(ticket);
    // 只有还等着确认的票、并且不是别人扫的票才允许操作
    if (!row || (row.status !== 'pending' && row.status !== 'scanned')) {
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }
    if (Number(row.user_id) && Number(row.user_id) !== Number(user.id)) {
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }

    const timestamp = now();
    if (!approve) {
      db.prepare(
        `UPDATE qr_login_tickets
            SET status = 'rejected', confirmed_at = ?
          WHERE ticket = ? AND status IN ('pending', 'scanned') AND expires_at > ?`,
      ).run(timestamp, ticket, timestamp);
      return { ok: true, status: 'rejected' };
    }

    const session = createSession(user.id, { ip: row.ip || '', ua: 'BlockBox Launcher (QR)' });
    // 用条件更新兜住「两个人同时点确认 / 刚好过期」：更新不到说明票已经被别的请求用掉了
    const saved = db.prepare(
      `UPDATE qr_login_tickets
          SET status = 'confirmed', user_id = ?, session_token = ?, confirmed_at = ?
        WHERE ticket = ? AND status IN ('pending', 'scanned') AND expires_at > ?`,
    ).run(user.id, session.token, timestamp, ticket, timestamp);
    if (Number(saved.changes) === 0) {
      // 刚建的会话送不出去了，直接删掉，别留一条没人认领的登录态
      destroySession(session.token);
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }

    return { ok: true, status: 'confirmed' };
  });

  // 网页端把确认过的票据换成自己的登录态：扫码确认时服务端已经建好会话，
  // 这里只负责把它种进 Cookie（手机端启动器直接拿走 token，不用这一步）。
  router.post('/api/auth/qr/adopt', async (ctx) => {
    enforce(`qr-adopt:${ctx.ip}`, 30, 10 * 60 * 1000, '操作太频繁');

    const body = await ctx.json();
    const ticket = readTicket(body.ticket);
    const row = liveTicket(ticket);
    if (!row || row.status !== 'confirmed' || !row.session_token) {
      throw badRequest(POLL_EXPIRED, 'qr_expired');
    }

    const user = userRow(row.user_id);
    // 确认之后才被封禁 / 注销的账号：令牌不交出去
    if (!user || user.status === 'banned') {
      throw badRequest('这个账号现在不能登录', 'banned');
    }

    const session = db
      .prepare('SELECT expires_at FROM sessions WHERE token = ?')
      .get(hashSessionToken(row.session_token));
    if (!session || Number(session.expires_at) <= now()) {
      throw badRequest(POLL_EXPIRED, 'qr_expired');
    }

    // 一次性：换走之后把令牌从票据上抹掉，同一张二维码不能再登第二次
    db.prepare(`UPDATE qr_login_tickets SET session_token = '' WHERE ticket = ?`).run(ticket);
    sessionCookie(ctx.res, row.session_token, session.expires_at);
    return { ok: true, user: publicUser(user, { self: true }) };
  });
}
