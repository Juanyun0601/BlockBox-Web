import crypto from 'node:crypto';
import { db, now, paginate, refreshBoardCounts, transaction } from '../db.js';
import {
  HttpError,
  badRequest,
  forbidden,
  notFound,
  readRawBody,
  serializeCookie,
  unauthorized,
} from '../lib/http.js';
import { assertCanPost, createSession, isAdminRole, requireAdmin, sessionCookie } from '../lib/auth.js';
import { enforce, reset } from '../lib/rate-limit.js';
import { text } from '../lib/validate.js';
import { guardBannedWords } from '../lib/banned-words.js';
import { notifyAdminMessage } from '../lib/notify.js';
import { config } from '../config.js';
import { readPublishBody, roomJson } from './lobby.js';
import {
  ACCESS_TTL_SECONDS,
  APP_STATUSES,
  CAPABILITIES,
  CODE_TTL_SECONDS,
  LINK_CARD_STATUSES,
  appById,
  appByClientId,
  appOut,
  approvedScopes,
  bearerToken,
  callbackUrlsOut,
  capabilityByCode,
  capabilityByScope,
  capabilityOut,
  clearLinkCardCache,
  ensureOfficialDevPlatformApp,
  findAccessToken,
  hasApprovedCapability,
  isAppSuspended,
  issueToken,
  issueTokenPair,
  linkCardByApp,
  linkCardForUrl,
  linkCardOut,
  newAuthorizationCode,
  newClientId,
  newClientSecret,
  normalizeColor,
  normalizeDomain,
  publicBaseOf,
  revokeAppTokens,
  revokeTokenRow,
  scopesOf,
  secretMatches,
  secretPrefix,
  sha256,
  tokenByRaw,
  validCallbackUrl,
  validHttpsUrl,
} from '../lib/dev.js';

/**
 * 开发者平台接口（docs/开发者平台-API.md）：
 * - 控制台（Cookie 登录）：/api/dev/capabilities、/api/dev/overview、/api/dev/apps…
 * - OAuth：/api/dev/oauth/authorize|token|userinfo|revoke
 * - 六项能力 API：/api/dev/v1/*
 * - 审核台：/api/admin/dev/*
 *
 * 第三方服务器来调的三个 OAuth 端点和 /api/dev/v1/ 在 index.js 的 humanGateExempt 里放行，
 * 控制台接口和授权页仍然要过滑块。
 */

const WORK_BOARDS = {
  plugin: '',
  guide: '',
  general: '',
  'website-nav': 'website',
  'server-nav': 'server',
};

const LOBBY_TTL_SECONDS = 120;

/** 带附加字段的业务错误（index.js 会把这些字段一并写进 JSON） */
function devError(status, message, code, extra = null) {
  const error = new HttpError(status, message, code);
  if (extra) error.extra = extra;
  return error;
}

function idOf(value) {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : 0;
}

/** 控制台接口：登录 + 只能操作自己的应用（管理员可以管理任意应用） */
function requireDevUser(ctx) {
  if (!ctx.user) throw devError(401, '请先登录方块盒子账号', 'login_required');
  return ctx.user;
}

function requireAppForUser(ctx) {
  const user = requireDevUser(ctx);
  const app = appById(idOf(ctx.params.id));
  if (!app) throw notFound('应用不存在');
  if (app.owner_id !== user.id && !isAdminRole(user.role)) {
    throw forbidden('只能管理自己的应用');
  }
  return { user, app };
}

/** 应用字段校验：创建与编辑共用一份口径 */
function readAppName(value) {
  return text(value, { field: '应用名称', min: 2, max: 40 });
}

function readAppDescription(value) {
  return text(value, { field: '应用简介', max: 200, optional: true });
}

function readOptionalHttps(value, field) {
  const raw = String(value == null ? '' : value).trim();
  if (!raw) return '';
  if (!validHttpsUrl(raw)) throw badRequest(`${field}要是 https 地址（最多 300 字）`);
  return raw;
}

/** 回调地址：≤5 条、每条 ≤300、必须 https（本地 127.0.0.1 / localhost 可 http）、不能重复 */
function readCallbackUrls(input) {
  if (!Array.isArray(input)) throw badRequest('回调地址格式不正确');
  if (input.length > 5) throw badRequest('回调地址最多 5 条');
  const urls = [];
  for (const item of input) {
    const value = String(item == null ? '' : item).trim();
    if (!value) continue;
    if (value.length > 300) throw badRequest('单条回调地址最多 300 字');
    const valid = validCallbackUrl(value);
    if (!valid) {
      throw badRequest('回调地址必须是 https（本地开发可用 http://127.0.0.1 或 http://localhost）', 'invalid_redirect_uri');
    }
    if (!urls.includes(valid)) urls.push(valid);
  }
  return urls;
}

function newUniqueClientId() {
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const value = newClientId();
    if (!db.prepare('SELECT 1 FROM dev_apps WHERE client_id = ?').get(value)) return value;
  }
  throw new HttpError(500, '生成 client_id 失败，请稍后再试', 'client_id_failed');
}

// ---------------------------------------------------------------- OAuth 参数

function splitScopes(raw) {
  return [...new Set(
    String(raw == null ? '' : raw)
      .split(/[\s,]+/)
      .map((item) => item.trim())
      .filter(Boolean),
  )];
}

function scopeText(list) {
  return [...new Set(list)].join(' ');
}

/** GET 的 URLSearchParams 与 POST 的 body 都收成同一个 getter */
function paramGetter(source) {
  if (source && typeof source.get === 'function') return (key) => source.get(key);
  return (key) => (source && source[key] !== undefined && source[key] !== null ? String(source[key]) : '');
}

/**
 * 校验授权请求：client / response_type / redirect_uri / scope / PKCE。
 * 返回 { app, requested, granted, state, challenge, redirectUri, responseType, rawScope }。
 */
function readAuthorizeRequest(get) {
  const clientId = String(get('client_id') || '').trim();
  const redirectUri = String(get('redirect_uri') || '').trim();
  const responseType = String(get('response_type') || 'code').trim() || 'code';
  const rawScope = String(get('scope') || '').trim();
  const state = String(get('state') || '').trim().slice(0, 300);
  const challenge = String(get('code_challenge') || '').trim();
  const method = String(get('code_challenge_method') || '').trim();

  if (!clientId) throw badRequest('缺少 client_id', 'invalid_client');
  const app = appByClientId(clientId);
  if (!app) throw badRequest('client_id 不正确', 'invalid_client');
  if (isAppSuspended(app)) {
    throw devError(403, '应用已被下架，暂时不能发起授权', 'app_suspended', { status: 'suspended' });
  }
  if (!hasApprovedCapability(app.id, 'oauth_login')) {
    throw devError(403, '该应用还没有通过「论坛 OAuth 登录」能力，暂时不能发起授权', 'capability_required', {
      capability: 'oauth_login',
    });
  }
  if (responseType !== 'code') {
    throw badRequest('只支持 response_type=code', 'unsupported_response_type');
  }
  const registered = callbackUrlsOut(app.callback_urls);
  if (!redirectUri || !registered.includes(redirectUri)) {
    throw badRequest('回调地址不在应用登记的白名单里', 'invalid_redirect_uri');
  }

  const requested = splitScopes(rawScope || 'user:read');
  const unknown = requested.filter((scope) => !capabilityByScope(scope));
  if (unknown.length) throw badRequest(`不认识的 scope：${unknown.join(', ')}`, 'invalid_scope');

  if (challenge) {
    if (method && method !== 'S256') throw badRequest('PKCE 只支持 S256', 'invalid_request');
    if (!/^[A-Za-z0-9_-]{43,128}$/.test(challenge)) throw badRequest('code_challenge 格式不正确', 'invalid_request');
  }

  // 最终 scope = 请求 scope ∩ 已通过能力的 scope，且必须包含 user:read
  const allowed = new Set(approvedScopes(app.id));
  const granted = requested.filter((scope) => allowed.has(scope));
  if (!granted.includes('user:read')) granted.unshift('user:read');

  return { app, redirectUri, responseType, rawScope, state, challenge, requested, granted };
}

