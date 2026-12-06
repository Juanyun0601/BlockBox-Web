#!/usr/bin/env node
/**
 * 方块图书馆 · 构建脚本
 * ------------------------------------------------------------
 * 图书馆分四卷：
 *   library/guide.html      使用教程        —— 手写，直接编辑
 *   library/plugin-dev.html 插件开发        —— 手写（2026-11 由 docs.html 迁移而来），直接编辑
 *   library/open-api.html   开放平台 API    —— 从 forum/web/dev/docs.html 同步生成
 *   library/mcp.html        MCP 接入        —— 手写，直接编辑
 *
 * 本脚本负责：
 *   1. 用论坛的开发者平台文档重新生成 library/open-api.html（契约以论坛那份为准）
 *   2. 给手写页补齐小节锚点（h3 id），让右侧目录和站内搜索能定位到小节
 *   3. 重建跨文档搜索索引 library/assets/search-index.json
 *   4. 重新生成图书馆首页的「全部章节」列表
 *
 * 用法：node tools/build-library.mjs        （在「方块盒子官网」目录下执行）
 *      node tools/build-library.mjs --check  （只报差异，不写文件）
 *      node tools/check-library.mjs          （检查断链、锚点、重复 id、索引一致性）
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const SITE = resolve(HERE, '..');
const LIB = join(SITE, 'library');
const CHECK_ONLY = process.argv.includes('--check');
const V = '20261205a';

const read = (p) => readFileSync(p, 'utf8');
const write = (p, s) => {
  if (CHECK_ONLY) {
    const old = existsSync(p) ? read(p) : '';
    if (old !== s) console.log(`[check] 需要更新：${p.replace(SITE, '.')}`);
    return;
  }
  writeFileSync(p, s, 'utf8');
  console.log(`[write] ${p.replace(SITE, '.')}  (${(Buffer.byteLength(s) / 1024).toFixed(1)} KB)`);
};

/* ---------------- 文本工具 ---------------- */
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', middot: '·', hellip: '…', rarr: '→', ldquo: '“', rdquo: '”', mdash: '—', ndash: '–' };

function decode(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)))
    .replace(/&([a-z]+);/gi, (m, name) => ENTITIES[name.toLowerCase()] ?? m);
}

function text(html) {
  return decode(
    String(html)
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      /* 搜索摘要里让步骤和列表读起来像人话 */
      .replace(/<span class="step-no">(\d+)<\/span>/g, '第$1步：')
      .replace(/<\/li>/g, '；')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/\s+/g, ' ')
    .replace(/；\s*；/g, '；')
    .trim();
}

function esc(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

/* ---------------- 抽取正文 ---------------- */
function articleOf(html, cls) {
  const re = new RegExp(`<article class="${cls}">([\\s\\S]*?)<\\/article>`);
  const m = html.match(re);
  if (!m) throw new Error(`找不到 <article class="${cls}">`);
  return m[1];
}

/* 按 <section id> 切片，安全移除某一节（不依赖正则贪心） */
function sectionRanges(html) {
  const marks = [];
  const re = /<section id="([^"]+)"[^>]*>/g;
  let m;
  while ((m = re.exec(html))) marks.push({ id: m[1], start: m.index, tagEnd: re.lastIndex });
  return marks.map((mk, i) => ({
    ...mk,
    end: i + 1 < marks.length
      ? marks[i + 1].start
      : (html.indexOf('</article>', mk.start) >= 0 ? html.indexOf('</article>', mk.start) : html.length)
  }));
}

function removeSectionById(html, id) {
  const r = sectionRanges(html).find((x) => x.id === id);
  if (!r) return { html, removed: false };
  return { html: html.slice(0, r.start) + html.slice(r.end), removed: true, at: r.start };
}

/* <section id="apps"><h2>应用与凭证</h2><h3>创建应用</h3>…</section>
   → 去掉 section 的 id，把 id 挂到它的第一个 h2 上，h3 依次给 x-s1、x-s2… */
function sectionHeads(html) {
  return html.replace(/<section id="([^"]+)"[^>]*>([\s\S]*?)<\/section>/g, (m, id, inner) => {
    let n = 0;
    const out = inner
      .replace(/<h2(\s[^>]*)?>/, (mm, attrs) => `<h2 id="${id}"${attrs || ''}>`)
      .replace(/<h3(\s[^>]*)?>/g, (mm, attrs) => `<h3 id="${id}-s${++n}"${attrs || ''}>`);
    return `<section>${out}</section>`;
  });
}

