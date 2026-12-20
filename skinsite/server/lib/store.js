import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { db, now, offlineUuid, textureUrl } from '../db.js';
import { badRequest, forbidden, notFound } from './http.js';

const HASH_RE = /^[a-f0-9]{64}$/;

export function textureJson(row, { liked = false, favorited = false, comments = 0, owner = null } = {}) {
  if (!row) return null;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name || '',
    model: row.model,
    public: !!row.public,
    likes: row.likes || 0,
    downloads: row.downloads || 0,
    comments: comments || 0,
    created_at: row.created_at,
    url: `/textures/${row.file}`,
    hash: row.hash,
    liked: !!liked,
    favorited: !!favorited,
    owner: owner || undefined,
  };
}

export function getTexture(id) {
  return db.prepare('SELECT * FROM skin_textures WHERE id = ?').get(Number(id) || 0);
}

export function isLiked(textureId, userId) {
  if (!userId) return false;
  return !!db.prepare('SELECT 1 FROM skin_likes WHERE texture_id = ? AND user_id = ?').get(textureId, userId);
}

/** 用户衣柜（不含别人公开皮肤的副本） */
export function myTextures(userId, kind = '') {
  const sql = kind
    ? 'SELECT * FROM skin_textures WHERE user_id = ? AND kind = ? ORDER BY created_at DESC'
    : 'SELECT * FROM skin_textures WHERE user_id = ? ORDER BY created_at DESC';
  const rows = kind ? db.prepare(sql).all(userId, kind) : db.prepare(sql).all(userId);
  return rows.map((row) => textureJson(row, { liked: isLiked(row.id, userId) }));
}

const OWNER_JOIN = `
  LEFT JOIN users u ON u.id = t.user_id
  LEFT JOIN skin_profiles p ON p.user_id = t.user_id`;

function ownerOf(row) {
  if (!row.owner_username) return null;
  return {
    id: row.user_id,
    username: row.owner_username,
    display_name: row.owner_display_name || row.owner_username,
    avatar: row.owner_avatar || '',
    player_name: row.owner_player_name || '',
  };
}

function rowWithOwner(row) {
  const data = textureJson(row, { liked: false, owner: ownerOf(row) });
  data.liked = row.liked ? true : false;
  return data;
}

/** 公开皮肤库：可按关键字 / 模型 / 分类筛选，按最新 / 最热 / 下载量排序 */
export function listLibrary({ kind = 'skin', sort = 'new', q = '', model = '', page = 1, pageSize = 24 } = {}) {
  const where = ['t.public = 1'];
  const params = [];
  if (kind === 'skin' || kind === 'cape') {
    where.push('t.kind = ?');
    params.push(kind);
  }
  if (model === 'classic' || model === 'slim') {
    where.push("t.model = ?");
    params.push(model);
  }
  const keyword = String(q || '').trim().slice(0, 40);
  if (keyword) {
    where.push("(t.name LIKE ? OR u.username LIKE ? OR u.display_name LIKE ? OR p.player_name LIKE ?)");
    const like = `%${keyword.replace(/[%_]/g, '')}%`;
    params.push(like, like, like, like);
  }

  const total = db
    .prepare(`SELECT COUNT(*) AS n FROM skin_textures t ${OWNER_JOIN} WHERE ${where.join(' AND ')}`)
    .get(...params).n;
  const order =
    sort === 'hot'
      ? 'ORDER BY (t.likes * 4 + t.downloads) DESC, t.created_at DESC'
      : sort === 'downloads'
        ? 'ORDER BY t.downloads DESC, t.created_at DESC'
        : 'ORDER BY t.created_at DESC';
  const size = Math.min(48, Math.max(6, Number(pageSize) || 24));

  // 「随机」不翻页：每次返回一批新的，首页「换一批」用
  if (sort === 'random') {
    const rows = db
      .prepare(
        `SELECT t.*, u.username AS owner_username, u.display_name AS owner_display_name,
                u.avatar AS owner_avatar, p.player_name AS owner_player_name
           FROM skin_textures t ${OWNER_JOIN}
          WHERE ${where.join(' AND ')}
          ORDER BY RANDOM()
          LIMIT ?`,
      )
      .all(...params, size);
    return { items: rows.map(rowWithOwner), total, page: 1, pages: 1, page_size: size };
  }

  const pages = Math.max(1, Math.ceil(total / size));
  const current = Math.min(pages, Math.max(1, Number(page) || 1));
  const rows = db
    .prepare(
      `SELECT t.*, u.username AS owner_username, u.display_name AS owner_display_name,
              u.avatar AS owner_avatar, p.player_name AS owner_player_name
         FROM skin_textures t ${OWNER_JOIN}
        WHERE ${where.join(' AND ')}
        ${order}
        LIMIT ? OFFSET ?`,
    )
    .all(...params, size, (current - 1) * size);

  return {
    items: rows.map(rowWithOwner),
    total,
    page: current,
    pages,
    page_size: size,
  };
}

