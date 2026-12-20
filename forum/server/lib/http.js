import fs from 'node:fs';
import path from 'node:path';
import { Transform } from 'node:stream';
import { config } from '../config.js';

/** 业务错误：抛出后由调度器统一转成 JSON 响应 */
export class HttpError extends Error {
  constructor(status, message, code = 'error') {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const badRequest = (message, code = 'bad_request') => new HttpError(400, message, code);
export const unauthorized = (message = '请先登录', code = 'unauthorized') => new HttpError(401, message, code);
export const forbidden = (message = '没有权限', code = 'forbidden') => new HttpError(403, message, code);
export const notFound = (message = '内容不存在', code = 'not_found') => new HttpError(404, message, code);
export const conflict = (message = '操作冲突', code = 'conflict') => new HttpError(409, message, code);

export function sendJson(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...headers,
  });
  res.end(body);
}

/**
 * CSP：强制生效（不再只是 Report-Only）。
 *
 * 页面里的内联脚本（主题初始化、页面脚本、注入的启动代码）靠每次请求一个随机 nonce 放行，
 * 由发 HTML 时现算并补到 <script> 上（见 cdn.js 的 rewritePageHtml）；注入进来的
 * <script>、onclick 属性、javascript: 链接都不带这个 nonce，浏览器会直接拦掉。
 *
 * img-src 放开 https: 是因为帖子正文允许贴站外图床的图片，收紧会让老帖图片全裂；
 * 脚本仍然只认本站 / CDN 域名和带 nonce 的脚本。connect-src 里的 Modrinth 是
 * 「加入服务器」页面用浏览器直连查整合包项目页用的。
 */
function buildCsp(nonce = '') {
  const cdn = config.cdnBase || '';
  const scriptSrc = ["'self'", nonce ? `'nonce-${nonce}'` : '', cdn].filter(Boolean).join(' ');
  const styleSrc = ["'self'", "'unsafe-inline'", cdn].filter(Boolean).join(' ');
  const imgSrc = ["'self'", 'data:', 'blob:', 'https:', cdn].filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    `style-src ${styleSrc}`,
    `img-src ${imgSrc}`,
    "connect-src 'self' https://api.modrinth.com",
    "frame-src 'self' https://player.bilibili.com",
    "worker-src 'self' blob:",
    "font-src 'self' data:",
    "media-src 'self' https: blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ].join('; ');
}

export function applySecurityHeaders(res, { nonce = '' } = {}) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('x-frame-options', 'SAMEORIGIN');
  res.setHeader(
    'permissions-policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=(), browsing-topics=(), interest-cohort=()',
  );
  res.setHeader('content-security-policy', buildCsp(nonce));
  res.setHeader('cross-origin-opener-policy', 'same-origin');
  res.setHeader('cross-origin-resource-policy', 'same-origin');
  res.setHeader('x-permitted-cross-domain-policies', 'none');
  res.setHeader('origin-agent-cluster', '?1');
}

/** 解析 Cookie 头 */
export function parseCookies(header) {
  const jar = Object.create(null);
  if (!header) return jar;
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (!name) continue;
    try {
      jar[name] = decodeURIComponent(value);
    } catch {
      jar[name] = value;
    }
  }
  return jar;
}

