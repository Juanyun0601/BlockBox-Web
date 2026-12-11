import { db } from '../db.js';

const THREAD_SELECT = `
  SELECT t.id, t.title, t.pinned, t.locked, t.views, t.reply_count, t.created_at, t.last_post_at,
         t.deleted AS deleted, t.source_type, t.source_url, t.source_note,
         t.cover, t.cover_thumb,
         t.collection_id, c.title AS collection_title,
         b.id AS board_id, b.slug AS board_slug, b.name AS board_name, b.icon AS board_icon,
         u.id AS author_id, u.username AS author_username,
         u.display_name AS author_display_name, u.avatar AS author_avatar,
         lu.username AS last_username, lu.display_name AS last_display_name,
         (SELECT group_concat(tt.tag, ',') FROM thread_tags tt WHERE tt.thread_id = t.id) AS tag_list,
         (SELECT p.content FROM posts p
           WHERE p.thread_id = t.id AND p.deleted = 0
           ORDER BY p.floor LIMIT 1) AS first_post,
         tp.id AS tp_id, tp.upload_id AS tp_upload_id, tp.plugin_id AS tp_plugin_id,
         tp.name AS tp_name, tp.version AS tp_version, tp.author AS tp_author,
         tp.description AS tp_description, tp.icon AS tp_icon,
         tp.file_size AS tp_file_size, tp.links AS tp_links, tp.downloads AS tp_downloads,
         ts.id AS ts_id, ts.upload_id AS ts_upload_id, ts.name AS ts_name,
         ts.file_name AS ts_file_name, ts.file_size AS ts_file_size,
         ts.links AS ts_links, ts.downloads AS ts_downloads,
         (SELECT COUNT(*) FROM thread_schematic_files sf WHERE sf.thread_id = t.id) AS ts_file_count,
         tt.thread_id AS tut_id,
         tr.id AS res_id, tr.kind AS res_kind, tr.name AS res_name, tr.summary AS res_summary,
         tr.categories AS res_categories, tr.license AS res_license, tr.links AS res_links,
         tr.icon AS res_icon, tr.gallery AS res_gallery, tr.downloads AS res_downloads,
         (SELECT COUNT(*) FROM resource_versions rvc WHERE rvc.resource_id = tr.id) AS res_version_count,
         rv.id AS rv_id, rv.upload_id AS rv_upload_id, rv.name AS rv_name,
         rv.version AS rv_version, rv.game_versions AS rv_game_versions, rv.loaders AS rv_loaders,
         rv.release_type AS rv_release_type, rv.changelog AS rv_changelog,
         rv.file_name AS rv_file_name, rv.file_size AS rv_file_size,
         rv.file_hash AS rv_file_hash, rv.downloads AS rv_downloads,
         rv.created_at AS rv_created_at,
         tq.thread_id AS tq_id, tq.bounty AS tq_bounty, tq.status AS tq_status,
         tq.deadline AS tq_deadline, tq.winner_post_id AS tq_winner_post_id,
         tq.winner_user_id AS tq_winner_user_id, tq.settle_source AS tq_settle_source,
         tq.settled_at AS tq_settled_at,
         tn.thread_id AS nav_id, tn.kind AS nav_kind, tn.url AS nav_url,
         (SELECT COUNT(*) FROM thread_comments tc
           WHERE tc.thread_id = t.id AND tc.deleted = 0) AS comment_count,
         (SELECT COALESCE(SUM(ttip.amount), 0) FROM thread_tips ttip
           WHERE ttip.thread_id = t.id) AS tip_points
    FROM threads t
    JOIN boards b ON b.id = t.board_id
    JOIN users u ON u.id = t.author_id
    LEFT JOIN users lu ON lu.id = t.last_post_user_id
    LEFT JOIN thread_plugins tp ON tp.thread_id = t.id
    LEFT JOIN thread_schematics ts ON ts.thread_id = t.id
    LEFT JOIN thread_resources tr ON tr.thread_id = t.id
    LEFT JOIN resource_versions rv ON rv.id = (
      SELECT rv2.id FROM resource_versions rv2
       WHERE rv2.resource_id = tr.id
       ORDER BY rv2.created_at DESC, rv2.id DESC LIMIT 1
    )
    LEFT JOIN thread_tutorials tt ON tt.thread_id = t.id
    LEFT JOIN thread_questions tq ON tq.thread_id = t.id
    LEFT JOIN thread_navigations tn ON tn.thread_id = t.id
    -- 合集：只认未软删的，软删后 threadOut 就不再带 collection 字段
    LEFT JOIN collections c ON c.id = t.collection_id AND c.deleted = 0`;