/* 步骤块里的标题是流程说明，不是章节：统一用 h4，免得挤进右侧目录 */
function stepsToH4(html) {
  /* 只改步骤块自己的标题：<span class="step-no">N</span><div><h3>标题</h3>
     必须成对匹配，避免把后面真正的三级标题的闭合标签也吃掉 */
  return html.replace(
    /(<span class="step-no">\d+<\/span>\s*<div[^>]*>)\s*<h3(\b[^>]*)>([\s\S]*?)<\/h3>/g,
    '$1<h4$2>$3</h4>'
  );
}

/* 给没有 id 的 h3 补上「章节 id + 序号」形式锚点，供右侧目录与搜索使用 */
function subheadingIds(html) {
  let chapter = '';
  let n = 0;
  return html.replace(/<h2\b([^>]*)>|<h3\b([^>]*)>/g, (m, h2attrs, h3attrs) => {
    if (h2attrs !== undefined) {
      const mm = h2attrs.match(/id="([^"]+)"/);
      if (mm) { chapter = mm[1]; n = 0; }
      return m;
    }
    if (/\bid="/.test(h3attrs)) return m;
    n += 1;
    return `<h3 id="${chapter ? chapter + '-s' + n : 'sec-' + n}"${h3attrs}>`;
  });
}


