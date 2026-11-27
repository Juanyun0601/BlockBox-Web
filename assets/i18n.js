/* ============================================================
   方块盒子 BlockBox 官网 — 多语言运行时
   ------------------------------------------------------------
   用法：
     1. 在 <head> 里引入本文件（官网 / 图书馆 / 文档页共用）；
     2. 文案字典放在 assets/i18n/<code>.js，按当前语言按需加载；
        子站点（如图书馆）用 data-i18n-extra="library" 追加自己的字典
        （文件名为 assets/i18n/library-<code>.js，会合并进同一张表）；
     3. 页面里不需要任何 data-* 标记：脚本会按「元素整句 HTML」
        和「纯文本节点」两种粒度去字典里查表替换。
   语言优先级：URL ?lang= → 跨站 Cookie → localStorage → <html lang> → 简体中文
   ============================================================ */
(function () {
  "use strict";

  var LANGS = [
    { code: "zh-CN", label: "简体中文", htmlLang: "zh-CN" },
    { code: "zh-TW", label: "繁體中文", htmlLang: "zh-Hant" },
    { code: "en",    label: "English",  htmlLang: "en" },
    { code: "es",    label: "Español",  htmlLang: "es" },
    { code: "ja",    label: "日本語",    htmlLang: "ja" },
    { code: "ru",    label: "Русский",  htmlLang: "ru" }
  ];
  var STORE_KEY = "bb_site_lang";
  var COOKIE_KEY = "bb_lang";
  var LEGACY_KEYS = ["bb_site_lang", "bbf-lang", "bbskin-lang"];
  var DEFAULT_LANG = "zh-CN";
  var SKIP_TAGS = { script: 1, style: 1, svg: 1, pre: 1, code: 1, kbd: 1, samp: 1, var: 1, textarea: 1 };
  var ATTRS = ["placeholder", "title", "aria-label", "alt"];
  var CJK = /[\u4e00-\u9fff]/;
  var WS = /\s+/g;

  /* ---------------- 语言判定 ---------------- */

  function known(code) {
    for (var i = 0; i < LANGS.length; i++) {
      if (LANGS[i].code.toLowerCase() === String(code).toLowerCase()) return LANGS[i].code;
    }
    return null;
  }

  function langFromTag(tag) {
    var raw = String(tag || "");
    var base = raw.split("-")[0].toLowerCase();
    if (base === "zh") return /hant|tw|hk|mo/i.test(raw) ? "zh-TW" : "zh-CN";
    return known(base);
  }

  function langFromQuery() {
    try {
      var q = new URLSearchParams(window.location.search).get("lang");
      if (!q) return null;
      return langFromTag(q);
    } catch (e) {
      return null;
    }
  }

  /* 官网 / 论坛 / 皮肤站同属一个主域，语言选择写进 Cookie 才能跨站生效 */
  function cookieDomain() {
    try {
      var h = String(location.hostname || "").toLowerCase();
      if (h === "mcblockbox.top" || /\.mcblockbox\.top$/.test(h)) return ".mcblockbox.top";
      if (h === "blockbox.cc.cd" || /\.blockbox\.cc\.cd$/.test(h)) return ".blockbox.cc.cd";
    } catch (e) { /* ignore */ }
    return "";
  }

  function readCookie() {
    try {
      var parts = String(document.cookie || "").split(";");
      for (var i = 0; i < parts.length; i++) {
        var kv = parts[i].replace(/^\s+/, "").split("=");
        if (kv[0] === COOKIE_KEY) return known(decodeURIComponent(kv.slice(1).join("=")));
      }
    } catch (e) { /* ignore */ }
    return null;
  }

  function writeCookie(code) {
    try {
      var parts = [
        COOKIE_KEY + "=" + encodeURIComponent(code),
        "path=/",
        "max-age=31536000",
        "SameSite=Lax"
      ];
      var domain = cookieDomain();
      if (domain) parts.push("domain=" + domain);
      document.cookie = parts.join("; ");
    } catch (e) { /* 隐私模式忽略 */ }
  }

  function remember(code) {
    try { localStorage.setItem(STORE_KEY, code); } catch (e) { /* ignore */ }
    writeCookie(code);
  }

  function detectLang() {
    var fromQuery = langFromQuery();
    if (fromQuery) {
      /* 通过 ?lang= 分享进来时记住选择，站内跳转不会掉回中文 */
      remember(fromQuery);
      return fromQuery;
    }
    var fromCookie = readCookie();
    if (fromCookie) return fromCookie;
    try {
      var saved = localStorage.getItem(STORE_KEY);
      if (saved && known(saved)) return known(saved);
      /* 兼容老版各站独立的语言记录 */
      for (var i = 0; i < LEGACY_KEYS.length; i++) {
        var legacy = localStorage.getItem(LEGACY_KEYS[i]);
        if (legacy && known(legacy)) return known(legacy);
      }
    } catch (e) { /* 隐私模式下忽略 */ }
    return langFromTag(document.documentElement.getAttribute("lang")) || DEFAULT_LANG;
  }

  var currentLang = detectLang();
  var dict = null;

  /* ---------------- 字典加载 ----------------
     在 <head> 里解析时用 document.write 同步插入，避免页面先闪一下中文。
     插入的脚本会在本脚本返回后、body 解析前执行，所以正文脚本（main.js）
     只要经过 BB.t() 就能直接读到 window.BB_I18N_DICT。 */

  /* 字典版本号：改了字典就改这里，让浏览器重新下载，别用旧译文 */
  var DICT_VER = "20261126b";

  /* 字典目录按本脚本自身的位置推算：官网根目录页面和 trust/、library/ 这类
     子目录页面都能找到 assets/i18n/，也不会因为写在子目录里把路径拼错。 */
  var DICT_BASE = (function () {
    try {
      var s = document.currentScript && document.currentScript.src;
      if (!s) return "assets/i18n/";
      var cut = s.split("?")[0].split("#")[0].replace(/[^/]*$/, "");
      return cut + "i18n/";
    } catch (e) {
      return "assets/i18n/";
    }
  })();

  /* 子站点追加字典：<script src="…/i18n.js" data-i18n-extra="library,something"> */
  var EXTRA_DICTS = (function () {
    try {
      var s = document.currentScript;
      var v = s && s.getAttribute("data-i18n-extra");
      if (!v) return [];
      return v.split(",").map(function (x) { return x.replace(/^\s+|\s+$/g, ""); }).filter(Boolean);
    } catch (e) {
      return [];
    }
  })();

  function dictPaths(code) {
    var out = [];
    if (code !== DEFAULT_LANG) out.push(DICT_BASE + code + ".js?v=" + DICT_VER);
    for (var i = 0; i < EXTRA_DICTS.length; i++) {
      out.push(DICT_BASE + EXTRA_DICTS[i] + "-" + code + ".js?v=" + DICT_VER);
    }
    return out;
  }

  function loadDicts(code) {
    if (code === DEFAULT_LANG) return;
    var paths = dictPaths(code);
    if (document.readyState === "loading") {
      for (var i = 0; i < paths.length; i++) {
        document.write('<script src="' + paths[i] + '"><\/script>');
      }
      return;
    }
    /* 脚本被延迟执行时按顺序加载，追加字典才能正确合并到主字典里 */
    (function next(i) {
      if (i >= paths.length) return;
      var s = document.createElement("script");
      s.src = paths[i];
      s.onload = function () { next(i + 1); };
      s.onerror = function () { next(i + 1); };
      document.head.appendChild(s);
    })(0);
  }

  function getDict() {
    if (dict) return dict;
    var raw = window.BB_I18N_DICT;
    if (!raw) return null;
    patterns = null;
    /* 字典里的键可能带换行（如 AI 演示里的整段回答），统一按空白归一化，
       和 lookup() 查表时的写法保持一致 */
    dict = {};
    for (var k in raw) {
      if (Object.prototype.hasOwnProperty.call(raw, k)) dict[norm(k)] = raw[k];
    }
    return dict;
  }

  /* ---------------- 查表替换 ---------------- */

  function norm(s) {
    return (s || "").replace(WS, " ").trim();
  }

  /** 和论坛一致：把数字统一换成 {n}，动态数字也能对上同一张表 */
  function keyOf(s) {
    return norm(s).replace(/[\d.,]+/g, "{n}");
  }

  function fillNumbers(tpl, text) {
    var nums = String(text).match(/[\d.,]+/g) || [];
    var parts = String(tpl).split("{n}");
    if (parts.length - 1 !== nums.length) return null;
    var out = parts[0];
    for (var i = 0; i < nums.length; i++) out += nums[i] + parts[i + 1];
    return out;
  }

  /** 元素整句的 key：去掉注释后的 innerHTML，再归一化空白 */
  function unitKey(el) {
    var clone = el.cloneNode(true);
    stripComments(clone);
    return norm(clone.innerHTML);
  }

  function stripComments(node) {
    var walker = document.createTreeWalker(node, NodeFilter.SHOW_COMMENT, null);
    var list = [];
    while (walker.nextNode()) list.push(walker.currentNode);
    for (var i = 0; i < list.length; i++) {
      if (list[i].parentNode) list[i].parentNode.removeChild(list[i]);
    }
  }

  function lookup(key) {
    var d = getDict();
    if (!d || !key) return null;
    if (Object.prototype.hasOwnProperty.call(d, key)) return d[key];
    var k = keyOf(key);
    if (k !== key && Object.prototype.hasOwnProperty.call(d, k)) return d[k];
    return null;
  }

  /* JS 模板里的 {s} 占位（数量、用户名、时间）按整句形状匹配，再把原值填回去 */
  var patterns = null;

  function escapeRe(s) {
    return String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function getPatterns() {
    if (patterns) return patterns;
    var d = getDict();
    patterns = [];
    if (!d) return patterns;
    for (var k in d) {
      if (!Object.prototype.hasOwnProperty.call(d, k)) continue;
      if (k.indexOf("{s}") < 0) continue;
      var body = escapeRe(k)
        .replace(/\\\{s\\\}/g, "([\\s\\S]*?)")
        .replace(/\\\{n\\\}/g, "([\\d.,]+)");
      try { patterns.push({ re: new RegExp("^" + body + "$"), tpl: d[k] }); } catch (e) { /* ignore */ }
    }
    return patterns;
  }

  function matchPattern(text) {
    var list = getPatterns();
    for (var i = 0; i < list.length; i++) {
      var m = list[i].re.exec(text);
      if (m) return { tpl: list[i].tpl, caps: m.slice(1) };
    }
    return null;
  }

  function translateText(raw) {
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(raw);
    var lead = m ? m[1] : "";
    var core = m ? m[2] : raw;
    var trail = m ? m[3] : "";
    if (!CJK.test(core)) return null;
    var hit = lookup(core);
    var caps = null;
    if (hit === null) {
      var pm = matchPattern(core);
      if (pm) { hit = pm.tpl; caps = pm.caps; }
    }
    if (hit === null) return null;
    if (caps) {
      var idx = 0;
      hit = hit.replace(/\{[ns]\}/g, function () {
        var v = caps[idx++];
        return v == null ? "" : v;
      });
    } else if (hit.indexOf("{s}") >= 0) {
      return null;
    } else if (hit.indexOf("{n}") >= 0) {
      var filled = fillNumbers(hit, core);
      if (filled === null) return null;
      hit = filled;
    }
    if (hit === core) return null;
    return lead + hit + trail;
  }

  function translateAttributes(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      var v = el.getAttribute(a);
      if (!v || !CJK.test(v)) continue;
      var t = translateText(v);
      if (t !== null && t !== v) el.setAttribute(a, t);
    }
    if (el.tagName && el.tagName.toLowerCase() === "meta") {
      var c = el.getAttribute("content");
      if (c && CJK.test(c)) {
        var tc = translateText(c);
        if (tc !== null && tc !== c) el.setAttribute("content", tc);
      }
    }
  }

  /* 子节点先被老字典翻过一半、整句键对不上时，翻完子节点再试一次整句 */
  var RETRY_TAGS = {
    p: 1, li: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
    td: 1, th: 1, dd: 1, dt: 1, figcaption: 1, blockquote: 1,
    div: 1, span: 1, a: 1, button: 1, label: 1, strong: 1, b: 1, em: 1, i: 1
  };

  function translateChildren(node) {
    var child = node.firstChild;
    while (child) {
      var next = child.nextSibling;
      if (child.nodeType === 3) {
        if (CJK.test(child.nodeValue)) {
          var hit = translateText(child.nodeValue);
          if (hit !== null) child.nodeValue = hit;
        }
      } else if (child.nodeType === 1) {
        var tag = child.tagName ? child.tagName.toLowerCase() : "";
        if (SKIP_TAGS[tag] || child.hasAttribute("data-i18n-skip")) {
          child = next;
          continue;
        }
        translateAttributes(child);
        var hasKids = child.children && child.children.length;
        var firstKey = null;
        var before = null;
        if (hasKids) {
          firstKey = unitKey(child);
          var val = lookup(firstKey);
          if (val !== null && val !== child.innerHTML) {
            child.innerHTML = val;
            translateAttributes(child);
            child = next;
            continue;
          }
          before = child.innerHTML;
        }
        translateChildren(child);
        if (hasKids && RETRY_TAGS[tag] && child.innerHTML !== before) {
          var key2 = unitKey(child);
          if (key2 !== firstKey) {
            var val2 = lookup(key2);
            if (val2 !== null && val2 !== child.innerHTML) {
              child.innerHTML = val2;
              translateAttributes(child);
            }
          }
        }
      }
      child = next;
    }
  }

  var applyRetry = false;
  var observerStarted = false;
  var observerPending = false;

  /** 页面里由脚本动态插入的文案（下载页系统识别、AI 演示对话等）也要补翻 */
  function startObserver() {
    if (observerStarted || !window.MutationObserver) return;
    observerStarted = true;
    var mo = new MutationObserver(function (muts) {
      var relevant = false;
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === "characterData") { relevant = true; break; }
        if (m.type === "childList" && (m.addedNodes.length || m.removedNodes.length)) { relevant = true; break; }
      }
      if (!relevant || observerPending) return;
      observerPending = true;
      setTimeout(function () {
        observerPending = false;
        if (document.body) translateChildren(document.body);
        placeSwitcher();
      }, 40);
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function apply() {
    var root = document.body;
    if (!root) return;
    setupSwitcher();
    if (currentLang === DEFAULT_LANG) return;
    if (!getDict()) {
      /* 字典还没就绪（脚本被延迟执行时会发生）：等它加载完再补一次 */
      if (applyRetry) return;
      applyRetry = true;
      var s = document.createElement("script");
      s.src = dictPaths(currentLang)[0] || "";
      s.onload = function () { applyRetry = false; apply(); };
      s.onerror = function () { applyRetry = false; };
      if (s.src) document.head.appendChild(s);
      return;
    }
    translateAttributes(document.documentElement);
    var title = document.querySelector("title");
    if (title && title.textContent) {
      var t = translateText(title.textContent);
      if (t !== null) title.textContent = t;
    }
    var metas = document.querySelectorAll('meta[name="description"], meta[property^="og:"], meta[property^="twitter:"], meta[name^="twitter:"]');
    for (var i = 0; i < metas.length; i++) translateAttributes(metas[i]);
    translateChildren(root);
    startObserver();
  }

  /* ---------------- 语言切换器 ---------------- */

  var MOBILE_BP = "(max-width: 1024px)";

  function isNarrow() {
    if (window.matchMedia) return window.matchMedia(MOBILE_BP).matches;
    return window.innerWidth <= 760;
  }

  /**
   * 桌面端：导航操作区（.nav-actions）里、主题按钮/汉堡按钮之前；
   * 官网这种老结构退回 #navLinks / .nav-inner 的写法；
   * 窄屏：放进折叠菜单或文档抽屉，避免顶部挤不下。
   */
  function switcherTarget() {
    if (isNarrow()) {
      var links = document.getElementById("navLinks");
      if (links) return { host: links, ref: links.firstChild };
      var drawer = document.querySelector(".nav-drawer");
      if (drawer) return { host: drawer, ref: drawer.firstChild };
    }
    var actions = document.querySelector(".nav-actions");
    if (actions) {
      var themeBtn = actions.querySelector(".theme-switch") || actions.querySelector("#themeSwitch");
      var burger = actions.querySelector(".nav-burger") || actions.querySelector(".nav-toggle");
      return { host: actions, ref: themeBtn || burger || null };
    }
    var bar = document.querySelector(".nav-inner");
    if (bar) {
      var theme = bar.querySelector(".theme-switch");
      var toggle = bar.querySelector(".nav-toggle");
      return { host: bar, ref: theme ? theme.nextSibling : (toggle && toggle.parentNode === bar ? toggle : null) };
    }
    return null;
  }

  function placeSwitcher() {
    var wrap = document.getElementById("langSwitch");
    var target = wrap && switcherTarget();
    if (!wrap || !target) return;
    if (wrap.parentNode === target.host && wrap.nextSibling === target.ref) return;
    target.host.insertBefore(wrap, target.ref);
  }

  function setupSwitcher() {
    if (document.getElementById("langSwitch")) {
      placeSwitcher();
      return;
    }
    var target = switcherTarget();
    if (!target) return;
    var wrap = document.createElement("label");
    wrap.className = "lang-switch";
    wrap.id = "langSwitch";
    wrap.setAttribute("data-i18n-skip", "");
    wrap.setAttribute("title", "Language / 语言");
    var globe = document.createElement("span");
    globe.className = "lang-ic";
    globe.setAttribute("aria-hidden", "true");
    globe.textContent = "Aあ";
    var sel = document.createElement("select");
    sel.setAttribute("aria-label", "Language");
    for (var i = 0; i < LANGS.length; i++) {
      var o = document.createElement("option");
      o.value = LANGS[i].code;
      o.textContent = LANGS[i].label;
      if (LANGS[i].code === currentLang) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", function () {
      setLang(sel.value);
    });
    wrap.appendChild(globe);
    wrap.appendChild(sel);
    target.host.insertBefore(wrap, target.ref);
    // 移动端菜单：选完就收起
    sel.addEventListener("change", function () {
      var menu = document.getElementById("navLinks");
      if (menu) menu.classList.remove("open");
      var tg = document.getElementById("navToggle");
      if (tg) { tg.classList.remove("open"); tg.setAttribute("aria-expanded", "false"); }
    });
    // 跨断点时换个位置
    if (window.matchMedia) {
      var mq = window.matchMedia(MOBILE_BP);
      if (mq.addEventListener) mq.addEventListener("change", placeSwitcher);
      else if (mq.addListener) mq.addListener(placeSwitcher);
    }
    window.addEventListener("load", placeSwitcher);
  }

  function setLang(code) {
    code = known(code) || DEFAULT_LANG;
    remember(code);
    var url = new URL(window.location.href);
    if (code === DEFAULT_LANG) url.searchParams.delete("lang");
    else url.searchParams.set("lang", code);
    window.location.replace(url.toString());
  }

  /* ---------------- 对外接口 ---------------- */

  function metaOf(code) {
    for (var i = 0; i < LANGS.length; i++) if (LANGS[i].code === code) return LANGS[i];
    return LANGS[0];
  }

  /**
   * 给构建脚本 / 自动检查用：按运行时的真实口径扫出页面上还没被替换的
   * 中文单元（含整句 HTML、纯文本、属性）。正常页面不需要调用。
   */
  var UNIT_TAGS = {
    p: 1, li: 1, h1: 1, h2: 1, h3: 1, h4: 1, h5: 1, h6: 1,
    td: 1, th: 1, dt: 1, dd: 1, summary: 1, figcaption: 1,
    blockquote: 1, caption: 1, button: 1, label: 1, legend: 1,
    div: 1, span: 1
  };
  var NESTED_BLOCK = {
    div: 1, p: 1, ul: 1, ol: 1, dl: 1, li: 1, section: 1, article: 1,
    table: 1, thead: 1, tbody: 1, tr: 1, td: 1, th: 1, h1: 1, h2: 1,
    h3: 1, h4: 1, h5: 1, h6: 1, pre: 1, blockquote: 1, figure: 1,
    details: 1, form: 1, nav: 1, header: 1, footer: 1, main: 1
  };

  function hasNestedBlock(el) {
    for (var i = 0; i < el.children.length; i++) {
      var tag = el.children[i].tagName ? el.children[i].tagName.toLowerCase() : "";
      if (NESTED_BLOCK[tag]) return true;
    }
    return false;
  }

  /** 行内工具串（哈希、文件名、命令）不整句翻译，交给里面的中文文本节点处理 */
  function unitWorthTranslating(key, tag) {
    var max = tag === "div" ? 600 : (tag === "span" ? 240 : 4000);
    if (!CJK.test(key) || key.length > max) return false;
    if (/<(svg|img|input|iframe|video|canvas)[\s>/]/i.test(key)) return false;
    if (/\S{30,}/.test(key)) return false;
    var cjk = (key.match(/[\u4e00-\u9fff]/g) || []).length;
    return cjk / key.length >= 0.02;
  }

  function extractUnits() {
    var out = { units: [], texts: [], attrs: [] };
    function push(list, key) {
      if (!key || !CJK.test(key)) return;
      if (list.indexOf(key) < 0) list.push(key);
    }
    function attrsOf(el) {
      for (var i = 0; i < ATTRS.length; i++) {
        var v = el.getAttribute(ATTRS[i]);
        if (v && CJK.test(v)) push(out.attrs, norm(v));
      }
      if (el.tagName && el.tagName.toLowerCase() === "meta") {
        var c = el.getAttribute("content");
        if (c && CJK.test(c)) push(out.attrs, norm(c));
      }
    }
    function walk(node) {
      var child = node.firstChild;
      while (child) {
        if (child.nodeType === 3) {
          if (CJK.test(child.nodeValue)) push(out.texts, norm(child.nodeValue));
        } else if (child.nodeType === 1) {
          var tag = child.tagName ? child.tagName.toLowerCase() : "";
          if (!SKIP_TAGS[tag] && !child.hasAttribute("data-i18n-skip")) {
            attrsOf(child);
            if (child.children && child.children.length) {
              var key = unitKey(child);
              var tagName = child.tagName ? child.tagName.toLowerCase() : "";
              if (UNIT_TAGS[tagName] && !hasNestedBlock(child) && unitWorthTranslating(key, tagName)) {
                push(out.units, key);
              } else {
                walk(child);
              }
            } else {
              walk(child);
            }
          }
        }
        child = child.nextSibling;
      }
    }
    if (document.body) walk(document.body);
    var title = document.querySelector("title");
    if (title && CJK.test(title.textContent || "")) push(out.texts, norm(title.textContent));
    return out;
  }

  window.BB = {
    lang: function () { return currentLang; },
    t: function (s) {
      var t = translateText(s);
      return t === null ? s : t;
    },
    /** 带位置参数的模板翻译：BB.tf('已识别 {0}{1}，请选择 {2}。', label, arch, pkg) */
    tf: function (tpl) {
      var t = translateText(tpl);
      var out = t === null ? tpl : t;
      for (var i = 1; i < arguments.length; i++) {
        out = out.split("{" + (i - 1) + "}").join(String(arguments[i]));
      }
      return out;
    },
    setLang: setLang,
    languages: LANGS,
    extract: extractUnits
  };

  var htmlLang = metaOf(currentLang).htmlLang;
  document.documentElement.setAttribute("lang", htmlLang);

  loadDicts(currentLang);
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", apply);
  } else {
    apply();
  }
})();
