import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { badRequest, notFound, unauthorized } from '../lib/http.js';
import { requireAdmin } from '../lib/auth.js';
import { DM_SELECT, ONLINE_WINDOW, dmOut, peerOut } from '../lib/social.js';
import {
  guestFromToken,
  isSupportUser,
  openGuestSupportSession,
  supportUserId,
} from '../lib/support.js';
import { enforce } from '../lib/rate-limit.js';
import { int, text } from '../lib/validate.js';

/**
 * 官方客服。
 *
 * 玩家在聊天页里给「方块盒子官方客服」发私信；管理员登录后台后，
 * 以客服账号的身份查看这些会话并回复（回复直接写进私信表，
 * 客户端下一次轮询 / 打开会话就能看到）。
 *
 * 没登录论坛的访客也能找客服：在启动器或论坛聊天页里直接打开官方客服聊天，
 * 走 /api/support/guest/ 这几个匿名接口，会话凭证是客户端本地保存的随机口令。
 * 后台「客服消息」里同样能看到这些未登录访客并回复。
 */

/** 会话列表：只列和客服有过消息往来的玩家，按最后一条消息时间倒序 */
function listConversations(supportId, limit = 100) {
  return db
    .prepare(
      `SELECT u.id, u.username, u.display_name, u.avatar, u.status, u.last_seen_at,
              d.id AS last_id, d.body, d.kind, d.created_at, d.sender_id,
              (SELECT COUNT(*) FROM direct_messages x
                WHERE x.sender_id = u.id AND x.peer_id = ? AND x.read_at = 0) AS unread
         FROM users u
         JOIN direct_messages d ON d.id = (
           SELECT MAX(m.id) FROM direct_messages m
            WHERE (m.sender_id = ? AND m.peer_id = u.id)
               OR (m.sender_id = u.id AND m.peer_id = ?)
         )
        ORDER BY d.id DESC
        LIMIT ?`,
    )
    .all(supportId, supportId, supportId, limit)
    .map((row) => ({
      user: {
        ...peerOut(row),
        status: row.status || 'active',
      },
      unread: row.unread || 0,
      last_message: {
        id: row.last_id,
        body: row.body,
        kind: row.kind || 'text',
        created_at: row.created_at,
        mine: row.sender_id === supportId,
      },
    }));
}

/** 客服 id 与账号卡片 */
function supportInfo() {
  const supportId = supportUserId();
  const row = db.prepare('SELECT * FROM users WHERE id = ?').get(supportId);
  return { supportId, support: peerOut(row) };
}

// ---------------------------------------------------------------- 免登录客服

/** 一个免登录访客的账号卡片（后台列表 / 会话头用） */
function guestOut(row) {
  return {
    id: row.id,
    username: `guest_${row.id}`,
    display_name: `未登录访客 #${row.id}`,
    avatar: '',
    created_at: row.created_at || 0,
    last_seen_at: row.last_seen_at || 0,
    online: now() - (row.last_seen_at || 0) <= ONLINE_WINDOW,
  };
}

/** 免登录客服消息：viewer = guest / support，决定 mine */
function guestMessageOut(row, viewer) {
  return {
    id: row.id,
    kind: 'text',
    body: row.body,
    mine: row.sender === viewer,
    created_at: row.created_at,
    read_at: row.read_at || 0,
  };
}

/** 公共接口：按请求里的口令找回访客，口令失效回 401 让客户端重新开会话 */
function requireGuest(token) {
  const guest = guestFromToken(token);
  if (!guest) throw unauthorized('免登录会话已失效，请重新连接客服', 'guest_session_invalid');
  return guest;
}

/** 按 IP 限流用的短指纹（不存原始 IP） */
function ipKey(ip) {
  return crypto.createHash('sha256').update(String(ip || '')).digest('hex').slice(0, 16);
}

/** 后台会话列表：有消息往来的免登录访客，按最后一条消息倒序 */
function listGuestConversations(limit = 100) {
  return db
    .prepare(
      `SELECT g.id AS guest_id, g.created_at AS guest_created_at, g.last_seen_at,
              d.id AS last_id, d.body, d.created_at AS last_created_at, d.sender,
              (SELECT COUNT(*) FROM support_guest_messages x
                WHERE x.guest_id = g.id AND x.sender = 'guest' AND x.read_at = 0) AS unread
         FROM support_guests g
         JOIN support_guest_messages d ON d.id = (
           SELECT MAX(m.id) FROM support_guest_messages m WHERE m.guest_id = g.id
         )
        ORDER BY d.id DESC
        LIMIT ?`,
    )
    .all(limit)
    .map((row) => ({
      guest: guestOut({
        id: row.guest_id,
        created_at: row.guest_created_at,
        last_seen_at: row.last_seen_at,
      }),
      unread: row.unread || 0,
      last_message: {
        id: row.last_id,
        body: row.body,
        kind: 'text',
        created_at: row.last_created_at,
        mine: row.sender === 'support',
      },
    }));
}

