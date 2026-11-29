/**
 * 社区活动「社区创作激励季」
 *
 * 目的：鼓励大家在活动期间多发内容、多分享作品。规则很直白：
 *   - 发帖子 / 问答：+100 方块；
 *   - 发资源（插件、投影）/ 教程 / 导航：+500 方块；
 *   - 活动期间内容每被浏览一次：作者 +5 方块；
 *   - 活动期间内容每被下载一次：作者 +20 方块（插件、投影、教程资料附件都算）。
 *
 * 几个刻意的边界：
 *   1. 只统计「活动期间发布」的内容：发布时记一行 activity_threads，之后浏览 / 下载
 *      奖励都按这一行来找作者，活动开始前的老帖不会突然开始赚钱；
 *   2. 浏览 / 下载奖励也只在活动时间内发放，活动结束后自动停；
 *   3. 自己看自己的帖子、自己下载自己的作品不算，避免左手倒右手；
 *   4. 发布奖励一帖只发一次（唯一索引兜底），重复提交或重试不会重复到账；
 *   5. 所有奖励和「签到 / 悬赏」一样走 point_transactions，活动明细另记一份，
 *      以后要查账、要排名、要做活动复盘都够用。
 */
import { db, now, transaction } from '../db.js';
import { config } from '../config.js';

/** 活动 id：一个活动一个，写进流水后就不再改 */
export const ACTIVITY_ID = 'community-2026-11';
export const ACTIVITY_NAME = '社区创作激励季';
export const ACTIVITY_TIMEZONE = 'Asia/Shanghai';

/**
 * 活动起止时间（秒）。
 * 页面写的是「11 月 22 日 — 12 月 21 日」，按论坛时区 Asia/Shanghai 的 0 点切换：
 *   2026-11-22 00:00:00 +08:00  → 2026-11-21T16:00:00Z
 *   2026-12-22 00:00:00 +08:00  → 2026-12-21T16:00:00Z（结束时刻不含）
 */
export const ACTIVITY_START = Math.floor(Date.UTC(2026, 10, 21, 16, 0, 0) / 1000);
export const ACTIVITY_END = Math.floor(Date.UTC(2026, 11, 21, 16, 0, 0) / 1000);

/** 发布奖励：帖子 / 问答 100，资源 / 教程 / 导航 500 */
export const PUBLISH_REWARDS = {
  post: 100,
  question: 100,
  resource: 500,
  tutorial: 500,
  navigation: 500,
};

export const PUBLISH_LABELS = {
  post: '帖子',
  question: '问答',
  resource: '资源',
  tutorial: '教程',
  navigation: '导航',
};

/** 浏览 / 下载奖励（每次） */
export const VIEW_REWARD = 5;
export const DOWNLOAD_REWARD = 20;

const DAY_SECONDS = 24 * 60 * 60;

/** 当前时间在活动里的阶段：upcoming / active / ended */
export function activityStatus(at = now()) {
  if (at < ACTIVITY_START) return 'upcoming';
  if (at >= ACTIVITY_END) return 'ended';
  return 'active';
}

export function isActivityActive(at = now()) {
  return activityStatus(at) === 'active';
}

/** 距离活动开始 / 结束还有多少天（向上取整，给页面显示用） */
function daysUntil(timestamp, at) {
  return Math.max(0, Math.ceil((Number(timestamp) - at) / DAY_SECONDS));
}

/** 活动基础信息：页面顶部、接口和启动器都能直接用 */
export function activityInfo(at = now()) {
  const status = activityStatus(at);
  return {
    id: ACTIVITY_ID,
    name: ACTIVITY_NAME,
    tagline: '发帖、分享、被看见，都有方块拿',
    status,
    starts_at: ACTIVITY_START,
    ends_at: ACTIVITY_END,
    timezone: ACTIVITY_TIMEZONE,
    days_left: daysUntil(ACTIVITY_END, at),
    days_to_start: status === 'upcoming' ? daysUntil(ACTIVITY_START, at) : 0,
    rewards: {
      ...PUBLISH_REWARDS,
      view: VIEW_REWARD,
      download: DOWNLOAD_REWARD,
    },
  };
}

