/**
 * 转载认领：原创作者看到别人转载了自己的作品后，可以提交「认领该内容」。
 *
 * 流程：
 * 1. 认领人在转载帖里点「认领该内容」，填一句说明，生成一条待处理认领；
 * 2. 认领人和转载作者在认领单里互相发消息沟通（不需要先加好友）；
 * 3. 转载作者在创作中心 / 帖子详情里同意后，作品作者改成认领人，
 *    转载标记与转载原链接一起清掉，作品归原创作者所有；同帖其他待处理认领自动失效。
 *
 * 权限：只有转载作者本人（或管理员）能同意 / 拒绝；认领人可以撤回；
 * 别人看不到认领单与沟通记录。同意后原作者的每一条其他待处理认领都会作废。
 */
import { db, now, paginate, transaction } from '../db.js';
import { badRequest, forbidden, notFound } from '../lib/http.js';
import { assertCanPost, isAdminRole, muteError, requireUser } from '../lib/auth.js';
import { enforce } from '../lib/rate-limit.js';
import { text } from '../lib/validate.js';
import { claimMessageOut, claimOut, threadOut } from '../lib/serialize.js';
import { createNotification } from '../lib/notify.js';
import { getThread, invalidateHotRanking, invalidateUserFeed } from '../lib/queries.js';

const CLAIM_SELECT = `
  SELECT c.id, c.thread_id, c.message, c.status, c.created_at, c.updated_at, c.handled_at,
         c.claimant_id, cu.username AS claimant_username,
         cu.display_name AS claimant_display_name, cu.avatar AS claimant_avatar,
         c.author_id, au.username AS author_username,
         au.display_name AS author_display_name, au.avatar AS author_avatar,
         t.title AS thread_title, t.deleted AS thread_deleted,
         (SELECT COUNT(*) FROM thread_claim_messages m WHERE m.claim_id = c.id) AS message_count,
         (SELECT m.content FROM thread_claim_messages m WHERE m.claim_id = c.id
           ORDER BY m.id DESC LIMIT 1) AS last_message,
         (SELECT m.created_at FROM thread_claim_messages m WHERE m.claim_id = c.id
           ORDER BY m.id DESC LIMIT 1) AS last_message_at
    FROM thread_claims c
    JOIN threads t ON t.id = c.thread_id
    JOIN users cu ON cu.id = c.claimant_id
    JOIN users au ON au.id = c.author_id`;

function getClaim(claimId) {
  if (!Number.isInteger(claimId) || claimId <= 0) return null;
  return db.prepare(`${CLAIM_SELECT} WHERE c.id = ?`).get(claimId);
}

/** 认领单只给认领人、转载作者和管理员看；其余人一律当作不存在 */
function requireClaimForViewer(claimId, user) {
  const claim = getClaim(claimId);
  if (!claim || claim.thread_deleted) throw notFound('认领不存在或作品已被删除');
  if (!user) throw forbidden('请先登录');
  if (user.id !== claim.claimant_id && user.id !== claim.author_id && !isAdminRole(user.role)) {
    throw notFound('认领不存在');
  }
  return claim;
}

/** 认领单里双方可见的消息（按时间正序） */
function claimMessages(claimId) {
  return db
    .prepare(
      `SELECT m.id, m.claim_id, m.content, m.created_at, m.sender_id,
              u.username AS sender_username, u.display_name AS sender_display_name,
              u.avatar AS sender_avatar
         FROM thread_claim_messages m
         JOIN users u ON u.id = m.sender_id
        WHERE m.claim_id = ?
        ORDER BY m.id`,
    )
    .all(claimId);
}

/** 给认领对方发一条站内通知：thread 标题 + 一句话摘要，客户端按 target_kind='claim' 展示 */
function notifyClaim({ userId, actorId, thread, content }) {
  if (!userId || userId === actorId) return;
  createNotification({
    userId,
    type: 'system',
    targetKind: 'claim',
    actorId,
    threadId: thread.id,
    postId: null,
    threadTitle: thread.title,
    content,
    excerptMax: 120,
  });
}

function insertClaimMessage(claimId, senderId, content) {
  const result = db
    .prepare('INSERT INTO thread_claim_messages (claim_id, sender_id, content, created_at) VALUES (?, ?, ?, ?)')
    .run(claimId, senderId, content, now());
  return db
    .prepare(
      `SELECT m.id, m.claim_id, m.content, m.created_at, m.sender_id,
              u.username AS sender_username, u.display_name AS sender_display_name,
              u.avatar AS sender_avatar
         FROM thread_claim_messages m
         JOIN users u ON u.id = m.sender_id
        WHERE m.id = ?`,
    )
    .get(result.lastInsertRowid);
}

