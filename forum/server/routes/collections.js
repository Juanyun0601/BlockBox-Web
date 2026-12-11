/**
 * 作品合集（Collection）：作者把同一系列的作品归到一个合集里，一个作品最多属于一个合集。
 *
 * - 合集属于创建者本人，只有本人（或管理员）能改标题 / 简介 / 封面、能删；
 * - 删合集是软删：合集从各处消失，合集下的作品退回「不属于任何合集」，作品本身不受影响；
 * - 详情接口公开：网页帖子页、启动器作品页都靠它列出「同系列的其他作品」，
 *   按发布顺序给（作者先发的在前），一次最多 300 条，客户端不用翻页。
 */
import { db, now, transaction } from '../db.js';
import { badRequest, forbidden, notFound } from '../lib/http.js';
import { isAdminRole, requireUser } from '../lib/auth.js';
import { enforce } from '../lib/rate-limit.js';
import { text } from '../lib/validate.js';
import { authorOut, collectionOut, threadOut } from '../lib/serialize.js';
import {
  COLLECTION_SUMMARY_MAX,
  COLLECTION_TITLE_MAX,
  COLLECTION_TITLE_MIN,
  collectionByTitle,
  collectionRow,
  createCollection,
} from '../lib/collections.js';
import { listCollectionThreads } from '../lib/queries.js';

/** 合集详情最多带多少个作品：整条系列一次给全，和约定文件一致 */
const COLLECTION_THREAD_LIMIT = 300;
/** 「我的合集」最多列多少个（每人最多建 50 个，这里留一倍余量，正常到不了） */
const MINE_LIMIT = 100;

/** 合集行 + 作者信息：详情接口要画「谁的合集」，列表接口的 collectionOut 会忽略多余字段 */
const COLLECTION_SELECT = `
  SELECT c.id, c.user_id, c.title, c.summary, c.cover, c.cover_thumb, c.deleted,
         c.created_at, c.updated_at,
         (SELECT COUNT(*) FROM threads t WHERE t.collection_id = c.id AND t.deleted = 0) AS thread_count,
         u.id AS author_id, u.username AS author_username,
         u.display_name AS author_display_name, u.avatar AS author_avatar
    FROM collections c
    JOIN users u ON u.id = c.user_id`;

/** 取一条未软删的合集；不存在和已删除都按不存在处理（删除后链接直接 404） */
function liveCollection(collectionId) {
  if (!Number.isInteger(collectionId) || collectionId <= 0) return null;
  return db.prepare(`${COLLECTION_SELECT} WHERE c.id = ? AND c.deleted = 0`).get(collectionId);
}

/** 作者本人或管理员才能改 / 删，其余人当作没权限（不是自己的合集也不用告诉他存不存在） */
function requireCollectionOwner(collectionId, user) {
  const row = liveCollection(collectionId);
  if (!row) throw notFound('合集不存在或已被删除', 'collection_not_found');
  if (row.user_id !== user.id && !isAdminRole(user.role)) {
    throw forbidden('只能管理自己的合集', 'collection_forbidden');
  }
  return row;
}

/**
 * 封面：和帖子封面完全同一口径 —— 必须是本人用图床传的 img 记录（未删除）。
 * 传 0 / 空表示清掉封面；只存站内路径，列表里用 cover_thumb。
 */
function coverFromUploadId(raw, userId) {
  if (raw === undefined || raw === null || raw === '' || raw === 0) return null;
  const uploadId = Number(raw);
  if (!Number.isInteger(uploadId) || uploadId <= 0) throw badRequest('封面记录不正确');
  const upload = db.prepare('SELECT * FROM uploads WHERE id = ? AND user_id = ?').get(uploadId, userId);
  if (!upload || upload.deleted) throw notFound('封面图片不存在，请重新上传');
  if (upload.kind !== 'img') throw badRequest('封面只能用图片上传接口传的图片', 'cover_not_image');
  return { url: upload.url, thumb: upload.thumb || '' };
}

