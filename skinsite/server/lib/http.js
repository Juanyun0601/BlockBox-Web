import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

/** 业务错误：抛出后由调度器统一转成 JSON（Yggdrasil 路由会再转成它自己的错误格式） */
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
export const tooMany = (message = '操作太频繁，过一会儿再试', code = 'rate_limited') =>
  new HttpError(429, message, code);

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
 * 强制 CSP：脚本只认本站 + 本次请求的 nonce；内联脚本由发 HTML 时补 nonce。
 * 样式里还有内联 style 属性，所以 style-src 保留 'unsafe-inline'。
 */
function buildCsp(nonce = '') {
  const scriptSrc = ["'self'", nonce ? `'nonce-${nonce}'` : ''].filter(Boolean).join(' ');
  return [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    "connect-src 'self'",
    "frame-src 'self'",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    "worker-src 'self' blob:",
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

/** 给 HTML 里的内联 <script> 补上本次请求的 CSP nonce（外链 src= 的不动） */
export function addCspNonce(html, nonce) {
  const source = String(html == null ? '' : html);
  if (!nonce) return source;
  return source.replace(/<script(?![^>]*\bsrc\s*=)(?![^>]*\bnonce\s*=)([^>]*)>/gi, (match, attrs) => {
    return `<script nonce="${nonce}"${attrs}>`;
  });
}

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
  if (options.domain) parts.push(`Domain=${options.domain}`);
  if (options.httpOnly !== false) parts.push('HttpOnly');
  parts.push(`SameSite=${options.sameSite || 'Lax'}`);
  if (options.secure) parts.push('Secure');
  return parts.join('; ');
}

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

export async function readJsonBody(req, limit = config.maxBodyBytes) {
  const raw = await readRawBody(req, limit);
  if (raw.length === 0) return {};
  try {
    const parsed = JSON.parse(raw.toString('utf8'));
    // Yggdrasil 的 /api/profiles/minecraft 用数组请求，其它接口由各自校验对象字段
    if (parsed === null || typeof parsed !== 'object') {
      throw badRequest('请求内容必须是 JSON');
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
};

/**
 * 托管静态文件：root 为绝对目录，urlPath 为以 / 开头的路径。
 * 目录请求回退到 index.html，找不到返回 false 交给上层处理。
 * immutable：带哈希 / 版本号的资源可长期缓存；attachment：作为下载返回。
 */
export async function serveFile(
  res,
  root,
  urlPath,
  { immutable = false, publicResource = false, attachment = false, rewrite = null, maxBytesPerSecond = 0 } = {},
) {
  // 非法百分号编码按「没有这个文件」处理，不能让它变成 500
  let clean;
  try {
    clean = decodeURIComponent(String(urlPath || '').split('?')[0]);
  } catch {
    return false;
  }
  if (clean.includes('\0')) return false;
  let relative = clean.replace(/^\/+/, '');
  if (relative === '' || relative.endsWith('/')) relative += 'index.html';
  // 隐藏文件（.env / .git / 备份）与 .. 路径段一律不对外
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
    return serveFile(res, root, '/index.html', { immutable, publicResource, attachment, rewrite, maxBytesPerSecond });
  }
  if (!stat.isFile()) return false;

  const ext = path.extname(target).toLowerCase();
  const type = MIME_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'content-type': type,
    'cache-control': immutable ? 'public, max-age=2592000, immutable' : 'no-cache',
  };
  if (attachment) {
    const filename = path.basename(target).replace(/["\\\r\n]/g, '_');
    headers['content-disposition'] = `attachment; filename="${filename}"`;
  }
  if (publicResource) {
    headers['access-control-allow-origin'] = '*';
    headers['cross-origin-resource-policy'] = 'cross-origin';
  }

  // 页面 HTML 发出前补 CSP nonce（和论坛同一套做法）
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

  if (maxBytesPerSecond > 0) {
    // 皮肤站暂时不需要限速，保留参数位置方便以后接大文件
  }
  const stream = fs.createReadStream(target);
  res.on('close', () => stream.destroy());
  stream.on('error', () => {
    if (!res.writableEnded) res.destroy();
  });
  stream.pipe(res);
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
  const bracketed = /^\[([0-9a-fA-F:.]+)\](?::\d+)?$/.exec(ip);
  if (bracketed) return bracketed[1];
  return ip;
}

export function clientIp(req) {
  if (config.trustProxy) {
    // 和论坛同一口径：优先用反代写进来的 X-Real-IP，退到 XFF 时只取最右一跳。
    // XFF 最左边那段完全由请求方自己拼，拿它当限流键等于谁都能伪造 IP 刷新额度。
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

export const isSafeMethod = (method) => method === 'GET' || method === 'HEAD' || method === 'OPTIONS';

/** 跨站写操作检查：浏览器带 Origin 时必须是本域或信任的来源，启动器这类无 Origin 的调用放行 */
export function checkOrigin(headers) {
  const raw = headers.origin;
  if (!raw || raw === 'null') return !raw;
  const normalized = String(raw).replace(/\/+$/, '');
  if (normalized === config.publicOrigin) return true;
  if (config.trustedOrigins.includes(normalized)) return true;
  const host = headers.host;
  if (host) {
    try {
      if (new URL(normalized).host === host) return true;
    } catch {
      return false;
    }
  }
  return false;
}

/** 简单的内存限流：同一 key 在窗口内最多 limit 次 */
const buckets = new Map();
const MAX_BUCKETS = 50_000;
const MAX_KEY_LENGTH = 200;

export function enforce(key, limit, windowMs, message) {
  const current = Date.now();
  const id = String(key == null ? '' : key).slice(0, MAX_KEY_LENGTH);
  const bucket = buckets.get(id);
  if (!bucket || current - bucket.startedAt > windowMs) {
    // 容量有上限：先清过期条目，再不够就按插入顺序丢最老的，key 再多也撑不爆内存
    if (!bucket && buckets.size >= MAX_BUCKETS) {
      for (const [name, item] of buckets) {
        if (current - item.startedAt > 3600 * 1000) buckets.delete(name);
      }
      while (buckets.size >= MAX_BUCKETS) {
        const oldest = buckets.keys().next();
        if (oldest.done) break;
        buckets.delete(oldest.value);
      }
    }
    buckets.set(id, { startedAt: current, count: 1 });
  } else {
    bucket.count += 1;
    if (bucket.count > limit) throw tooMany(message);
  }
}
