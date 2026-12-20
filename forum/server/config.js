import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 工程根目录（server/ 的上一级） */
export const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 读取 .env（不覆盖已存在的环境变量），格式：KEY=VALUE，支持 # 注释与引号 */
function loadEnvFile(file) {
  if (!fs.existsSync(file)) return;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!(key in process.env)) process.env[key] = value;
  }
}

loadEnvFile(path.join(ROOT_DIR, '.env'));

const env = process.env;
const num = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
};
const bool = (value, fallback) =>
  value === undefined || value === '' ? fallback : /^(1|true|yes|on)$/i.test(value);
const resolvePath = (value) => (path.isAbsolute(value) ? value : path.join(ROOT_DIR, value));

/** CDN 地址只接受 http(s)://域名[:端口]；带了路径或参数就当没填，免得静态资源改错根 */
const normalizeOrigin = (value) => {
  const raw = String(value || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  try {
    const parsed = new URL(raw);
    if (!/^https?:$/.test(parsed.protocol) || parsed.pathname !== '/' || parsed.search || parsed.hash) return '';
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
};

/**
 * 启动器首页公告文件：
 * - 显式配了 ANNOUNCEMENT_FILE 就用它；
 * - 服务器上有官网目录 /var/www/blockbox 时，默认写官网根目录的 announcement.json；
 * - 本地开发没有这个目录，就用仓库里的 方块盒子官网/announcement.json（论坛的上一级）。
 */
const SITE_DIR = '/var/www/blockbox';
const defaultAnnouncementFile = fs.existsSync(SITE_DIR)
  ? path.join(SITE_DIR, 'announcement.json')
  : path.resolve(ROOT_DIR, '..', 'announcement.json');

const cdnBaseValue = normalizeOrigin(env.CDN_BASE);

/** 对外地址（去掉结尾斜杠）；用来判断站点是否已经全站 HTTPS */
const publicOrigin = (env.PUBLIC_ORIGIN || '').replace(/\/+$/, '');

/** 去掉结尾斜杠，空值保持空串 */
const origin = (value) => String(value || '').trim().replace(/\/+$/, '');

/**
 * 登录回跳 allowlist：只认 origin（协议 + 域名 + 端口），
 * 写成 https://skin.mcblockbox.top/ 也归一成 https://skin.mcblockbox.top。
 */
const allowOrigins = (value) =>
  String(value || '')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean)
    .map((item) => {
      try {
        const parsed = new URL(item);
        if (!/^https?:$/.test(parsed.protocol)) return '';
        return parsed.origin;
      } catch {
        return '';
      }
    })
    .filter((item, index, list) => item && list.indexOf(item) === index);

// 第三方登录（GitHub / LittleSkin OAuth 2.0 / QuickAuth）：
// 没填客户端 ID / Secret 的应用视为未启用，登录页和启动器会自动隐藏对应入口。
// 回调地址固定为 <对外地址>/oauth/callback/<provider>，需要在各平台应用后台原样登记。
const littleskinBase = origin(env.LITTLESKIN_BASE_URL) || 'https://littleskin.cn';
// QuickAuth（qauth.cn）：一个应用同时接通微信 / QQ 等登录方式，
// 授权页按 type 区分，回调统一落 /oauth/callback/<provider>。
const qauthBase = origin(env.QAUTH_API_BASE) || 'https://api.qauth.cn';
const oauthProvider = (id, defaults) => ({
  id,
  name: defaults.name || id,
  // oauth2 = 标准授权码流（GitHub / LittleSkin / 拾木空间）；qauth = QuickAuth 的 code 直换资料
  kind: defaults.kind || 'oauth2',
  // QuickAuth 的授权方式（wechat / qq），也是接口里的 type 参数
  authType: defaults.authType || id,
  // QuickAuth 微信的调用方式：miniprogram（免费） / offiaccount / oplatform
  detailType: String(env[`${id.toUpperCase()}_OAUTH_DETAIL_TYPE`] || '').trim() || defaults.detailType || '',
  // QuickAuth 的应用凭据：可按登录方式单独配一套（每种方式一个应用时用），
  // 不配就回退到全局 QAUTH_APP_KEY / QAUTH_SECRET（一个应用同时开多种方式时用）
  appKey: String(env[`${id.toUpperCase()}_QAUTH_APP_KEY`] || '').trim() || defaults.appKey || '',
  secret: String(env[`${id.toUpperCase()}_QAUTH_SECRET`] || '').trim() || defaults.secret || '',
  clientId: String(env[`${id.toUpperCase()}_OAUTH_CLIENT_ID`] || '').trim(),
  clientSecret: String(env[`${id.toUpperCase()}_OAUTH_CLIENT_SECRET`] || ''),
  scope: String(env[`${id.toUpperCase()}_OAUTH_SCOPE`] || defaults.scope).trim(),
  // scope 的分隔符：多数服务商用空格，拾木空间按英文逗号切
  scopeSeparator: defaults.scopeSeparator || ' ',
  // 公共客户端：没有 client_secret，必须走 PKCE（S256）
  pkce: defaults.pkce === true || String(env[`${id.toUpperCase()}_OAUTH_PKCE`] || '').trim() === '1',
  authorizeUrl: origin(env[`${id.toUpperCase()}_OAUTH_AUTHORIZE_URL`]) || defaults.authorizeUrl,
  tokenUrl: origin(env[`${id.toUpperCase()}_OAUTH_TOKEN_URL`]) || defaults.tokenUrl,
  userUrl: origin(env[`${id.toUpperCase()}_OAUTH_USER_URL`]) || defaults.userUrl,
  emailsUrl: origin(env[`${id.toUpperCase()}_OAUTH_EMAILS_URL`]) || defaults.emailsUrl || '',
});

export const config = {
  host: env.HOST || '127.0.0.1',
  port: num(env.PORT, 3210),

  siteName: env.SITE_NAME || '方块盒子论坛',
  siteDesc:
    env.SITE_DESC ||
    '方块盒子玩家社区：使用求助、玩法分享、插件开发与建议反馈',

  dbPath: resolvePath(env.DB_PATH || 'data/forum.db'),
  uploadDir: resolvePath(env.UPLOAD_DIR || 'data/uploads'),
  webDir: resolvePath(env.WEB_DIR || 'web'),

  // 启动器公告文件：管理后台的「首页公告 / 启动重要公告」发布后都写到这里，客户端会定时拉取。
  // 默认 /var/www/blockbox/announcement.json（服务器）或仓库里的那份（本地）。
  announcementFile: env.ANNOUNCEMENT_FILE ? resolvePath(env.ANNOUNCEMENT_FILE) : defaultAnnouncementFile,

  publicOrigin,

  // 第三方登录：PUBLIC_ORIGIN 是生成回调地址的首选；本机调试没填时按请求的 Host 现算。
  oauth: {
    publicBase: origin(env.OAUTH_PUBLIC_BASE) || origin(env.PUBLIC_ORIGIN),
    stateTtl: Math.max(120, num(env.OAUTH_STATE_TTL, 600)),
    deviceTtl: Math.max(120, num(env.OAUTH_DEVICE_TTL, 600)),
    // 第三方账号没有对应方块盒子账号时，等用户选「注册新账号 / 绑定现有账号」的有效期
    pendingTtl: Math.max(120, num(env.OAUTH_PENDING_TTL, 900)),
    deviceInterval: Math.max(2, num(env.OAUTH_DEVICE_INTERVAL, 3)),
    // QuickAuth：AppKey 和 UserSecretKey 都在 qauth.cn 的用户中心里生成，
    // 只在服务端使用；回调地址要在 QuickAuth 应用后台填 <对外地址>/oauth/callback/<provider>。
    qauth: {
      appKey: String(env.QAUTH_APP_KEY || '').trim(),
      secret: String(env.QAUTH_SECRET || '').trim(),
      apiBase: qauthBase,
    },
    providers: {
      github: oauthProvider('github', {
        name: 'GitHub',
        scope: 'read:user user:email',
        authorizeUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        userUrl: 'https://api.github.com/user',
        emailsUrl: 'https://api.github.com/user/emails',
      }),
      littleskin: oauthProvider('littleskin', {
        name: 'LittleSkin',
        scope: 'User.Read',
        authorizeUrl: `${littleskinBase}/oauth/authorize`,
        tokenUrl: `${littleskinBase}/oauth/token`,
        userUrl: `${littleskinBase}/api/user`,
        emailsUrl: '',
      }),
      // 拾木空间（mcimg.com）：申请的是「公共客户端」，只有 client_id、没有 secret，
      // 所以固定用 PKCE；scope 按他们的约定用英文逗号分隔。
      // 回调地址要在拾木空间的应用后台登记：<对外地址>/oauth/callback/shimu
      shimu: oauthProvider('shimu', {
        name: '拾木空间',
        scope: 'user:info',
        scopeSeparator: ',',
        pkce: true,
        authorizeUrl: 'https://www.mcimg.com/oauth/authorize',
        tokenUrl: 'https://www.mcimg.com/shimu/api/oauth/token',
        userUrl: 'https://www.mcimg.com/shimu/api/oauth/userinfo',
        emailsUrl: '',
      }),
      // QuickAuth 微信扫码：默认走小程序模式（免费），要换公众号 / 开放平台就设
      // WECHAT_OAUTH_DETAIL_TYPE=offiaccount|oplatform（这两项需要 QuickAuth 订阅会员）。
      // 小程序模式要应用主体已认证，没认证时 QuickAuth 只回一段 JSON 报错、出不来二维码，
      // 这种情况服务端会自动往下试别的调用方式（见 lib/oauth.js 的 pickQauthDetailType）。
      // 回调地址在 QuickAuth 应用后台登记：<对外地址>/oauth/callback/wechat
      wechat: oauthProvider('wechat', {
        name: '微信',
        kind: 'qauth',
        authType: 'wechat',
        detailType: 'miniprogram',
      }),
      // QuickAuth QQ 登录：回调地址 <对外地址>/oauth/callback/qq
      qq: oauthProvider('qq', {
        name: 'QQ',
        kind: 'qauth',
        authType: 'qq',
      }),
    },
  },

  // CDN：把公开资源（/assets/ 静态文件、/uploads/ 图片）交给 CDN 域名去发。
  // 只填协议 + 域名，例如 https://cdn.mcblockbox.top；留空表示仍由论坛自己提供。
  cdnBase: normalizeOrigin(env.CDN_BASE),
  allowedOrigins: (env.ALLOWED_ORIGINS || '')
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter(Boolean),

  // 登录回跳白名单：这些源站允许用绝对地址做 next（皮肤站 / 开发者平台统一登录）。
  // 留空表示只接受站内相对路径，行为和以前完全一样。
  loginNextAllow: allowOrigins(env.LOGIN_NEXT_ALLOW),

  // 开发者平台官方应用（论坛统一登录的服务端凭据）：
  // 启动时自动登记为 trusted 应用，secret 明文存 meta 表的 dev_platform_oauth_secret。
  devPlatform: {
    clientId: String(env.DEV_PLATFORM_CLIENT_ID || '').trim() || 'bbx_devplatformofficial00',
    clientSecret: String(env.DEV_PLATFORM_CLIENT_SECRET || ''),
  },

  sessionDays: num(env.SESSION_DAYS, 30),
  // 会话 Cookie 的域：留空 = 主机级（forum.mcblockbox.top 自己用）；
  // 填 .mcblockbox.top = 所有子站共用登录态（皮肤站 skin.mcblockbox.top 就靠它）
  cookieDomain: String(env.COOKIE_DOMAIN || '').trim(),
  registerOpen: bool(env.REGISTER_OPEN, true),
  // 注册时必须填邮箱并收验证码：关掉才退回「邮箱选填、不验证」的老规矩。
  // 开启前要先把 SMTP_* / MAIL_FROM 配好，否则用户收不到验证码也就注册不了
  registerEmailRequired: bool(env.REGISTER_EMAIL_REQUIRED, true),
  trustProxy: bool(env.TRUST_PROXY, false),
  // 对外地址是 https 时默认给会话 Cookie 加 Secure（没显式配 SECURE_COOKIE 的话），
  // 免得漏配一项就让登录 Cookie 在纯 HTTP 下也能被发出去
  secureCookie: bool(env.SECURE_COOKIE, publicOrigin.startsWith('https://')),
  logRequests: bool(env.LOG_REQUESTS, true),

  // 访问统计：记录页面浏览、统计日活 / 月活。
  // 明细保留天数决定能查多久的趋势（默认 400 天，够算月活和同比）；
  // 盐值换了以后旧访客会被当成新访客，换之前请想清楚。
  visitTracking: bool(env.VISIT_TRACKING, true),
  visitRetentionDays: Math.max(7, num(env.VISIT_RETENTION_DAYS, 400)),
  visitSalt: env.VISIT_SALT || 'blockbox-forum',

  maxBodyBytes: num(env.MAX_BODY_BYTES, 256 * 1024),
  maxAvatarBytes: num(env.MAX_AVATAR_BYTES, 512 * 1024),
  maxCoverBytes: num(env.MAX_COVER_BYTES, 3 * 1024 * 1024),
  maxImageBytes: num(env.MAX_IMAGE_BYTES, 5 * 1024 * 1024),
  // 聊天（私聊 / 群聊）发送的文件上限，图片与文件统一 5MB
  maxChatFileBytes: num(env.MAX_CHAT_FILE_BYTES, 5 * 1024 * 1024),
  // 反馈页一键上传的运行日志上限：启动器单份日志 4MB，加上导出头留些裕量
  maxLogBytes: num(env.MAX_LOG_BYTES, 5 * 1024 * 1024),
  // 聊天文件每周下载提取流量（按自然周，周一 0 点重置），下载自己发的文件不计
  chatWeeklyQuotaBytes: num(env.CHAT_WEEKLY_QUOTA_BYTES, 30 * 1024 * 1024),
  // 论坛插件帖的插件包（.BlockBox，实为 zip）上限
  maxPluginBytes: num(env.MAX_PLUGIN_BYTES, 20 * 1024 * 1024),
  // 论坛投影帖的投影文件（.litematic / .schem 等）上限，大建筑投影动辄几十 MB
  maxSchematicBytes: num(env.MAX_SCHEMATIC_BYTES, 50 * 1024 * 1024),
  // 教程帖的资料附件（pdf / zip 等）单个上限，与投影一致给 50MB
  maxFileBytes: num(env.MAX_FILE_BYTES, 50 * 1024 * 1024),
  // 资源分享（模组 / 资源包 / 光影包 / 数据包）单个文件上限：模组与光影包常见上百 MB
  maxResourceBytes: num(env.MAX_RESOURCE_BYTES, 300 * 1024 * 1024),
  // 教程帖资料附件的扩展名白名单（小写、不带点；压缩包 + 常用文档）
  attachmentExts: (env.ATTACHMENT_EXTS || 'pdf,zip,rar,7z,txt,md,json,csv,log,mp3,wav,ogg')
    .split(',')
    .map((ext) => ext.trim().toLowerCase().replace(/^\./, ''))
    .filter(Boolean),
  // 版本发布的安装包上限（Windows 安装版接近 100MB，留裕量）
  maxReleaseFileBytes: num(env.MAX_RELEASE_FILE_BYTES, 300 * 1024 * 1024),
  // 版本安装包目录：管理后台上传，官网与启动器经 /releases/files/<版本>/<文件名> 下载
  releaseDir: resolvePath(env.RELEASE_DIR || 'data/releases'),
  // 官网安装包下载限速：每个下载请求最多多少 KB/s（0 表示不限速）。
  // 官网直链和启动器应用内更新都算在内，用来压住服务器出口带宽与月流量。
  downloadRateLimitKb: Math.max(0, num(env.DOWNLOAD_RATE_LIMIT_KB, 400)),
  // 启动器直链前缀：拼进 /api/app/releases 的 browser_download_url，让安装包下载走 CDN。
  // 优先显式配置；没配则沿用 CDN 域名，再退到论坛自身对外地址；都为空时给相对路径
  publicDownloadsBase:
    normalizeOrigin(env.PUBLIC_DOWNLOADS_BASE) || cdnBaseValue || (env.PUBLIC_ORIGIN || '').replace(/\/+$/, ''),
  // 官网一键下载的验证跳转域（与论坛同域才能复用已过验证的 Cookie）。
  // 优先显式配置；没配则用论坛对外地址，再退到 CDN 域名
  publicGateBase:
    normalizeOrigin(env.PUBLIC_GATE_BASE) || (env.PUBLIC_ORIGIN || '').replace(/\/+$/, '') || cdnBaseValue,

  // 图片处理：原图长边上限、缩略图长边上限、头像边长
  imageMaxDimension: num(env.MAX_IMAGE_DIMENSION, 2560),
  thumbSize: num(env.THUMB_SIZE, 520),
  avatarSize: num(env.AVATAR_SIZE, 256),
  coverMaxDimension: num(env.MAX_COVER_DIMENSION, 1920),

  adminBootstrapUser: (env.ADMIN_BOOTSTRAP_USER || '').trim(),
  adminBootstrapPass: env.ADMIN_BOOTSTRAP_PASS || '',

  // 官方客服账号：第一次启动时自动创建，之后每位玩家默认和它成为好友，
  // 用户在聊天页直接提问，管理员在管理后台「客服消息」里以它的身份回复。
  // 用户名只在创建时用一次，改昵称/头像请在管理后台的用户管理里改。
  support: {
    username: (env.SUPPORT_USERNAME || 'blockbox_support').trim(),
    displayName: (env.SUPPORT_DISPLAY_NAME || '方块盒子官方客服').trim(),
    bio: (
      env.SUPPORT_BIO ||
      '使用方块盒子遇到问题？直接在聊天里留言，客服会尽快回复。'
    ).trim(),
  },

  // 官方全用户群：第一次启动时自动创建（群主挂靠在官方客服账号上），
  // 之后每位玩家都默认在这个群里，聊天页打开就能看到；玩家不能退出。
  // 群名只在创建时用一次，改了配置也不会多建一个群。
  officialGroup: {
    name: (env.OFFICIAL_GROUP_NAME || '方块盒子全用户讨论群').trim(),
    welcome: (
      env.OFFICIAL_GROUP_WELCOME ||
      '欢迎来到方块盒子全用户讨论群！这里是所有玩家的公共聊天室，使用心得、问题求助都可以在这里聊，请互相友好交流～'
    ).trim(),
  },

  // 人机验证（滑块拼图）：进站先过一道验证，通过后一段时间内不再打扰。
  // 网页端和启动器共用同一套接口，启动器用 X-Human-Token 请求头带令牌。
  // 自测 / 接口脚本可以把 HUMAN_CHECK 设成 0 关掉，省得每次都要过验证。
  humanCheck: {
    enabled: bool(env.HUMAN_CHECK, true),
    // 通过后免验多少小时
    ttlHours: Math.max(0.5, num(env.HUMAN_CHECK_TTL_HOURS, 8)),
    // 签名密钥：不配的话每次重启都会换一把，旧令牌随之失效
    secret: env.HUMAN_CHECK_SECRET || '',
  },

  // 方块充值（源开易支付 https://pay.ykmcn.com/doc/index.html）。
  // 用的是 V1 接口：页面跳转支付 submit.php + 主动查单 api.php?act=order，签名 MD5。
  // 没填商户号 / 密钥、或 PAY_ENABLED=0 时视为未开放，客户端和网页会自动隐藏购买入口。
  pay: {
    enabled: bool(env.PAY_ENABLED, true) && !!(env.PAY_PID && env.PAY_KEY),
    // 支付网关，换服务商时只改这一行；不要带结尾斜杠
    gateway: origin(env.PAY_GATEWAY) || 'https://pay.ykmcn.com',
    pid: String(env.PAY_PID || '').trim(),
    // 商户密钥（后台「API信息」里那串），只留在服务端，绝不能下发到客户端
    key: String(env.PAY_KEY || '').trim(),
    // 支付方式：留空表示不指定，跳转收银台让用户自己选；填 alipay 或 wxpay 可直达
    types: (env.PAY_TYPES || '')
      .split(',')
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
    // 异步通知 / 跳转回站用的公网地址：优先 PAY_NOTIFY_BASE，其次 PUBLIC_ORIGIN
    notifyBase: origin(env.PAY_NOTIFY_BASE) || origin(env.PUBLIC_ORIGIN),
    // 一笔订单多久内还允许主动查单（秒），超过就只等回调，不再打支付方接口
    orderTtl: Math.max(60, num(env.PAY_ORDER_TTL, 30 * 60)),
  },

  // 会员到期提醒：到期前多少天开始发站内信 + 邮件（0 = 关闭）。
  // 同一次到期时间只提醒一次，续费后按新的到期时间再提醒。
  memberRemindDays: Math.max(0, Math.min(30, num(env.MEMBER_REMIND_DAYS, 3))),

  // 邮件发送（邮箱验证码用）：SMTP_HOST 留空表示不启用，相关接口会明确提示未配置。
  // 465 端口用隐式 TLS（SMTP_SECURE=1）；587 端口配 SMTP_SECURE=0，会自动升级 STARTTLS
  smtpHost: (env.SMTP_HOST || '').trim(),
  smtpPort: num(env.SMTP_PORT, 465),
  smtpSecure: bool(env.SMTP_SECURE, true),
  smtpUser: (env.SMTP_USER || '').trim(),
  smtpPass: env.SMTP_PASS || '',
  mailFrom: (env.MAIL_FROM || '').trim(),
  // 外部 SMTP 服务器用自签名证书时设 1（连本机 Postfix 不用配，自动信任）
  smtpAllowSelfSigned: bool(env.SMTP_ALLOW_SELF_SIGNED, false),

  // 邮件收件（IMAP）：用户把问题发到方块盒子的专属邮箱，后台定时收进管理后台「邮件」页。
  // IMAP_HOST 留空表示不收信；QQ / 163 邮箱填 imap.qq.com / imap.163.com，
  // IMAP_PASS 填授权码（不是登录密码），邮箱设置里要把 IMAP 服务打开。
  imapHost: (env.IMAP_HOST || '').trim(),
  imapPort: num(env.IMAP_PORT, 993),
  imapSecure: bool(env.IMAP_SECURE, true),
  imapUser: (env.IMAP_USER || '').trim(),
  imapPass: env.IMAP_PASS || '',
  imapMailbox: (env.IMAP_MAILBOX || 'INBOX').trim() || 'INBOX',
  // 外部 IMAP 服务器用自签名证书时设 1（连本机回环地址自动信任）
  imapAllowSelfSigned: bool(env.IMAP_ALLOW_SELF_SIGNED, false),
  // 展示在管理后台 / 文档里的收件地址，不填就显示 IMAP_USER
  mailInboxAddress: (env.MAIL_INBOX_ADDRESS || '').trim(),
  // 收信频率（秒）、每轮最多收几封、首次启用只回捞最近几封
  mailInboxPollSeconds: Math.max(30, num(env.MAIL_INBOX_POLL_SECONDS, 120)),
  mailInboxMaxPerPoll: Math.max(1, num(env.MAIL_INBOX_MAX_PER_POLL, 50)),
  mailInboxBackfill: Math.max(1, num(env.MAIL_INBOX_BACKFILL, 20)),
  // 单封邮件正文最多存多少字节（纯文本 / HTML 各自截断，附件只记名字和大小）
  mailInboxMaxBodyBytes: Math.max(4096, num(env.MAIL_INBOX_MAX_BODY_BYTES, 256 * 1024)),

  // 服务器直接收信（内置 SMTP 服务）：按域名 MX 记录直接监听 25 端口，
  // 收下发给 support@mcblockbox.top 的邮件，投递即入管理后台「邮件」。
  // SMTP_IN_ENABLED=1 才启动；25 端口被 Postfix 占用或没有权限时启动日志会给出提示。
  smtpInEnabled: bool(env.SMTP_IN_ENABLED, false),
  smtpInHost: (env.SMTP_IN_HOST || '0.0.0.0').trim(),
  smtpInPort: num(env.SMTP_IN_PORT, 25),
  // 允许收信的地址，逗号分隔；支持 support+任意后缀@ 的别名
  smtpInAddresses: (env.SMTP_IN_ADDRESSES || 'support@mcblockbox.top').trim(),
  // EHLO 时回报的主机名（一般填收信域名）
  smtpInBanner: (env.SMTP_IN_BANNER || 'mcblockbox.top').trim(),
  smtpInMaxBytes: Math.max(65536, num(env.SMTP_IN_MAX_BYTES, 20 * 1024 * 1024)),
  smtpInMaxConnections: Math.max(1, num(env.SMTP_IN_MAX_CONNECTIONS, 50)),
  smtpInTimeoutSeconds: Math.max(30, num(env.SMTP_IN_TIMEOUT_SECONDS, 300)),

  // 服务器管理（管理后台「服务器」页）：允许浏览和编辑哪些目录（绝对路径，多个用英文逗号隔开）。
  // 留空 = 不开启；开启后也只能读写这些目录里的文本文件，路径不能越出这些目录。
  serverAdmin: {
    roots: String(env.SERVER_ADMIN_ROOTS || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean),
    maxFileBytes: Math.max(4096, num(env.SERVER_ADMIN_MAX_FILE_BYTES, 512 * 1024)),
  },
};