const THREAD_ORDER = {
  latest: 't.pinned DESC, t.last_post_at DESC',
  new: 't.pinned DESC, t.created_at DESC',
};

/**
 * 推流评分（热榜），从「浏览量×4 + 回复」升级成一套可解释的算法：
 *
 *   score = (1 + 互动分) × 0.5^(帖子年龄/7天)
 *         + 打赏助推（每条打赏单独按 2 天半衰，最多计 15 分）
 *
 * - 互动分里浏览 / 回复 / 点赞 / 评论 / 收藏 / 打赏全部取对数（log10），
 *   几百次浏览不会把一篇老帖永远钉在榜首，各项权重分别对应「看到 / 参与 / 认可 / 讨论 / 收藏」；
 * - 整体按 7 天半衰：两周前的热帖会自动让位，一个月前的帖子基本退出热榜；
 * - 打赏是单独的助推，2 天减半、连续打赏可以叠加，1 个方块约 0.4 分（10 个方块≈4 分），
 *   方块本身会转给作者，助推只影响帖子一段时间的曝光；
 * - 新帖有 1 分底分，保证冷启动时能进榜，之后靠互动往上爬。
 */
const HOT_SCORE = `(
  (
    1.0
    + 1.2 * log10(1 + t.views)
    + 2.0 * log10(1 + t.reply_count)
    + 2.5 * log10(1 + (SELECT COUNT(*) FROM post_likes pl
                         JOIN posts p ON p.id = pl.post_id
                        WHERE p.thread_id = t.id AND p.deleted = 0))
    + 2.5 * log10(1 + (SELECT COUNT(*) FROM thread_comments tc
                        WHERE tc.thread_id = t.id AND tc.deleted = 0))
    + 3.5 * log10(1 + (SELECT COUNT(*) FROM bookmarks bm WHERE bm.thread_id = t.id))
    + 0.8 * log10(1 + (SELECT COALESCE(SUM(ttip.amount), 0) FROM thread_tips ttip
                        WHERE ttip.thread_id = t.id))
  ) * pow(0.5, (strftime('%s','now') - t.created_at) / 604800.0)
  + MIN(15.0, (
      SELECT COALESCE(SUM(ttip.amount), 0) * 0.4
             * pow(0.5, (strftime('%s','now') - ttip.created_at) / 172800.0)
        FROM thread_tips ttip
       WHERE ttip.thread_id = t.id
    ))
)`;

/** 插件列表等别的「最热」排序也复用同一份推流评分（表别名必须叫 t） */
export const threadHotScoreSql = HOT_SCORE;

/**
 * 热榜候选池：一年内发的、半年内还有人回的、最近被打赏过的，或者置顶帖。
 * 更老的帖子热度早已衰减到 0，没必要每次请求都算一遍。
 */
const HOT_WINDOW = `(t.pinned = 1
  OR t.created_at > strftime('%s','now') - 365 * 86400
  OR t.last_post_at > strftime('%s','now') - 180 * 86400
  OR EXISTS (SELECT 1 FROM thread_tips ttip
              WHERE ttip.thread_id = t.id
                AND ttip.created_at > strftime('%s','now') - 30 * 86400))`;

/** 热榜排序结果缓存（30 秒），热门帖面板每次进首页都会来要一份 */
const HOT_CACHE_MS = 30 * 1000;
const hotRankingCache = new Map();

/** 个性化推荐结果缓存（60 秒）：按用户 + 标签分开存 */
const FEED_CACHE_MS = 60 * 1000;
const personalizedCache = new Map();

/** 兴趣画像缓存：点赞 / 收藏 / 评论一分钟后生效，不做逐次重算 */
const PROFILE_TTL = 60 * 1000;
const profileCache = new Map();

