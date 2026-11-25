import { db, paginate } from '../db.js';
import { badRequest, notFound } from '../lib/http.js';
import { requireAdmin } from '../lib/auth.js';
import { fetchMailbox, mailInboxStatus } from '../lib/mail-inbox.js';
import { smtpInStatus } from '../lib/smtp-in.js';

/**
 * 管理后台 · 邮件收件箱。
 *
 * 用户在任意邮箱里把问题发到方块盒子的收件地址，论坛服务按 IMAP 定时收下来，
 * 这里只负责给管理员看：列表、详情、标记已读 / 未读、删除、手动收一轮。
 * 不提供「回信」——需要回复时直接在邮件客户端里回即可。
 */

/** 附件 JSON 解析失败时按空列表处理，不让一封脏邮件把整个列表拖垮 */
function safeAttachments(raw) {
  try {
    const list = JSON.parse(raw || '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}

/** 列表用的轻量字段（不带正文，省流量） */
function listOut(row) {
  return {
    id: row.id,
    from: { name: row.from_name || '', address: row.from_addr || '' },
    subject: row.subject || '(无主题)',
    received_at: row.received_at,
    is_read: !!row.is_read,
    size: row.size,
    preview: String(row.body_text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
    attachments: safeAttachments(row.attachments).length,
  };
}

/** 详情：带纯文本 / HTML 正文 */
function detailOut(row) {
  return {
    ...listOut(row),
    to: row.to_addr || '',
    message_id: row.message_id || '',
    text: row.body_text || '',
    html: row.body_html || '',
    attachments: safeAttachments(row.attachments),
  };
}

function messageId(ctx) {
  const id = Number(ctx.params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest('邮件编号不正确');
  return id;
}

export default function register(router) {
  /** 收信状态：是否配置、上次收取时间 / 错误、总量 / 未读、服务器直收是否在监听 */
  router.get('/api/admin/mail/status', async (ctx) => {
    requireAdmin(ctx.user);
    const status = mailInboxStatus();
    const smtp = smtpInStatus();
    const received = db
      .prepare("SELECT COUNT(*) AS n FROM mail_messages WHERE mailbox = 'smtp'")
      .get().n;
    return {
      ...status,
      // IMAP 没配时展示邮箱也不为空：用服务器直收的地址兜底
      address: status.address || smtp.addresses[0] || '',
      smtp_in: { ...smtp, received: received || 0 },
    };
  });

  /** 邮件列表：filter=unread 只看未读 */
  router.get('/api/admin/mail/messages', async (ctx) => {
    requireAdmin(ctx.user);
    const filter = ctx.url.searchParams.get('filter') === 'unread' ? 'unread' : 'all';
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 30, 200);
    const where = filter === 'unread' ? 'WHERE is_read = 0' : '';

    const total = db.prepare(`SELECT COUNT(*) AS n FROM mail_messages ${where}`).get().n;
    const rows = db
      .prepare(
        `SELECT id, from_addr, from_name, subject, body_text, attachments, size, received_at, is_read
           FROM mail_messages ${where}
          ORDER BY received_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(perPage, offset);
    const counts = db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread
           FROM mail_messages`,
      )
      .get();

    return {
      filter,
      messages: rows.map(listOut),
      counts: { total: counts.total || 0, unread: counts.unread || 0 },
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  /** 邮件详情：打开即标记已读 */
  router.get('/api/admin/mail/messages/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const id = messageId(ctx);
    const row = db.prepare('SELECT * FROM mail_messages WHERE id = ?').get(id);
    if (!row) throw notFound('邮件不存在');
    if (!row.is_read) {
      db.prepare('UPDATE mail_messages SET is_read = 1 WHERE id = ?').run(id);
      row.is_read = 1;
    }
    return { message: detailOut(row) };
  });

  /** 手动标记已读 / 未读 */
  router.patch('/api/admin/mail/messages/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const id = messageId(ctx);
    const body = await ctx.json();
    if (typeof body.read !== 'boolean') throw badRequest('read 必须是 true 或 false');
    const result = db.prepare('UPDATE mail_messages SET is_read = ? WHERE id = ?').run(body.read ? 1 : 0, id);
    if (!result.changes) throw notFound('邮件不存在');
    return { ok: true, is_read: body.read };
  });

  /** 删除一封邮件（只删后台这份副本，原邮箱里不受影响） */
  router.delete('/api/admin/mail/messages/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const id = messageId(ctx);
    const result = db.prepare('DELETE FROM mail_messages WHERE id = ?').run(id);
    if (!result.changes) throw notFound('邮件不存在');
    return { ok: true };
  });

  /** 立刻收一轮（后台收信任务平时按间隔自己跑） */
  router.post('/api/admin/mail/fetch', async (ctx) => {
    requireAdmin(ctx.user);
    const result = await fetchMailbox();
    return result;
  });
}
