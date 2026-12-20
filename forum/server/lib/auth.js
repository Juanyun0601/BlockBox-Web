import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { config } from '../config.js';
import { HttpError, forbidden, unauthorized, serializeCookie } from './http.js';
import { memberInfo } from './membership.js';

export const SESSION_COOKIE = 'bbf_sid';

const SCRYPT_KEYLEN = 64;
const SCRYPT_OPTIONS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

/** 生成密码哈希，格式 s1$盐$哈希（scrypt） */
export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT_KEYLEN, SCRYPT_OPTIONS);
  return `s1$${salt.toString('hex')}$${hash.toString('hex')}`;
}

/**
 * 不存在的账号走一遍同样耗时的密码校验，避免按响应快慢枚举出哪些用户名存在。
 * 哈希在首次用到时才算，模块加载不额外耽误启动。
 */
let dummyHash = '';
export function dummyPasswordCheck(password) {
  if (!dummyHash) dummyHash = hashPassword('blockbox-dummy-password-for-timing');
  verifyPassword(String(password == null ? '' : password), dummyHash);
  return false;
}
export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const parts = stored.split('$');
  if (parts.length !== 3 || parts[0] !== 's1') return false;
  const salt = Buffer.from(parts[1], 'hex');
  const expected = Buffer.from(parts[2], 'hex');
  let actual;
  try {
    actual = crypto.scryptSync(password, salt, expected.length, SCRYPT_OPTIONS);
  } catch {
    return false;
  }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/**
 * 会话令牌在库里只存这个哈希。
 *
 * 令牌本身是随机 256 位，不需要慢哈希，sha256 足够；这样数据库文件或备份外泄时，
 * 拿到的是哈希而不是能直接塞进 Cookie 的登录态。
 */
export function hashSessionToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

export function createSession(userId, { ip = '', ua = '' } = {}) {
  const token = crypto.randomBytes(32).toString('base64url');
  const createdAt = now();
  const expiresAt = createdAt + config.sessionDays * 86400;
  db.prepare(
    'INSERT INTO sessions (token, user_id, created_at, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)',
  ).run(
    hashSessionToken(token),
    userId,
    createdAt,
    expiresAt,
    String(ip).slice(0, 64),
    String(ua).slice(0, 200),
  );
  return { token, expiresAt };
}

const SESSION_USER_SQL = `
  SELECT u.id, u.username, u.display_name, u.email, u.bio, u.avatar, u.cover, u.role, u.status,
         u.muted_until, u.mute_scope, u.mute_reason,
         u.thread_count, u.post_count, u.points, u.quiz_passed_at, u.quiz_best_score,
         u.email_verified_at, u.password_set, u.created_at, u.last_seen_at,
         u.supporter_at, u.member_tier, u.member_until,
         s.expires_at
    FROM sessions s
    JOIN users u ON u.id = s.user_id
   WHERE s.token = ? AND s.expires_at > ?`;

/** 用 token 换用户，顺手刷新最近活跃时间（5 分钟一次） */
export function userFromToken(token) {
  if (!token) return null;
  const hashed = hashSessionToken(token);
  let row = db.prepare(SESSION_USER_SQL).get(hashed, now());
  let legacyToken = '';
  if (!row) {
    // 升级前签发的会话在库里还是明文令牌：认一次，并就地改写成哈希，老用户不用重新登录
    row = db.prepare(SESSION_USER_SQL).get(token, now());
    if (row) legacyToken = token;
  }
  if (!row) return null;
  if (legacyToken) {
    try {
      db.prepare('UPDATE sessions SET token = ? WHERE token = ?').run(hashed, legacyToken);
    } catch {
      // 并发的另一个请求已经改写过了，忽略即可
    }
  }
  const current = now();
  if (current - row.last_seen_at > 300) {
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(current, row.id);
    row.last_seen_at = current;
  }
  return row;
}

export function destroySession(token) {
  if (!token) return;
  // 老会话可能是明文存的，两种形态一起删，避免留下还能用的登录态
  db.prepare('DELETE FROM sessions WHERE token IN (?, ?)').run(hashSessionToken(token), String(token));
}

export function sessionCookie(res, token, expiresAt) {
  const maxAge = Math.max(60, expiresAt - now());
  res.setHeader(
    'set-cookie',
    serializeCookie(SESSION_COOKIE, token, {
      maxAge,
      secure: config.secureCookie,
      sameSite: 'Lax',
      domain: config.cookieDomain,
    }),
  );
}

export function clearSessionCookie(res) {
  res.setHeader(
    'set-cookie',
    serializeCookie(SESSION_COOKIE, '', {
      maxAge: 0,
      secure: config.secureCookie,
      sameSite: 'Lax',
      domain: config.cookieDomain,
    }),
  );
}

export function requireUser(user) {
  if (!user) throw unauthorized();
  return user;
}