/** 打赏后立即让热榜和个性化推荐缓存失效，不用干等 */
export function invalidateHotRanking() {
  hotRankingCache.clear();
  personalizedCache.clear();
}

/** 点赞 / 收藏 / 评论 / 关注后，这个人的兴趣画像和定制推荐立刻重算 */
export function invalidateUserFeed(userId) {
  if (userId) profileCache.delete(userId);
  personalizedCache.clear();
}

/**
 * 用户兴趣画像：最近 90 天的点赞、收藏、评论落在哪些板块和标签上，加上关注了谁。
 * 返回 { boards: Map<板块id, 0~1>, tags: Map<标签, 0~1>, following: Set<用户id> }，
 * 数值按最高项归一化，方便和推流评分相乘。
 */
export function userFeedProfile(userId) {
  if (!userId) return { boards: new Map(), tags: new Map(), following: new Set() };
  const cached = profileCache.get(userId);
  if (cached && Date.now() - cached.at < PROFILE_TTL) return cached.data;

  const since = Math.floor(Date.now() / 1000) - 90 * 86400;
  // 同一篇帖子可能既点赞又收藏，按来源累加权重，不能重复按标签行数放大
  const threadWeights = new Map();
  const addThreads = (rows, weight) => {
    for (const row of rows) threadWeights.set(row.id, (threadWeights.get(row.id) || 0) + weight);
  };

  addThreads(
    db
      .prepare(
        `SELECT DISTINCT p.thread_id AS id
           FROM post_likes pl
           JOIN posts p ON p.id = pl.post_id
          WHERE pl.user_id = ? AND pl.created_at > ?`,
      )
      .all(userId, since),
    1,
  );
  addThreads(
    db.prepare('SELECT thread_id AS id FROM bookmarks WHERE user_id = ? AND created_at > ?').all(userId, since),
    2,
  );
  addThreads(
    db
      .prepare(
        `SELECT thread_id AS id FROM thread_comments
          WHERE author_id = ? AND created_at > ? AND deleted = 0`,
      )
      .all(userId, since),
    1.5,
  );

  const boardCounts = new Map();
  const tagCounts = new Map();
  const ids = [...threadWeights.keys()].slice(0, 500);
  if (ids.length) {
    const placeholders = ids.map(() => '?').join(',');
    const boards = new Map(
      db
        .prepare(`SELECT id, board_id FROM threads WHERE id IN (${placeholders}) AND deleted = 0`)
        .all(...ids)
        .map((row) => [row.id, row.board_id]),
    );
    const tagsOf = new Map();
    for (const row of db
      .prepare(`SELECT thread_id, tag FROM thread_tags WHERE thread_id IN (${placeholders})`)
      .all(...ids)) {
      const list = tagsOf.get(row.thread_id) || [];
      list.push(row.tag);
      tagsOf.set(row.thread_id, list);
    }
    for (const [threadId, weight] of threadWeights) {
      const boardId = boards.get(threadId);
      if (!boardId) continue; // 帖子已删就忽略
      boardCounts.set(boardId, (boardCounts.get(boardId) || 0) + weight);
      for (const tag of tagsOf.get(threadId) || []) {
        tagCounts.set(tag, (tagCounts.get(tag) || 0) + weight);
      }
    }
  }

  const normalize = (counts) => {
    const max = Math.max(0, ...counts.values());
    const result = new Map();
    if (!max) return result;
    for (const [key, value] of counts) result.set(key, value / max);
    return result;
  };

  const data = {
    boards: normalize(boardCounts),
    tags: normalize(tagCounts),
    following: new Set(
      db
        .prepare('SELECT following_id FROM user_follows WHERE follower_id = ?')
        .all(userId)
        .map((row) => row.following_id),
    ),
  };
  profileCache.set(userId, { at: Date.now(), data });
  if (profileCache.size > 2000) profileCache.clear();
  return data;
}

/** 稳定的伪随机 0~1：同一个用户看同一篇帖子，刷新多少次顺序都不抖 */
function jitter01(userId, threadId) {
  let hash = (userId * 2654435761 + threadId * 2246822519) >>> 0;
  hash ^= hash >>> 13;
  hash = Math.imul(hash, 1274126177) >>> 0;
  return (hash % 10000) / 10000;
}

