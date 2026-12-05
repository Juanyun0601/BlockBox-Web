import fs from 'node:fs';
import path from 'node:path';

import { db, now } from '../db.js';
import { badRequest, forbidden, notFound, unauthorized } from '../lib/http.js';
import { enforce } from '../lib/rate-limit.js';
import {
  buildAuthorizeUrl,
  callbackUrl,
  consumeOAuthState,
  createDevice,
  createOAuthState,
  createPkcePair,
  createWebDevice,
  deviceByUserCode,
  deviceStatus,
  enabledProviders,
  exchangeCode,
  failDevice,
  fetchProfile,
  isProviderEnabled,
  listOAuthLinks,
  pickQauthDetailType,
  providerMeta,
  providerStatus,
  requestOrigin,
  resolveOAuthUser,
  safeNext,
  unlinkOAuthProvider,
  WECHAT_IN_APP_DETAILS,
} from '../lib/oauth.js';
import { createSession, destroySession, publicUser, requireUser, sessionCookie } from '../lib/auth.js';

/** QuickAuth 微信支持的三种调用方式 */
const QAUTH_DETAIL_TYPES = ['miniprogram', 'offiaccount', 'oplatform'];

/**
 * 第三方授权链路的流水账。
 *
 * 扫码登录 / 绑定出问题时，用户那边的页面往往只说「没成功」，看不出是
 * 没拿到授权码、回调的 state 对不上，还是「这个第三方账号已经绑了别人」。
 * 这里把关键节点写进 logs/oauth.log（只记结论，不记 code / token 本身），
 * 出问题直接 grep [oauth] 就能定位。
 */
function logOAuth(event, detail = {}) {
  const parts = [`[oauth] ${event}`];
  for (const [key, value] of Object.entries(detail)) {
    if (value === undefined || value === null || value === '') continue;
    parts.push(`${key}=${value}`);
  }
  const line = `${new Date().toISOString()} ${parts.join(' ')}
`;
  try {
    const dir = path.join(process.cwd(), 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, 'oauth.log'), line);
  } catch {
    /* 日志写不进去不影响登录 */
  }
  process.stdout.write(line);
}

/** 302 跳转（OAuth 的起点和回调都要直接改地址，不能回 JSON） */
function redirect(res, location) {
  res.writeHead(302, { location, 'cache-control': 'no-store' });
  res.end();
}

/**
 * 把用户送回登录页并带上可读的错误说明。
 *
 * 绑定失败不能送回登录页：那边发现「已经登录」会立刻再跳走，用户等于什么都
 * 没看到（这也是「点了绑定没反应」的老毛病）。绑定流程直接回原来的页面，
 * 由页面把原因显示出来。
 */
function redirectLoginError(res, message, next = '/', { bind = false } = {}) {
  const text = String(message || '登录失败');
  if (bind) {
    const target = new URL(safeNext(next), 'http://blockbox.local');
    target.searchParams.set('oauth_error', text);
    target.searchParams.set('oauth_bind', '1');
    redirect(res, `${target.pathname}${target.search}${target.hash}`);
    return;
  }
  const query = new URLSearchParams({ oauth_error: text, next: safeNext(next) });
  redirect(res, `/login.html?${query.toString()}`);
}

/** 启动器设备码流程的错误：转到结果页并让启动器轮询到 failed */
function redirectDeviceError(res, message) {
  const query = new URLSearchParams({ status: 'error', message: String(message || '登录失败') });
  redirect(res, `/oauth/done.html?${query.toString()}`);
}

function redirectDeviceSuccess(res, provider, bind = false) {
  const query = new URLSearchParams({ status: 'ok', provider });
  if (bind) query.set('bind', '1');
  redirect(res, `/oauth/done.html?${query.toString()}`);
}

function errorMessage(error) {
  if (error && typeof error.message === 'string' && error.message.trim()) return error.message;
  return '登录失败，请稍后再试';
}

