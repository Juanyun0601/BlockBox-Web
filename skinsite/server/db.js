import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { config } from './config.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
fs.mkdirSync(config.dataDir, { recursive: true });
fs.mkdirSync(config.skinDir, { recursive: true });

/** 打开论坛同一个数据库：账号、会话都从这张表里读，实现「论坛登录即皮肤站登录」 */
export const db = new DatabaseSync(config.dbPath);

db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA busy_timeout = 8000');
db.exec('PRAGMA synchronous = NORMAL');
db.exec('PRAGMA foreign_keys = ON');

function assertForumSchema() {
  const names = new Set(
    db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((row) => row.name),
  );
  for (const table of ['users', 'sessions']) {
    if (!names.has(table)) {
      throw new Error(
        `数据库里找不到论坛的 ${table} 表：请把 DB_PATH 指向方块盒子论坛的 forum.db（当前：${config.dbPath}）`,
      );
    }
  }
}

assertForumSchema();

db.exec(`
  CREATE TABLE IF NOT EXISTS skin_profiles (
    user_id      INTEGER PRIMARY KEY,
    player_name  TEXT    NOT NULL COLLATE NOCASE UNIQUE,
    player_uuid  TEXT    NOT NULL UNIQUE,
    model        TEXT    NOT NULL DEFAULT 'classic' CHECK (model IN ('classic', 'slim')),
    skin_id      INTEGER NOT NULL DEFAULT 0,
    cape_id      INTEGER NOT NULL DEFAULT 0,
    about        TEXT    NOT NULL DEFAULT '',
    created_at   INTEGER NOT NULL,
    updated_at   INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS skin_textures (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    kind        TEXT    NOT NULL CHECK (kind IN ('skin', 'cape')),
    name        TEXT    NOT NULL DEFAULT '',
    hash        TEXT    NOT NULL,
    file        TEXT    NOT NULL,
    model       TEXT    NOT NULL DEFAULT 'classic' CHECK (model IN ('classic', 'slim')),
    public      INTEGER NOT NULL DEFAULT 0,
    likes       INTEGER NOT NULL DEFAULT 0,
    downloads   INTEGER NOT NULL DEFAULT 0,
    created_at  INTEGER NOT NULL,
    UNIQUE (user_id, kind, hash)
  );
  CREATE INDEX IF NOT EXISTS idx_skin_textures_public ON skin_textures(public, kind, created_at);
  CREATE INDEX IF NOT EXISTS idx_skin_textures_user ON skin_textures(user_id, kind);

  CREATE TABLE IF NOT EXISTS skin_likes (
    texture_id  INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (texture_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS skin_tokens (
    access_token  TEXT    PRIMARY KEY,
    client_token  TEXT    NOT NULL DEFAULT '',
    user_id       INTEGER NOT NULL,
    created_at    INTEGER NOT NULL,
    expires_at    INTEGER NOT NULL,
    last_used_at  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_skin_tokens_user ON skin_tokens(user_id);

  CREATE TABLE IF NOT EXISTS skin_joins (
    server_id   TEXT    NOT NULL,
    user_id     INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (server_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS skin_meta (
    key    TEXT PRIMARY KEY,
    value  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS skin_favorites (
    texture_id  INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    created_at  INTEGER NOT NULL,
    PRIMARY KEY (texture_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS idx_skin_favorites_user ON skin_favorites(user_id, created_at);

  CREATE TABLE IF NOT EXISTS skin_comments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    texture_id  INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    content     TEXT    NOT NULL,
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_skin_comments_texture ON skin_comments(texture_id, id);
  CREATE INDEX IF NOT EXISTS idx_skin_comments_user ON skin_comments(user_id, id);

  CREATE TABLE IF NOT EXISTS skin_history (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id     INTEGER NOT NULL,
    texture_id  INTEGER NOT NULL,
    kind        TEXT    NOT NULL DEFAULT 'skin',
    created_at  INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_skin_history_user ON skin_history(user_id, created_at);

  CREATE TABLE IF NOT EXISTS skin_reports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    texture_id  INTEGER NOT NULL,
    user_id     INTEGER NOT NULL,
    reason      TEXT    NOT NULL DEFAULT 'other',
    detail      TEXT    NOT NULL DEFAULT '',
    status      TEXT    NOT NULL DEFAULT 'open',
    created_at  INTEGER NOT NULL,
    handled_at  INTEGER NOT NULL DEFAULT 0,
    handled_by  INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS idx_skin_reports_status ON skin_reports(status, id);
`);

export const now = () => Math.floor(Date.now() / 1000);

export function transaction(fn) {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function metaGet(key, fallback = '') {
  const row = db.prepare('SELECT value FROM skin_meta WHERE key = ?').get(key);
  return row ? row.value : fallback;
}

export function metaSet(key, value) {
  db
    .prepare(
      'INSERT INTO skin_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    )
    .run(key, String(value));
}

/** 把玩家名转成稳定的离线 UUID（与 Minecraft 离线模式的算法一致：MD5(OfflinePlayer:<name>)） */
export function offlineUuid(name) {
  const hash = crypto.createHash('md5').update(`OfflinePlayer:${name}`).digest();
  hash[6] = (hash[6] & 0x0f) | 0x30; // 版本 3
  hash[8] = (hash[8] & 0x3f) | 0x80; // RFC 4122 变体
  const hex = hash.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 论坛用户名不一定符合 Minecraft 名字规则，转一个能用的默认名 */
export function defaultPlayerName(user) {
  const raw = String(user.username || '').replace(/[^A-Za-z0-9_]/g, '_');
  let base = raw.slice(0, 16);
  if (base.length < 3) base = `player_${user.id}`.slice(0, 16);
  let name = base;
  let suffix = 0;
  const taken = db.prepare('SELECT 1 FROM skin_profiles WHERE player_name = ? COLLATE NOCASE');
  while (taken.get(name)) {
    suffix += 1;
    const tail = String(suffix);
    name = base.slice(0, Math.max(3, 16 - tail.length)) + tail;
    if (suffix > 999) {
      name = `player_${user.id}`;
      break;
    }
  }
  return name;
}

/** 每个论坛账号都有一份皮肤站档案，第一次访问时自动创建 */
export function ensureProfile(user) {
  let row = db.prepare('SELECT * FROM skin_profiles WHERE user_id = ?').get(user.id);
  if (row) return row;

  const timestamp = now();
  const playerName = defaultPlayerName(user);
  db.prepare(
    `INSERT INTO skin_profiles (user_id, player_name, player_uuid, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(user.id, playerName, offlineUuid(playerName), timestamp, timestamp);
  row = db.prepare('SELECT * FROM skin_profiles WHERE user_id = ?').get(user.id);
  return row;
}

/** 皮肤文件对外地址（Yggdrasil 里必须是绝对地址，客户端要能直接下载） */
export const textureUrl = (file) => `${config.publicOrigin}/textures/${encodeURIComponent(file)}`;

export const playerNamePattern = /^[A-Za-z0-9_]{3,16}$/;

/** 允许调整玩家名时用到的检查：合法 + 未被别人占用 */
export function playerNameTaken(name, exceptUserId = 0) {
  return !!db
    .prepare('SELECT 1 FROM skin_profiles WHERE player_name = ? COLLATE NOCASE AND user_id <> ?')
    .get(name, exceptUserId);
}
