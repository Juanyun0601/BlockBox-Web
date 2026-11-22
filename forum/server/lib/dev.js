import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { badRequest } from './http.js';

/**
 * 开发者平台（/api/dev/）的公共底座：
 * 能力目录与 scope、密钥 / 令牌的生成与哈希、应用与链接卡片的对外结构。
 *
 * 约定（见 docs/开发者平台-API.md）：
 * - client_secret / access_token / refresh_token 明文只在签发时返回一次，库里只存 sha256；
 * - 应用创建后没有任何能力，逐项申请、管理员审核通过后才生效；
 * - 应用 suspended 时全部能力立即失效（OAuth 与 v1 接口统一 403 app_suspended）。
 */

/** 六项能力目录（顺序即页面展示顺序），一条 = 能力 code + 中文名 + scope + 说明 */
export const CAPABILITIES = [
  {
    capability: 'oauth_login',
    name: '论坛 OAuth 登录',
    scope: 'user:read',
    description: '用方块盒子账号登录第三方站点，读取公开资料',
  },
  {
    capability: 'publish_work',
    name: '发布作品',
    scope: 'work:write',
    description: '以授权用户身份在论坛发布作品介绍帖（插件 / 教程 / 导航）',
  },
  {
    capability: 'publish_lobby',
    name: '发布联机大厅',
    scope: 'lobby:write',
    description: '以授权用户身份发布 / 更新自己的联机房间',
  },
  {
    capability: 'read_projections',
    name: '获取论坛投影列表',
    scope: 'projection:read',
    description: '读取论坛「投影分享」作品与文件信息',
  },
  {
    capability: 'read_lobby',
    name: '获取论坛联机大厅列表',
    scope: 'lobby:read',
    description: '读取当前在线联机房间',
  },
  {
    capability: 'link_card',
    name: '网站链接专属卡片',
    scope: 'link:card',
    description: '为申请域名配置专属卡片样式，查询卡片元数据',
  },
];

export const CAPABILITY_CODES = CAPABILITIES.map((item) => item.capability);

const CAPABILITY_BY_CODE = new Map(CAPABILITIES.map((item) => [item.capability, item]));
const CAPABILITY_BY_SCOPE = new Map(CAPABILITIES.map((item) => [item.scope, item]));

/** client_credentials 只能拿只读 scope */
export const READ_ONLY_SCOPES = ['projection:read', 'lobby:read', 'link:card'];

/** access 2 小时 / refresh 30 天 / 授权码 10 分钟 */
export const ACCESS_TTL_SECONDS = 7200;
export const REFRESH_TTL_SECONDS = 30 * 24 * 3600;
export const CODE_TTL_SECONDS = 600;

export const APP_STATUSES = ['active', 'suspended'];
export const CAPABILITY_STATUSES = ['pending', 'approved', 'rejected', 'revoked'];
export const LINK_CARD_STATUSES = ['pending', 'approved', 'rejected'];

export function capabilityByCode(code) {
  return CAPABILITY_BY_CODE.get(String(code || '')) || null;
}

export function capabilityByScope(scope) {
  return CAPABILITY_BY_SCOPE.get(String(scope || '')) || null;
}

export function isReadOnlyScope(scope) {
  return READ_ONLY_SCOPES.includes(String(scope || ''));
}

/** sha256 十六进制（client_secret / token 落库前一律先过它） */
export function sha256(value) {
  return crypto.createHash('sha256').update(String(value == null ? '' : value)).digest('hex');
}

const LOWERCASE_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 小写字母 + 数字的随机串（client_id / client_secret 的可读部分） */
function randomAlnum(length) {
  let out = '';
  for (const byte of crypto.randomBytes(length * 2)) {
    if (out.length >= length) break;
    // 取模会略偏向靠前的字符，这里只用于不可预测的标识，够用
    out += LOWERCASE_ALPHABET[byte % LOWERCASE_ALPHABET.length];
  }
  return out.padEnd(length, '0').slice(0, length);
}

/** client_id：bbx_ + 24 位小写字母数字 */
export function newClientId() {
  return `bbx_${randomAlnum(24)}`;
}

/** client_secret：bbxs_ + 40 位小写字母数字；明文只在创建 / 重置时返回一次 */
export function newClientSecret() {
  return `bbxs_${randomAlnum(40)}`;
}

/** 列表里给人认的密钥前缀（bbxs_ab12 这种，明文前 9 位） */
export function secretPrefix(secret) {
  return String(secret || '').slice(0, 9);
}