function scopeDetails(list) {
  return list.map((scope) => {
    const meta = capabilityByScope(scope) || {};
    return { scope, capability: meta.capability || '', name: meta.name || scope };
  });
}

/** 在回调地址上追加参数（保留原有 query） */
function redirectWith(redirectUri, params) {
  const target = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') continue;
    target.searchParams.set(key, String(value));
  }
  return target.toString();
}

// ---------------------------------------------------------------- token 端点请求体

function contentTypeOf(req) {
  return String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
}

/** token 端点要同时吃 JSON 和 x-www-form-urlencoded（index 的 ctx.json 只收 JSON） */
async function readTokenBody(req) {
  const type = contentTypeOf(req);
  const raw = await readRawBody(req);
  const rawText = raw.toString('utf8');

  if (type === 'application/x-www-form-urlencoded' || (!type && rawText.includes('='))) {
    const params = new URLSearchParams(rawText);
    const body = {};
    for (const [key, value] of params) body[key] = value;
    return body;
  }
  if (!type || type === 'application/json') {
    if (!rawText.trim()) return {};
    let parsed;
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw badRequest('请求内容不是合法的 JSON');
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw badRequest('请求内容必须是 JSON 对象');
    }
    return parsed;
  }
  throw new HttpError(415, '请求内容必须是 application/json 或 application/x-www-form-urlencoded', 'unsupported_media_type');
}

/** HTTP Basic 里的 client_id / client_secret（OAuth 规范要求先 URL 解码） */
function basicClient(req) {
  const header = String(req.headers.authorization || '').trim();
  const match = /^Basic\s+(.+)$/i.exec(header);
  if (!match) return null;
  let decoded;
  try {
    decoded = Buffer.from(match[1], 'base64').toString('utf8');
  } catch {
    return null;
  }
  const index = decoded.indexOf(':');
  if (index < 0) return null;
  const safeDecode = (value) => {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  };
  return {
    clientId: safeDecode(decoded.slice(0, index)),
    clientSecret: safeDecode(decoded.slice(index + 1)),
  };
}

function authenticateClient(body, req) {
  const basic = basicClient(req);
  const clientId = String(basic ? basic.clientId : body.client_id || '').trim();
  const clientSecret = String(basic ? basic.clientSecret : body.client_secret || '');
  if (!clientId) throw badRequest('缺少 client_id', 'invalid_client');
  const app = appByClientId(clientId);
  if (!app) throw badRequest('client_id 或 client_secret 不正确', 'invalid_client');
  return { app, clientSecret };
}

function requireClientSecret(app, clientSecret) {
  if (!clientSecret || !secretMatches(clientSecret, app.client_secret_hash)) {
    throw badRequest('client_id 或 client_secret 不正确', 'invalid_client');
  }
}

function tokenResponse(pair, scope) {
  return {
    access_token: pair.access.token,
    token_type: 'Bearer',
    expires_in: ACCESS_TTL_SECONDS,
    refresh_token: pair.refresh ? pair.refresh.token : undefined,
    scope,
  };
}

/** authorization_code / refresh_token / client_credentials 三种 grant */
async function issueTokensForRequest(ctx) {
  const body = await readTokenBody(ctx.req);
  const grantType = String(body.grant_type || '').trim();
  if (!grantType) throw badRequest('缺少 grant_type', 'invalid_request');

  const { app, clientSecret } = authenticateClient(body, ctx.req);
  if (isAppSuspended(app)) {
    throw devError(403, '应用已被下架，暂时不能换取令牌', 'app_suspended', { status: 'suspended' });
  }

  if (grantType === 'authorization_code') {
    const codeRaw = String(body.code || '').trim();
    if (!codeRaw) throw badRequest('缺少 code', 'invalid_grant');
    const codeRow = db.prepare('SELECT * FROM dev_oauth_codes WHERE code = ?').get(codeRaw);
    if (!codeRow) throw badRequest('授权码无效或已过期', 'invalid_grant');
    if (Number(codeRow.app_id) !== app.id) throw badRequest('授权码不属于这个应用', 'invalid_grant');
    if (Number(codeRow.used_at || 0) > 0) throw badRequest('授权码已经用过了', 'invalid_grant');
    if (Number(codeRow.expires_at || 0) <= now()) throw badRequest('授权码已过期', 'invalid_grant');

    const redirectUri = String(body.redirect_uri || '').trim();
    if (redirectUri !== codeRow.redirect_uri) {
      throw badRequest('redirect_uri 与授权时不一致', 'invalid_redirect_uri');
    }

    if (codeRow.code_challenge) {
      const verifier = String(body.code_verifier || '').trim();
      if (!verifier) throw badRequest('缺少 code_verifier', 'invalid_grant');
      const digest = crypto.createHash('sha256').update(verifier).digest('base64url');
      if (digest !== codeRow.code_challenge) {
        throw badRequest('code_verifier 与授权时的 code_challenge 不一致', 'invalid_grant');
      }
      // PKCE 客户端可以不提供密钥；给了就必须对
      if (clientSecret) requireClientSecret(app, clientSecret);
    } else {
      requireClientSecret(app, clientSecret);
    }

    const used = db
      .prepare('UPDATE dev_oauth_codes SET used_at = ? WHERE code = ? AND used_at = 0')
      .run(now(), codeRaw);
    if (!Number(used.changes)) throw badRequest('授权码已经用过了', 'invalid_grant');

    const pair = issueTokenPair({ appId: app.id, userId: codeRow.user_id, scope: codeRow.scope });
    return tokenResponse(pair, codeRow.scope);
  }

  if (grantType === 'refresh_token') {
    requireClientSecret(app, clientSecret);
    const refreshRaw = String(body.refresh_token || '').trim();
    if (!refreshRaw) throw badRequest('缺少 refresh_token', 'invalid_grant');
    const row = tokenByRaw(refreshRaw);
    if (!row || row.kind !== 'refresh') throw badRequest('刷新令牌无效或已过期', 'invalid_grant');
    if (Number(row.app_id) !== app.id) throw badRequest('刷新令牌不属于这个应用', 'invalid_grant');
    if (Number(row.revoked_at || 0) > 0) throw badRequest('刷新令牌已被撤销', 'invalid_grant');
    if (Number(row.expires_at || 0) <= now()) throw badRequest('刷新令牌已过期', 'invalid_grant');

    // 刷新即轮换：旧 refresh 立刻作废，避免被重复使用
    revokeTokenRow(row);
    const pair = issueTokenPair({ appId: app.id, userId: row.user_id, scope: row.scope });
    return tokenResponse(pair, row.scope);
  }

  if (grantType === 'client_credentials') {
    requireClientSecret(app, clientSecret);
    const requested = splitScopes(body.scope);
    // 先拦不认识的 scope
    const unknown = requested.filter((scope) => !capabilityByScope(scope));
    if (unknown.length) throw badRequest(`不认识的 scope：${unknown.join(', ')}`, 'invalid_scope');
    // client_credentials 只能拿只读 scope
    const nonRead = requested.filter((scope) => !['projection:read', 'lobby:read', 'link:card'].includes(scope));
    if (nonRead.length) {
      throw badRequest('client_credentials 只能申请只读权限（projection:read / lobby:read / link:card）', 'invalid_scope');
    }
    const approved = new Set(approvedScopes(app.id));
    const granted = requested.length
      ? requested.filter((scope) => approved.has(scope))
      : [...approved].filter((scope) => ['projection:read', 'lobby:read', 'link:card'].includes(scope));
    if (!granted.length) throw badRequest('应用还没有获批任何可用的只读能力', 'invalid_scope');
    if (requested.length && granted.length !== requested.length) {
      throw badRequest('请求的 scope 里有应用还没有通过的能力', 'invalid_scope');
    }
    const access = issueToken({ appId: app.id, userId: 0, scope: scopeText(granted), kind: 'access' });
    return tokenResponse({ access, refresh: null }, scopeText(granted));
  }

  throw badRequest('不支持的 grant_type', 'unsupported_grant_type');
}

// ---------------------------------------------------------------- v1 鉴权

