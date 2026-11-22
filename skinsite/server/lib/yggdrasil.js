import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { db, now, textureUrl } from '../db.js';
import { verifyPassword } from './password.js';
import { badRequest, forbidden, notFound } from './http.js';

// ---------------------------------------------------------------- RSA 密钥

let cachedKeys = null;

/** 第一次启动生成一把 Yggdrasil 材质签名密钥，之后一直复用（换钥匙会让旧客户端验签失败） */
export function loadKeys() {
  if (cachedKeys) return cachedKeys;
  fs.mkdirSync(path.dirname(config.keyFile), { recursive: true });
  let privatePem;
  if (fs.existsSync(config.keyFile)) {
    privatePem = fs.readFileSync(config.keyFile, 'utf8');
  } else {
    const pair = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    });
    privatePem = pair.privateKey;
    fs.writeFileSync(config.keyFile, privatePem, { mode: 0o600 });
    console.log(`[皮肤站] 已生成 Yggdrasil 签名密钥：${config.keyFile}`);
  }
  const privateKey = crypto.createPrivateKey(privatePem);
  const publicKey = crypto.createPublicKey(privateKey);
  cachedKeys = {
    privateKey,
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
  return cachedKeys;
}

/** 用 RSA-SHA1 给材质 base64 值签名（与 Mojang Yggdrasil 一致） */
function signValue(value) {
  const { privateKey } = loadKeys();
  return crypto.sign('sha1', Buffer.from(value, 'utf8'), privateKey).toString('base64');
}

// ---------------------------------------------------------------- 材质属性

/**
 * 生成 Yggdrasil 的 textures 属性：
 * value 是 base64(JSON)，signature 是它的 RSA-SHA1 签名，客户端据此确认材质没被篡改。
 */
export function texturesProperty(profile) {
  const textures = {};
  if (profile.skin) {
    textures.SKIN = {
      url: profile.skin.url,
      ...(profile.skin.model === 'slim' ? { metadata: { model: 'slim' } } : {}),
    };
  }
  if (profile.cape) {
    textures.CAPE = { url: profile.cape.url };
  }
  const payload = {
    timestamp: Date.now(),
    profileId: profile.id,
    profileName: profile.name,
    textures,
  };
  const value = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64');
  return { name: 'textures', value, signature: signValue(value) };
}

/** profile 的完整响应（含签名材质；unsigned=true 时保留材质但去掉 signature） */
export function profileResponse(profile, { unsigned = false } = {}) {
  const property = texturesProperty(profile);
  if (unsigned) delete property.signature;
  return {
    id: profile.id,
    name: profile.name,
    properties: [property],
  };
}

export function metaPayload() {
  const { publicPem } = loadKeys();
  return {
    meta: {
      serverName: config.siteName,
      implementationName: 'BlockBox Skin Site',
      implementationVersion: config.siteVersion,
      feature: { non_email_login: true, legacy_profiles: true },
      links: {
        homepage: config.publicOrigin,
        register: `${config.forumBaseUrl}/login.html?tab=register`,
      },
    },
    skinDomains: config.skinDomains,
    signaturePublickey: publicPem,
  };
}

// ---------------------------------------------------------------- 账号认证

/** 按用户名或邮箱找论坛账号（Yggdrasil 的 username 字段两者都接受） */
export function findAccount(nameOrEmail) {
  const value = String(nameOrEmail || '').trim();
  if (!value) return null;
  return (
    db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(value) ||
    db.prepare("SELECT * FROM users WHERE email <> '' AND email = ? COLLATE NOCASE").get(value) ||
    null
  );
}

export function checkPassword(user, password) {
  if (!user || user.password_set === 0) return false;
  return verifyPassword(String(password || ''), user.pass_hash);
}

export function assertUsable(user) {
  if (!user) throw new YggError('ForbiddenOperationException', '用户名或密码不正确');
  if (user.status === 'banned') throw new YggError('ForbiddenOperationException', '该账号已被封禁');
}

/** Yggdrasil 专用错误：路由层会转成 { error, errorMessage } */
export class YggError extends Error {
  constructor(type, message) {
    super(message);
    this.type = type;
  }
}

// ---------------------------------------------------------------- 令牌

const ACCESS_TTL = () => config.tokenTtl;

export function issueToken(userId, clientToken = '') {
  const token = crypto.randomBytes(32).toString('base64url');
  const client = clientToken || crypto.randomBytes(16).toString('base64url');
  const timestamp = now();
  db.prepare(
    'INSERT INTO skin_tokens (access_token, client_token, user_id, created_at, expires_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(token, client, userId, timestamp, timestamp + ACCESS_TTL(), timestamp);
  return { accessToken: token, clientToken: client, createdAt: timestamp };
}

export function tokenRow(token) {
  if (!token) return null;
  return db.prepare('SELECT * FROM skin_tokens WHERE access_token = ?').get(String(token));
}

export function validateToken(token) {
  const row = tokenRow(token);
  if (!row) return null;
  if (row.expires_at <= now()) {
    db.prepare('DELETE FROM skin_tokens WHERE access_token = ?').run(row.access_token);
    return null;
  }
  db.prepare('UPDATE skin_tokens SET last_used_at = ? WHERE access_token = ?').run(now(), row.access_token);
  return row;
}

export function refreshToken(token) {
  const row = validateToken(token);
  if (!row) return null;
  db.prepare('UPDATE skin_tokens SET expires_at = ? WHERE access_token = ?').run(now() + ACCESS_TTL(), token);
  return row;
}

export function invalidateToken(token) {
  db.prepare('DELETE FROM skin_tokens WHERE access_token = ?').run(String(token || ''));
}

export function purgeTokens() {
  db.prepare('DELETE FROM skin_tokens WHERE expires_at <= ?').run(now());
  db.prepare('DELETE FROM skin_joins WHERE created_at <= ?').run(now() - 3600);
}

// ---------------------------------------------------------------- 进服 JOIN

export function recordJoin(token, serverId, profileId) {
  const row = validateToken(token);
  if (!row) throw new YggError('ForbiddenOperationException', '无效的 accessToken');
  const profile = db.prepare('SELECT * FROM skin_profiles WHERE user_id = ?').get(row.user_id);
  if (!profile) throw new YggError('ForbiddenOperationException', '该账号还没有创建角色');
  if (profile.player_uuid.replace(/-/g, '') !== String(profileId || '').replace(/-/g, '')) {
    throw new YggError('ForbiddenOperationException', 'selectedProfile 与账号不匹配');
  }
  if (!serverId || String(serverId).length > 50) throw new YggError('IllegalArgumentException', 'serverId 不合法');
  db.prepare('INSERT OR REPLACE INTO skin_joins (server_id, user_id, created_at) VALUES (?, ?, ?)').run(
    String(serverId),
    row.user_id,
    now(),
  );
  return true;
}

export function findJoined(username, serverId) {
  return db
    .prepare(
      `SELECT p.* FROM skin_joins j
         JOIN skin_profiles p ON p.user_id = j.user_id
        WHERE j.server_id = ? AND p.player_name = ? COLLATE NOCASE AND j.created_at > ?`,
    )
    .get(String(serverId || ''), String(username || ''), now() - config.joinTtl);
}

export { textureUrl };
