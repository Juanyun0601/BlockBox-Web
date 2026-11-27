/* ============================================================
   方块盒子皮肤站 — 多语言运行时
   ------------------------------------------------------------
   用法：
     1. 在每个页面 <head> 里、样式表之前引入本文件；
     2. 文案字典放在 /assets/i18n/<code>.js，按当前语言按需加载；
     3. 页面不需要 data-* 标记：脚本按纯文本节点与
        placeholder / title / aria-label / alt 查表替换；
     4. 顶栏、页脚、弹窗、提示条等由脚本动态渲染的文字由
        MutationObserver 自动补翻。
   语言优先级：URL ?lang= → 跨站 Cookie → localStorage → <html lang> → 简体中文
   占位符：字典键里的 {n} 会按原文中的数字依次还原，
       例如键「{n} 件皮肤」→ 原文「12 件皮肤」→ 译文「12 skins」。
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
  var STORE_KEY = "bbskin-lang";
  var COOKIE_KEY = "bb_lang";
  var LEGACY_KEYS = ["bbskin-lang", "bbf-lang", "bb_site_lang"];
  var DEFAULT_LANG = "zh-CN";
  var DICT_VER = "20261126b";
  var SKIP_TAGS = { script: 1, style: 1, svg: 1, pre: 1, code: 1, kbd: 1, samp: 1, var: 1, textarea: 1 };
  var ATTRS = ["placeholder", "title", "aria-label", "alt"];
  var SKIP_SELECTOR = "[data-i18n-skip], .comment-body, .md-body, .bio-text";
  var CJK = /[\u4e00-\u9fff]/;
  var WS = /\s+/g;

  /* ---------------- 语言判定 ---------------- */

  function known(code) {
    if (!code) return null;
    code = String(code);
    for (var i = 0; i < LANGS.length; i++) {
      if (LANGS[i].code.toLowerCase() === code.toLowerCase()) return LANGS[i].code;
    }
    return null;
  }

  function fromTag(tag) {
    var raw = String(tag || "");
    var base = raw.split("-")[0].toLowerCase();
    if (base === "zh") return /hant|tw|hk|mo/i.test(raw) ? "zh-TW" : "zh-CN";
    return known(base);
  }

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
    } catch (e) { /* ignore */ }
  }

  function remember(code) {
    try { localStorage.setItem(STORE_KEY, code); } catch (e) { /* ignore */ }
    writeCookie(code);
  }

  function detectLang() {
    try {
      var q = new URLSearchParams(window.location.search).get("lang");
      if (q) {
        var c = fromTag(q);
        if (c) {
          remember(c);
          return c;
        }
      }
    } catch (e) { /* ignore */ }
    var fromCookie = readCookie();
    if (fromCookie) return fromCookie;
    try {
      var saved = localStorage.getItem(STORE_KEY);
      if (saved && known(saved)) return known(saved);
      for (var i = 0; i < LEGACY_KEYS.length; i++) {
        var legacy = localStorage.getItem(LEGACY_KEYS[i]);
        if (legacy && known(legacy)) return known(legacy);
      }
    } catch (e) { /* 隐私模式忽略 */ }
    return fromTag(document.documentElement.getAttribute("lang")) || DEFAULT_LANG;
  }

  var currentLang = detectLang();
  var dict = null;

  /* ---------------- 字典加载 ---------------- */

  function dictPath(code) {
    return "/assets/i18n/" + code + ".js?v=" + DICT_VER;
  }

  function loadDict(code) {
    if (code === DEFAULT_LANG) return;
    if (document.readyState === "loading") {
      document.write('<script src="' + dictPath(code) + '"><\/script>');
      return;
    }
    var s = document.createElement("script");
    s.src = dictPath(code);
    document.head.appendChild(s);
  }

  function getDict() {
    if (!dict) {
      dict = window.BBS_I18N_DICT || null;
      patterns = null;
    }
    return dict;
  }

  /* ---------------- 查表替换 ---------------- */

  function norm(s) {
    return String(s == null ? "" : s).replace(WS, " ").trim();
  }

  function keyOf(s) {
    return norm(s).replace(/[\d.,]+/g, "{n}");
  }

  function lookup(text) {
    var d = getDict();
    if (!d || !text) return null;
    if (Object.prototype.hasOwnProperty.call(d, text)) return d[text];
    var k = keyOf(text);
    if (k === text) return null;
    return Object.prototype.hasOwnProperty.call(d, k) ? d[k] : null;
  }

  function fillNumbers(tpl, text) {
    var nums = text.match(/[\d.,]+/g) || [];
    var need = (tpl.match(/\{n\}/g) || []).length;
    if (need !== nums.length) return null;
    var i = 0;
    return tpl.replace(/\{n\}/g, function () { return nums[i++]; });
  }

  /* JS 模板里的动态内容（数量、用户名、时间）在字典里写成 {s} / {n}，
     运行时按整句形状匹配，再把原值填回去，避免一句里夹一个中文片段 */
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

  function translate(text) {
    var m = /^(\s*)([\s\S]*?)(\s*)$/.exec(text);
    var lead = m ? m[1] : "";
    var core = m ? m[2] : text;
    var trail = m ? m[3] : "";
    if (!CJK.test(core)) return null;
    var hit = lookup(core);
    var caps = null;
    if (hit == null) {
      var pm = matchPattern(core);
      if (pm) { hit = pm.tpl; caps = pm.caps; }
    }
    if (hit == null) return null;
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
      if (filled == null) return null;
      hit = filled;
    }
    if (hit === core) return null;
    return lead + hit + trail;
  }

  function isSkipped(el) {
    if (!el || !el.closest) return false;
    var tag = el.tagName ? el.tagName.toLowerCase() : "";
    if (SKIP_TAGS[tag]) return true;
    return !!el.closest(SKIP_SELECTOR);
  }

  function translateAttributes(el) {
    for (var i = 0; i < ATTRS.length; i++) {
      var a = ATTRS[i];
      if (!el.hasAttribute || !el.hasAttribute(a)) continue;
      var v = el.getAttribute(a);
      if (!v || !CJK.test(v)) continue;
      var t = translate(v);
      if (t !== null) el.setAttribute(a, t);
    }
  }

  function translateChildren(node) {
    var child = node.firstChild;
    while (child) {
      var next = child.nextSibling;
      if (child.nodeType === 3) {
        if (CJK.test(child.nodeValue)) {
          var t = translate(child.nodeValue);
          if (t !== null) child.nodeValue = t;
        }
      } else if (child.nodeType === 1) {
        if (!isSkipped(child)) {
          translateAttributes(child);
          translateChildren(child);
        }
      }
      child = next;
    }
  }

  var observerPending = false;
  var observerStarted = false;

  function startObserver() {
    if (observerStarted || !window.MutationObserver || !document.body) return;
    observerStarted = true;
    var mo = new MutationObserver(function (muts) {
      if (observerPending) return;
      var relevant = false;
      for (var i = 0; i < muts.length; i++) {
        var m = muts[i];
        if (m.type === "childList" && (m.addedNodes.length || m.removedNodes.length)) { relevant = true; break; }
        if (m.type === "characterData") { relevant = true; break; }
      }
      if (!relevant) return;
      observerPending = true;
      setTimeout(function () {
        observerPending = false;
        if (currentLang !== DEFAULT_LANG && getDict()) {
          translateChildren(document.body);
          translateTitle();
        }
        ensureSwitcher();
      }, 60);
    });
    mo.observe(document.body, { childList: true, subtree: true, characterData: true });
  }

  function translateTitle() {
    var title = document.querySelector("title");
    if (!title || !title.textContent) return;
    var t = translate(title.textContent);
    if (t !== null) {
      title.textContent = t;
      return;
    }
    /* 皮肤名 / 玩家名 + 「 · 方块皮肤站」这类动态标题：只翻后缀 */
    var m = /^([\s\S]*?)\s·\s方块皮肤站$/.exec(title.textContent);
    if (m) {
      var prefix = translate(m[1]);
      var suffix = lookup("方块皮肤站") || "方块皮肤站";
      title.textContent = (prefix === null ? m[1] : prefix) + " · " + suffix;
    }
  }

  function translateHead() {
    translateTitle();
    var metas = document.querySelectorAll('meta[name="description"], meta[property^="og:"]');
    for (var i = 0; i < metas.length; i++) translateAttributes(metas[i]);
  }

  /* ---------------- 语言切换器 ---------------- */

  function ensureSwitcher() {
    var host = document.querySelector(".nav-actions");
    if (!host || document.getElementById("langSwitch")) return;
    var wrap = document.createElement("label");
    wrap.className = "lang-switch";
    wrap.id = "langSwitch";
    wrap.setAttribute("data-i18n-skip", "");
    wrap.setAttribute("title", "Language / 语言");
    var sel = document.createElement("select");
    sel.setAttribute("aria-label", "Language");
    for (var i = 0; i < LANGS.length; i++) {
      var o = document.createElement("option");
      o.value = LANGS[i].code;
      o.textContent = LANGS[i].label;
      if (LANGS[i].code === currentLang) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener("change", function () { setLang(sel.value); });
    wrap.appendChild(sel);
    var theme = host.querySelector("#themeToggle");
    if (theme && theme.parentNode === host) host.insertBefore(wrap, theme);
    else host.insertBefore(wrap, host.firstChild);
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

  /** 给构建脚本 / 自动检查用：扫出页面上还没被替换的中文单元。 */
  function extractUnits() {
    var out = { texts: [], attrs: [] };
    function push(list, key) {
      if (!key || !CJK.test(key)) return;
      if (list.indexOf(key) < 0) list.push(key);
    }
    function attrsOf(el) {
      for (var i = 0; i < ATTRS.length; i++) {
        var v = el.getAttribute(ATTRS[i]);
        if (v && CJK.test(v)) push(out.attrs, norm(v));
      }
    }
    function walk(node) {
      var child = node.firstChild;
      while (child) {
        if (child.nodeType === 3) {
          if (CJK.test(child.nodeValue)) push(out.texts, norm(child.nodeValue));
        } else if (child.nodeType === 1) {
          if (!isSkipped(child)) {
            attrsOf(child);
            walk(child);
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

  window.BBS = {
    lang: function () { return currentLang; },
    t: function (s) {
      var t = translate(s);
      return t === null ? s : t;
    },
    tf: function (tpl) {
      var t = translate(tpl);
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

  document.documentElement.setAttribute("lang", metaOf(currentLang).htmlLang);

  loadDict(currentLang);

  function apply() {
    if (!document.body) return;
    if (currentLang !== DEFAULT_LANG) {
      if (!getDict()) {
        setTimeout(apply, 120);
        return;
      }
      translateHead();
      translateChildren(document.body);
    }
    ensureSwitcher();
    startObserver();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", apply);
  } else {
    apply();
  }
})();