/** 访问令牌：bbxa_ + 40 位；刷新令牌：bbxr_ + 40 位；授权码：bbxc_ + 32 位 */
export function newAccessToken() {
  return `bbxa_${randomAlnum(40)}`;
}

export function newRefreshToken() {
  return `bbxr_${randomAlnum(40)}`;
}

export function newAuthorizationCode() {
  return `bbxc_${randomAlnum(32)}`;
}

/** 常量时间比较两个十六进制哈希（长度不同直接 false） */
function sameHash(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (left.length !== right.length || left.length === 0) return false;
  return crypto.timingSafeEqual(left, right);
}

/** 校验 client_secret 是否和库里存的哈希一致 */
export function secretMatches(secret, storedHash) {
  if (!secret || !storedHash) return false;
  return sameHash(sha256(secret), storedHash);
}

// ---------------------------------------------------------------- 字段校验

/** 回调地址：只接受 https，本地开发放行 http://127.0.0.1 / http://localhost；返回 '' 表示不合法 */
export function validCallbackUrl(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value || value.length > 300) return '';
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return '';
  }
  if (parsed.hash) return '';
  if (parsed.protocol === 'https:') return value;
  if (parsed.protocol === 'http:') {
    const host = parsed.hostname.toLowerCase();
    if (host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1') return value;
  }
  return '';
}

/** 主页 / 图标：只接受 https（≤300）；空串表示不填 */
export function validHttpsUrl(raw, { max = 300 } = {}) {
  const value = String(raw == null ? '' : raw).trim();
  if (!value) return '';
  if (value.length > max) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== 'https:') return '';
  } catch {
    return '';
  }
  return value;
}

/** 域名归一化：小写、去端口、去首尾点；不是合法域名直接 400 */
export function normalizeDomain(raw) {
  let value = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!value) throw badRequest('请填写域名');
  if (value.length > 253) throw badRequest('域名太长了');
  if (value.includes('/') || value.includes('://')) {
    try {
      value = new URL(value.includes('://') ? value : `https://${value}`).hostname;
    } catch {
      throw badRequest('域名格式不正确');
    }
  }
  value = value.replace(/^\[/, '').replace(/\]$/, '').replace(/\.+$/, '').replace(/^\.+/, '');
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(value)) {
    throw badRequest('域名格式不正确，例如 example.com');
  }
  return value;
}

/** 彩色只收 #rrggbb，统一小写；不填用品牌绿 */
export function normalizeColor(raw) {
  const value = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!value) return '#2e7d32';
  if (!/^#[0-9a-f]{6}$/.test(value)) throw badRequest('品牌色要是 #rrggbb 格式');
  return value;
}

