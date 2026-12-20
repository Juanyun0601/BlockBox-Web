import crypto from 'node:crypto';
import { db, now, transaction } from '../db.js';
import { config } from '../config.js';
import { HttpError } from './http.js';
import { hashPassword } from './auth.js';
import { ensureSupportFriend, supportUserId } from './support.js';
import { ensureOfficialGroupMember } from './official-group.js';

/**
 * 第三方登录（GitHub / LittleSkin / 拾木空间 OAuth 2.0，微信 / QQ 走 QuickAuth）。
 *
 * 网页版走标准的授权代码流：浏览器被送去服务商授权，回到 /oauth/callback/<provider>，
 * 服务端拿 code 换 access_token、读用户资料、找到或创建方块盒子账号并种下登录会话。
 *
 * QuickAuth 没有「换 access_token」这一步：服务商把 code 回调回来之后，
 * 服务端直接用 code + AppKey + UserSecretKey 调 /authinfo 取用户资料，
 * 所以这类 provider 用 kind='qauth' 标记，跳过 exchangeCode。
 *
 * 启动器拿不到浏览器的 Cookie，所以走一套「设备码」：启动器先申请一对码，
 * 打开带 user_code 的授权地址；浏览器授权完成后，启动器用 device_code 轮询取回会话令牌。
 * 这套设备码是本站自己的，和 LittleSkin 的设备代码流无关，不要求服务商支持。
 */

const PROVIDERS = {
  // QuickAuth：一个应用接通多种登录方式，按 authType（= 它的 type 参数）区分
  wechat: { id: 'wechat', name: '微信', kind: 'qauth' },
  qq: { id: 'qq', name: 'QQ', kind: 'qauth' },
  github: { id: 'github', name: 'GitHub', kind: 'oauth2' },
  littleskin: { id: 'littleskin', name: 'LittleSkin', kind: 'oauth2' },
  shimu: { id: 'shimu', name: '拾木空间', kind: 'oauth2' },
};

const USER_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const USERNAME_MAX = 20;
const DISPLAY_NAME_MAX = 24;

/**
 * 登录完成后的回跳地址：
 * - 默认只允许站内相对路径，防止被带去站外；
 * - 配了 LOGIN_NEXT_ALLOW 时，allowlist 源站可以用绝对地址（皮肤站 / 开发者平台统一登录）；
 * - 校验不过一律回首页。
 */
