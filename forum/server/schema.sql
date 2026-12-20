-- 方块盒子论坛 · 数据库结构
-- 全部使用 IF NOT EXISTS，服务启动时执行一次即可补齐缺失的表。

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 用户 ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS users (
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
  mute_scope    TEXT    NOT NULL DEFAULT 'all',
  mute_reason   TEXT    NOT NULL DEFAULT '',
  mute_by       TEXT    NOT NULL DEFAULT '',
  thread_count  INTEGER NOT NULL DEFAULT 0,
  post_count    INTEGER NOT NULL DEFAULT 0,
  points        INTEGER NOT NULL DEFAULT 0,   -- 论坛积分「方块」：签到、充值、会员赠送都进这里
  makeup_cards  INTEGER NOT NULL DEFAULT 0,   -- 补签卡数量，可补昨天漏签
  -- 会员：支持者一次性购买、永久有效（supporter_at 记购买时间）；
  -- 体验 / 标准会员按到期时间算，member_until 过了就自动失效（档位字段留着当历史）。
  supporter_at  INTEGER NOT NULL DEFAULT 0,
  member_tier   TEXT    NOT NULL DEFAULT '',  -- trial / standard / ''（没买过或已过期）
  member_until  INTEGER NOT NULL DEFAULT 0,
  -- 余额（人民币，单位：分）：会员收入分成、充值都进这里，买东西可以直接用余额付
  balance_cents INTEGER NOT NULL DEFAULT 0,
  quiz_passed_at  INTEGER NOT NULL DEFAULT 0,
  quiz_best_score INTEGER NOT NULL DEFAULT -1,
  email_verified_at INTEGER NOT NULL DEFAULT 0,
  -- 是否设置过密码：0 表示账号由 GitHub / LittleSkin 等第三方登录自动创建，
  -- 还没有密码，个人设置里可以首次设置（不需要输入旧密码）。
  password_set  INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_users_role ON users(role);

-- 账号勋章：勋章定义写在服务端代码里（lib/medals.js），这里只记谁点亮了哪枚、什么时候。
-- 和论坛账号绑定，点亮后永久保留；账号注销时一起删掉。
CREATE TABLE IF NOT EXISTS user_medals (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  medal_id   TEXT    NOT NULL,
  awarded_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, medal_id)
);

-- 游戏内成就：启动器检测到「生存模式、未开作弊」下新获得的原版 / 模组成就后，
-- 由实例助手同步上来，和方块盒子账号绑定；同一个成就只记一次。
CREATE TABLE IF NOT EXISTS user_game_achievements (
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  achievement_id TEXT    NOT NULL,
  title          TEXT    NOT NULL DEFAULT '',
  condition      TEXT    NOT NULL DEFAULT '',
  world          TEXT    NOT NULL DEFAULT '',
  earned_at      INTEGER NOT NULL,
  recorded_at    INTEGER NOT NULL,
  PRIMARY KEY (user_id, achievement_id)
);

-- 登录会话 -----------------------------------------------------------
CREATE TABLE IF NOT EXISTS sessions (
  token      TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  ip         TEXT NOT NULL DEFAULT '',
  ua         TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

-- 第三方账号绑定（GitHub / LittleSkin / 拾木空间 OAuth 2.0，微信 / QQ 走 QuickAuth）
-- 一位方块盒子用户可以绑定多个第三方账号；同一个第三方账号只能绑定一个用户。
CREATE TABLE IF NOT EXISTS oauth_links (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider      TEXT    NOT NULL CHECK (provider IN ('github', 'littleskin', 'shimu', 'wechat', 'qq')),
  provider_uid  TEXT    NOT NULL,
  display_name  TEXT    NOT NULL DEFAULT '',
  avatar        TEXT    NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  last_login_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (provider, provider_uid)
);

CREATE INDEX IF NOT EXISTS idx_oauth_links_user ON oauth_links(user_id);

-- 第三方登录的授权状态（防 CSRF，一次性，10 分钟内有效）
CREATE TABLE IF NOT EXISTS oauth_states (
  state       TEXT    PRIMARY KEY,
  provider    TEXT    NOT NULL,
  redirect_uri TEXT   NOT NULL DEFAULT '',
  next_path   TEXT    NOT NULL DEFAULT '/',
  device_code TEXT    NOT NULL DEFAULT '',
  bind_user_id INTEGER NOT NULL DEFAULT 0,
  pkce_verifier TEXT  NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  expires_at  INTEGER NOT NULL
);

-- 启动器登录用的设备码：启动器生成一对码，浏览器完成授权后启动器凭 device_code 取回会话
CREATE TABLE IF NOT EXISTS oauth_devices (
  device_code  TEXT    PRIMARY KEY,
  user_code    TEXT    NOT NULL UNIQUE,
  provider     TEXT    NOT NULL,
  status       TEXT    NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'authorized', 'failed', 'expired')),
  user_id      INTEGER NOT NULL DEFAULT 0,
  session_token TEXT   NOT NULL DEFAULT '',
  message      TEXT    NOT NULL DEFAULT '',
  -- 启动器发起的「绑定」流程：发起时已登录，授权完成后把第三方账号绑到这个用户
  bind_user_id INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_devices_expires ON oauth_devices(expires_at);

