import { db, now, paginate, refreshBoardCounts, transaction } from '../db.js';
import { badRequest, forbidden, notFound } from '../lib/http.js';
import {
  hashPassword,
  isAdminRole,
  muteScopeList,
  normalizeMuteScope,
  publicUser,
  requireAdmin,
  requireHeadAdmin,
} from '../lib/auth.js';
import { notifyAdminMessage } from '../lib/notify.js';
import { removeUpload } from '../lib/images.js';
import { isSupportUser } from '../lib/support.js';
import { enforce } from '../lib/rate-limit.js';
import { siteStats } from '../lib/queries.js';
import { text } from '../lib/validate.js';
import { visitStats } from '../lib/visits.js';
import {
  MAX_BAN_HOURS,
  MAX_BANNED_WORDS,
  addBannedWord,
  listBannedWords,
  removeBannedWord,
  updateBannedWord,
} from '../lib/banned-words.js';
import {
  MAX_ENTRIES,
  MAX_IMPORTANT_ENTRIES,
  announcementStatus,
  listAnnouncements,
  listImportantAnnouncements,
  publishAnnouncement,
  publishImportantAnnouncement,
  removeAnnouncement,
  removeImportantAnnouncement,
  setImportantAnnouncementEnabled,
} from '../lib/announcements.js';

