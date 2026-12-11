/**
 * 作品合集：作者把同一系列的作品（插件、投影、模组、教程…）归到一个合集里，
 * 一个作品最多属于一个合集。
 *
 * 取数、数量上限、同名判断、发帖时「挂哪个合集」这些规则，合集接口和发帖 / 改帖接口
 * 都要用到，写在这里只维护一份；routes/collections.js 只负责「谁有权限改」。
 */
import { db, now } from '../db.js';
import { badRequest, notFound } from './http.js';
import { text } from './validate.js';

/** 每人最多留几个合集（软删的不占名额，删掉一个就能再建一个） */
export const MAX_COLLECTIONS_PER_USER = 50;
export const COLLECTION_TITLE_MIN = 2;
export const COLLECTION_TITLE_MAX = 30;
export const COLLECTION_SUMMARY_MAX = 200;

/**
 * 合集行 + 作品数（列名对齐 serialize.collectionOut 与 authorOut）。
 * thread_count 现算：只数未删除的作品，作者删掉一个作品，合集卡片上的数字立刻跟着变。
 */
const COLLECTION_COLUMNS = `
  c.id, c.user_id, c.title, c.summary, c.cover, c.cover_thumb, c.deleted,
  c.created_at, c.updated_at,
  (SELECT COUNT(*) FROM threads t WHERE t.collection_id = c.id AND t.deleted = 0) AS thread_count`;

/** 按 id 取一条未软删的合集；不存在 / 已删除都返回 null */
export function collectionRow(collectionId) {
  if (!Number.isInteger(collectionId) || collectionId <= 0) return null;
  return db
    .prepare(`SELECT ${COLLECTION_COLUMNS} FROM collections c WHERE c.id = ? AND c.deleted = 0`)
    .get(collectionId);
}

/** 本人未删除的合集：不是本人的一律当不存在，别让人往别人的合集里塞作品 */
export function ownedCollection(collectionId, ownerId) {
  const row = collectionRow(collectionId);
  return row && row.user_id === ownerId ? row : null;
}

/**
 * 同一人名下的同名合集（大小写不敏感）。
 * 中文没有大小写，这条主要拦 Hello / hello 这种英文系列名，免得建出两个看着一样的合集。
 * exceptId 用于改标题时排除自己。
 */
export function collectionByTitle(ownerId, title, exceptId = 0) {
  return db
    .prepare(
      `SELECT ${COLLECTION_COLUMNS} FROM collections c
        WHERE c.user_id = ? AND c.deleted = 0 AND c.title = ? COLLATE NOCASE AND c.id <> ?
        ORDER BY c.id LIMIT 1`,
    )
    .get(ownerId, title, exceptId);
}

/** 是否已经建满：数量上限在这里统一兜底，接口和发帖自动新建都走它 */
export function collectionLimitReached(ownerId) {
  const count = db
    .prepare('SELECT COUNT(*) AS n FROM collections WHERE user_id = ? AND deleted = 0')
    .get(ownerId).n;
  return count >= MAX_COLLECTIONS_PER_USER;
}

/** 建一个合集（标题由调用方按约定校验过），返回建好的整行 */
export function createCollection(ownerId, { title, summary = '' }, timestamp = now()) {
  if (collectionLimitReached(ownerId)) throw badRequest('合集太多了', 'collection_limit');
  const result = db
    .prepare(
      `INSERT INTO collections (user_id, title, summary, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(ownerId, title, summary, timestamp, timestamp);
  return collectionRow(Number(result.lastInsertRowid));
}

/**
 * 作品进出合集时把合集的 updated_at 往前推：
 * 「我的合集」按最近有动静排序，刚加过作品的合集自动浮到前面。
 */
export function touchCollection(collectionId, timestamp = now()) {
  if (!collectionId) return;
  db.prepare('UPDATE collections SET updated_at = ? WHERE id = ?').run(timestamp, collectionId);
}

/**
 * 发帖 / 改帖请求体里的 collection_id / collection_title → 最终写进 threads 的合集 id。
 *
 * - 两个都给时以 collection_id 为准（发布页选了已有合集又顺手填了名字，按选的走）；
 * - collection_id = 0 表示不挂合集 / 移出合集；
 * - 只给 collection_title 时「同名复用，没有才新建」：同一系列反复发布不会攒出一堆
 *   同名合集，作者在合集页里看到的始终是同一条系列；
 * - 返回 null 表示请求体根本没提合集（改帖时保持原样）。
 *
 * ownerId 是「作品作者」而不是操作者：管理员代改别人的帖子时，合集也得是那位作者自己的，
 * 否则合集页里会混进别人的作品。
 */
export function resolveThreadCollection(body, ownerId, timestamp = now()) {
  const rawId = body.collection_id;
  if (rawId !== undefined && rawId !== null && rawId !== '') {
    const id = Number(rawId);
    if (!Number.isInteger(id) || id < 0) throw badRequest('合集参数不正确', 'collection_invalid');
    if (id === 0) return 0;
    const row = ownedCollection(id, ownerId);
    if (!row) throw notFound('合集不存在或已被删除', 'collection_not_found');
    return row.id;
  }

  const rawTitle = body.collection_title;
  if (rawTitle === undefined || rawTitle === null || rawTitle === '') return null;
  const title = text(rawTitle, {
    field: '合集标题',
    min: COLLECTION_TITLE_MIN,
    max: COLLECTION_TITLE_MAX,
  });
  const existing = collectionByTitle(ownerId, title);
  return existing ? existing.id : createCollection(ownerId, { title }, timestamp).id;
}
