import crypto from 'node:crypto';
import { config } from '../config.js';
import { db, ensureProfile, forumOAuthInfo, now, sha256Hex } from '../db.js';
import { serializeCookie } from './http.js';
import { safeNext } from './next.js';

/**
 * 论坛 OAuth 登录（统一登录设计 §3）：
 *   本站 /oauth/forum/start → 论坛 /dev/authorize.html（授权码 + PKCE）
 *   → 论坛回调本站 /oauth/forum/callback → 换 token → userinfo → 建皮肤站会话
 *
 * 不依赖两个子域共享 Cookie；论坛不可用 / 未启用时由 auth.loginUrl 回退旧登录页。
 */

const randomToken = (bytes) => crypto.randomBytes(bytes).toString('base64url');

/** 常量时间比较 state，避免通过响应耗时推测绑定 Cookie */
function sameState(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (!left.length || left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

/**
 * 防登录 CSRF：state 除了存库外，还下发一个只属于当前浏览器的 HttpOnly Cookie。
 * 回调时必须 query state === 这个 Cookie，攻击者拿自己的 code+state 诱导受害者打开
 * 也无法把受害者登进攻击者的皮肤站账号。
 */
export const OAUTH_STATE_COOKIE = 'bbs_oauth_state';
const OAUTH_STATE_PATH = '/oauth/forum';

/** 发起登录时写入浏览器绑定 Cookie（HttpOnly / Path=/oauth/forum / 10 分钟） */
export function oauthStateCookie(state) {
  return serializeCookie(OAUTH_STATE_COOKIE, state, {
    maxAge: config.forumOAuth.stateTtl,
    httpOnly: true,
    sameSite: 'Lax',
    path: OAUTH_STATE_PATH,
    secure: config.secureCookie,
  });
}

/** 回调结束（成功或失败）后清掉绑定 Cookie */
export function clearOAuthStateCookie() {
  return serializeCookie(OAUTH_STATE_COOKIE, '', {
    maxAge: 0,
    httpOnly: true,
    sameSite: 'Lax',
    path: OAUTH_STATE_PATH,
    secure: config.secureCookie,
  });
}

class OAuthFlowError extends Error {
  constructor(message, code = 'oauth_failed', status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

/** OAuth 是否可用：开关打开 + 启动时成功登记了论坛官方应用 */
export function oauthEnabled() {
  return !!config.forumOAuth.enabled && forumOAuthInfo().available;
}

/** state 一次性 + 默认 10 分钟；回调时取走即删，防重放 */
function takeState(state) {
  const row = db.prepare('SELECT * FROM skin_oauth_states WHERE state = ?').get(state);
  if (row) db.prepare('DELETE FROM skin_oauth_states WHERE state = ?').run(state);
  return row;
}

/**
 * 生成 state + PKCE(verifier / S256 challenge)，拼论坛授权地址。
 * @param {string} nextPath 已验证过的站内回跳地址（由路由用 safeNext 处理）
 * @returns {{ location: string, state: string }} 论坛授权地址 + 需要写进浏览器 Cookie 的 state
 */
export function startForumOAuth(nextPath = '/my.html') {
  const info = forumOAuthInfo();
  if (!oauthEnabled()) {
    throw new OAuthFlowError('论坛 OAuth 登录还没准备好，请稍后再试。', 'oauth_unavailable', 503);
  }

  const state = randomToken(32);
  const verifier = randomToken(48); // 43–128 位 base64url，符合论坛校验
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const ts = now();

  // 顺手清掉过期的 state，表不会越攒越大
  db.prepare('DELETE FROM skin_oauth_states WHERE expires_at <= ?').run(ts);
  db.prepare(
    'INSERT INTO skin_oauth_states (state, verifier, next, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
  ).run(state, verifier, safeNext(nextPath, '/my.html'), ts, ts + config.forumOAuth.stateTtl);

  const params = new URLSearchParams({
    client_id: info.clientId,
    redirect_uri: config.forumOAuth.redirectUri,
    response_type: 'code',
    scope: config.forumOAuth.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  const base = String(config.forumOAuth.authorizeUrl).split('?')[0];
  return { location: `${base}?${params.toString()}`, state };
}

// ---------------------------------------------------------------- 论坛接口

const ERROR_MESSAGES = {
  invalid_client: '皮肤站与论坛的应用凭据不一致，请联系管理员重新登记。',
  invalid_grant: '授权码无效或已过期，请重新登录。',
  invalid_redirect_uri: '回调地址与应用登记的不一致，请联系管理员。',
  app_suspended: '皮肤站官方应用已被论坛下架，暂时无法登录。',
  capability_required: '皮肤站官方应用缺少「论坛 OAuth 登录」权限，请联系论坛管理员。',
  invalid_scope: '请求的登录权限不被允许，请联系管理员。',
  access_denied: '你取消了授权，登录没有完成。',
};

function friendlyError(code, fallback) {
  return ERROR_MESSAGES[code] || fallback || '登录失败，请稍后再试。';
}

async function readJsonResponse(response) {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 用授权码 + PKCE verifier 换 access_token（表单提交，符合论坛 token 端点） */
async function exchangeToken(code, verifier) {
  const info = forumOAuthInfo();
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: info.clientId,
    client_secret: info.clientSecret,
    code,
    redirect_uri: config.forumOAuth.redirectUri,
    code_verifier: verifier,
  });

  let response;
  try {
    response = await fetch(config.forumOAuth.tokenUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
      },
      body: body.toString(),
      signal: AbortSignal.timeout(config.forumOAuth.timeoutMs),
    });
  } catch (error) {
    console.error('[皮肤站] 连接论坛 token 端点失败：', error.message);
    throw new OAuthFlowError('连接论坛失败，请稍后再试。', 'forum_unreachable', 502);
  }

  const data = await readJsonResponse(response);
  if (!response.ok || !data || !data.access_token) {
    const codeText = data && data.code ? String(data.code) : '';
    throw new OAuthFlowError(
      friendlyError(codeText, data && data.error),
      codeText || 'token_failed',
      response.status >= 500 ? 502 : 400,
    );
  }
  return data;
}

/** 用 access_token 读论坛账号资料；sub 就是论坛 users.id */
async function fetchUserinfo(accessToken) {
  let response;
  try {
    response = await fetch(config.forumOAuth.userinfoUrl, {
      headers: {
        authorization: `Bearer ${accessToken}`,
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(config.forumOAuth.timeoutMs),
    });
  } catch (error) {
    console.error('[皮肤站] 连接论坛 userinfo 端点失败：', error.message);
    throw new OAuthFlowError('连接论坛失败，请稍后再试。', 'forum_unreachable', 502);
  }

  const data = await readJsonResponse(response);
  if (!response.ok || !data) {
    const codeText = data && data.code ? String(data.code) : '';
    throw new OAuthFlowError(
      friendlyError(codeText, '读取论坛账号资料失败，请稍后再试。'),
      codeText || 'userinfo_failed',
      response.status >= 500 ? 502 : 400,
    );
  }
  return data;
}

// ---------------------------------------------------------------- 错误页

const escapeHtml = (value) =>
  String(value == null ? '' : value).replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch],
  );

/**
 * 登录失败时的简洁错误页：只给「重新登录 / 回首页」按钮，不做自动重定向，
 * 避免 state 失效后无限跳转。
 */
export function renderOAuthError(ctx, { title = '登录没有完成', message = '', status = 400, next = '/my.html' } = {}) {
  const retryNext = safeNext(next, '/my.html');
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · ${escapeHtml(config.siteName)}</title>
<meta name="robots" content="noindex">
<link rel="icon" type="image/png" href="/assets/img/favicon.png">
<style>
  :root { color-scheme: light dark; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px;
    font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
    background: #f3f7f4; color: #1f2a24;
  }
  .card {
    width: min(460px, 100%); background: #fff; border-radius: 16px; padding: 30px 28px;
    box-shadow: 0 18px 48px rgba(20, 60, 40, .12); border-top: 4px solid #2e7d32;
  }
  .icon { width: 46px; height: 46px; border-radius: 12px; display: grid; place-items: center;
    background: #e8f5e9; color: #2e7d32; font-size: 24px; margin-bottom: 14px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { margin: 0 0 18px; line-height: 1.7; color: #4a5a50; font-size: 14px; }
  .actions { display: flex; gap: 10px; flex-wrap: wrap; }
  a { display: inline-flex; align-items: center; justify-content: center; height: 38px;
    padding: 0 16px; border-radius: 9px; font-size: 14px; text-decoration: none; }
  .primary { background: #2e7d32; color: #fff; }
  .ghost { background: #eef3ef; color: #2e7d32; }
  @media (prefers-color-scheme: dark) {
    body { background: #121815; color: #e7efe9; }
    .card { background: #1a221e; border-top-color: #4caf50; box-shadow: none; }
    .icon { background: #22302a; color: #81c784; }
    p { color: #a9b8ae; }
    .ghost { background: #22302a; color: #a5d6a7; }
  }
</style>
</head>
<body>
  <main class="card" role="alert">
    <div class="icon" aria-hidden="true">!</div>
    <h1>${escapeHtml(title)}</h1>
    <p>${escapeHtml(message)}</p>
    <div class="actions">
      <a class="primary" href="/login?next=${encodeURIComponent(retryNext)}">重新登录</a>
      <a class="ghost" href="/">回首页</a>
    </div>
  </main>
</body>
</html>`;
  ctx.res.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  });
  ctx.res.end(html);
  return null;
}

// ---------------------------------------------------------------- 回调

/**
 * 处理论坛回调：先校验 state 与浏览器 Cookie 绑定（防登录 CSRF）→ 一次性 / 10 分钟
 * → 换 token → 读 userinfo → 建 skin_sessions 并下发 bbs_sid → 返回站内 next。
 * 失败时直接输出错误页并返回 null（调用方据此不再继续跳转）。
 */
export async function handleForumOAuthCallback(ctx) {
  const params = ctx.url.searchParams;
  const state = String(params.get('state') || '').trim();
  const code = String(params.get('code') || '').trim();
  const forumError = String(params.get('error') || '').trim();
  const cookieState = String(ctx.cookies?.[OAUTH_STATE_COOKIE] || '').trim();

  // 绑定 Cookie 无论成功失败都清掉；失败分支统一先把它写回响应头再渲染错误页
  const cookies = [clearOAuthStateCookie()];
  const fail = (options) => {
    ctx.res.setHeader('set-cookie', cookies);
    return renderOAuthError(ctx, options);
  };

  if (!oauthEnabled()) {
    return fail({
      title: '论坛 OAuth 登录未启用',
      message: '当前皮肤站没有登记论坛 OAuth 应用，请联系管理员或稍后再试。',
      status: 503,
    });
  }
  if (!state) {
    return fail({
      title: '登录请求不完整',
      message: '回调地址里缺少 state 参数，请回到皮肤站重新点一次登录。',
      status: 400,
    });
  }
  // 登录 CSRF 防护：查询参数里的 state 必须与当前浏览器 Cookie 一致。
  // 不一致时不 takeState，DB 里的 state 留给真正的浏览器继续完成登录。
  if (!cookieState || !sameState(cookieState, state)) {
    return fail({
      title: '登录请求与当前浏览器不匹配',
      message: '这个登录请求不是从当前浏览器发起的（可能打开了别人分享的链接），已停止登录，请重新点一次登录。',
      status: 400,
    });
  }

  const stateRow = takeState(state);
  if (!stateRow) {
    return fail({
      title: '登录请求已失效',
      message: '这个登录链接已经用过或已过期（有效期 10 分钟），请重新发起登录。',
      status: 400,
    });
  }
  const savedNext = safeNext(stateRow.next, '/my.html');
  if (Number(stateRow.expires_at) <= now()) {
    return fail({
      title: '登录请求已过期',
      message: '登录请求超过 10 分钟，为了安全已经作废，请重新登录。',
      status: 400,
      next: savedNext,
    });
  }
  if (forumError) {
    return fail({
      title: '登录没有完成',
      message: friendlyError(forumError, '论坛返回了错误，请重新登录。'),
      status: 400,
      next: savedNext,
    });
  }
  if (!code) {
    return fail({
      title: '登录请求不完整',
      message: '论坛没有返回授权码，请重新发起登录。',
      status: 400,
      next: savedNext,
    });
  }

  let profile;
  try {
    const tokenData = await exchangeToken(code, stateRow.verifier);
    const info = await fetchUserinfo(tokenData.access_token);
    const userId = Number.parseInt(String(info.sub || ''), 10);
    if (!Number.isFinite(userId) || userId <= 0) {
      throw new OAuthFlowError('论坛返回的账号信息不完整，请重新登录。', 'bad_userinfo', 502);
    }

    const row = db
      .prepare('SELECT id, username, display_name, avatar, role, status, created_at, last_seen_at FROM users WHERE id = ?')
      .get(userId);
    if (!row) {
      throw new OAuthFlowError('这个论坛账号在数据库里找不到，请联系管理员。', 'user_missing', 400);
    }
    if (row.status === 'banned') {
      throw new OAuthFlowError('该论坛账号已被封禁，无法登录皮肤站。', 'banned', 403);
    }
    profile = row;
  } catch (error) {
    if (!(error instanceof OAuthFlowError)) {
      console.error('[皮肤站] OAuth 回调处理失败：', error);
    }
    return fail({
      title: '登录失败',
      message: error instanceof OAuthFlowError ? error.message : '处理论坛登录时出错了，请稍后再试。',
      status: error instanceof OAuthFlowError ? error.status : 500,
      next: savedNext,
    });
  }

  // 首次访问补建皮肤站档案（复用现有逻辑：默认玩家名 / 离线 UUID）
  try {
    ensureProfile(profile);
  } catch (error) {
    console.error('[皮肤站] 创建皮肤站档案失败：', error.message);
  }

  const token = randomToken(32);
  const ts = now();
  const expiresAt = ts + config.skinSessionDays * 86400;
  db.prepare('DELETE FROM skin_sessions WHERE expires_at <= ?').run(ts);
  db.prepare(
    'INSERT INTO skin_sessions (token_hash, user_id, created_at, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    sha256Hex(token),
    profile.id,
    ts,
    expiresAt,
    String(ctx.ip || '').slice(0, 64),
    String(ctx.userAgent || '').slice(0, 200),
  );

  // 成功：清掉 state 绑定 Cookie，同时下发皮肤站会话（两个 Set-Cookie 一起写）
  cookies.push(
    serializeCookie(config.skinSessionCookie, token, {
      maxAge: config.skinSessionDays * 86400,
      secure: config.secureCookie,
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    }),
  );
  ctx.res.setHeader('set-cookie', cookies);

  return { next: savedNext };
}
