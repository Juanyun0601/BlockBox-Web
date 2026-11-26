#!/usr/bin/env node
/**
 * 方块图书馆 · 自检脚本
 * 检查：重复 id、失效的内部链接 / 锚点、缺失的静态资源、搜索索引与实际章节是否一致。
 * 用法：node tools/check-library.mjs
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(HERE, '..');
const LIB = join(SITE, 'library');
const read = (p) => readFileSync(p, 'utf8');

const PAGES = ['index.html', 'guide.html', 'plugin-dev.html', 'open-api.html', 'mcp.html'];
let errors = 0;
let warnings = 0;
const err = (m) => { errors++; console.log('  ✗ ' + m); };
const warn = (m) => { warnings++; console.log('  ! ' + m); };

const ids = {};
const links = [];

for (const f of PAGES) {
  const p = join(LIB, f);
  if (!existsSync(p)) { err(`${f} 不存在`); continue; }
  const html = read(p);

  /* 重复 id */
  const seen = new Set();
  for (const m of html.matchAll(/\sid="([^"]+)"/g)) {
    const id = m[1];
    if (seen.has(id)) err(`${f}: id 重复 → #${id}`);
    seen.add(id);
  }
  ids[f] = seen;

  /* 内部链接 */
  for (const m of html.matchAll(/href="([^"]+)"/g)) {
    links.push({ page: f, href: m[1] });
  }
  for (const m of html.matchAll(/src="([^"]+)"/g)) {
    const src = m[1];
    if (/^(https?:|\/\/|data:)/.test(src)) continue;
    const file = join(LIB, src.split('?')[0].split('#')[0]);
    if (!existsSync(file)) err(`${f}: 资源缺失 → ${src}`);
  }

  /* 结构 */
  const h1 = (html.match(/<h1>/g) || []).length;
  if (h1 !== 1) err(`${f}: h1 数量应为 1，实际 ${h1}`);
  if (!/canonical/.test(html)) warn(`${f}: 缺 canonical`);
  if (!/name="description"/.test(html)) warn(`${f}: 缺 description`);
  if (/<h2[^>]*>\s*<\/h2>/.test(html)) warn(`${f}: 有空标题`);
  if (/<p><\/p>/.test(html)) warn(`${f}: 有空段落`);
}

/* 解析链接目标 */
function resolveLink(page, href) {
  if (/^(https?:|mailto:|tel:|javascript:|data:)/.test(href)) return null;
  const clean = href.split('?')[0];
  if (clean.startsWith('#')) return { file: join(LIB, page), hash: clean.slice(1) };
  const [pathPart, hash = ''] = clean.split('#');
  const base = pathPart.startsWith('../')
    ? join(SITE, pathPart.replace(/^\.\.\//, ''))
    : pathPart.startsWith('/')
      ? join(SITE, pathPart.replace(/^\//, ''))
      : join(LIB, pathPart || page);
  let file = base;
  if (base.endsWith('/') || (existsSync(base) && !/\.\w+$/.test(base))) file = join(base, 'index.html');
  return { file, hash, raw: href };
}

for (const { page, href } of links) {
  const r = resolveLink(page, href);
  if (!r) continue;
  if (!existsSync(r.file)) { err(`${page}: 断链 → ${href}`); continue; }
  if (r.hash) {
    const target = r.file.endsWith('.html') || r.file.endsWith('.svg') ? r.file : null;
    if (target && existsSync(target)) {
      const html = read(target);
      const has = new RegExp(`\\sid="${r.hash.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(html);
      if (!has) err(`${page}: 锚点不存在 → ${href}`);
    }
  }
}

/* 搜索索引与页面一致性 */
const idx = JSON.parse(read(join(LIB, 'assets', 'search-index.json')));
for (const e of idx.entries) {
  if (!ids[e.p]) { err(`索引引用了不存在的页面 ${e.p}`); continue; }
  if (e.i && !ids[e.p].has(e.i)) err(`索引锚点不存在 → ${e.p}#${e.i}（${e.h}）`);
}

/* 启动器数据包：分卷 / 章 / 锚点 / 检索条目 */
const contentPath = join(LIB, 'assets', 'library-content.json');
if (existsSync(contentPath)) {
  const content = JSON.parse(read(contentPath));
  if (!Array.isArray(content.volumes) || !content.volumes.length) err('library-content.json 没有分卷');
  const volIds = new Set();
  let chapters = 0;
  for (const v of content.volumes || []) {
    volIds.add(v.id);
    if (!v.name) err(`数据包分卷缺 name: ${v.id}`);
    if (!Array.isArray(v.chapters) || !v.chapters.length) err(`数据包分卷没有章节: ${v.id}`);
    for (const c of v.chapters || []) {
      chapters += 1;
      if (!c.id || !c.title || !c.html) err(`数据包章节字段缺失: ${v.id}/${c.id}`);
      if (c.html && !c.html.includes(`<a name="${c.id}"`)) err(`数据包章节缺少锚点: ${v.id}/${c.id}`);
      if (c.html && /<(?!blockquote\b)[a-zA-Z][^>]*\sclass=/.test(c.html)) warn(`数据包章节仍带 class: ${v.id}/${c.id}`);
    }
  }
  for (const s of content.search || []) {
    if (!volIds.has(s.v)) { err(`数据包检索条目分卷不存在: ${s.v}`); continue; }
    const vol = (content.volumes || []).find((v) => v.id === s.v);
    if (s.ci && vol && !vol.chapters.some((c) => c.id === s.ci)) warn(`数据包检索条目章节不存在: ${s.v}/${s.ci}`);
  }
  console.log(`启动器数据包：${content.volumes.length} 卷 / ${chapters} 章 / ${(content.search || []).length} 条检索`);
}

console.log(`\n索引 ${idx.entries.length} 条，覆盖 ${idx.pages.length} 卷。`);
console.log(`错误 ${errors} 个，警告 ${warnings} 个。`);
process.exit(errors ? 1 : 0);