/** 是否管理员级（管理员 / 次级管理员都算） */
export function isAdminRole(role) {
  return role === 'admin' || role === 'moderator';
}

/** 管理后台各功能：管理员和次级管理员都能用 */
export function requireAdmin(user) {
  requireUser(user);
  if (!isAdminRole(user.role)) throw forbidden('需要管理员权限');
  return user;
}

/** 只有真正的管理员能做（如设置别人的管理员权限），次级管理员不行 */
export function requireHeadAdmin(user) {
  requireUser(user);
  if (user.role !== 'admin') throw forbidden('只有管理员才能设置管理权限');
  return user;
}

/** 发帖 / 回复前检查账号状态（只看登录与禁言，不再要求先过入站答题） */
export function assertCanPost(user, kind = 'thread') {
  requireUser(user);
  const mute = muteError(user, kind);
  if (mute) throw mute;
  return user;
}

/** 禁言能管到的内容：thread 发帖 / reply 回复 / dm 私信 / group 群聊；all 表示全部都禁 */
export const MUTE_SCOPES = ['thread', 'reply', 'dm', 'group'];

const MUTE_SCOPE_LABELS = { thread: '发帖', reply: '回复', dm: '私信', group: '群聊' };

/** 把数据库里的 mute_scope 拆成范围列表（空 / all 都表示全部） */
export function muteScopeList(value) {
  const raw = String(value == null ? '' : value).trim().toLowerCase();
  if (!raw || raw === 'all') return MUTE_SCOPES.slice();
  const picked = raw.split(/[,\s]+/).filter((item) => MUTE_SCOPES.includes(item));
  return MUTE_SCOPES.filter((scope) => picked.includes(scope));
}

/** 归一化成存库的写法：全选存 all，否则存 thread,reply 这样的列表 */
export function normalizeMuteScope(value) {
  const list = muteScopeList(value);
  return list.length === MUTE_SCOPES.length ? 'all' : list.join(',');
}

/** 禁言范围的中文说法，用在提示语里 */
export function muteScopeLabel(value) {
  return muteScopeList(value)
    .map((scope) => MUTE_SCOPE_LABELS[scope])
    .join('、');
}

/** 禁言是否还在生效（永久禁言 muted_until 为 0） */
export function muteActive(user) {
  if (!user || user.status !== 'muted') return false;
  const until = Number(user.muted_until || 0);
  return until === 0 || until > now();
}

/** 服务器本地时间：2026-11-01 20:42（禁言提示里给人看的时间） */
export function localTime(seconds) {
  const d = new Date(Number(seconds) * 1000);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 被禁言时返回要抛出的错误，没被禁言返回 null。
 * kind：thread 发帖 / reply 回复 / dm 私信
 */
export function muteError(user, kind = 'thread') {
  requireUser(user);
  if (user.status === 'banned') throw forbidden('该账号已被封禁，无法发言');
  if (!muteActive(user)) return null;
  if (!muteScopeList(user.mute_scope).includes(kind)) return null;

  const until = Number(user.muted_until || 0)
    ? `${localTime(user.muted_until)} 解除`
    : '管理员解除为止';
  const reason = String(user.mute_reason || '').trim();
  return new HttpError(
    403,
    `账号已被禁言：禁止${muteScopeLabel(user.mute_scope)}（${until}）${reason ? `，理由：${reason}` : ''}`,
    'muted',
  );
}

/** 对外输出的用户信息（不含邮箱哈希等敏感字段） */
export function publicUser(row, { self = false } = {}) {
  if (!row) return null;
  // 到期未处理的禁言按正常显示，避免列表里一直挂着「禁言」
  const expired = !muteActive(row) && row.status === 'muted';
  const data = {
    id: row.id,
    username: row.username,
    display_name: row.display_name || row.username,
    bio: row.bio || '',
    avatar: row.avatar || '',
    cover: row.cover || '',
    role: row.role,
    status: expired ? 'active' : row.status,
    muted_until: expired ? 0 : row.muted_until || 0,
    thread_count: row.thread_count || 0,
    post_count: row.post_count || 0,
    points: row.points || 0,
    quiz_passed: !!row.quiz_passed_at,
    quiz_passed_at: row.quiz_passed_at || 0,
    quiz_best_score: row.quiz_best_score ?? -1,
    created_at: row.created_at,
    last_seen_at: row.last_seen_at || 0,
    // 会员身份（支持者永久 / 体验、标准按到期时间）：勋章墙、个人主页和购买页都看这个
    member: memberInfo(row),
  };
  if (self || isAdminRole(row.role)) {
    data.email = row.email || '';
    data.email_verified = !!row.email_verified_at;
    data.password_set = row.password_set === undefined ? true : !!row.password_set;
    data.mute_scope = row.mute_scope || 'all';
    data.mute_reason = row.mute_reason || '';
    data.mute_by = row.mute_by || '';
  }
  return data;
}