/** 首页推荐：优先高赞公开皮肤，数量不足时用最新补 */
export function featuredTextures(limit = 8) {
  const rows = db
    .prepare(
      `SELECT t.*, u.username AS owner_username, u.display_name AS owner_display_name,
              u.avatar AS owner_avatar, p.player_name AS owner_player_name
         FROM skin_textures t ${OWNER_JOIN}
        WHERE t.public = 1 AND t.kind = 'skin'
        ORDER BY (t.likes * 4 + t.downloads) DESC, t.created_at DESC
        LIMIT ?`,
    )
    .all(limit);
  return rows.map(rowWithOwner);
}

export function siteStats() {
  const one = (sql, ...args) => db.prepare(sql).get(...args)?.n || 0;
  return {
    players: one('SELECT COUNT(*) AS n FROM skin_profiles'),
    skins: one("SELECT COUNT(*) AS n FROM skin_textures WHERE kind = 'skin'"),
    capes: one("SELECT COUNT(*) AS n FROM skin_textures WHERE kind = 'cape'"),
    public_skins: one("SELECT COUNT(*) AS n FROM skin_textures WHERE public = 1 AND kind = 'skin'"),
    likes: one('SELECT COALESCE(SUM(likes), 0) AS n FROM skin_textures'),
    downloads: one('SELECT COALESCE(SUM(downloads), 0) AS n FROM skin_textures'),
  };
}

/**
 * 保存一张皮肤 / 披风：按文件内容的 sha256 做去重，
 * 同一个账号重复上传同一张图会直接更新原来的那条记录，不会堆一堆重复皮肤。
 */
