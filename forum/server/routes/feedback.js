import { db, now, paginate } from '../db.js';
import { config } from '../config.js';
import { badRequest, notFound } from '../lib/http.js';
import { assertCanPost, isAdminRole, requireAdmin, requireUser } from '../lib/auth.js';
import { sendMail } from '../lib/mail.js';
import { notifyAdminMessage } from '../lib/notify.js';
import { enforce } from '../lib/rate-limit.js';
import { text } from '../lib/validate.js';
import { guardBannedWords } from '../lib/banned-words.js';

const FEEDBACK_SOURCES = ['web', 'launcher'];
const FEEDBACK_TYPES = ['bug', 'feature'];
// 与仓库 .github/ISSUE_TEMPLATE/bug_report.yml 的「运行平台」下拉保持一致
const FEEDBACK_PLATFORMS = ['Windows（x64）', 'Windows（ARM64）', 'Android', '鸿蒙 HarmonyOS', '其他'];

/**
 * 按类型把结构化字段组装成一条反馈正文。
 * 问题反馈的标题层级与 GitHub Issue 模板（bug_report.yml）一致（### 启动器版本 …），
 * 空着的选填项不输出；功能建议仓库没有对应模板，沿用「建议内容 + 使用场景」。
 */
function assembleContent(type, fields) {
  const sections = [];
  const push = (title, body) => sections.push(`### ${title}\n${body}`);

  if (type === 'feature') {
    push('建议内容', fields.description);
    if (fields.scene) push('使用场景', fields.scene);
    return sections.join('\n\n');
  }

  push('启动器版本', fields.appVersion);
  push('运行平台', fields.platform);
  if (fields.osVersion) push('系统版本', fields.osVersion);
  push('问题描述', fields.description);
  push('复现步骤', fields.steps);
  if (fields.expected) push('期望结果', fields.expected);
  if (fields.actual) push('实际结果', fields.actual);
  if (fields.logs) push('日志', fields.logs);
  if (fields.screenshots) push('截图 / 录屏', fields.screenshots);
  return sections.join('\n\n');
}

