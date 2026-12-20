/**
 * 管理后台 · 服务器管理。
 *
 * 让管理员在「方块盒子管理」里直接看论坛服务器的运行情况和文件：
 *   - 概览：主机名、系统、Node 版本、运行时长、内存占用、允许管理的目录
 *   - 文件：浏览目录、查看并编辑文本文件、新建文件 / 文件夹、重命名、删除
 *
 * 安全边界：
 *   - 只有设置过 SERVER_ADMIN_ROOTS（逗号分隔的绝对路径）才开启，没设置一律 503；
 *   - 所有路径都限制在这些目录里面（解析符号链接后仍然必须在目录内）；
 *   - 只能在线编辑文本文件，大小不超过 SERVER_ADMIN_MAX_FILE_BYTES（默认 512 KB）；
 *   - 写操作有频率限制，并在服务端日志里留一行「谁改了哪个文件」。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { forbidden, badRequest, notFound, HttpError } from '../lib/http.js';
import { requireAdmin } from '../lib/auth.js';
import { config } from '../config.js';
import { enforce } from '../lib/rate-limit.js';

const MAX_LIST_ITEMS = 500;

function requireEnabled() {
  if (!config.serverAdmin.roots.length) {
    throw new HttpError(
      503,
      '服务端还没有开启服务器管理：请在论坛的 .env 里设置 SERVER_ADMIN_ROOTS（允许管理的目录，多个用英文逗号隔开），重启服务后再试',
      'server_admin_disabled',
    );
  }
}

function isInside(root, target) {
  return target === root || target.startsWith(root + path.sep);
}

/** 找到 target（或其最深的已存在祖先）的真实路径；用来挡住符号链接越界 */
function realpathOfExisting(target) {
  let current = target;
  const rest = [];
  for (;;) {
    try {
      const real = fs.realpathSync(current);
      return rest.length ? path.join(real, ...rest.reverse()) : real;
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return target;
      rest.push(path.basename(current));
      current = parent;
    }
  }
}

/** 取出要操作的管理目录（root 是配置里的序号） */
function resolveRoot(rootParam) {
  requireEnabled();
  const index = Number(rootParam);
  if (!Number.isInteger(index) || index < 0 || index >= config.serverAdmin.roots.length) {
    throw badRequest('管理目录编号不正确');
  }
  const raw = config.serverAdmin.roots[index];
  let real;
  try {
    real = fs.realpathSync(raw);
  } catch {
    throw new HttpError(503, `管理目录不存在：${raw}`, 'server_admin_root_missing');
  }
  if (!fs.statSync(real).isDirectory()) {
    throw new HttpError(503, `管理目录不是文件夹：${raw}`, 'server_admin_root_missing');
  }
  return { index, root: real, label: raw };
}

/**
 * 把 root 里的相对路径换成绝对路径，并保证不会越出管理目录。
 * allowRoot=true 时允许直接指向管理目录本身（浏览 / 新建）。
 */
function safeJoin(rootInfo, rel, { allowRoot = false } = {}) {
  const relText = String(rel == null ? '' : rel).replace(/\\/g, '/').trim();
  if (relText.includes('\0')) throw badRequest('路径不正确');
  const target = path.resolve(rootInfo.root, `.${path.sep}${relText}`);
  if (!isInside(rootInfo.root, target)) throw forbidden('路径超出了允许管理的目录');
  const real = realpathOfExisting(target);
  if (!isInside(rootInfo.root, real)) throw forbidden('路径超出了允许管理的目录');
  if (!allowRoot && target === rootInfo.root) throw badRequest('不能对管理目录本身做这个操作');
  const relNorm = path.relative(rootInfo.root, target).split(path.sep).join('/');
  return { abs: target, rel: relNorm };
}