/* ---------------- 正文转换 ---------------- */
function tidyBody(html) {
  return html
    /* 去掉空的注释分隔（原稿有「=== 入门 ===」这类空注释，保留无妨，这里只压缩多余空行） */
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/* ---------------- 侧栏 ---------------- */
function apiSidebar(html) {
  const m = html.match(/<nav class="toc-nav">([\s\S]*?)<\/nav>/);
  if (!m) throw new Error('开放平台侧栏没找到');
  return m[1]
    .replace(/class="toc-group"/g, 'class="side-group"')
    .replace(/class="toc-group-btn"/g, 'class="side-group-btn"')
    .replace(/<div class="toc-links">/g, '<div class="side-links">')
    .replace(/\n\s*\n/g, '\n')
    .trim();
}

/* ---------------- 页面模板 ---------------- */
const TABS = (active) =>
  [
    ['./', '文档首页'],
    ['guide.html', '使用教程'],
    ['plugin-dev.html', '插件开发'],
    ['open-api.html', '开放平台 API'],
    ['mcp.html', 'MCP 接入']
  ]
    .map(([href, label]) => `      <a href="${href}"${href === active ? ' aria-current="page"' : ''}>${label}</a>`)
    .join('\n');

const DRAWER = (active) =>
  [
    ['./', '文档首页'],
    ['guide.html', '使用教程'],
    ['plugin-dev.html', '插件开发'],
    ['open-api.html', '开放平台 API'],
    ['mcp.html', 'MCP 接入']
  ]
    .map(([href, label]) => `    <a href="${href}"${href === active ? ' aria-current="page"' : ''}>${label}<span aria-hidden="true">→</span></a>`)
    .join('\n');

function page(p) {
  return `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>${esc(p.title)}</title>
<meta name="description" content="${esc(p.desc)}">
<meta name="keywords" content="${esc(p.keywords)}">
<meta name="robots" content="index,follow,max-image-preview:large,max-snippet:-1">
<meta name="theme-color" content="#2e7d32">
<meta name="author" content="方块盒子 BlockBox">
<link rel="canonical" href="${p.canonical}">
<link rel="icon" href="../assets/img/icon.ico">
<meta property="og:type" content="article">
<meta property="og:site_name" content="方块盒子 BlockBox">
<meta property="og:locale" content="zh_CN">
<meta property="og:title" content="${esc(p.ogTitle || p.title)}">
<meta property="og:description" content="${esc(p.desc)}">
<meta property="og:url" content="${p.canonical}">
<meta property="og:image" content="https://mcblockbox.top/assets/img/og-cover.png?v=20261205a">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(p.ogTitle || p.title)}">
<meta name="twitter:description" content="${esc(p.desc)}">
<meta name="twitter:image" content="https://mcblockbox.top/assets/img/og-cover.png?v=20261205a">
<link rel="stylesheet" href="assets/library.css?v=${V}">
<script src="../assets/theme.js?v=20261030"></script>
<script src="../assets/i18n.js?v=20261205a" data-i18n-extra="library"></script>
<script type="application/ld+json">
${JSON.stringify(p.jsonld, null, 2)}
</script>
</head>
<body>
<a class="skip-link" href="#main">跳到正文</a>

<!-- 本页由 tools/build-library.mjs 从原稿自动生成，请改源文件后重新生成，不要直接手改 -->
<header class="site-head">
  <div class="nav-inner">
    <a class="brand" href="../index.html" aria-label="方块盒子官网首页">
      <img class="brand-logo-light" src="../assets/img/logo.png?v=20261030" alt="方块盒子 BlockBox" width="319" height="111">
      <img class="brand-logo-dark" src="../assets/img/logo-dark.png?v=20261030" alt="" width="319" height="111" aria-hidden="true">
    </a>
    <span class="brand-div" aria-hidden="true"></span>
    <a class="brand-lib" href="./">方块图书馆 <small>library</small></a>

    <nav class="nav-tabs" aria-label="文档分区">
${TABS(p.key)}
    </nav>

    <div class="nav-actions">
      <button class="search-btn" type="button" data-search-open aria-label="搜索全部文档">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.6-3.6"></path></svg>
        <span class="sb-text">搜索文档</span>
        <kbd>Ctrl K</kbd>
      </button>
      <a class="btn btn-ghost btn-sm" href="https://forum.mcblockbox.top/" target="_blank" rel="noopener">论坛</a>
      <a class="btn btn-ghost btn-sm" href="../changelog.html">更新日志</a>
      <a class="btn btn-primary btn-sm" href="../download.html">下载</a>
      <button class="nav-burger nav-toggle" type="button" aria-label="打开文档目录" aria-expanded="false" aria-controls="navDrawer">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>
      </button>
    </div>
  </div>
  <nav class="nav-drawer" id="navDrawer" aria-label="移动端文档导航">
${DRAWER(p.key)}
    <div class="drawer-sep" aria-hidden="true"></div>
    <a class="ext" href="../download.html">下载方块盒子</a>
    <a class="ext" href="https://forum.mcblockbox.top/" target="_blank" rel="noopener">论坛 ↗</a>
  </nav>
</header>

<div class="doc-shell">
  <aside class="doc-side" id="sideNav">
    <div class="side-head">
      <b>${esc(p.volume)}</b>
      <button class="side-close" type="button" aria-label="收起目录">×</button>
    </div>
    <nav class="side-nav" aria-label="${esc(p.volume)}目录">
${p.sidebar}
    </nav>
    <div class="side-foot">
      <a href="./">← 返回图书馆首页</a>
    </div>
  </aside>
  <div class="side-scrim" aria-hidden="true"></div>

  <main class="doc-main" id="main">
    <nav class="crumb" aria-label="面包屑">
      <a href="./">方块图书馆</a><span class="sep" aria-hidden="true">/</span><span>${esc(p.crumb)}</span>
    </nav>

    <article class="doc">
      <header class="doc-head">
        <p class="kicker">${esc(p.kicker)}</p>
        <h1>${esc(p.h1)}</h1>
        <p class="lead">${p.lead}</p>
        <p class="doc-meta">
${p.tags.map((t) => `          <span class="tag-chip${t.dot ? ' dot' : ''}">${esc(t.text)}</span>`).join('\n')}
        </p>
      </header>

      <div class="doc-body">
${p.body}
      </div><!-- /.doc-body -->

      <nav class="doc-pager" aria-label="翻页">
        <a class="prev" href="${p.prev.href}">
          <span class="pg-dir">上一卷</span>
          <span class="pg-title">${esc(p.prev.title)}</span>
        </a>
        <a class="next" href="${p.next.href}">
          <span class="pg-dir">下一卷</span>
          <span class="pg-title">${esc(p.next.title)}</span>
        </a>
      </nav>
    </article>
  </main>

  <aside class="doc-toc" aria-label="本页目录">
    <p class="toc-title">本页目录</p>
    <nav id="pageToc"></nav>
  </aside>
</div>

<footer class="site-foot">
  <div class="foot-inner">
    <div class="foot-brand">
      <img class="brand-logo-light" src="../assets/img/logo.png?v=20261030" alt="方块盒子 BlockBox" width="319" height="111">
      <img class="brand-logo-dark" src="../assets/img/logo-dark.png?v=20261030" alt="" width="319" height="111" aria-hidden="true">
      <p>方块图书馆是方块盒子 BlockBox 的文档中心，内容开源、随版本更新。</p>
    </div>
    <div class="foot-cols">
      <div class="foot-col">
        <h4>文档</h4>
        <a href="./">文档首页</a>
        <a href="guide.html">使用教程</a>
        <a href="plugin-dev.html">插件开发</a>
        <a href="open-api.html">开放平台 API</a>
        <a href="mcp.html">MCP 接入</a>
      </div>
      <div class="foot-col">
        <h4>产品</h4>
        <a href="../index.html">官网首页</a>
        <a href="../download.html">下载</a>
        <a href="../changelog.html">更新日志</a>
        <a href="../trust/">可信校验</a>
      </div>
      <div class="foot-col">
        <h4>社区</h4>
        <a href="https://forum.mcblockbox.top/" target="_blank" rel="noopener">论坛</a>
        <a href="https://forum.mcblockbox.top/dev/" target="_blank" rel="noopener">开发者平台</a>
        <a href="https://github.com/Juanyun0601/BlockBox/" target="_blank" rel="noopener">GitHub</a>
        <a href="https://forum.mcblockbox.top/feedback.html" target="_blank" rel="noopener">反馈</a>
      </div>
    </div>
  </div>
  <p class="foot-copy">© 2026 方块盒子 BlockBox · 官网代码以 GPL-3.0 开源 · <a href="../sitemap.html">网站地图</a></p>
</footer>

<script src="assets/library.js?v=${V}"></script>
</body>
</html>
`;
}

/* ---------------- 生成开放平台 API 卷 ---------------- */
const PLUGIN_DEV_SECTION = `
        <section>
          <p class="kicker">相关文档</p>
          <h2 id="plugin-dev">启动器插件开发</h2>
          <p>这一卷讲的是「开放平台」：用方块盒子账号登录第三方站点。如果你要给<strong>启动器本身</strong>加功能（插件），完整文档在另一卷里——清单字段、权限、命令、UI 表单、脚本骨架、打包与更新都在那边，这里不再重复一份。</p>
          <div class="ability-links">
            <a class="ability-link" href="plugin-dev.html"><strong>插件开发文档</strong><span>plugin.json · 权限 · 命令 · UI · 打包</span></a>
            <a class="ability-link" href="guide.html#plugins"><strong>怎么安装插件</strong><span>使用教程 · 插件与技能</span></a>
          </div>
        </section>
`;

function buildOpenApi() {
  const src = read(join(SITE, 'forum', 'web', 'dev', 'docs.html'));
  const article = articleOf(src, 'doc');
  const sidebar = apiSidebar(src);

  let body = article.replace(/<header class="doc-hero">[\s\S]*?<\/header>\s*/, '');
  /* 插件开发摘要在图书馆里单独成卷，这里换成指路卡片 */
  const cut = removeSectionById(body, 'plugin-dev');
  if (cut.removed) body = cut.html.slice(0, cut.at) + PLUGIN_DEV_SECTION + cut.html.slice(cut.at);
  body = sectionHeads(body);
  body = stepsToH4(body);
  body = subheadingIds(body);
  body = body
    .replace(/href="console\.html"/g, 'href="https://forum.mcblockbox.top/dev/console.html"')
    .replace(/href="review\.html"/g, 'href="https://forum.mcblockbox.top/dev/review.html"')
    .replace(/href="app\.html\?/g, 'href="https://forum.mcblockbox.top/dev/app.html?')
    .replace(/href="\.\/"/g, 'href="https://forum.mcblockbox.top/dev/"')
    .replace(/href="\/"/g, 'href="https://forum.mcblockbox.top/"')
    .replace(/href="https:\/\/mcblockbox\.top\/docs\.html"/g, 'href="plugin-dev.html"');
  body = tidyBody(body);

  const html = page({
    key: 'open-api.html',
    volume: '开放平台 API',
    crumb: '开放平台 API',
    kicker: '第 3 卷 · 开放平台',
    h1: '开放平台 API 文档',
    lead: '用方块盒子账号登录你的站点，把作品、联机大厅和网站卡片接进方块盒子。所有能力都走 OAuth 2.0，按能力逐项申请、逐项放行。',
    tags: [
      { text: '面向第三方站点', dot: true },
      { text: 'API v1' },
      { text: 'OAuth 2.0 + PKCE' }
    ],
    title: '开放平台 API 文档 — OAuth 2.0 授权与能力接口 | 方块图书馆',
    ogTitle: '方块盒子开放平台 API 文档',
    desc: '方块盒子开放平台接入文档：创建应用与凭证、OAuth 2.0 授权码 + PKCE 登录、发布作品与联机大厅、读取投影与大厅列表、网站链接专属卡片、错误码与限流。',
    keywords: '方块盒子开放平台,BlockBox API,OAuth2.0,PKCE,开发者平台,发布作品,联机大厅 API,网站卡片',
    canonical: 'https://mcblockbox.top/library/open-api.html',
    jsonld: {
      '@context': 'https://schema.org',
      '@type': 'TechArticle',
      '@id': 'https://mcblockbox.top/library/open-api.html#article',
      headline: '方块盒子开放平台 API 文档',
      description: '创建应用与凭证、OAuth 2.0 授权码 + PKCE、六项能力、错误码与限流。',
      url: 'https://mcblockbox.top/library/open-api.html',
      inLanguage: 'zh-CN',
      isPartOf: { '@id': 'https://mcblockbox.top/library/#page' },
      about: { '@id': 'https://mcblockbox.top/#app' },
      publisher: { '@id': 'https://mcblockbox.top/#organization' },
      breadcrumb: {
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: '首页', item: 'https://mcblockbox.top/' },
          { '@type': 'ListItem', position: 2, name: '方块图书馆', item: 'https://mcblockbox.top/library/' },
          { '@type': 'ListItem', position: 3, name: '开放平台 API', item: 'https://mcblockbox.top/library/open-api.html' }
        ]
      }
    },
    sidebar,
    body,
    prev: { href: 'plugin-dev.html', title: '插件开发文档' },
    next: { href: 'mcp.html', title: 'MCP 接入指南' }
  });

  write(join(LIB, 'open-api.html'), html);
  return { html, volume: '开放平台 API', short: '开放平台' };
}