export function safeNext(target) {
  const value = String(target || '');
  if (!value) return '/';
  if (value.startsWith('/')) {
    if (value.startsWith('//') || value.includes('\\')) return '/';
    if (value.startsWith('/verify.html')) return '/';
    return value;
  }
  if (!/^https?:\/\//i.test(value)) return '/';
  try {
    const parsed = new URL(value);
    if (!config.loginNextAllow.includes(parsed.origin)) return '/';
    return parsed.href;
  } catch {
    return '/';
  }
}

export function providerMeta(provider) {
  const meta = PROVIDERS[String(provider || '').toLowerCase()];
  if (!meta) throw new HttpError(400, '不支持的登录方式', 'unknown_provider');
  return { ...meta, ...config.oauth.providers[meta.id] };
}

/**
 * QuickAuth 的应用凭据：优先用这个登录方式单独配的，没有就回退全局那一套。
 * 两种部署都支持：一个应用同时开微信 + QQ，或者每种方式各建一个应用。
 */
function qauthCredentials(meta) {
  const qauth = config.oauth.qauth || {};
  return {
    appKey: String(meta.appKey || qauth.appKey || '').trim(),
    secret: String(meta.secret || qauth.secret || '').trim(),
    apiBase: qauth.apiBase || 'https://api.qauth.cn',
  };
}

export function isProviderEnabled(provider) {
  const meta = providerMeta(provider);
  // QuickAuth 这类：AppKey 和 UserSecretKey 都配好才算启用（都在服务端 .env 里）
  if (meta.kind === 'qauth') {
    const qauth = qauthCredentials(meta);
    return !!qauth.appKey && !!qauth.secret;
  }
  // 有密钥的是机密客户端；拾木空间这类公共客户端只有 client_id，靠 PKCE 走完流程
  return !!meta.clientId && (!!meta.clientSecret || !!meta.pkce);
}

export function enabledProviders() {
  return Object.values(PROVIDERS)
    .map((item) => ({ ...item, enabled: isProviderEnabled(item.id) }))
    .filter((item) => item.enabled);
}

/** 所有第三方登录方式及其启用状态（登录页据此决定显示哪些按钮） */
export function providerStatus() {
  return Object.values(PROVIDERS).map((item) => ({
    ...item,
    enabled: isProviderEnabled(item.id),
  }));
}

/** 生成回调地址的站点根：优先配置，没有就按这次请求的 Host 现算（方便本机调试） */
export function requestOrigin(req) {
  if (config.oauth.publicBase) return config.oauth.publicBase;
  const forwarded = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = (config.trustProxy && forwarded) || (req.socket.encrypted ? 'https' : 'http');
  const host = String(req.headers.host || '127.0.0.1');
  return `${proto}://${host}`;
}

export function callbackUrl(req, provider) {
  return `${requestOrigin(req)}/oauth/callback/${provider}`;
}

export function buildAuthorizeUrl(provider, state, redirectUri, codeChallenge = '', detailType = '') {
  const meta = providerMeta(provider);
  if (meta.kind === 'qauth') return buildQauthAuthorizeUrl(meta, state, detailType);
  const url = new URL(meta.authorizeUrl);
  url.searchParams.set('client_id', meta.clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  if (meta.scope) {
    // 多数服务商按空格切 scope，拾木空间按英文逗号切
    const separator = meta.scopeSeparator || ' ';
    url.searchParams.set('scope', meta.scope.split(/\s+/).filter(Boolean).join(separator));
  }
  url.searchParams.set('state', state);
  if (meta.pkce && codeChallenge) {
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');
  }
  return url.toString();
}

/**
 * QuickAuth 的授权页地址。
 *
 * 和标准 OAuth 不同，它不用 client_id / redirect_uri：用 QuickAuth 后台登记的
 * AppKey 认应用、后台登记的回调地址收结果，type 决定这次用微信还是 QQ。
 *
 * @param detailType 本次指定的微信调用方式（小程序 / 公众号 / 开放平台），
 *                   留空就用配置里的默认值。
 */
function buildQauthAuthorizeUrl(meta, state, detailType = '') {
  const qauth = qauthCredentials(meta);
  const url = new URL('/oauth', qauth.apiBase);
  url.searchParams.set('type', meta.authType || meta.id);
  // 微信支持三种调用方式：miniprogram（小程序扫码，免费）/ offiaccount / oplatform
  const detail = String(detailType || meta.detailType || '').trim();
  if (detail) url.searchParams.set('detailType', detail);
  url.searchParams.set('appkey', qauth.appKey);
  url.searchParams.set('state', state);
  return url.toString();
}

/**
 * 微信扫码方式的自动挑选。
 *
 * QuickAuth 的三种调用方式不是随时都能用：小程序模式要应用主体已经认证，
 * 没认证时它直接回一段 JSON 报错（personal entity not verified），用户点
 * 「微信登录 / 绑定」只会看到一行乱码，二维码根本不出来。
 * 所以跳转前先按同样的参数探一下：能拿到带二维码的页面就用这种方式，
 * 拿不到就按 小程序 → 公众号 → 开放平台 → 不指定 的顺序往下试一试。
 * 探到的结果缓存 10 分钟，正常访问时最多多花一次探测的时间。
 *
 * 在微信内置浏览器里当普通浏览器处理：只有公众号网页授权能在微信里当场完成，
 * 小程序在微信里要把人再拽出去一趟，体验反而更差。所以那里固定用 candidates: WECHAT_IN_APP_DETAILS。
 */
const QAUTH_DETAIL_FALLBACK = ['miniprogram', 'offiaccount', 'oplatform', ''];
/** 微信内置浏览器里只用公众号网页授权（不碰小程序） */
export const WECHAT_IN_APP_DETAILS = ['offiaccount'];
/** 启动器内嵌授权页 / 普通手机浏览器：按手机 UA 选可一键拉起微信的授权页 */
export function isMobileUserAgent(userAgent) {
  return /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony/i.test(String(userAgent || ''));
}
const QAUTH_DETAIL_CACHE_TTL = 10 * 60 * 1000;
const qauthDetailCache = new Map();

export async function pickQauthDetailType(meta, preferred = '', options = {}) {
  // preferred 是这次页面明确要求的方式（比如 URL 上带了 detail=offiaccount），
  // 没要求就用 .env / 默认配置里的那个（默认小程序）
  const explicit = String(preferred || '').trim();
  const fallback =
    Array.isArray(options.candidates) && options.candidates.length
      ? options.candidates
      : QAUTH_DETAIL_FALLBACK;
  // 候选顺序不同（微信内 / 微信外）要分开缓存，不然会把开放平台的结果带回微信里
  const cacheKey = `${qauthCredentials(meta).appKey}|${meta.authType || meta.id}|${fallback.join(',')}`;
  const cached = qauthDetailCache.get(cacheKey);
  // 缓存命中的前提是这次没指定别的，或指定的正是上次能用的那个
  if (cached && Date.now() - cached.at < QAUTH_DETAIL_CACHE_TTL && (!explicit || explicit === cached.detailType)) {
    return cached.detailType;
  }
  const first = explicit || String(meta.detailType || '').trim();
  const order = [first, ...fallback].filter(
    (item, index, list) => list.indexOf(item) === index,
  );
  for (const detailType of order) {
    if (await qauthDetailUsable(meta, detailType)) {
      qauthDetailCache.set(cacheKey, { detailType, at: Date.now() });
      // 只在第一次发现要换方式时提示一次，方便在服务器日志里看出配置没生效的原因
      if (!cached && detailType !== first) {
        console.warn(`[论坛] 微信扫码方式 ${first || '(默认)'} 出不来二维码，自动改用 ${detailType || '(QuickAuth 默认)'}`);
      }
      return detailType;
    }
  }
  // 全都探不通（断网之类）就按原样跳：出问题也在 QuickAuth 那边，不挡正常配置
  return first;
}

/** 探一次：QuickAuth 能不能为这个方式和这个 AppKey 出二维码页面 */
async function qauthDetailUsable(meta, detailType) {
  let url;
  try {
    url = buildQauthAuthorizeUrl(meta, `probe${crypto.randomBytes(8).toString('hex')}`, detailType);
  } catch {
    return false;
  }
  try {
    const res = await fetch(url, {
      headers: { accept: 'text/html,application/xhtml+xml,*/*;q=0.8' },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return false;
    // 能用时回的是带二维码的 HTML；不能用时回 text/plain 的 JSON 错误
    if (!/text\/html/i.test(String(res.headers.get('content-type') || ''))) return false;
    const body = await res.text();
    return /qrcode|<img|扫码/i.test(body);
  } catch {
    return false;
  }
}

/** PKCE：code_verifier 随机串 + 它的 sha256（base64url）作为 code_challenge */
export function createPkcePair() {
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64url');
}

function makeUserCode() {
  let body = '';
  for (let i = 0; i < 8; i += 1) {
    body += USER_CODE_ALPHABET[crypto.randomInt(USER_CODE_ALPHABET.length)];
  }
  return body;
}

// ────────────────────────────────────────────────────────── 授权状态

export function createOAuthState({
  provider,
  redirectUri,
  nextPath,
  deviceCode = '',
  bindUserId = 0,
  pkceVerifier = '',
}) {
  const state = randomToken(24);
  const timestamp = now();
  db.prepare(
    `INSERT INTO oauth_states
       (state, provider, redirect_uri, next_path, device_code, bind_user_id, pkce_verifier, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    state,
    provider,
    redirectUri,
    safeNext(nextPath),
    deviceCode,
    Number(bindUserId) || 0,
    String(pkceVerifier || ''),
    timestamp,
    timestamp + config.oauth.stateTtl,
  );
  return state;
}

/** 取出并作废一次性 state；provider 对不上、过期、重复使用都按无效处理 */
export function consumeOAuthState(state, provider) {
  const key = String(state || '');
  if (!key) return null;
  const row = db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(key);
  if (row) db.prepare('DELETE FROM oauth_states WHERE state = ?').run(key);
  if (!row) return null;
  if (row.provider !== provider) return null;
  if (Number(row.expires_at) <= now()) return null;
  return row;
}

// ────────────────────────────────────────────────────────── 启动器设备码

export function createDevice(provider, base = '', bindUserId = 0) {
  const meta = providerMeta(provider);
  const timestamp = now();
  let userCode = makeUserCode();
  for (let i = 0; i < 20; i += 1) {
    const used = db.prepare('SELECT 1 FROM oauth_devices WHERE user_code = ?').get(userCode);
    if (!used) break;
    userCode = makeUserCode();
  }

  const deviceCode = randomToken(32);
  const expiresAt = timestamp + config.oauth.deviceTtl;
  db.prepare(
    `INSERT INTO oauth_devices
       (device_code, user_code, provider, status, bind_user_id, created_at, expires_at)
     VALUES (?, ?, ?, 'pending', ?, ?, ?)`,
  ).run(deviceCode, userCode, meta.id, Number(bindUserId) || 0, timestamp, expiresAt);

  const root = String(base || config.oauth.publicBase || '').replace(/\/+$/, '');
  const verificationUrl = root
    ? `${root}/oauth/start/${meta.id}?device=${encodeURIComponent(userCode)}`
    : `/oauth/start/${meta.id}?device=${encodeURIComponent(userCode)}`;

  return {
    provider: meta.id,
    device_code: deviceCode,
    user_code: userCode,
    verification_url: verificationUrl,
    expires_in: config.oauth.deviceTtl,
    interval: config.oauth.deviceInterval,
  };
}

/**
 * 「网页登录」的设备码：用户在论坛网页上随便用哪种方式登录（账号密码 / 扫码 / 第三方），
 * 登录完成后网页把这张码标成已授权，启动器凭 device_code 取会话。
 * provider 固定写成 'web'，和第三方登录的设备码区分开。
 */
export function createWebDevice(base = '') {
  const timestamp = now();
  let userCode = makeUserCode();
  for (let i = 0; i < 20; i += 1) {
    const used = db.prepare('SELECT 1 FROM oauth_devices WHERE user_code = ?').get(userCode);
    if (!used) break;
    userCode = makeUserCode();
  }

  const deviceCode = randomToken(32);
  const expiresAt = timestamp + config.oauth.deviceTtl;
  db.prepare(
    `INSERT INTO oauth_devices
       (device_code, user_code, provider, status, created_at, expires_at)
     VALUES (?, ?, 'web', 'pending', ?, ?)`,
  ).run(deviceCode, userCode, timestamp, expiresAt);

  const root = String(base || config.oauth.publicBase || '').replace(/\/+$/, '');
  const verificationUrl = root
    ? `${root}/login.html?device=${encodeURIComponent(userCode)}`
    : `/login.html?device=${encodeURIComponent(userCode)}`;

  return {
    provider: 'web',
    device_code: deviceCode,
    user_code: userCode,
    verification_url: verificationUrl,
    expires_in: config.oauth.deviceTtl,
    interval: config.oauth.deviceInterval,
  };
}

export function deviceByUserCode(userCode, provider) {
  const code = String(userCode || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  if (!code) return null;
  const row = db
    .prepare('SELECT * FROM oauth_devices WHERE user_code = ? AND provider = ?')
    .get(code, provider);
  if (!row) return null;
  if (Number(row.expires_at) <= now()) {
    if (row.status === 'pending') {
      db.prepare("UPDATE oauth_devices SET status = 'expired' WHERE device_code = ?").run(row.device_code);
    }
    return null;
  }
  return row;
}

export function deviceStatus(deviceCode) {
  const row = db.prepare('SELECT * FROM oauth_devices WHERE device_code = ?').get(String(deviceCode || ''));
  if (!row) return null;
  if (row.status === 'pending' && Number(row.expires_at) <= now()) {
    db.prepare("UPDATE oauth_devices SET status = 'expired' WHERE device_code = ?").run(row.device_code);
    row.status = 'expired';
  }
  return row;
}

export function authorizeDevice(deviceCode, userId, sessionToken) {
  const result = db
    .prepare(
      `UPDATE oauth_devices
          SET status = 'authorized', user_id = ?, session_token = ?, message = ''
        WHERE device_code = ? AND status = 'pending' AND expires_at > ?`,
    )
    .run(Number(userId) || 0, String(sessionToken || ''), String(deviceCode || ''), now());
  return Number(result.changes) > 0;
}

export function failDevice(deviceCode, message) {
  if (!deviceCode) return;
  db.prepare(
    `UPDATE oauth_devices
        SET status = 'failed', message = ?
      WHERE device_code = ? AND status = 'pending'`,
  ).run(String(message || '登录失败').slice(0, 300), String(deviceCode));
}

// ────────────────────────────────────────────────────────── 服务商 HTTP

async function fetchJson(url, options = {}) {
  let response;
  try {
    response = await fetch(url, { ...options, signal: AbortSignal.timeout(15000), redirect: 'follow' });
  } catch (error) {
    throw new HttpError(502, '连不上第三方登录服务，请检查网络后再试', 'oauth_unreachable');
  }
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!response.ok) {
    const detail = data?.error_description || data?.error || data?.message || '';
    throw new HttpError(
      502,
      detail ? `第三方登录服务返回错误：${detail}` : '第三方登录服务暂时不可用，请稍后再试',
      'oauth_provider_error',
    );
  }
  if (!data || typeof data !== 'object') {
    throw new HttpError(502, '第三方登录服务返回的数据无法解析', 'oauth_bad_response');
  }
  return data;
}

export async function exchangeCode(provider, code, redirectUri, codeVerifier = '') {
  const meta = providerMeta(provider);
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code: String(code || ''),
  });
  if (meta.clientId) body.set('client_id', meta.clientId);
  // 机密客户端带密钥；公共客户端（拾木空间）只带 PKCE 的 code_verifier
  if (!meta.pkce && meta.clientSecret) body.set('client_secret', meta.clientSecret);
  if (meta.pkce && codeVerifier) body.set('code_verifier', codeVerifier);

  let response;
  try {
    response = await fetch(meta.tokenUrl, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new HttpError(502, '连不上第三方登录服务，请检查网络后再试', 'oauth_unreachable');
  }

  const text = await response.text();
  let data = null;
  const type = String(response.headers.get('content-type') || '');
  if (type.includes('json')) {
    try {
      data = JSON.parse(text);
    } catch {
      data = null;
    }
  } else {
    // GitHub 在个别代理 / 网关下会退回表单编码，兼容一下
    const params = new URLSearchParams(text);
    if (params.has('access_token') || params.has('error')) data = Object.fromEntries(params);
  }

  // 拾木空间把结果裹在 { code, msg, data } 里，先剥一层再用
  const payload = data && data.data && typeof data.data === 'object' ? data.data : data;
  const businessError =
    data && data.code && Number(data.code) !== 200 ? String(data.msg || '第三方登录失败') : '';
  if (!response.ok || !payload || payload.error || businessError) {
    const detail =
      businessError ||
      data?.error_description ||
      data?.error ||
      payload?.error_description ||
      payload?.error ||
      '';
    throw new HttpError(
      502,
      detail ? `第三方登录失败：${detail}` : '第三方登录服务暂时不可用，请稍后再试',
      'oauth_provider_error',
    );
  }
  const token = String(payload.access_token || payload.accessToken || '');
  if (!token) throw new HttpError(502, '第三方登录没有返回访问令牌', 'oauth_bad_token');
  return token;
}

function githubHeaders(accessToken) {
  return {
    authorization: `Bearer ${accessToken}`,
    accept: 'application/vnd.github+json',
    'user-agent': 'BlockBox-Forum',
    'x-github-api-version': '2022-11-28',
  };
}

async function fetchGithubProfile(accessToken) {
  const meta = providerMeta('github');
  const user = await fetchJson(meta.userUrl, { headers: githubHeaders(accessToken) });

  let email = String(user.email || '');
  let emailVerified = false;
  if (meta.emailsUrl) {
    try {
      const emails = await fetchJson(meta.emailsUrl, { headers: githubHeaders(accessToken) });
      if (Array.isArray(emails)) {
        const verified = emails.filter((item) => item && item.verified && item.email);
        const primary = verified.find((item) => item.primary) || verified[0];
        if (primary) {
          email = String(primary.email);
          emailVerified = true;
        }
      }
    } catch {
      // 用户没授权邮箱权限时读不到列表：保留公开邮箱，但按未验证处理
    }
  }

  return {
    provider: 'github',
    uid: String(user.id || ''),
    usernameHint: String(user.login || '').trim(),
    displayName: String(user.name || user.login || '').trim(),
    email,
    emailVerified,
    avatar: String(user.avatar_url || ''),
  };
}

async function fetchLittleskinProfile(accessToken) {
  const meta = providerMeta('littleskin');
  const user = await fetchJson(meta.userUrl, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  if (user.code && Number(user.code) !== 0) {
    throw new HttpError(502, String(user.message || 'LittleSkin 拒绝了这次请求'), 'oauth_provider_error');
  }
  if (Number(user.permission) === -1) {
    throw new HttpError(403, '这个 LittleSkin 账号已被封禁，无法登录', 'oauth_banned');
  }
  const uid = String(user.uid || '');
  if (!uid) throw new HttpError(502, 'LittleSkin 没有返回账号标识', 'oauth_bad_response');
  const verified =
    user.verified === true || user.verified === 1 || user.verified === 'true' || user.verified === '1';
  return {
    provider: 'littleskin',
    uid,
    usernameHint: String(user.nickname || user.username || '').trim(),
    displayName: String(user.nickname || user.username || '').trim(),
    email: String(user.email || ''),
    emailVerified: verified,
    avatar: /^https?:\/\//i.test(String(user.avatar || '')) ? String(user.avatar) : '',
  };
}

/**
 * 拾木空间（mcimg.com）的用户资料。
 *
 * 他们的接口统一返回 { code, msg, data }，data 里是 userId / nickname / avatar 这些公开资料；
 * 不返回邮箱，所以邮箱一律按未验证处理（不会拿它去自动合并站内账号）。
 */
async function fetchShimuProfile(accessToken) {
  const meta = providerMeta('shimu');
  const payload = await fetchJson(meta.userUrl, {
    headers: { authorization: `Bearer ${accessToken}`, accept: 'application/json' },
  });
  if (payload.code && Number(payload.code) !== 200) {
    throw new HttpError(502, String(payload.msg || '拾木空间拒绝了这次请求'), 'oauth_provider_error');
  }
  const user = payload.data && typeof payload.data === 'object' ? payload.data : payload;
  const uid = String(user.userId || user.userid || user.uid || user.id || '');
  if (!uid) throw new HttpError(502, '拾木空间没有返回账号标识', 'oauth_bad_response');
  const nickname = String(user.nickname || user.name || user.userName || '').trim();
  const avatar = String(user.avatar || user.avatarUrl || '');
  return {
    provider: 'shimu',
    uid,
    usernameHint: nickname,
    displayName: nickname,
    email: String(user.email || ''),
    emailVerified: false,
    avatar: /^https?:\/\//i.test(avatar) ? avatar : '',
  };
}

/**
 * QuickAuth（qauth.cn）的用户资料。
 *
 * 和别的服务商不同，这里没有 access_token：直接用回调带来的 code + AppKey + UserSecretKey
 * 调 /authinfo 换资料。返回结构是 { code, msg, res: { authType, detailType, userInfo: {...} } }。
 * 邮箱没有验证标记，一律按未验证处理，不拿它去自动合并站内账号。
 */
async function fetchQauthProfile(provider, code) {
  const meta = providerMeta(provider);
  const qauth = qauthCredentials(meta);
  const url = new URL('/authinfo', qauth.apiBase);
  url.searchParams.set('code', String(code || ''));
  url.searchParams.set('appkey', qauth.appKey);
  url.searchParams.set('secret', qauth.secret);

  let payload;
  try {
    payload = await fetchJson(url.toString(), { headers: { accept: 'application/json' } });
  } catch (error) {
    if (error instanceof HttpError) {
      throw new HttpError(error.status, `QuickAuth 登录失败：${error.message}`, 'oauth_provider_error');
    }
    throw error;
  }
  if (payload.code !== undefined && Number(payload.code) !== 0) {
    throw new HttpError(
      502,
      `QuickAuth 登录失败：${payload.msg || '授权码无效或已被使用'}`,
      'oauth_provider_error',
    );
  }

  const res = payload.res && typeof payload.res === 'object' ? payload.res : payload;
  const info = res.userInfo && typeof res.userInfo === 'object' ? res.userInfo : res;
  const openId = String(info.openId || '').trim();
  if (!openId) throw new HttpError(502, 'QuickAuth 没有返回账号标识', 'oauth_bad_response');

  const nickname = String(info.nickName || '').trim();
  const avatar = String(info.avatarUrl || '');
  return {
    provider,
    // 加渠道前缀：微信和 QQ 的 openId 各编各的，混在一起可能撞号
    uid: `${meta.authType || meta.id}:${openId}`,
    usernameHint: nickname,
    displayName: nickname,
    email: String(info.email || '').trim(),
    emailVerified: false,
    avatar: /^https?:\/\//i.test(avatar) ? avatar : '',
  };
}

export function fetchProfile(provider, credential) {
  if (provider === 'github') return fetchGithubProfile(credential);
  if (provider === 'littleskin') return fetchLittleskinProfile(credential);
  if (provider === 'shimu') return fetchShimuProfile(credential);
  // QuickAuth 类 provider 传进来的是回调 code，不是 access_token
  if (provider === 'wechat' || provider === 'qq') return fetchQauthProfile(provider, credential);
  throw new HttpError(400, '不支持的登录方式', 'unknown_provider');
}

// ────────────────────────────────────────────────────────── 账号查找 / 创建

const providerLabel = (provider) => PROVIDERS[provider]?.name || provider;

function findUserByLink(provider, uid) {
  return db
    .prepare(
      `SELECT u.* FROM oauth_links l JOIN users u ON u.id = l.user_id
        WHERE l.provider = ? AND l.provider_uid = ?`,
    )
    .get(provider, uid);
}

function findUserByVerifiedEmail(email) {
  if (!email) return null;
  // 站内邮箱不做唯一约束：只有一个已验证账号时才允许自动合并，多个同名邮箱宁可新建
  const rows = db
    .prepare('SELECT * FROM users WHERE email = ? COLLATE NOCASE AND email_verified_at > 0')
    .all(email);
  return rows.length === 1 ? rows[0] : null;
}

function findUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id) || 0);
}

function linkRow(provider, uid) {
  return db
    .prepare('SELECT * FROM oauth_links WHERE provider = ? AND provider_uid = ?')
    .get(provider, uid);
}

function insertLink(userId, profile) {
  try {
    db.prepare(
      `INSERT INTO oauth_links
         (user_id, provider, provider_uid, display_name, avatar, created_at, last_login_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      userId,
      profile.provider,
      profile.uid,
      String(profile.displayName || '').slice(0, 60),
      String(profile.avatar || '').slice(0, 500),
      now(),
      now(),
    );
  } catch (error) {
    // 并发绑定同一个第三方账号时，唯一索引会拦下来：给用户一句能看懂的解释
    if (String(error?.message || '').includes('UNIQUE')) {
      throw new HttpError(
        409,
        `这个${providerLabel(profile.provider)}账号已经绑定了另一个方块盒子账号`,
        'oauth_already_linked',
      );
    }
    throw error;
  }
}

function touchLink(linkId) {
  db.prepare('UPDATE oauth_links SET last_login_at = ? WHERE id = ?').run(now(), linkId);
}

/** 把服务商昵称收拾成合法的论坛用户名（中文 / 字母 / 数字 / 下划线 / 短横线，2–20 位） */
function sanitizeUsername(hint, provider) {
  let base = String(hint || '')
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9_\-\u4e00-\u9fa5]/g, '')
    .slice(0, USERNAME_MAX);
  if ([...base].length < 2) base = `${provider}_user`.slice(0, USERNAME_MAX);
  if (/^\d+$/.test(base)) base = `${base}_${provider}`.slice(0, USERNAME_MAX);
  return base;
}

function uniqueUsername(hint, provider) {
  const base = sanitizeUsername(hint, provider);
  const exists = db.prepare('SELECT 1 FROM users WHERE username = ? COLLATE NOCASE');
  for (let index = 1; index <= 99; index += 1) {
    const suffix = index === 1 ? '' : `_${index}`;
    const name = `${base.slice(0, USERNAME_MAX - suffix.length)}${suffix}`;
    if (!exists.get(name)) return name;
  }
  return `user_${crypto.randomBytes(4).toString('hex')}`;
}

function findLinkedUser(provider, uid) {
  return db
    .prepare(
      `SELECT u.* FROM oauth_links l JOIN users u ON u.id = l.user_id
        WHERE l.provider = ? AND l.provider_uid = ?`,
    )
    .get(provider, uid);
}

/** 某个第三方账号是否已经绑在方块盒子账号上（注册前再确认一次，避免重复绑定） */
export function linkedOAuthUser(provider, uid) {
  return findLinkedUser(provider, uid) || null;
}

const WEAK_PASSWORDS = new Set([
  '123456', '1234567', '12345678', '123456789', '111111', '000000', '666666', '888888',
  '123123', 'abc123', 'abc123456', 'a123456', 'qwerty', 'qwertyuiop', 'password', 'passw0rd',
  'admin', 'admin123', 'iloveyou', 'woaini', 'woaini1314', '5201314', '!@#$%^&*',
]);

/**
 * 密码强度粗算（和启动器注册卡的强度条一致）：1 弱 / 2 一般 / 3 强 / 4 很强。
 * 长度打底、字符种类加成，太短 / 重复 / 等步长 / 常见弱口令 / 包含用户名都判弱或降级。
 */
export function passwordStrengthScore(password, usernameHint = '') {
  const value = String(password || '');
  if (!value) return 0;
  const length = value.length;
  let lower = 0;
  let upper = 0;
  let digit = 0;
  let symbol = 0;
  for (const ch of value) {
    if (ch >= 'a' && ch <= 'z') lower += 1;
    else if (ch >= 'A' && ch <= 'Z') upper += 1;
    else if (ch >= '0' && ch <= '9') digit += 1;
    else symbol += 1;
  }
  const classes = (lower > 0 ? 1 : 0) + (upper > 0 ? 1 : 0) + (digit > 0 ? 1 : 0) + (symbol > 0 ? 1 : 0);

  if (length < 6) return 1;
  let repeated = true;
  for (let i = 1; i < length; i += 1) {
    if (value[i] !== value[0]) {
      repeated = false;
      break;
    }
  }
  let uniformStep = true;
  const step = value.charCodeAt(1) - value.charCodeAt(0);
  for (let i = 2; i < length; i += 1) {
    if (value.charCodeAt(i) - value.charCodeAt(i - 1) !== step) {
      uniformStep = false;
      break;
    }
  }
  if (repeated || uniformStep) return 1;
  if (WEAK_PASSWORDS.has(value.toLowerCase())) return 1;

  let score = 1;
  if (length >= 8) score = 2;
  if (length >= 12) score = 3;
  if (length >= 16) score = 4;
  if (classes >= 3) score += 1;
  if (classes >= 4) score += 1;
  if (classes === 1) score = Math.min(score, 2);
  const name = String(usernameHint || '').trim().toLowerCase();
  if (name.length >= 2 && value.toLowerCase().includes(name)) score = Math.min(score, 2);
  return Math.max(1, Math.min(score, 4));
}

/**
 * 用第三方资料创建一个新的方块盒子账号（并记下第三方绑定）。
 * preferredUsername 是用户在「注册新账号」里自己填的用户名；留空就按昵称生成一个不重名的。
 * password 是用户在新页面上设置并确认过的登录密码：新账号直接带密码，可以用账号密码登录。
 */
export function createAccountFromProfile(profile, preferredUsername = '', password = '') {
  if (typeof password !== 'string' || password.length < 6) {
    throw new HttpError(400, '请设置密码（至少 6 位）', 'password_required');
  }
  const firstUser = db.prepare('SELECT COUNT(*) AS n FROM users WHERE id != ?').get(supportUserId()).n === 0;
  if (!config.registerOpen && !firstUser) {
    throw new HttpError(
      403,
      `本站暂时关闭注册，请先登录已有方块盒子账号，再在个人设置里绑定${providerLabel(profile.provider)}`,
      'register_closed',
    );
  }

  const preferred = String(preferredUsername || '').trim();
  const username = preferred || uniqueUsername(profile.usernameHint || profile.displayName, profile.provider);
  const displayName = String(profile.displayName || username).slice(0, DISPLAY_NAME_MAX);
  const rawEmail = String(profile.email || '').slice(0, 120);
  // 站内邮箱不做唯一约束，但注册 / 改资料都按「一个邮箱一个账号」处理。
  // 第三方资料里的邮箱如果已经被别的账号用了（且没走到上面的自动合并），这里就不再重复存。
  const emailTaken =
    rawEmail &&
    !!db
      .prepare("SELECT 1 FROM users WHERE email <> '' AND email = ? COLLATE NOCASE")
      .get(rawEmail);
  const email = emailTaken ? '' : rawEmail;
  const emailVerifiedAt = email && profile.emailVerified ? now() : 0;
  const timestamp = now();

  return transaction(() => {
    const result = db
      .prepare(
        `INSERT INTO users
           (username, display_name, pass_hash, email, email_verified_at, password_set,
            role, created_at, last_seen_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?, ?)`,
      )
      .run(
        username,
        displayName,
        hashPassword(password),
        email,
        emailVerifiedAt,
        firstUser ? 'admin' : 'user',
        timestamp,
        timestamp,
      );
    const userId = Number(result.lastInsertRowid);
    insertLink(userId, profile);
    ensureSupportFriend(userId);
    ensureOfficialGroupMember(userId);
    return findUserById(userId);
  });
}

/**
 * 找到这次第三方登录对应的方块盒子账号。
 *
 * 优先级：
 *   1. 这个第三方账号已经绑定过：直接登录那个账号；
 *   2. 发起时浏览器已登录 / 明确点了「绑定」：绑到当前账号；
 *   3. 服务商返回的是已验证邮箱，且站内已经有同邮箱的已验证账号：自动绑过去；
 *   4. 以上都没有：不自动建号，返回 needsAccount = true，
 *      由页面让用户自己选「注册新账号」或「绑定现有账号」（见 createAccountFromProfile）。
 */
export function resolveOAuthUser({ provider, profile, bindUserId = 0, browserUserId = 0 }) {
  const existingUser = findUserByLink(provider, profile.uid);
  if (existingUser) {
    const link = linkRow(provider, profile.uid);
    if (bindUserId && Number(bindUserId) !== Number(existingUser.id)) {
      throw new HttpError(
        409,
        `这个${providerLabel(provider)}账号已经绑定了另一个方块盒子账号：如果那是你的旧账号，`
          + `先登录旧账号解除绑定再回来绑；也可以直接用${providerLabel(provider)}登录那个账号`,
        'oauth_already_linked',
      );
    }
    if (existingUser.status === 'banned') {
      throw new HttpError(403, '这个方块盒子账号已被封禁，无法登录', 'banned');
    }
    if (link) touchLink(link.id);
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now(), existingUser.id);
    return { user: findUserById(existingUser.id), created: false, linked: false };
  }

  const targetId = Number(bindUserId) || Number(browserUserId) || 0;
  if (targetId) {
    const user = findUserById(targetId);
    if (!user) throw new HttpError(401, '登录状态已失效，请重新登录后再试', 'unauthorized');
    if (user.status === 'banned') throw new HttpError(403, '这个方块盒子账号已被封禁，无法登录', 'banned');
    // 并发下同一个第三方账号可能刚被別处绑走：再查一次，避免把别人的绑定覆盖掉
    if (linkRow(provider, profile.uid)) {
      throw new HttpError(
        409,
        `这个${providerLabel(provider)}账号已经绑定了另一个方块盒子账号`,
        'oauth_already_linked',
      );
    }
    insertLink(user.id, profile);
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now(), user.id);
    return { user, created: false, linked: true };
  }

  const mailUser = findUserByVerifiedEmail(profile.email);
  if (mailUser && profile.emailVerified) {
    insertLink(mailUser.id, profile);
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(now(), mailUser.id);
    return { user: mailUser, created: false, linked: true };
  }

  // 没有对应的方块盒子账号：不在这里偷偷建号，交给专门的页面让用户选注册还是绑定
  return { user: null, created: false, linked: false, needsAccount: true, profile };
}