export default function register(router) {
  // ---------------- 提交认领 ----------------

  router.post('/api/threads/:id/claim', async (ctx) => {
    const user = assertCanPost(ctx.user, 'thread');
    enforce(`claim:${user.id}`, 5, 86400000, '认领提交太频繁，请明天再试');

    const thread = getThread(Number(ctx.params.id));
    if (!thread || thread.deleted) throw notFound('主题不存在或已被删除');
    if (thread.source_type !== 'repost') {
      throw badRequest('这个作品是原创，不需要认领', 'not_repost');
    }
    if (thread.author_id === user.id) {
      throw badRequest('不能认领自己发布的作品', 'claim_self');
    }

    const body = await ctx.json();
    const message = text(body.message, {
      field: '认领说明',
      min: 1,
      max: 300,
      optional: true,
    });

    const pending = db
      .prepare("SELECT id FROM thread_claims WHERE thread_id = ? AND claimant_id = ? AND status = 'pending'")
      .get(thread.id, user.id);
    if (pending) throw badRequest('你已经提交过认领，等作者处理就好', 'claim_exists');

    const timestamp = now();
    const result = db
      .prepare(
        `INSERT INTO thread_claims (thread_id, claimant_id, author_id, message, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?)`,
      )
      .run(thread.id, user.id, thread.author_id, message, timestamp, timestamp);

    notifyClaim({
      userId: thread.author_id,
      actorId: user.id,
      thread,
      content: message || `有人认领了你转载的作品《${thread.title}》`,
    });

    return { claim: claimOut(getClaim(Number(result.lastInsertRowid)), { withThread: true }) };
  });

  // ---------------- 我的认领列表（收件 / 发件） ----------------

  router.get('/api/me/claims', async (ctx) => {
    const user = requireUser(ctx.user);
    const box = String(ctx.url.searchParams.get('box') || 'incoming').toLowerCase();
    const status = String(ctx.url.searchParams.get('status') || 'all').toLowerCase();
    const threadId = Number(ctx.url.searchParams.get('thread_id') || 0);
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20);

    if (box !== 'incoming' && box !== 'outgoing') {
      throw badRequest('box 只能是 incoming（别人认领我的作品）或 outgoing（我认领的作品）');
    }

    const where = [box === 'incoming' ? 'c.author_id = ?' : 'c.claimant_id = ?'];
    const params = [user.id];
    if (status === 'pending') {
      where.push("c.status = 'pending'");
    } else if (status && status !== 'all') {
      if (!['approved', 'rejected', 'cancelled'].includes(status)) throw badRequest('status 不正确');
      where.push('c.status = ?');
      params.push(status);
    }
    if (Number.isInteger(threadId) && threadId > 0) {
      where.push('c.thread_id = ?');
      params.push(threadId);
    }
    // 作品被删掉后认领单跟着失效，不再出现在列表里
    where.push('c.thread_id IN (SELECT id FROM threads WHERE deleted = 0)');

    const whereSql = `WHERE ${where.join(' AND ')}`;
    const total = db
      .prepare(`SELECT COUNT(*) AS n FROM thread_claims c ${whereSql}`)
      .get(...params).n;
    const rows = db
      .prepare(
        `${CLAIM_SELECT} ${whereSql}
         ORDER BY CASE WHEN c.status = 'pending' THEN 0 ELSE 1 END, c.created_at DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset);

    return {
      box,
      claims: rows.map((row) => claimOut(row, { withThread: true })),
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  // ---------------- 认领详情 + 沟通记录 ----------------

  router.get('/api/claims/:id', async (ctx) => {
    const user = requireUser(ctx.user);
    const claim = requireClaimForViewer(Number(ctx.params.id), user);
    return {
      claim: claimOut(claim, { withThread: true }),
      messages: claimMessages(claim.id).map(claimMessageOut),
      my_role: claim.claimant_id === user.id ? 'claimant' : claim.author_id === user.id ? 'author' : 'admin',
    };
  });

  // ---------------- 在认领单里发消息 ----------------

  router.post('/api/claims/:id/messages', async (ctx) => {
    const user = requireUser(ctx.user);
    const claim = requireClaimForViewer(Number(ctx.params.id), user);
    const mute = muteError(user, 'dm');
    if (mute) throw mute;
    if (claim.status !== 'pending') {
      throw badRequest('这个认领已经处理过了，不能再发消息', 'claim_closed');
    }

    const body = await ctx.json();
    const content = text(body.content, { field: '消息', min: 1, max: 500 });
    enforce(`claim-msg:${user.id}`, 30, 10 * 60 * 1000, '发消息太频繁');

    const message = insertClaimMessage(claim.id, user.id, content);
    const thread = { id: claim.thread_id, title: claim.thread_title || '' };
    notifyClaim({
      userId: claim.claimant_id === user.id ? claim.author_id : claim.claimant_id,
      actorId: user.id,
      thread,
      content,
    });
    return { message: claimMessageOut(message) };
  });

  // ---------------- 同意转移作品 ----------------

  router.post('/api/claims/:id/approve', async (ctx) => {
    const user = requireUser(ctx.user);
    const claim = requireClaimForViewer(Number(ctx.params.id), user);
    if (claim.author_id !== user.id && !isAdminRole(user.role)) {
      throw forbidden('只有转载作者才能同意把作品转移给认领人');
    }
    if (claim.status !== 'pending') throw badRequest('这个认领已经处理过了', 'claim_handled');

    const thread = getThread(claim.thread_id);
    if (!thread || thread.deleted) throw notFound('作品不存在或已被删除');
    if (thread.author_id !== claim.author_id) {
      // 作者已经变了（例如又转过一次）：这条认领失效，别把作品从别人手里再抢走
      db.prepare(
        "UPDATE thread_claims SET status = 'cancelled', handled_at = ?, updated_at = ? WHERE id = ?",
      ).run(now(), now(), claim.id);
      throw badRequest('这个作品的作者已经变了，认领已自动失效', 'claim_stale');
    }
    if (claim.claimant_id === claim.author_id) {
      throw badRequest('不能把作品转移给自己', 'claim_self');
    }

    const timestamp = now();
    transaction(() => {
      // 作品作者换成认领人：转载标记与原链接一并清掉，作品从此算原创作者自己的
      db.prepare(
        `UPDATE threads
            SET author_id = ?, source_type = 'original', source_url = '', source_note = ''
          WHERE id = ?`,
      ).run(claim.claimant_id, thread.id);

      // 一楼是作品正文，作者跟着换；其他楼层（原转载作者的回复）保持原样
      const firstPost = db
        .prepare('SELECT id FROM posts WHERE thread_id = ? ORDER BY floor, id LIMIT 1')
        .get(thread.id);
      if (firstPost) {
        db.prepare('UPDATE posts SET author_id = ? WHERE id = ?').run(claim.claimant_id, firstPost.id);
      }
      // 只有一楼时「最后回复人」也要跟着换，列表里才不会还写着原转载作者
      db.prepare(
        `UPDATE threads SET last_post_user_id = ?
          WHERE id = ? AND last_post_user_id = ?
            AND (SELECT COUNT(*) FROM posts WHERE thread_id = ? AND deleted = 0) = 1`,
      ).run(claim.claimant_id, thread.id, claim.author_id, thread.id);

      db.prepare(
        "UPDATE thread_claims SET status = 'approved', handled_at = ?, updated_at = ? WHERE id = ?",
      ).run(timestamp, timestamp, claim.id);
      // 同帖其他待处理认领自动作废（作品已经有新主人了）
      db.prepare(
        `UPDATE thread_claims SET status = 'cancelled', handled_at = ?, updated_at = ?
          WHERE thread_id = ? AND status = 'pending' AND id <> ?`,
      ).run(timestamp, timestamp, thread.id, claim.id);
    });

    invalidateHotRanking();
    invalidateUserFeed(claim.author_id);
    invalidateUserFeed(claim.claimant_id);

    notifyClaim({
      userId: claim.claimant_id,
      actorId: user.id,
      thread,
      content: `认领通过：作品《${thread.title}》已经转到你的创作中心`,
    });

    return {
      claim: claimOut(getClaim(claim.id), { withThread: true }),
      thread: threadOut(getThread(thread.id), { withSnippet: false }),
    };
  });

  // ---------------- 拒绝认领 ----------------

  router.post('/api/claims/:id/reject', async (ctx) => {
    const user = requireUser(ctx.user);
    const claim = requireClaimForViewer(Number(ctx.params.id), user);
    if (claim.author_id !== user.id && !isAdminRole(user.role)) {
      throw forbidden('只有转载作者才能处理认领');
    }
    if (claim.status !== 'pending') throw badRequest('这个认领已经处理过了', 'claim_handled');

    const body = await ctx.json();
    const reply = text(body.reply, { field: '回复', max: 300, optional: true });
    const timestamp = now();

    if (reply) insertClaimMessage(claim.id, user.id, reply);
    db.prepare("UPDATE thread_claims SET status = 'rejected', handled_at = ?, updated_at = ? WHERE id = ?").run(
      timestamp,
      timestamp,
      claim.id,
    );

    notifyClaim({
      userId: claim.claimant_id,
      actorId: user.id,
      thread: { id: claim.thread_id, title: claim.thread_title || '' },
      content: reply
        ? `认领未通过：${reply}`
        : `认领未通过：作品《${claim.thread_title || ''}》的作者没有同意这次认领`,
    });

    return { claim: claimOut(getClaim(claim.id), { withThread: true }) };
  });

  // ---------------- 认领人撤回 ----------------

  router.post('/api/claims/:id/cancel', async (ctx) => {
    const user = requireUser(ctx.user);
    const claim = requireClaimForViewer(Number(ctx.params.id), user);
    if (claim.claimant_id !== user.id && !isAdminRole(user.role)) {
      throw forbidden('只有认领人才能撤回认领');
    }
    if (claim.status !== 'pending') throw badRequest('这个认领已经处理过了', 'claim_handled');

    const timestamp = now();
    db.prepare("UPDATE thread_claims SET status = 'cancelled', handled_at = ?, updated_at = ? WHERE id = ?").run(
      timestamp,
      timestamp,
      claim.id,
    );

    notifyClaim({
      userId: claim.author_id,
      actorId: user.id,
      thread: { id: claim.thread_id, title: claim.thread_title || '' },
      content: `对方撤回了对《${claim.thread_title || ''}》的认领`,
    });

    return { claim: claimOut(getClaim(claim.id), { withThread: true }) };
  });
}
