import { db, now } from '../db.js';
import { config } from '../config.js';
import { forbidden, unauthorized } from './http.js';

/**
 * 论坛会话表是唯一的登录凭据来源。
 * 浏览器：论坛在 .mcblockbox.top 上种下 bbf_sid，皮肤站直接读到；
 * 启动器：没有共享 Cookie 罐，改用 Authorization: Bearer <bbf_sid>。
 */
const SESSION_USER_SQL = `
  SELECT u.id, u.username, u.display_name, u.avatar, u.role, u.status,
         u.created_at, u.last_seen_at, s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
   WHERE s.token = ? AND s.expires_at > ?`;

export function userFromToken(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const row = db.prepare(SESSION_USER_SQL).get(token, now());
  if (!row) return null;
  if (row.status === 'banned') return null;
  return row;
}

/** 从请求里取会话 token：Cookie 优先，其次 Authorization 头 */
export function sessionToken(ctx) {
  const fromCookie = ctx.cookies?.[config.sessionCookie];
  if (fromCookie) return fromCookie;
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

/** 未登录时把页面送去论坛登录页，登录完按 next 回来 */
export function loginUrl(nextPath = '/') {
  const safeNext = String(nextPath).startsWith('/') ? nextPath : '/';
  const target = `${config.publicOrigin}${safeNext}`;
  return `${config.forumBaseUrl}/login.html?next=${encodeURIComponent(target)}`;
}

/** 允许的登录回跳：只接受本站 / 配置白名单，防止被拿来做开放重定向 */
export function safeNext(value, fallback = '/') {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) return raw;
  if (config.loginNextAllow.some((origin) => raw === origin || raw.startsWith(`${origin}/`))) return raw;
  return fallback;
}
