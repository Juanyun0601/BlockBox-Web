import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { db, ensureForumOAuthApp } from './db.js';
import {
  HttpError,
  addCspNonce,
  applySecurityHeaders,
  checkOrigin,
  clientIp,
  isSafeMethod,
  notFound,
  parseCookies,
  readJsonBody,
  sendJson,
  serveFile,
} from './lib/http.js';
import { sessionToken, userFromToken } from './lib/auth.js';
import { YggError, purgeTokens } from './lib/yggdrasil.js';
import registerWeb from './routes/web.js';
import registerYggdrasil from './routes/yggdrasil.js';

const VERSION = config.siteVersion;

// ---------------------------------------------------------------- 路由表

function createRouter() {
  const routes = [];
  const add = (method, pattern, handler) => {
    const keys = [];
    const source = pattern.replace(/\/:([A-Za-z0-9_]+)/g, (_, key) => {
      keys.push(key);
      return '/([^/]+)';
    });
    routes.push({ method, regex: new RegExp(`^${source}/?$`), keys, handler });
  };
  return {
    get: (pattern, handler) => add('GET', pattern, handler),
    post: (pattern, handler) => add('POST', pattern, handler),
    patch: (pattern, handler) => add('PATCH', pattern, handler),
    delete: (pattern, handler) => add('DELETE', pattern, handler),
    match(method, pathname) {
      for (const route of routes) {
        if (route.method !== method) continue;
        const found = route.regex.exec(pathname);
        if (!found) continue;
        const params = Object.create(null);
        try {
          route.keys.forEach((key, index) => {
            params[key] = decodeURIComponent(found[index + 1]);
          });
        } catch {
          throw new HttpError(400, '请求地址不正确', 'bad_request');
        }
        return { handler: route.handler, params };
      }
      return null;
    },
  };
}

const router = createRouter();
for (const register of [registerWeb, registerYggdrasil]) register(router);

function isYggdrasilPath(pathname) {
  return pathname.startsWith('/api/yggdrasil');
}

/** Yggdrasil 的错误格式与普通接口不同，按它的规范单独回 */
function sendYggError(res, error) {
  const type =
    error instanceof YggError
      ? error.type
      : error.code === 'login_required'
        ? 'ForbiddenOperationException'
        : 'IllegalArgumentException';
  const message = error.message || '请求失败';
  const status = error instanceof HttpError ? (error.status === 401 ? 403 : error.status) : 403;
  sendJson(res, status, { error: type, errorMessage: message });
}

function resolveCors(req, res) {
  const origin = req.headers.origin;
  if (!origin) return;
  const normalized = String(origin).replace(/\/+$/, '');
  // 皮肤站自己的接口只给本站和论坛用；Yggdrasil 给启动器用，不需要浏览器 CORS
  if (normalized !== config.publicOrigin && !config.trustedOrigins.includes(normalized)) return;
  res.setHeader('access-control-allow-origin', normalized);
  res.setHeader('access-control-allow-credentials', 'true');
  res.setHeader('vary', 'Origin');
  res.setHeader('access-control-allow-methods', 'GET,POST,PATCH,DELETE,OPTIONS');
  res.setHeader('access-control-allow-headers', 'content-type, authorization, x-blockbox-session');
}

// ---------------------------------------------------------------- 主处理

