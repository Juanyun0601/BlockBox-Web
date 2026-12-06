/**
 * 资源分享（模组 / 资源包 / 光影包 / 数据包）的文件与元数据处理。
 *
 * 和插件帖、投影帖走同一条流水线：先 POST /api/upload/resource 校验并落盘，
 * 拿到 upload_id 后再随发帖绑定。校验只做服务端能可靠判断的事：
 * 1. 扩展名按资源类型白名单（模组 .jar，其余 .zip；数据包也接受 .jar）；
 * 2. 文件头是 zip（.jar / .zip 本质都是 zip），挡住改后缀的其它文件；
 * 3. 大小 ≤ config.maxResourceBytes（默认 300 MB）；
 * 4. 原文件名只收 basename，掐掉路径分隔符与控制字符。
 *
 * 版本相关的字段（游戏版本、加载器、发布通道）在这里统一规整，
 * 服务端只保存用户声明的兼容范围，不解析 jar 里的 fabric.mod.json / mods.toml。
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { db, now } from '../db.js';
import { badRequest } from './http.js';
import { cleanFileName, extOf } from './schematics.js';

/** 四种可发布到论坛的资源类型 */
export const RESOURCE_KINDS = ['mod', 'resourcepack', 'shader', 'datapack'];

/** 资源类型 → 允许的扩展名（不含点） */
const KIND_EXTS = {
  mod: ['jar'],
  resourcepack: ['zip'],
  shader: ['zip'],
  datapack: ['zip', 'jar'],
};

/** 发布通道 */
export const RELEASE_TYPES = ['release', 'beta', 'alpha'];

/** 一条资源最多保留多少个版本（防止无限堆历史） */
export const MAX_RESOURCE_VERSIONS = 100;

/** 一个作品最多几个分类标签 / 几个相关链接 */
export const MAX_RESOURCE_CATEGORIES = 8;
export const MAX_RESOURCE_LINKS = 8;

/** 资源类型是否合法 */
export function isResourceKind(kind) {
  return RESOURCE_KINDS.includes(String(kind || ''));
}

/** 资源类型的展示名（服务端报错文案用） */
export function resourceKindLabel(kind) {
  return (
    {
      mod: '模组',
      resourcepack: '资源包',
      shader: '光影包',
      datapack: '数据包',
    }[kind] || '资源'
  );
}

/** .jar / .zip 都是 zip：本地文件头签名 PK\x03\x04 */
function isZipBuffer(buffer) {
  return (
    buffer.length > 4 &&
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    buffer[2] === 0x03 &&
    buffer[3] === 0x04
  );
}

/** 校验并保存一个资源文件，返回绑定发帖所需的数据。 */
export function saveResourceFile(buffer, { userId, fileName, kind }) {
  if (!isResourceKind(kind)) throw badRequest('资源类型不正确', 'resource_kind_invalid');
  if (!buffer || buffer.length === 0) throw badRequest('资源文件是空的');
  if (buffer.length > config.maxResourceBytes) {
    throw badRequest(
      `资源文件太大了，请控制在 ${Math.round(config.maxResourceBytes / 1024 / 1024)} MB 以内`,
      'resource_too_large',
    );
  }

  const label = resourceKindLabel(kind);
  const name = cleanFileName(fileName);
  const ext = extOf(name);
  if (!ext || !KIND_EXTS[kind].includes(ext)) {
    throw badRequest(
      `${label}只接受这些格式：${KIND_EXTS[kind].map((item) => '.' + item).join(' / ')}`,
      'resource_ext_invalid',
    );
  }
  if (!isZipBuffer(buffer)) {
    throw badRequest(`这个文件不像${label}（应为 zip / jar 格式），请重新打包后再上传`, 'resource_invalid');
  }

  const hash = crypto.createHash('sha256').update(buffer).digest('hex');
  const base = `res-${userId}-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  const storedName = `${base}.${ext}`;
  fs.mkdirSync(config.uploadDir, { recursive: true });
  fs.writeFileSync(path.join(config.uploadDir, storedName), buffer);

  const inserted = db
    .prepare(
      `INSERT INTO uploads (user_id, url, thumb, mime, width, height, size, kind, meta, created_at)
       VALUES (?, ?, NULL, ?, 0, 0, ?, 'resource', ?, ?)`,
    )
    .run(
      userId,
      `/uploads/${storedName}`,
      'application/octet-stream',
      buffer.length,
      JSON.stringify({ file_name: name, file_hash: hash, resource_kind: kind }),
      now(),
    );

  return {
    upload_id: Number(inserted.lastInsertRowid),
    kind,
    name: name.replace(/\.[A-Za-z0-9]{1,12}$/, '') || name,
    file_name: name,
    file_size: buffer.length,
    file_hash: hash,
    url: `/uploads/${storedName}`,
  };
}

/**
 * 字符串数组字段规整：接受数组或逗号分隔字符串，去空、去重、去控制字符并限长。
 * 用于分类、游戏版本、加载器三处。
 */
export function parseStringList(input, { maxItems = 20, maxLength = 32 } = {}) {
  if (input === undefined || input === null) return [];
  const raw = Array.isArray(input) ? input : String(input).split(/[,，、\s]+/);
  const seen = new Set();
  const list = [];
  for (const item of raw) {
    if (list.length >= maxItems) break;
    const value = String(item ?? '')
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLength);
    if (!value || seen.has(value)) continue;
    seen.add(value);
    list.push(value);
  }
  return list;
}

/** 版本元数据规整（发帖 / 补版本共用） */
export function parseResourceVersion(raw, kind) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const version = String(body.version ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim()
    .slice(0, 40);
  if (!version) throw badRequest('请填写版本号', 'resource_version_missing');
  const name = String(body.name ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
  const gameVersions = parseStringList(body.game_versions, { maxItems: 64, maxLength: 20 });
  const loaders =
    kind === 'mod' ? parseStringList(body.loaders, { maxItems: 8, maxLength: 20 }) : [];
  let releaseType = String(body.release_type || 'release').toLowerCase();
  if (!RELEASE_TYPES.includes(releaseType)) releaseType = 'release';
  const changelog = String(body.changelog ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, 8000);
  return { name, version, gameVersions, loaders, releaseType, changelog };
}