/* ---------------- 搜索索引 ---------------- */
function headingEntries(html, meta) {
  const start = html.indexOf('<div class="doc-body">');
  const end = html.indexOf('<!-- /.doc-body -->');
  if (start < 0) throw new Error(`${meta.short}: 找不到 doc-body`);
  const body = html.slice(start, end > 0 ? end : undefined);

  const h1m = html.match(/<h1>([\s\S]*?)<\/h1>/);
  const leadm = html.match(/<p class="lead">([\s\S]*?)<\/p>/);
  const pageTitle = h1m ? text(h1m[1]) : meta.short;
  const lead = leadm ? text(leadm[1]) : '';

  const entries = [
    { p: meta.file, pt: meta.short, title: pageTitle, i: '', h: pageTitle, c: '', x: lead.slice(0, 400) }
  ];

  const re = /<h([23])([^>]*)>([\s\S]*?)<\/h\1>/g;
  const heads = [];
  let m;
  while ((m = re.exec(body))) {
    const idm = m[2].match(/id="([^"]+)"/);
    if (!idm) continue;
    heads.push({ id: idm[1], level: Number(m[1]), title: text(m[3].replace(/<a class="h-anchor"[\s\S]*?<\/a>/g, '')), start: m.index, end: re.lastIndex });
  }

  heads.forEach((h, i) => {
    const nextStart = i + 1 < heads.length ? heads[i + 1].start : body.length;
    let raw = body.slice(h.end, nextStart);
    /* 章节正文里如果还嵌着更低一级标题，把后续小节的内容一并算进去也行，
       但检索时更希望「章」能命中小节关键词，所以这里保留整段。 */
    const chapterObj = h.level === 2 ? null : (heads.slice(0, i).filter((x) => x.level === 2).pop() || null);
    entries.push({
      p: meta.file,
      pt: meta.short,
      title: pageTitle,
      i: h.id,
      h: h.title,
      c: chapterObj ? chapterObj.title : '',
      /* 所属章的 id：客户端「图书馆」用它定位到具体一章 */
      ci: h.level === 2 ? h.id : (chapterObj ? chapterObj.id : ''),
      lvl: h.level,
      x: text(raw).slice(0, 1600)
    });
  });

  return entries;
}

