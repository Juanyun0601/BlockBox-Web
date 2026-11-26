/* ============================================================
   方块图书馆 BlockBox Library — 交互脚本
   1. 顶栏吸顶 / 移动端导航与章节抽屉
   2. 右侧本页目录（自动生成 + 滚动高亮）
   3. 标题锚点、代码块一键复制、阅读进度、回到顶部
   4. 跨文档搜索（Ctrl/⌘ + K，数据来自 assets/search-index.json）
   ============================================================ */
(function () {
  'use strict';

  var doc = document;
  var $ = function (sel, root) { return (root || doc).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); };

  /* ---------------- 顶栏吸顶 ---------------- */
  var head = $('.site-head');
  if (head) {
    var onScrollHead = function () {
      head.classList.toggle('is-stuck', window.scrollY > 6);
    };
    onScrollHead();
    window.addEventListener('scroll', onScrollHead, { passive: true });
  }

  /* ---------------- 移动端抽屉 ---------------- */
  var burger = $('.nav-burger');
  var navDrawer = $('.nav-drawer');
  var side = $('.doc-side');
  var scrim = $('.side-scrim');
  var closeBtn = $('.side-close');

  function closeNavDrawer() {
    if (!navDrawer) return;
    navDrawer.classList.remove('is-open');
    if (burger) burger.setAttribute('aria-expanded', 'false');
  }
  function openNavDrawer() {
    if (!navDrawer) return;
    navDrawer.classList.add('is-open');
    if (burger) burger.setAttribute('aria-expanded', 'true');
  }
  function openSide() {
    if (!side) return;
    side.classList.add('is-open');
    if (scrim) scrim.classList.add('is-on');
    doc.body.style.overflow = 'hidden';
    if (side) side.setAttribute('aria-hidden', 'false');
  }
  function closeSide() {
    if (!side) return;
    side.classList.remove('is-open');
    if (scrim) scrim.classList.remove('is-on');
    doc.body.style.overflow = '';
    side.setAttribute('aria-hidden', 'true');
  }

  if (burger) {
    burger.addEventListener('click', function () {
      if (side) {
        if (side.classList.contains('is-open')) closeSide(); else openSide();
      } else if (navDrawer) {
        if (navDrawer.classList.contains('is-open')) closeNavDrawer(); else openNavDrawer();
      }
    });
  }
  if (scrim) scrim.addEventListener('click', closeSide);
  if (closeBtn) closeBtn.addEventListener('click', closeSide);
  $$('.side-links a').forEach(function (a) {
    a.addEventListener('click', function () {
      if (window.matchMedia('(max-width: 920px)').matches) closeSide();
    });
  });
  if (navDrawer) {
    $$('a', navDrawer).forEach(function (a) {
      a.addEventListener('click', closeNavDrawer);
    });
    doc.addEventListener('click', function (e) {
      if (!navDrawer.classList.contains('is-open')) return;
      if (navDrawer.contains(e.target) || (burger && burger.contains(e.target))) return;
      closeNavDrawer();
    });
  }
  window.addEventListener('resize', function () {
    if (window.innerWidth > 920) closeSide();
  });

  /* ---------------- 正文：锚点 / 目录 / 复制 / 进度 ---------------- */
  var article = $('.doc-body');
  var headings = [];

  if (article) {
    /* 标题锚点 */
    $$('h2[id], h3[id], h4[id]', article).forEach(function (h) {
      if (h.querySelector('.h-anchor')) return;
      var a = doc.createElement('a');
      a.className = 'h-anchor';
      a.href = '#' + h.id;
      a.setAttribute('aria-label', '复制本节链接');
      a.textContent = '#';
      h.appendChild(a);
    });

    headings = $$('h2[id], h3[id]', article);

    /* 右侧本页目录 */
    var tocNav = $('#pageToc');
    if (tocNav && headings.length) {
      var frag = doc.createDocumentFragment();
      headings.forEach(function (h) {
        var a = doc.createElement('a');
        a.href = '#' + h.id;
        a.textContent = h.childNodes.length ? h.childNodes[0].textContent.trim() || h.textContent.replace('#', '').trim() : h.textContent.trim();
        if (h.tagName === 'H3') a.className = 'lv3';
        frag.appendChild(a);
      });
      tocNav.appendChild(frag);
    }

    /* 宽表格套一层横向滚动容器，手机上不再把正文撑破 */
    $$('table', article).forEach(function (tbl) {
      if (tbl.parentNode && tbl.parentNode.classList && tbl.parentNode.classList.contains('table-wrap')) return;
      var wrap = doc.createElement('div');
      wrap.className = 'table-wrap';
      tbl.parentNode.insertBefore(wrap, tbl);
      wrap.appendChild(tbl);
    });

    /* 代码块复制 */
    $$('pre', article).forEach(function (pre) {
      var code = pre.querySelector('code') || pre;
      var btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'copy-btn';
      btn.textContent = '复制';
      btn.addEventListener('click', function () {
        var text = code.innerText;
        var done = function (ok) {
          btn.textContent = ok ? '已复制' : '复制失败';
          btn.classList.toggle('is-done', ok);
          setTimeout(function () {
            btn.textContent = '复制';
            btn.classList.remove('is-done');
          }, 1600);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
        } else {
          var ta = doc.createElement('textarea');
          ta.value = text;
          ta.style.position = 'fixed';
          ta.style.opacity = '0';
          doc.body.appendChild(ta);
          ta.select();
          var ok = false;
          try { ok = doc.execCommand('copy'); } catch (e) { ok = false; }
          doc.body.removeChild(ta);
          done(ok);
        }
      });
      pre.appendChild(btn);
    });
  }

  /* 阅读进度 + 回到顶部 */
  var bar = doc.createElement('div');
  bar.className = 'read-progress';
  bar.setAttribute('aria-hidden', 'true');
  doc.body.appendChild(bar);

  var toTop = doc.createElement('button');
  toTop.type = 'button';
  toTop.className = 'to-top';
  toTop.setAttribute('aria-label', '回到顶部');
  toTop.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  toTop.addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  doc.body.appendChild(toTop);

  /* ---------------- 滚动监听：目录高亮 / 侧栏高亮 / 进度 ---------------- */
  var sideLinks = $$('.side-links a');
  var tocLinks = $$('#pageToc a');
  var activeId = '';
  var ticking = false;

  function headingAt() {
    var probe = 120;
    var current = headings.length ? headings[0].id : '';
    for (var i = 0; i < headings.length; i++) {
      var rect = headings[i].getBoundingClientRect();
      if (rect.top <= probe) current = headings[i].id;
      else break;
    }
    return current;
  }

  function markActive(id) {
    if (id === activeId) return;
    activeId = id;
    tocLinks.forEach(function (a) {
      a.classList.toggle('is-active', a.getAttribute('href') === '#' + id);
    });
    /* 侧栏没有 h3，只对齐到最近的章节 */
    var target = id;
    if (sideLinks.length && !sideLinks.some(function (a) { return a.getAttribute('href') === '#' + target; })) {
      var idx = headings.findIndex(function (h) { return h.id === id; });
      for (var j = idx; j >= 0; j--) {
        if (headings[j].tagName === 'H2') { target = headings[j].id; break; }
      }
    }
    sideLinks.forEach(function (a) {
      a.classList.toggle('is-active', a.getAttribute('href') === '#' + target);
    });
  }

  function updateOnScroll() {
    ticking = false;
    var st = window.scrollY;
    var h = doc.documentElement.scrollHeight - window.innerHeight;
    bar.style.width = (h > 0 ? Math.min(100, (st / h) * 100) : 0) + '%';
    toTop.classList.toggle('is-on', st > 720);
    if (headings.length) markActive(headingAt());
  }
  window.addEventListener('scroll', function () {
    if (!ticking) {
      ticking = true;
      window.requestAnimationFrame(updateOnScroll);
    }
  }, { passive: true });
  window.addEventListener('resize', function () {
    if (!ticking) {
      ticking = true;
      window.requestAnimationFrame(updateOnScroll);
    }
  }, { passive: true });
  updateOnScroll();

  /* 展开所在分组（侧栏） */
  if (side) {
    $$('.side-group-btn', side).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var open = btn.getAttribute('aria-expanded') !== 'false';
        btn.setAttribute('aria-expanded', open ? 'false' : 'true');
      });
    });
  }

  /* ---------------- 搜索 ---------------- */
  var INDEX_URL = 'assets/search-index.json';
  var searchLayer = null, searchInput = null, searchResults = null, searchCount = null, searchMeta = null;
  var indexData = null;
  var loading = false;
  var selected = -1;

  function normalize(s) {
    return (s || '').toLowerCase().replace(/[\s\u3000]+/g, ' ');
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function tokensOf(q) {
    var norm = normalize(q).trim();
    if (!norm) return [];
    var parts = norm.split(' ').filter(Boolean);
    if (!parts.length) parts = [norm];
    /* 去重、长词优先 */
    return parts.filter(function (v, i) { return parts.indexOf(v) === i; }).sort(function (a, b) { return b.length - a.length; });
  }

  function highlight(text, tokens) {
    var out = esc(text);
    tokens.forEach(function (tk) {
      if (!tk) return;
      var safe = tk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      out = out.replace(new RegExp('(' + safe + ')', 'gi'), '<em>$1</em>');
    });
    return out;
  }

  function snippet(text, q, tokens) {
    var src = String(text || '').replace(/\s+/g, ' ').trim();
    if (!src) return '';
    var lower = src.toLowerCase();
    var pos = -1;
    var needle = normalize(q).trim();
    if (needle) pos = lower.indexOf(needle);
    if (pos < 0) {
      for (var i = 0; i < tokens.length; i++) {
        pos = lower.indexOf(tokens[i]);
        if (pos >= 0) break;
      }
    }
    var start = pos > 46 ? pos - 46 : 0;
    var piece = src.slice(start, start + 150);
    return (start > 0 ? '…' : '') + piece + (start + 150 < src.length ? '…' : '');
  }

  function scoreEntry(e, q, tokens) {
    var h = normalize(e.h);
    var c = normalize(e.c || '');
    var x = normalize(e.x || '');
    var hay = h + ' ' + c + ' ' + x;
    for (var i = 0; i < tokens.length; i++) {
      if (hay.indexOf(tokens[i]) < 0) return 0;
    }
    var qn = normalize(q).trim();
    var s = 0;
    if (h === qn) s += 140;
    else if (h.indexOf(qn) === 0) s += 92;
    else if (h.indexOf(qn) >= 0) s += 64;
    if (c.indexOf(qn) >= 0) s += 26;
    if (x.indexOf(qn) >= 0) s += 18;
    tokens.forEach(function (tk) {
      if (h.indexOf(tk) >= 0) s += 26;
      if (c.indexOf(tk) >= 0) s += 7;
      if (x.indexOf(tk) >= 0) s += 4;
    });
    /* 章比小节更值得先看 */
    if (e.lvl === 2) s += 14;
    return s;
  }

  function runSearch(q) {
    var tokens = tokensOf(q);
    var list = [];
    if (!tokens.length) return list;
    var qn = normalize(q).trim();
    indexData.entries.forEach(function (e) {
      var s = scoreEntry(e, qn, tokens);
      if (s > 0) list.push({ e: e, s: s });
    });
    list.sort(function (a, b) { return b.s - a.s; });
    return list.slice(0, 40);
  }

  function pageShort(e) {
    return e.pt || '文档';
  }

  function renderSuggest() {
    searchResults.innerHTML = '';
    var pages = {};
    indexData.entries.forEach(function (e) {
      if (!pages[e.p]) pages[e.p] = { url: e.p, title: e.title || e.p, items: [] };
      if (pages[e.p].items.length < 3 && !e.i) pages[e.p].items.push(e);
    });
    var frag = doc.createDocumentFragment();
    var intro = doc.createElement('div');
    intro.className = 'search-empty';
    intro.style.padding = '16px 18px 8px';
    intro.style.textAlign = 'left';
    intro.innerHTML = '<b style="margin-bottom:4px">输入关键词开始搜索</b>支持中文与英文，多个关键词用空格分隔，例如 <code>plugin.json 权限</code>、<code>OAuth 刷新令牌</code>、<code>联机 邀请码</code>。';
    frag.appendChild(intro);
    Object.keys(pages).forEach(function (k) {
      pages[k].items.forEach(function (e) {
        frag.appendChild(itemNode(e, [], ''));
      });
    });
    searchResults.appendChild(frag);
    searchCount.textContent = '';
    searchMeta.querySelector('.search-hint').textContent = indexData.entries.length + ' 个章节已收录';
  }

  function itemNode(e, tokens, q) {
    var a = doc.createElement('a');
    a.className = 'sr-item';
    a.href = e.p + (e.i ? '#' + e.i : '');
    var snip = snippet(e.x, q, tokens);
    a.innerHTML =
      '<div class="sr-top"><span class="sr-page">' + esc(pageShort(e)) + '</span>' +
      '<span class="sr-title">' + highlight(e.h, tokens) + '</span></div>' +
      (e.c ? '<div class="sr-crumb">' + esc(e.c) + '</div>' : '') +
      (snip ? '<p class="sr-snip">' + highlight(snip, tokens) + '</p>' : '');
    a.addEventListener('click', function () { closeSearch(); });
    return a;
  }

  function renderResults(q) {
    var trimmed = q.trim();
    if (!trimmed) { renderSuggest(); return; }
    var hits = runSearch(trimmed);
    var tokens = tokensOf(trimmed);
    searchResults.innerHTML = '';
    selected = -1;
    if (!hits.length) {
      searchResults.innerHTML = '<div class="search-empty"><b>没有找到「' + esc(trimmed) + '」</b>换个关键词试试，或到<a href="https://forum.mcblockbox.top/feedback.html" target="_blank" rel="noopener">论坛反馈</a>告诉我们缺什么。</div>';
      searchCount.textContent = '0 条结果';
      return;
    }
    var frag = doc.createDocumentFragment();
    hits.forEach(function (hit) {
      frag.appendChild(itemNode(hit.e, tokens, trimmed));
    });
    searchResults.appendChild(frag);
    searchCount.textContent = '共 ' + hits.length + (hits.length >= 40 ? '+' : '') + ' 条结果';
    searchMeta.querySelector('.search-hint').textContent = '按相关度排序';
  }

  function select(delta) {
    var items = $$('.sr-item', searchResults);
    if (!items.length) return;
    selected += delta;
    if (selected < 0) selected = items.length - 1;
    if (selected >= items.length) selected = 0;
    items.forEach(function (el, i) { el.classList.toggle('is-sel', i === selected); });
    var cur = items[selected];
    cur.scrollIntoView({ block: 'nearest' });
  }

  function buildSearch() {
    var layer = doc.createElement('div');
    layer.className = 'search-layer';
    layer.id = 'searchLayer';
    layer.innerHTML =
      '<div class="search-panel" role="dialog" aria-modal="true" aria-labelledby="searchTitle">' +
        '<h2 id="searchTitle" class="sr-only">搜索文档</h2>' +
        '<div class="search-field">' +
          '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><path d="m20 20-3.6-3.6"></path></svg>' +
          '<input id="searchInput" type="text" role="combobox" aria-expanded="true" aria-controls="searchResults" autocomplete="off" spellcheck="false" placeholder="搜索文档：plugin.json、联机大厅、OAuth 登录…">' +
          '<button class="search-close" id="searchClose" type="button">Esc</button>' +
        '</div>' +
        '<div class="search-meta" id="searchMeta"><span class="search-hint">正在加载索引…</span><span id="searchCount"></span></div>' +
        '<div class="search-results" id="searchResults" role="listbox" aria-label="搜索结果"></div>' +
        '<div class="search-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> 选择</span><span><kbd>Enter</kbd> 打开</span><span><kbd>Esc</kbd> 关闭</span><span>索引随文档一起更新</span></div>' +
      '</div>';
    doc.body.appendChild(layer);
    return layer;
  }

  function loadIndex() {
    return fetch(INDEX_URL, { cache: 'no-cache' })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      })
      .catch(function (err) {
        console.warn('[library] 搜索索引加载失败：', err);
        return null;
      });
  }

  function openSearch(preset) {
    if (!searchLayer) {
      searchLayer = buildSearch();
      searchInput = $('#searchInput', searchLayer);
      searchResults = $('#searchResults', searchLayer);
      searchCount = $('#searchCount', searchLayer);
      searchMeta = $('#searchMeta', searchLayer);
      $('#searchClose', searchLayer).addEventListener('click', closeSearch);
      searchLayer.addEventListener('click', function (e) {
        if (e.target === searchLayer) closeSearch();
      });
      var debounce = null;
      searchInput.addEventListener('input', function () {
        clearTimeout(debounce);
        var v = searchInput.value;
        debounce = setTimeout(function () { whenReady(function () { renderResults(v); }); }, 70);
      });
      searchInput.addEventListener('keydown', function (e) {
        if (e.key === 'ArrowDown') { e.preventDefault(); select(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); select(-1); }
        else if (e.key === 'Enter') {
          var items = $$('.sr-item', searchResults);
          var pick = selected >= 0 ? items[selected] : items[0];
          if (pick) { window.location.href = pick.getAttribute('href'); }
        }
      });
    }
    searchLayer.classList.add('is-open');
    doc.body.style.overflow = 'hidden';
    if (typeof preset === 'string') searchInput.value = preset;
    searchInput.focus();
    searchInput.select();
    whenReady(function () {
      if (searchInput.value.trim()) renderResults(searchInput.value);
      else renderSuggest();
    });
  }

  function whenReady(fn) {
    if (indexData) { fn(); return; }
    if (loading) { document.addEventListener('library:index-ready', fn, { once: true }); return; }
    loading = true;
    loadIndex().then(function (data) {
      if (data) {
        indexData = data;
        searchMeta.querySelector('.search-hint').textContent = data.entries.length + ' 个章节已收录';
      } else {
        indexData = { entries: [], updated: '' };
        searchMeta.innerHTML = '<span class="search-hint">搜索索引没加载出来（可能正从本地文件打开）。请通过 https://mcblockbox.top/library/ 访问。</span>';
      }
      document.dispatchEvent(new Event('library:index-ready'));
      fn();
    });
  }

  function closeSearch() {
    if (!searchLayer) return;
    searchLayer.classList.remove('is-open');
    doc.body.style.overflow = '';
  }

  /* 打开入口 */
  $$('[data-search-open]').forEach(function (el) {
    el.addEventListener('click', function (e) {
      e.preventDefault();
      openSearch('');
    });
  });
  $$('.hero-search').forEach(function (box) {
    var input = $('input', box);
    var open = function () { openSearch(input && input.value ? input.value : ''); };
    box.addEventListener('click', function (e) { e.preventDefault(); open(); });
    if (input) {
      input.addEventListener('focus', function () { openSearch(input.value); });
      input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter') { e.preventDefault(); openSearch(input.value); }
      });
    }
  });
  $$('[data-search-q]').forEach(function (btn) {
    btn.addEventListener('click', function () { openSearch(btn.getAttribute('data-search-q')); });
  });

  doc.addEventListener('keydown', function (e) {
    var key = e.key;
    var meta = e.ctrlKey || e.metaKey;
    if (meta && (key === 'k' || key === 'K')) {
      e.preventDefault();
      if (searchLayer && searchLayer.classList.contains('is-open')) closeSearch(); else openSearch('');
      return;
    }
    if (key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(doc.activeElement.tagName) && !doc.activeElement.isContentEditable) {
      e.preventDefault();
      openSearch('');
      return;
    }
    if (key === 'Escape') {
      if (searchLayer && searchLayer.classList.contains('is-open')) { closeSearch(); return; }
      closeNavDrawer();
      closeSide();
    }
  });
})();
