import { db, now } from '../db.js';
import { config } from '../config.js';
import { openImap } from './imap.js';
import { parseMessage } from './mime.js';

/**
 * 邮件收件箱：后台按固定间隔用 IMAP 把专属邮箱里的新邮件收下来，
 * 存进 mail_messages，管理员在管理后台「邮件」页查看。
 *
 * 设计要点：
 * - 只收信、不回信。用户发什么内容都收（纯文本 / HTML / 附件都落库），
 *   解析失败也按原文兜底保存，不会丢信；
 * - 用 UID 递增的方式增量收取：mail_inbox_state 记着每个邮箱收到哪一封，
 *   不会因为「已读 / 未读」被别处改动而重复或漏收；
 * - 首次启用只回捞最近 MAIL_INBOX_BACKFILL 封，避免把历史邮件全部灌进后台；
 * - 收下来之后把邮件标记为已读，专属邮箱里不会一直挂着未读。
 */

/** 每个邮箱一行收取进度；没有就建一行 */
function ensureState(mailbox) {
  let row = db.prepare('SELECT * FROM mail_inbox_state WHERE mailbox = ?').get(mailbox);
  if (!row) {
    db.prepare(
      'INSERT INTO mail_inbox_state (mailbox, last_uid, last_checked_at, last_error) VALUES (?, 0, 0, \'\')',
    ).run(mailbox);
    row = db.prepare('SELECT * FROM mail_inbox_state WHERE mailbox = ?').get(mailbox);
  }
  return row;
}

/** 收信是否已配置（IMAP_HOST 为空表示没配） */
export function mailInboxConfigured() {
  return Boolean(config.imapHost);
}