/** 回调地址 JSON 列 → 字符串数组（脏数据折成空数组） */
export function callbackUrlsOut(raw) {
  try {
    const parsed = JSON.parse(String(raw || '[]'));
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- 应用 / 能力

/** 按 id 取应用（不存在返回 undefined） */
export function appById(appId) {
  return db.prepare('SELECT * FROM dev_apps WHERE id = ?').get(Number(appId));
}

export function appByClientId(clientId) {
  return db.prepare('SELECT * FROM dev_apps WHERE client_id = ?').get(String(clientId || ''));
}

/** 应用已通过的能力行（审核台通过后才算） */
export function approvedCapabilityRows(appId) {
  return db
    .prepare("SELECT * FROM dev_app_capabilities WHERE app_id = ? AND status = 'approved' ORDER BY id")
    .all(Number(appId));
}

/** 应用当前可用的 scope 列表（= 已通过能力的 scope） */
export function approvedScopes(appId) {
  return approvedCapabilityRows(appId)
    .map((row) => (CAPABILITY_BY_CODE.get(row.capability) || {}).scope || '')
    .filter(Boolean);
}

export function hasApprovedCapability(appId, capability) {
  return !!db
    .prepare("SELECT 1 AS hit FROM dev_app_capabilities WHERE app_id = ? AND capability = ? AND status = 'approved'")
    .get(Number(appId), String(capability || ''));
}

/** 能力行 → 对外 JSON（附带目录里的中文名与 scope） */
export function capabilityOut(row) {
  if (!row) return null;
  const meta = CAPABILITY_BY_CODE.get(row.capability) || {};
  return {
    capability: row.capability,
    name: meta.name || row.capability,
    scope: meta.scope || '',
    status: row.status,
    reason: row.reason || '',
    review_note: row.review_note || '',
    requested_at: row.created_at,
    reviewed_at: row.reviewed_at || 0,
  };
}

export function linkCardOut(row) {
  if (!row) return null;
  return {
    id: row.id,
    app_id: row.app_id,
    domain: row.domain,
    title: row.title || '',
    description: row.description || '',
    icon: row.icon || '',
    color: row.color || '#2e7d32',
    badge: row.badge || '',
    status: row.status,
    review_note: row.review_note || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function linkCardByApp(appId) {
  return db.prepare('SELECT * FROM dev_link_cards WHERE app_id = ? ORDER BY id DESC LIMIT 1').get(Number(appId));
}

/**
 * 应用 → 对外 JSON。
 * 带上能力列表和链接卡片（控制台 / 审核台共用）；不包含任何密钥明文。
 */
export function appOut(row, { capabilities = true, linkCard = true } = {}) {
  if (!row) return null;
  const data = {
    id: row.id,
    name: row.name,
    description: row.description || '',
    homepage: row.homepage || '',
    icon: row.icon || '',
    client_id: row.client_id,
    client_secret_prefix: row.client_secret_prefix || '',
    callback_urls: callbackUrlsOut(row.callback_urls),
    status: row.status,
    // 可信应用（官方站点）：trusted=1 时授权页对已登录用户直接发码，不展示同意按钮
    trusted: !!row.trusted,
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at,
  };
  // 审核台列表 JOIN 了 Owner，顺手带上；控制台自己就是 Owner，不带也不影响
  if (row.owner_username !== undefined && row.owner_id !== undefined) {
    data.owner = {
      id: row.owner_id,
      username: row.owner_username || '',
      display_name: row.owner_display_name || row.owner_username || '',
      avatar: row.owner_avatar || '',
    };
  }
  if (capabilities) {
    data.capabilities = db
      .prepare('SELECT * FROM dev_app_capabilities WHERE app_id = ? ORDER BY id')
      .all(row.id)
      .map(capabilityOut);
  }
  if (linkCard) data.link_card = linkCardOut(linkCardByApp(row.id));
  return data;
}

// ---------------------------------------------------------------- 令牌

/**
 * 签发一个令牌：明文返回给调用方，库里只留 sha256。
 * kind：access / refresh；user_id = 0 表示 client_credentials 应用令牌。
 */
export function issueToken({ appId, userId = 0, scope, kind = 'access' }) {
  const raw = kind === 'refresh' ? newRefreshToken() : newAccessToken();
  const timestamp = now();
  const ttl = kind === 'refresh' ? REFRESH_TTL_SECONDS : ACCESS_TTL_SECONDS;
  db.prepare(
    `INSERT INTO dev_tokens (token_hash, app_id, user_id, kind, scope, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
  ).run(sha256(raw), Number(appId), Number(userId) || 0, kind, String(scope || ''), timestamp + ttl, timestamp);
  return { token: raw, expires_in: ttl };
}

/** 同时发 access + refresh（授权码 / 刷新令牌流程用） */
export function issueTokenPair({ appId, userId, scope }) {
  return {
    access: issueToken({ appId, userId, scope, kind: 'access' }),
    refresh: issueToken({ appId, userId, scope, kind: 'refresh' }),
  };
}

/** 撤销某个应用的全部令牌（重置密钥 / 下架时用） */
export function revokeAppTokens(appId, kind = '') {
  const timestamp = now();
  if (kind) {
    db.prepare('UPDATE dev_tokens SET revoked_at = ? WHERE app_id = ? AND kind = ? AND revoked_at = 0').run(
      timestamp,
      Number(appId),
      kind,
    );
    return;
  }
  db.prepare('UPDATE dev_tokens SET revoked_at = ? WHERE app_id = ? AND revoked_at = 0').run(timestamp, Number(appId));
}

/** 从 Authorization: Bearer xxx 里取令牌明文 */
export function bearerToken(header) {
  const value = String(header || '').trim();
  const match = /^Bearer\s+(\S+)$/i.exec(value);
  return match ? match[1] : '';
}

/**
 * 用明文令牌换回令牌行 + 应用行。
 * 只认未撤销、未过期的 access 令牌；kind=refresh 的不能拿来调接口。
 */
export function findAccessToken(raw) {
  if (!raw) return null;
  const row = db
    .prepare(
      `SELECT t.token_hash, t.app_id, t.user_id, t.kind, t.scope, t.expires_at, t.revoked_at,
              a.name AS app_name, a.status AS app_status, a.client_id, a.homepage, a.icon
         FROM dev_tokens t
         JOIN dev_apps a ON a.id = t.app_id
        WHERE t.token_hash = ?`,
    )
    .get(sha256(raw));
  if (!row) return null;
  if (row.kind !== 'access') return null;
  if (Number(row.revoked_at || 0) > 0) return null;
  if (Number(row.expires_at || 0) <= now()) return null;
  return row;
}

export function tokenByRaw(raw) {
  if (!raw) return null;
  return db.prepare('SELECT * FROM dev_tokens WHERE token_hash = ?').get(sha256(raw)) || null;
}

export function revokeTokenRow(row) {
  if (!row || Number(row.revoked_at || 0) > 0) return false;
  db.prepare('UPDATE dev_tokens SET revoked_at = ? WHERE token_hash = ?').run(now(), row.token_hash);
  return true;
}

export function scopesOf(tokenRow) {
  return String((tokenRow && tokenRow.scope) || '')
    .split(/\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
}

// ---------------------------------------------------------------- 链接卡片

/** domain -> { card, expiresAt } 的小缓存：列表里每个导航帖都查一次数据库太浪费 */
const linkCardCache = new Map();
const LINK_CARD_CACHE_TTL_MS = 30 * 1000;

export function clearLinkCardCache() {
  linkCardCache.clear();
}

/** URL 的域名（小写、去端口）；不是 http(s) 地址返回空串 */
export function domainOfUrl(raw) {
  const value = String(raw == null ? '' : raw).trim();
  if (!/^https?:\/\//i.test(value)) return '';
  try {
    return new URL(value).hostname.toLowerCase().replace(/\.+$/, '');
  } catch {
    return '';
  }
}

/**
 * 导航帖卡片匹配：URL 域名命中「已通过」的 dev_link_cards 时返回卡片 JSON，否则 null。
 * 序列化导航帖（lib/serialize.js）与 /api/dev/v1/link-card 共用这一份逻辑。
 */
export function linkCardForUrl(raw) {
  const domain = domainOfUrl(raw);
  if (!domain) return null;
  const cached = linkCardCache.get(domain);
  const current = Date.now();
  if (cached && cached.expiresAt > current) return cached.card;
  const row = db
    .prepare(
      `SELECT c.*
         FROM dev_link_cards c
         JOIN dev_apps a ON a.id = c.app_id
        WHERE c.domain = ? AND c.status = 'approved' AND a.status = 'active'`,
    )
    .get(domain);
  const card = row
    ? {
        domain: row.domain,
        title: row.title || '',
        description: row.description || '',
        icon: row.icon || '',
        color: row.color || '#2e7d32',
        badge: row.badge || '',
      }
    : null;
  linkCardCache.set(domain, { card, expiresAt: current + LINK_CARD_CACHE_TTL_MS });
  return card;
}

// ---------------------------------------------------------------- 官方应用引导

/** 官方统一登录应用（方块盒子开发者平台）的 app 名称与 meta secret 键 */
export const DEV_PLATFORM_APP_NAME = '方块盒子开发者平台';
export const DEV_PLATFORM_SECRET_META_KEY = 'dev_platform_oauth_secret';

/** 官方应用的回调白名单：对外站点地址 + 本机 127.0.0.1 / localhost（端口取当前 PORT） */
export function officialCallbackUrls() {
  const urls = [];
  const publicOrigin = String(config.publicOrigin || '').replace(/\/+$/, '');
  if (publicOrigin) urls.push(`${publicOrigin}/dev/oauth-callback.html`);
  for (const host of ['127.0.0.1', 'localhost']) {
    urls.push(`http://${host}:${config.port}/dev/oauth-callback.html`);
  }
  return [...new Set(urls)];
}

/**
 * 论坛启动时确保官方应用「方块盒子开发者平台」存在（幂等，重复启动只会刷新配置）：
 * - client_id 固定为 bbx_devplatformofficial00，可用 DEV_PLATFORM_CLIENT_ID 覆盖；
 * - client_secret 明文存 meta.dev_platform_oauth_secret，dev_apps 里只存 sha256；
 *   可用 DEV_PLATFORM_CLIENT_SECRET 覆盖（同时更新哈希）；
 * - trusted=1、oauth_login 能力自动 approved；
 * - 回调白名单按当前 PUBLIC_ORIGIN / PORT 刷新；
 * - 只有首次创建时 status=active；已存在的应用**不改状态**，管理员下架 / 恢复由管理员控制，
 *   重启论坛不会把下架的应用偷偷恢复；
 * - 所有者取第一个管理员，没有管理员则取 id 最小的用户；一个用户都没有时返回 null，
 *   等下一次启动（或平台登录第一次用到时）再补。
 */
export function ensureOfficialDevPlatformApp() {
  const clientId = String(config.devPlatform.clientId || '').trim() || 'bbx_devplatformofficial00';
  let app = appByClientId(clientId);
  const created = !app;

  const secretRow = db.prepare('SELECT value FROM meta WHERE key = ?').get(DEV_PLATFORM_SECRET_META_KEY);
  const secret =
    String(config.devPlatform.clientSecret || '').trim() ||
    (secretRow ? String(secretRow.value || '').trim() : '') ||
    newClientSecret();
  // 环境变量 / 新生成的 secret 都回写 meta，保证「明文」和库里的哈希始终同源
  db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(
    DEV_PLATFORM_SECRET_META_KEY,
    secret,
  );

  const callbacks = officialCallbackUrls();
  const timestamp = now();
  const hash = sha256(secret);
  const prefix = secretPrefix(secret);
  const publicOrigin = String(config.publicOrigin || '').replace(/\/+$/, '');
  const homepage = publicOrigin ? `${publicOrigin}/dev/` : '';
  const description = '论坛统一登录与开发者平台官方应用';

  if (app) {
    // 已存在：只刷新服务端管理的字段。刻意不动 status——管理员下架 / 恢复说了算，
    // 论坛重启不能把下架的官方应用自动改回 active（QA 复验点）。
    const fields = [
      'name = ?',
      'callback_urls = ?',
      'trusted = 1',
      'client_secret_hash = ?',
      'client_secret_prefix = ?',
      'updated_at = ?',
    ];
    const params = [DEV_PLATFORM_APP_NAME, JSON.stringify(callbacks), hash, prefix, timestamp];
    // 简介 / 主页只补空值，不覆盖运营在后台改过的内容
    if (!app.description) {
      fields.unshift('description = ?');
      params.unshift(description);
    }
    if (!app.homepage && homepage) {
      fields.unshift('homepage = ?');
      params.unshift(homepage);
    }
    db.prepare(`UPDATE dev_apps SET ${fields.join(', ')} WHERE id = ?`).run(...params, app.id);
    app = appById(app.id);
  } else {
    const owner =
      db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() ||
      db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
    if (!owner) return null;
    const inserted = db
      .prepare(
        `INSERT INTO dev_apps
           (owner_id, name, description, homepage, icon, callback_urls, client_id,
            client_secret_hash, client_secret_prefix, status, trusted, created_at, updated_at)
         VALUES (?, ?, ?, ?, '', ?, ?, ?, ?, 'active', 1, ?, ?)`,
      )
      .run(
        owner.id,
        DEV_PLATFORM_APP_NAME,
        description,
        homepage,
        JSON.stringify(callbacks),
        clientId,
        hash,
        prefix,
        timestamp,
        timestamp,
      );
    app = appById(Number(inserted.lastInsertRowid));
  }

  // oauth_login 能力：官方应用自动通过，登录流程不需要再人工审核
  db.prepare(
    `INSERT INTO dev_app_capabilities
       (app_id, capability, status, reason, review_note, config, reviewed_by, reviewed_at, created_at, updated_at)
     VALUES (?, 'oauth_login', 'approved', '官方应用（系统内置）', '官方应用自动通过', '{}', NULL, ?, ?, ?)
     ON CONFLICT(app_id, capability) DO UPDATE SET
       status = 'approved',
       review_note = excluded.review_note,
       reviewed_at = excluded.reviewed_at,
       updated_at = excluded.updated_at`,
  ).run(app.id, timestamp, timestamp, timestamp);

  return { app: appById(app.id), created, secret };
}

// ---------------------------------------------------------------- 其它

/** 应用是否被下架 */
export function isAppSuspended(appRow) {
  return !!appRow && appRow.status === 'suspended';
}

/** 请求来源（给第三方应用的回跳 / 主题链接拼绝对地址用） */
export function publicBaseOf(req, publicOrigin) {
  if (publicOrigin) return String(publicOrigin).replace(/\/+$/, '');
  const host = String((req && req.headers && req.headers.host) || '127.0.0.1');
  return `http://${host}`;
}
