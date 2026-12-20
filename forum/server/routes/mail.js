import { db, paginate } from '../db.js';
import { badRequest, HttpError, notFound } from '../lib/http.js';
import { requireAdmin } from '../lib/auth.js';
import { config } from '../config.js';
import { sendMail } from '../lib/mail.js';
import { enforce } from '../lib/rate-limit.js';
import { email as emailField, text } from '../lib/validate.js';
import { fetchMailbox, mailInboxStatus } from '../lib/mail-inbox.js';
import { smtpInStatus } from '../lib/smtp-in.js';

/** 发件箱的邮件类型：和 lib/mail.js 里的 kind 一一对应 */
const OUTBOX_KINDS = ['verify', 'notify', 'order', 'member', 'feedback', 'manual', 'other'];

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

/** 发件箱列表项（不带正文） */
function outboxListOut(row) {
  return {
    id: row.id,
    kind: row.kind,
    to: row.to_addr,
    subject: row.subject || '(无主题)',
    status: row.status,
    error: row.error || '',
    mail_from: row.mail_from || '',
    created_at: row.created_at,
    sent_at: row.sent_at || 0,
    preview: String(row.body_text || '').replace(/\s+/g, ' ').trim().slice(0, 140),
  };
}

/** 发件箱详情：带完整正文（验证码邮件里就是当时发出的验证码原文） */
function outboxDetailOut(row) {
  return { ...outboxListOut(row), text: row.body_text || '' };
}

function outboxId(ctx) {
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
      // 发件（SMTP）配置概览：管理后台「发件箱」据此判断能不能发信，不露账号密码
      smtp_out: {
        configured: !!(config.smtpHost && config.mailFrom),
        host: config.smtpHost || '',
        port: config.smtpPort || 0,
        secure: !!config.smtpSecure,
        from: config.mailFrom || '',
      },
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

  // ------------------------------------------------------------ 发件箱

  /** 发件箱列表：status=sent|failed，kind=类型，q=收件人/主题搜索，带分页 */
  router.get('/api/admin/mail/outbox', async (ctx) => {
    requireAdmin(ctx.user);
    const statusParam = String(ctx.url.searchParams.get('status') || '');
    const status = statusParam === 'sent' || statusParam === 'failed' ? statusParam : 'all';
    const kindParam = String(ctx.url.searchParams.get('kind') || '');
    const kind = OUTBOX_KINDS.includes(kindParam) ? kindParam : '';
    const q = String(ctx.url.searchParams.get('q') || '').trim().slice(0, 60);
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 30, 200);

    const conditions = [];
    const params = [];
    if (status !== 'all') {
      conditions.push('status = ?');
      params.push(status);
    }
    if (kind) {
      conditions.push('kind = ?');
      params.push(kind);
    }
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
      conditions.push("(to_addr LIKE ? ESCAPE '\\' OR subject LIKE ? ESCAPE '\\')");
      params.push(like, like);
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';

    const total = db.prepare(`SELECT COUNT(*) AS n FROM mail_outbox${where}`).get(...params).n;
    const rows = db
      .prepare(
        `SELECT id, kind, to_addr, subject, body_text, mail_from, status, error, created_at, sent_at
           FROM mail_outbox${where}
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset);
    const counts = db
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(CASE WHEN status = 'sent' THEN 1 ELSE 0 END), 0) AS sent,
                COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS failed
           FROM mail_outbox`,
      )
      .get();

    return {
      status,
      kind,
      q,
      items: rows.map(outboxListOut),
      counts: { total: counts.total || 0, sent: counts.sent || 0, failed: counts.failed || 0 },
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  /** 发件箱详情（完整正文，验证码邮件可看到当时发出的验证码） */
  router.get('/api/admin/mail/outbox/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const row = db.prepare('SELECT * FROM mail_outbox WHERE id = ?').get(outboxId(ctx));
    if (!row) throw notFound('发件记录不存在');
    return { message: outboxDetailOut(row) };
  });

  /** 管理后台手动发一封纯文本邮件（记进发件箱，类型 manual） */
  router.post('/api/admin/mail/send', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    enforce(`admin-mail-send:${admin.id}`, 20, 10 * 60 * 1000, '发信太频繁，请稍后再试');

    const body = await ctx.json();
    const to = emailField(body.to);
    if (!to) throw badRequest('收件人邮箱不能为空');
    const subject = text(body.subject, { field: '主题', min: 1, max: 120 });
    const content = text(body.text, { field: '正文', min: 1, max: 5000 });

    try {
      await sendMail({ to, subject, text: content, kind: 'manual' });
    } catch (error) {
      if (error instanceof HttpError && error.code === 'mail_disabled') throw error;
      if (error instanceof HttpError) {
        // sendMail 已经往发件箱记了失败行，具体原因在发件箱详情里看
        throw new HttpError(502, '发送失败：SMTP 服务器没有接受这封邮件，具体原因已记进发件箱', 'mail_failed');
      }
      throw error;
    }

    const row = db
      .prepare("SELECT * FROM mail_outbox WHERE kind = 'manual' AND to_addr = ? ORDER BY id DESC LIMIT 1")
      .get(to);
    return { ok: true, message: row ? outboxDetailOut(row) : null };
  });

  /** 重发一封发件箱里的邮件（按原收件人 / 主题 / 正文再发一次，会新增一条记录） */
  router.post('/api/admin/mail/outbox/:id/resend', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    enforce(`admin-mail-send:${admin.id}`, 20, 10 * 60 * 1000, '发信太频繁，请稍后再试');
    const row = db.prepare('SELECT * FROM mail_outbox WHERE id = ?').get(outboxId(ctx));
    if (!row) throw notFound('发件记录不存在');
    if (!row.to_addr) throw badRequest('这封记录没有收件人，无法重发');

    try {
      await sendMail({ to: row.to_addr, subject: row.subject, text: row.body_text, kind: row.kind || 'other' });
    } catch (error) {
      if (error instanceof HttpError && error.code === 'mail_disabled') throw error;
      if (error instanceof HttpError) {
        throw new HttpError(502, '重新发送失败：SMTP 服务器没有接受这封邮件，具体原因已记进发件箱', 'mail_failed');
      }
      throw error;
    }
    return { ok: true, rekind: row.kind || 'other', to: row.to_addr };
  });

  /** 删除一条发件记录（只删后台这份日志） */
  router.delete('/api/admin/mail/outbox/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const id = outboxId(ctx);
    const result = db.prepare('DELETE FROM mail_outbox WHERE id = ?').run(id);
    if (!result.changes) throw notFound('发件记录不存在');
    return { ok: true };
  });
}