function buildIndex(pages) {
  const entries = pages.flatMap((p) => headingEntries(p.html, p));
  const dedup = [];
  const seen = new Set();
  for (const e of entries) {
    const k = e.p + '|' + e.i;
    if (seen.has(k)) continue;
    seen.add(k);
    dedup.push(e);
  }
  const data = {
    generated: new Date().toISOString().slice(0, 10),
    note: '由 tools/build-library.mjs 生成，请勿手改',
    pages: pages.map((p) => ({ file: p.file, short: p.short, title: (p.html.match(/<h1>([\s\S]*?)<\/h1>/) || [, p.short])[1] })),
    entries: dedup
  };
  const json = JSON.stringify(data);
  write(join(LIB, 'assets', 'search-index.json'), json);
  return dedup;
}

/* ---------------- 启动器内置图书馆的数据包 ----------------
 * 启动器不内嵌浏览器，改成用 QTextBrowser 渲染简化后的 RichText：
 * 这里把四卷正文按「章」切好、转成 Qt 富文本能吃的 HTML（补锚点、表格边框、
 * 去掉装饰性 class），再加上同一份搜索条目，输出为 library-content.json。
 */
const APP_VOLUMES = {
  'guide.html': { id: 'guide', name: '使用教程', short: '教程' },
  'plugin-dev.html': { id: 'plugin', name: '插件开发', short: '插件' },
  'open-api.html': { id: 'api', name: '开放平台 API', short: '开放平台' },
  'mcp.html': { id: 'mcp', name: 'MCP 接入', short: 'MCP' }
};