export function saveTexture(userId, buffer, { kind, model = 'classic', name = '', isPublic = false }) {
  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  if (!HASH_RE.test(hash)) throw badRequest('皮肤文件校验失败');
  const file = `${hash}.png`;
  const target = path.join(config.skinDir, file);
  if (!fs.existsSync(target)) {
    fs.writeFileSync(target, buffer);
  }

  const existing = db
    .prepare('SELECT * FROM skin_textures WHERE user_id = ? AND kind = ? AND hash = ?')
    .get(userId, kind, hash);
  if (existing) {
    // 重复上传同一张图：只会在「明确要公开」时改成公开，不会把已公开的悄悄变回私密
    db.prepare('UPDATE skin_textures SET name = ?, public = ?, model = ? WHERE id = ?').run(
      String(name || existing.name || '').slice(0, 40),
      isPublic ? 1 : existing.public,
      kind === 'skin' ? (model === 'slim' ? 'slim' : 'classic') : 'classic',
      existing.id,
    );
    return getTexture(existing.id);
  }

  const result = db
    .prepare(
      `INSERT INTO skin_textures (user_id, kind, name, hash, file, model, public, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      userId,
      kind,
      String(name || '').slice(0, 40),
      hash,
      file,
      kind === 'skin' ? (model === 'slim' ? 'slim' : 'classic') : 'classic',
      isPublic ? 1 : 0,
      now(),
    );
  return getTexture(Number(result.lastInsertRowid));
}

/** 把公开皮肤「复制」进自己的衣柜：文件按哈希共用，只多一条归属记录 */
export function copyTextureToWardrobe(userId, source) {
  if (source.user_id === userId) return source;
  const existing = db
    .prepare('SELECT * FROM skin_textures WHERE user_id = ? AND kind = ? AND hash = ?')
    .get(userId, source.kind, source.hash);
  if (existing) return existing;
  const result = db
    .prepare(
      `INSERT INTO skin_textures (user_id, kind, name, hash, file, model, public, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    )
    .run(userId, source.kind, source.name || '', source.hash, source.file, source.model, now());
  return getTexture(Number(result.lastInsertRowid));
}

export function applyTexture(user, texture) {
  if (!texture) throw notFound('皮肤不存在');
  if (texture.kind === 'skin') {
    db.prepare('UPDATE skin_profiles SET skin_id = ?, model = ?, updated_at = ? WHERE user_id = ?').run(
      texture.id,
      texture.model,
      now(),
      user.id,
    );
  } else {
    db.prepare('UPDATE skin_profiles SET cape_id = ?, updated_at = ? WHERE user_id = ?').run(
      texture.id,
      now(),
      user.id,
    );
  }
  recordHistory(user.id, texture);
}

export function clearApplied(userId, texture) {
  if (texture.kind === 'skin') {
    db.prepare('UPDATE skin_profiles SET skin_id = 0, updated_at = ? WHERE user_id = ? AND skin_id = ?').run(
      now(),
      userId,
      texture.id,
    );
  } else {
    db.prepare('UPDATE skin_profiles SET cape_id = 0, updated_at = ? WHERE user_id = ? AND cape_id = ?').run(
      now(),
      userId,
      texture.id,
    );
  }
}

export function deleteTexture(user, texture) {
  if (!texture) throw notFound('皮肤不存在');
  if (texture.user_id !== user.id && !['admin', 'moderator'].includes(user.role)) {
    throw forbidden('不能删除别人的皮肤');
  }
  clearApplied(texture.user_id, texture);
  db.prepare('DELETE FROM skin_likes WHERE texture_id = ?').run(texture.id);
  db.prepare('DELETE FROM skin_favorites WHERE texture_id = ?').run(texture.id);
  db.prepare('DELETE FROM skin_comments WHERE texture_id = ?').run(texture.id);
  db.prepare('DELETE FROM skin_history WHERE texture_id = ?').run(texture.id);
  db.prepare('DELETE FROM skin_reports WHERE texture_id = ?').run(texture.id);
  db.prepare('DELETE FROM skin_textures WHERE id = ?').run(texture.id);

  // 没有其他记录再引用这个文件时才真正删盘
  const stillUsed = db.prepare('SELECT 1 FROM skin_textures WHERE hash = ? LIMIT 1').get(texture.hash);
  if (!stillUsed) {
    try {
      fs.unlinkSync(path.join(config.skinDir, texture.file));
    } catch {
      /* 文件已经不在了就算了 */
    }
  }
}

export function toggleLike(userId, texture) {
  const liked = isLiked(texture.id, userId);
  if (liked) {
    db.prepare('DELETE FROM skin_likes WHERE texture_id = ? AND user_id = ?').run(texture.id, userId);
    db.prepare('UPDATE skin_textures SET likes = MAX(0, likes - 1) WHERE id = ?').run(texture.id);
  } else {
    db.prepare('INSERT INTO skin_likes (texture_id, user_id, created_at) VALUES (?, ?, ?)').run(
      texture.id,
      userId,
      now(),
    );
    db.prepare('UPDATE skin_textures SET likes = likes + 1 WHERE id = ?').run(texture.id);
  }
  const row = getTexture(texture.id);
  return { liked: !liked, likes: row.likes };
}

export function markDownload(textureId) {
  db.prepare('UPDATE skin_textures SET downloads = downloads + 1 WHERE id = ?').run(textureId);
}

/** 给前端 / Yggdrasil 用的档案：带当前皮肤、披风、数量 */
export function profileJson(profile, user) {
  if (!profile) return null;
  const skin = profile.skin_id ? getTexture(profile.skin_id) : null;
  const cape = profile.cape_id ? getTexture(profile.cape_id) : null;
  const counts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN kind = 'skin' THEN 1 ELSE 0 END) AS skins,
         SUM(CASE WHEN kind = 'cape' THEN 1 ELSE 0 END) AS capes
       FROM skin_textures WHERE user_id = ?`,
    )
    .get(profile.user_id) || { skins: 0, capes: 0 };
  return {
    user_id: profile.user_id,
    player_name: profile.player_name,
    player_uuid: profile.player_uuid,
    model: profile.model,
    about: profile.about || '',
    // 玩家名还没由本人确认（第一次进皮肤站要提示起名）
    needs_name: !profile.name_set,
    created_at: profile.created_at,
    updated_at: profile.updated_at,
    skin: skin ? textureJson(skin) : null,
    cape: cape ? textureJson(cape) : null,
    count: { skins: counts.skins || 0, capes: counts.capes || 0 },
    user: user || undefined,
  };
}

/** 公开玩家资料：只返回公开皮肤与当前穿着的皮肤 */
export function publicProfile(name) {
  const profile = db
    .prepare('SELECT * FROM skin_profiles WHERE player_name = ? COLLATE NOCASE')
    .get(String(name || ''));
  if (!profile) return null;
  const user = db
    .prepare('SELECT id, username, display_name, avatar, role, created_at FROM users WHERE id = ?')
    .get(profile.user_id);
  const data = profileJson(profile, user);
  const rows = db
    .prepare(
      `SELECT * FROM skin_textures
        WHERE user_id = ? AND public = 1
        ORDER BY created_at DESC LIMIT 60`,
    )
    .all(profile.user_id);
  const owner = user
    ? {
        id: user.id,
        username: user.username,
        display_name: user.display_name || user.username,
        avatar: user.avatar || '',
        player_name: profile.player_name,
      }
    : null;
  data.textures = rows
    .filter((row) => row.kind === 'skin')
    .map((row) => textureJson(row, { owner }));
  data.capes = rows.filter((row) => row.kind === 'cape').map((row) => textureJson(row, { owner }));
  return data;
}

/** Yggdrasil 需要的最小资料：玩家名、UUID、皮肤、披风 */
export function yggdrasilProfile(profile) {
  const skin = profile.skin_id ? getTexture(profile.skin_id) : null;
  const cape = profile.cape_id ? getTexture(profile.cape_id) : null;
  return {
    id: profile.player_uuid.replace(/-/g, ''),
    name: profile.player_name,
    model: profile.model,
    skin: skin ? { url: textureUrl(skin.file), model: skin.model } : null,
    cape: cape ? { url: textureUrl(cape.file) } : null,
    user_id: profile.user_id,
    created_at: profile.created_at,
  };
}

/** 只保留公开皮肤，给「他人主页」用 */
export function publicTexturesOf(userId) {
  return db
    .prepare("SELECT * FROM skin_textures WHERE user_id = ? AND public = 1 AND kind = 'skin' ORDER BY created_at DESC")
    .all(userId)
    .map((row) => textureJson(row));
}

export function uuidOf(name) {
  return offlineUuid(name);
}

// ---------------------------------------------------------------- 收藏

export function isFavorited(textureId, userId) {
  if (!userId) return false;
  return !!db
    .prepare('SELECT 1 FROM skin_favorites WHERE texture_id = ? AND user_id = ?')
    .get(textureId, userId);
}

export function toggleFavorite(userId, texture) {
  const favorited = isFavorited(texture.id, userId);
  if (favorited) {
    db.prepare('DELETE FROM skin_favorites WHERE texture_id = ? AND user_id = ?').run(texture.id, userId);
  } else {
    db.prepare('INSERT INTO skin_favorites (texture_id, user_id, created_at) VALUES (?, ?, ?)').run(
      texture.id,
      userId,
      now(),
    );
  }
  return { favorited: !favorited };
}

export function favoriteCount(textureId) {
  return db.prepare('SELECT COUNT(*) AS n FROM skin_favorites WHERE texture_id = ?').get(textureId).n;
}

/** 我的收藏：只展示仍然公开的皮肤，取消公开后自动从收藏夹消失 */
export function favoritesForUser(userId) {
  const rows = db
    .prepare(
      `SELECT t.*, u.username AS owner_username, u.display_name AS owner_display_name,
              u.avatar AS owner_avatar, p.player_name AS owner_player_name
         FROM skin_favorites f
         JOIN skin_textures t ON t.id = f.texture_id
         ${OWNER_JOIN}
        WHERE f.user_id = ? AND t.public = 1
        ORDER BY f.created_at DESC`,
    )
    .all(userId);
  return rows.map((row) => {
    const data = rowWithOwner(row);
    data.favorited = true;
    return data;
  });
}

// ---------------------------------------------------------------- 最近使用

export function recordHistory(userId, texture) {
  db.prepare('INSERT INTO skin_history (user_id, texture_id, kind, created_at) VALUES (?, ?, ?, ?)').run(
    userId,
    texture.id,
    texture.kind,
    now(),
  );
  // 每个账号只留最近 300 条，避免历史表无限增长
  db.prepare(
    `DELETE FROM skin_history
      WHERE user_id = ?
        AND id NOT IN (SELECT id FROM skin_history WHERE user_id = ? ORDER BY id DESC LIMIT 300)`,
  ).run(userId, userId);
}

export function historyForUser(userId, limit = 30) {
  const rows = db
    .prepare(
      `SELECT t.*, MAX(h.created_at) AS used_at,
              u.username AS owner_username, u.display_name AS owner_display_name,
              u.avatar AS owner_avatar, p.player_name AS owner_player_name
         FROM skin_history h
         JOIN skin_textures t ON t.id = h.texture_id
         ${OWNER_JOIN}
        WHERE h.user_id = ?
        GROUP BY t.id
        ORDER BY used_at DESC
        LIMIT ?`,
    )
    .all(userId, Math.min(100, Math.max(1, Number(limit) || 30)));
  return rows.map((row) => {
    const data = rowWithOwner(row);
    data.used_at = row.used_at;
    return data;
  });
}

// ---------------------------------------------------------------- 评论

export function commentCount(textureId) {
  return db.prepare('SELECT COUNT(*) AS n FROM skin_comments WHERE texture_id = ?').get(textureId).n;
}

export function listComments(textureId, limit = 200) {
  const rows = db
    .prepare(
      `SELECT c.id, c.texture_id, c.user_id, c.content, c.created_at,
              u.username, u.display_name, u.avatar, u.role,
              p.player_name
         FROM skin_comments c
         JOIN users u ON u.id = c.user_id
         LEFT JOIN skin_profiles p ON p.user_id = c.user_id
        WHERE c.texture_id = ?
        ORDER BY c.id ASC
        LIMIT ?`,
    )
    .all(textureId, Math.min(500, Math.max(1, Number(limit) || 200)));
  return rows.map((row) => ({
    id: row.id,
    content: row.content,
    created_at: row.created_at,
    user: {
      id: row.user_id,
      username: row.username,
      display_name: row.display_name || row.username,
      avatar: row.avatar || '',
      role: row.role,
      player_name: row.player_name || '',
    },
  }));
}

export function addComment(textureId, userId, content) {
  const result = db
    .prepare('INSERT INTO skin_comments (texture_id, user_id, content, created_at) VALUES (?, ?, ?, ?)')
    .run(textureId, userId, content, now());
  return Number(result.lastInsertRowid);
}

export function getComment(id) {
  return db.prepare('SELECT * FROM skin_comments WHERE id = ?').get(Number(id) || 0);
}

export function removeComment(id) {
  db.prepare('DELETE FROM skin_comments WHERE id = ?').run(id);
}

// ---------------------------------------------------------------- 举报

export function openReportExists(textureId, userId) {
  return !!db
    .prepare("SELECT 1 FROM skin_reports WHERE texture_id = ? AND user_id = ? AND status = 'open'")
    .get(textureId, userId);
}

export function createReport(textureId, userId, reason, detail) {
  const result = db
    .prepare(
      'INSERT INTO skin_reports (texture_id, user_id, reason, detail, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(textureId, userId, reason, detail, now());
  return Number(result.lastInsertRowid);
}

export function getReport(id) {
  return db.prepare('SELECT * FROM skin_reports WHERE id = ?').get(Number(id) || 0);
}

export function resolveReport(id, adminUserId) {
  db.prepare("UPDATE skin_reports SET status = 'handled', handled_at = ?, handled_by = ? WHERE id = ?").run(
    now(),
    adminUserId,
    id,
  );
}

export function listReports(status = 'open') {
  const where = status === 'all' ? '1 = 1' : 'r.status = ?';
  const params = status === 'all' ? [] : [status];
  return db
    .prepare(
      `SELECT r.*, t.name AS texture_name, t.kind AS texture_kind, t.file AS texture_file,
              t.model AS texture_model, t.public AS texture_public, t.user_id AS owner_id,
              u.username AS reporter_username, u.display_name AS reporter_display_name,
              u.avatar AS reporter_avatar,
              ou.username AS owner_username, ou.display_name AS owner_display_name,
              op.player_name AS owner_player_name
         FROM skin_reports r
         LEFT JOIN skin_textures t ON t.id = r.texture_id
         LEFT JOIN users u ON u.id = r.user_id
         LEFT JOIN users ou ON ou.id = t.user_id
         LEFT JOIN skin_profiles op ON op.user_id = t.user_id
        WHERE ${where}
        ORDER BY r.id DESC
        LIMIT 200`,
    )
    .all(...params);
}

export function relatedByOwner(ownerId, excludeId, kind = 'skin', limit = 4) {
  const rows = db
    .prepare(
      `SELECT t.*, u.username AS owner_username, u.display_name AS owner_display_name,
              u.avatar AS owner_avatar, p.player_name AS owner_player_name
         FROM skin_textures t ${OWNER_JOIN}
        WHERE t.user_id = ? AND t.public = 1 AND t.id <> ? AND t.kind = ?
        ORDER BY (t.likes * 4 + t.downloads) DESC, t.created_at DESC
        LIMIT ?`,
    )
    .all(ownerId, excludeId, kind, limit);
  return rows.map(rowWithOwner);
}