export default function register(router) {
  /** 管理员把用户密码重置成这个默认密码；用户登录后应尽快自行修改 */
  const DEFAULT_RESET_PASSWORD = '123456';

  /** 到期的禁言自动恢复正常（永久禁言 muted_until 为 0，不动） */
  function sweepExpiredMutes() {
    db.prepare(
      `UPDATE users
          SET status = 'active', muted_until = 0, mute_scope = 'all', mute_reason = '', mute_by = ''
        WHERE status = 'muted' AND muted_until > 0 AND muted_until <= ?`,
    ).run(now());
  }

  router.get('/api/admin/overview', async (ctx) => {
    requireAdmin(ctx.user);
    sweepExpiredMutes();
    const stats = siteStats();
    const boards = db.prepare('SELECT * FROM boards ORDER BY sort_order ASC, id ASC').all();
    const recentUsers = db
      .prepare('SELECT * FROM users ORDER BY created_at DESC LIMIT 10')
      .all()
      .map((row) => publicUser(row, { self: true }));
    const recentThreads = db
      .prepare(
        `SELECT t.id, t.title, t.created_at, t.deleted, b.slug AS board_slug, b.name AS board_name,
                u.username, u.display_name
           FROM threads t JOIN boards b ON b.id = t.board_id JOIN users u ON u.id = t.author_id
          ORDER BY t.created_at DESC LIMIT 10`,
      )
      .all();
    const reports = db
      .prepare(
        `SELECT p.id, p.thread_id, t.title AS thread_title, p.created_at, p.deleted,
                u.username, u.display_name
           FROM posts p JOIN threads t ON t.id = p.thread_id LEFT JOIN users u ON u.id = p.author_id
          WHERE p.deleted = 0
          ORDER BY p.created_at DESC LIMIT 10`,
      )
      .all();

    return {
      stats,
      boards: boards.map((b) => ({
        id: b.id,
        slug: b.slug,
        name: b.name,
        description: b.description,
        icon: b.icon,
        sort_order: b.sort_order,
        thread_count: b.thread_count,
        post_count: b.post_count,
      })),
      recent_users: recentUsers,
      recent_threads: recentThreads,
      recent_posts: reports,
    };
  });

  // ---------------- 访问数据 ----------------

  router.get('/api/admin/visits', async (ctx) => {
    requireAdmin(ctx.user);
    return visitStats({ days: Number(ctx.url.searchParams.get('days') || 30) });
  });

  // ---------------- 首页公告 ----------------

  /** 后台的公告列表 + 官网公告文件当前能不能写 */
  router.get('/api/admin/announcements', async (ctx) => {
    requireAdmin(ctx.user);
    return {
      announcements: listAnnouncements(),
      important: listImportantAnnouncements(),
      file: announcementStatus(),
      limit: MAX_ENTRIES,
      important_limit: MAX_IMPORTANT_ENTRIES,
    };
  });

  /** 一键发布：写进官网公告文件，启动器首页公告栏下次刷新就能看到 */
  router.post('/api/admin/announcements', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const body = await ctx.json();
    return {
      announcement: publishAnnouncement({ text: body.text, link: body.link, admin }),
      file: announcementStatus(),
      limit: MAX_ENTRIES,
    };
  });

  router.delete('/api/admin/announcements/:id', async (ctx) => {
    requireAdmin(ctx.user);
    removeAnnouncement(ctx.params.id);
    return { ok: true, file: announcementStatus(), limit: MAX_ENTRIES };
  });

  // ---------------- 启动重要公告 ----------------

  /** 发布一条启动弹窗公告（Markdown 正文），自动顶替上一条生效的公告 */
  router.post('/api/admin/important-announcements', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const body = await ctx.json();
    return {
      important: publishImportantAnnouncement({
        title: body.title,
        content: body.content,
        link: body.link,
        admin,
      }),
      file: announcementStatus(),
      limit: MAX_IMPORTANT_ENTRIES,
    };
  });

  /** 上线 / 下线：上线会顶替当前生效的那条，下线后启动器不再弹 */
  router.patch('/api/admin/important-announcements/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const body = await ctx.json();
    return {
      important: setImportantAnnouncementEnabled(ctx.params.id, body.enabled !== false),
      file: announcementStatus(),
      limit: MAX_IMPORTANT_ENTRIES,
    };
  });

  router.delete('/api/admin/important-announcements/:id', async (ctx) => {
    requireAdmin(ctx.user);
    removeImportantAnnouncement(ctx.params.id);
    return { ok: true, file: announcementStatus(), limit: MAX_IMPORTANT_ENTRIES };
  });

  router.get('/api/admin/users', async (ctx) => {
    requireAdmin(ctx.user);
    sweepExpiredMutes();
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 30);
    const q = String(ctx.url.searchParams.get('q') || '').trim();
    const like = `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
    const where = q ? "WHERE username LIKE ? ESCAPE '\\' OR display_name LIKE ? ESCAPE '\\'" : '';
    const params = q ? [like, like] : [];

    const total = db.prepare(`SELECT COUNT(*) AS n FROM users ${where}`).get(...params).n;
    const rows = db
      .prepare(`SELECT * FROM users ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...params, perPage, offset);

    return {
      users: rows.map((row) => publicUser(row, { self: true })),
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  router.patch('/api/admin/users/:id', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(ctx.params.id));
    if (!target) throw notFound('用户不存在');
    if (target.id === admin.id) throw badRequest('不能修改自己的管理权限');

    const body = await ctx.json();
    const role = body.role === undefined ? target.role : String(body.role);
    const status = body.status === undefined ? target.status : String(body.status);
    if (!['user', 'moderator', 'admin'].includes(role)) throw badRequest('角色只能是 user / moderator / admin');
    if (!['active', 'muted', 'banned'].includes(status)) throw badRequest('状态只能是 active / muted / banned');

    // 次级管理员什么都能做，唯独不能设置别人的管理权限
    if (role !== target.role && admin.role !== 'admin') throw forbidden('次级管理员无法设置管理权限');

    // 禁止内容：不传就沿用原来的，传了但一项都没选算错误
    let scope = target.mute_scope || 'all';
    if (body.mute_scope !== undefined) {
      if (!muteScopeList(body.mute_scope).length) throw badRequest('至少要选一项禁止内容');
      scope = normalizeMuteScope(body.mute_scope);
    }

    // 理由：留空表示不记录理由
    let reason = String(target.mute_reason || '');
    if (body.mute_reason !== undefined) {
      reason = String(body.mute_reason == null ? '' : body.mute_reason).trim().slice(0, 100);
    }

    let mutedUntil = target.muted_until || 0;
    if (body.muted_until !== undefined) {
      mutedUntil = Math.max(0, Math.floor(Number(body.muted_until) || 0));
    }
    // mute_hours：>0 从现在起算，0 表示永久（到管理员手动解除为止），不传则保留原到期时间
    if (status === 'muted' && body.mute_hours !== undefined) {
      const hours = Math.max(0, Math.min(24 * 365, Math.floor(Number(body.mute_hours) || 0)));
      mutedUntil = hours === 0 ? 0 : now() + hours * 3600;
    }
    // 从正常状态改成禁言但没给时间：默认 24 小时
    if (status === 'muted' && mutedUntil === 0 && target.status !== 'muted' && body.mute_hours === undefined) {
      mutedUntil = now() + 24 * 3600;
    }

    let muteBy = String(target.mute_by || '');
    if (status === 'muted') {
      // 只改角色时不覆盖原来的操作人
      const touchedMute =
        body.status !== undefined ||
        body.mute_scope !== undefined ||
        body.mute_reason !== undefined ||
        body.mute_hours !== undefined ||
        body.muted_until !== undefined;
      if (touchedMute) muteBy = String(admin.display_name || admin.username || '').slice(0, 40);
    } else {
      // 恢复正常 / 封禁：禁言相关的信息一并清掉
      mutedUntil = 0;
      scope = 'all';
      reason = '';
      muteBy = '';
    }

    db.prepare(
      'UPDATE users SET role = ?, status = ?, muted_until = ?, mute_scope = ?, mute_reason = ?, mute_by = ? WHERE id = ?',
    ).run(role, status, mutedUntil, scope, reason, muteBy, target.id);
    if (status === 'banned') db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);

    return { user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(target.id), { self: true }) };
  });

  // 管理员给用户发系统通知（通知中心可见），后台「回复用户」用它
  router.post('/api/admin/users/:id/notify', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    enforce(`admin-notify:${admin.id}`, 60, 60 * 60 * 1000, '发送太频繁，请稍后再试');

    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(ctx.params.id));
    if (!target) throw notFound('用户不存在');

    const body = await ctx.json();
    const title =
      text(body.title, { field: '通知标题', max: 60, optional: true }) || '来自管理团队的消息';
    const content = text(body.body, { field: '通知内容', min: 1, max: 500 });

    notifyAdminMessage(target.id, title, content);
    return { ok: true };
  });

  /**
   * 管理员把用户密码重置为默认密码（123456）。
   * - 不能重置自己的密码（改自己的走个人中心）；
   * - 次级管理员不能重置管理员 / 次级管理员的密码（防止越权接管管理账号）；
   * - 重置后该用户的登录会话全部作废（论坛与皮肤站），需要用新密码重新登录；
   * - 同时发一条系统通知，提醒尽快改密码。
   */
  router.post('/api/admin/users/:id/reset-password', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(ctx.params.id));
    if (!target) throw notFound('用户不存在');
    if (target.id === admin.id) throw badRequest('不能重置自己的密码，请到个人中心修改');
    if (admin.role !== 'admin' && isAdminRole(target.role)) {
      throw forbidden('次级管理员无法重置管理员的密码');
    }

    db.prepare('UPDATE users SET pass_hash = ?, password_set = 1 WHERE id = ?').run(
      hashPassword(DEFAULT_RESET_PASSWORD),
      target.id,
    );
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    try {
      // 皮肤站自己的会话表（表不存在时说明没启用皮肤站，忽略即可）
      db.prepare('DELETE FROM skin_sessions WHERE user_id = ?').run(target.id);
    } catch {
      /* 忽略 */
    }

    try {
      notifyAdminMessage(
        target.id,
        '登录密码已被重置',
        `管理员已将你的登录密码重置为默认密码 ${DEFAULT_RESET_PASSWORD}，请尽快登录并在个人中心修改密码。`,
      );
    } catch (error) {
      console.error('[论坛] 重置密码通知发送失败：', error.message);
    }

    return { ok: true, default_password: DEFAULT_RESET_PASSWORD };
  });

  /**
   * 管理员注销（删除）用户账号。
   * - 不能注销自己；次级管理员不能注销管理员 / 次级管理员；官方客服账号不能注销；
   * - 账号记录删掉后，该用户发过的主题、回复、评论、私信等按外键级联清理；
   *   举报人 / 反馈人 / 审核人等引用置空，界面显示为「已注销用户」；
   * - 上传的头像、封面与图片文件一并清理；皮肤站里该用户的皮肤、资料、收藏等记录也清掉。
   */
  router.delete('/api/admin/users/:id', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const target = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(ctx.params.id));
    if (!target) throw notFound('用户不存在');
    if (target.id === admin.id) throw badRequest('不能注销自己的账号');
    if (admin.role !== 'admin' && isAdminRole(target.role)) {
      throw forbidden('次级管理员无法注销管理员的账号');
    }
    if (isSupportUser(target.id)) throw badRequest('官方客服账号不能注销');

    // 先记下要清理的文件（账号删掉后 uploads 表的记录会跟着级联消失）
    const uploads = [];
    try {
      for (const row of db.prepare('SELECT url, thumb FROM uploads WHERE user_id = ?').all(target.id)) {
        uploads.push(row.url, row.thumb);
      }
    } catch {
      /* 忽略 */
    }
    uploads.push(target.avatar, target.cover);

    // 皮肤站自己的表（共用同一个库；表不存在说明没启用皮肤站，跳过）
    for (const table of [
      'skin_textures',
      'skin_profiles',
      'skin_likes',
      'skin_tokens',
      'skin_joins',
      'skin_meta',
      'skin_favorites',
      'skin_comments',
      'skin_history',
      'skin_reports',
      'skin_sessions',
    ]) {
      try {
        db.prepare(`DELETE FROM ${table} WHERE user_id = ?`).run(target.id);
      } catch {
        /* 忽略 */
      }
    }

    db.prepare('DELETE FROM users WHERE id = ?').run(target.id);

    for (const url of uploads) {
      try {
        removeUpload(url);
      } catch {
        /* 忽略 */
      }
    }

    return { ok: true, deleted: { id: target.id, username: target.username } };
  });

  router.post('/api/admin/rescan', async (ctx) => {    requireAdmin(ctx.user);
    const boards = db.prepare('SELECT id FROM boards').all();
    transaction(() => {
      for (const board of boards) refreshBoardCounts(board.id);
      db.prepare('UPDATE users SET post_count = (SELECT COUNT(*) FROM posts WHERE author_id = users.id AND deleted = 0), thread_count = (SELECT COUNT(*) FROM threads WHERE author_id = users.id AND deleted = 0)').run();
    });
    return { ok: true, boards: boards.length };
  });

  // ---------------- 标签管理 ----------------

  const normalizeTag = (value) =>
    String(value == null ? '' : value)
      .trim()
      .replace(/^#+/, '')
      .replace(/[,，、\s]+/g, '')
      .slice(0, 12);

  router.get('/api/admin/tags', async (ctx) => {
    requireAdmin(ctx.user);
    const rows = db
      .prepare(
        `SELECT tt.tag, COUNT(*) AS n
           FROM thread_tags tt
           JOIN threads t ON t.id = tt.thread_id
          WHERE t.deleted = 0
          GROUP BY tt.tag
          ORDER BY n DESC, tt.tag ASC
          LIMIT 300`,
      )
      .all();
    const featured = db.prepare('SELECT tag, sort_order FROM tag_features ORDER BY sort_order ASC').all();
    const featuredMap = new Map(featured.map((item) => [item.tag, item.sort_order]));

    return {
      tags: rows.map((row) => ({
        tag: row.tag,
        count: row.n,
        featured: featuredMap.has(row.tag),
        sort_order: featuredMap.has(row.tag) ? featuredMap.get(row.tag) : null,
      })),
      featured: featured.map((item) => item.tag),
    };
  });

  router.post('/api/admin/tags/feature', async (ctx) => {
    requireAdmin(ctx.user);
    const body = await ctx.json();
    const tag = normalizeTag(body.tag);
    if (!tag) throw badRequest('标签名不能为空');
    const featured = !!body.featured;
    if (featured) {
      const sortOrder = Number.isFinite(Number(body.sort_order)) ? Math.floor(Number(body.sort_order)) : 0;
      db.prepare(
        'INSERT INTO tag_features (tag, sort_order, created_at) VALUES (?, ?, ?) ' +
          'ON CONFLICT(tag) DO UPDATE SET sort_order = excluded.sort_order',
      ).run(tag, sortOrder, now());
    } else {
      db.prepare('DELETE FROM tag_features WHERE tag = ?').run(tag);
    }
    return { ok: true, tag, featured };
  });

  router.post('/api/admin/tags/merge', async (ctx) => {
    requireAdmin(ctx.user);
    const body = await ctx.json();
    const sources = (Array.isArray(body.from) ? body.from : [body.from]).map(normalizeTag).filter(Boolean);
    const target = normalizeTag(body.to);
    if (sources.length === 0) throw badRequest('请选择要合并的标签');
    if (!target) throw badRequest('合并后的标签名不能为空');

    const placeholders = sources.map(() => '?').join(',');
    const threadIds = db
      .prepare(`SELECT DISTINCT thread_id FROM thread_tags WHERE tag IN (${placeholders})`)
      .all(...sources)
      .map((row) => row.thread_id);

    transaction(() => {
      const insert = db.prepare('INSERT OR IGNORE INTO thread_tags (thread_id, tag) VALUES (?, ?)');
      for (const threadId of threadIds) insert.run(threadId, target);
      db.prepare(`DELETE FROM thread_tags WHERE tag IN (${placeholders}) AND tag != ?`).run(...sources, target);
      for (const tag of sources) {
        if (tag === target) continue;
        db.prepare('UPDATE OR IGNORE tag_features SET tag = ? WHERE tag = ?').run(target, tag);
        db.prepare('DELETE FROM tag_features WHERE tag = ?').run(tag);
      }
    });

    return { ok: true, into: target, merged: sources, threads: threadIds.length };
  });

  router.post('/api/admin/tags/delete', async (ctx) => {
    requireAdmin(ctx.user);
    const body = await ctx.json();
    const tag = normalizeTag(body.tag);
    if (!tag) throw badRequest('标签名不能为空');
    const removed = db.prepare('DELETE FROM thread_tags WHERE tag = ?').run(tag).changes;
    db.prepare('DELETE FROM tag_features WHERE tag = ?').run(tag);
    return { ok: true, tag, removed };
  });

  // ---------------- 违禁词（审核页的设置） ----------------

  router.get('/api/admin/banned-words', async (ctx) => {
    requireAdmin(ctx.user);
    return { words: listBannedWords(), limit: MAX_BANNED_WORDS, max_hours: MAX_BAN_HOURS };
  });

  /** 新增一条：违禁词 + 违禁原因 + 封禁时长（小时，0 表示永久） */
  router.post('/api/admin/banned-words', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const body = await ctx.json();
    return {
      word: addBannedWord({ word: body.word, reason: body.reason, hours: body.hours, admin }),
      limit: MAX_BANNED_WORDS,
    };
  });

  /** 改词 / 改理由 / 改时长 / 停用启用，任选一项 */
  router.patch('/api/admin/banned-words/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const body = await ctx.json();
    return { word: updateBannedWord(ctx.params.id, body) };
  });

  router.delete('/api/admin/banned-words/:id', async (ctx) => {
    requireAdmin(ctx.user);
    return { ok: true, word: removeBannedWord(ctx.params.id) };
  });
}