/* 步骤块：Qt 富文本里 <span>1</span> 会单独占一行，转成「1. 标题」的粗体段落 */
function stepsToParagraphs(html) {
  return html.replace(
    /<div class="step">\s*<span class="step-no">(\d+)<\/span>\s*<div>([\s\S]*?)<\/div>\s*<\/div>/g,
    (m, num, inner) => {
      const titleMatch = inner.match(/<h4[^>]*>([\s\S]*?)<\/h4>/) || inner.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
      if (!titleMatch) return `<p><b>${num}.</b></p>${inner}`;
      const title = titleMatch[1].replace(/<[^>]+>/g, '').trim();
      const rest = inner.slice(inner.indexOf(titleMatch[0]) + titleMatch[0].length);
      return `<p><b>${num}. ${title}</b></p>${rest}`;
    }
  );
}
/* 提示块：把 div 换成 blockquote（Qt 对 div 的底色支持有限）。
   用栈扫一遍 div 的开合，只有整段配对成功才替换，避免留下半截闭合标签。 */
function callsToQuotes(html) {
  const CLASSES = ['callout-warning', 'callout', 'note', 'warn', 'ok'];
  const re = /<div\b([^>]*)>|<\/div>/g;
  const tags = [...html.matchAll(re)].map((m) => ({
    index: m.index,
    text: m[0],
    close: m[0] === '</div>',
    cls: m[0] === '</div>' ? '' : ((m[1].match(/class="([^"]*)"/) || [, ''])[1] || '').split(/\s+/)[0]
  }));
  const stack = [];
  const openAt = new Map();
  const closeAt = new Set();
  for (const t of tags) {
    if (t.close) {
      const open = stack.pop();
      if (open && CLASSES.includes(open.cls)) { openAt.set(open.index, open.cls); closeAt.add(t.index); }
    } else {
      stack.push(t);
    }
  }
  let out = '';
  let i = 0;
  for (const t of tags) {
    if (openAt.has(t.index)) {
      // 警告类提示单独标记，客户端会换成暖色底
      const kind = ['warn', 'callout-warning'].includes(openAt.get(t.index)) ? 'warn' : 'tip';
      out += html.slice(i, t.index) + '<blockquote class="' + kind + '">';
      i = t.index + t.text.length;
    } else if (closeAt.has(t.index)) {
      out += html.slice(i, t.index) + '</blockquote>';
      i = t.index + 6;
    }
  }
  return out + html.slice(i);
}

/* 章是切开来的片段，开头的 <section>/<div> 可能落在上一章，
   这里把 section 标签整个去掉，再把没配对的 div 开合补齐/删掉。 */
function balanceBlocks(html) {
  let out = html.replace(/<section\b[^>]*>/g, '').replace(/<\/section>/g, '');
  const re = /<div\b([^>]*)>|<\/div>|<blockquote\b[^>]*>|<\/blockquote>/g;
  const tags = [...out.matchAll(re)].map((m) => ({
    index: m.index, text: m[0],
    name: m[0].startsWith('</') ? m[0].slice(2, -1) : (m[0].startsWith('<blockquote') ? 'blockquote' : 'div'),
    close: m[0].startsWith('</')
  }));
  const stack = [];
  const keep = new Set();
  const drop = new Set();
  for (const t of tags) {
    if (!t.close) stack.push(t);
    else {
      const k = stack.map((x) => x.name).lastIndexOf(t.name);
      if (k >= 0) { keep.add(stack[k].index); keep.add(t.index); stack.length = k; }
      else drop.add(t.index);
    }
  }
  let s = '';
  let i = 0;
  for (const t of tags) {
    if (drop.has(t.index)) { s += out.slice(i, t.index); i = t.index + t.text.length; }
  }
  s += out.slice(i);
  /* 剩下的未闭合 div 补上闭合，避免后面的块全被吞进去 */
  let openDivs = 0;
  const re2 = /<div\b[^>]*>|<\/div>/g;
  let m2;
  while ((m2 = re2.exec(s))) { if (m2[0].startsWith('</')) openDivs--; else openDivs++; }
  while (openDivs-- > 0) s += '</div>';
  return s;
}

function qtiseChunk(html) {
  let out = html
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<span class="h-anchor"[\s\S]*?<\/span>/g, '');
  out = stepsToParagraphs(out);
  out = callsToQuotes(out);
  out = balanceBlocks(out);
  return out
    /* 折叠问答在 Qt 里没有折叠，就把问题变成加粗段落，答案跟在后面 */
    .replace(/<details[^>]*>/g, '')
    .replace(/<\/details>/g, '')
    .replace(/<summary>/g, '<p><b>')
    .replace(/<\/summary>/g, '</b></p>')
    /* 标题补一个 <a name>，QTextBrowser::scrollToAnchor 才能跳到小节 */
    .replace(/<(h[2-6])([^>]*?)id="([^"]+)"([^>]*)>/g, (m, tag, pre, id, post) => `<a name="${id}"></a><${tag}${pre}${post}>`)
    /* Qt 的表格要靠 border 属性才画线 */
    .replace(/<table(?![^>]*\bborder=)/g, '<table border="1" cellspacing="0" cellpadding="6"')
    /* 装饰性 class 去掉，只保留提示块的 tip / warn（客户端据此区分底色） */
    .replace(/<(?!blockquote\b)([a-zA-Z][a-zA-Z0-9]*)([^>]*?)\s+class="[^"]*"/g, '<$1$2');
}