/** 个性化推荐条数：在热榜头部候选里按兴趣重排，不必把几百页都算一遍 */
const PERSONALIZE_CANDIDATES = 300;

/**
 * 定制推流：在全局热榜的基础上，按每个账号自己的口味重排。
 *
 *   最终分 = 推流分 × (1 + 0.7×板块兴趣 + 0.6×标签兴趣 + 0.9×关注作者) × (1 ± 5% 随机)
 *
 * - 板块 / 标签兴趣来自这个人近 90 天的点赞、收藏、评论（收藏权重最高）；
 * - 关注的作者发帖直接大幅提权，和「我的主页 - 关注」联动；
 * - 随机项按用户和帖子固定生成，不会每次刷新都跳来跳去，只做轻微打散；
 * - 置顶帖仍然固定在最前面，顺序只在同一组里重排。
 * 没登录的人不传 userId，走全局热榜，和以前一样。
 */
function personalizedRanking(userId, { tag = '' } = {}) {
  const cacheKey = `${userId}|${tag}`;
  const cached = personalizedCache.get(cacheKey);
  if (cached && Date.now() - cached.at < FEED_CACHE_MS) return cached.rows;

  const base = hotRanking({ tag }).slice(0, PERSONALIZE_CANDIDATES);
  if (!base.length) return [];

  const profile = userFeedProfile(userId);
  const ids = base.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(',');
  const tagsOf = new Map();
  for (const row of db
    .prepare(`SELECT thread_id, tag FROM thread_tags WHERE thread_id IN (${placeholders})`)
    .all(...ids)) {
    const list = tagsOf.get(row.thread_id) || [];
    list.push(row.tag);
    tagsOf.set(row.thread_id, list);
  }

  const scored = base.map((row) => {
    const boardAffinity = profile.boards.get(row.board_id) || 0;
    let tagAffinity = 0;
    for (const threadTag of tagsOf.get(row.id) || []) {
      tagAffinity = Math.max(tagAffinity, profile.tags.get(threadTag) || 0);
    }
    const following = profile.following.has(row.author_id) ? 1 : 0;
    const boost = 1 + 0.7 * boardAffinity + 0.6 * tagAffinity + 0.9 * following;
    const score = row.hot_score * boost * (1 + 0.05 * jitter01(userId, row.id));
    return { id: row.id, pinned: row.pinned, hot_score: score };
  });

  scored.sort((a, b) => b.pinned - a.pinned || b.hot_score - a.hot_score || b.id - a.id);
  personalizedCache.set(cacheKey, { at: Date.now(), rows: scored });
  if (personalizedCache.size > 2000) personalizedCache.clear();
  return scored;
}

/**
 * 热榜排名：先按推流评分排序，再对「同一个人」限流（置顶帖不受限），
 * 避免一个作者的新帖子把整张榜刷满。返回按名次排好的 [{ id, pinned, hot_score }]。
 */
function hotRanking({ boardId = null, authorId = null, tag = '' } = {}) {
  const cacheKey = `${boardId || 0}|${authorId || 0}|${tag}`;
  const cached = hotRankingCache.get(cacheKey);
  if (cached && Date.now() - cached.at < HOT_CACHE_MS) return cached.rows;

  const where = ['t.deleted = 0', HOT_WINDOW];
  const params = [];
  if (boardId) {
    where.push('t.board_id = ?');
    params.push(boardId);
  }
  if (authorId) {
    where.push('t.author_id = ?');
    params.push(authorId);
  }
  if (tag) {
    where.push('EXISTS (SELECT 1 FROM thread_tags tt WHERE tt.thread_id = t.id AND tt.tag = ?)');
    params.push(tag);
  }

  const baseSql = `SELECT t.id, t.pinned, t.board_id, t.author_id, t.last_post_at, ${HOT_SCORE} AS hot_score
                     FROM threads t
                    WHERE ${where.join(' AND ')}`;

  // 作者过滤（个人主页）时全是一个人，限流没有意义，直接按分数排
  const rows = authorId
    ? db
        .prepare(
          `SELECT id, pinned, board_id, author_id, hot_score
             FROM (${baseSql})
            ORDER BY pinned DESC, hot_score DESC, id DESC`,
        )
        .all(...params)
    : db
        .prepare(
          `SELECT id, pinned, board_id, author_id, hot_score FROM (
             SELECT id, pinned, board_id, author_id, hot_score,
                    ROW_NUMBER() OVER (
                      PARTITION BY author_id
                      ORDER BY hot_score DESC, last_post_at DESC, id DESC
                    ) AS author_rank
               FROM (${baseSql})
           )
           WHERE author_rank <= 2 OR pinned = 1
           ORDER BY pinned DESC, hot_score DESC, id DESC`,
        )
        .all(...params);

  hotRankingCache.set(cacheKey, { at: Date.now(), rows });
  if (hotRankingCache.size > 120) hotRankingCache.clear();
  return rows;
}