export function serializeCookie(name, value, options = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`];
  if (options.maxAge !== undefined) parts.push(`Max-Age=${Math.floor(options.maxAge)}`);
  parts.push(`Path=${options.path || '/'}`);
  // 皮肤站等子站要共用登录态时，由 COOKIE_DOMAIN 指定父域（例如 .mcblockbox.top）
  if (options.domain) parts.push(`Domain=${options.domain}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

/** 读取原始请求体，超过上限直接中断 */
export function readRawBody(req, limit = config.maxBodyBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    const fail = (error) => {
      if (done) return;
      done = true;
      req.destroy();
      reject(error);
    };
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        fail(new HttpError(413, `内容太大（上限 ${Math.round(limit / 1024)} KB）`, 'payload_too_large'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (done) return;
      done = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', fail);
  });
}

export async function readJsonBody(req) {
  const raw = await readRawBody(req);
  if (raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw badRequest('请求内容必须是 JSON 对象');
    }
    return parsed;
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw badRequest('请求内容不是合法的 JSON');
  }
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

/**
 * 把数据流按 bytesPerSecond 的速率慢慢放出去（下载限速用）。
 * 每块数据按「已发送字节数 ÷ 目标速率」算出应该到达的时刻，没到就等一会儿再推，
 * 所以从一开始就不会先甩一大块出去，整体速度不会超过设定值。
 */
class ThrottleStream extends Transform {
  constructor(bytesPerSecond) {
    super();
    this.bytesPerSecond = Math.max(1, bytesPerSecond);
    this.startedAt = Date.now();
    this.delivered = 0;
  }

  _transform(chunk, _encoding, callback) {
    this.delivered += chunk.length;
    const dueAt = this.startedAt + (this.delivered / this.bytesPerSecond) * 1000;
    const waitMs = dueAt - Date.now();
    const push = () => {
      this.push(chunk);
      callback();
    };
    if (waitMs > 5) setTimeout(push, waitMs);
    else push();
  }
}

/**
 * 托管静态文件：root 为绝对目录，urlPath 为以 / 开头的路径。
 * 目录请求回退到 index.html，找不到返回 false 交给上层处理。
 * rewrite：对 HTML 做一次内存改写（走 CDN 时用）；
 * publicResource：公开资源，放开跨域并允许 CDN / 浏览器长期缓存；
 * attachment：响应带 content-disposition，浏览器点击就是下载而不是打开；
 * safeUploads：用户上传目录专用——只有图片按原类型内联显示，其它文件一律当成
 *   二进制附件下载（带 CSP sandbox），防止上传的 .html / .svg / .js 在论坛域名下
 *   被浏览器当成网页执行（存储型 XSS）；
 * maxBytesPerSecond：下载限速（字节/秒），0 表示不限速。
 */
const INLINE_UPLOAD_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico']);

/** 只让 Content-Disposition 的引号文件名里出现安全字符 */
function headerFileName(name) {
  return String(name || 'download').replace(/["\\\r\n]/g, '_').slice(0, 120) || 'download';
}

export async function serveFile(
  res,
  root,
  urlPath,
  {
    immutable = false,
    rewrite = null,
    publicResource = false,
    attachment = false,
    safeUploads = false,
    maxBytesPerSecond = 0,
  } = {},
) {
  // 非法百分号编码（比如 %E0%A4%A）不该打成 500，按「没有这个文件」处理
  let clean;
  try {
    clean = decodeURIComponent(String(urlPath || '').split('?')[0]);
  } catch {
    return false;
  }
  if (clean.includes('\0')) return false;
  let relative = clean.replace(/^\/+/, '');
  if (relative === '' || relative.endsWith('/')) relative += 'index.html';

  // 隐藏文件（.env / .git / 备份）与任何 .. 路径段一律不对外
  if (relative.split(/[\\/]+/).some((segment) => segment.startsWith('.') || segment === '..')) return false;

  const target = path.resolve(root, relative);
  const rootWithSep = path.resolve(root) + path.sep;
  if (target !== path.resolve(root) && !target.startsWith(rootWithSep)) return false;

  let stat;
  try {
    stat = await fs.promises.stat(target);
  } catch {
    return false;
  }
  if (stat.isDirectory()) {
    const index = path.join(target, 'index.html');
    try {
      stat = await fs.promises.stat(index);
    } catch {
      return false;
    }
    return serveFile(res, root, '/index.html', {
      immutable,
      rewrite,
      publicResource,
      attachment,
      safeUploads,
      maxBytesPerSecond,
    });
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(target).toLowerCase();
  const type = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'content-type': type,
    'cache-control': immutable ? 'public, max-age=2592000, immutable' : 'no-cache',
  };
  if (attachment) headers['content-disposition'] = `attachment; filename="${headerFileName(path.basename(target))}"`;
  // 图片 / 脚本可能被 CDN 回源、也可能被别的页面直接引用，放开跨域读取
  if (publicResource) {
    headers['access-control-allow-origin'] = '*';
    headers['cross-origin-resource-policy'] = 'cross-origin';
  }
  if (safeUploads) {
    headers['x-content-type-options'] = 'nosniff';
    // 上传目录里只给图片内联；其它类型强制下载并换掉 MIME，直接打开也跑不起来
    if (!INLINE_UPLOAD_EXTS.has(ext)) {
      headers['content-type'] = 'application/octet-stream';
      if (!headers['content-disposition']) {
        headers['content-disposition'] = `attachment; filename="${headerFileName(path.basename(target))}"`;
      }
    }
    headers['content-security-policy'] = "default-src 'none'; sandbox";
  }

  // 页面 HTML 要在内存里改写资源地址，这类文件很小，直接读成字符串再发
  if (rewrite && type.startsWith('text/html')) {
    const body = rewrite(await fs.promises.readFile(target, 'utf8'));
    res.writeHead(200, { ...headers, 'content-length': Buffer.byteLength(body) });
    res.end(body);
    return true;
  }

  res.writeHead(200, {
    ...headers,
    'content-length': stat.size,
    'last-modified': stat.mtime.toUTCString(),
  });

  const fileStream = fs.createReadStream(target);
  const bodyStream = maxBytesPerSecond > 0 ? fileStream.pipe(new ThrottleStream(maxBytesPerSecond)) : fileStream;
  // 浏览器取消下载 / 断网时把文件流也停掉，别让限速后的慢速读取一直占着句柄
  res.on('close', () => {
    fileStream.destroy();
    if (bodyStream !== fileStream) bodyStream.destroy();
  });
  bodyStream.on('error', () => {
    if (!res.writableEnded) res.destroy();
  });
  bodyStream.pipe(res);
  return true;
}

/** 把连接地址规整成裸 IP：剥掉 IPv6 方括号/端口，::ffff:1.2.3.4 还原成 1.2.3.4 */
function cleanIp(value) {
  const ip = String(value || '').trim();
  if (!ip) return '';
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(ip);
  if (mapped) return mapped[1];
  const v4WithPort = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/.exec(ip);
  if (v4WithPort) return v4WithPort[1];
  const bracketed = /^\[([0-9a-fA-F:.]+)\](?::\d+)?$/.exec(ip); // [::1] 或 [::1]:8080
  if (bracketed) return bracketed[1];
  return ip;
}

export function clientIp(req) {
  if (config.trustProxy) {
    // 只信我们这层反代写进来的 X-Real-IP（nginx 里是 $remote_addr，且已按 real_ip 还原成真实客户端）。
    // X-Forwarded-For 是「客户端, 代理1, 代理2…」拼起来的字符串，最左边那段完全由请求方决定，
    // 拿它当限流键等于把限流开关交给攻击者（伪造一个头就能刷新额度）。
    // 真要退化到 XFF，也只取最右一段——那是离我们最近的那一跳，加不了伪造。
    const real = cleanIp(req.headers['x-real-ip']);
    if (real) return real;
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) {
      const parts = forwarded
        .split(',')
        .map((item) => cleanIp(item))
        .filter(Boolean);
      if (parts.length > 0) return parts[parts.length - 1];
    }
  }
  return cleanIp(req.socket.remoteAddress) || 'unknown';
}

/** 是否为安全方法 */
export const isSafeMethod = (method) => method === 'GET' || method === 'HEAD' || method === 'OPTIONS';

/**
 * 跨站请求检查：浏览器带 Origin 时，必须与本站或白名单一致。
 * 命令行 / 启动器这类不带 Origin 的调用放行（它们本来就不共享 Cookie）。
 */
export function checkOrigin(headers) {
  const origin = headers.origin;
  if (!origin) return true;
  const normalized = String(origin).replace(/\/+$/, '');
  if (config.allowedOrigins.includes(normalized)) return true;
  if (config.publicOrigin && normalized === config.publicOrigin) return true;
  const host = headers.host;
  if (host) {
    try {
      const originHost = new URL(normalized).host;
      if (originHost === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}