/** 从组装好的正文里取第一行「问题描述 / 建议内容」当列表标题（GitHub Issues 列表的样子） */
function deriveTitle(content) {
  const match = content.match(/^### (?:问题描述|建议内容)\n(.+)$/m);
  const line = (match ? match[1] : content.split('\n').find((l) => l.trim() && !l.startsWith('### ')) || '').trim();
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** 处理结果邮件的正文：先说是哪条反馈、处理成什么样，再贴上管理员回复 */
function feedbackReplyMailText(user, feedback, reply, status) {
  const title = deriveTitle(String(feedback.content || '')) || '（无标题）';
  const name = user.display_name || user.username || '你好';
  const state = status === 'resolved' ? '已解决' : '已处理';
  const lines = [
    `${name}，你好：`,
    '',
    `你提交的反馈「${title}」${state}，管理员回复如下：`,
    '',
    reply,
    '',
  ];
  if (config.publicOrigin) lines.push(`查看这条反馈：${config.publicOrigin}/feedback.html`);
  lines.push('', `—— ${config.siteName}`);
  return lines.join('\n');
}

/**
 * 把反馈的处理结果发到提交人邮箱。
 * 只在写了新回复、且邮箱已验证时发；SMTP 没配置就静默跳过，
 * 发送失败只记日志，不能影响管理员这一次处理。
 */
async function mailFeedbackReply(feedback, reply, status) {
  if (!config.smtpHost || !config.mailFrom) return;
  const user = db
    .prepare('SELECT username, display_name, email, email_verified_at FROM users WHERE id = ?')
    .get(feedback.user_id);
  if (!user || !user.email || !user.email_verified_at) return;
  await sendMail({
    kind: 'feedback',
    to: user.email,
    subject: `【${config.siteName}】您的反馈有了回复`,
    text: feedbackReplyMailText(user, feedback, reply, status),
  });
}

export default function register(router) {
  // ---------------- 用户反馈（官网 / 论坛 / 启动器共用） ----------------

  /**
   * 提交反馈：登录用户每账号每小时限 5 条，来源标记 web（网页）或 launcher（启动器）。
   * 结构化必填字段由服务端校验并组装成正文，老客户端直接传 content 的写法仍然兼容。
   */
  router.post('/api/feedback', async (ctx) => {
    const user = requireUser(ctx.user);
    enforce(`feedback:${user.id}`, 5, 60 * 60 * 1000, '反馈提交太频繁，请稍后再试');

    const body = await ctx.json();
    const source = FEEDBACK_SOURCES.includes(String(body.source)) ? String(body.source) : 'web';

    // 老客户端兼容：直接给整段 content
    if (body.description === undefined && body.content !== undefined) {
      const content = text(body.content, { field: '反馈内容', min: 5, max: 1000 });
      const type = FEEDBACK_TYPES.includes(String(body.type)) ? String(body.type) : 'bug';
      const appVersion = text(body.app_version, { field: '软件版本', max: 40, optional: true }) || '';
      const info = db
        .prepare(
          `INSERT INTO feedbacks (user_id, type, source, content, app_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(user.id, type, source, content, appVersion, now());
      return { ok: true, id: Number(info.lastInsertRowid) };
    }

    const type = FEEDBACK_TYPES.includes(String(body.type)) ? String(body.type) : 'bug';

    if (type === 'feature') {
      const fields = {
        description: text(body.description, { field: '建议内容', min: 5, max: 800 }),
        scene: text(body.scene, { field: '使用场景', max: 800, optional: true }) || '',
      };
      const appVersion = text(body.app_version, { field: '软件版本', max: 40, optional: true }) || '';
      const content = assembleContent(type, fields);
      const info = db
        .prepare(
          `INSERT INTO feedbacks (user_id, type, source, content, app_version, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .run(user.id, type, source, content, appVersion, now());
      return { ok: true, id: Number(info.lastInsertRowid) };
    }

    // 问题反馈：字段与 GitHub Issue 模板一致
    const appVersion = text(body.app_version, { field: '启动器版本', min: 1, max: 40 });
    const platform = FEEDBACK_PLATFORMS.includes(String(body.platform)) ? String(body.platform) : null;
    if (!platform) throw badRequest('请选择运行平台');
    const fields = {
      appVersion,
      platform,
      osVersion: text(body.os_version, { field: '系统版本', max: 100, optional: true }) || '',
      description: text(body.description, { field: '问题描述', min: 5, max: 800 }),
      steps: text(body.steps, { field: '复现步骤', min: 2, max: 800 }),
      expected: text(body.expected, { field: '期望结果', max: 400, optional: true }) || '',
      actual: text(body.actual, { field: '实际结果', max: 400, optional: true }) || '',
      logs: text(body.logs, { field: '日志', max: 2000, optional: true }) || '',
      screenshots: text(body.screenshots, { field: '截图 / 录屏', max: 500, optional: true }) || '',
    };

    const content = assembleContent(type, fields);
    const info = db
      .prepare(
        `INSERT INTO feedbacks (user_id, type, source, content, app_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(user.id, type, source, content, appVersion, now());
    return { ok: true, id: Number(info.lastInsertRowid) };
  });

  /** 我的反馈列表（含类型、处理状态与管理员回复） */
  router.get('/api/me/feedbacks', async (ctx) => {
    const user = requireUser(ctx.user);
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20);

    const total = db.prepare('SELECT COUNT(*) AS n FROM feedbacks WHERE user_id = ?').get(user.id).n;
    const rows = db
      .prepare(
        `SELECT id, type, source, content, app_version, status, reply, handled_at, created_at
           FROM feedbacks
          WHERE user_id = ?
          ORDER BY created_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(user.id, perPage, offset);

    return {
      feedbacks: rows,
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  // ---------------- 反馈详情页评论：对着某条反馈留言讨论 ----------------
  //
  // 与房间评论同一套规矩：看评论公开；发评论要求登录；
  // 删除允许评论者本人、反馈提交者（清理自己反馈下的留言）和管理员。

  /** 一条评论最多 300 字，和房间评论 / 帖子评论一致 */
  const COMMENT_MAX_LENGTH = 300;
  /** 详情页一次最多回最近 50 条，反馈下面的讨论不会太长 */
  const COMMENT_LIMIT = 50;

  const COMMENT_SELECT = `
    SELECT c.id, c.user_id, c.content, c.created_at,
           u.username, u.display_name, u.avatar, u.role
      FROM feedback_comments c
      JOIN users u ON u.id = c.user_id`;

  /** 评论的对外结构（客户端直接拿去画头像、名字和「提交人 / 管理员」标签） */
  function commentJson(row, viewer, authorId) {
    return {
      id: row.id,
      content: row.content,
      created_at: row.created_at,
      // 反馈提交人自己留言时客户端会挂一个「提交人」小标签
      is_author: row.user_id === authorId,
      // 管理员 / 次级管理员留言时挂「管理员」标签
      is_admin: isAdminRole(row.role),
      mine: !!(viewer && viewer.id === row.user_id),
      user: {
        id: row.user_id,
        username: row.username || '',
        display_name: row.display_name || row.username || '',
        avatar: row.avatar || '',
        role: row.role || 'user',
      },
    };
  }

  router.get('/api/feedbacks/:id/comments', async (ctx) => {
    const feedback = db
      .prepare('SELECT id, user_id FROM feedbacks WHERE id = ?')
      .get(Number(ctx.params.id));
    if (!feedback) throw notFound('反馈不存在');

    const total = db
      .prepare('SELECT COUNT(*) AS n FROM feedback_comments WHERE feedback_id = ?')
      .get(feedback.id).n;
    // 按时间倒序取最近一批，再翻正成「旧的在上面、新留言接在下面」
    const rows = db
      .prepare(`${COMMENT_SELECT} WHERE c.feedback_id = ? ORDER BY c.created_at DESC, c.id DESC LIMIT ?`)
      .all(feedback.id, COMMENT_LIMIT)
      .reverse();

    return {
      comments: rows.map((row) => commentJson(row, ctx.user, feedback.user_id)),
      total,
      feedback_id: feedback.id,
    };
  });

  router.post('/api/feedbacks/:id/comments', async (ctx) => {
    // 和发帖 / 回复一致：没登录、被禁言都不让发
    const user = assertCanPost(ctx.user, 'reply');
    const feedback = db
      .prepare('SELECT id, user_id FROM feedbacks WHERE id = ?')
      .get(Number(ctx.params.id));
    if (!feedback) throw notFound('反馈不存在');
    enforce(`feedback:comment:${user.id}`, 8, 60 * 1000, '评论太频繁，歇一会儿再发');

    const body = await ctx.json();
    const content = text(body.content, { field: '评论', min: 1, max: COMMENT_MAX_LENGTH });
    guardBannedWords(user, content, { action: '评论' });

    const timestamp = now();
    const result = db
      .prepare('INSERT INTO feedback_comments (feedback_id, user_id, content, created_at) VALUES (?, ?, ?, ?)')
      .run(feedback.id, user.id, content, timestamp);
    const row = db.prepare(`${COMMENT_SELECT} WHERE c.id = ?`).get(Number(result.lastInsertRowid));

    return { comment: commentJson(row, user, feedback.user_id) };
  });

  router.delete('/api/feedbacks/comments/:id', async (ctx) => {
    const user = requireUser(ctx.user);
    const row = db
      .prepare(
        `SELECT c.id, c.user_id, f.user_id AS author_id
           FROM feedback_comments c
           JOIN feedbacks f ON f.id = c.feedback_id
          WHERE c.id = ?`,
      )
      .get(Number(ctx.params.id));
    if (!row) return { ok: true, removed: false };
    // 评论者自己、反馈提交者（清理自己反馈下的留言）、管理员都能删
    if (row.user_id !== user.id && row.author_id !== user.id && !isAdminRole(user.role)) {
      throw notFound('评论不存在');
    }
    db.prepare('DELETE FROM feedback_comments WHERE id = ?').run(row.id);
    return { ok: true, removed: true };
  });

  // ---------------- 管理：反馈处理 ----------------

  /** 公开反馈列表（仿 GitHub Issues 列表页：任何人可看，带状态筛选与计数） */
  router.get('/api/feedbacks', async (ctx) => {
    const statusParam = ctx.url.searchParams.get('status') || 'all';
    const status = ['open', 'resolved', 'ignored', 'all'].includes(statusParam) ? statusParam : 'all';
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20);
    const where = status === 'all' ? '' : 'WHERE f.status = ?';
    const params = status === 'all' ? [] : [status];

    const total = db.prepare(`SELECT COUNT(*) AS n FROM feedbacks f ${where}`).get(...params).n;
    const rows = db
      .prepare(
        `SELECT f.id, f.type, f.status, f.content, f.reply, f.handled_at, f.created_at,
                u.id AS user_id, u.username AS user_username, u.display_name AS user_display_name
           FROM feedbacks f
           LEFT JOIN users u ON u.id = f.user_id
           ${where}
          ORDER BY f.created_at DESC, f.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset);

    return {
      status,
      feedbacks: rows.map((row) => ({
        id: row.id,
        type: row.type,
        status: row.status,
        title: deriveTitle(row.content),
        content: row.content,
        reply: row.reply,
        handled_at: row.handled_at,
        created_at: row.created_at,
        user: row.user_id
          ? { id: row.user_id, username: row.user_username, display_name: row.user_display_name || row.user_username }
          : null,
      })),
      counts: {
        open: db.prepare("SELECT COUNT(*) AS n FROM feedbacks WHERE status = 'open'").get().n,
        resolved: db.prepare("SELECT COUNT(*) AS n FROM feedbacks WHERE status = 'resolved'").get().n,
        ignored: db.prepare("SELECT COUNT(*) AS n FROM feedbacks WHERE status = 'ignored'").get().n,
      },
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  router.get('/api/admin/feedbacks', async (ctx) => {
    requireAdmin(ctx.user);
    const statusParam = ctx.url.searchParams.get('status') || 'open';
    const status = ['open', 'resolved', 'ignored', 'all'].includes(statusParam) ? statusParam : 'open';
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20);
    const where = status === 'all' ? '' : 'WHERE f.status = ?';
    const params = status === 'all' ? [] : [status];

    const total = db.prepare(`SELECT COUNT(*) AS n FROM feedbacks f ${where}`).get(...params).n;
    const rows = db
      .prepare(
        `SELECT f.id, f.type, f.source, f.content, f.app_version, f.status, f.reply,
                f.handled_by, f.handled_at, f.created_at,
                u.id AS user_id, u.username AS user_username, u.display_name AS user_display_name,
                a.username AS handled_by_name
           FROM feedbacks f
           LEFT JOIN users u ON u.id = f.user_id
           LEFT JOIN users a ON a.id = f.handled_by
           ${where}
          ORDER BY f.created_at DESC, f.id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset);

    return {
      status,
      feedbacks: rows.map((row) => ({
        id: row.id,
        type: row.type,
        source: row.source,
        content: row.content,
        app_version: row.app_version,
        status: row.status,
        reply: row.reply,
        handled_at: row.handled_at,
        handled_by: row.handled_by_name || '',
        created_at: row.created_at,
        user: row.user_id
          ? { id: row.user_id, username: row.user_username, display_name: row.user_display_name || row.user_username }
          : null,
      })),
      counts: {
        open: db.prepare("SELECT COUNT(*) AS n FROM feedbacks WHERE status = 'open'").get().n,
        resolved: db.prepare("SELECT COUNT(*) AS n FROM feedbacks WHERE status = 'resolved'").get().n,
        ignored: db.prepare("SELECT COUNT(*) AS n FROM feedbacks WHERE status = 'ignored'").get().n,
      },
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  router.patch('/api/admin/feedbacks/:id', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const feedback = db.prepare('SELECT * FROM feedbacks WHERE id = ?').get(Number(ctx.params.id));
    if (!feedback) throw notFound('反馈记录不存在');

    const body = await ctx.json();
    const status = ['resolved', 'ignored', 'open'].includes(String(body.status)) ? String(body.status) : 'resolved';
    const reply = text(body.reply, { field: '回复内容', max: 500, optional: true }) || '';
    // 记下处理前的回复，重新打开会把回复清空，用来判断这次是不是写了新的回复
    const previousReply = String(feedback.reply || '');

    db.prepare('UPDATE feedbacks SET status = ?, reply = ?, handled_by = ?, handled_at = ? WHERE id = ?').run(
      status,
      reply,
      status === 'open' ? null : admin.id,
      status === 'open' ? 0 : now(),
      feedback.id,
    );

    // 处理完把回复以系统通知推给反馈人（重新打开不发）；user_id 可能因注销为空
    if (feedback.user_id && status !== 'open') {
      notifyAdminMessage(
        feedback.user_id,
        '您的反馈有了新回复',
        reply || '您提交的反馈已处理，感谢您的支持。',
      );
    }

    // 回复内容有变化时，处理结果同时发到反馈人邮箱。放后台发送：
    // SMTP 慢或出错都不该拖住、弄坏管理员这次操作，失败只在服务端日志里记一笔
    if (feedback.user_id && status !== 'open' && reply && reply !== previousReply) {
      mailFeedbackReply(feedback, reply, status).catch((error) => {
        console.error('[论坛] 反馈回复邮件发送失败：', error instanceof Error ? error.message : error);
      });
    }
    return { ok: true, status };
  });
}
