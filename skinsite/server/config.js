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
 * 论坛数据库：皮肤站直接复用论坛的账号与会话表（sessions / users），
 * 所以论坛登录后皮肤站天然就是登录状态，不需要再做一次授权。
 */
const forumDir = path.resolve(ROOT_DIR, '..', 'forum');

export const config = {
  host: env.HOST || '127.0.0.1',
  port: num(env.PORT, 3211),

  siteName: env.SITE_NAME || '方块盒子皮肤站',
  siteDesc: env.SITE_DESC || '与方块盒子论坛账号互通的第三方 Minecraft 皮肤与账户平台',
  siteVersion: '0.1.0',

  // 站点对外地址：生成 Yggdrasil 材质地址、登录回跳地址时使用。
  // 正式服务器填 https://skin.mcblockbox.top
  publicOrigin: origin(env.PUBLIC_ORIGIN) || `http://127.0.0.1:${num(env.PORT, 3211)}`,
  // 论坛地址：未登录时把用户送去论坛登录，登录完再带回来（论坛登录页支持 ?next=）
  forumBaseUrl: origin(env.FORUM_BASE_URL) || 'http://127.0.0.1:3210',
  // 启动器下载页（官网）与论坛地址，前端「关于 / 启动器」区块用
  launcherDownloadUrl: origin(env.LAUNCHER_DOWNLOAD_URL) || 'https://mcblockbox.top/download.html',

  dbPath: resolvePath(env.DB_PATH || path.join(forumDir, 'data', 'forum.db')),
  dataDir: resolvePath(env.DATA_DIR || 'data'),
  webDir: resolvePath(env.WEB_DIR || 'web'),
  // 皮肤文件目录：按内容哈希存放，两个账号传同一张图只占一份空间
  skinDir: resolvePath(env.SKIN_DIR || 'data/textures'),
  keyFile: resolvePath(env.KEY_FILE || 'data/yggdrasil-key.pem'),

  // 论坛会话 Cookie（两个站同域部署时由论坛按 Domain=.mcblockbox.top 下发）
  sessionCookie: env.SESSION_COOKIE || 'bbf_sid',
  // 皮肤站写 Cookie 时用的父域；留空表示不跨子域（本地开发默认留空即可，
  // 浏览器 Cookie 不区分端口，127.0.0.1:3210 的登录态在 3211 也能直接读到）
  cookieDomain: String(env.COOKIE_DOMAIN || '').trim(),
  // 皮肤站自己的会话 Cookie 只在「跨域登录」等特殊场景下才用，平时一律读论坛 Cookie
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
  secureCookie: bool(env.SECURE_COOKIE, false),
  logRequests: bool(env.LOG_REQUESTS, true),

  // 首页 / 关于页展示的社区入口
  links: {
    forum: origin(env.FORUM_LINK) || 'https://forum.mcblockbox.top',
    website: origin(env.WEBSITE_LINK) || 'https://mcblockbox.top',
    github: origin(env.GITHUB_LINK) || 'https://github.com/Juanyun0601/BlockBox',
  },
};

export { forumDir };
