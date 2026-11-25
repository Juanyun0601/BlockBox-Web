import { db, now } from '../db.js';
import { parseMessage } from './mime.js';

/**
 * 把一封原始 MIME 邮件落进 mail_messages，SMTP 直收与 IMAP 拉取共用同一份解析兜底逻辑。
 *
 * - 用户发什么都能收：解析失败按原文保存；
 * - 有 Message-ID 时按它去重（同一封信重投 / 重试不会入库两次）；
 * - 没有 UID 的收信方式（服务器 SMTP 直收）用该邮箱桶里自增的 UID 占位，
 *   保证 (mailbox, uid) 唯一约束不冲突。
 */

const MAX_BODY_BYTES = () => 256 * 1024;

function fallbackParse(raw) {
  return {
    subject: '(无法解析的邮件)',
    from: { name: '', address: '' },
    to: '',
    date: 0,
    messageId: '',
    text: raw.toString('utf8'),
    html: '',
    attachments: [],
  };
}

/** 只保留附件清单（名称 / 大小 / 类型），原文件留在发件人邮箱或服务器上 */
function attachmentsJson(list) {
  return JSON.stringify(
    (list || []).slice(0, 50).map((item) => ({
      name: String(item.name || '附件').slice(0, 200),
      size: Number(item.size) || 0,
      type: String(item.type || '').slice(0, 100),
    })),
  );
}

/**
 * @param {Buffer} raw 原始 MIME 字节
 * @param {{mailbox?: string, envelopeFrom?: string, envelopeTo?: string, maxBodyBytes?: number}} options
 * @returns {{ok:true, id:number, uid:number, duplicate:boolean}}
 */
export function storeIncomingMail(raw, options = {}) {
  const mailbox = options.mailbox || 'smtp';
  const cap = Math.max(4096, options.maxBodyBytes || MAX_BODY_BYTES());
  let parsed;
  try {
    parsed = parseMessage(raw);
  } catch {
    parsed = fallbackParse(raw);
  }

  // 有 Message-ID 的先查重：同一个邮箱桶里同一封信只留一条
  const messageId = String(parsed.messageId || '').slice(0, 300);
  if (messageId) {
    const existing = db
      .prepare('SELECT id, uid FROM mail_messages WHERE mailbox = ? AND message_id = ?')
      .get(mailbox, messageId);
    if (existing) return { ok: true, id: existing.id, uid: existing.uid, duplicate: true };
  }

  // SMTP 直收没有 IMAP UID，用桶内自增序号顶上；单进程同步 SQLite，取号和插入之间不会被打断
  const uid = db
    .prepare('SELECT COALESCE(MAX(uid), 0) + 1 AS next FROM mail_messages WHERE mailbox = ?')
    .get(mailbox).next;

  // 邮件头里没有发件人 / 收件人时，用 SMTP 信封上的地址兜底
  const fromAddress = String(parsed.from?.address || options.envelopeFrom || '').slice(0, 200);
  const fromName = String(parsed.from?.name || '').slice(0, 100);
  const toAddress = String(parsed.to || options.envelopeTo || '').slice(0, 300);
  const subject = String(parsed.subject || '').slice(0, 300) || '(无主题)';
  const receivedAt = parsed.date || now();

  const result = db
    .prepare(
      `INSERT INTO mail_messages
         (mailbox, uid, message_id, from_addr, from_name, to_addr, subject,
          body_text, body_html, attachments, size, received_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      mailbox,
      uid,
      messageId,
      fromAddress,
      fromName,
      toAddress,
      subject,
      String(parsed.text || '').slice(0, cap),
      String(parsed.html || '').slice(0, cap),
      attachmentsJson(parsed.attachments),
      raw.length,
      receivedAt,
      now(),
    );

  return { ok: true, id: Number(result.lastInsertRowid), uid, duplicate: false };
}