// ────────────────────────────────────────────────────────── 待选择：注册新账号 / 绑定现有账号

/** 把待办（oauth_pending）还原成第三方资料，供创建账号 / 建立绑定复用 */
export function oauthPendingProfile(row) {
  return {
    provider: row.provider,
    uid: row.provider_uid,
    usernameHint: row.username_hint || '',
    displayName: row.display_name || '',
    email: row.email || '',
    emailVerified: !!row.email_verified,
    avatar: row.avatar || '',
  };
}

/** 待办页面上展示的第三方资料（不包含任何令牌） */
export function oauthPendingPublicInfo(row) {
  const meta = providerMeta(row.provider);
  return {
    provider: row.provider,
    provider_name: meta.name,
    display_name: row.display_name || '',
    avatar: row.avatar || '',
    username: uniqueUsername(row.username_hint || row.display_name, row.provider),
    expires_in: Math.max(0, Number(row.expires_at) - now()),
  };
}

/** 记下一次「第三方已授权、还没决定怎么进方块盒子」的待办，返回一次性令牌 */
export function createOAuthPending({ provider, profile, deviceCode = '', nextPath = '/' }) {
  const timestamp = now();
  db.prepare('DELETE FROM oauth_pending WHERE expires_at <= ?').run(timestamp);
  if (deviceCode) db.prepare('DELETE FROM oauth_pending WHERE device_code = ?').run(String(deviceCode));
  const token = randomToken(32);
  const expiresAt = timestamp + config.oauth.pendingTtl;
  db.prepare(
    `INSERT INTO oauth_pending
       (token, provider, provider_uid, username_hint, display_name, avatar, email, email_verified,
        device_code, next_path, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    token,
    provider,
    String(profile.uid || ''),
    String(profile.usernameHint || '').slice(0, 60),
    String(profile.displayName || '').slice(0, DISPLAY_NAME_MAX),
    String(profile.avatar || '').slice(0, 500),
    String(profile.email || '').slice(0, 120),
    profile.emailVerified ? 1 : 0,
    String(deviceCode || ''),
    safeNext(nextPath),
    timestamp,
    expiresAt,
  );
  return {
    token,
    provider,
    provider_uid: String(profile.uid || ''),
    username_hint: String(profile.usernameHint || '').slice(0, 60),
    display_name: String(profile.displayName || '').slice(0, DISPLAY_NAME_MAX),
    avatar: String(profile.avatar || '').slice(0, 500),
    email: String(profile.email || '').slice(0, 120),
    email_verified: profile.emailVerified ? 1 : 0,
    device_code: String(deviceCode || ''),
    next_path: safeNext(nextPath),
    created_at: timestamp,
    expires_at: expiresAt,
  };
}

/** 取还活着的待办；过期就顺手删掉 */
export function liveOAuthPending(token) {
  const key = String(token || '').trim();
  if (!key) return null;
  const row = db.prepare('SELECT * FROM oauth_pending WHERE token = ?').get(key);
  if (!row) return null;
  if (Number(row.expires_at) <= now()) {
    db.prepare('DELETE FROM oauth_pending WHERE token = ?').run(key);
    return null;
  }
  return row;
}

/** 启动器轮询设备码时按 device_code 找待办（包括刚过期、还没清掉的，好给一句明确提示） */
export function oauthPendingByDevice(deviceCode) {
  const code = String(deviceCode || '').trim();
  if (!code) return null;
  return db.prepare('SELECT * FROM oauth_pending WHERE device_code = ?').get(code) || null;
}

export function deleteOAuthPending(token) {
  if (token) db.prepare('DELETE FROM oauth_pending WHERE token = ?').run(String(token));
}

// ────────────────────────────────────────────────────────── 绑定管理

export function listOAuthLinks(userId) {
  return db
    .prepare(
      `SELECT provider, provider_uid, display_name, avatar, created_at, last_login_at
         FROM oauth_links WHERE user_id = ? ORDER BY created_at ASC`,
    )
    .all(Number(userId) || 0)
    .map((row) => ({
      provider: row.provider,
      name: providerLabel(row.provider),
      uid: row.provider_uid,
      display_name: row.display_name || '',
      avatar: row.avatar || '',
      created_at: row.created_at,
      last_login_at: row.last_login_at || 0,
    }));
}

export function unlinkOAuthProvider(userId, provider) {
  const meta = providerMeta(provider);
  const user = findUserById(userId);
  if (!user) throw new HttpError(401, '请先登录', 'unauthorized');

  const links = listOAuthLinks(user.id);
  const target = links.find((item) => item.provider === meta.id);
  if (!target) throw new HttpError(404, `还没有绑定${meta.name}`, 'oauth_not_linked');

  if (user.password_set === 0 && links.length <= 1) {
    throw new HttpError(
      400,
      `这是这个账号唯一的登录方式，请先在「账号设置」里设置密码，再解除${meta.name}绑定`,
      'last_login_method',
    );
  }

  db.prepare('DELETE FROM oauth_links WHERE user_id = ? AND provider = ?').run(user.id, meta.id);
  return listOAuthLinks(user.id);
}