/** 免登录会话的消息分页：after_id 拉更新、before_id 翻更早、都为 0 取最近一页 */
function guestPage(guestId, { afterId = 0, beforeId = 0, limit = 60 } = {}) {
  if (afterId > 0) {
    const rows = db
      .prepare(
        `SELECT * FROM support_guest_messages
          WHERE guest_id = ? AND id > ?
          ORDER BY id ASC
          LIMIT 50`,
      )
      .all(guestId, afterId);
    return { rows, hasMore: false };
  }
  const size = Math.min(100, Math.max(1, limit));
  if (beforeId > 0) {
    const rows = db
      .prepare(
        `SELECT * FROM support_guest_messages
          WHERE guest_id = ? AND id < ?
          ORDER BY id DESC
          LIMIT ?`,
      )
      .all(guestId, beforeId, size + 1);
    const hasMore = rows.length > size;
    return { rows: rows.slice(0, size).reverse(), hasMore };
  }
  const rows = db
    .prepare('SELECT * FROM support_guest_messages WHERE guest_id = ? ORDER BY id DESC LIMIT ?')
    .all(guestId, size + 1);
  const hasMore = rows.length > size;
  return { rows: rows.slice(0, size).reverse(), hasMore };
}

export default function register(router) {
  /** 工作台首页：客服账号信息 + 所有会话 + 总未读（含未登录访客） */
  router.get('/api/admin/support/overview', async (ctx) => {
    requireAdmin(ctx.user);
    const { supportId, support } = supportInfo();
    const conversations = listConversations(supportId);
    const guests = listGuestConversations();
    const unreadTotal =
      conversations.reduce((sum, item) => sum + item.unread, 0) +
      guests.reduce((sum, item) => sum + item.unread, 0);
    return {
      support,
      conversations,
      guests,
      unread_total: unreadTotal,
    };
  });

  /** 打开某个玩家的会话：顺手把玩家发来的消息标记为已读 */
  router.get('/api/admin/support/conversations/:userId', async (ctx) => {
    requireAdmin(ctx.user);
    const { supportId } = supportInfo();
    const userId = int(ctx.params.userId, { field: '玩家' });
    if (isSupportUser(userId)) throw badRequest('这是官方客服自己');
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    if (!target) throw notFound('用户不存在');

    db.prepare(
      'UPDATE direct_messages SET read_at = ? WHERE sender_id = ? AND peer_id = ? AND read_at = 0',
    ).run(now(), userId, supportId);

    const beforeId = int(ctx.url.searchParams.get('before_id'), { field: 'before_id', fallback: 0 });
    const limit = Math.min(100, Math.max(1, int(ctx.url.searchParams.get('limit'), { field: 'limit', fallback: 60 })));
    const params = [supportId, userId, userId, supportId];
    let where = '';
    if (beforeId > 0) {
      where = 'AND m.id < ?';
      params.push(beforeId);
    }
    const rows = db
      .prepare(
        `${DM_SELECT}
          WHERE ((m.sender_id = ? AND m.peer_id = ?) OR (m.sender_id = ? AND m.peer_id = ?)) ${where}
          ORDER BY m.id DESC
          LIMIT ?`,
      )
      .all(...params, limit + 1);

    const hasMore = rows.length > limit;
    const messages = rows.slice(0, limit).reverse().map((row) => dmOut(row, supportId));
    return {
      user: {
        ...peerOut(target),
        bio: target.bio || '',
        created_at: target.created_at || 0,
        status: target.status || 'active',
      },
      messages,
      has_more: hasMore,
    };
  });

  /** 以官方客服的身份回复玩家：写进私信表，客户端轮询即可收到 */
  router.post('/api/admin/support/conversations/:userId', async (ctx) => {
    requireAdmin(ctx.user);
    const { supportId } = supportInfo();
    const userId = int(ctx.params.userId, { field: '玩家' });
    if (isSupportUser(userId)) throw badRequest('这是官方客服自己');
    const target = db.prepare('SELECT id FROM users WHERE id = ?').get(userId);
    if (!target) throw notFound('用户不存在');

    const body = await ctx.json();
    const content = text(body.body, { field: '回复内容', min: 1, max: 1000 });

    const timestamp = now();
    const result = db
      .prepare(
        `INSERT INTO direct_messages (sender_id, peer_id, body, kind, created_at)
         VALUES (?, ?, ?, 'text', ?)`,
      )
      .run(supportId, userId, content, timestamp);
    // 客服刚刚在线过：玩家端看到的「最近活跃」不会一直停在创建时间
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(timestamp, supportId);

    const row = db.prepare(`${DM_SELECT} WHERE m.id = ?`).get(Number(result.lastInsertRowid));
    return { message: dmOut(row, supportId) };
  });

  // ---------------- 免登录访客（启动器未登录时用，不要求登录） ----------------

  /**
   * 打开 / 找回免登录会话。客户端第一次没有口令，服务端签发一个；
   * 之后带上来同一个口令就能继续这段会话，换设备 / 清本地数据就是新会话。
   */
  router.post('/api/support/guest/session', async (ctx) => {
    const body = await ctx.json();
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    if (token && guestFromToken(token)) {
      const { token: kept } = openGuestSupportSession(token);
      return { token: kept, support: supportInfo().support };
    }
    // 每次签发 / 找回都走这一步：新开一个会话才计数，找回不带有效口令时由这里控制频率
    enforce(`support-guest-session:${ipKey(ctx.ip)}`, 60, 60 * 60 * 1000, '创建免登录会话太频繁');
    const { token: fresh } = openGuestSupportSession('');
    return { token: fresh, support: supportInfo().support };
  });

  /** 免登录访客拉消息：before_id 翻更早，after_id 轮询新消息，都为 0 取最近一页 */
  router.post('/api/support/guest/poll', async (ctx) => {
    const body = await ctx.json();
    const guest = requireGuest(body.token);
    enforce(`support-guest-poll:${guest.id}`, 240, 60 * 1000, '刷新太频繁');

    const afterId = int(body.after_id, { field: 'after_id', fallback: 0 });
    const beforeId = int(body.before_id, { field: 'before_id', fallback: 0 });
    const limit = int(body.limit, { field: 'limit', fallback: 60 });

    // 访客来拉消息就说明看到了客服的回复：先标已读，再把消息带回去
    const timestamp = now();
    db.prepare(
      "UPDATE support_guest_messages SET read_at = ? WHERE guest_id = ? AND sender = 'support' AND read_at = 0",
    ).run(timestamp, guest.id);
    db.prepare('UPDATE support_guests SET last_seen_at = ? WHERE id = ? AND last_seen_at < ?').run(
      timestamp,
      guest.id,
      timestamp - 30,
    );
    const { rows, hasMore } = guestPage(guest.id, { afterId, beforeId, limit });

    return {
      support: supportInfo().support,
      messages: rows.map((row) => guestMessageOut(row, 'guest')),
      has_more: hasMore,
    };
  });

  /** 免登录访客发一条文字消息；频率按会话和来源 IP 双重限制 */
  router.post('/api/support/guest/messages', async (ctx) => {
    const body = await ctx.json();
    const guest = requireGuest(body.token);
    enforce(`support-guest-msg:${guest.id}`, 20, 60 * 1000, '消息发得太频繁');
    enforce(`support-guest-msg-ip:${ipKey(ctx.ip)}`, 120, 10 * 60 * 1000, '消息发得太频繁');
    const content = text(body.body, { field: '消息内容', min: 1, max: 1000 });

    const timestamp = now();
    const result = db
      .prepare(
        `INSERT INTO support_guest_messages (guest_id, sender, body, created_at)
         VALUES (?, 'guest', ?, ?)`,
      )
      .run(guest.id, content, timestamp);
    db.prepare('UPDATE support_guests SET last_seen_at = ? WHERE id = ?').run(timestamp, guest.id);

    const row = db
      .prepare('SELECT * FROM support_guest_messages WHERE id = ?')
      .get(Number(result.lastInsertRowid));
    return { message: guestMessageOut(row, 'guest') };
  });

  /** 后台打开某个免登录访客的会话：顺手把访客发来的消息标成已读 */
  router.get('/api/admin/support/guests/:guestId', async (ctx) => {
    requireAdmin(ctx.user);
    const guestId = int(ctx.params.guestId, { field: '访客' });
    const guest = db.prepare('SELECT * FROM support_guests WHERE id = ?').get(guestId);
    if (!guest) throw notFound('访客会话不存在');

    db.prepare(
      "UPDATE support_guest_messages SET read_at = ? WHERE guest_id = ? AND sender = 'guest' AND read_at = 0",
    ).run(now(), guestId);

    const beforeId = int(ctx.url.searchParams.get('before_id'), { field: 'before_id', fallback: 0 });
    const limit = Math.min(100, Math.max(1, int(ctx.url.searchParams.get('limit'), { field: 'limit', fallback: 60 })));
    const { rows, hasMore } = guestPage(guestId, { beforeId, limit });
    return {
      guest: guestOut(guest),
      messages: rows.map((row) => guestMessageOut(row, 'support')),
      has_more: hasMore,
    };
  });

  /** 以官方客服身份回复免登录访客：启动器下一轮轮询就能收到 */
  router.post('/api/admin/support/guests/:guestId', async (ctx) => {
    requireAdmin(ctx.user);
    const { supportId } = supportInfo();
    const guestId = int(ctx.params.guestId, { field: '访客' });
    const guest = db.prepare('SELECT id FROM support_guests WHERE id = ?').get(guestId);
    if (!guest) throw notFound('访客会话不存在');

    const body = await ctx.json();
    const content = text(body.body, { field: '回复内容', min: 1, max: 1000 });

    const timestamp = now();
    const result = db
      .prepare(
        `INSERT INTO support_guest_messages (guest_id, sender, body, created_at)
         VALUES (?, 'support', ?, ?)`,
      )
      .run(guestId, content, timestamp);
    // 客服刚刚在线过：访客端看到的「最近活跃」不会一直停在创建时间
    db.prepare('UPDATE users SET last_seen_at = ? WHERE id = ?').run(timestamp, supportId);

    const row = db
      .prepare('SELECT * FROM support_guest_messages WHERE id = ?')
      .get(Number(result.lastInsertRowid));
    return { message: guestMessageOut(row, 'support') };
  });
}