export function listThreads({
  boardId = null,
  authorId = null,
  tag = '',
  sort = 'latest',
  limit = 20,
  offset = 0,
  userId = 0,
}) {
  if (sort === 'hot') {
    // 只有全站列表做个性化：板块页和个人主页的「最热」要保持同一份客观顺序
    const ranked = userId && !boardId && !authorId
      ? personalizedRanking(userId, { tag })
      : hotRanking({ boardId, authorId, tag });
    const pageIds = ranked
      .slice(offset, offset + limit)
      .map((row) => row.id);
    if (!pageIds.length) return [];
    const placeholders = pageIds.map(() => '?').join(',');
    const rows = db.prepare(`${THREAD_SELECT} WHERE t.id IN (${placeholders})`).all(...pageIds);
    const byId = new Map(rows.map((row) => [row.id, row]));
    return pageIds.map((id) => byId.get(id)).filter(Boolean);
  }

  const where = ['t.deleted = 0'];
  const params = [];
  if (boardId) {
    where.push('t.board_id = ?');
    params.push(boardId);
  }
  if (authorId) {
    where.push('t.author_id = ?');
    params.push(authorId);
  }
  if (tag) {
    where.push('EXISTS (SELECT 1 FROM thread_tags tt WHERE tt.thread_id = t.id AND tt.tag = ?)');
    params.push(tag);
  }
  const order = THREAD_ORDER[sort] || THREAD_ORDER.latest;
  const sql = `${THREAD_SELECT}
    WHERE ${where.join(' AND ')}
    ORDER BY ${order}
    LIMIT ? OFFSET ?`;
  return db.prepare(sql).all(...params, limit, offset);
}

export function countThreads({ boardId = null, authorId = null, tag = '', sort = 'latest', userId = 0 } = {}) {
  if (sort === 'hot') {
    return (userId && !boardId && !authorId
      ? personalizedRanking(userId, { tag })
      : hotRanking({ boardId, authorId, tag })
    ).length;
  }

  const where = ['deleted = 0'];
  const params = [];
  if (boardId) {
    where.push('board_id = ?');
    params.push(boardId);
  }
  if (authorId) {
    where.push('author_id = ?');
    params.push(authorId);
  }
  if (tag) {
    where.push('EXISTS (SELECT 1 FROM thread_tags tt WHERE tt.thread_id = threads.id AND tt.tag = ?)');
    params.push(tag);
  }
  return db.prepare(`SELECT COUNT(*) AS n FROM threads WHERE ${where.join(' AND ')}`).get(...params).n;
}

export function getThread(id) {
  return db.prepare(`${THREAD_SELECT} WHERE t.id = ?`).get(id);
}

/**
 * 合集详情页的作品清单：按发布顺序（created_at 正序）给，作者先发的在前，
 * 读者从头往后看就是一个系列的自然顺序；一次最多 300 条，不翻页。
 */
export function listCollectionThreads(collectionId, limit = 300) {
  return db
    .prepare(
      `${THREAD_SELECT}
        WHERE t.collection_id = ? AND t.deleted = 0
        ORDER BY t.created_at ASC, t.id ASC
        LIMIT ?`,
    )
    .all(collectionId, limit);
}

