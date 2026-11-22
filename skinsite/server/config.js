import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 皮肤站根目录（server/ 的上一级） */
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
const origin = (value) => String(value || '').trim().replace(/\/+$/, '');
const resolvePath = (value) => (path.isAbsolute(value) ? value : path.join(ROOT_DIR, value));

/**
 * 论坛数据库：皮肤站复用论坛的账号与会话表（sessions / users）。
 * 浏览器登录优先走论坛 OAuth（皮肤站自己的 bbs_sid 会话）；
 * 老部署没有开发者平台时，回退成「论坛 Cookie + next 回跳」。
 */
const forumDir = path.resolve(ROOT_DIR, '..', 'forum');

const publicOrigin = origin(env.PUBLIC_ORIGIN) || `http://127.0.0.1:${num(env.PORT, 3211)}`;
const forumBaseUrl = origin(env.FORUM_BASE_URL) || 'http://127.0.0.1:3210';
const secureCookie = bool(env.SECURE_COOKIE, false) || publicOrigin.startsWith('https:');

export const config = {
  host: env.HOST || '127.0.0.1',
  port: num(env.PORT, 3211),

  siteName: env.SITE_NAME || '方块盒子皮肤站',
  siteDesc: env.SITE_DESC || '与方块盒子论坛账号互通的第三方 Minecraft 皮肤与账户平台',
  siteVersion: '0.1.0',

  // 站点对外地址：生成 Yggdrasil 材质地址、登录回跳地址时使用。
  // 正式服务器填 https://skin.mcblockbox.top
  publicOrigin,
  // 论坛地址：OAuth 授权 / 换令牌 / 读资料，以及不可用时的旧登录页
  forumBaseUrl,
  // 启动器下载页（官网）与论坛地址，前端「关于 / 启动器」区块用
  launcherDownloadUrl: origin(env.LAUNCHER_DOWNLOAD_URL) || 'https://mcblockbox.top/download.html',

  dbPath: resolvePath(env.DB_PATH || path.join(forumDir, 'data', 'forum.db')),
  dataDir: resolvePath(env.DATA_DIR || 'data'),
  webDir: resolvePath(env.WEB_DIR || 'web'),
  // 皮肤文件目录：按内容哈希存放，两个账号传同一张图只占一份空间
  skinDir: resolvePath(env.SKIN_DIR || 'data/textures'),
  keyFile: resolvePath(env.KEY_FILE || 'data/yggdrasil-key.pem'),

  /**
   * 论坛 OAuth 登录（统一登录设计 §3）：
   * - 皮肤站启动时自动在论坛开发者平台登记官方应用，拿到 client_id / secret；
   * - 浏览器走「授权码 + PKCE」，回调后建立皮肤站自己的会话（bbs_sid），
   *   不再依赖两个子域共享 bbf_sid。
   * 任何一项不可用（论坛太旧 / 手动关闭）都会自动回退旧论坛登录页。
   */
  forumOAuth: {
    enabled: bool(env.FORUM_OAUTH_ENABLED, true),
    // 留空 = 用 skin_meta 里记住的凭据，再没有就自动生成并写回
    clientId: String(env.FORUM_OAUTH_CLIENT_ID || '').trim(),
    clientSecret: String(env.FORUM_OAUTH_CLIENT_SECRET || '').trim(),
    // 必须与论坛里该应用登记的回调白名单完全一致
    redirectUri: origin(env.FORUM_OAUTH_REDIRECT_URI) || `${publicOrigin}/oauth/forum/callback`,
    scope: String(env.FORUM_OAUTH_SCOPE || '').trim() || 'user:read',
    authorizeUrl: origin(env.FORUM_OAUTH_AUTHORIZE_URL) || `${forumBaseUrl}/dev/authorize.html`,
    tokenUrl: origin(env.FORUM_OAUTH_TOKEN_URL) || `${forumBaseUrl}/api/dev/oauth/token`,
    userinfoUrl: origin(env.FORUM_OAUTH_USERINFO_URL) || `${forumBaseUrl}/api/dev/oauth/userinfo`,
    // state 一次性，默认 10 分钟；与论坛授权码有效期一致
    stateTtl: Math.max(60, num(env.FORUM_OAUTH_STATE_TTL, 600)),
    // 请求论坛的超时（毫秒）
    timeoutMs: Math.max(1000, num(env.FORUM_OAUTH_TIMEOUT_MS, 10000)),
  },

  // 皮肤站自己的会话 Cookie（OAuth 登录后下发）；旧版论坛 Cookie 仍兼容读取
  skinSessionCookie: String(env.SKIN_SESSION_COOKIE || '').trim() || 'bbs_sid',
  skinSessionDays: Math.max(1, num(env.SKIN_SESSION_DAYS, 30)),
  secureCookie,

  // 旧版论坛会话 Cookie（两个站同域部署时由论坛按 Domain=... 下发）
  sessionCookie: env.SESSION_COOKIE || 'bbf_sid',
  // 皮肤站写 Cookie 时用的父域；留空表示不跨子域（本地开发默认留空即可，
  // 浏览器 Cookie 不区分端口，127.0.0.1:3210 的登录态在 3211 也能直接读到）
  cookieDomain: String(env.COOKIE_DOMAIN || '').trim(),
  // 允许跨站调用皮肤站接口的来源（比如官网 / 论坛页面里的皮肤卡片）
  trustedOrigins: (env.TRUSTED_ORIGINS || '')
    .split(',')
    .map((item) => origin(item))
    .filter(Boolean),

  maxBodyBytes: num(env.MAX_BODY_BYTES, 64 * 1024),
  maxSkinBytes: num(env.MAX_SKIN_BYTES, 1024 * 1024),
  maxCapeBytes: num(env.MAX_CAPE_BYTES, 512 * 1024),

  // Yggdrasil：accessToken 有效期（秒），默认 30 天；刷新时续期
  tokenTtl: Math.max(3600, num(env.TOKEN_TTL, 30 * 86400)),
  // 进入服务器后 hasJoined 的有效窗口（秒），Mojang 默认 30 秒，这里给宽一点
  joinTtl: Math.max(30, num(env.JOIN_TTL, 120)),

  // 站点域名白名单：反应到 Yggdrasil meta 的 skinDomains，客户端据此决定哪些域名的材质值得信任
  skinDomains: (env.SKIN_DOMAINS || 'skin.mcblockbox.top,.mcblockbox.top,127.0.0.1,localhost')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean),

  // 允许在「未登录 → 登录 → 回跳」流程里使用的回跳地址（防止开放重定向）
  loginNextAllow: (env.LOGIN_NEXT_ALLOW || '')
    .split(',')
    .map((item) => origin(item))
    .filter(Boolean),

  trustProxy: bool(env.TRUST_PROXY, false),
  logRequests: bool(env.LOG_REQUESTS, true),

  // 首页 / 关于页展示的社区入口
  links: {
    forum: origin(env.FORUM_LINK) || 'https://forum.mcblockbox.top',
    website: origin(env.WEBSITE_LINK) || 'https://mcblockbox.top',
    github: origin(env.GITHUB_LINK) || 'https://github.com/Juanyun0601/BlockBox',
  },
};

export { forumDir };
