import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { config, ROOT_DIR } from './config.js';

fs.mkdirSync(path.dirname(config.dbPath), { recursive: true });
fs.mkdirSync(config.uploadDir, { recursive: true });

export const db = new DatabaseSync(config.dbPath);

db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000');
db.exec('PRAGMA synchronous = NORMAL');

const schema = fs.readFileSync(path.join(ROOT_DIR, 'server', 'schema.sql'), 'utf8');
db.exec(schema);

db.prepare("INSERT INTO meta (key, value) VALUES ('schema_version', '1') ON CONFLICT(key) DO NOTHING").run();

/**
 * 给老数据库补字段：SQLite 的 ALTER TABLE 没有 IF NOT EXISTS，
 * 所以先查 PRAGMA table_info，缺了才加。
 */
function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some((item) => item.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

/** 结构升级（每次启动跑一遍，重复执行无副作用） */
export function migrate() {
  // 论坛积分「方块」：老库补一列，放在重建 users 表之前，重建时才能原样带走余额
  const addedPoints = ensureColumn('users', 'points', 'INTEGER NOT NULL DEFAULT 0');
  if (addedPoints) console.log('[论坛] 数据库已升级：users 增加 points（方块积分）');
  const addedMakeupCards = ensureColumn('users', 'makeup_cards', 'INTEGER NOT NULL DEFAULT 0');
  if (addedMakeupCards) console.log('[论坛] 数据库已升级：users 增加 makeup_cards（补签卡）');

  // 会员：支持者购买时间 + 体验 / 标准会员的档位与到期时间
  const addedSupporter = ensureColumn('users', 'supporter_at', 'INTEGER NOT NULL DEFAULT 0');
  if (addedSupporter) console.log('[论坛] 数据库已升级：users 增加 supporter_at（支持者身份）');
  const addedMemberTier = ensureColumn('users', 'member_tier', "TEXT NOT NULL DEFAULT ''");
  if (addedMemberTier) console.log('[论坛] 数据库已升级：users 增加 member_tier（会员档位）');
  const addedMemberUntil = ensureColumn('users', 'member_until', 'INTEGER NOT NULL DEFAULT 0');
  if (addedMemberUntil) console.log('[论坛] 数据库已升级：users 增加 member_until（会员到期时间）');

  // 订单多一种商品类型：方块包 → 积分；会员 → 开身份、送方块和补签卡；充值 → 加余额
  const addedProductKind = ensureColumn('point_orders', 'product_kind', "TEXT NOT NULL DEFAULT 'points'");
  if (addedProductKind) console.log('[论坛] 数据库已升级：point_orders 增加 product_kind（方块包 / 会员）');
  // 结算渠道：微信 / 支付宝 / 余额
  const addedPayChannel = ensureColumn('point_orders', 'pay_channel', "TEXT NOT NULL DEFAULT ''");
  if (addedPayChannel) console.log('[论坛] 数据库已升级：point_orders 增加 pay_channel（结算渠道）');
  // 余额（分）：充值、消费、创作分成
  const addedBalance = ensureColumn('users', 'balance_cents', 'INTEGER NOT NULL DEFAULT 0');
  if (addedBalance) console.log('[论坛] 数据库已升级：users 增加 balance_cents（余额）');

  const addedParent = ensureColumn('posts', 'parent_post_id', 'INTEGER REFERENCES posts(id) ON DELETE SET NULL');
  if (addedParent) console.log('[论坛] 数据库已升级：posts 增加 parent_post_id（楼中楼）');
  db.exec('CREATE INDEX IF NOT EXISTS idx_posts_parent ON posts(parent_post_id)');

  // 通知区分「回复主题」和「回复我的楼层」
  const addedKind = ensureColumn('notifications', 'target_kind', "TEXT NOT NULL DEFAULT 'thread'");
  if (addedKind) console.log('[论坛] 数据库已升级：notifications 增加 target_kind');

  // 个人主页封面图
  const addedCover = ensureColumn('users', 'cover', "TEXT NOT NULL DEFAULT ''");
  if (addedCover) console.log('[论坛] 数据库已升级：users 增加 cover（个人主页封面）');

  // 入站答题：通过时间与历史最高分（0 表示尚未通过）
  const addedQuizPassed = ensureColumn('users', 'quiz_passed_at', 'INTEGER NOT NULL DEFAULT 0');
  if (addedQuizPassed) console.log('[论坛] 数据库已升级：users 增加 quiz_passed_at（入站答题通过时间）');
  const addedQuizScore = ensureColumn('users', 'quiz_best_score', 'INTEGER NOT NULL DEFAULT -1');
  if (addedQuizScore) console.log('[论坛] 数据库已升级：users 增加 quiz_best_score（答题历史最高分）');

  // 用户反馈区分类型（问题反馈 / 功能建议）
  const addedFeedbackType = ensureColumn('feedbacks', 'type', "TEXT NOT NULL DEFAULT 'bug'");
  if (addedFeedbackType) console.log('[论坛] 数据库已升级：feedbacks 增加 type（反馈类型）');

  // 私信支持图片 / 回复引用 / 撤回占位
  const addedDmKind = ensureColumn('direct_messages', 'kind', "TEXT NOT NULL DEFAULT 'text'");
  if (addedDmKind) console.log('[论坛] 数据库已升级：direct_messages 增加 kind（消息类型）');
  const addedDmImage = ensureColumn('direct_messages', 'image', "TEXT NOT NULL DEFAULT ''");
  if (addedDmImage) console.log('[论坛] 数据库已升级：direct_messages 增加 image（图片地址）');
  const addedDmReply = ensureColumn('direct_messages', 'reply_to', 'INTEGER NOT NULL DEFAULT 0');
  if (addedDmReply) console.log('[论坛] 数据库已升级：direct_messages 增加 reply_to（引用的消息）');

  // 联机大厅：封面图 / Markdown 介绍 / 前置整合包（在线选择或名称+链接）
  // 老库的 lobby_rooms 没有 modpack_mode 的 CHECK 约束，补列时不加约束，应用层校验
  const addedLobbyCover = ensureColumn('lobby_rooms', 'cover', "TEXT NOT NULL DEFAULT ''");
  if (addedLobbyCover) console.log('[论坛] 数据库已升级：lobby_rooms 增加 cover（房间封面）');
  const addedLobbyMd = ensureColumn('lobby_rooms', 'md', "TEXT NOT NULL DEFAULT ''");
  if (addedLobbyMd) console.log('[论坛] 数据库已升级：lobby_rooms 增加 md（Markdown 介绍）');
  const addedLobbyPackMode = ensureColumn('lobby_rooms', 'modpack_mode', "TEXT NOT NULL DEFAULT ''");
  if (addedLobbyPackMode) console.log('[论坛] 数据库已升级：lobby_rooms 增加 modpack_mode（前置整合包模式）');
  const addedLobbyPackName = ensureColumn('lobby_rooms', 'modpack_name', "TEXT NOT NULL DEFAULT ''");
  if (addedLobbyPackName) console.log('[论坛] 数据库已升级：lobby_rooms 增加 modpack_name（前置整合包名称）');
  const addedLobbyPackUrl = ensureColumn('lobby_rooms', 'modpack_url', "TEXT NOT NULL DEFAULT ''");
  if (addedLobbyPackUrl) console.log('[论坛] 数据库已升级：lobby_rooms 增加 modpack_url（前置整合包地址）');
  const addedLobbyPackMeta = ensureColumn('lobby_rooms', 'modpack_meta', "TEXT NOT NULL DEFAULT '{}'");
  if (addedLobbyPackMeta) console.log('[论坛] 数据库已升级：lobby_rooms 增加 modpack_meta（前置整合包信息快照）');

  // 联机大厅：辅助模组标签 / 资源包 / 光影包（一键加入前按需下载）
  // mods 仍是房主模组的完整列表，mods_aux 只是其中带「辅助」标签的子集，
  // 老版本客户端忽略新字段也能照旧按完整列表匹配。
  const addedLobbyModsAux = ensureColumn('lobby_rooms', 'mods_aux', "TEXT NOT NULL DEFAULT '[]'");
  if (addedLobbyModsAux) console.log('[论坛] 数据库已升级：lobby_rooms 增加 mods_aux（辅助模组）');
  const addedLobbyResourcePacks = ensureColumn('lobby_rooms', 'resource_packs', "TEXT NOT NULL DEFAULT '[]'");
  if (addedLobbyResourcePacks) console.log('[论坛] 数据库已升级：lobby_rooms 增加 resource_packs（资源包）');
  const addedLobbyShaderPacks = ensureColumn('lobby_rooms', 'shader_packs', "TEXT NOT NULL DEFAULT '[]'");
  if (addedLobbyShaderPacks) console.log('[论坛] 数据库已升级：lobby_rooms 增加 shader_packs（光影包）');

  // 用户角色新增「次级管理员」：老库的 CHECK 约束没这一档，需要重建 users 表
  const usersSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get()?.sql || '';
  if (usersSql && !usersSql.includes('moderator')) {
    // foreign_keys 开关在事务内是空操作，必须在事务外切
    db.exec('PRAGMA foreign_keys = OFF');
    transaction(() => {
      db.exec(
        `CREATE TABLE users_new (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          username      TEXT    NOT NULL UNIQUE COLLATE NOCASE,
          display_name  TEXT    NOT NULL DEFAULT '',
          pass_hash     TEXT    NOT NULL,
          email         TEXT    NOT NULL DEFAULT '',
          bio           TEXT    NOT NULL DEFAULT '',
          avatar        TEXT    NOT NULL DEFAULT '',
          cover         TEXT    NOT NULL DEFAULT '',
          role          TEXT    NOT NULL DEFAULT 'user' CHECK (role IN ('user', 'moderator', 'admin')),
          status        TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'muted', 'banned')),
          muted_until   INTEGER NOT NULL DEFAULT 0,
          thread_count  INTEGER NOT NULL DEFAULT 0,
          post_count    INTEGER NOT NULL DEFAULT 0,
          points        INTEGER NOT NULL DEFAULT 0,
          makeup_cards  INTEGER NOT NULL DEFAULT 0,
          quiz_passed_at  INTEGER NOT NULL DEFAULT 0,
          quiz_best_score INTEGER NOT NULL DEFAULT -1,
          created_at    INTEGER NOT NULL,
          last_seen_at  INTEGER NOT NULL DEFAULT 0
        )`,
      );
      // 老库的列是 ALTER TABLE 追加的，物理顺序和新建表不同，必须按列名对齐拷贝
      db.exec(
        `INSERT INTO users_new (id, username, display_name, pass_hash, email, bio, avatar, cover,
                                role, status, muted_until, thread_count, post_count, points, makeup_cards,
                                quiz_passed_at, quiz_best_score, created_at, last_seen_at)
         SELECT id, username, display_name, pass_hash, email, bio, avatar, cover,
                role, status, muted_until, thread_count, post_count, points, makeup_cards,
                quiz_passed_at, quiz_best_score, created_at, last_seen_at
           FROM users`,
      );
      db.exec('DROP TABLE users');
      db.exec('ALTER TABLE users_new RENAME TO users');
      db.exec('CREATE INDEX IF NOT EXISTS idx_users_role ON users(role)');
    });
    db.exec('PRAGMA foreign_keys = ON');
    console.log('[论坛] 数据库已升级：用户角色支持次级管理员（moderator）');
  }

  // 有奖问答：积分流水多三种类型（托管 / 发放 / 退回）；方块充值再多一种（充值）；
  // 社区活动奖励再多一种（activity）。
  // 老库的 CHECK 约束没有这几档，需要重建 point_transactions（没有别的表引用它，可以安全重建）。
  const txSql =
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'point_transactions'").get()?.sql || '';
  if (txSql && (!txSql.includes('recharge') || !txSql.includes("'activity'"))) {
    transaction(() => {
      db.exec(
        `CREATE TABLE point_transactions_new (
          id         INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          amount     INTEGER NOT NULL,
          kind       TEXT    NOT NULL DEFAULT 'checkin'
                     CHECK (kind IN ('checkin', 'gift', 'admin', 'spend', 'recharge',
                                     'bounty_lock', 'bounty_award', 'bounty_refund', 'activity')),
          note       TEXT    NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        )`,
      );
      db.exec(
        `INSERT INTO point_transactions_new (id, user_id, amount, kind, note, created_at)
         SELECT id, user_id, amount, kind, note, created_at FROM point_transactions`,
      );
      db.exec('DROP TABLE point_transactions');
      db.exec('ALTER TABLE point_transactions_new RENAME TO point_transactions');
      db.exec(
        'CREATE INDEX IF NOT EXISTS idx_point_transactions_user ON point_transactions(user_id, created_at DESC)',
      );
    });
    console.log('[论坛] 数据库已升级：积分流水支持方块充值与活动奖励（recharge / activity）');
  }

  // 有奖问答板块：和「插件分享 / 投影分享 / 教程分享」一样是固定板块，老库没有就补一个
  const qaBoard = db.prepare("SELECT id FROM boards WHERE slug = 'qa'").get();
  if (!qaBoard) {
    db.prepare(
      `INSERT INTO boards (slug, name, description, icon, sort_order, created_at)
       VALUES ('qa', '有奖问答', '悬赏方块提问：问题作者提前支付赏金，采纳答案后当场到账，30 天没人采纳按点赞最高的回答自动发放。', '🎁', 48, ?)`,
    ).run(Math.floor(Date.now() / 1000));
    console.log('[论坛] 数据库已升级：新增「有奖问答」板块');
  }

  // 禁言细化：禁止哪些内容、理由、操作人（放在最后，兼容上面重建 users 表的老库）
  const addedMuteScope = ensureColumn('users', 'mute_scope', "TEXT NOT NULL DEFAULT 'all'");
  if (addedMuteScope) console.log('[论坛] 数据库已升级：users 增加 mute_scope（禁言范围）');
  const addedMuteReason = ensureColumn('users', 'mute_reason', "TEXT NOT NULL DEFAULT ''");
  if (addedMuteReason) console.log('[论坛] 数据库已升级：users 增加 mute_reason（禁言理由）');
  const addedMuteBy = ensureColumn('users', 'mute_by', "TEXT NOT NULL DEFAULT ''");
  if (addedMuteBy) console.log('[论坛] 数据库已升级：users 增加 mute_by（禁言操作人）');

  // 邮箱验证：记录通过验证码验证的时间（0 = 未验证）；改绑新邮箱会清零
  const addedEmailVerified = ensureColumn('users', 'email_verified_at', 'INTEGER NOT NULL DEFAULT 0');
  if (addedEmailVerified) console.log('[论坛] 数据库已升级：users 增加 email_verified_at（邮箱验证时间）');

  // 第三方登录自动创建的账号没有密码，可首次设置；老账号默认都有密码
  const addedPasswordSet = ensureColumn('users', 'password_set', 'INTEGER NOT NULL DEFAULT 1');
  if (addedPasswordSet) console.log('[论坛] 数据库已升级：users 增加 password_set（是否设置过密码）');

  // 第三方绑定新增拾木空间 / 微信 / QQ：老库 oauth_links.provider 的 CHECK 只认
  // github / littleskin，绑定会报 CHECK constraint failed，需要重建这张表。
  const linkSql =
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'oauth_links'").get()?.sql || '';
  if (linkSql && !linkSql.includes("'shimu'")) {
    db.exec('PRAGMA foreign_keys = OFF');
    transaction(() => {
      db.exec(
        `CREATE TABLE oauth_links_new (
          id            INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          provider      TEXT    NOT NULL CHECK (provider IN ('github', 'littleskin', 'shimu', 'wechat', 'qq')),
          provider_uid  TEXT    NOT NULL,
          display_name  TEXT    NOT NULL DEFAULT '',
          avatar        TEXT    NOT NULL DEFAULT '',
          created_at    INTEGER NOT NULL,
          last_login_at INTEGER NOT NULL DEFAULT 0,
          UNIQUE (provider, provider_uid)
        )`,
      );
      db.exec(
        `INSERT INTO oauth_links_new (id, user_id, provider, provider_uid, display_name, avatar, created_at, last_login_at)
         SELECT id, user_id, provider, provider_uid, display_name, avatar, created_at, last_login_at FROM oauth_links`,
      );
      db.exec('DROP TABLE oauth_links');
      db.exec('ALTER TABLE oauth_links_new RENAME TO oauth_links');
      db.exec('CREATE INDEX IF NOT EXISTS idx_oauth_links_user ON oauth_links(user_id)');
    });
    db.exec('PRAGMA foreign_keys = ON');
    console.log('[论坛] 数据库已升级：第三方绑定支持拾木空间 / 微信 / QQ');
  }

  // 启动器发起的第三方「绑定」流程：设备码记录要绑到哪个账号（0 = 普通登录）；老库补列。
  const addedDeviceBind = ensureColumn('oauth_devices', 'bind_user_id', 'INTEGER NOT NULL DEFAULT 0');
  if (addedDeviceBind) console.log('[论坛] 数据库已升级：oauth_devices 增加 bind_user_id（绑定流程）');

  // 开发者平台：trusted 标记（官方站点应用，授权页对已登录用户自动同意）；老库补列。
  // 老库的 dev_apps 由 schema.sql 先建出来，这里只补列，控制台接口不允许开发者改这个值。
  const addedDevTrusted = ensureColumn('dev_apps', 'trusted', 'INTEGER NOT NULL DEFAULT 0');
  if (addedDevTrusted) console.log('[论坛] 数据库已升级：dev_apps 增加 trusted（可信应用）');

  // 插件帖：uploads 增加 meta（插件包的清单快照与 sha256，图片类上传恒为 '{}'）
  const addedUploadMeta = ensureColumn('uploads', 'meta', "TEXT NOT NULL DEFAULT '{}'");
  if (addedUploadMeta) console.log('[论坛] 数据库已升级：uploads 增加 meta（插件包元数据）');

  // 版本发布：网盘链接（123 盘 / 夸克）。安装包文件组只保留最新两正式 + 两测试，
  // 旧版本文件自动清理，但版本号、更新日志与网盘链接永久留在版本表里
  const addedLink123 = ensureColumn('release_versions', 'link_123pan', "TEXT NOT NULL DEFAULT ''");
  if (addedLink123) console.log('[论坛] 数据库已升级：release_versions 增加 link_123pan（123 盘链接）');
  const addedLinkQuark = ensureColumn('release_versions', 'link_quark', "TEXT NOT NULL DEFAULT ''");
  if (addedLinkQuark) console.log('[论坛] 数据库已升级：release_versions 增加 link_quark（夸克网盘链接）');
  const addedLinkGithub = ensureColumn('release_versions', 'link_github', "TEXT NOT NULL DEFAULT ''");
  if (addedLinkGithub) console.log('[论坛] 数据库已升级：release_versions 增加 link_github（GitHub Release 链接）');

  // 举报分类（客户端举报页选的分类 slug；网页版旧数据为空）
  const addedReportCategory = ensureColumn('reports', 'category', "TEXT NOT NULL DEFAULT ''");
  if (addedReportCategory) console.log('[论坛] 数据库已升级：reports 增加 category（举报分类）');

  // 群图标：群主在群设置里选的表情或上传的站内图片地址（空 = 老群仍按群名首字显示）
  const addedGroupAvatar = ensureColumn('chat_groups', 'avatar', "TEXT NOT NULL DEFAULT ''");
  if (addedGroupAvatar) console.log('[论坛] 数据库已升级：chat_groups 增加 avatar（群图标）');

  // 群公告：群主在群设置里填写，聊天页顶部展示
  const addedGroupAnnouncement = ensureColumn('chat_groups', 'announcement', "TEXT NOT NULL DEFAULT ''");
  if (addedGroupAnnouncement) console.log('[论坛] 数据库已升级：chat_groups 增加 announcement（群公告）');

  // 聊天支持发文件：私信 / 群消息各加三个字段（站内文件路径、原始文件名、字节数）
  for (const table of ['direct_messages', 'group_messages']) {
    const addedFileUrl = ensureColumn(table, 'file_url', "TEXT NOT NULL DEFAULT ''");
    const addedFileName = ensureColumn(table, 'file_name', "TEXT NOT NULL DEFAULT ''");
    const addedFileSize = ensureColumn(table, 'file_size', 'INTEGER NOT NULL DEFAULT 0');
    if (addedFileUrl || addedFileName || addedFileSize) {
      console.log(`[论坛] 数据库已升级：${table} 增加 file_url / file_name / file_size（聊天文件）`);
    }
  }

  // 插件帖 / 投影帖：作者绑定的相关链接（[{label,url}] 的 JSON，发布时填、详情页可编辑）
  const addedPluginLinks = ensureColumn('thread_plugins', 'links', "TEXT NOT NULL DEFAULT '[]'");
  const addedSchematicLinks = ensureColumn('thread_schematics', 'links', "TEXT NOT NULL DEFAULT '[]'");
  if (addedPluginLinks || addedSchematicLinks) {
    console.log('[论坛] 数据库已升级：thread_plugins / thread_schematics 增加 links（相关链接）');
  }

  // 作品来源：原创 / 转载（转载必须带原链接和转载说明），老帖一律按原创算
  const addedSourceType = ensureColumn('threads', 'source_type', "TEXT NOT NULL DEFAULT 'original'");
  const addedSourceUrl = ensureColumn('threads', 'source_url', "TEXT NOT NULL DEFAULT ''");
  const addedSourceNote = ensureColumn('threads', 'source_note', "TEXT NOT NULL DEFAULT ''");
  if (addedSourceType || addedSourceUrl || addedSourceNote) {
    console.log('[论坛] 数据库已升级：threads 增加 source_type / source_url / source_note（作品来源）');
  }

  // 封面：教程 / 资源 / 导航帖的作者上传的展示图（列表瀑布流用缩略图，封面走 CDN）
  const addedThreadCover = ensureColumn('threads', 'cover', "TEXT NOT NULL DEFAULT ''");
  const addedThreadCoverThumb = ensureColumn('threads', 'cover_thumb', "TEXT NOT NULL DEFAULT ''");
  if (addedThreadCover || addedThreadCoverThumb) {
    console.log('[论坛] 数据库已升级：threads 增加 cover / cover_thumb（内容封面）');
  }

  // 作品合集：作品可以归到一个合集里，0 表示不属于任何合集。
  // collections 表由 schema.sql 建好（老库启动时自动补表），这里只补列；
  // 索引必须放在补列之后——老库没这一列时先建索引会直接报 no such column。
  const addedCollectionId = ensureColumn('threads', 'collection_id', 'INTEGER NOT NULL DEFAULT 0');
  if (addedCollectionId) {
    console.log('[论坛] 数据库已升级：threads 增加 collection_id（所属合集）');
  }
  db.exec('CREATE INDEX IF NOT EXISTS idx_threads_collection ON threads(collection_id, created_at)');

  // 扫码登录：微信扫了「通用码」时标记一下，电脑端据此换成微信专用码
  const addedQrChannel = ensureColumn('qr_login_tickets', 'scan_channel', "TEXT NOT NULL DEFAULT ''");
  if (addedQrChannel) {
    console.log('[论坛] 数据库已升级：qr_login_tickets 增加 scan_channel（微信专用码）');
  }

  // 第三方登录的 PKCE：公共客户端（拾木空间）没有密钥，授权状态里要存一份 code_verifier
  const addedPkceVerifier = ensureColumn('oauth_states', 'pkce_verifier', "TEXT NOT NULL DEFAULT ''");
  if (addedPkceVerifier) {
    console.log('[论坛] 数据库已升级：oauth_states 增加 pkce_verifier（公共客户端登录）');
  }

  // 好友申请也进站内通知：老库的 notifications.type 有 CHECK 约束，只认 reply / mention / system，
  // 需要按新约束重建一次表（没有别的表引用 notifications，可以安全重建）。
  const notifSql =
    db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'notifications'").get()?.sql || '';
  if (notifSql && !notifSql.includes("'friend'")) {
    transaction(() => {
      db.exec(
        `CREATE TABLE notifications_new (
          id           INTEGER PRIMARY KEY AUTOINCREMENT,
          user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          type         TEXT    NOT NULL DEFAULT 'reply'
                               CHECK (type IN ('reply', 'mention', 'system', 'friend', 'friend_accepted')),
          target_kind  TEXT    NOT NULL DEFAULT 'thread',
          actor_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
          thread_id    INTEGER REFERENCES threads(id) ON DELETE CASCADE,
          post_id      INTEGER REFERENCES posts(id) ON DELETE CASCADE,
          thread_title TEXT    NOT NULL DEFAULT '',
          excerpt      TEXT    NOT NULL DEFAULT '',
          read_at      INTEGER NOT NULL DEFAULT 0,
          created_at   INTEGER NOT NULL
        )`,
      );
      db.exec(
        `INSERT INTO notifications_new (id, user_id, type, target_kind, actor_id, thread_id, post_id,
                                        thread_title, excerpt, read_at, created_at)
         SELECT id, user_id, type, COALESCE(target_kind, 'thread'), actor_id, thread_id, post_id,
                thread_title, excerpt, read_at, created_at
           FROM notifications`,
      );
      db.exec('DROP TABLE notifications');
      db.exec('ALTER TABLE notifications_new RENAME TO notifications');
      db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(user_id, read_at)');
    });
    console.log('[论坛] 数据库已升级：站内通知支持好友申请');
  }

  // 投影帖多版本：老帖的投影文件补进 thread_schematic_files（表由 schema.sql 建好）。
  // 老帖只有一份文件，直接当第一份，名字留空表示用文件名。
  const backfilled = db
    .prepare(
      `INSERT INTO thread_schematic_files
         (thread_id, upload_id, label, file_name, file_size, file_hash, downloads, sort_order, created_at)
       SELECT ts.thread_id, ts.upload_id, '', ts.file_name, ts.file_size, ts.file_hash, ts.downloads, 0, ts.created_at
         FROM thread_schematics ts
         LEFT JOIN thread_schematic_files f ON f.upload_id = ts.upload_id
        WHERE f.id IS NULL`,
    )
    .run();
  if (backfilled.changes > 0) {
    console.log(`[论坛] 数据库已升级：${backfilled.changes} 个投影文件补进多版本清单`);
  }
}

migrate();

/** 当前时间（秒） */
export const now = () => Math.floor(Date.now() / 1000);

/** 在一个写事务里执行，出错自动回滚 */
export function transaction(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* 忽略回滚失败 */
    }
    throw error;
  }
}