const POST_SELECT = `
  SELECT p.id, p.thread_id, p.author_id, p.floor, p.parent_post_id, p.content, p.deleted, p.edit_count,
         p.created_at, p.updated_at,
         u.username, u.display_name, u.avatar, u.role, u.status,
         u.thread_count AS u_thread_count, u.post_count AS u_post_count,
         u.created_at AS u_created_at,
         (SELECT COUNT(*) FROM post_likes pl WHERE pl.post_id = p.id) AS like_count
    FROM posts p
    LEFT JOIN users u ON u.id = p.author_id`;

/** 顶层楼层（不含楼中楼），被删除的楼层保留占位，避免楼层号跳号 */
export function listPosts(threadId, limit = 20, offset = 0) {
  return db
    .prepare(
      `${POST_SELECT}
        WHERE p.thread_id = ? AND p.parent_post_id IS NULL
        ORDER BY p.floor ASC
        LIMIT ? OFFSET ?`,
    )
    .all(threadId, limit, offset);
}

export function countPosts(threadId) {
  return db
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE thread_id = ? AND parent_post_id IS NULL')
    .get(threadId).n;
}

/** 一次性取出这些父楼层下的所有楼中楼 */
export function listChildPosts(parentIds) {
  if (!parentIds.length) return [];
  const placeholders = parentIds.map(() => '?').join(',');
  return db
    .prepare(
      `${POST_SELECT}
        WHERE p.parent_post_id IN (${placeholders})
        ORDER BY p.id ASC`,
    )
    .all(...parentIds);
}

/** 某条楼层下面的楼中楼数量（列表里显示“查看 N 条回复”） */
export function countChildren(parentId) {
  return db
    .prepare('SELECT COUNT(*) AS n FROM posts WHERE parent_post_id = ? AND deleted = 0')
    .get(parentId).n;
}

