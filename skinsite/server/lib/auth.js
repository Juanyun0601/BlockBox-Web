import { db, now, sha256Hex } from '../db.js';
import { config } from '../config.js';
import { forbidden, unauthorized } from './http.js';
import { oauthEnabled } from './oauth.js';
import { safeNext } from './next.js';

export { safeNext };

/**
 * 登录凭据来源（按优先级）：
 * 1. 皮肤站自己的会话 Cookie（bbs_sid）——论坛 OAuth 登录后由皮肤站下发；
 * 2. 旧版论坛会话 Cookie（bbf_sid）——论坛同域下发，兼容未迁移的老用户与启动器；
 * 3. Authorization: Bearer / X-Blockbox-Session —— 启动器没有 Cookie 罐时用。
 */
const SESSION_USER_SQL = `
  SELECT u.id, u.username, u.display_name, u.avatar, u.role, u.status,
         u.created_at, u.last_seen_at, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
   WHERE s.token = ? AND s.expires_at > ?`;

/** 皮肤站 OAuth 会话：库里只存 token 的 sha256 */
const SKIN_SESSION_USER_SQL = `
  SELECT u.id, u.username, u.display_name, u.avatar, u.role, u.status,
         u.created_at, u.last_seen_at, s.expires_at
    FROM skin_sessions s
    JOIN users u ON u.id = s.user_id
   WHERE s.token_hash = ? AND s.expires_at > ?`;

export function userFromToken(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const hashed = sha256Hex(token);
  // 论坛 sessions 表里存的是令牌的 sha256（2026-12 起）；先按哈希查，
  // 查不到再按明文查一次，兼容论坛升级前签发、还没被就地改写的老会话。
  let row = db.prepare(SESSION_USER_SQL).get(hashed, now());
  if (!row) row = db.prepare(SESSION_USER_SQL).get(token, now());
  // 再皮肤站自己的 OAuth 会话（库里同样只存 token 的 sha256）
  if (!row) row = db.prepare(SKIN_SESSION_USER_SQL).get(hashed, now());
  if (!row) return null;
  if (row.status === 'banned') return null;
  return row;
}

/** 从请求里取会话 token：皮肤站 Cookie → 旧论坛 Cookie → Authorization / X-Blockbox */
export function sessionToken(ctx) {
  const fromSkin = ctx.cookies?.[config.skinSessionCookie];
  if (fromSkin) return fromSkin;
  const fromForum = ctx.cookies?.[config.sessionCookie];
  if (fromForum) return fromForum;
  const header = String(ctx.req.headers.authorization || '');
  const match = /^Bearer\s+(.+)$/i.exec(header);
  if (match) return match[1].trim();
  const alt = ctx.req.headers['x-blockbox-session'];
  if (typeof alt === 'string' && alt) return alt.trim();
  return '';
}

export function requireUser(ctx) {
  if (!ctx.user) throw unauthorized('请先登录方块盒子账号', 'login_required');
  if (ctx.user.status === 'banned') throw forbidden('该账号已被封禁', 'banned');
  return ctx.user;
}

/** 管理员 / 次级管理员：可以删除任何人的公开皮肤 */
export function isAdmin(user) {
  return !!user && (user.role === 'admin' || user.role === 'moderator');
}

export function requireAdmin(ctx) {
  requireUser(ctx);
  if (!isAdmin(ctx.user)) throw forbidden('需要管理员权限', 'admin_required');
  return ctx.user;
}

export function publicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    display_name: row.display_name || row.username,
    avatar: row.avatar || '',
    role: row.role,
    status: row.status,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at || 0,
  };
}

/** 旧论坛登录页（OAuth 不可用时的回退路径） */
export function forumLoginUrl(nextPath = '/') {
  const safe = safeNext(nextPath, '/');
  const target = safe.startsWith('http') ? safe : `${config.publicOrigin}${safe}`;
  return `${config.forumBaseUrl}/login.html?next=${encodeURIComponent(target)}`;
}

/**
 * 登录入口：OAuth 可用时走皮肤站自己的 /oauth/forum/start，
 * 否则回退「论坛登录页 + next 回跳」的旧流程。
 */
export function loginUrl(nextPath = '/') {
  const safe = safeNext(nextPath, '/');
  if (oauthEnabled()) return `/oauth/forum/start?next=${encodeURIComponent(safe)}`;
  return forumLoginUrl(safe);
}