/** 后台「邮件」页的顶部状态：是否配置、上次收取时间 / 错误、总量 / 未读 */
export function mailInboxStatus() {
  const mailbox = config.imapMailbox || 'INBOX';
  const row = mailInboxConfigured() ? ensureState(mailbox) : { last_uid: 0, last_checked_at: 0, last_error: '' };
  const totals = db
    .prepare(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN is_read = 0 THEN 1 ELSE 0 END), 0) AS unread
         FROM mail_messages`,
    )
    .get();
  return {
    configured: mailInboxConfigured(),
    address: config.mailInboxAddress || config.imapUser || '',
    imap_host: config.imapHost || '',
    mailbox,
    last_uid: row.last_uid || 0,
    last_checked_at: row.last_checked_at || 0,
    last_error: row.last_error || '',
    total: totals.total || 0,
    unread: totals.unread || 0,
  };
}

/** 把一封原始 MIME 变成一行入库数据；解析失败时用原文兜底 */
function buildRecord(mailbox, uid, raw) {
  const cap = Math.max(4096, config.mailInboxMaxBodyBytes || 256 * 1024);
  let parsed;
  try {
    parsed = parseMessage(raw);
  } catch {
    parsed = {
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
  const attachments = JSON.stringify(
    (parsed.attachments || []).slice(0, 50).map((item) => ({
      name: String(item.name || '附件').slice(0, 200),
      size: Number(item.size) || 0,
      type: String(item.type || '').slice(0, 100),
    })),
  );
  return [
    mailbox,
    uid,
    String(parsed.messageId || '').slice(0, 300),
    String(parsed.from?.address || '').slice(0, 200),
    String(parsed.from?.name || '').slice(0, 100),
    String(parsed.to || '').slice(0, 300),
    String(parsed.subject || '').slice(0, 300) || '(无主题)',
    String(parsed.text || '').slice(0, cap),
    String(parsed.html || '').slice(0, cap),
    attachments,
    raw.length,
    parsed.date || now(),
    now(),
  ];
}

let inFlight = null;

/**
 * 立刻收一轮新邮件。并发调用会复用同一轮，避免重复连接同一邮箱。
 * 返回 { ok, configured, fetched, stored, last_uid, mailbox, error }
 */
export function fetchMailbox() {
  if (!mailInboxConfigured()) {
    return Promise.resolve({
      ok: false,
      configured: false,
      fetched: 0,
      stored: 0,
      error: '还没有配置 IMAP 收信（IMAP_HOST）',
    });
  }
  if (inFlight) return inFlight;
  inFlight = runFetch().finally(() => {
    inFlight = null;
  });
  return inFlight;
}

async function runFetch() {
  const mailbox = config.imapMailbox || 'INBOX';
  const state = ensureState(mailbox);
  const checkedAt = now();
  let client = null;
  try {
    client = await openImap({
      host: config.imapHost,
      port: config.imapPort,
      secure: config.imapSecure,
      allowSelfSigned: config.imapAllowSelfSigned,
      timeoutMs: 25_000,
    });
    await client.login(config.imapUser, config.imapPass);
    await client.select(mailbox);

    const uids = await client.searchAll();
    let targets;
    if (!state.last_uid) {
      // 首次启用：只回捞最近若干封，历史邮件不往后台灌
      targets = uids.slice(-Math.max(1, config.mailInboxBackfill));
    } else {
      targets = uids.filter((uid) => uid > state.last_uid).slice(0, Math.max(1, config.mailInboxMaxPerPoll));
    }

    let stored = 0;
    let lastUid = state.last_uid || 0;
    let failedUid = 0;
    let failure = '';
    for (const uid of targets) {
      let raw;
      try {
        raw = await client.fetchRaw(uid);
      } catch (error) {
        // 单封取不下来不拖累后面的邮件：记下第一封失败的，继续收后面的；
        // 游标停在失败那封之前，下一轮会重试（已入库的靠 UID 唯一约束去重）
        if (!failedUid) {
          failedUid = uid;
          failure = error instanceof Error ? error.message : String(error);
        }
        continue;
      }
      const record = buildRecord(mailbox, uid, raw);
      const result = db
        .prepare(
          `INSERT OR IGNORE INTO mail_messages
             (mailbox, uid, message_id, from_addr, from_name, to_addr, subject,
              body_text, body_html, attachments, size, received_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(...record);
      stored += Number(result.changes) || 0;
      if (!failedUid) lastUid = uid;
      // 标记已读失败不影响入库，下一轮也不会重复收（按 UID 去重）
      await client.markSeen(uid).catch(() => {});
    }

    db.prepare(
      'UPDATE mail_inbox_state SET last_uid = ?, last_checked_at = ?, last_error = ? WHERE mailbox = ?',
    ).run(lastUid, checkedAt, failure.slice(0, 300), mailbox);

    if (failedUid) {
      return {
        ok: false,
        configured: true,
        mailbox,
        fetched: targets.length,
        stored,
        last_uid: lastUid,
        error: `第 ${failedUid} 封邮件收取失败：${failure}`,
      };
    }
    return {
      ok: true,
      configured: true,
      mailbox,
      fetched: targets.length,
      stored,
      last_uid: lastUid,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    db.prepare('UPDATE mail_inbox_state SET last_checked_at = ?, last_error = ? WHERE mailbox = ?').run(
      checkedAt,
      message.slice(0, 300),
      mailbox,
    );
    return { ok: false, configured: true, mailbox, fetched: 0, stored: 0, error: message };
  } finally {
    if (client) client.close();
  }
}

/** 启动后台收信：配置了 IMAP 才跑，定时器不阻止进程退出 */
export function startMailInboxPolling() {
  if (!mailInboxConfigured()) {
    if (config.imapUser) {
      console.warn('[论坛] 邮件收信未配置（IMAP_HOST 为空），后台「邮件」页暂时收不到新邮件。');
    }
    return null;
  }
  const interval = Math.max(30, Number(config.mailInboxPollSeconds) || 120) * 1000;
  const tick = () => {
    fetchMailbox()
      .then((result) => {
        if (!result.ok) {
          console.warn('[论坛] 收信失败：', result.error);
        } else if (result.stored > 0) {
          console.log(`[论坛] 已收取 ${result.stored} 封新邮件`);
        }
      })
      .catch((error) => {
        console.error('[论坛] 收信任务异常：', error instanceof Error ? error.message : error);
      });
  };
  // 开机稍等几秒再收第一轮，别和启动时的建表 / 迁移抢时间
  const first = setTimeout(tick, 5_000);
  if (first.unref) first.unref();
  const timer = setInterval(tick, interval);
  if (timer.unref) timer.unref();
  return timer;
}