async function handle(req, res) {
  const startedAt = Date.now();
  if (config.logRequests) {
    res.on('finish', () => {
      if (req.url === '/api/health') return;
      console.log(`${res.statusCode} ${req.method} ${req.url} ${Date.now() - startedAt}ms`);
    });
  }

  // 每个请求一个 CSP nonce，发 HTML 时补到内联脚本上
  const nonce = crypto.randomBytes(16).toString('base64');
  applySecurityHeaders(res, { nonce });
  resolveCors(req, res);

  if (!req.url || req.url.length > 4096) {
    sendJson(res, 414, { error: '请求地址太长了', code: 'uri_too_long' });
    return;
  }
  let url;
  try {
    url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  } catch {
    sendJson(res, 400, { error: '请求地址不正确', code: 'bad_request' });
    return;
  }
  const pathname = url.pathname;
  const ip = clientIp(req);
  const cookies = parseCookies(req.headers.cookie);
  const token = sessionToken({ req, cookies });
  const user = userFromToken(token);

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  if (pathname === '/api/health') {
    sendJson(res, 200, {
      ok: true,
      service: 'blockbox-skinsite',
      version: VERSION,
      time: Math.floor(Date.now() / 1000),
    });
    return;
  }

  const routable =
    pathname.startsWith('/api/') ||
    pathname.startsWith('/oauth/') ||
    pathname === '/login' ||
    pathname === '/logout' ||
    pathname === '/favicon.ico' ||
    pathname.startsWith('/textures/');

  if (routable) {
    const method = req.method === 'HEAD' ? 'GET' : req.method;
    const matched = router.match(method, pathname);
    if (!matched) throw notFound(isYggdrasilPath(pathname) ? 'Not Found' : '接口不存在');

    // 浏览器的跨站写请求必须来自本站；启动器不带 Origin，照常放行
    if (!isSafeMethod(method) && !checkOrigin(req.headers)) {
      throw new HttpError(403, '请求来源不被允许', 'bad_origin');
    }

    let cachedBody;
    const ctx = {
      req,
      res,
      url,
      params: matched.params,
      user,
      token,
      cookies,
      ip,
      userAgent: String(req.headers['user-agent'] || ''),
      async json() {
        if (cachedBody !== undefined) return cachedBody;
        const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (type && type !== 'application/json') {
          throw new HttpError(415, '请求内容必须是 application/json', 'unsupported_media_type');
        }
        cachedBody = await readJsonBody(req);
        return cachedBody;
      },
    };

    const payload = await matched.handler(ctx);
    if (res.writableEnded) return;
    if (payload !== null) sendJson(res, 200, payload ?? { ok: true });
    return;
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') throw notFound('页面不存在');

  const immutable = pathname.startsWith('/assets/');
  if (
    await serveFile(res, config.webDir, pathname, {
      immutable,
      publicResource: immutable,
      rewrite: (html) => addCspNonce(html, nonce),
    })
  ) {
    return;
  }

  const notFoundPage = path.join(config.webDir, '404.html');
  if (fs.existsSync(notFoundPage)) {
    const html = addCspNonce(await fs.promises.readFile(notFoundPage, 'utf8'), nonce);
    res.writeHead(404, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
    return;
  }
  throw notFound('页面不存在');
}

// ---------------------------------------------------------------- 启动

export function createServer() {
  // 启动时确保论坛里有「方块盒子皮肤站」这个官方 OAuth 应用；
  // 论坛太旧 / 没有开发者平台表时这里只打印提示并禁用 OAuth，不会影响皮肤站启动。
  ensureForumOAuthApp();
  return http.createServer(
    {
      maxHeaderSize: 16 * 1024,
      headersTimeout: 20_000,
      requestTimeout: 600_000,
      keepAliveTimeout: 5_000,
      maxRequestsPerSocket: 1000,
    },
    (req, res) => {
      handle(req, res).catch((error) => {
        if (res.writableEnded) return;
        // 直接用请求地址字符串判断，别在错误处理里再解析一次 URL（坏地址会二次抛错）
        const isYgg = String(req.url || '').split('?')[0].startsWith('/api/yggdrasil');
        if (error instanceof YggError) {
          sendYggError(res, error);
          return;
        }
        if (error instanceof HttpError) {
          if (isYgg) sendYggError(res, error);
          else sendJson(res, error.status, { error: error.message, code: error.code });
          return;
        }
        console.error('[皮肤站] 未处理的错误：', error);
        if (isYgg) sendYggError(res, new YggError('InternalError', '服务器开小差了'));
        else sendJson(res, 500, { error: '服务器开小差了，请稍后再试', code: 'internal_error' });
      });
    },
  );
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.dirname, 'index.js');

if (isMain) {
  purgeTokens();
  const server = createServer();
  server.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`[皮肤站] 端口 ${config.port} 已被占用：可能已经开着一个了，或换个 PORT 再试。`);
    } else {
      console.error('[皮肤站] 启动失败：', error);
    }
    process.exit(1);
  });
  server.listen(config.port, config.host, () => {
    const shown = config.host === '0.0.0.0' ? '127.0.0.1' : config.host;
    console.log(`[皮肤站] 已启动：http://${shown}:${config.port}`);
    console.log(`[皮肤站] 论坛账号库：${config.dbPath}`);
    console.log(`[皮肤站] Yggdrasil：${config.publicOrigin}/api/yggdrasil`);
  });

  const timer = setInterval(() => {
    try {
      purgeTokens();
    } catch (error) {
      console.error('[皮肤站] 清理过期令牌失败：', error.message);
    }
  }, 6 * 60 * 60 * 1000);
  timer.unref();

  const shutdown = (signal) => {
    console.log(`[皮肤站] 收到 ${signal}，正在退出…`);
    server.close(() => {
      try {
        db.close();
      } catch {
        /* ignore */
      }
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}
