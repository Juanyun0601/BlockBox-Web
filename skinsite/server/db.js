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
    -- 0 = 玩家名还是按论坛昵称自动拼的（第一次进皮肤站要提示起名），1 = 本人确认过
    name_set     INTEGER NOT NULL DEFAULT 0,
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

  -- 论坛 OAuth 登录后皮肤站自己的会话（Cookie bbs_sid 里是明文，库里只存 sha256）
  CREATE TABLE IF NOT EXISTS skin_sessions (
    token_hash TEXT    PRIMARY KEY,
    user_id    INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip         TEXT    NOT NULL DEFAULT '',
    ua         TEXT    NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_skin_sessions_user ON skin_sessions(user_id, expires_at);
  CREATE INDEX IF NOT EXISTS idx_skin_sessions_expiry ON skin_sessions(expires_at);

  -- OAuth 的 state + PKCE verifier：一次性、默认 10 分钟
  CREATE TABLE IF NOT EXISTS skin_oauth_states (
    state      TEXT    PRIMARY KEY,
    verifier   TEXT    NOT NULL,
    next       TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_skin_oauth_states_expiry ON skin_oauth_states(expires_at);
`);

export const now = () => Math.floor(Date.now() / 1000);

migrateProfileNameFlag();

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

/**
 * 老库升级：skin_profiles 还没有 name_set 列时补上。
 * 顺带给「名字是系统按论坛昵称拼出来的」老档案打上未确认标记，下次进皮肤站提示一次起名；
 * 自己改过名字的（名字里没有中文被替换留下的下划线痕迹）保持不打扰。
 */
function migrateProfileNameFlag() {
  const columns = db.prepare('PRAGMA table_info(skin_profiles)').all().map((row) => row.name);
  if (columns.includes('name_set')) return;

  db.exec('ALTER TABLE skin_profiles ADD COLUMN name_set INTEGER NOT NULL DEFAULT 0');
  const rows = db.prepare('SELECT user_id, player_name FROM skin_profiles').all();
  const mark = db.prepare('UPDATE skin_profiles SET name_set = ? WHERE user_id = ?');
  for (const row of rows) mark.run(looksAutoNamed(row.player_name) ? 0 : 1, row.user_id);
  console.log(`[皮肤站] 档案表已补上 name_set 列：${rows.length} 份档案按自动名 / 自己改过的名字重新打了标记。`);
}

/**
 * 这个名字是不是系统自动拼的（论坛昵称里的中文 / 符号被换成下划线留下的痕迹）：
 * 纯下划线、下划线开头 / 结尾、连续下划线、player_<id> 兜底名。
 */
export function looksAutoNamed(name) {
  const value = String(name || '');
  if (!value) return true;
  if (/^player_\d+$/i.test(value)) return true;
  return value.startsWith('_') || value.endsWith('_') || value.includes('__');
}

/** 论坛名里能直接进 Minecraft 的部分（字母 / 数字 / 下划线），掐掉两头的下划线 */
function usableNamePart(value) {
  return String(value || '')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_{2,}/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 16);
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
  // 中文 / 符号在 Minecraft 名字里只能用下划线顶替：把连续下划线并成一格、
  // 掐掉两头的下划线，尽量保住昵称里的英文和数字（「倦雲juanyun」→ juanyun）
  let base = usableNamePart(user.username);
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

/**
 * 第一次进皮肤站时「起个名字」弹窗的预填词：
 * 先看论坛名里能进 Minecraft 的部分，其次看现有自动名清洗后的结果，都没有就留空。
 */
export function suggestPlayerName(user, profile) {
  for (const candidate of [usableNamePart(user && user.username), usableNamePart(profile && profile.player_name)]) {
    if (candidate.length >= 3 && !/^player_\d+$/i.test(candidate)) return candidate;
  }
  return '';
}

/** 每个论坛账号都有一份皮肤站档案，第一次访问时自动创建（name_set=0：还没确认过玩家名） */
export function ensureProfile(user) {
  let row = db.prepare('SELECT * FROM skin_profiles WHERE user_id = ?').get(user.id);
  if (row) return row;

  const timestamp = now();
  const playerName = defaultPlayerName(user);
  db.prepare(
    `INSERT INTO skin_profiles (user_id, player_name, player_uuid, name_set, created_at, updated_at)
     VALUES (?, ?, ?, 0, ?, ?)`,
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

// ---------------------------------------------------------------- 论坛 OAuth（官方应用自动登记）

export const sha256Hex = (value) =>
  crypto.createHash('sha256').update(String(value == null ? '' : value)).digest('hex');

const OAUTH_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** 与应用规范一致的随机串：client_id 24 位、client_secret 40 位 */
function randomAlnum(length) {
  let out = '';
  for (const byte of crypto.randomBytes(length * 2)) {
    if (out.length >= length) break;
    out += OAUTH_ALPHABET[byte % OAUTH_ALPHABET.length];
  }
  return out.padEnd(length, '0').slice(0, length);
}

/**
 * 论坛 OAuth 运行状态（由 ensureForumOAuthApp 在启动时填充）。
 * available = 论坛有开发者平台表 + 官方应用已登记成功；否则回退旧论坛登录。
 */
const forumOAuthApp = {
  available: false,
  enabled: config.forumOAuth.enabled,
  clientId: '',
  clientSecret: '',
  redirectUri: config.forumOAuth.redirectUri,
  reason: 'pending',
};

export function forumOAuthInfo() {
  return forumOAuthApp;
}

function tableExists(name) {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function columnExists(table, column) {
  try {
    return db.prepare(`PRAGMA table_info(${table})`).all().some((row) => row.name === column);
  } catch {
    return false;
  }
}

/**
 * 启动时确保论坛里有「方块盒子皮肤站」这个官方 OAuth 应用（统一登录设计 §3.1）：
 * - dev_apps / dev_app_capabilities 不存在 → 打印提示、本次禁用 OAuth（回退旧登录），不抛错；
 * - 凭据优先级：环境变量 → skin_meta → 自动生成并写回 skin_meta；
 * - 写入/更新应用：trusted=1（论坛有该列时）、status=active、sha256(secret)、
 *   callback_urls=[<PUBLIC_ORIGIN>/oauth/forum/callback]，并确保 oauth_login 能力 approved。
 *
 * 论坛 dev_apps 还没有 trusted 列时先不写该列（PRAGMA 判断），等论坛升级重启后
 * 皮肤站再启动一次即可补上；已创建的应用不会被删掉。
 */
export function ensureForumOAuthApp() {
  forumOAuthApp.available = false;
  forumOAuthApp.redirectUri = config.forumOAuth.redirectUri;

  if (!config.forumOAuth.enabled) {
    forumOAuthApp.reason = 'disabled';
    console.log('[皮肤站] FORUM_OAUTH_ENABLED=0：论坛 OAuth 登录已关闭，继续使用旧论坛登录页。');
    return forumOAuthApp;
  }

  if (!tableExists('dev_apps') || !tableExists('dev_app_capabilities')) {
    forumOAuthApp.reason = 'forum_not_ready';
    console.log(
      '[皮肤站] 论坛数据库里还没有开发者平台的 dev_apps / dev_app_capabilities 表，' +
        '本次回退到旧论坛登录；论坛升级后重启皮肤站会自动登记官方应用。',
    );
    return forumOAuthApp;
  }

  try {
    const owner =
      db.prepare("SELECT id FROM users WHERE role = 'admin' ORDER BY id LIMIT 1").get() ||
      db.prepare('SELECT id FROM users ORDER BY id LIMIT 1').get();
    if (!owner) {
      forumOAuthApp.reason = 'no_owner';
      console.log('[皮肤站] 论坛里还没有任何用户，暂时无法登记 OAuth 官方应用；注册账号后重启皮肤站即可。');
      return forumOAuthApp;
    }

    // 凭据：环境变量 → skin_meta → 自动生成并写回
    let clientId = config.forumOAuth.clientId || metaGet('forum_oauth_client_id', '');
    let clientSecret = config.forumOAuth.clientSecret || metaGet('forum_oauth_client_secret', '');
    if (!clientId) {
      clientId = `bbx_${randomAlnum(24)}`;
      metaSet('forum_oauth_client_id', clientId);
    }
    if (!clientSecret) {
      clientSecret = `bbxs_${randomAlnum(40)}`;
      metaSet('forum_oauth_client_secret', clientSecret);
    }

    const trustedSupported = columnExists('dev_apps', 'trusted');
    const ts = now();
    const appName = '方块盒子皮肤站';
    const appDesc = '方块盒子官方皮肤站：用论坛账号登录，上传 / 浏览 Minecraft 皮肤。';
    const callbackUrls = JSON.stringify([config.forumOAuth.redirectUri]);
    const secretHash = sha256Hex(clientSecret);
    const secretPrefix = clientSecret.slice(0, 9);
    // 管理员下架后（status=suspended）不要因为重启皮肤站就被自动恢复；
    // 仅首次创建时写 active，已存在的应用保留论坛侧状态。
    let keptStatus = 'active';

    const appId = transaction(() => {
      let app = db.prepare('SELECT * FROM dev_apps WHERE client_id = ?').get(clientId);
      if (!app) {
        // 老版本登记的官方应用（client_id 可能来自旧 env）：按名字认领，不重复创建
        app = db.prepare('SELECT * FROM dev_apps WHERE name = ? ORDER BY id LIMIT 1').get(appName);
      }

      let id;
      if (app) {
        keptStatus = String(app.status || 'active');
        const sets = [
          'owner_id = ?',
          'name = ?',
          'description = ?',
          'homepage = ?',
          'callback_urls = ?',
          'client_secret_hash = ?',
          'client_secret_prefix = ?',
          'updated_at = ?',
        ];
        const values = [
          owner.id,
          appName,
          appDesc,
          config.publicOrigin,
          callbackUrls,
          secretHash,
          secretPrefix,
          ts,
        ];
        if (app.client_id !== clientId) {
          sets.push('client_id = ?');
          values.push(clientId);
        }
        if (trustedSupported) sets.push('trusted = 1');
        values.push(app.id);
        db.prepare(`UPDATE dev_apps SET ${sets.join(', ')} WHERE id = ?`).run(...values);
        id = app.id;
      } else {
        const columns = [
          'owner_id',
          'name',
          'description',
          'homepage',
          'icon',
          'callback_urls',
          'client_id',
          'client_secret_hash',
          'client_secret_prefix',
          'status',
          'created_at',
          'updated_at',
        ];
        const values = [
          owner.id,
          appName,
          appDesc,
          config.publicOrigin,
          '',
          callbackUrls,
          clientId,
          secretHash,
          secretPrefix,
          'active',
          ts,
          ts,
        ];
        if (trustedSupported) {
          columns.push('trusted');
          values.push(1);
        }
        const info = db
          .prepare(
            `INSERT INTO dev_apps (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          )
          .run(...values);
        id = Number(info.lastInsertRowid);
      }

      // oauth_login 能力必须处于 approved，否则论坛授权页会直接 403
      const capability = db
        .prepare('SELECT id FROM dev_app_capabilities WHERE app_id = ? AND capability = ?')
        .get(id, 'oauth_login');
      if (capability) {
        db.prepare(
          `UPDATE dev_app_capabilities
              SET status = 'approved', reason = ?, review_note = ?, reviewed_by = ?,
                  reviewed_at = ?, updated_at = ?
            WHERE id = ?`,
        ).run('官方内置应用：皮肤站登录', '官方应用自动通过', owner.id, ts, ts, capability.id);
      } else {
        db.prepare(
          `INSERT INTO dev_app_capabilities
             (app_id, capability, status, reason, review_note, reviewed_by, reviewed_at, created_at, updated_at)
           VALUES (?, 'oauth_login', 'approved', ?, ?, ?, ?, ?, ?)`,
        ).run(id, '官方内置应用：皮肤站登录', '官方应用自动通过', owner.id, ts, ts, ts);
      }

      return id;
    });

    forumOAuthApp.available = true;
    forumOAuthApp.reason = 'ok';
    forumOAuthApp.clientId = clientId;
    forumOAuthApp.clientSecret = clientSecret;
    console.log(
      `[皮肤站] 论坛 OAuth 已就绪：官方应用 #${appId}（${clientId}），回调 ${config.forumOAuth.redirectUri}`,
    );
    if (!trustedSupported) {
      console.log(
        '[皮肤站] 论坛 dev_apps 还没有 trusted 列：应用已登记，但授权页仍会询问；' +
          '升级并重启论坛后，再重启皮肤站即可自动置为可信应用。',
      );
    }
    if (keptStatus === 'suspended') {
      console.log(
        '[皮肤站] 官方应用「方块盒子皮肤站」已被论坛管理员下架（suspended），本次保持下架状态、不自动恢复；' +
          '恢复前 OAuth 登录会提示应用已下架。',
      );
    }
  } catch (error) {
    forumOAuthApp.reason = 'error';
    console.error('[皮肤站] 登记论坛 OAuth 官方应用失败，本次回退旧论坛登录：', error.message);
  }

  return forumOAuthApp;
}
