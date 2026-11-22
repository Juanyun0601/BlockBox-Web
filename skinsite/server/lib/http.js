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

export function applySecurityHeaders(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'strict-origin-when-cross-origin');
  res.setHeader('x-frame-options', 'SAMEORIGIN');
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
  { immutable = false, publicResource = false, attachment = false, maxBytesPerSecond = 0 } = {},
) {
  const clean = decodeURIComponent(urlPath.split('?')[0]);
  let relative = clean.replace(/^\/+/, '');
  if (relative === '' || relative.endsWith('/')) relative += 'index.html';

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
    return serveFile(res, root, '/index.html', { immutable });
  }

  const type = MIME_TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream';
  const headers = {
    'content-type': type,
    'cache-control': immutable ? 'public, max-age=2592000, immutable' : 'no-cache',
  };
  if (attachment) {
    const filename = path.basename(target).replace(/"/g, '');
    headers['content-disposition'] = `attachment; filename="${filename}"`;
  }
  if (publicResource) headers['access-control-allow-origin'] = '*';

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

export function clientIp(req) {
  if (config.trustProxy) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.length > 0) return forwarded.split(',')[0].trim();
    const real = req.headers['x-real-ip'];
    if (typeof real === 'string' && real.length > 0) return real.trim();
  }
  return req.socket.remoteAddress || 'unknown';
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
export function enforce(key, limit, windowMs, message) {
  const current = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || current - bucket.startedAt > windowMs) {
    buckets.set(key, { startedAt: current, count: 1 });
  } else {
    bucket.count += 1;
    if (bucket.count > limit) throw tooMany(message);
  }
  if (buckets.size > 20000) {
    for (const [name, item] of buckets) {
      if (current - item.startedAt > 3600 * 1000) buckets.delete(name);
    }
  }
}