/** 文本文件判定：没有 NUL 字节、不是目录 */
function looksTextFile(abs, size) {
  if (size > config.serverAdmin.maxFileBytes * 4) return false;
  try {
    const fd = fs.openSync(abs, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(4096, size));
      const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
      return !buffer.subarray(0, read).includes(0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return false;
  }
}

function itemOut(rootIndex, rootAbs, abs, name) {
  let stat;
  try {
    stat = fs.lstatSync(abs);
  } catch {
    return null;
  }
  let isDir = stat.isDirectory();
  let isFile = stat.isFile();
  let size = stat.size;
  let mtime = stat.mtimeMs;
  if (stat.isSymbolicLink()) {
    try {
      const real = fs.realpathSync(abs);
      if (!isInside(rootAbs, real)) return null; // 指向管理目录外的符号链接不展示
      const targetStat = fs.statSync(real);
      isDir = targetStat.isDirectory();
      isFile = targetStat.isFile();
      size = targetStat.size;
      mtime = targetStat.mtimeMs;
    } catch {
      return null; // 悬空链接
    }
  }
  if (!isDir && !isFile) return null;
  const rel = path.relative(rootAbs, abs).split(path.sep).join('/');
  return {
    name,
    path: rel,
    type: isDir ? 'dir' : 'file',
    size: isDir ? 0 : size,
    mtime: Math.floor(mtime / 1000),
    editable: !isDir && size <= config.serverAdmin.maxFileBytes && looksTextFile(abs, size),
  };
}

function logAction(admin, action, rootInfo, rel) {
  console.log(`[服务器管理] ${admin.username || `#${admin.id}`} ${action} ${rootInfo.label}${rel ? `/${rel}` : ''}`);
}

export default function register(router) {
  /** 概览：服务状态 + 允许管理的目录（管理页据此决定是否显示文件管理） */
  router.get('/api/admin/server/overview', async (ctx) => {
    requireAdmin(ctx.user);
    const mem = process.memoryUsage();
    const roots = config.serverAdmin.roots.map((raw, index) => {
      let exists = false;
      try {
        exists = fs.statSync(fs.realpathSync(raw)).isDirectory();
      } catch {
        exists = false;
      }
      return { index, label: raw, exists };
    });
    const uptime = Math.floor(process.uptime());
    return {
      enabled: roots.length > 0,
      roots,
      host: os.hostname(),
      platform: `${os.type()} ${os.release()} (${os.arch()})`,
      node: process.version,
      pid: process.pid,
      uptime,
      started_at: Math.floor(Date.now() / 1000) - uptime,
      cpu_count: (os.cpus() || []).length,
      memory: {
        rss: mem.rss,
        heap_used: mem.heapUsed,
        heap_total: mem.heapTotal,
        system_total: os.totalmem(),
        system_free: os.freemem(),
      },
      max_file_bytes: config.serverAdmin.maxFileBytes,
      now: Math.floor(Date.now() / 1000),
    };
  });

  /** 列目录：root=管理目录序号，path=相对路径（空=根） */
  router.get('/api/admin/server/files', async (ctx) => {
    requireAdmin(ctx.user);
    const rootInfo = resolveRoot(ctx.url.searchParams.get('root'));
    const { abs, rel } = safeJoin(rootInfo, ctx.url.searchParams.get('path') || '', { allowRoot: true });
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      throw notFound('文件夹不存在');
    }
    if (!stat.isDirectory()) throw badRequest('这不是文件夹');

    let entries;
    try {
      entries = fs.readdirSync(abs, { withFileTypes: true });
    } catch (error) {
      throw new HttpError(500, `读取文件夹失败：${error instanceof Error ? error.message : error}`, 'read_failed');
    }
    const items = [];
    let truncated = false;
    for (const entry of entries) {
      if (items.length >= MAX_LIST_ITEMS) {
        truncated = true;
        break;
      }
      const item = itemOut(rootInfo.index, rootInfo.root, path.join(abs, entry.name), entry.name);
      if (item) items.push(item);
    }
    items.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
      return a.name.localeCompare(b.name, 'zh-CN');
    });

    return {
      root: rootInfo.index,
      path: rel,
      items,
      truncated,
      max_file_bytes: config.serverAdmin.maxFileBytes,
    };
  });

  /** 读一个文本文件 */
  router.get('/api/admin/server/file', async (ctx) => {
    requireAdmin(ctx.user);
    const rootInfo = resolveRoot(ctx.url.searchParams.get('root'));
    const { abs, rel } = safeJoin(rootInfo, ctx.url.searchParams.get('path') || '');
    let stat;
    try {
      stat = fs.statSync(abs);
    } catch {
      throw notFound('文件不存在');
    }
    if (stat.isDirectory()) throw badRequest('这是一个文件夹，不能当文件编辑');
    if (stat.size > config.serverAdmin.maxFileBytes) {
      throw badRequest(
        `文件太大（${Math.ceil(stat.size / 1024)} KB），只能在线编辑 ${Math.round(config.serverAdmin.maxFileBytes / 1024)} KB 以内的文本文件`,
      );
    }
    const buffer = fs.readFileSync(abs);
    if (buffer.includes(0)) throw badRequest('这是二进制文件，不能在线编辑');

    return {
      file: {
        root: rootInfo.index,
        path: rel,
        name: path.basename(abs),
        size: buffer.length,
        mtime: Math.floor(stat.mtimeMs / 1000),
        max_file_bytes: config.serverAdmin.maxFileBytes,
        content: buffer.toString('utf8'),
      },
    };
  });

  /** 保存文本文件；create=true 时文件不存在也可以新建 */
  router.post('/api/admin/server/file', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    enforce(`server-admin-write:${admin.id}`, 60, 60 * 1000, '保存太频繁，请稍后再试');

    const body = await ctx.json();
    const rootInfo = resolveRoot(body.root);
    const { abs, rel } = safeJoin(rootInfo, body.path || '');
    if (typeof body.content !== 'string') throw badRequest('文件内容格式不正确');
    if (Buffer.byteLength(body.content, 'utf8') > config.serverAdmin.maxFileBytes) {
      throw badRequest(`文件内容太大，最多 ${Math.round(config.serverAdmin.maxFileBytes / 1024)} KB`);
    }

    let existed = false;
    try {
      const stat = fs.statSync(abs);
      if (stat.isDirectory()) throw badRequest('这是一个文件夹，不能当文件保存');
      existed = true;
    } catch (error) {
      if (error instanceof HttpError) throw error;
    }
    if (!existed && !body.create) throw notFound('文件不存在');
    if (!existed) {
      const parent = path.dirname(abs);
      let parentStat;
      try {
        parentStat = fs.statSync(parent);
      } catch {
        parentStat = null;
      }
      if (!parentStat || !parentStat.isDirectory()) throw badRequest('上级文件夹不存在');
      if (!isInside(rootInfo.root, realpathOfExisting(parent))) throw forbidden('路径超出了允许管理的目录');
    }

    // 先写临时文件再改名：写到一半出错不会把原文件弄坏
    const temp = `${abs}.tmp-${process.pid}-${Date.now()}`;
    try {
      fs.writeFileSync(temp, body.content, 'utf8');
      fs.renameSync(temp, abs);
    } catch (error) {
      try {
        fs.unlinkSync(temp);
      } catch {
        /* 忽略 */
      }
      throw new HttpError(500, `保存失败：${error instanceof Error ? error.message : error}`, 'write_failed');
    }
    logAction(admin, existed ? '保存' : '新建文件', rootInfo, rel);
    const stat = fs.statSync(abs);
    return { ok: true, file: { root: rootInfo.index, path: rel, size: stat.size, mtime: Math.floor(stat.mtimeMs / 1000) } };
  });

  /** 新建文件夹：path 是要创建的相对路径（上级必须已存在） */
  router.post('/api/admin/server/mkdir', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    enforce(`server-admin-write:${admin.id}`, 60, 60 * 1000, '操作太频繁，请稍后再试');
    const body = await ctx.json();
    const rootInfo = resolveRoot(body.root);
    const { abs, rel } = safeJoin(rootInfo, body.path || '');
    if (fs.existsSync(abs)) throw badRequest('同名文件或文件夹已存在');
    try {
      fs.mkdirSync(abs);
    } catch (error) {
      throw new HttpError(500, `新建文件夹失败：${error instanceof Error ? error.message : error}`, 'write_failed');
    }
    logAction(admin, '新建文件夹', rootInfo, rel);
    return { ok: true, path: rel };
  });

  /** 重命名：from / to 是同一管理目录里的相对路径 */
  router.post('/api/admin/server/rename', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    enforce(`server-admin-write:${admin.id}`, 60, 60 * 1000, '操作太频繁，请稍后再试');
    const body = await ctx.json();
    const rootInfo = resolveRoot(body.root);
    const from = safeJoin(rootInfo, body.from || '');
    const to = safeJoin(rootInfo, body.to || '');
    if (!fs.existsSync(from.abs)) throw notFound('要重命名的文件不存在');
    if (fs.existsSync(to.abs)) throw badRequest('目标位置已经有同名文件或文件夹');
    const parent = path.dirname(to.abs);
    let parentStat;
    try {
      parentStat = fs.statSync(parent);
    } catch {
      parentStat = null;
    }
    if (!parentStat || !parentStat.isDirectory()) throw badRequest('目标文件夹不存在');
    if (!isInside(rootInfo.root, realpathOfExisting(parent))) throw forbidden('路径超出了允许管理的目录');
    try {
      fs.renameSync(from.abs, to.abs);
    } catch (error) {
      throw new HttpError(500, `重命名失败：${error instanceof Error ? error.message : error}`, 'write_failed');
    }
    logAction(admin, `重命名 ${from.rel} →`, rootInfo, to.rel);
    return { ok: true, from: from.rel, to: to.rel };
  });

  /** 删除文件或空文件夹 */
  router.delete('/api/admin/server/file', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    enforce(`server-admin-write:${admin.id}`, 60, 60 * 1000, '操作太频繁，请稍后再试');
    const rootParam = ctx.url.searchParams.get('root');
    const relParam = ctx.url.searchParams.get('path') || '';
    const rootInfo = resolveRoot(rootParam);
    const { abs, rel } = safeJoin(rootInfo, relParam);
    let stat;
    try {
      stat = fs.lstatSync(abs);
    } catch {
      throw notFound('文件不存在');
    }
    if (stat.isSymbolicLink()) {
      // 符号链接只删链接本身，不跟随
      fs.unlinkSync(abs);
    } else if (stat.isDirectory()) {
      let empty = false;
      try {
        empty = fs.readdirSync(abs).length === 0;
      } catch {
        empty = false;
      }
      if (!empty) throw badRequest('文件夹不是空的，请先删除里面的文件');
      fs.rmdirSync(abs);
    } else {
      fs.unlinkSync(abs);
    }
    logAction(admin, '删除', rootInfo, rel);
    return { ok: true, path: rel };
  });
}