export default function register(router) {
  // 登录页据此显示哪些第三方入口（未配置客户端 ID / Secret 的自动隐藏）
  router.get('/api/auth/oauth/providers', async () => ({
    providers: providerStatus(),
    enabled: enabledProviders().map((item) => item.id),
  }));

  // 启动器发起第三方登录 / 绑定：申请一对设备码，浏览器授权后启动器凭 device_code 取结果。
  // 带 bind=1 时是「绑定」流程：请求必须带上启动器自己的登录态，授权完成后
  // 把第三方账号绑到当前账号（而不是登录 / 建新号），浏览器不用再登录论坛。
  router.post('/api/auth/oauth/device', async (ctx) => {
    enforce(`oauth-device:${ctx.ip}`, 20, 10 * 60 * 1000, '发起登录太频繁');
    const body = await ctx.json();
    const provider = String(body.provider || '').trim().toLowerCase();
    if (!isProviderEnabled(provider)) throw badRequest('这个登录方式暂时不可用', 'oauth_disabled');
    const bind = body.bind === true || body.bind === 1;
    if (bind && !ctx.user) throw unauthorized('登录状态已失效，请重新登录后再试');
    return createDevice(provider, requestOrigin(ctx.req), bind && ctx.user ? ctx.user.id : 0);
  });

  // 启动器「网页登录」：开一个设备码，用户去论坛网页登录（账号密码 / 扫码 / 第三方都行），
  // 网页登录成功后把这张码标成已授权，启动器凭 device_code 取会话。
  router.post('/api/auth/web/device', async (ctx) => {
    enforce(`web-device:${ctx.ip}`, 20, 10 * 60 * 1000, '发起登录太频繁');
    return createWebDevice(requestOrigin(ctx.req));
  });

  // 网页那边登录成功后调这个（带浏览器自己的登录态）：把设备码标成已授权
  router.post('/api/auth/web/device/authorize', async (ctx) => {
    enforce(`web-device-auth:${ctx.ip}`, 30, 10 * 60 * 1000, '操作太频繁');
    const user = requireUser(ctx.user);
    const body = await ctx.json();
    const userCode = String(body.user_code || '').trim().toUpperCase();
    if (!userCode) throw badRequest('缺少登录码', 'missing_user_code');

    const device = db
      .prepare("SELECT * FROM oauth_devices WHERE user_code = ? AND provider = 'web'")
      .get(userCode);
    if (!device || Number(device.expires_at) <= now()) {
      throw badRequest('登录请求已过期，请回到启动器重新发起', 'oauth_device_expired');
    }
    if (device.status !== 'pending') return { ok: true, status: device.status };

    const session = createSession(user.id, { ip: ctx.ip, ua: 'BlockBox Launcher (Web)' });
    const saved = db
      .prepare(
        `UPDATE oauth_devices
            SET status = 'authorized', user_id = ?, session_token = ?, message = ''
          WHERE device_code = ? AND status = 'pending' AND expires_at > ?`,
      )
      .run(user.id, session.token, device.device_code, now());
    if (Number(saved.changes) === 0) {
      destroySession(session.token);
      throw badRequest('登录请求已失效，请回到启动器重新发起', 'oauth_device_expired');
    }
    logOAuth('web-device-authorized', { userId: user.id });
    return { ok: true, status: 'authorized' };
  });

  // 启动器「微信专用码」：二维码被扫、微信那边授权完成后，客户端拿 code + state 来换会话。
  // 和浏览器回调走同一套 state（一次性），区别只是回 JSON 而不是种 Cookie。
  router.post('/api/auth/oauth/session', async (ctx) => {
    enforce(`oauth-session:${ctx.ip}`, 30, 10 * 60 * 1000, '操作太频繁');

    const body = await ctx.json();
    const provider = String(body.provider || '').trim().toLowerCase();
    if (!isProviderEnabled(provider)) throw badRequest('这个登录方式暂时不可用', 'oauth_disabled');
    const code = String(body.code || '').trim();
    const stateToken = String(body.state || '').trim();
    if (!code || !stateToken) throw badRequest('扫码结果不完整，请重新扫码', 'oauth_no_code');

    const state = consumeOAuthState(stateToken, provider);
    if (!state) throw badRequest('这张二维码已经过期，请刷新后重扫', 'oauth_state_invalid');

    let profile;
    try {
      profile = await fetchProfile(provider, code);
    } catch (error) {
      throw badRequest(errorMessage(error), 'oauth_profile_failed');
    }

    const { user } = resolveOAuthUser({
      provider,
      profile,
      bindUserId: state.bind_user_id,
      browserUserId: 0,
    });
    if (!user) throw badRequest('没找到对应的账号', 'oauth_no_user');
    if (user.status === 'banned') throw forbidden('这个方块盒子账号已被封禁，无法登录', 'banned');

    const session = createSession(user.id, { ip: ctx.ip, ua: 'BlockBox Launcher (WeChat QR)' });
    logOAuth('launcher-session', { provider, userId: user.id });
    return { ok: true, token: session.token, user: publicUser(user, { self: true }) };
  });

  // 启动器轮询授权结果（device_code 本身就是密钥，不需要登录态）。
  // 放在 POST 请求体里而不是 URL 上：访问日志默认会记完整 URL，别把登录凭据写进日志。
  const deviceStatusPayload = (deviceCode) => {
    const row = deviceStatus(deviceCode);
    if (!row) throw notFound('登录请求不存在或已过期');
    if (row.status === 'authorized') {
      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id);
      if (!user) return { status: 'failed', message: '账号不存在或已被删除' };
      return {
        status: 'authorized',
        token: row.session_token,
        user: publicUser(user, { self: true }),
      };
    }
    if (row.status === 'pending') {
      return { status: 'pending', expires_in: Math.max(0, Number(row.expires_at) - now()) };
    }
    return { status: row.status, message: row.message || '登录已失效，请重新发起' };
  };
  router.post('/api/auth/oauth/device/status', async (ctx) => {
    const body = await ctx.json();
    return deviceStatusPayload(body.device_code);
  });
  // 保留 GET 版本方便手工排查；启动器统一用上面的 POST，避免凭据进入访问日志
  router.get('/api/auth/oauth/device/status', async (ctx) =>
    deviceStatusPayload(ctx.url.searchParams.get('device_code')),
  );

  // 已登录账号的第三方绑定列表
  router.get('/api/me/oauth', async (ctx) => {
    const user = requireUser(ctx.user);
    return { providers: providerStatus(), links: listOAuthLinks(user.id) };
  });

  router.delete('/api/me/oauth/:provider', async (ctx) => {
    const user = requireUser(ctx.user);
    const links = unlinkOAuthProvider(user.id, ctx.params.provider);
    return { ok: true, links };
  });

  // 浏览器起点：跳到 GitHub / LittleSkin 的授权页
  router.get('/oauth/start/:provider', async (ctx) => {
    const provider = String(ctx.params.provider || '').toLowerCase();
    const next = safeNext(ctx.url.searchParams.get('next') || '/');
    const deviceUserCode = String(ctx.url.searchParams.get('device') || '');
    let device = null;
    // 绑定意图：URL 上带了 bind=1，或者这张设备码本身就是启动器发起的绑定
    let bindIntent = ctx.url.searchParams.get('bind') === '1';

    try {
      if (!isProviderEnabled(provider)) {
        throw badRequest(`还没有配置 ${providerMeta(provider).name} 登录，请联系站点管理员`, 'oauth_disabled');
      }
      if (deviceUserCode) {
        device = deviceByUserCode(deviceUserCode, provider);
        if (!device) throw badRequest('启动器登录请求已过期，请回到启动器重新发起', 'oauth_device_expired');
      }

      // 绑定目标按优先级取：启动器设备码上记录的账号（绑定流程）> 浏览器当前登录的账号。
      // 启动器发起的绑定不用浏览器再登录一次论坛：要绑到谁，发起时就已经定下来了。
      const deviceBindUserId = device ? Number(device.bind_user_id) || 0 : 0;
      const bind = bindIntent || deviceBindUserId > 0;
      bindIntent = bind;
      if (bind && !ctx.user && !deviceBindUserId)
        throw unauthorized('请先登录方块盒子账号再绑定第三方账号');
      logOAuth('start', {
        provider,
        mode: bind ? 'bind' : 'login',
        device: device ? 'yes' : 'no',
        bindUserId: deviceBindUserId || (ctx.user ? ctx.user.id : 0),
      });

      const redirectUri = callbackUrl(ctx.req, provider);
      // 公共客户端（拾木空间）没有密钥，按 PKCE 生成一对校验串：verifier 存进 state，
      // challenge 送进授权页，回来换令牌时再拿 verifier 对账
      const meta = providerMeta(provider);
      const pkce = meta.pkce ? createPkcePair() : { verifier: '', challenge: '' };
      // 微信调用方式允许按场景覆盖：URL 上带了 detail 就用它（比如页面明确要求公众号），
      // 没带照旧用 .env / 默认值（小程序优先）；只认 QuickAuth 支持的三种，别的值忽略
      const detailParam = String(ctx.url.searchParams.get('detail') || '').trim();
      let detailType = QAUTH_DETAIL_TYPES.includes(detailParam) ? detailParam : '';
      // 小程序主体没认证时 QuickAuth 只回一段 JSON、二维码出不来，交给下面的探测换个能用的方式。
      // 微信内置浏览器里也一样优先小程序，但候选只留小程序 / 公众号——开放平台要再扫一次码，
      // 在手机微信里走不通。
      if (meta.kind === 'qauth' && (meta.authType || meta.id) === 'wechat') {
        const inWeChat = /MicroMessenger/i.test(ctx.userAgent || '');
        detailType = await pickQauthDetailType(
          meta,
          detailType,
          inWeChat ? { candidates: WECHAT_IN_APP_DETAILS } : {},
        );
      }
      const state = createOAuthState({
        provider,
        redirectUri,
        nextPath: next,
        deviceCode: device ? device.device_code : '',
        bindUserId: bind ? (deviceBindUserId || (ctx.user ? ctx.user.id : 0)) : 0,
        pkceVerifier: pkce.verifier,
      });
      redirect(ctx.res, buildAuthorizeUrl(provider, state, redirectUri, pkce.challenge, detailType));
    } catch (error) {
      logOAuth('start-failed', {
        provider,
        mode: bindIntent ? 'bind' : 'login',
        error: errorMessage(error),
      });
      if (device) failDevice(device.device_code, errorMessage(error));
      if (device) redirectDeviceError(ctx.res, errorMessage(error));
      else redirectLoginError(ctx.res, errorMessage(error), next, { bind: bindIntent });
    }
  });

  // 服务商回调：换令牌、读资料、找到 / 创建账号、种下会话
  router.get('/oauth/callback/:provider', async (ctx) => {
    const provider = String(ctx.params.provider || '').toLowerCase();
    let state = null;
    let next = '/';

    try {
      state = consumeOAuthState(ctx.url.searchParams.get('state'), provider);
      if (!state) throw badRequest('登录链接已过期或无效，请重新发起', 'oauth_state_invalid');
      next = safeNext(state.next_path || '/');

      const providerError = ctx.url.searchParams.get('error');
      if (providerError) {
        const detail = ctx.url.searchParams.get('error_description') || providerError;
        throw badRequest(`第三方登录未完成：${detail}`, 'oauth_denied');
      }

      const code = ctx.url.searchParams.get('code');
      if (!code) throw badRequest('第三方登录没有返回授权码，请重试', 'oauth_no_code');

      // QuickAuth（微信 / QQ）没有 access_token 这一步：code 直接换用户资料
      const meta = providerMeta(provider);
      let profile;
      if (meta.kind === 'qauth') {
        profile = await fetchProfile(provider, code);
      } else {
        const accessToken = await exchangeCode(
          provider,
          code,
          state.redirect_uri,
          state.pkce_verifier || '',
        );
        profile = await fetchProfile(provider, accessToken);
      }
      logOAuth('callback', {
        provider,
        device: state.device_code ? 'yes' : 'no',
        mode: Number(state.bind_user_id) > 0 ? 'bind' : 'login',
      });
      const { user, created, linked } = resolveOAuthUser({
        provider,
        profile,
        bindUserId: state.bind_user_id,
        browserUserId: ctx.user ? ctx.user.id : 0,
      });

      // 启动器流程单独发一个会话，浏览器退出登录不会把启动器一起踢掉
      logOAuth('resolved', {
        provider,
        userId: user.id,
        created: created ? 'yes' : 'no',
        linked: linked ? 'yes' : 'no',
        mode: Number(state.bind_user_id) > 0 ? 'bind' : 'login',
      });

      if (state.device_code) {
        const launcherSession = createSession(user.id, { ip: ctx.ip, ua: 'BlockBox Launcher' });
        const saved = db
          .prepare(
            `UPDATE oauth_devices
                SET status = 'authorized', user_id = ?, session_token = ?, message = ''
              WHERE device_code = ? AND status = 'pending' AND expires_at > ?`,
          )
          .run(user.id, launcherSession.token, state.device_code, now());
        if (Number(saved.changes) > 0) {
          logOAuth('device-authorized', {
            provider,
            mode: Number(state.bind_user_id) > 0 ? 'bind' : 'login',
          });
          redirectDeviceSuccess(ctx.res, provider, Number(state.bind_user_id) > 0);
          return;
        }
        logOAuth('device-expired', { provider });
        // 设备码已经过期 / 已失效：刚发的启动器会话用不上了，删掉别留垃圾
        destroySession(launcherSession.token);
        redirectDeviceError(ctx.res, '启动器登录请求已过期，请回到启动器重新发起');
        return;
      }

      const browserSession = createSession(user.id, { ip: ctx.ip, ua: ctx.userAgent });
      sessionCookie(ctx.res, browserSession.token, browserSession.expiresAt);

      // 回跳地址可能带 #楼层锚点，用 URL 对象拼参数，避免把 ?oauth_xxx 塞到 # 后面。
      // LOGIN_NEXT_ALLOW 放行的外部地址（皮肤站 / 开发者平台）要保留绝对域名跳回去。
      const absoluteNext = /^https?:\/\//i.test(next);
      const target = new URL(next, absoluteNext ? undefined : 'http://blockbox.local');
      if (created) target.searchParams.set('oauth_created', provider);
      else if (linked) target.searchParams.set('oauth_linked', provider);
      else target.searchParams.set('oauth_login', provider);
      redirect(ctx.res, absoluteNext ? target.toString() : `${target.pathname}${target.search}${target.hash}`);
    } catch (error) {
      const message = errorMessage(error);
      logOAuth('callback-failed', {
        provider,
        mode: state && Number(state.bind_user_id) > 0 ? 'bind' : 'login',
        error: message,
      });
      if (state && state.device_code) {
        failDevice(state.device_code, message);
        redirectDeviceError(ctx.res, message);
        return;
      }
      // 扫码落地页（手机扫电脑上的码）失败时回这儿，别把人丢去登录页：
      // 那边一看没登录就会再触发一次微信授权，用户等于什么都没看到。
      const nextPath = String((state && state.next_path) || next || '');
      if (nextPath.startsWith('/qrlogin.html')) {
        const target = new URL(nextPath, 'http://blockbox.local');
        target.searchParams.set('oauth_error', message);
        redirect(ctx.res, `${target.pathname}${target.search}`);
        return;
      }
      redirectLoginError(ctx.res, message, next, {
        bind: !!state && Number(state.bind_user_id) > 0,
      });
    }
  });
}
