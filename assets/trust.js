/* ============================================================
   方块盒子 BlockBox 官网 — 可信分发（安装包校验值）前端脚本
   ------------------------------------------------------------
   同一个文件给两处用，行为由元素上的 data-* 决定：

     <div data-manifest="manifest.json"  清单地址（相对当前页面）
          data-render="table">           渲染形态：table 完整公示表格 / card 精简校验卡片

       可选内层元素：
         [data-trust-status]    状态行文字（正在读取 / 已公示 N 项 / 读取失败）
         [data-trust-target]    渲染容器；页面上没写时脚本会自己补一个
         [data-trust-fallback]  清单缺失、为空或读取失败时显示的降级块

     复制按钮：任意元素加 data-copy="要复制的原文"，
               或 data-copy-target="#某个 code/pre 的选择器"（复制该元素的文字）。

   原则：无第三方依赖、ES5 语法（兼容旧浏览器）、清单缺失或字段为空时
         只做降级展示，不弹窗、不抛错。清单字段约定见 .tmp/trust-spec.md 第一节。
   ============================================================ */
(function () {
  'use strict';

  var root = typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : {});

  /* ---------------- 文案表 ---------------- */

  var PLATFORMS = {
    windows: 'Windows',
    linux: 'Linux',
    android: 'Android',
    harmony: '鸿蒙 HarmonyOS',
    macos: 'macOS'
  };
  var PLATFORM_ORDER = ['windows', 'linux', 'harmony', 'android', 'macos'];

  var ARCHES = {
    x64: 'x64',
    x86: 'x86',
    arm64: 'ARM64',
    arm64_v8a: 'arm64-v8a',
    'arm64-v8a': 'arm64-v8a',
    x86_64: 'x86_64',
    universal: '通用'
  };

  var CHANNELS = { stable: '正式版', beta: '公测版', dev: '开发版' };

  var SIG_STATUS = {
    valid: '签名有效',
    invalid: '签名无效',
    expired: '签名已过期',
    untrusted: '证书不受信任',
    notsigned: '未签名',
    not_signed: '未签名',
    none: '未签名',
    unknown: '签名状态未知'
  };

  var SHA_RE = /^[a-f0-9]{64}$/;

  /* ---------------- 小工具 ---------------- */

  function str(v) {
    return v === null || v === undefined ? '' : String(v).replace(/^\s+|\s+$/g, '');
  }

  function esc(v) {
    return str(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) {    return n < 10 ? '0' + n : '' + n;
  }

  function hasClass(el, name) {
    return (' ' + (el.className || '') + ' ').indexOf(' ' + name + ' ') > -1;
  }

  /* 字节数 → 人话大小；算不出来时返回空串，页面上显示「—」 */
  function formatSize(bytes) {
    var n = Number(bytes);
    if (!n || !isFinite(n) || n <= 0) return '';
    var units = ['B', 'KB', 'MB', 'GB'];
    var i = 0;
    var v = n;
    while (v >= 1024 && i < units.length - 1) {
      v = v / 1024;
      i++;
    }
    var digits = i === 0 ? 0 : (v >= 100 ? 1 : 2);
    return v.toFixed(digits) + ' ' + units[i];
  }

  /* ISO 时间 → 本地「2026-11-21 12:00」；解析不了就原样返回，空串返回空串 */
  function formatTime(iso) {
    var s = str(iso);
    if (!s) return '';
    var d = new Date(s);
    if (isNaN(d.getTime())) return s;
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function timeValue(iso) {
    var d = new Date(str(iso));
    return isNaN(d.getTime()) ? 0 : d.getTime();
  }

  /* 哈希截短：默认取前 16 位，长值后面加省略号 */
  function shortHash(hash, len) {
    var h = str(hash).toLowerCase();
    if (!h) return '';
    len = len || 16;
    return h.length > len ? h.slice(0, len) + '…' : h;
  }

  function isSha256(hash) {
    return SHA_RE.test(str(hash).toLowerCase());
  }

  function platformLabel(platform, arch) {
    var p = str(platform).toLowerCase();
    var label = PLATFORMS[p] || (p ? p : '未知平台');
    var a = str(arch).toLowerCase();
    if (a) label += ' · ' + (ARCHES[a] || a);
    return label;
  }

  function platformRank(platform) {
    var p = str(platform).toLowerCase();
    for (var i = 0; i < PLATFORM_ORDER.length; i++) {
      if (PLATFORM_ORDER[i] === p) return i;
    }
    return PLATFORM_ORDER.length;
  }

  /* ---------------- 清单归一化（字段缺失一律补默认值） ---------------- */

  function normalizeSignature(sig) {
    if (!sig || typeof sig !== 'object') return null;
    var out = {
      type: str(sig.type),
      status: str(sig.status).toLowerCase(),
      subject: str(sig.subject),
      issuer: str(sig.issuer),
      thumbprint: str(sig.thumbprint)
    };
    if (!out.status && !out.subject && !out.issuer) return null;
    return out;
  }

  function normalizeManifest(raw) {
    var out = { schema: 0, updated: '', builds: [] };
    if (!raw || typeof raw !== 'object') return out;

    out.schema = Number(raw.schema) || 0;
    out.updated = str(raw.updated);

    var list = raw.builds;
    if (!list || !list.length) return out;

    for (var i = 0; i < list.length; i++) {
      var b = list[i];
      if (!b || typeof b !== 'object') continue;

      var build = {
        version: str(b.version),
        channel: str(b.channel).toLowerCase(),
        platform: str(b.platform).toLowerCase(),
        arch: str(b.arch).toLowerCase(),
        official: b.official === true,
        publishedAt: str(b.publishedAt),
        filesManifest: str(b.filesManifest),
        packages: []
      };

      var pkgs = b.packages;
      if (pkgs && pkgs.length) {
        for (var j = 0; j < pkgs.length; j++) {
          var p = pkgs[j];
          if (!p || typeof p !== 'object') continue;
          build.packages.push({
            name: str(p.name),
            size: Number(p.size) || 0,
            sha256: str(p.sha256).toLowerCase(),
            url: str(p.url),
            signature: normalizeSignature(p.signature)
          });
        }
      }

      out.builds.push(build);
    }
    return out;
  }

  function withPackages(builds) {
    var list = [];
    for (var i = 0; i < builds.length; i++) {
      if (builds[i].packages && builds[i].packages.length) list.push(builds[i]);
    }
    return list;
  }

  var ARCH_ORDER = ['x64', 'arm64', 'arm64-v8a', 'x86', 'x86_64', 'universal'];

  function archRank(arch) {
    var a = str(arch).toLowerCase();
    for (var i = 0; i < ARCH_ORDER.length; i++) {
      if (ARCH_ORDER[i] === a) return i;
    }
    return ARCH_ORDER.length;
  }

  /* 同一平台+架构只留发布时间最新的一条，其余算历史版本；
     主表按平台顺序排，同平台内新的在前，读起来更整齐 */
  function splitLatest(builds) {
    var sorted = builds.slice().sort(function (a, b) {
      var ra = platformRank(a.platform);
      var rb = platformRank(b.platform);
      if (ra !== rb) return ra - rb;
      var aa = archRank(a.arch);
      var ab = archRank(b.arch);
      if (aa !== ab) return aa - ab;
      return timeValue(b.publishedAt) - timeValue(a.publishedAt);
    });

    var seen = {};
    var latest = [];
    var older = [];
    for (var i = 0; i < sorted.length; i++) {
      var b = sorted[i];
      var key = (b.platform || 'unknown') + '|' + (b.arch || '');
      if (seen[key]) {
        older.push(b);
      } else {
        seen[key] = true;
        latest.push(b);
      }
    }
    return { latest: latest, older: older };
  }

  /* ---------------- 行 / 卡片 HTML ---------------- */

  function copyButtonHtml(value, label) {
    return '<button type="button" class="trust-copy" data-copy="' + esc(value) +
      '" data-copy-label="' + esc(label || '复制') + '">' + esc(label || '复制') + '</button>';
  }

  function hashCellHtml(pkg) {
    if (!pkg.sha256) {
      return '<span class="trust-mute">未提供</span>';
    }
    if (!isSha256(pkg.sha256)) {
      return '<code class="trust-hash">' + esc(pkg.sha256) + '</code>' +
        '<span class="trust-mute trust-hash-hint">长度不是 64 位，可能没算完整</span>';
    }
    return '<code class="trust-hash">' + esc(pkg.sha256) + '</code>' + copyButtonHtml(pkg.sha256);
  }

  function signatureCellHtml(pkg) {
    var sig = pkg.signature;
    if (!sig) return '<span class="trust-mute">未签名</span>';

    var status = sig.status;
    var unsigned = status === 'notsigned' || status === 'not_signed' ||
      status === 'none' || status === 'unsigned';
    if (unsigned) return '<span class="trust-mute">未签名</span>';

    var label = SIG_STATUS[status] || (status ? status : '未标注状态');
    var ok = status === 'valid';
    var html = '<span class="trust-sig ' + (ok ? 'is-ok' : 'is-warn') + '">' + esc(label) + '</span>';
    if (sig.subject) {
      html += '<span class="trust-sig-sub" title="' + esc(sig.subject) + '">' + esc(sig.subject) + '</span>';
    } else {
      html += '<span class="trust-mute">（未标注签名主体）</span>';
    }
    return html;
  }

  function packageRowHtml(pkg, build) {
    var nameHtml = pkg.name
      ? '<span class="trust-file-name">' + esc(pkg.name) + '</span>'
      : '<span class="trust-mute">未命名文件</span>';
    if (pkg.url) {
      nameHtml += '<a class="trust-link trust-link-sm" href="' + esc(pkg.url) +
        '" target="_blank" rel="noopener">官方下载</a>';
    }

    var size = formatSize(pkg.size);
    var time = formatTime(build.publishedAt);

    return '<tr>' +
      '<td class="trust-td-file">' + nameHtml + '</td>' +
      '<td class="trust-td-size">' + (size ? esc(size) : '<span class="trust-mute">—</span>') + '</td>' +
      '<td class="trust-td-hash">' + hashCellHtml(pkg) + '</td>' +
      '<td class="trust-td-sig">' + signatureCellHtml(pkg) + '</td>' +
      '<td class="trust-td-time">' + (time
        ? '<time datetime="' + esc(build.publishedAt) + '">' + esc(time) + '</time>'
        : '<span class="trust-mute">—</span>') + '</td>' +
      '</tr>';
  }

  function buildCardHtml(build) {
    var head = '<div class="trust-head">' +
      '<div class="trust-head-main">' +
        '<span class="trust-plat">' + esc(platformLabel(build.platform, build.arch)) + '</span>' +
        (build.version ? '<span class="trust-ver">' + esc(build.version) + '</span>' : '') +
        (CHANNELS[build.channel] ? '<span class="trust-tag">' + esc(CHANNELS[build.channel]) + '</span>' : '') +
        (build.official
          ? '<span class="trust-tag trust-tag-ok">官方构建</span>'
          : '<span class="trust-tag trust-tag-warn">非官方构建</span>') +
      '</div>' +
      (build.filesManifest
        ? '<a class="trust-link" href="' + esc(build.filesManifest) + '" target="_blank" rel="noopener">安装目录文件清单</a>'
        : '') +
      '</div>';

    var rows = '';
    for (var i = 0; i < build.packages.length; i++) {
      rows += packageRowHtml(build.packages[i], build);
    }

    return '<article class="trust-card">' + head +
      '<div class="trust-scroll"><table class="trust-table">' +
        '<thead><tr>' +
          '<th scope="col">文件名</th>' +
          '<th scope="col">大小</th>' +
          '<th scope="col">SHA-256</th>' +
          '<th scope="col">数字签名</th>' +
          '<th scope="col">发布时间</th>' +
        '</tr></thead>' +
        '<tbody>' + rows + '</tbody>' +
      '</table></div></article>';
  }

  function olderHtml(older) {
    if (!older.length) return '';
    var cards = '';
    for (var i = 0; i < older.length; i++) cards += buildCardHtml(older[i]);
    return '<details class="trust-more">' +
      '<summary>历史版本安装包（' + older.length + ' 个构建，仅供核对旧文件）</summary>' +
      '<div class="trust-more-body">' + cards + '</div></details>';
  }

  /* 完整公示表格：每个平台最新一条，历史版本折叠在下面 */
  function renderTable(host, manifest) {
    var list = withPackages(manifest.builds);
    if (!host || !list.length) return 0;
    var split = splitLatest(list);
    var html = '';
    for (var i = 0; i < split.latest.length; i++) html += buildCardHtml(split.latest[i]);
    host.innerHTML = html + olderHtml(split.older);
    return split.latest.length;
  }

  /* download.html 的精简卡片：每行一个安装包，只露哈希前 16 位 */
  function detectPlatform() {
    if (typeof navigator === 'undefined' || !navigator) return '';
    var ua = navigator.userAgent || '';
    if (/HarmonyOS|OpenHarmony/i.test(ua)) return 'harmony';
    if (/Android/i.test(ua)) return 'android';
    if (/Windows/i.test(ua)) return 'windows';
    if (/Mac OS X|Macintosh|iPhone|iPad/i.test(ua)) return 'macos';
    if (/Linux|X11|CrOS/i.test(ua)) return 'linux';
    return '';
  }

  function miniRowHtml(pkg, build, platformShown, isCurrent, extra) {
    var size = formatSize(pkg.size);
    var meta = [];
    if (build.version) meta.push(esc(build.version));
    if (size) meta.push(esc(size));
    if (pkg.name) meta.push('<span class="trust-mini-file">' + esc(pkg.name) + '</span>');
    if (extra) meta.push('<span class="trust-mini-extra">' + esc(extra) + '</span>');

    var hash = pkg.sha256
      ? '<code class="trust-mini-hash">' + esc(shortHash(pkg.sha256, 16)) + '</code>'
      : '<code class="trust-mini-hash trust-mute">未提供校验值</code>';

    var copy = pkg.sha256 && isSha256(pkg.sha256)
      ? copyButtonHtml(pkg.sha256, '复制完整值')
      : '';

    return '<li class="trust-mini-row' + (isCurrent ? ' is-current' : '') + '">' +
      '<span class="trust-mini-plat">' +
        (platformShown
          ? esc(platformLabel(build.platform, build.arch)) +
            (isCurrent ? '<em class="trust-now">当前系统</em>' : '')
          : '') +
      '</span>' +
      '<span class="trust-mini-main">' + hash +
        '<span class="trust-mini-meta">' + meta.join(' · ') + '</span>' +
      '</span>' +
      '<span class="trust-mini-act">' + copy + '</span>' +
      '</li>';
  }

  /* 带占位符的文案翻译：内容里有版本号 / 日期 / 文件数，纯静态查表对不上，
     统一走 BB.tf 的模板翻译（字典里存 "已公示 {0} 个平台…" 这种带 {n} 的 key）。 */
  function tfText(tpl) {
    if (window.BB && typeof BB.tf === 'function') {
      try { return BB.tf.apply(BB, arguments); } catch (e) { /* 退回原文 */ }
    }
    var s = tpl;
    for (var i = 1; i < arguments.length; i++) {
      s = s.split('{' + (i - 1) + '}').join(String(arguments[i]));
    }
    return s;
  }

  function renderCard(host, manifest) {
    var list = withPackages(manifest.builds);
    if (!host || !list.length) return 0;

    var split = splitLatest(list);
    var current = detectPlatform();
    var rows = '';

    /* 下载页只露每个平台的主安装包，其余文件到公示页看，避免卡片太长 */
    for (var i = 0; i < split.latest.length; i++) {
      var build = split.latest[i];
      var isCurrent = !!current && build.platform === current;
      var extra = build.packages.length > 1
        ? tfText('共 {0} 个文件，其余见公示页', build.packages.length)
        : '';
      rows += miniRowHtml(build.packages[0], build, true, isCurrent, extra);
    }

    host.innerHTML = '<ul class="trust-mini">' + rows + '</ul>' +
      '<p class="trust-mini-hint">数字只是前缀，点「复制完整值」可拿到 64 位完整 SHA-256；' +
      '没列出的平台说明该平台暂未公示校验值。</p>';
    return split.latest.length;
  }

  function statusText(mode, count, manifest) {
    var updated = formatTime(manifest.updated);
    if (mode === 'card') {
      return updated
        ? tfText('已公示 {0} 个平台的安装包校验值（清单更新于 {1}）；下载后可以自己算一遍对照。', count, updated)
        : tfText('已公示 {0} 个平台的安装包校验值；下载后可以自己算一遍对照。', count);
    }
    return updated
      ? tfText('已公示 {0} 个平台的安装包校验值，清单更新于 {1}。', count, updated)
      : tfText('已公示 {0} 个平台的安装包校验值。', count);
  }

  /* ---------------- 取数 ---------------- */

  function loadManifest(url, done) {
    var finished = false;

    function finish(err, data) {
      if (finished) return;
      finished = true;
      done(err || null, data || null);
    }

    if (!url) {
      finish('没有配置清单地址');
      return;
    }

    if (typeof root.fetch === 'function') {
      root.fetch(url, { cache: 'no-cache', credentials: 'same-origin' })
        .then(function (res) {
          if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
          return res.json();
        })
        .then(function (data) { finish(null, data); })
        .catch(function (err) { finish((err && err.message) || '读取失败'); });
      return;
    }

    /* 老浏览器回退：XMLHttpRequest */
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4) return;
        if (xhr.status >= 200 && xhr.status < 300) {
          try {
            finish(null, JSON.parse(xhr.responseText));
          } catch (e) {
            finish('清单不是合法 JSON');
          }
        } else {
          finish('HTTP ' + xhr.status);
        }
      };
      xhr.onerror = function () { finish('网络错误'); };
      xhr.send();
    } catch (e) {
      finish('请求失败');
    }
  }

  /* ---------------- 复制 ---------------- */

  function copyText(text, done) {
    var value = str(text);
    if (!value) {
      done(false);
      return;
    }

    function legacy() {
      var ok = false;
      try {
        var ta = document.createElement('textarea');
        ta.value = value;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.top = '-2000px';
        ta.style.left = '-2000px';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        try { ta.setSelectionRange(0, value.length); } catch (e) { /* 个别浏览器不支持 */ }
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch (e) {
        ok = false;
      }
      done(ok);
    }

    if (typeof navigator !== 'undefined' && navigator && navigator.clipboard && navigator.clipboard.writeText) {
      try {
        var p = navigator.clipboard.writeText(value);
        if (p && typeof p.then === 'function') {
          p.then(function () { done(true); }, function () { legacy(); });
          return;
        }
      } catch (e) {
        /* 落到兼容分支 */
      }
    }
    legacy();
  }

  function copyValueOf(btn) {
    var direct = btn.getAttribute('data-copy');
    if (direct) return direct;
    var sel = btn.getAttribute('data-copy-target');
    if (!sel) return '';
    var el = null;
    try {
      el = document.querySelector(sel);
    } catch (e) {
      el = null;
    }
    return el ? (el.textContent || el.innerText || '') : '';
  }

  function flashButton(btn, ok) {
    if (!btn) return;
    var label = btn.getAttribute('data-copy-label') || str(btn.textContent) || '复制';
    btn.setAttribute('data-copy-label', label);
    btn.textContent = ok ? '已复制' : '请手动复制';
    if (!hasClass(btn, 'is-copied') && !hasClass(btn, 'is-failed')) {
      /* 先清掉上一次的计时器，避免连点时文案打架 */
      if (btn.__trustFlash) clearTimeout(btn.__trustFlash);
    }
    btn.className = btn.className.replace(/\s*is-copied|\s*is-failed/g, '');
    btn.className += ok ? ' is-copied' : ' is-failed';
    btn.__trustFlash = setTimeout(function () {
      btn.textContent = label;
      btn.className = btn.className.replace(/\s*is-copied|\s*is-failed/g, '');
    }, ok ? 1800 : 2600);
  }

  function closestMatch(el, selector) {
    while (el && el.nodeType === 1) {
      if (el.matches) {
        if (el.matches(selector)) return el;
      } else if (el.msMatchesSelector && el.msMatchesSelector(selector)) {
        return el;
      }
      el = el.parentNode;
    }
    return null;
  }

  /* ---------------- 页面挂载 ---------------- */

  function setStatus(el, text, isError) {
    if (!el) return;
    el.textContent = text;
    el.removeAttribute('hidden');
    el.className = el.className.replace(/\s*is-error/g, '');
    if (isError) el.className += ' is-error';
  }

  function initHost(host) {
    var url = str(host.getAttribute('data-manifest'));
    if (!url) return;

    var mode = str(host.getAttribute('data-render')) || 'table';
    var statusEl = host.querySelector('[data-trust-status]');
    var target = host.querySelector('[data-trust-target]');
    var fallback = host.querySelector('[data-trust-fallback]');

    if (!target) {
      target = document.createElement('div');
      target.className = 'trust-body';
      host.appendChild(target);
    }

    /* 脚本可用时先收起降级块（HTML 里默认是显示的，保证禁用 JS 也能看到说明） */
    if (fallback) fallback.setAttribute('hidden', 'hidden');
    setStatus(statusEl, '正在读取公示清单…');

    loadManifest(url, function (err, raw) {
      var manifest = err ? null : normalizeManifest(raw);
      var count = 0;

      if (manifest) {
        count = mode === 'card' ? renderCard(target, manifest) : renderTable(target, manifest);
      }

      if (err || !count) {
        if (target) target.innerHTML = '';
        if (fallback) fallback.removeAttribute('hidden');
        setStatus(statusEl, err
          ? '没能读取校验值清单（清单可能还没生成，或当前网络没连通）。请以下载页为准。'
          : '公示清单里暂时没有安装包信息。请以下载页为准。', true);
        return;
      }

      if (fallback) fallback.setAttribute('hidden', 'hidden');
      setStatus(statusEl, statusText(mode, count, manifest));
    });
  }

  var bound = false;

  function init() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;

    if (!bound) {
      bound = true;
      document.addEventListener('click', function (ev) {
        var btn = closestMatch(ev.target, '[data-copy], [data-copy-target]');
        if (!btn) return;
        ev.preventDefault();
        copyText(copyValueOf(btn), function (ok) { flashButton(btn, ok); });
      }, false);
    }

    var hosts = document.querySelectorAll('[data-manifest]');
    for (var i = 0; i < hosts.length; i++) initHost(hosts[i]);
  }

  var api = {
    version: '1.0.0',
    formatSize: formatSize,
    formatTime: formatTime,
    shortHash: shortHash,
    isSha256: isSha256,
    normalizeManifest: normalizeManifest,
    splitLatest: splitLatest,
    renderTable: renderTable,
    renderCard: renderCard,
    detectPlatform: detectPlatform,
    copyText: copyText,
    loadManifest: loadManifest,
    init: init
  };

  if (root) root.BBTrust = api;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