/** 用 Bearer 令牌鉴权：检查下架 / scope / 能力，并按令牌限流 */
function requireAccessToken(ctx, capability = '') {
  const raw = bearerToken(ctx.req.headers.authorization);
  if (!raw) throw unauthorized('请提供 Bearer 访问令牌', 'login_required');
  const row = findAccessToken(raw);
  if (!row) throw unauthorized('访问令牌无效或已过期', 'invalid_token');
  if (row.app_status === 'suspended') {
    throw devError(403, '应用已被下架，所有能力暂时不可用', 'app_suspended', { status: 'suspended' });
  }
  const scopes = scopesOf(row);
  if (capability) {
    const meta = capabilityByCode(capability);
    if (!meta) throw badRequest('能力不存在', 'validation_failed');
    const allowed = scopes.includes(meta.scope) && hasApprovedCapability(row.app_id, capability);
    if (!allowed) {
      throw devError(403, `缺少能力：${meta.name}（${meta.scope}）`, 'capability_required', {
        capability,
        scope: meta.scope,
      });
    }
  }
  enforce(`dev:v1:${row.token_hash}`, 120, 60 * 1000, '请求太频繁，请稍后再试');
  return row;
}

function userOfToken(tokenRow) {
  if (!Number(tokenRow.user_id)) return null;
  const row = db
    .prepare('SELECT id, username, display_name, avatar, bio, created_at, status FROM users WHERE id = ?')
    .get(Number(tokenRow.user_id));
  return row || null;
}

/** v1 所有响应统一带 app / user / scopes */
function v1Payload(tokenRow, extra = {}) {
  const user = userOfToken(tokenRow);
  return {
    app: { id: tokenRow.app_id, name: tokenRow.app_name },
    user: user
      ? {
          id: user.id,
          username: user.username,
          display_name: user.display_name || user.username,
          avatar: user.avatar || '',
        }
      : null,
    scopes: scopesOf(tokenRow),
    ...extra,
  };
}

/** 发布类接口的账号：必须是人，而且要能发帖 */
function requirePublishingUser(tokenRow) {
  if (!Number(tokenRow.user_id)) {
    throw forbidden('client_credentials 令牌没有用户身份，不能代替用户发布内容', 'forbidden');
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(tokenRow.user_id));
  if (!user) throw unauthorized('授权账号不存在', 'invalid_token');
  assertCanPost(user, 'thread');
  return user;
}

function threadUrlOf(req, threadId) {
  return `${publicBaseOf(req, config.publicOrigin)}/thread.html?id=${Number(threadId)}`;
}