export default function register(router) {
  // ---------------- 我的合集 ----------------
  // 注册在 /api/collections/:id 之前：路由表按注册顺序匹配，否则 mine 会被当成 id。

  router.get('/api/collections/mine', async (ctx) => {
    const user = requireUser(ctx.user);
    const rows = db
      .prepare(
        `${COLLECTION_SELECT}
          WHERE c.user_id = ? AND c.deleted = 0
          ORDER BY c.updated_at DESC, c.id DESC
          LIMIT ?`,
      )
      .all(user.id, MINE_LIMIT);
    return { collections: rows.map(collectionOut) };
  });

  // ---------------- 新建合集 ----------------

  router.post('/api/collections', async (ctx) => {
    const user = requireUser(ctx.user);
    // 合集不是高频操作：一小时建 10 个已经够用，再多基本是脚本
    enforce(`collection:${user.id}`, 10, 60 * 60 * 1000, '创建合集太频繁');

    const body = await ctx.json();
    const title = text(body.title, {
      field: '合集标题',
      min: COLLECTION_TITLE_MIN,
      max: COLLECTION_TITLE_MAX,
    });
    const summary = text(body.summary, {
      field: '合集简介',
      max: COLLECTION_SUMMARY_MAX,
      optional: true,
    });
    // 同名判断只看未删除的合集：删掉的那个名字可以再拿出来用
    if (collectionByTitle(user.id, title)) {
      throw badRequest('已有同名合集', 'collection_title_taken');
    }
    // 每人最多 50 个，上限统一在 createCollection 里兜（发帖时自动新建也走同一条）
    const created = createCollection(user.id, { title, summary });
    return { collection: collectionOut(created) };
  });

  // ---------------- 改合集 ----------------

  router.patch('/api/collections/:id', async (ctx) => {
    const user = requireUser(ctx.user);
    const row = requireCollectionOwner(Number(ctx.params.id), user);
    const body = await ctx.json();
    const timestamp = now();

    const title =
      body.title === undefined
        ? row.title
        : text(body.title, { field: '合集标题', min: COLLECTION_TITLE_MIN, max: COLLECTION_TITLE_MAX });
    // 改标题也要查重，按合集主人的名下查（管理员代改时也一样）
    if (title !== row.title && collectionByTitle(row.user_id, title, row.id)) {
      throw badRequest('已有同名合集', 'collection_title_taken');
    }
    const summary =
      body.summary === undefined
        ? row.summary || ''
        : text(body.summary, { field: '合集简介', max: COLLECTION_SUMMARY_MAX, optional: true });

    // 封面：换一张或清掉（0 / 空）；不带这个字段就不动
    let cover = row.cover || '';
    let coverThumb = row.cover_thumb || '';
    if (body.cover_upload_id !== undefined) {
      const next = coverFromUploadId(body.cover_upload_id, user.id);
      cover = next ? next.url : '';
      coverThumb = next ? next.thumb : '';
    }

    db.prepare(
      `UPDATE collections SET title = ?, summary = ?, cover = ?, cover_thumb = ?, updated_at = ?
        WHERE id = ?`,
    ).run(title, summary, cover, coverThumb, timestamp, row.id);

    return { collection: collectionOut(collectionRow(row.id)) };
  });

  // ---------------- 删合集 ----------------
  // 软删合集 + 把作品移出：作品一条都不删，作者的作品还在创作中心和板块列表里，
  // 只是不再属于任何合集（collection_id 清 0）。两个 UPDATE 放一个事务里，
  // 不会出现「合集没了但作品还挂着一个不存在的 id」的中间态。

  router.delete('/api/collections/:id', async (ctx) => {
    const user = requireUser(ctx.user);
    const row = requireCollectionOwner(Number(ctx.params.id), user);
    const timestamp = now();

    transaction(() => {
      db.prepare('UPDATE collections SET deleted = 1, updated_at = ? WHERE id = ?').run(timestamp, row.id);
      db.prepare('UPDATE threads SET collection_id = 0 WHERE collection_id = ?').run(row.id);
    });

    return { ok: true };
  });

  // ---------------- 合集详情（公开） ----------------

  router.get('/api/collections/:id', async (ctx) => {
    const row = liveCollection(Number(ctx.params.id));
    if (!row) throw notFound('合集不存在或已被删除', 'collection_not_found');
    return {
      collection: { ...collectionOut(row), author: authorOut(row, 'author_') },
      // 作品用和列表接口同一份 threadOut，网页 / 启动器画卡片不用另写一套
      threads: listCollectionThreads(row.id, COLLECTION_THREAD_LIMIT).map((thread) => threadOut(thread)),
    };
  });
}