/** 当前用户在给定楼层里点过赞的集合 */
export function likedPostIds(userId, postIds) {
  if (!userId || postIds.length === 0) return new Set();
  const placeholders = postIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT post_id FROM post_likes WHERE user_id = ? AND post_id IN (${placeholders})`)
    .all(userId, ...postIds);
  return new Set(rows.map((row) => row.post_id));
}

// ------------------------------------------------------------ 资源帖 / 教程帖评论

const COMMENT_SELECT = `
  SELECT c.id, c.thread_id, c.author_id, c.content, c.deleted, c.created_at, c.updated_at,
         u.username, u.display_name, u.avatar, u.role, u.status,
         u.thread_count AS u_thread_count, u.post_count AS u_post_count,
         u.created_at AS u_created_at,
         (SELECT COUNT(*) FROM comment_likes cl WHERE cl.comment_id = c.id) AS like_count
    FROM thread_comments c
    LEFT JOIN users u ON u.id = c.author_id`;

/**
 * 资源帖 / 教程帖的评论列表：不做楼层号、不做楼中楼，按「最热 + 最新」综合排序。
 *
 * 热度算法（和网页端、启动器端共用同一份顺序，因为排序在服务端算）：
 *   score = (点赞数 + 1) * 48 / (2 + 评论年龄/小时)
 * 刚发出的评论拿满分 24；一小时前发的掉到 16，收到一个赞又能回到 32；
 * 隔天的评论要靠点赞往上爬，老的热评不会被新评论立刻顶没。
 */
export function listComments(threadId, { limit = 20, offset = 0 } = {}) {
  return db
    .prepare(
      `SELECT * FROM (
         ${COMMENT_SELECT}
         WHERE c.thread_id = ? AND c.deleted = 0
       )
       ORDER BY (like_count + 1.0) * 48.0 / (2.0 + ((? - created_at) / 3600.0)) DESC,
                created_at DESC, id DESC
       LIMIT ? OFFSET ?`,
    )
    .all(threadId, Math.floor(Date.now() / 1000), limit, offset);
}

export function countComments(threadId) {
  return db
    .prepare('SELECT COUNT(*) AS n FROM thread_comments WHERE thread_id = ? AND deleted = 0')
    .get(threadId).n;
}

/** 当前用户在给定评论里点过赞的集合 */
export function likedCommentIds(userId, commentIds) {
  if (!userId || commentIds.length === 0) return new Set();
  const placeholders = commentIds.map(() => '?').join(',');
  const rows = db
    .prepare(`SELECT comment_id FROM comment_likes WHERE user_id = ? AND comment_id IN (${placeholders})`)
    .all(userId, ...commentIds);
  return new Set(rows.map((row) => row.comment_id));
}

/** 一条评论（发表后回传给前端用） */
export function getComment(commentId) {
  return db.prepare(`${COMMENT_SELECT} WHERE c.id = ?`).get(commentId);
}

/** 用户收藏的主题 */
export function listBookmarkedThreads(userId, limit = 20, offset = 0) {
  return db
    .prepare(
      `${THREAD_SELECT}
        JOIN bookmarks bm ON bm.thread_id = t.id AND bm.user_id = ?
        WHERE t.deleted = 0
        ORDER BY bm.created_at DESC
        LIMIT ? OFFSET ?`,
    )
    .all(userId, limit, offset);
}

export function countBookmarkedThreads(userId) {
  return db
    .prepare(
      `SELECT COUNT(*) AS n FROM bookmarks bm
         JOIN threads t ON t.id = bm.thread_id
        WHERE bm.user_id = ? AND t.deleted = 0`,
    )
    .get(userId).n;
}

/** 热门标签 */export function popularTags(limit = 12) {
  return db
    .prepare(
      `SELECT tt.tag, COUNT(*) AS n
         FROM thread_tags tt
         JOIN threads t ON t.id = tt.thread_id
        WHERE t.deleted = 0
        GROUP BY tt.tag
        ORDER BY n DESC, tt.tag ASC
        LIMIT ?`,
    )
    .all(limit);
}

/** 用户最近的主题 */
export function listThreadsByAuthor(authorId, limit = 20, offset = 0) {
  return listThreads({ authorId, limit, offset, sort: 'new' });
}

/** 用户最近的回复（带所属主题标题） */
export function listRepliesByAuthor(authorId, limit = 20, offset = 0) {
  return db
    .prepare(
      `SELECT p.id, p.thread_id, p.content, p.created_at, p.deleted,
              t.title AS thread_title, t.deleted AS thread_deleted,
              b.slug AS board_slug, b.name AS board_name
         FROM posts p
         JOIN threads t ON t.id = p.thread_id
         JOIN boards b ON b.id = t.board_id
        WHERE p.author_id = ? AND p.floor > 1 AND p.deleted = 0 AND t.deleted = 0
        ORDER BY p.created_at DESC
        LIMIT ? OFFSET ?`,
    )
    .all(authorId, limit, offset);
}

/** 用户回复总数（与 listRepliesByAuthor 的筛选条件一致） */
export function countRepliesByAuthor(authorId) {
  return db
    .prepare(
      `SELECT COUNT(*) AS n
         FROM posts p
         JOIN threads t ON t.id = p.thread_id
        WHERE p.author_id = ? AND p.floor > 1 AND p.deleted = 0 AND t.deleted = 0`,
    )
    .get(authorId).n;
}

/** 首页 / 侧栏用的站点统计 */
export function siteStats() {
  const row = db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM users) AS users,
         (SELECT COUNT(*) FROM threads WHERE deleted = 0) AS threads,
         (SELECT COUNT(*) FROM posts WHERE deleted = 0) AS posts,
         (SELECT COUNT(*) FROM users WHERE last_seen_at > ?) AS online,
         (SELECT COUNT(*) FROM users WHERE created_at > ?) AS new_users,
         (SELECT MAX(id) FROM users) AS newest_id`,
    )
    .get(Math.floor(Date.now() / 1000) - 900, Math.floor(Date.now() / 1000) - 86400);
  const newest = row.newest_id
    ? db.prepare('SELECT id, username, display_name, avatar, created_at FROM users WHERE id = ?').get(row.newest_id)
    : null;
  return {
    users: row.users,
    threads: row.threads,
    posts: row.posts,
    online: row.online,
    new_users: row.new_users,
    newest_user: newest
      ? {
          id: newest.id,
          username: newest.username,
          display_name: newest.display_name || newest.username,
          avatar: newest.avatar || '',
          created_at: newest.created_at,
        }
      : null,
  };
}