function buildAppContent(pages, entries) {
  const volumes = pages.map((p) => {
    const meta = APP_VOLUMES[p.file];
    if (!meta) throw new Error('未知分卷：' + p.file);
    const start = p.html.indexOf('<div class="doc-body">');
    const end = p.html.indexOf('<!-- /.doc-body -->');
    const body = p.html.slice(start, end);
    const re = /<h2([^>]*)id="([^"]+)"([^>]*)>([\s\S]*?)<\/h2>/g;
    const marks = [];
    let m;
    while ((m = re.exec(body))) marks.push({ id: m[2], title: text(m[4]), start: m.index });
    if (!marks.length) throw new Error(meta.name + ' 没有章节');
    const chapters = marks.map((mk, i) => {
      const stop = i + 1 < marks.length ? marks[i + 1].start : body.length;
      return { id: mk.id, title: mk.title, html: qtiseChunk(body.slice(mk.start, stop)) };
    });
    const h1 = p.html.match(/<h1>([\s\S]*?)<\/h1>/);
    const lead = p.html.match(/<p class="lead">([\s\S]*?)<\/p>/);
    return {
      id: meta.id,
      file: p.file,
      name: meta.name,
      short: meta.short,
      title: h1 ? text(h1[1]) : meta.name,
      lead: lead ? text(lead[1]) : '',
      chapters
    };
  });

  const volId = (file) => (APP_VOLUMES[file] ? APP_VOLUMES[file].id : '');
  const search = entries
    .filter((e) => e.i && volId(e.p))
    .map((e) => ({ v: volId(e.p), ci: e.ci || e.i, i: e.i, h: e.h, c: e.c || e.pt, x: e.x.slice(0, 240) }));

  const data = {
    version: 1,
    generated: new Date().toISOString().slice(0, 10),
    site: 'https://mcblockbox.top/library/',
    note: '供启动器内置图书馆使用：由 tools/build-library.mjs 生成，请勿手改',
    volumes,
    search
  };
  write(join(LIB, 'assets', 'library-content.json'), JSON.stringify(data));
  return data;
}