/** 分页参数：page 从 1 开始，perPage 有上限 */
export function paginate(searchParams, defaultPerPage = 20, maxPerPage = 60) {
  const page = Math.max(1, Math.floor(Number(searchParams.get('page') || 1)) || 1);
  const perPageRaw = Math.floor(Number(searchParams.get('per_page') || defaultPerPage)) || defaultPerPage;
  const perPage = Math.min(maxPerPage, Math.max(1, perPageRaw));
  return { page, perPage, offset: (page - 1) * perPage };
}

/** 统计某个板块的主题 / 楼层数量 */
export function refreshBoardCounts(boardId) {
  db.prepare(
    `UPDATE boards SET
       thread_count = (SELECT COUNT(*) FROM threads WHERE board_id = ? AND deleted = 0),
       post_count   = (SELECT COUNT(*) FROM posts p JOIN threads t ON t.id = p.thread_id
                       WHERE t.board_id = ? AND t.deleted = 0 AND p.deleted = 0)
     WHERE id = ?`,
  ).run(boardId, boardId, boardId);
}

/** 清理过期会话，启动时与定时任务调用 */
export function purgeExpiredSessions() {
  db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(now());
}

/** 清理过期的第三方登录状态与设备码（启动时与定时任务调用） */
export function purgeExpiredOAuth() {
  const timestamp = now();
  db.prepare('DELETE FROM oauth_states WHERE expires_at <= ?').run(timestamp);
  db.prepare('DELETE FROM oauth_devices WHERE expires_at <= ?').run(timestamp);
  db.prepare('DELETE FROM oauth_pending WHERE expires_at <= ?').run(timestamp);
}

/**
 * 清理开发者平台的过期数据（启动时与定时任务调用）：
 * 授权码过期即删；令牌过期即删，已撤销的留 7 天便于排查后也删掉。
 */
export function purgeExpiredDevAuth() {
  const timestamp = now();
  db.prepare('DELETE FROM dev_oauth_codes WHERE expires_at <= ?').run(timestamp);
  db.prepare('DELETE FROM dev_sso_states WHERE expires_at <= ?').run(timestamp);
  db.prepare('DELETE FROM dev_tokens WHERE expires_at <= ? OR (revoked_at > 0 AND revoked_at <= ?)').run(
    timestamp,
    timestamp - 7 * 86400,
  );
}