function readWorksTags(input) {
  if (input === undefined || input === null) return [];
  const raw = Array.isArray(input) ? input : String(input).split(/[,，、\s]+/);
  const tags = [];
  for (const item of raw) {
    const tag = String(item).trim().replace(/^#+/, '').slice(0, 12);
    if (!tag) continue;
    if (!tags.includes(tag)) tags.push(tag);
    if (tags.length >= 4) break;
  }
  return tags;
}

function readWorksLinks(input) {
  if (input === undefined || input === null) return [];
  if (!Array.isArray(input)) throw badRequest('相关链接格式不正确');
  if (input.length > 6) throw badRequest('相关链接最多 6 条');
  const links = [];
  for (const item of input) {
    if (!item || typeof item !== 'object') throw badRequest('相关链接格式不正确');
    const url = String(item.url || '').trim().slice(0, 500);
    if (!url) continue;
    if (!/^https?:\/\/\S+$/i.test(url)) {
      throw badRequest('相关链接要以 http:// 或 https:// 开头');
    }
    if (links.some((link) => link.url.toLowerCase() === url.toLowerCase())) continue;
    links.push({ label: String(item.label || '').trim().slice(0, 20) || '链接', url });
    if (links.length >= 6) break;
  }
  return links;
}

const ROOM_SELECT = `
  SELECT r.*, u.username AS owner_username, u.display_name AS owner_display_name,
         u.avatar AS owner_avatar
    FROM lobby_rooms r
    JOIN users u ON u.id = r.owner_id`;

// ---------------------------------------------------------------- 平台统一登录

/** 授权码落库（授权页同意 / trusted 自动同意 / 平台登录共用），返回 code 明文 */
function createAuthorizationCode({ app, userId, redirectUri, granted, challenge, state }) {
  const code = newAuthorizationCode();
  const timestamp = now();
  db.prepare(
    `INSERT INTO dev_oauth_codes
       (code, app_id, user_id, redirect_uri, scope, code_challenge, expires_at, used_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
  ).run(
    code,
    app.id,
    userId,
    redirectUri,
    scopeText(granted),
    challenge,
    timestamp + CODE_TTL_SECONDS,
    timestamp,
  );
  return { code, redirectUrl: redirectWith(redirectUri, { code, state }) };
}

/**
 * 平台登录的 next：只接受站内相对路径（含 query），其余一律回控制台。
 * 外部地址不在这里放行——回不要回论坛域的承诺由白名单式 redirect_uri 保证。
 */
function platformNext(value) {
  const raw = String(value == null ? '' : value).trim();
  const fallback = '/dev/console.html';
  if (!raw) return fallback;
  if (!raw.startsWith('/') || raw.startsWith('//') || raw.includes('\\')) return fallback;
  if (raw.startsWith('/verify.html')) return fallback;
  return raw;
}

/** 这次请求的站点源（Origin 头优先，其次 Host 推断），用来匹配已登记回调 */
function requestOriginOf(ctx) {
  const header = String(ctx.req.headers.origin || '').trim().replace(/\/+$/, '');
  if (/^https?:\/\/[^/]+$/i.test(header)) return header;
  const forwarded = String(ctx.req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = (config.trustProxy && forwarded) || (ctx.req.socket.encrypted ? 'https' : 'http');
  return `${proto}://${String(ctx.req.headers.host || '127.0.0.1')}`;
}

/** 平台登录用哪个回调：显式传的必须在白名单；否则按请求源 → PUBLIC_ORIGIN → 第一条 */
function platformRedirectUri(ctx, app, requested) {
  const urls = callbackUrlsOut(app.callback_urls);
  const wanted = String(requested == null ? '' : requested).trim();
  if (wanted) {
    if (!urls.includes(wanted)) {
      throw badRequest('回调地址不在应用登记的白名单里', 'invalid_redirect_uri');
    }
    return wanted;
  }
  const origin = requestOriginOf(ctx);
  const matched = urls.find((item) => {
    try {
      return new URL(item).origin === origin;
    } catch {
      return false;
    }
  });
  if (matched) return matched;
  const publicOrigin = String(config.publicOrigin || '').replace(/\/+$/, '');
  if (publicOrigin) {
    const hit = urls.find((item) => item.startsWith(`${publicOrigin}/`));
    if (hit) return hit;
  }
  if (urls.length) return urls[0];
  throw badRequest('应用还没有登记可用的回调地址', 'invalid_redirect_uri');
}

/** 平台登录用官方应用：启动引导可能因为当时还没有用户而跳过，所以这里按需补建。
 * 已存在就原样返回（包括被管理员下架的状态），不要把下架悄悄恢复。
 */
function officialPlatformApp() {
  const existing = appByClientId(config.devPlatform.clientId);
  if (existing) return existing;
  const ensured = ensureOfficialDevPlatformApp();
  return ensured ? ensured.app : null;
}

// 平台登录 state 与浏览器绑定：start 时种下，session 时比对，防止登录 CSRF
// （攻击者拿自己的 code+state 把受害者登进攻击者账号）。
const SSO_STATE_COOKIE = 'bbf_sso_state';

function ssoStateCookie(state) {
  return serializeCookie(SSO_STATE_COOKIE, state, {
    maxAge: CODE_TTL_SECONDS,
    path: '/',
    sameSite: 'Lax',
    secure: config.secureCookie,
  });
}

/** 清掉绑定 Cookie；sessionCookie 可能已经写过 bbf_sid，这里必须追加而不是覆盖 */
function clearSsoStateCookie(res) {
  const cookie = serializeCookie(SSO_STATE_COOKIE, '', {
    maxAge: 0,
    path: '/',
    sameSite: 'Lax',
    secure: config.secureCookie,
  });
  const existing = res.getHeader('set-cookie');
  if (!existing) {
    res.setHeader('set-cookie', cookie);
    return;
  }
  const list = Array.isArray(existing) ? existing.slice() : [String(existing)];
  list.push(cookie);
  res.setHeader('set-cookie', list);
}

export default function register(router) {
  // ================================================================ 控制台

  // 能力目录（公开；页面画六张能力卡用）
  router.get('/api/dev/capabilities', async () => ({
    items: CAPABILITIES.map((item) => ({
      capability: item.capability,
      name: item.name,
      scope: item.scope,
      description: item.description,
    })),
  }));

  // 首页公开统计
  router.get('/api/dev/overview', async () => {
    const timestamp = now();
    const apps = db.prepare('SELECT COUNT(*) AS n FROM dev_apps').get().n;
    const approvedApps = db
      .prepare('SELECT COUNT(DISTINCT app_id) AS n FROM dev_app_capabilities WHERE status = ?')
      .get('approved').n;
    const approvedCapabilities = db
      .prepare('SELECT COUNT(*) AS n FROM dev_app_capabilities WHERE status = ?')
      .get('approved').n;
    const lobbyRooms = db
      .prepare('SELECT COUNT(*) AS n FROM lobby_rooms WHERE heartbeat_at >= ?')
      .get(timestamp - LOBBY_TTL_SECONDS).n;
    const projections = db
      .prepare(
        `SELECT COUNT(*) AS n FROM threads t
           JOIN thread_schematics ts ON ts.thread_id = t.id
          WHERE t.deleted = 0`,
      )
      .get().n;
    return {
      apps,
      approved_apps: approvedApps,
      approved_capabilities: approvedCapabilities,
      capabilities: { approved: approvedCapabilities },
      lobby_rooms: lobbyRooms,
      projections,
      updated_at: timestamp,
    };
  });

  // 我的应用列表
  router.get('/api/dev/apps', async (ctx) => {
    const user = requireDevUser(ctx);
    const rows = db
      .prepare('SELECT * FROM dev_apps WHERE owner_id = ? ORDER BY created_at DESC, id DESC')
      .all(user.id);
    return { items: rows.map((row) => appOut(row)) };
  });

  // 创建应用：一次性返回 client_secret
  router.post('/api/dev/apps', async (ctx) => {
    const user = requireDevUser(ctx);
    enforce(`dev:app:create:${user.id}`, 10, 24 * 60 * 60 * 1000, '创建应用太频繁，明天再试');

    const body = await ctx.json();
    const name = readAppName(body.name);
    const description = readAppDescription(body.description);
    const homepage = readOptionalHttps(body.homepage, '主页');
    const icon = readOptionalHttps(body.icon, '图标');
    const callbackUrls = body.callback_urls === undefined ? [] : readCallbackUrls(body.callback_urls);

    const secret = newClientSecret();
    const timestamp = now();
    const inserted = db
      .prepare(
        `INSERT INTO dev_apps
           (owner_id, name, description, homepage, icon, callback_urls, client_id,
            client_secret_hash, client_secret_prefix, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?)`,
      )
      .run(
        user.id,
        name,
        description,
        homepage,
        icon,
        JSON.stringify(callbackUrls),
        newUniqueClientId(),
        sha256(secret),
        secretPrefix(secret),
        timestamp,
        timestamp,
      );

    const app = appById(Number(inserted.lastInsertRowid));
    return { app: appOut(app), client_secret: secret };
  });

  // 应用详情
  router.get('/api/dev/apps/:id', async (ctx) => {
    const { app } = requireAppForUser(ctx);
    return { app: appOut(app) };
  });

  // 编辑应用
  router.patch('/api/dev/apps/:id', async (ctx) => {
    const { app } = requireAppForUser(ctx);
    const body = await ctx.json();

    const fields = [];
    const params = [];
    if (body.name !== undefined) {
      fields.push('name = ?');
      params.push(readAppName(body.name));
    }
    if (body.description !== undefined) {
      fields.push('description = ?');
      params.push(readAppDescription(body.description));
    }
    if (body.homepage !== undefined) {
      fields.push('homepage = ?');
      params.push(readOptionalHttps(body.homepage, '主页'));
    }
    if (body.icon !== undefined) {
      fields.push('icon = ?');
      params.push(readOptionalHttps(body.icon, '图标'));
    }
    if (body.callback_urls !== undefined) {
      fields.push('callback_urls = ?');
      params.push(JSON.stringify(readCallbackUrls(body.callback_urls)));
    }
    if (fields.length) {
      fields.push('updated_at = ?');
      params.push(now(), app.id);
      db.prepare(`UPDATE dev_apps SET ${fields.join(', ')} WHERE id = ?`).run(...params);
    }
    return { app: appOut(appById(app.id)) };
  });

  // 删除应用（能力 / 令牌 / 授权码 / 卡片由外键级联清理）
  router.delete('/api/dev/apps/:id', async (ctx) => {
    const { app } = requireAppForUser(ctx);
    transaction(() => {
      db.prepare('DELETE FROM dev_tokens WHERE app_id = ?').run(app.id);
      db.prepare('DELETE FROM dev_oauth_codes WHERE app_id = ?').run(app.id);
      db.prepare('DELETE FROM dev_apps WHERE id = ?').run(app.id);
    });
    clearLinkCardCache();
    return { ok: true };
  });

  // 重置密钥：旧密钥立即失效，令牌一并作废
  router.post('/api/dev/apps/:id/secret/rotate', async (ctx) => {
    const { app } = requireAppForUser(ctx);
    const secret = newClientSecret();
    db.prepare('UPDATE dev_apps SET client_secret_hash = ?, client_secret_prefix = ?, updated_at = ? WHERE id = ?').run(
      sha256(secret),
      secretPrefix(secret),
      now(),
      app.id,
    );
    revokeAppTokens(app.id);
    return { app: appOut(appById(app.id)), client_secret: secret };
  });

  // 申请能力（被拒后可重提）
  router.post('/api/dev/apps/:id/capabilities', async (ctx) => {
    const { app } = requireAppForUser(ctx);
    enforce(`dev:capability:${app.id}`, 30, 24 * 60 * 60 * 1000, '申请能力太频繁，明天再试');

    const body = await ctx.json();
    const meta = capabilityByCode(body.capability);
    if (!meta) throw badRequest('能力不存在', 'validation_failed');
    const reason = text(body.reason, { field: '申请理由', min: 2, max: 500 });
    const existing = db
      .prepare('SELECT * FROM dev_app_capabilities WHERE app_id = ? AND capability = ?')
      .get(app.id, meta.capability);
    if (existing && existing.status === 'approved') {
      throw badRequest('这个能力已经通过了，不用重复申请', 'already_approved');
    }
    if (existing && existing.status === 'pending') {
      throw badRequest('这个能力正在审核中，请耐心等待', 'already_pending');
    }

    const timestamp = now();
    if (existing) {
      db.prepare(
        `UPDATE dev_app_capabilities
            SET status = 'pending', reason = ?, review_note = '', reviewed_by = NULL,
                reviewed_at = 0, updated_at = ?
          WHERE id = ?`,
      ).run(reason, timestamp, existing.id);
    } else {
      db.prepare(
        `INSERT INTO dev_app_capabilities
           (app_id, capability, status, reason, review_note, config, created_at, updated_at)
         VALUES (?, ?, 'pending', ?, '', '{}', ?, ?)`,
      ).run(app.id, meta.capability, reason, timestamp, timestamp);
    }

    const row = db
      .prepare('SELECT * FROM dev_app_capabilities WHERE app_id = ? AND capability = ?')
      .get(app.id, meta.capability);
    return { capability: capabilityOut(row), app: appOut(appById(app.id)) };
  });

  // 链接卡片：需 link_card 已通过；每次保存都回到 pending 等审核
  router.put('/api/dev/apps/:id/link-card', async (ctx) => {
    const { app } = requireAppForUser(ctx);
    if (!hasApprovedCapability(app.id, 'link_card')) {
      throw devError(403, '需要先通过「网站链接专属卡片」能力', 'capability_required', { capability: 'link_card' });
    }

    const body = await ctx.json();
    const domain = normalizeDomain(body.domain);
    const title = text(body.title, { field: '卡片标题', min: 1, max: 40 });
    const description = text(body.description, { field: '卡片简介', max: 200, optional: true });
    const iconRaw = String(body.icon == null ? '' : body.icon).trim();
    const icon = iconRaw ? validHttpsUrl(iconRaw) : '';
    if (iconRaw && !icon) throw badRequest('卡片图标要是 https 地址（最多 300 字）');
    const color = normalizeColor(body.color);
    const badge = text(body.badge, { field: '徽章', max: 12, optional: true });

    const taken = db
      .prepare('SELECT id FROM dev_link_cards WHERE domain = ? AND app_id != ?')
      .get(domain, app.id);
    if (taken) throw badRequest('这个域名已经绑在别的应用上了', 'domain_taken');

    const timestamp = now();
    const existing = linkCardByApp(app.id);
    if (existing) {
      db.prepare(
        `UPDATE dev_link_cards
            SET domain = ?, title = ?, description = ?, icon = ?, color = ?, badge = ?,
                status = 'pending', review_note = '', updated_at = ?
          WHERE id = ?`,
      ).run(domain, title, description, icon, color, badge, timestamp, existing.id);
    } else {
      db.prepare(
        `INSERT INTO dev_link_cards
           (app_id, domain, title, description, icon, color, badge, status, review_note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', '', ?, ?)`,
      ).run(app.id, domain, title, description, icon, color, badge, timestamp, timestamp);
    }
    clearLinkCardCache();
    return { card: linkCardOut(linkCardByApp(app.id)), app: appOut(appById(app.id)) };
  });

  // ================================================================ OAuth

  // 授权页数据。trusted 应用（官方站点）对已登录用户直接发码，前端看到 auto_redirect 就立即跳走，
  // 不展示同意按钮；普通应用保持原来的同意页。
  router.get('/api/dev/oauth/authorize', async (ctx) => {
    enforce(`dev:authorize:get:${ctx.ip}`, 60, 60 * 1000, '请求太频繁，请稍后再试');
    const user = requireDevUser(ctx);
    const request = readAuthorizeRequest(paramGetter(ctx.url.searchParams));
    const owner = db
      .prepare('SELECT id, username, display_name, avatar FROM users WHERE id = ?')
      .get(request.app.owner_id);

    const payload = {
      app: {
        name: request.app.name,
        icon: request.app.icon || '',
        homepage: request.app.homepage || '',
        owner: owner ? owner.display_name || owner.username : '',
        trusted: !!request.app.trusted,
      },
      user: {
        id: user.id,
        username: user.username,
        display_name: user.display_name || user.username,
        avatar: user.avatar || '',
      },
      requested_scopes: scopeDetails(request.requested),
      granted_scopes: request.granted,
      redirect_uri: request.redirectUri,
      state: request.state,
      pkce: !!request.challenge,
      params: {
        client_id: request.app.client_id,
        redirect_uri: request.redirectUri,
        response_type: request.responseType,
        scope: request.rawScope || 'user:read',
        state: request.state,
        code_challenge: request.challenge,
        code_challenge_method: request.challenge ? 'S256' : '',
      },
    };

    if (request.app.trusted) {
      const issued = createAuthorizationCode({
        app: request.app,
        userId: user.id,
        redirectUri: request.redirectUri,
        granted: request.granted,
        challenge: request.challenge,
        state: request.state,
      });
      return {
        ...payload,
        trusted: true,
        auto_redirect: true,
        redirect_url: issued.redirectUrl,
        expires_in: CODE_TTL_SECONDS,
      };
    }
    return { ...payload, trusted: false, auto_redirect: false };
  });

  // 同意 / 拒绝：返回要跳回的地址
  router.post('/api/dev/oauth/authorize', async (ctx) => {
    enforce(`dev:authorize:post:${ctx.ip}`, 30, 60 * 1000, '操作太频繁，请稍后再试');
    const user = requireDevUser(ctx);
    const body = await ctx.json();
    const request = readAuthorizeRequest(paramGetter(body));

    const decision = String(body.decision || 'allow').trim();
    if (decision === 'deny') {
      return { redirect_url: redirectWith(request.redirectUri, { error: 'access_denied', state: request.state }) };
    }
    if (decision !== 'allow') throw badRequest('decision 只能是 allow 或 deny', 'validation_failed');

    const issued = createAuthorizationCode({
      app: request.app,
      userId: user.id,
      redirectUri: request.redirectUri,
      granted: request.granted,
      challenge: request.challenge,
      state: request.state,
    });

    return {
      redirect_url: issued.redirectUrl,
      expires_in: CODE_TTL_SECONDS,
    };
  });

  // 平台统一登录第一步：生成 state + PKCE，返回论坛授权页地址。
  // （浏览器随后打开 authorize_url：trusted 应用自动发码，回跳 /dev/oauth-callback.html）
  router.post('/api/dev/oauth/platform/start', async (ctx) => {
    const user = requireDevUser(ctx);
    enforce(`dev:sso:start:${user.id}`, 30, 60 * 1000, '发起登录太频繁，请稍后再试');

    const app = officialPlatformApp();
    if (!app) throw badRequest('开发者平台官方应用还没准备好，请稍后再试', 'app_not_ready');
    if (isAppSuspended(app)) {
      throw devError(403, '应用已被下架，暂时不能发起登录', 'app_suspended', { status: 'suspended' });
    }
    if (!hasApprovedCapability(app.id, 'oauth_login')) {
      throw devError(403, '应用还没有通过 OAuth 登录能力', 'capability_required', { capability: 'oauth_login' });
    }

    const body = await ctx.json();
    const next = platformNext(body.next);
    const redirectUri = platformRedirectUri(ctx, app, body.redirect_uri);

    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const state = crypto.randomBytes(32).toString('base64url');
    const timestamp = now();
    db.prepare(
      `INSERT INTO dev_sso_states (state, app_id, verifier, redirect_uri, next, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(state, app.id, verifier, redirectUri, next, timestamp, timestamp + CODE_TTL_SECONDS);

    const query = new URLSearchParams({
      client_id: app.client_id,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'user:read',
      state,
      code_challenge: challenge,
      code_challenge_method: 'S256',
    });
    // state 同时写进 HttpOnly Cookie：callback 换会话时必须由同一浏览器带回，
    // 攻击者伪造的 code+state 因为在受害者浏览器里没有这条 Cookie 会被拒绝。
    ctx.res.setHeader('set-cookie', ssoStateCookie(state));
    return { authorize_url: `/dev/authorize.html?${query.toString()}` };
  });

  // 平台统一登录第二步：回调页拿 code + state 换论坛会话（Set-Cookie bbf_sid）。
  // 防登录 CSRF：state 必须与 start 时写进当前浏览器 HttpOnly Cookie 的值一致，
  // 攻击者拿自己的 code+state 诱导受害者提交时，浏览器没有对应 Cookie，会直接拒绝。
  router.post('/api/dev/oauth/platform/session', async (ctx) => {
    enforce(`dev:sso:session:${ctx.ip}`, 60, 60 * 1000, '请求太频繁，请稍后再试');

    try {
      const body = await ctx.json();
      const state = String(body.state || '').trim();
      const codeRaw = String(body.code || '').trim();
      const cookieState = String(ctx.cookies[SSO_STATE_COOKIE] || '').trim();
      if (!state || !codeRaw) throw badRequest('缺少 code 或 state', 'invalid_request');
      // 先比对浏览器绑定 Cookie；不匹配时 DB 里的 state 原样保留，用户重新发起登录即可
      if (!cookieState || cookieState !== state) {
        throw badRequest('登录请求与当前浏览器不匹配，请重新登录', 'invalid_request');
      }

      const row = db.prepare('SELECT * FROM dev_sso_states WHERE state = ?').get(state);
      if (!row) throw badRequest('登录请求已过期，请重新发起', 'state_expired');
      // 一次性：取到就删，重复使用 / 并发重放都按过期处理
      db.prepare('DELETE FROM dev_sso_states WHERE state = ?').run(state);
      if (Number(row.expires_at || 0) <= now()) throw badRequest('登录请求已过期，请重新发起', 'state_expired');

      const app = appById(row.app_id);
      if (!app || !app.trusted) throw badRequest('授权码无效或已过期', 'invalid_grant');
      if (isAppSuspended(app)) {
        throw devError(403, '应用已被下架，暂时不能登录', 'app_suspended', { status: 'suspended' });
      }
      if (!hasApprovedCapability(app.id, 'oauth_login')) {
        throw devError(403, '应用还没有通过 OAuth 登录能力', 'capability_required', { capability: 'oauth_login' });
      }

      const codeRow = db.prepare('SELECT * FROM dev_oauth_codes WHERE code = ?').get(codeRaw);
      if (!codeRow) throw badRequest('授权码无效或已过期', 'invalid_grant');
      if (Number(codeRow.app_id) !== app.id) throw badRequest('授权码不属于这个应用', 'invalid_grant');
      if (Number(codeRow.used_at || 0) > 0) throw badRequest('授权码已经用过了', 'invalid_grant');
      if (Number(codeRow.expires_at || 0) <= now()) throw badRequest('授权码已过期', 'invalid_grant');
      if (String(codeRow.redirect_uri) !== String(row.redirect_uri)) {
        throw badRequest('回调地址与发起登录时不一致', 'invalid_grant');
      }
      const digest = crypto.createHash('sha256').update(String(row.verifier || '')).digest('base64url');
      if (!codeRow.code_challenge || digest !== codeRow.code_challenge) {
        throw badRequest('PKCE 校验失败', 'invalid_grant');
      }

      const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(codeRow.user_id));
      if (!user) throw badRequest('账号不存在', 'invalid_grant');
      if (user.status === 'banned') throw forbidden('该账号已被封禁，如有疑问请联系管理员', 'banned');

      // 标记授权码已用（并发下只有一个请求能成功）
      const used = db
        .prepare('UPDATE dev_oauth_codes SET used_at = ? WHERE code = ? AND used_at = 0')
        .run(now(), codeRaw);
      if (!Number(used.changes)) throw badRequest('授权码已经用过了', 'invalid_grant');

      const session = createSession(user.id, { ip: ctx.ip, ua: ctx.userAgent });
      sessionCookie(ctx.res, session.token, session.expiresAt);

      return {
        ok: true,
        user: {
          id: user.id,
          username: user.username,
          display_name: user.display_name || user.username,
          avatar: user.avatar || '',
        },
        next: platformNext(row.next),
      };
    } finally {
      // 成功失败都清绑定 Cookie，避免残留到下一次登录
      clearSsoStateCookie(ctx.res);
    }
  });

  // 换令牌：JSON / 表单、三种 grant、Basic 或 body 密钥
  router.post('/api/dev/oauth/token', async (ctx) => {
    enforce(`dev:token:ip:${ctx.ip}`, 60, 60 * 1000, '请求太频繁，请稍后再试');
    try {
      const payload = await issueTokensForRequest(ctx);
      reset(`dev:token:fail:${ctx.ip}`);
      return payload;
    } catch (error) {
      if (error instanceof HttpError && error.status !== 429) {
        // 失败 10 次 / 分钟：第 11 次直接 429，挡住暴力猜密钥
        enforce(`dev:token:fail:${ctx.ip}`, 10, 60 * 1000, '失败次数太多，请一分钟后再试');
      }
      throw error;
    }
  });

  // 用户资料
  router.get('/api/dev/oauth/userinfo', async (ctx) => {
    const token = requireAccessToken(ctx);
    if (!Number(token.user_id)) {
      throw forbidden('client_credentials 令牌没有用户身份', 'forbidden');
    }
    const user = userOfToken(token);
    if (!user) throw unauthorized('账号不存在', 'invalid_token');
    if (!scopesOf(token).includes('user:read') || !hasApprovedCapability(token.app_id, 'oauth_login')) {
      throw devError(403, '缺少能力：论坛 OAuth 登录（user:read）', 'capability_required', {
        capability: 'oauth_login',
        scope: 'user:read',
      });
    }
    return {
      sub: String(user.id),
      username: user.username,
      display_name: user.display_name || user.username,
      avatar: user.avatar || '',
      bio: user.bio || '',
      created_at: user.created_at || 0,
      scope: token.scope,
    };
  });

  // 撤销令牌
  router.post('/api/dev/oauth/revoke', async (ctx) => {
    enforce(`dev:revoke:${ctx.ip}`, 60, 60 * 1000, '请求太频繁，请稍后再试');
    let body;
    const type = contentTypeOf(ctx.req);
    if (type === 'application/x-www-form-urlencoded') {
      body = await readTokenBody(ctx.req);
    } else {
      body = await ctx.json();
    }
    const raw = String(body.token || '').trim();
    if (raw) {
      const row = tokenByRaw(raw);
      if (row) revokeTokenRow(row);
    }
    return { ok: true };
  });

  // ================================================================ 能力 API

  router.get('/api/dev/v1/me', async (ctx) => {
    const token = requireAccessToken(ctx);
    return v1Payload(token);
  });

  // 发布作品（以授权用户身份发帖；导航板块写 thread_navigations）
  router.post('/api/dev/v1/works', async (ctx) => {
    const token = requireAccessToken(ctx, 'publish_work');
    const user = requirePublishingUser(token);
    enforce(`dev:work:user:${user.id}`, 6, 60 * 60 * 1000, '发布太频繁，请稍后再试');

    const body = await ctx.json();
    const boardSlug = String(body.board || '').trim();
    if (!Object.prototype.hasOwnProperty.call(WORK_BOARDS, boardSlug)) {
      throw badRequest('板块只能是 plugin / guide / general / website-nav / server-nav', 'validation_failed');
    }
    const board = db.prepare('SELECT * FROM boards WHERE slug = ?').get(boardSlug);
    if (!board) throw badRequest('该板块暂未开放', 'board_missing');

    const title = text(body.title, { field: '标题', min: 2, max: 80 });
    const content = text(body.content, { field: '正文', min: 2, max: 20000 });
    guardBannedWords(user, `${title}\n${content}`, { action: '发帖' });
    const tags = readWorksTags(body.tags);
    const links = readWorksLinks(body.links);

    const navigationKind = WORK_BOARDS[boardSlug];
    let navigationUrl = '';
    if (navigationKind) {
      navigationUrl = String(body.url || '').trim();
      if (!navigationUrl) throw badRequest('导航帖要填网址（url）', 'navigation_url_missing');
      if (navigationUrl.length > 500) throw badRequest('网址太长了，最多 500 字', 'navigation_url_too_long');
      if (navigationKind === 'website' && !/^https?:\/\/\S+$/i.test(navigationUrl)) {
        throw badRequest('网址要以 http:// 或 https:// 开头', 'navigation_url_invalid');
      }
    }

    const timestamp = now();
    const created = transaction(() => {
      const inserted = db
        .prepare(
          `INSERT INTO threads (board_id, author_id, title, created_at, last_post_at, last_post_user_id)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(board.id, user.id, title, timestamp, timestamp, user.id);
      const threadId = Number(inserted.lastInsertRowid);
      db.prepare(
        `INSERT INTO posts (thread_id, author_id, floor, content, created_at, updated_at)
         VALUES (?, ?, 1, ?, ?, ?)`,
      ).run(threadId, user.id, content, timestamp, timestamp);

      const insertTag = db.prepare('INSERT OR IGNORE INTO thread_tags (thread_id, tag) VALUES (?, ?)');
      for (const tag of tags) insertTag.run(threadId, tag);
      if (navigationKind) {
        db.prepare('INSERT INTO thread_navigations (thread_id, kind, url, created_at) VALUES (?, ?, ?, ?)').run(
          threadId,
          navigationKind,
          navigationUrl,
          timestamp,
        );
      }
      db.prepare(
        'UPDATE users SET thread_count = thread_count + 1, post_count = post_count + 1 WHERE id = ?',
      ).run(user.id);
      refreshBoardCounts(board.id);

      // 搜索索引：和网页发帖保持同一份数据，站内搜索能搜到第三方发布的作品
      const searchBody = [content, links.map((link) => `${link.label} ${link.url}`).join(' ')]
        .filter(Boolean)
        .join(' ')
        .slice(0, 20000);
      db.prepare(
        `INSERT INTO thread_search (thread_id, board_id, title, body, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(thread_id) DO UPDATE SET
           board_id = excluded.board_id, title = excluded.title,
           body = excluded.body, updated_at = excluded.updated_at`,
      ).run(threadId, board.id, title, searchBody, timestamp);
      return threadId;
    });

    return v1Payload(token, {
      thread: {
        id: created,
        title,
        board: board.slug,
        url: threadUrlOf(ctx.req, created),
        created_at: timestamp,
      },
    });
  });

  // 发布联机房间（同账号覆盖旧房间，和论坛「联机大厅」一致）
  router.post('/api/dev/v1/lobby/rooms', async (ctx) => {
    const token = requireAccessToken(ctx, 'publish_lobby');
    const user = requirePublishingUser(token);
    enforce(`dev:lobby:user:${user.id}`, 6, 60 * 60 * 1000, '发布太频繁，请稍后再试');

    const body = await ctx.json();
    const room = readPublishBody(body);
    const timestamp = now();
    const existing = db.prepare('SELECT id FROM lobby_rooms WHERE owner_id = ?').get(user.id);
    let roomId;
    if (existing) {
      db.prepare(
        `UPDATE lobby_rooms
            SET title = ?, description = ?, core = ?, invite_code = ?, address = ?,
                game_version = ?, loader = ?, mods = ?, mods_aux = ?,
                resource_packs = ?, shader_packs = ?, max_players = ?,
                cover = ?, md = ?, modpack_mode = ?, modpack_name = ?, modpack_url = ?, modpack_meta = ?,
                status = ?, heartbeat_at = ?, updated_at = ?
          WHERE id = ?`,
      ).run(
        room.title,
        room.description,
        room.core,
        room.inviteCode,
        room.address,
        room.gameVersion,
        room.loader,
        JSON.stringify(room.mods),
        JSON.stringify(room.modsAux),
        JSON.stringify(room.resourcePacks),
        JSON.stringify(room.shaderPacks),
        room.maxPlayers,
        room.cover,
        room.md,
        room.modpackMode,
        room.modpackName,
        room.modpackUrl,
        room.modpackMetaJson,
        room.status,
        timestamp,
        timestamp,
        existing.id,
      );
      roomId = existing.id;
    } else {
      const inserted = db
        .prepare(
          `INSERT INTO lobby_rooms
             (owner_id, title, description, core, invite_code, address, game_version, loader,
              mods, mods_aux, resource_packs, shader_packs, max_players,
              cover, md, modpack_mode, modpack_name, modpack_url, modpack_meta,
              status, join_count, heartbeat_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        )
        .run(
          user.id,
          room.title,
          room.description,
          room.core,
          room.inviteCode,
          room.address,
          room.gameVersion,
          room.loader,
          JSON.stringify(room.mods),
          JSON.stringify(room.modsAux),
          JSON.stringify(room.resourcePacks),
          JSON.stringify(room.shaderPacks),
          room.maxPlayers,
          room.cover,
          room.md,
          room.modpackMode,
          room.modpackName,
          room.modpackUrl,
          room.modpackMetaJson,
          room.status,
          timestamp,
          timestamp,
          timestamp,
        );
      roomId = Number(inserted.lastInsertRowid);
    }

    const row = db.prepare(`${ROOM_SELECT} WHERE r.id = ?`).get(roomId);
    return v1Payload(token, { room: roomJson(row, user) });
  });

  // 投影列表（thread_schematic_files 汇总，分页）
  router.get('/api/dev/v1/projections', async (ctx) => {
    const token = requireAccessToken(ctx, 'read_projections');
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20, 60);
    const sort = String(ctx.url.searchParams.get('sort') || 'latest') === 'downloads' ? 'downloads' : 'latest';
    const order = sort === 'downloads' ? 'ts.downloads DESC, t.created_at DESC, t.id DESC' : 't.created_at DESC, t.id DESC';

    const total = db
      .prepare(
        `SELECT COUNT(*) AS n
           FROM threads t
           JOIN thread_schematics ts ON ts.thread_id = t.id
          WHERE t.deleted = 0`,
      )
      .get().n;

    const rows = db
      .prepare(
        `SELECT t.id, t.title, t.created_at, t.author_id, t.cover, t.cover_thumb,
                u.username, u.display_name, u.avatar,
                ts.downloads, ts.file_name, ts.file_size
           FROM threads t
           JOIN thread_schematics ts ON ts.thread_id = t.id
           LEFT JOIN users u ON u.id = t.author_id
          WHERE t.deleted = 0
          ORDER BY ${order}
          LIMIT ? OFFSET ?`,
      )
      .all(perPage, offset);

    const ids = rows.map((row) => row.id);
    const tagsByThread = new Map();
    const filesByThread = new Map();
    if (ids.length) {
      const placeholders = ids.map(() => '?').join(',');
      for (const row of db
        .prepare(`SELECT thread_id, tag FROM thread_tags WHERE thread_id IN (${placeholders}) ORDER BY id`)
        .all(...ids)) {
        const list = tagsByThread.get(row.thread_id) || [];
        list.push(row.tag);
        tagsByThread.set(row.thread_id, list);
      }
      for (const row of db
        .prepare(
          `SELECT thread_id, label, file_name, file_size
             FROM thread_schematic_files
            WHERE thread_id IN (${placeholders})
            ORDER BY sort_order, id`,
        )
        .all(...ids)) {
        const list = filesByThread.get(row.thread_id) || [];
        list.push({
          label: row.label || row.file_name || '投影',
          file_name: row.file_name || '',
          size: row.file_size || 0,
        });
        filesByThread.set(row.thread_id, list);
      }
    }

    const items = rows.map((row) => ({
      id: row.id,
      title: row.title,
      url: threadUrlOf(ctx.req, row.id),
      author: row.author_id
        ? {
            id: row.author_id,
            display_name: row.display_name || row.username || '',
          }
        : null,
      created_at: row.created_at,
      downloads: row.downloads || 0,
      cover: row.cover_thumb ? { thumb: row.cover_thumb } : null,
      tags: tagsByThread.get(row.id) || [],
      files: filesByThread.get(row.id) || [
        { label: row.file_name || '投影', file_name: row.file_name || '', size: row.file_size || 0 },
      ],
    }));

    return v1Payload(token, { page, per_page: perPage, total, items });
  });

  // 联机大厅在线房间
  router.get('/api/dev/v1/lobby/rooms', async (ctx) => {
    const token = requireAccessToken(ctx, 'read_lobby');
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20, 60);
    const cutoff = now() - LOBBY_TTL_SECONDS;

    const total = db.prepare('SELECT COUNT(*) AS n FROM lobby_rooms WHERE heartbeat_at >= ?').get(cutoff).n;
    const rows = db
      .prepare(
        `${ROOM_SELECT}
          WHERE r.heartbeat_at >= ?
          ORDER BY r.created_at DESC, r.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(cutoff, perPage, offset);

    const items = rows.map((row) => {
      const room = roomJson(row, null);
      room.player_count = room.players.length;
      return room;
    });
    return v1Payload(token, { page, per_page: perPage, total, items });
  });

  // 链接卡片查询
  router.get('/api/dev/v1/link-card', async (ctx) => {
    const token = requireAccessToken(ctx, 'link_card');
    enforce(`dev:linkcard:ip:${ctx.ip}`, 120, 60 * 1000, '请求太频繁，请稍后再试');
    const url = String(ctx.url.searchParams.get('url') || '').trim();
    if (!url) throw badRequest('缺少 url 参数', 'validation_failed');
    if (url.length > 2000) throw badRequest('url 太长了', 'validation_failed');
    const card = linkCardForUrl(url);
    return v1Payload(token, { matched: !!card, card });
  });

  // ================================================================ 审核台

  router.get('/api/admin/dev/overview', async (ctx) => {
    requireAdmin(ctx.user);
    return {
      pending_capabilities: db
        .prepare("SELECT COUNT(*) AS n FROM dev_app_capabilities WHERE status = 'pending'")
        .get().n,
      pending_cards: db.prepare("SELECT COUNT(*) AS n FROM dev_link_cards WHERE status = 'pending'").get().n,
      apps: db.prepare('SELECT COUNT(*) AS n FROM dev_apps').get().n,
      suspended: db.prepare("SELECT COUNT(*) AS n FROM dev_apps WHERE status = 'suspended'").get().n,
      updated_at: now(),
    };
  });

  router.get('/api/admin/dev/apps', async (ctx) => {
    requireAdmin(ctx.user);
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20, 60);
    const status = String(ctx.url.searchParams.get('status') || '').trim();
    const keyword = String(ctx.url.searchParams.get('q') || '').trim().slice(0, 40);

    const conditions = [];
    const params = [];
    if (APP_STATUSES.includes(status)) {
      conditions.push('a.status = ?');
      params.push(status);
    }
    if (keyword) {
      conditions.push('(a.name LIKE ? OR a.client_id LIKE ? OR u.username LIKE ? OR u.display_name LIKE ?)');
      const like = `%${keyword.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      params.push(like, like, like, like);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';

    const total = db
      .prepare(`SELECT COUNT(*) AS n FROM dev_apps a JOIN users u ON u.id = a.owner_id${where}`)
      .get(...params).n;
    const rows = db
      .prepare(
        `SELECT a.*, u.username AS owner_username, u.display_name AS owner_display_name, u.avatar AS owner_avatar
           FROM dev_apps a
           JOIN users u ON u.id = a.owner_id
           ${where}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset);

    const items = rows.map((row) => {
      const app = appOut(row);
      const capabilities = app.capabilities || [];
      app.capability_summary = {
        approved: capabilities.filter((item) => item.status === 'approved').length,
        pending: capabilities.filter((item) => item.status === 'pending').length,
        total: capabilities.length,
      };
      return app;
    });

    return {
      items,
      page,
      per_page: perPage,
      total,
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  router.get('/api/admin/dev/apps/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const app = appById(idOf(ctx.params.id));
    if (!app) throw notFound('应用不存在');
    const owner = db
      .prepare('SELECT id, username, display_name, avatar FROM users WHERE id = ?')
      .get(app.owner_id);
    return {
      app: {
        ...appOut(app),
        owner: owner
          ? {
              id: owner.id,
              username: owner.username,
              display_name: owner.display_name || owner.username,
              avatar: owner.avatar || '',
            }
          : null,
      },
    };
  });

  router.patch('/api/admin/dev/apps/:id', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const app = appById(idOf(ctx.params.id));
    if (!app) throw notFound('应用不存在');
    const body = await ctx.json();
    const status = String(body.status || '').trim();
    if (!APP_STATUSES.includes(status)) throw badRequest('状态只能是 active 或 suspended', 'validation_failed');
    const note = text(body.note, { field: '审核备注', max: 200, optional: true });

    db.prepare('UPDATE dev_apps SET status = ?, updated_at = ? WHERE id = ?').run(status, now(), app.id);
    // 下架不吊销令牌：接口在鉴权时会先看应用状态并统一回 403 app_suspended，
    // 这样恢复后开发者手上的令牌还能继续用，不需要重新走一遍 OAuth。
    // 链接卡片要立即退出导航帖匹配，这里清一下缓存。
    clearLinkCardCache();

    try {
      notifyAdminMessage(
        app.owner_id,
        status === 'suspended' ? '开发者应用已被下架' : '开发者应用已恢复',
        status === 'suspended'
          ? `应用「${app.name}」已被管理员下架，所有能力暂时不可用。${note ? `备注：${note}` : ''}`
          : `应用「${app.name}」已恢复正常，已通过的能力重新生效。${note ? `备注：${note}` : ''}`,
      );
    } catch (error) {
      console.error('[论坛] 开发者应用审核通知发送失败：', error.message);
    }

    return { app: appOut(appById(app.id)), reviewed_by: admin.id };
  });

  router.patch('/api/admin/dev/apps/:id/capabilities/:code', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const app = appById(idOf(ctx.params.id));
    if (!app) throw notFound('应用不存在');
    const meta = capabilityByCode(ctx.params.code);
    if (!meta) throw notFound('能力不存在');
    const row = db
      .prepare('SELECT * FROM dev_app_capabilities WHERE app_id = ? AND capability = ?')
      .get(app.id, meta.capability);
    if (!row) throw notFound('这个应用还没有申请该能力');

    const body = await ctx.json();
    const status = String(body.status || '').trim();
    if (!['approved', 'rejected', 'revoked'].includes(status)) {
      throw badRequest('审核状态只能是 approved / rejected / revoked', 'validation_failed');
    }
    const note = text(body.note, { field: '审核备注', max: 200, optional: true });
    const timestamp = now();
    db.prepare(
      `UPDATE dev_app_capabilities
          SET status = ?, review_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
        WHERE id = ?`,
    ).run(status, note, admin.id, timestamp, timestamp, row.id);

    try {
      const label = { approved: '已通过', rejected: '已驳回', revoked: '已收回' }[status];
      notifyAdminMessage(
        app.owner_id,
        `开发者能力审核：${meta.name}${label}`,
        `应用「${app.name}」申请的「${meta.name}」${label}。${note ? `备注：${note}` : ''}`,
      );
    } catch (error) {
      console.error('[论坛] 开发者能力审核通知发送失败：', error.message);
    }

    const fresh = db.prepare('SELECT * FROM dev_app_capabilities WHERE id = ?').get(row.id);
    return { capability: capabilityOut(fresh), app: appOut(appById(app.id)) };
  });

  router.get('/api/admin/dev/link-cards', async (ctx) => {
    requireAdmin(ctx.user);
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20, 60);
    const status = String(ctx.url.searchParams.get('status') || '').trim();
    const conditions = [];
    const params = [];
    if (LINK_CARD_STATUSES.includes(status)) {
      conditions.push('c.status = ?');
      params.push(status);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';

    const total = db.prepare(`SELECT COUNT(*) AS n FROM dev_link_cards c${where}`).get(...params).n;
    const rows = db
      .prepare(
        `SELECT c.*, a.name AS app_name, a.client_id AS app_client_id, a.status AS app_status,
                u.id AS owner_id, u.username AS owner_username,
                u.display_name AS owner_display_name, u.avatar AS owner_avatar
           FROM dev_link_cards c
           JOIN dev_apps a ON a.id = c.app_id
           LEFT JOIN users u ON u.id = a.owner_id
           ${where}
          ORDER BY c.created_at DESC, c.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset);

    const items = rows.map((row) => ({
      ...linkCardOut(row),
      app: { id: row.app_id, name: row.app_name || '', client_id: row.app_client_id || '', status: row.app_status },
      app_name: row.app_name || '',
      owner: {
        id: row.owner_id || 0,
        username: row.owner_username || '',
        display_name: row.owner_display_name || row.owner_username || '',
        avatar: row.owner_avatar || '',
      },
    }));

    return {
      items,
      page,
      per_page: perPage,
      total,
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  router.patch('/api/admin/dev/link-cards/:id', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const row = db.prepare('SELECT * FROM dev_link_cards WHERE id = ?').get(idOf(ctx.params.id));
    if (!row) throw notFound('链接卡片不存在');
    const body = await ctx.json();
    const status = String(body.status || '').trim();
    if (!LINK_CARD_STATUSES.includes(status)) {
      throw badRequest('卡片状态只能是 pending / approved / rejected', 'validation_failed');
    }
    const note = text(body.note, { field: '审核备注', max: 200, optional: true });
    db.prepare('UPDATE dev_link_cards SET status = ?, review_note = ?, updated_at = ? WHERE id = ?').run(
      status,
      note,
      now(),
      row.id,
    );
    clearLinkCardCache();

    const app = appById(row.app_id);
    if (app) {
      try {
        const label = { pending: '待审核', approved: '已通过', rejected: '已驳回' }[status];
        notifyAdminMessage(
          app.owner_id,
          `链接卡片审核：${row.domain} ${label}`,
          `应用「${app.name}」的链接卡片（${row.domain}）${label}。${note ? `备注：${note}` : ''}`,
        );
      } catch (error) {
        console.error('[论坛] 链接卡片审核通知发送失败：', error.message);
      }
    }

    const fresh = db.prepare('SELECT * FROM dev_link_cards WHERE id = ?').get(row.id);
    return { card: linkCardOut(fresh), reviewed_by: admin.id };
  });
}