/* ---------------- 首页「全部章节」 ---------------- */
function buildChapterColumns(pages) {
  const col = (p) => {
    const start = p.html.indexOf('<div class="doc-body">');
    const end = p.html.indexOf('<!-- /.doc-body -->');
    const body = p.html.slice(start, end);
    const re = /<h2[^>]*id="([^"]+)"[^>]*>([\s\S]*?)<\/h2>/g;
    const items = [];
    let m;
    while ((m = re.exec(body))) {
      const t = text(m[2].replace(/<a class="h-anchor"[\s\S]*?<\/a>/g, ''));
      if (t) items.push({ id: m[1], t });
    }
    const li = items
      .map((it, i) => `          <li><a href="${p.file}#${it.id}"><span class="n">${String(i + 1).padStart(2, '0')}</span><span>${esc(it.t)}</span></a></li>`)
      .join('\n');
    return `        <div class="chapter-col">
          <h3><a href="${p.file}">${esc(p.volume)}</a><span class="cnt">${items.length} 章</span></h3>
          <ol>
${li}
          </ol>
        </div>`;
  };
  return pages.map(col).join('\n');
}

function updateHub(pages) {
  const hubPath = join(LIB, 'index.html');
  const html = read(hubPath);
  const block = buildChapterColumns(pages);
  const re = /(<!-- LIB:CHAPTERS:START -->)[\s\S]*?(<!-- LIB:CHAPTERS:END -->)/;
  if (!re.test(html)) throw new Error('首页缺少 LIB:CHAPTERS 标记');
  const out = html.replace(re, `$1\n${block}\n        $2`);
  write(hubPath, out);
}

/* ---------------- 主流程 ---------------- */
console.log('方块图书馆 · 构建开始\n');

/* 手写页（使用教程 / 插件开发 / MCP）：只补锚点与步骤标题层级，正文不动 */
function ensureAuthored(file) {
  const p = join(LIB, file);
  const html = read(p);
  const start = html.indexOf('<div class="doc-body">');
  const end = html.indexOf('<!-- /.doc-body -->');
  if (start < 0 || end < 0) throw new Error(file + ' 缺少 doc-body 标记');
  const body = html.slice(start, end);
  const fixed = subheadingIds(stepsToH4(body));
  if (fixed !== body) {
    write(p, html.slice(0, start) + fixed + html.slice(end));
  }
}
['guide.html', 'plugin-dev.html', 'mcp.html'].forEach(ensureAuthored);

const api = buildOpenApi();
const plugin = { html: read(join(LIB, 'plugin-dev.html')), volume: '插件开发', short: '插件开发' };

const pages = [
  { file: 'guide.html', volume: '使用教程', short: '使用教程', html: read(join(LIB, 'guide.html')) },
  { file: 'plugin-dev.html', volume: '插件开发', short: '插件开发', html: plugin.html },
  { file: 'open-api.html', volume: '开放平台 API', short: '开放平台', html: api.html },
  { file: 'mcp.html', volume: 'MCP 接入', short: 'MCP', html: read(join(LIB, 'mcp.html')) }
];

const entries = buildIndex(pages);
const appContent = buildAppContent(pages, entries);
updateHub(pages);

const byPage = {};
for (const e of entries) byPage[e.p] = (byPage[e.p] || 0) + 1;
console.log('\n搜索索引：' + entries.length + ' 条');
console.log('启动器文档包：' + appContent.volumes.length + ' 卷 / ' + appContent.volumes.reduce((n, v) => n + v.chapters.length, 0) + ' 章 / ' + appContent.search.length + ' 条检索');
for (const [k, v] of Object.entries(byPage)) console.log(`  ${k}: ${v}`);
console.log('\n构建完成。');