-- 第三方登录「还没有对应方块盒子账号」时的待办：
-- 第三方资料先用一次性令牌暂存在这里，让用户在专门的页面选择「注册新账号」或「绑定现有账号」。
-- 令牌可以放在浏览器 HttpOnly Cookie 里，也可以放在启动器的请求体里；用掉就删，过期自动清。
CREATE TABLE IF NOT EXISTS oauth_pending (
  token          TEXT    PRIMARY KEY,
  provider       TEXT    NOT NULL,
  provider_uid   TEXT    NOT NULL,
  username_hint  TEXT    NOT NULL DEFAULT '',
  display_name   TEXT    NOT NULL DEFAULT '',
  avatar         TEXT    NOT NULL DEFAULT '',
  email          TEXT    NOT NULL DEFAULT '',
  email_verified INTEGER NOT NULL DEFAULT 0,
  device_code    TEXT    NOT NULL DEFAULT '',
  next_path      TEXT    NOT NULL DEFAULT '/',
  created_at     INTEGER NOT NULL,
  expires_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_oauth_pending_device ON oauth_pending(device_code);
CREATE INDEX IF NOT EXISTS idx_oauth_pending_expires ON oauth_pending(expires_at);

-- 每日签到（论坛积分「方块」）----------------------------------------
-- day 是论坛时区（Asia/Shanghai）的日期 YYYY-MM-DD，一人一天只有一条；
-- streak_day 是连续签到的第几天（1 起），奖励看第几天发，第 8 天起固定 20。
CREATE TABLE IF NOT EXISTS point_checkins (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day         TEXT    NOT NULL,
  streak_day  INTEGER NOT NULL DEFAULT 1,
  points      INTEGER NOT NULL DEFAULT 0,
  sunday_gift INTEGER NOT NULL DEFAULT 0,   -- 当天是周日并领到了神秘礼包
  created_at  INTEGER NOT NULL,
  UNIQUE (user_id, day)
);

CREATE INDEX IF NOT EXISTS idx_point_checkins_user ON point_checkins(user_id, day DESC);

-- 方块收支流水：签到、买补签卡、充值、有奖问答的托管 / 发放 / 退款都记这里
CREATE TABLE IF NOT EXISTS point_transactions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount     INTEGER NOT NULL,
  kind       TEXT    NOT NULL DEFAULT 'checkin'
             CHECK (kind IN ('checkin', 'gift', 'admin', 'spend', 'recharge',
                             'bounty_lock', 'bounty_award', 'bounty_refund', 'activity')),
  note       TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

-- 方块充值订单（源开易支付）：
-- out_trade_no 是我们自己的商户订单号，也是支付方回调时的唯一凭据；
-- status 从 pending 变成 paid 时按 product_kind 发货：points = 加方块，member = 开通会员；
-- 重复回调只会生效一次。
CREATE TABLE IF NOT EXISTS point_orders (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  out_trade_no TEXT    NOT NULL UNIQUE,     -- 商户订单号（我方生成，回调凭证）
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_kind TEXT    NOT NULL DEFAULT 'points', -- points 方块包 / member 会员
  package_id   TEXT    NOT NULL DEFAULT '', -- 商品标识，如 p600 / standard
  package_name TEXT    NOT NULL DEFAULT '', -- 商品名，如 小额包 / 标准会员
  points       INTEGER NOT NULL DEFAULT 0,  -- 到账方块数
  money        TEXT    NOT NULL DEFAULT '', -- 金额（元，两位小数）
  money_cents  INTEGER NOT NULL DEFAULT 0,  -- 金额（分），比对用
  pay_type     TEXT    NOT NULL DEFAULT '', -- 支付方式（第三方渠道），空表示收银台
  pay_channel  TEXT    NOT NULL DEFAULT '', -- 结算渠道：wechat / alipay / balance
  trade_no     TEXT    NOT NULL DEFAULT '', -- 支付平台订单号
  status       TEXT    NOT NULL DEFAULT 'pending'
               CHECK (status IN ('pending', 'paid', 'closed')),
  client_ip    TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  paid_at      INTEGER NOT NULL DEFAULT 0,
  paid_ip      TEXT    NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_point_orders_user ON point_orders(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_point_orders_status ON point_orders(status, created_at);

-- 余额流水（账单页的数据源）：充值、消费、创作分成、管理员调整都记这里
CREATE TABLE IF NOT EXISTS wallet_transactions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount_cents INTEGER NOT NULL,              -- 正数入账、负数出账（单位：分）
  kind         TEXT    NOT NULL DEFAULT 'recharge'
               CHECK (kind IN ('recharge', 'purchase', 'creator_pool', 'admin')),
  note         TEXT    NOT NULL DEFAULT '',
  ref_no       TEXT    NOT NULL DEFAULT '',   -- 关联的订单号 / 结算日期
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wallet_transactions_user
  ON wallet_transactions(user_id, created_at DESC);

-- 创作者流量池每日结算：一天一条，已结算的日期不会重复发放
CREATE TABLE IF NOT EXISTS creator_pool_days (
  day           TEXT    PRIMARY KEY,          -- 结算的日期 YYYY-MM-DD（论坛时区）
  revenue_cents INTEGER NOT NULL DEFAULT 0,   -- 当天会员收入（分）
  pool_cents    INTEGER NOT NULL DEFAULT 0,   -- 其中进入池子的部分（分）
  creator_count INTEGER NOT NULL DEFAULT 0,
  work_count    INTEGER NOT NULL DEFAULT 0,
  settled_at    INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_point_transactions_user ON point_transactions(user_id, created_at DESC);

-- 每周天的神秘礼包（占位：先记下「本周已领」，内容以后再补发放逻辑）
CREATE TABLE IF NOT EXISTS point_gifts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week       TEXT    NOT NULL,              -- 当周周日的日期 YYYY-MM-DD
  status     TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed')),
  prize      TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  claimed_at INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, week)
);

CREATE INDEX IF NOT EXISTS idx_point_gifts_user ON point_gifts(user_id, status);


-- 邮箱验证码（一封邮箱同时只有一份有效码，重发即覆盖；只存哈希不存明文）
CREATE TABLE IF NOT EXISTS email_codes (
  email      TEXT PRIMARY KEY,
  code_hash  TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 板块 ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS boards (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  slug         TEXT    NOT NULL UNIQUE,
  name         TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  icon         TEXT    NOT NULL DEFAULT '💬',
  sort_order   INTEGER NOT NULL DEFAULT 0,
  thread_count INTEGER NOT NULL DEFAULT 0,
  post_count   INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

-- 作品合集（作者把同一系列的作品归到一起）------------------------------
-- 一个作品最多属于一个合集，合集属于创建者本人；软删（deleted=1）后不再出现在任何
-- 列表里，合集下的作品只是被移出（threads.collection_id 清 0），作品本身不受影响。
-- cover / cover_thumb 和图床同一口径：只存站内路径，缩略图给列表用。
CREATE TABLE IF NOT EXISTS collections (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       TEXT    NOT NULL,
  summary     TEXT    NOT NULL DEFAULT '',
  cover       TEXT    NOT NULL DEFAULT '',
  cover_thumb TEXT    NOT NULL DEFAULT '',
  deleted     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_collections_user ON collections(user_id, updated_at DESC);

-- 主题 ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS threads (
  id                INTEGER PRIMARY KEY AUTOINCREMENT,
  board_id          INTEGER NOT NULL REFERENCES boards(id) ON DELETE CASCADE,
  author_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title             TEXT    NOT NULL,
  pinned            INTEGER NOT NULL DEFAULT 0,
  locked            INTEGER NOT NULL DEFAULT 0,
  deleted           INTEGER NOT NULL DEFAULT 0,
  views             INTEGER NOT NULL DEFAULT 0,
  reply_count       INTEGER NOT NULL DEFAULT 0,
  created_at        INTEGER NOT NULL,
  last_post_at      INTEGER NOT NULL,
  last_post_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  -- 作品来源：original（原创）/ repost（转载）；转载必须带原链接和转载说明
  source_type       TEXT    NOT NULL DEFAULT 'original',
  source_url        TEXT    NOT NULL DEFAULT '',
  source_note       TEXT    NOT NULL DEFAULT '',
  -- 封面：教程 / 资源 / 导航帖的作者上传的展示图（原图 + 缩略图），
  -- 列表瀑布流只用 cover_thumb，封面统一走 CDN 通道
  cover             TEXT    NOT NULL DEFAULT '',
  cover_thumb       TEXT    NOT NULL DEFAULT '',
  -- 所属合集：0 = 不属于任何合集；合集被删时作品退回 0，作品本身不动
  collection_id     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_threads_board ON threads(board_id, pinned DESC, last_post_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_latest ON threads(deleted, last_post_at DESC);
CREATE INDEX IF NOT EXISTS idx_threads_author ON threads(author_id, created_at DESC);
-- 注意：collection_id 的索引 idx_threads_collection 在 db.js 的 migrate() 里建，
-- 原因和下面的 posts.parent_post_id 一样：老库要先 ALTER TABLE 补列才能建索引。

-- 楼层 ---------------------------------------------------------------
CREATE TABLE IF NOT EXISTS posts (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id      INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  author_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  floor          INTEGER NOT NULL,
  parent_post_id INTEGER REFERENCES posts(id) ON DELETE SET NULL,
  content        TEXT    NOT NULL,
  deleted        INTEGER NOT NULL DEFAULT 0,
  edit_count     INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL,
  updated_at     INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_posts_thread_floor ON posts(thread_id, floor);
CREATE INDEX IF NOT EXISTS idx_posts_author ON posts(author_id, created_at DESC);
-- 注意：parent_post_id 的索引在 db.js 的 migrate() 里建，
-- 因为老库要先 ALTER TABLE 补列，这里建会报 no such column。

-- 资源详情页评论（插件帖 / 投影帖专用）-----------------------------------
-- 资源和讨论分开：帖子楼层记「必读的介绍与答疑」，评论记「看过之后随口说两句」。
-- 因此这里不设楼层号、不设楼中楼，只有一条条平铺的评论，排序按「最热 + 最新」综合。
CREATE TABLE IF NOT EXISTS thread_comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  author_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    TEXT    NOT NULL,
  deleted    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_comments_thread ON thread_comments(thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_thread_comments_author ON thread_comments(author_id, created_at DESC);

-- 评论点赞 ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS comment_likes (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  comment_id INTEGER NOT NULL REFERENCES thread_comments(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, comment_id)
);

CREATE INDEX IF NOT EXISTS idx_comment_likes_comment ON comment_likes(comment_id);

-- 评论举报（和楼层举报分开存，管理后台合并成同一个审核队列）-------------
CREATE TABLE IF NOT EXISTS comment_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  comment_id  INTEGER NOT NULL REFERENCES thread_comments(id) ON DELETE CASCADE,
  thread_id   INTEGER NOT NULL,
  reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  category    TEXT    NOT NULL DEFAULT '',
  reason      TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  handled_by  INTEGER,
  handled_at  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_comment_reports_status ON comment_reports(status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_comment_reports_dedupe ON comment_reports(comment_id, reporter_id);

-- 点赞（按楼层）-------------------------------------------------------
CREATE TABLE IF NOT EXISTS post_likes (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, post_id)
);

CREATE INDEX IF NOT EXISTS idx_post_likes_post ON post_likes(post_id);

-- 收藏（按主题）-------------------------------------------------------
CREATE TABLE IF NOT EXISTS bookmarks (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id  INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_thread ON bookmarks(thread_id);

-- 帖子打赏（推流加速）--------------------------------------------------
-- 打赏的方块直接转给作者，同时给这个帖子加一段会随时间衰减的推流助推：
-- 每条记录都参与热榜计算（2 天半衰），累计总额也用于展示「共收到多少打赏」。
CREATE TABLE IF NOT EXISTS thread_tips (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount     INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_tips_thread ON thread_tips(thread_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_thread_tips_user ON thread_tips(user_id, created_at DESC);

-- 资源收藏（启动器在线资源：模组 / 整合包等，meta 为客户端资源快照 JSON）--
CREATE TABLE IF NOT EXISTS content_favorites (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source       TEXT    NOT NULL,
  remote_id    TEXT    NOT NULL,
  content_type TEXT    NOT NULL DEFAULT '',
  meta         TEXT    NOT NULL DEFAULT '{}',
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (user_id, source, remote_id)
);

CREATE INDEX IF NOT EXISTS idx_content_favorites_user ON content_favorites(user_id);

-- 主题标签 ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS thread_tags (
  thread_id INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  tag       TEXT    NOT NULL,
  PRIMARY KEY (thread_id, tag)
);

CREATE INDEX IF NOT EXISTS idx_thread_tags_tag ON thread_tags(tag);

-- 推荐 / 置顶标签（管理员维护）---------------------------------------
CREATE TABLE IF NOT EXISTS tag_features (
  tag        TEXT PRIMARY KEY,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 用户上传的图片（相册）---------------------------------------------
CREATE TABLE IF NOT EXISTS uploads (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url        TEXT    NOT NULL,
  thumb      TEXT,
  mime       TEXT    NOT NULL DEFAULT '',
  width      INTEGER NOT NULL DEFAULT 0,
  height     INTEGER NOT NULL DEFAULT 0,
  size       INTEGER NOT NULL DEFAULT 0,
  kind       TEXT    NOT NULL DEFAULT 'img',
  meta       TEXT    NOT NULL DEFAULT '{}',
  deleted    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_uploads_user ON uploads(user_id, created_at DESC);

-- 帖子挂载的插件（插件帖）------------------------------------------------
-- 每个主题最多挂一个插件包，绑定的是发帖人自己上传的 uploads 记录。
-- 清单字段一律以服务端解开包后读到的为准，不信任客户端上报的值。
CREATE TABLE IF NOT EXISTS thread_plugins (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id   INTEGER NOT NULL UNIQUE REFERENCES threads(id) ON DELETE CASCADE,
  upload_id   INTEGER NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  plugin_id   TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  version     TEXT    NOT NULL DEFAULT '',
  author      TEXT    NOT NULL DEFAULT '',
  description TEXT    NOT NULL DEFAULT '',
  icon        TEXT    NOT NULL DEFAULT '',
  file_size   INTEGER NOT NULL DEFAULT 0,
  file_hash   TEXT    NOT NULL DEFAULT '',
  links       TEXT    NOT NULL DEFAULT '[]',  -- 作者绑定的相关链接 JSON：[{label,url}]
  downloads   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_plugins_thread ON thread_plugins(thread_id);
CREATE INDEX IF NOT EXISTS idx_thread_plugins_plugin ON thread_plugins(plugin_id);

-- 插件作品的历史版本（上传新版本留档）--------------------------------------
-- 展示与下载的始终是 thread_plugins 里那一行（最新版）；
-- 上传新版本时，旧包先原样挪进这张表留档，下载计数按版本各自累计。
CREATE TABLE IF NOT EXISTS plugin_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id   INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  upload_id   INTEGER NOT NULL UNIQUE REFERENCES uploads(id) ON DELETE CASCADE,
  uploader_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  plugin_id   TEXT    NOT NULL,
  name        TEXT    NOT NULL,
  version     TEXT    NOT NULL DEFAULT '',
  author      TEXT    NOT NULL DEFAULT '',
  description TEXT    NOT NULL DEFAULT '',
  icon        TEXT    NOT NULL DEFAULT '',
  file_size   INTEGER NOT NULL DEFAULT 0,
  file_hash   TEXT    NOT NULL DEFAULT '',
  downloads   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_plugin_versions_thread ON plugin_versions(thread_id, id DESC);

-- 帖子挂载的投影文件（投影帖）--------------------------------------------
-- 发帖人先 POST /api/upload/schematic 拿到 upload_id，再随主题一起绑定。
-- 服务端不解析投影内容，只记原文件名 / 大小 / 指纹，下载时按 uploads 里的路径发文件。
-- 一帖可以挂多份投影（主世界 / 下界等不同版本，各自命名），这里只留第一份，
-- 作为老版本启动器与列表卡片的主文件；完整清单在 thread_schematic_files。
CREATE TABLE IF NOT EXISTS thread_schematics (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL UNIQUE REFERENCES threads(id) ON DELETE CASCADE,
  upload_id  INTEGER NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL DEFAULT '',
  file_name  TEXT    NOT NULL DEFAULT '',
  file_size  INTEGER NOT NULL DEFAULT 0,
  file_hash  TEXT    NOT NULL DEFAULT '',
  links      TEXT    NOT NULL DEFAULT '[]',  -- 作者绑定的相关链接 JSON：[{label,url}]
  downloads  INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_schematics_thread ON thread_schematics(thread_id);

-- 投影帖的全部投影文件（一帖最多 8 份）------------------------------------
-- 同一个建筑经常要分维度发：主世界一份、下界一份，甚至不同比例 / 不同版本各一份。
-- 每个文件带自己的名字（label，空 = 用文件名），下载时由用户挑要哪一份。
-- thread_schematics 里的那一份也在这张表里有对应行，两边 upload_id 相同；
-- 下载计数记在本表，thread_schematics.downloads 保留为该帖的总下载数。
CREATE TABLE IF NOT EXISTS thread_schematic_files (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  upload_id  INTEGER NOT NULL UNIQUE REFERENCES uploads(id) ON DELETE CASCADE,
  label      TEXT    NOT NULL DEFAULT '',
  file_name  TEXT    NOT NULL DEFAULT '',
  file_size  INTEGER NOT NULL DEFAULT 0,
  file_hash  TEXT    NOT NULL DEFAULT '',
  downloads  INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_schematic_files_thread
  ON thread_schematic_files(thread_id, sort_order, id);

-- 教程帖标记 ---------------------------------------------------------------
-- 教程是和帖子 / 资源并列的第三种大类：存在本行即教程帖。
-- 正文目录由渲染端按标题自动生成，服务端不存目录；
-- 教程可以另挂资料附件（thread_attachments），发布流程和资源帖一样先传后绑。
CREATE TABLE IF NOT EXISTS thread_tutorials (
  thread_id  INTEGER PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL
);

-- 教程帖挂载的资料附件（一帖最多 10 个）------------------------------------
-- 发帖人先 POST /api/upload/file 拿到 upload_id，再随主题一起绑定。
-- 服务端只记原文件名 / 大小 / 指纹，下载时按 uploads 里的路径发文件。
CREATE TABLE IF NOT EXISTS thread_attachments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  upload_id  INTEGER NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  name       TEXT    NOT NULL DEFAULT '',
  file_name  TEXT    NOT NULL DEFAULT '',
  file_size  INTEGER NOT NULL DEFAULT 0,
  file_hash  TEXT    NOT NULL DEFAULT '',
  downloads  INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_attachments_thread ON thread_attachments(thread_id);

-- 方块盒子资源帖（模组 / 资源包 / 光影包 / 数据包）------------------------
-- 和插件帖、投影帖一样，一个主题挂一个作品；作品信息按 Modrinth 的项目字段存，
-- 版本单独一张表，方便作者后续补版本、启动器按版本下载。
CREATE TABLE IF NOT EXISTS thread_resources (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id   INTEGER NOT NULL UNIQUE REFERENCES threads(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL,              -- mod / resourcepack / shader / datapack
  name        TEXT    NOT NULL DEFAULT '',   -- 展示名（一般同帖子标题）
  summary     TEXT    NOT NULL DEFAULT '',   -- 一句话简介
  categories  TEXT    NOT NULL DEFAULT '[]', -- 分类标签 JSON：[string]
  license     TEXT    NOT NULL DEFAULT '',   -- 许可证（SPDX 或自定义）
  links       TEXT    NOT NULL DEFAULT '[]', -- 作者绑定的相关链接 JSON：[{label,url}]
  icon        TEXT    NOT NULL DEFAULT '',   -- 图标站内路径（/uploads/…）
  gallery     TEXT    NOT NULL DEFAULT '[]', -- 展示图 JSON：[站内路径]
  downloads   INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_resources_thread ON thread_resources(thread_id);
CREATE INDEX IF NOT EXISTS idx_thread_resources_kind ON thread_resources(kind);

-- 资源版本（一个作品可发多个版本，每个版本对应一个上传文件）----------------
CREATE TABLE IF NOT EXISTS resource_versions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  resource_id  INTEGER NOT NULL REFERENCES thread_resources(id) ON DELETE CASCADE,
  upload_id    INTEGER NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  name         TEXT    NOT NULL DEFAULT '',  -- 版本名（可空，展示时退回版本号）
  version      TEXT    NOT NULL DEFAULT '',  -- 版本号（如 1.2.0）
  game_versions TEXT   NOT NULL DEFAULT '[]',-- 支持的游戏版本 JSON：[string]
  loaders      TEXT    NOT NULL DEFAULT '[]',-- 支持的加载器 JSON：[string]（仅模组）
  release_type TEXT    NOT NULL DEFAULT 'release', -- release / beta / alpha
  changelog    TEXT    NOT NULL DEFAULT '',  -- 更新日志（Markdown）
  file_name    TEXT    NOT NULL DEFAULT '',
  file_size    INTEGER NOT NULL DEFAULT 0,
  file_hash    TEXT    NOT NULL DEFAULT '',
  downloads    INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_resource_versions_resource ON resource_versions(resource_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_resource_versions_upload ON resource_versions(upload_id);
CREATE INDEX IF NOT EXISTS idx_thread_attachments_upload ON thread_attachments(upload_id);

-- 有奖问答（与帖子 / 资源 / 教程并列的第四个大类）--------------------------
-- 发起时就把赏金从作者账户里扣下来托管在这里，避免「口头悬赏、结果不发」；
-- 作者可以挑选任意一层回答采纳，赏金当场发给那一层的作者；
-- 30 天内没人采纳的话，由服务端自动把赏金发给「点赞最多」的回答楼层，
-- 一层回答都没有才退回作者。status：open 托管中 / settled 已发放 / refunded 已退回。
CREATE TABLE IF NOT EXISTS thread_questions (
  thread_id      INTEGER PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  bounty         INTEGER NOT NULL DEFAULT 0,          -- 托管中的方块赏金
  status         TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'refunded')),
  winner_post_id INTEGER,                             -- 中奖楼层（发放后才有）
  winner_user_id INTEGER,                             -- 中奖人
  settle_source  TEXT    NOT NULL DEFAULT '',         -- author 作者采纳 / likes 到期按赞数 / refund 无人回答 / admin 管理员
  deadline       INTEGER NOT NULL DEFAULT 0,          -- 到期自动结算时间
  settled_at     INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_questions_open ON thread_questions(status, deadline);

-- 导航帖标记（与帖子 / 资源 / 教程 / 问答并列的第五个大类）-----------------------------
-- 存在本行即导航帖：用户分享一个网址，按类型固定发进「网站导航 / 服务器导航」板块，
-- 详情页提供一键打开与复制地址，讨论走和资源帖一样的平铺评论。
-- kind：website 网站导航 / server 服务器导航（服务器地址可以是 IP 或域名，不一定是网址）。
CREATE TABLE IF NOT EXISTS thread_navigations (
  thread_id  INTEGER PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  kind       TEXT    NOT NULL DEFAULT 'website' CHECK (kind IN ('website', 'server')),
  url        TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

-- 帖子轮播图（资源帖 / 导航帖的展示图，一帖最多 8 条，按 sort_order 展示）----
-- 每条可以是图床里的一张图（kind=image，upload_id/url/thumb 来自上传回执），
-- 也可以是一个 B 站视频（kind=bilibili，url 存规范化后的 BV 链接）。
-- 资源帖、导航帖发布时可带，作者之后也能整体替换。
CREATE TABLE IF NOT EXISTS thread_carousel (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id  INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  kind       TEXT    NOT NULL DEFAULT 'image' CHECK (kind IN ('image', 'bilibili')),
  upload_id  INTEGER REFERENCES uploads(id) ON DELETE SET NULL,
  url        TEXT    NOT NULL DEFAULT '',
  thumb      TEXT    NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_carousel_thread ON thread_carousel(thread_id, sort_order, id);

-- 搜索用索引表（主题标题 + 正文摘要，避免搜索时全表扫楼层）
CREATE TABLE IF NOT EXISTS thread_search (
  thread_id  INTEGER PRIMARY KEY REFERENCES threads(id) ON DELETE CASCADE,
  board_id   INTEGER NOT NULL,
  title      TEXT    NOT NULL,
  body       TEXT    NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_search_board ON thread_search(board_id);

-- 社区活动：活动期间发布的帖子和问答 ---------------------------------
-- 发布时登记一行，之后浏览 / 下载奖励都按这一行找回作者；
-- kind：post 帖子 / question 问答 / resource 资源 / tutorial 教程 / navigation 导航。
CREATE TABLE IF NOT EXISTS activity_threads (
  activity_id TEXT    NOT NULL,
  thread_id   INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind        TEXT    NOT NULL,
  created_at  INTEGER NOT NULL,
  PRIMARY KEY (activity_id, thread_id)
);

CREATE INDEX IF NOT EXISTS idx_activity_threads_user ON activity_threads(activity_id, user_id, created_at DESC);

-- 社区活动：每一笔奖励（发布 / 浏览 / 下载）---------------------------
-- 发布奖励一帖一次，用唯一索引兜底；浏览和下载按实际计数的次数逐笔记账。
CREATE TABLE IF NOT EXISTS activity_rewards (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  activity_id TEXT    NOT NULL,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  thread_id   INTEGER NOT NULL DEFAULT 0,
  kind        TEXT    NOT NULL CHECK (kind IN ('publish', 'view', 'download')),
  amount      INTEGER NOT NULL,
  note        TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_rewards_user ON activity_rewards(activity_id, user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_rewards_thread ON activity_rewards(activity_id, thread_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_activity_rewards_publish_once
  ON activity_rewards(activity_id, thread_id) WHERE kind = 'publish';

-- 站内通知（有人回复我的主题、有人 @ 我）-----------------------------
CREATE TABLE IF NOT EXISTS notifications (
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
);

CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_unread ON notifications(user_id, read_at);

-- 会员到期提醒的去重表：每位会员的「每一次到期时间」只提醒一轮（站内信 + 邮件各一次）。
-- 续费 / 升级后 member_until 变了，会按新时间再记一行，所以不会因为续费把提醒彻底吃掉。
CREATE TABLE IF NOT EXISTS member_reminders (
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  member_until INTEGER NOT NULL,              -- 这次提醒针对的到期时间（秒）
  site_at      INTEGER NOT NULL DEFAULT 0,    -- 站内信发出去的秒级时间，0 = 还没发
  mail_at      INTEGER NOT NULL DEFAULT 0,    -- 邮件发出去的秒级时间，0 = 还没发 / 没发成功
  PRIMARY KEY (user_id, member_until)
);

-- 转载认领（原创作者认领别人转载的作品，转载作者同意后作品转移给认领人）-----
-- status：pending 待处理 / approved 已转移 / rejected 已拒绝 / cancelled 已撤回或失效，
-- 每人对同一作品同时只能有一条待处理认领（部分唯一索引保证）。
CREATE TABLE IF NOT EXISTS thread_claims (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id   INTEGER NOT NULL REFERENCES threads(id) ON DELETE CASCADE,
  claimant_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  author_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message     TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'pending'
              CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  handled_at  INTEGER NOT NULL DEFAULT 0
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_thread_claims_pending
  ON thread_claims(thread_id, claimant_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_thread_claims_thread ON thread_claims(thread_id, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_thread_claims_claimant ON thread_claims(claimant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_thread_claims_author ON thread_claims(author_id, status, created_at DESC);

-- 认领沟通：认领人和转载作者在认领单里对话（处理完的认领只读）
CREATE TABLE IF NOT EXISTS thread_claim_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  claim_id   INTEGER NOT NULL REFERENCES thread_claims(id) ON DELETE CASCADE,
  sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_thread_claim_messages_claim ON thread_claim_messages(claim_id, id);

-- 举报（楼层被举报后进管理后台审核队列）---------------------------------
CREATE TABLE IF NOT EXISTS reports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id    INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  thread_id  INTEGER NOT NULL,
  reporter_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  category   TEXT    NOT NULL DEFAULT '',
  reason     TEXT    NOT NULL DEFAULT '',
  status     TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  handled_by INTEGER,
  handled_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reports_status ON reports(status, created_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_reports_dedupe ON reports(post_id, reporter_id);

-- 违禁词（管理后台「审核」页维护，命中的内容直接拦下）-------------------
-- ban_hours 是命中后自动禁言的时长，0 表示永久（需要管理员手动解除）；
-- 只检查发帖 / 回复（含修改后的内容），私信与群聊不拦。
CREATE TABLE IF NOT EXISTS banned_words (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  word        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  reason      TEXT    NOT NULL DEFAULT '',
  ban_hours   INTEGER NOT NULL DEFAULT 24,
  enabled     INTEGER NOT NULL DEFAULT 1,
  hits        INTEGER NOT NULL DEFAULT 0,
  last_hit_at INTEGER NOT NULL DEFAULT 0,
  created_by  TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_banned_words_enabled ON banned_words(enabled);

-- 好友关系（requester 向 addressee 发申请，通过后 status = accepted）-----------------
CREATE TABLE IF NOT EXISTS friendships (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  requester_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  addressee_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status       TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted')),
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  UNIQUE (requester_id, addressee_id)
);

CREATE INDEX IF NOT EXISTS idx_friendships_requester ON friendships(requester_id, status);
CREATE INDEX IF NOT EXISTS idx_friendships_addressee ON friendships(addressee_id, status);

-- 关注关系（单向，不需要对方同意：follower 关注 following）------------------
-- 和好友分开：好友要双方同意才能私信，关注只是「想持续看这个人的动态」，
-- 随时可以自己取消。个人主页显示关注数 / 粉丝数，并可按页查看名单。
CREATE TABLE IF NOT EXISTS user_follows (
  follower_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  following_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (follower_id, following_id),
  CHECK (follower_id != following_id)
);

CREATE INDEX IF NOT EXISTS idx_user_follows_following ON user_follows(following_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_user_follows_follower ON user_follows(follower_id, created_at DESC);

-- 好友私信 -------------------------------------------------------------
CREATE TABLE IF NOT EXISTS direct_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  peer_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT    NOT NULL,
  kind       TEXT    NOT NULL DEFAULT 'text',
  image      TEXT    NOT NULL DEFAULT '',
  file_url   TEXT    NOT NULL DEFAULT '',
  file_name  TEXT    NOT NULL DEFAULT '',
  file_size  INTEGER NOT NULL DEFAULT 0,
  reply_to   INTEGER NOT NULL DEFAULT 0,
  read_at    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dm_pair ON direct_messages(sender_id, peer_id, id);
CREATE INDEX IF NOT EXISTS idx_dm_inbox ON direct_messages(peer_id, read_at);

-- 免登录客服会话 -------------------------------------------------------
-- 没登录论坛的访客也能在这里找官方客服。客户端本地保存一串随机口令，
-- 服务端只存它的哈希（和登录会话一样不落明文），口令就是这段会话的凭证。
CREATE TABLE IF NOT EXISTS support_guests (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash   TEXT    NOT NULL UNIQUE,
  created_at   INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL DEFAULT 0
);

-- 免登录客服消息：sender = guest（访客自己）/ support（客服回复）----------
CREATE TABLE IF NOT EXISTS support_guest_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  guest_id   INTEGER NOT NULL REFERENCES support_guests(id) ON DELETE CASCADE,
  sender     TEXT    NOT NULL CHECK (sender IN ('guest', 'support')),
  body       TEXT    NOT NULL,
  read_at    INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_support_guest_msgs_guest ON support_guest_messages(guest_id, id);
CREATE INDEX IF NOT EXISTS idx_support_guest_msgs_unread ON support_guest_messages(sender, read_at);

-- 群聊（avatar 是群图标，空 = 客户端按群名首字显示；announcement 是群公告）----
CREATE TABLE IF NOT EXISTS chat_groups (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT    NOT NULL,
  owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  avatar       TEXT    NOT NULL DEFAULT '',
  announcement TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL
);

-- 成员已读指针：last_read_id 之前的群消息视为已读
CREATE TABLE IF NOT EXISTS chat_group_members (
  group_id     INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  last_read_id INTEGER NOT NULL DEFAULT 0,
  joined_at    INTEGER NOT NULL,
  PRIMARY KEY (group_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_group_members_user ON chat_group_members(user_id);

-- 群消息（无全局已读：未读数按各成员的 last_read_id 算）
CREATE TABLE IF NOT EXISTS group_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  group_id   INTEGER NOT NULL REFERENCES chat_groups(id) ON DELETE CASCADE,
  sender_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  body       TEXT    NOT NULL,
  kind       TEXT    NOT NULL DEFAULT 'text',
  image      TEXT    NOT NULL DEFAULT '',
  file_url   TEXT    NOT NULL DEFAULT '',
  file_name  TEXT    NOT NULL DEFAULT '',
  file_size  INTEGER NOT NULL DEFAULT 0,
  reply_to   INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_gm_group ON group_messages(group_id, id);

-- 聊天文件每周下载提取流量（week_start = 周一 0 点的 unix 秒）----------
CREATE TABLE IF NOT EXISTS chat_download_usage (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  week_start INTEGER NOT NULL,
  bytes      INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, week_start)
);

-- 用户反馈（官网/论坛页脚和启动器提交的问题反馈，管理后台处理）-----------
CREATE TABLE IF NOT EXISTS feedbacks (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     INTEGER REFERENCES users(id) ON DELETE SET NULL,
  type        TEXT    NOT NULL DEFAULT 'bug' CHECK (type IN ('bug', 'feature')),
  source      TEXT    NOT NULL DEFAULT 'web' CHECK (source IN ('web', 'launcher')),
  content     TEXT    NOT NULL,
  app_version TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  reply       TEXT    NOT NULL DEFAULT '',
  handled_by  INTEGER,
  handled_at  INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedbacks_status ON feedbacks(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_feedbacks_user ON feedbacks(user_id, created_at DESC);

-- 反馈详情页评论（对着某条反馈留言讨论，平铺无楼中楼）---------------------
-- 反馈是长期数据不会被删除，user_id 注销时置空反馈本体、级联删掉他的评论。
CREATE TABLE IF NOT EXISTS feedback_comments (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  feedback_id INTEGER NOT NULL REFERENCES feedbacks(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content     TEXT    NOT NULL,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_feedback_comments_feedback
  ON feedback_comments(feedback_id, created_at DESC);

-- 启动器诊断：崩溃报告 ------------------------------------------------------
-- 启动器闪退后把报告存在本地，下次启动经用户同意才发到这里；
-- 不用登录（/api/app/ 免人机验证），install_id 是客户端随机生成的匿名标识。
CREATE TABLE IF NOT EXISTS app_crash_reports (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  report_id      TEXT    NOT NULL,
  install_id     TEXT    NOT NULL DEFAULT '',
  app_version    TEXT    NOT NULL DEFAULT '',
  platform       TEXT    NOT NULL DEFAULT '',
  os             TEXT    NOT NULL DEFAULT '',
  os_version     TEXT    NOT NULL DEFAULT '',
  arch           TEXT    NOT NULL DEFAULT '',
  locale         TEXT    NOT NULL DEFAULT '',
  reason         TEXT    NOT NULL DEFAULT '',
  signal         TEXT    NOT NULL DEFAULT '',
  exception_code TEXT    NOT NULL DEFAULT '',
  fault_module   TEXT    NOT NULL DEFAULT '',
  thread         TEXT    NOT NULL DEFAULT '',
  phase          TEXT    NOT NULL DEFAULT '',
  page           TEXT    NOT NULL DEFAULT '',
  uptime_seconds INTEGER NOT NULL DEFAULT 0,
  crash_time     INTEGER NOT NULL DEFAULT 0,
  stack          TEXT    NOT NULL DEFAULT '',
  log_tail       TEXT    NOT NULL DEFAULT '',
  context        TEXT    NOT NULL DEFAULT '',
  status         TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'investigating', 'fixed', 'ignored')),
  note           TEXT    NOT NULL DEFAULT '',
  handled_by     INTEGER,
  handled_at     INTEGER NOT NULL DEFAULT 0,
  received_at    INTEGER NOT NULL,
  UNIQUE (install_id, report_id)
);

CREATE INDEX IF NOT EXISTS idx_app_crash_reports_status ON app_crash_reports(status, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_crash_reports_version ON app_crash_reports(app_version, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_crash_reports_install ON app_crash_reports(install_id, received_at DESC);

-- 启动器诊断：匿名使用统计 --------------------------------------------------
-- 一行一台设备（install_id），累计启动次数、会话时长；明细事件进 app_telemetry_events。
CREATE TABLE IF NOT EXISTS app_installations (
  install_id            TEXT PRIMARY KEY,
  first_seen_at         INTEGER NOT NULL,
  last_seen_at          INTEGER NOT NULL,
  launch_count          INTEGER NOT NULL DEFAULT 0,
  app_version           TEXT    NOT NULL DEFAULT '',
  platform              TEXT    NOT NULL DEFAULT '',
  os                    TEXT    NOT NULL DEFAULT '',
  os_version            TEXT    NOT NULL DEFAULT '',
  arch                  TEXT    NOT NULL DEFAULT '',
  locale                TEXT    NOT NULL DEFAULT '',
  total_session_seconds INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_app_installations_seen ON app_installations(last_seen_at DESC);

CREATE TABLE IF NOT EXISTS app_telemetry_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  install_id  TEXT    NOT NULL,
  session_id  TEXT    NOT NULL DEFAULT '',
  name        TEXT    NOT NULL,
  target      TEXT    NOT NULL DEFAULT '',
  props       TEXT    NOT NULL DEFAULT '{}',
  app_version TEXT    NOT NULL DEFAULT '',
  platform    TEXT    NOT NULL DEFAULT '',
  client_ts   INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_app_telemetry_name ON app_telemetry_events(name, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_telemetry_install ON app_telemetry_events(install_id, received_at DESC);
CREATE INDEX IF NOT EXISTS idx_app_telemetry_target ON app_telemetry_events(target, received_at DESC);

-- 联机大厅（启动器把本机开好的房间发布到这里，网页端只读邀请码）-----------
-- heartbeat_at 是最近一次心跳时间，超过 2 分钟没心跳就当作房间已关闭；
-- 客户端在房间开着的时候每 40 秒续一次期，离开房间就主动删掉这一行。
CREATE TABLE IF NOT EXISTS lobby_rooms (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title        TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  core         TEXT    NOT NULL DEFAULT 'custom',
  invite_code  TEXT    NOT NULL DEFAULT '',
  address      TEXT    NOT NULL DEFAULT '',
  game_version TEXT    NOT NULL DEFAULT '',
  loader       TEXT    NOT NULL DEFAULT '',
  mods         TEXT    NOT NULL DEFAULT '[]',
  mods_aux     TEXT    NOT NULL DEFAULT '[]',
  resource_packs TEXT  NOT NULL DEFAULT '[]',
  shader_packs TEXT    NOT NULL DEFAULT '[]',
  max_players  INTEGER NOT NULL DEFAULT 8,
  cover        TEXT    NOT NULL DEFAULT '',
  md           TEXT    NOT NULL DEFAULT '',
  modpack_mode TEXT    NOT NULL DEFAULT '' CHECK (modpack_mode IN ('', 'online', 'link')),
  modpack_name TEXT    NOT NULL DEFAULT '',
  modpack_url  TEXT    NOT NULL DEFAULT '',
  modpack_meta TEXT    NOT NULL DEFAULT '{}',
  status       TEXT    NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'playing', 'full')),
  join_count   INTEGER NOT NULL DEFAULT 0,
  heartbeat_at INTEGER NOT NULL,
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lobby_rooms_owner ON lobby_rooms(owner_id);
CREATE INDEX IF NOT EXISTS idx_lobby_rooms_active ON lobby_rooms(heartbeat_at DESC);

-- 联机分享短链（「创建分享链接」时把房间信息存进来，链接里只带一段随机房间号）-------
-- 和 lobby_rooms 一样靠心跳续命：房主联机期间每 40 秒续一次，超过 2 分钟没心跳就
-- 当作联机已结束，打开链接时网页和客户端都提示「联机可能已经结束」。
-- secret 只发给房主，续期和删除要带它，别人拿到链接也改不了这条数据。
CREATE TABLE IF NOT EXISTS lobby_shares (
  token        TEXT    PRIMARY KEY,
  secret       TEXT    NOT NULL,
  payload      TEXT    NOT NULL,
  owner_id     INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lobby_shares_heartbeat ON lobby_shares(heartbeat_at DESC);

-- 联机大厅「正在游玩」：客户端进游戏后每 40 秒上报一次，超过 2 分钟没上报就当作已经离开。
-- 房主不用落这张表（房间还在就说明房主在房间里），这里只记通过客户端进房的其他玩家。
CREATE TABLE IF NOT EXISTS lobby_players (
  room_id      INTEGER NOT NULL REFERENCES lobby_rooms(id) ON DELETE CASCADE,
  user_id      INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  joined_at    INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  PRIMARY KEY (room_id, user_id)
);

CREATE INDEX IF NOT EXISTS idx_lobby_players_heartbeat ON lobby_players(heartbeat_at DESC);

-- 联机大厅房间评论：详情页里大家对着房间留言，房主和评论者自己可以删。
-- 评论跟着房间走：房间过期下架时一并清掉（大厅房间本身就是临时的）。
CREATE TABLE IF NOT EXISTS lobby_comments (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  room_id    INTEGER NOT NULL REFERENCES lobby_rooms(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content    TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lobby_comments_room ON lobby_comments(room_id, created_at DESC);

-- 启动器首页公告（管理后台「首页公告」维护，发布后写进官网 announcement.json）--
CREATE TABLE IF NOT EXISTS announcements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT    NOT NULL,
  link       TEXT    NOT NULL DEFAULT '',
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_by TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_announcements_created ON announcements(created_at DESC);

-- 启动重要公告（带标题的 Markdown 正文，启动器启动时弹窗；同一时间只生效一条）--
CREATE TABLE IF NOT EXISTS important_announcements (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT    NOT NULL DEFAULT '',
  content    TEXT    NOT NULL,
  link       TEXT    NOT NULL DEFAULT '',
  enabled    INTEGER NOT NULL DEFAULT 1,
  created_by TEXT    NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_important_announcements_created ON important_announcements(created_at DESC);

-- 访问记录（页面浏览明细，管理后台的访问量 / 日活 / 月活都从这里算）---
-- 只记真实用户打开的 HTML 页面：接口请求、图片等静态资源和爬虫都不记。
CREATE TABLE IF NOT EXISTS visits (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  day        TEXT    NOT NULL,              -- 本地日期 YYYY-MM-DD，按天统计用
  visitor    TEXT    NOT NULL,              -- 访客指纹（IP + 浏览器标识的哈希，不存原始 IP）
  user_id    INTEGER NOT NULL DEFAULT 0,    -- 登录用户 id，游客为 0
  path       TEXT    NOT NULL,              -- 去掉查询串的页面路径
  ref        TEXT    NOT NULL DEFAULT '',   -- 来源页
  ua         TEXT    NOT NULL DEFAULT '',   -- 浏览器标识
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_visits_created ON visits(created_at);
CREATE INDEX IF NOT EXISTS idx_visits_day ON visits(day);
CREATE INDEX IF NOT EXISTS idx_visits_day_visitor ON visits(day, visitor);
CREATE INDEX IF NOT EXISTS idx_visits_path ON visits(day, path);

-- 访客档案：每个访客一行，长期保留（明细会被定期清理，累计数据靠它）---
CREATE TABLE IF NOT EXISTS visit_visitors (
  visitor       TEXT PRIMARY KEY,
  first_seen_at INTEGER NOT NULL,
  last_seen_at  INTEGER NOT NULL,
  hits          INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_visit_visitors_first ON visit_visitors(first_seen_at);

-- 默认板块（只在不存在时补齐，不会覆盖已修改的名称/排序）
INSERT OR IGNORE INTO boards (slug, name, description, icon, sort_order, created_at) VALUES
  ('general',  '综合讨论',   '关于方块盒子和 Minecraft 的任何话题',        '💬', 10, unixepoch()),
  ('help',     '使用求助',   '安装、启动失败、模组与版本问题，发帖求助',   '🧩', 20, unixepoch()),
  ('guide',    '教程与分享', '玩法心得、配置优化、整合包推荐',             '📘', 30, unixepoch()),
  ('plugin',   '插件与开发', '插件使用、开发文档、编码方块相关',           '🛠️', 40, unixepoch()),
  ('plugin-share', '插件分享', '发布和分享方块盒子插件包，下载后可在软件里一键安装', '🔌', 45, unixepoch()),
  ('schematic-share', '投影分享', '发布和分享 Litematica / WorldEdit 投影文件，下载后放进实例的 schematics 文件夹就能加载', '📐', 46, unixepoch()),
  ('tutorial-share', '教程分享', '图文 / 视频教程与攻略，支持目录、资料附件、折叠块和思维导图', '📚', 47, unixepoch()),
  ('resource-share', '资源分享', '发布和分享 Java 版模组、资源包、光影包与数据包，下载后一键装进实例', '📦', 48, unixepoch()),
  ('website-nav', '网站导航', '分享好玩的 Minecraft 网站与工具网址，点开就能直达', '🌐', 49, unixepoch()),
  ('server-nav',  '服务器导航', '分享值得一起玩的服务器地址，复制地址或一键打开就能加入', '🖥️', 51, unixepoch()),
  ('feedback', '意见建议',   '功能建议、缺陷反馈、对官网和论坛的想法',     '💡', 50, unixepoch()),
  ('chat',     '闲聊灌水',   '和方块盒子有关的轻松话题',                   '☕', 60, unixepoch());

-- 版本发布（管理后台「版本发布」维护）--------------------------------------
-- 每行一个版本：版本号 + 更新日志 + 网盘链接 + 是否现行版本。
-- 安装包文件不进库，落 config.releaseDir，库里只记文件清单与指纹；
-- 文件组只保留最新两个正式版和两个测试版，旧版本文件自动清理，
-- 版本号、更新日志与网盘链接则永久保留。
CREATE TABLE IF NOT EXISTS release_versions (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  version     TEXT    NOT NULL UNIQUE,
  notes       TEXT    NOT NULL DEFAULT '',
  link_123pan TEXT    NOT NULL DEFAULT '',
  link_quark  TEXT    NOT NULL DEFAULT '',
  link_github TEXT    NOT NULL DEFAULT '',
  enabled     INTEGER NOT NULL DEFAULT 1,
  created_by  TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_release_versions_created ON release_versions(created_at DESC);

CREATE TABLE IF NOT EXISTS release_files (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  version_id   INTEGER NOT NULL REFERENCES release_versions(id) ON DELETE CASCADE,
  platform     TEXT    NOT NULL,              -- win64 / winarm64 / linux-x64 / linux-arm64 / android / harmony / other
  filename     TEXT    NOT NULL,
  size         INTEGER NOT NULL DEFAULT 0,
  sha256       TEXT    NOT NULL DEFAULT '',
  downloads    INTEGER NOT NULL DEFAULT 0,    -- 官网/接口直链下载计数（网盘、GitHub 的不记这里）
  created_at   INTEGER NOT NULL,
  UNIQUE(version_id, filename)
);

CREATE INDEX IF NOT EXISTS idx_release_files_version ON release_files(version_id);

-- 内容翻译（启动器在线详情页「创建翻译」提交，审核通过后公开）-------------
-- 每次提交一条记录：pending（待审核）/ approved（已通过，公开显示）/ rejected（驳回）。
-- 公开展示取对应资源最近一条 approved；作者的提交永久保留，「完善翻译」预填用。
CREATE TABLE IF NOT EXISTS content_translations (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id            INTEGER REFERENCES users(id) ON DELETE SET NULL,
  source             TEXT    NOT NULL,               -- curseforge / modrinth
  project_id         TEXT    NOT NULL,               -- 资源在来源站的项目 id
  project_name       TEXT    NOT NULL DEFAULT '',    -- 资源名称快照（审核列表与通知用）
  lang               TEXT    NOT NULL DEFAULT 'zh-CN',
  summary            TEXT    NOT NULL DEFAULT '',    -- 翻译后的简介
  detail_html        TEXT    NOT NULL DEFAULT '',    -- 翻译后的详细信息（HTML）
  source_summary     TEXT    NOT NULL DEFAULT '',    -- 提交时的原文简介（审核对照用）
  source_detail_html TEXT    NOT NULL DEFAULT '',    -- 提交时的原文正文（审核对照用）
  status             TEXT    NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  review_note        TEXT    NOT NULL DEFAULT '',    -- 驳回理由 / 审核备注
  reviewed_by        INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at        INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_content_translations_lookup
  ON content_translations(source, project_id, lang, status);
CREATE INDEX IF NOT EXISTS idx_content_translations_user
  ON content_translations(user_id, created_at DESC);

-- 人数统计（官网 + 启动器共用）-------------------------------------------------
-- 每次上报存一条原始采样，查询时按时间桶现算平均值 / 峰值，不同粒度共用同一份数据。
-- subject：'server'（服务器，key 是规范化后的 host:port）/ 'lobby'（房间，key 是房间 id）。
-- 同一 subject + key 15 秒内的重复上报由接口层丢掉；server 留 30 天、lobby 留 7 天。
CREATE TABLE IF NOT EXISTS player_stat_samples (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  subject     TEXT    NOT NULL,            -- 'server' / 'lobby'
  subject_key TEXT    NOT NULL,            -- 服务器：规范化 host:port；房间：房间 id 字符串
  online      INTEGER NOT NULL,
  max_players INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_player_stat_samples_key
  ON player_stat_samples(subject, subject_key, created_at DESC);

-- ===================================================================
-- 开发者平台（/dev/、/api/dev/、/api/admin/dev/）
-- 说明见 docs/开发者平台-API.md；时间一律为 Unix 秒。
-- 全部 CREATE TABLE IF NOT EXISTS：老库启动时自动补表，重复启动不报错。
-- ===================================================================

-- 开发者应用 ---------------------------------------------------------
-- client_secret 明文只在「创建应用 / 重置密钥」时返回一次，这里只存 sha256；
-- client_secret_prefix 是明文前几位，列表里给人认「哪把钥匙」用。
-- status：active 正常 / suspended 已下架（下架后 OAuth 与 v1 接口统一拒绝）。
CREATE TABLE IF NOT EXISTS dev_apps (
  id                   INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id             INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name                 TEXT    NOT NULL,
  description          TEXT    NOT NULL DEFAULT '',
  homepage             TEXT    NOT NULL DEFAULT '',
  icon                 TEXT    NOT NULL DEFAULT '',
  callback_urls        TEXT    NOT NULL DEFAULT '[]',   -- JSON 数组，OAuth 回调白名单
  client_id            TEXT    NOT NULL UNIQUE,
  client_secret_hash   TEXT    NOT NULL,                -- sha256(client_secret)
  client_secret_prefix TEXT    NOT NULL DEFAULT '',     -- 明文前 9 位，列表里给人认
  status               TEXT    NOT NULL DEFAULT 'active', -- active | suspended
  -- 可信应用（官方站点）：只能由服务端引导逻辑写入，控制台接口不允许开发者自行设置。
  -- trusted=1 时授权页对已登录用户直接发码，不再展示同意按钮。
  trusted              INTEGER NOT NULL DEFAULT 0,
  created_at           INTEGER NOT NULL,
  updated_at           INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dev_apps_owner ON dev_apps(owner_id);
CREATE INDEX IF NOT EXISTS idx_dev_apps_status ON dev_apps(status, created_at DESC);

-- 能力申请（每个应用 × 能力一条） ------------------------------------
-- pending 待审 / approved 已通过 / rejected 已驳回（可重提）/ revoked 已收回
CREATE TABLE IF NOT EXISTS dev_app_capabilities (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id      INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  capability  TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending',
  reason      TEXT    NOT NULL DEFAULT '',        -- 申请理由
  review_note TEXT    NOT NULL DEFAULT '',        -- 审核备注
  config      TEXT    NOT NULL DEFAULT '{}',      -- JSON，能力附加配置（预留）
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE(app_id, capability)
);

CREATE INDEX IF NOT EXISTS idx_dev_caps_status ON dev_app_capabilities(status, created_at);
CREATE INDEX IF NOT EXISTS idx_dev_caps_app ON dev_app_capabilities(app_id);

-- OAuth 授权码（一次性，10 分钟） ------------------------------------
CREATE TABLE IF NOT EXISTS dev_oauth_codes (
  code           TEXT    PRIMARY KEY,
  app_id         INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri   TEXT    NOT NULL,
  scope          TEXT    NOT NULL,
  code_challenge TEXT    NOT NULL DEFAULT '',
  expires_at     INTEGER NOT NULL,
  used_at        INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dev_oauth_codes_app ON dev_oauth_codes(app_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dev_oauth_codes_expiry ON dev_oauth_codes(expires_at);

-- OAuth 令牌（只存 sha256，明文只返回一次） ---------------------------
-- user_id = 0 表示 client_credentials 应用令牌（只读 scope）。
-- kind：access 访问令牌（2 小时）/ refresh 刷新令牌（30 天，刷新即轮换）。
CREATE TABLE IF NOT EXISTS dev_tokens (
  token_hash TEXT    PRIMARY KEY,
  app_id     INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL DEFAULT 0,           -- 0 = client_credentials 应用令牌
  kind       TEXT    NOT NULL,                     -- access | refresh
  scope      TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dev_tokens_app ON dev_tokens(app_id, kind);
CREATE INDEX IF NOT EXISTS idx_dev_tokens_expiry ON dev_tokens(expires_at);

-- 网站链接专属卡片 ---------------------------------------------------
-- 域名全局唯一（小写、不带端口、不带 www 前缀差异），审核通过后才参与导航帖匹配。
CREATE TABLE IF NOT EXISTS dev_link_cards (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id      INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  domain      TEXT    NOT NULL UNIQUE,             -- 小写、不带端口，如 example.com
  title       TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  icon        TEXT    NOT NULL DEFAULT '',
  color       TEXT    NOT NULL DEFAULT '#2e7d32',  -- #rrggbb
  badge       TEXT    NOT NULL DEFAULT '',         -- 如「官方合作」
  status      TEXT    NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  review_note TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dev_link_cards_status ON dev_link_cards(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dev_link_cards_app ON dev_link_cards(app_id);

-- 平台统一登录的一次性 state（开发者平台 /dev/oauth-login.html 用）-----------
-- 用户点「使用方块盒子账号登录」时生成 state + PKCE verifier + 登录后要回的站内路径，
-- 10 分钟内有效、用一次即删；授权码回跳后由 /api/dev/oauth/platform/session 消费。
CREATE TABLE IF NOT EXISTS dev_sso_states (
  state        TEXT    PRIMARY KEY,
  app_id       INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  verifier     TEXT    NOT NULL,
  redirect_uri TEXT    NOT NULL,
  next         TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  expires_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dev_sso_states_expiry ON dev_sso_states(expires_at);

-- 游玩时长（启动器）------------------------------------------------------------
-- 每次游戏会话结束后由启动器上报一条，绑定方块盒子账号，换电脑登录也能看到同一份累计。
-- session_id 由客户端生成（UUID），UNIQUE(user_id, session_id) 保证重试上传不重复计时；
-- day 是客户端本地时区下的会话结束日（YYYY-MM-DD），hour / dow 按会话开始时间归桶，
-- 年度报告的月 / 星期 / 时段分布查询时现算，不另外维护聚合表。
CREATE TABLE IF NOT EXISTS user_playtime_sessions (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  session_id    TEXT    NOT NULL,
  day           TEXT    NOT NULL,              -- YYYY-MM-DD（客户端本地日）
  start_at      INTEGER NOT NULL,              -- unix 秒
  seconds       INTEGER NOT NULL,
  instance_name TEXT    NOT NULL DEFAULT '',
  version       TEXT    NOT NULL DEFAULT '',
  save_name     TEXT    NOT NULL DEFAULT '',
  hour          INTEGER NOT NULL DEFAULT 0,    -- 0~23（客户端本地）
  dow           INTEGER NOT NULL DEFAULT 0,    -- 0=周一 … 6=周日
  recorded_at   INTEGER NOT NULL,
  UNIQUE (user_id, session_id)
);

CREATE INDEX IF NOT EXISTS idx_playtime_user_day ON user_playtime_sessions(user_id, day);
CREATE INDEX IF NOT EXISTS idx_playtime_user_start ON user_playtime_sessions(user_id, start_at);

-- 手机扫码登录电脑端（电脑端二维码票据）------------------------------------
-- 电脑端发起时生成一条 pending 票据，二维码里只放 ticket（/qrlogin.html?t=…）。
-- 手机端扫码后置 scanned，确认后在这里存下给电脑端新建的会话令牌，
-- 电脑端轮询 status 拿到令牌即完成登录；rejected 表示手机上拒绝了这次登录。
-- 过期的票据由发起接口顺手清掉（保留一小时，方便刚过期的轮询还能认出「已过期」）。
CREATE TABLE IF NOT EXISTS qr_login_tickets (
  ticket        TEXT PRIMARY KEY,
  device        TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'pending',  -- pending / scanned / confirmed / rejected
  user_id       INTEGER NOT NULL DEFAULT 0,
  session_token TEXT NOT NULL DEFAULT '',
  ip            TEXT NOT NULL DEFAULT '',
  ua            TEXT NOT NULL DEFAULT '',
  scan_ip       TEXT NOT NULL DEFAULT '',
  scan_ua       TEXT NOT NULL DEFAULT '',
  -- 这张码是从哪种客户端扫开的：'' 默认 / wechat（微信里扫了通用码，电脑端要换微信专用码）
  scan_channel  TEXT NOT NULL DEFAULT '',
  created_at    INTEGER NOT NULL,
  expires_at    INTEGER NOT NULL,
  scanned_at    INTEGER NOT NULL DEFAULT 0,
  confirmed_at  INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_qr_login_tickets_expires ON qr_login_tickets(expires_at);

-- 邮件收件箱（用户发到方块盒子专属邮箱的信，后台 SMTP/IMAP 收进来）-------
-- 只收不回复：用户发什么内容都落库，正文超长按配置截断，附件只记文件名 / 大小。
-- (mailbox, uid) 唯一，保证同一个邮箱（或 SMTP 桶）的同一封信只入一次库。
CREATE TABLE IF NOT EXISTS mail_messages (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mailbox     TEXT    NOT NULL DEFAULT 'INBOX',
  uid         INTEGER NOT NULL,
  message_id  TEXT    NOT NULL DEFAULT '',
  from_addr   TEXT    NOT NULL DEFAULT '',
  from_name   TEXT    NOT NULL DEFAULT '',
  to_addr     TEXT    NOT NULL DEFAULT '',
  subject     TEXT    NOT NULL DEFAULT '',
  body_text   TEXT    NOT NULL DEFAULT '',
  body_html   TEXT    NOT NULL DEFAULT '',
  attachments TEXT    NOT NULL DEFAULT '[]',
  size        INTEGER NOT NULL DEFAULT 0,
  received_at INTEGER NOT NULL DEFAULT 0,
  is_read     INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  UNIQUE (mailbox, uid)
);

CREATE INDEX IF NOT EXISTS idx_mail_messages_received ON mail_messages(received_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_mail_messages_read ON mail_messages(is_read, received_at DESC);

-- 每个邮箱收到哪一封了（IMAP 的 UID 游标）；SMTP 直收不用它
-- last_error 记最近一次收取失败的原因
CREATE TABLE IF NOT EXISTS mail_inbox_state (
  mailbox         TEXT PRIMARY KEY,
  last_uid        INTEGER NOT NULL DEFAULT 0,
  last_checked_at INTEGER NOT NULL DEFAULT 0,
  last_error      TEXT    NOT NULL DEFAULT ''
);

-- 发件箱：记录论坛 / 管理后台发出去的每一封邮件（验证码、订单与会员通知、反馈回复、手动发送）
-- kind：verify 验证码 / notify 通知 / order 订单 / member 会员提醒 / feedback 反馈回复 / manual 手动发送 / other 其他
CREATE TABLE IF NOT EXISTS mail_outbox (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  kind        TEXT    NOT NULL DEFAULT 'other',
  to_addr     TEXT    NOT NULL DEFAULT '',
  subject     TEXT    NOT NULL DEFAULT '',
  body_text   TEXT    NOT NULL DEFAULT '',
  mail_from   TEXT    NOT NULL DEFAULT '',
  status      TEXT    NOT NULL DEFAULT 'sent',   -- sent 已发送 / failed 发送失败
  error       TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  sent_at     INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_mail_outbox_created ON mail_outbox(created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_mail_outbox_status ON mail_outbox(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_mail_outbox_kind ON mail_outbox(kind, created_at DESC);

-- 问卷调研：管理后台「问卷」页签发起，方块盒子启动器在右下角弹窗填答 --------
-- questions 是 JSON 数组，保存题目 / 题型 / 选项；发布后不再允许改题目，
-- 答案里存选项下标，保证历史答卷不会因为改选项文字而错位。
-- 同一时间只保留一份 active（进行中）问卷，发布新的会自动结束旧的。
CREATE TABLE IF NOT EXISTS surveys (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  title        TEXT    NOT NULL,
  description  TEXT    NOT NULL DEFAULT '',
  questions    TEXT    NOT NULL DEFAULT '[]',
  status       TEXT    NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  created_by   TEXT    NOT NULL DEFAULT '',
  created_at   INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  published_at INTEGER NOT NULL DEFAULT 0,
  closed_at    INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_surveys_status ON surveys(status, published_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_surveys_created ON surveys(created_at DESC, id DESC);

-- 一份问卷的答卷：user_id 为 0 表示匿名填答（未登录论坛账号），client_id 是启动器
-- 本机生成的稳定标识，用来防止同一个人反复提交。已注销用户的 user_id 保留，不级联删除。
CREATE TABLE IF NOT EXISTS survey_responses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  survey_id   INTEGER NOT NULL REFERENCES surveys(id) ON DELETE CASCADE,
  user_id     INTEGER NOT NULL DEFAULT 0,
  client_id   TEXT    NOT NULL DEFAULT '',
  answers     TEXT    NOT NULL DEFAULT '[]',
  created_at  INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_survey_responses_survey ON survey_responses(survey_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_survey_responses_user
  ON survey_responses(survey_id, user_id) WHERE user_id != 0;
CREATE UNIQUE INDEX IF NOT EXISTS idx_survey_responses_client
  ON survey_responses(survey_id, client_id) WHERE client_id != '';