/** 内容类型的中文名（发流水备注用） */
export function publishLabelOf(kind) {
  return PUBLISH_LABELS[kind] || '内容';
}

/**
 * 发布奖励：记录「这一帖参加活动」并给作者加方块。
 * 只在活动时间内对合法类型生效，同一帖只发一次。
 * @returns 实际发放的方块数（0 = 没发）
 */
export function awardPublish({ userId, threadId, kind, title = '', at = now() }) {
  const authorId = Number(userId);
  const id = Number(threadId);
  const amount = Number(PUBLISH_REWARDS[kind]) || 0;
  if (!authorId || !id || !amount) return 0;
  if (!isActivityActive(at)) return 0;

  return transaction(() => {
    // 先登记这一帖参加活动：重复提交 / 重试时第二次 insert 会被忽略
    const registered = db
      .prepare(
        `INSERT OR IGNORE INTO activity_threads (activity_id, thread_id, user_id, kind, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .run(ACTIVITY_ID, id, authorId, kind, at).changes;
    if (!registered) return 0;

    // 发布奖励一帖一次：唯一索引 + INSERT OR IGNORE 双保险
    const rewarded = db
      .prepare(
        `INSERT OR IGNORE INTO activity_rewards
           (activity_id, user_id, thread_id, kind, amount, note, created_at)
         VALUES (?, ?, ?, 'publish', ?, ?, ?)`,
      )
      .run(ACTIVITY_ID, authorId, id, amount, `发布${publishLabelOf(kind)}`, at).changes;
    if (!rewarded) return 0;

    db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(amount, authorId);
    db.prepare(
      `INSERT INTO point_transactions (user_id, amount, kind, note, created_at)
       VALUES (?, ?, 'activity', ?, ?)`,
    ).run(
      authorId,
      amount,
      `活动奖励：发布${publishLabelOf(kind)}${title ? `「${String(title).slice(0, 60)}」` : ''}`.slice(0, 200),
      at,
    );
    return amount;
  });
}

/** 给活动内容加一笔浏览 / 下载奖励（调用方保证这次浏览 / 下载已经被计数） */
function creditInteraction({ threadId, viewerId = 0, kind, amount, note, at = now() }) {
  if (!isActivityActive(at)) return 0;
  const id = Number(threadId);
  if (!id) return 0;

  const eligible = db
    .prepare('SELECT user_id FROM activity_threads WHERE activity_id = ? AND thread_id = ?')
    .get(ACTIVITY_ID, id);
  if (!eligible) return 0;

  const authorId = Number(eligible.user_id);
  if (!authorId) return 0;
  // 自己看自己 / 自己下自己的，不产生奖励
  if (Number(viewerId) && Number(viewerId) === authorId) return 0;

  return transaction(() => {
    db.prepare(
      `INSERT INTO activity_rewards (activity_id, user_id, thread_id, kind, amount, note, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(ACTIVITY_ID, authorId, id, kind, amount, note, at);
    db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(amount, authorId);
    db.prepare(
      `INSERT INTO point_transactions (user_id, amount, kind, note, created_at)
       VALUES (?, ?, 'activity', ?, ?)`,
    ).run(authorId, amount, note, at);
    return amount;
  });
}

/** 帖子被浏览一次：作者 +5（viewerId 是浏览者，作者自己浏览不算） */
export function awardThreadView({ threadId, viewerId = 0, at = now() }) {
  return creditInteraction({
    threadId,
    viewerId,
    kind: 'view',
    amount: VIEW_REWARD,
    note: '活动奖励：帖子被浏览',
    at,
  });
}

/** 作品被下载一次：作者 +20（插件、投影、教程资料附件共用） */
export function awardThreadDownload({ threadId, viewerId = 0, at = now() }) {
  return creditInteraction({
    threadId,
    viewerId,
    kind: 'download',
    amount: DOWNLOAD_REWARD,
    note: '活动奖励：作品被下载',
    at,
  });
}

/** 数字兜底：空查询（没有任何奖励）时 SQL 的 SUM 是 null */
function n(value) {
  return Number(value) || 0;
}

/**
 * 活动总览：基础信息 + 全站统计 + 排行榜 + 当前登录用户的收益。
 * @param {number} userId 0 表示游客（不返回 me）
 */
export function activityOverview(userId = 0) {
  const info = activityInfo();

  const totals =
    db
      .prepare(
        `SELECT COUNT(DISTINCT user_id) AS participants,
                COUNT(*) AS reward_rows,
                COALESCE(SUM(CASE WHEN kind = 'publish' THEN 1 ELSE 0 END), 0) AS threads,
                COALESCE(SUM(CASE WHEN kind = 'publish' THEN amount ELSE 0 END), 0) AS publish_points,
                COALESCE(SUM(CASE WHEN kind = 'view' THEN 1 ELSE 0 END), 0) AS views,
                COALESCE(SUM(CASE WHEN kind = 'view' THEN amount ELSE 0 END), 0) AS view_points,
                COALESCE(SUM(CASE WHEN kind = 'download' THEN 1 ELSE 0 END), 0) AS downloads,
                COALESCE(SUM(CASE WHEN kind = 'download' THEN amount ELSE 0 END), 0) AS download_points,
                COALESCE(SUM(amount), 0) AS total_points
           FROM activity_rewards
          WHERE activity_id = ?`,
      )
      .get(ACTIVITY_ID) || {};

  const stats = {
    participants: n(totals.participants),
    threads: n(totals.threads),
    views: n(totals.views),
    downloads: n(totals.downloads),
    publish_points: n(totals.publish_points),
    view_points: n(totals.view_points),
    download_points: n(totals.download_points),
    total_points: n(totals.total_points),
  };

  // 排行榜：按活动收益排序，收益一样时内容多的靠前
  const leaderboard = db
    .prepare(
      `SELECT ar.user_id, u.username, u.display_name, u.avatar,
              COALESCE(SUM(ar.amount), 0) AS points,
              COUNT(DISTINCT CASE WHEN ar.kind = 'publish' THEN ar.thread_id END) AS threads
         FROM activity_rewards ar
         JOIN users u ON u.id = ar.user_id
        WHERE ar.activity_id = ? AND u.status != 'banned'
        GROUP BY ar.user_id
        ORDER BY points DESC, threads DESC, ar.user_id ASC
        LIMIT 20`,
    )
    .all(ACTIVITY_ID)
    .map((row, index) => ({
      rank: index + 1,
      points: n(row.points),
      threads: n(row.threads),
      user: {
        id: row.user_id,
        username: row.username,
        display_name: row.display_name || row.username,
        avatar: row.avatar || '',
      },
    }));

  let me = null;
  const uid = Number(userId) || 0;
  if (uid) {
    const mine =
      db
        .prepare(
          `SELECT COALESCE(SUM(CASE WHEN kind = 'publish' THEN amount ELSE 0 END), 0) AS publish_points,
                  COALESCE(SUM(CASE WHEN kind = 'view' THEN amount ELSE 0 END), 0) AS view_points,
                  COALESCE(SUM(CASE WHEN kind = 'download' THEN amount ELSE 0 END), 0) AS download_points,
                  COALESCE(SUM(amount), 0) AS points,
                  COALESCE(SUM(CASE WHEN kind = 'publish' THEN 1 ELSE 0 END), 0) AS threads,
                  COALESCE(SUM(CASE WHEN kind = 'view' THEN 1 ELSE 0 END), 0) AS views,
                  COALESCE(SUM(CASE WHEN kind = 'download' THEN 1 ELSE 0 END), 0) AS downloads
             FROM activity_rewards
            WHERE activity_id = ? AND user_id = ?`,
        )
        .get(ACTIVITY_ID, uid) || {};

    const contents = db
      .prepare(
        `SELECT at.thread_id, at.kind, at.created_at, t.title, t.views, t.reply_count,
                t.deleted, b.name AS board_name, b.slug AS board_slug,
                COALESCE(SUM(CASE WHEN ar.kind = 'publish' THEN ar.amount ELSE 0 END), 0) AS publish_points,
                COALESCE(SUM(CASE WHEN ar.kind = 'view' THEN ar.amount ELSE 0 END), 0) AS view_points,
                COALESCE(SUM(CASE WHEN ar.kind = 'download' THEN ar.amount ELSE 0 END), 0) AS download_points,
                COALESCE(SUM(ar.amount), 0) AS points,
                COALESCE(SUM(CASE WHEN ar.kind = 'view' THEN 1 ELSE 0 END), 0) AS paid_views,
                COALESCE(SUM(CASE WHEN ar.kind = 'download' THEN 1 ELSE 0 END), 0) AS paid_downloads
           FROM activity_threads at
           JOIN threads t ON t.id = at.thread_id
           LEFT JOIN boards b ON b.id = t.board_id
           LEFT JOIN activity_rewards ar
                  ON ar.activity_id = at.activity_id AND ar.thread_id = at.thread_id
          WHERE at.activity_id = ? AND at.user_id = ?
          GROUP BY at.thread_id
          ORDER BY at.created_at DESC
          LIMIT 40`,
      )
      .all(ACTIVITY_ID, uid)
      .map((row) => ({
        thread_id: row.thread_id,
        title: row.title || '',
        kind: row.kind,
        kind_label: publishLabelOf(row.kind),
        board: row.board_slug ? { slug: row.board_slug, name: row.board_name } : null,
        created_at: row.created_at,
        views: n(row.views),
        reply_count: n(row.reply_count),
        deleted: !!row.deleted,
        publish_points: n(row.publish_points),
        view_points: n(row.view_points),
        download_points: n(row.download_points),
        points: n(row.points),
        paid_views: n(row.paid_views),
        paid_downloads: n(row.paid_downloads),
      }));

    const recent = db
      .prepare(
        `SELECT kind, amount, note, created_at, thread_id
           FROM activity_rewards
          WHERE activity_id = ? AND user_id = ?
          ORDER BY id DESC
          LIMIT 12`,
      )
      .all(ACTIVITY_ID, uid);

    me = {
      points: n(mine.points),
      publish_points: n(mine.publish_points),
      view_points: n(mine.view_points),
      download_points: n(mine.download_points),
      threads: n(mine.threads),
      views: n(mine.views),
      downloads: n(mine.downloads),
      contents,
      recent,
    };
  }

  return { activity: info, stats, leaderboard, me };
}

/**
 * 首次上线这次活动时，往启动器首页公告栏补一条活动通知。
 * 只补一次（meta 里记标记）：后台之后删掉或改掉这条公告，不会每次重启又冒出来。
 * 活动已经结束时也不再补。
 * @returns 本次有没有新写入公告
 */
export function ensureActivityAnnouncement() {
  if (activityStatus() === 'ended') return false;

  const metaKey = 'activity_announcement_seeded';
  if (db.prepare('SELECT 1 AS hit FROM meta WHERE key = ?').get(metaKey)) return false;

  const base = /^https?:\/\//i.test(config.publicOrigin || '')
    ? config.publicOrigin.replace(/\/+$/, '')
    : 'https://forum.mcblockbox.top';
  const link = `${base}/activity.html`;

  const markSeeded = () => {
    db.prepare(
      `INSERT INTO meta (key, value) VALUES (?, '1')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(metaKey);
  };

  // 运营已经手动发过同一个链接的公告：不再重复插入，只记标记
  if (db.prepare('SELECT id FROM announcements WHERE link = ?').get(link)) {
    markSeeded();
    return false;
  }

  // 首页公告最多 20 条：已经满了就不再挤掉运营自己的公告
  const total = db.prepare('SELECT COUNT(*) AS n FROM announcements').get().n;
  if (total >= 20) {
    markSeeded();
    return false;
  }

  db.prepare(
    `INSERT INTO announcements (text, link, enabled, created_by, created_at)
     VALUES (?, ?, 1, '社区活动', ?)`,
  ).run(
    '社区创作激励季 11.22–12.21：发帖/问答得 100 方块，发资源/教程/导航得 500，浏览 +5、下载 +20，点这里看活动详情。',
    link,
    now(),
  );
  markSeeded();
  return true;
}
