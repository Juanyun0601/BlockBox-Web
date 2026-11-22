/* 方块盒子皮肤站 · 前端公共库（零依赖）
   顶栏 / 登录态 / 接口请求 / 皮肤头像 / 弹窗 / 上传 / 主题 */
(function () {
  'use strict';

  const BB = {};
  BB.state = { site: null, me: null, theme: 'light' };

  // ------------------------------------------------------------ 基础工具

  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  BB.esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);
  BB.param = (name) => new URLSearchParams(location.search).get(name);

  BB.num = (value) => {
    const n = Number(value || 0);
    if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)} 万`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  };

  const pad = (n) => String(n).padStart(2, '0');
  BB.time = (seconds) => {
    if (!seconds) return '';
    const diff = Date.now() / 1000 - Number(seconds);
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
    const d = new Date(Number(seconds) * 1000);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return `${sameYear ? '' : `${d.getFullYear()}-`}${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };

  BB.datetime = (seconds) => {
    if (!seconds) return '';
    const d = new Date(Number(seconds) * 1000);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };

  // ------------------------------------------------------------ 论坛资源

  // 论坛头像等资源存在论坛域名下；后端返回的是 /uploads/... 这样的站内路径
  BB.forumUrl = (path) => {
    const value = String(path || '');
    if (!value) return '';
    if (/^https?:\/\//i.test(value)) return value;
    const base = BB.state.site?.forum || 'https://forum.mcblockbox.top';
    return value.startsWith('/') ? base + value : `${base}/${value}`;
  };

  // ------------------------------------------------------------ 接口

  BB.api = async function (path, options = {}) {
    const { method = 'GET', body, raw, headers = {} } = options;
    const init = {
      method,
      headers: { accept: 'application/json', ...headers },
      credentials: 'same-origin',
    };
    if (body !== undefined) {
      if (raw) {
        init.body = body;
      } else {
        init.headers['content-type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
    }
    const res = await fetch(path, init);
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = { error: text };
    }
    if (!res.ok) {
      const error = new Error((data && (data.error || data.message)) || `请求失败（${res.status}）`);
      error.status = res.status;
      error.code = data && data.code;
      error.data = data;
      throw error;
    }
    return data;
  };

  BB.loginLink = (next) => {
    const target = next || location.pathname + location.search;
    return `/login?next=${encodeURIComponent(target)}`;
  };

  // ------------------------------------------------------------ 提示条

  BB.toast = (message, kind = '') => {
    let stack = document.querySelector('.toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.className = 'toast-stack';
      document.body.appendChild(stack);
    }
    const item = document.createElement('div');
    item.className = `toast ${kind ? `toast-${kind}` : ''}`;
    item.textContent = message;
    stack.appendChild(item);
    requestAnimationFrame(() => item.classList.add('show'));
    setTimeout(() => {
      item.classList.remove('show');
      setTimeout(() => item.remove(), 260);
    }, 2600);
  };

  // ------------------------------------------------------------ 主题

  BB.applyTheme = (theme) => {
    BB.state.theme = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.dataset.theme = BB.state.theme;
    const button = document.getElementById('themeToggle');
    if (button) {
      button.innerHTML = BB.state.theme === 'dark' ? iconSun() : iconMoon();
      button.title = BB.state.theme === 'dark' ? '切换到浅色' : '切换到深色';
    }
  };

  const iconSun = () =>
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5 5l1.4 1.4M17.6 17.6 19 19M19 5l-1.4 1.4M6.4 17.6 5 19"/></svg>';
  const iconMoon = () =>
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5Z"/></svg>';

  // ------------------------------------------------------------ 皮肤头像

  /** 把皮肤图裁成脑袋（含帽子层）画进 canvas，卡片和列表都用它 */
  BB.paintHead = function (canvas, skinUrl, size) {
    if (!canvas || !skinUrl) return;
    const px = size || canvas.width || 48;
    canvas.width = px;
    canvas.height = px;
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      ctx.clearRect(0, 0, px, px);
      ctx.drawImage(img, 8, 8, 8, 8, 0, 0, px, px);
      if (img.height >= 64) {
        ctx.drawImage(img, 40, 8, 8, 8, 0, 0, px, px);
      }
    };
    img.src = skinUrl;
  };

  /** 页面里所有 <canvas data-skin="..."> 自动绘制 */
  BB.paintHeads = function (root) {
    (root || document).querySelectorAll('canvas[data-skin]').forEach((canvas) => {
      if (canvas.dataset.painted === canvas.dataset.skin) return;
      canvas.dataset.painted = canvas.dataset.skin;
      BB.paintHead(canvas, canvas.dataset.skin, Number(canvas.dataset.size) || 48);
    });
  };

  BB.avatarHtml = (user, className = 'avatar') => {
    const name = user?.display_name || user?.username || '?';
    if (user?.avatar) {
      return `<img class="${className}" src="${BB.esc(BB.forumUrl(user.avatar))}" alt="${BB.esc(name)}" loading="lazy">`;
    }
    return `<span class="${className} avatar-letter" aria-hidden="true">${BB.esc(name.slice(0, 1).toUpperCase())}</span>`;
  };

  // ------------------------------------------------------------ 顶栏 / 页脚

  const NAV = [
    ['/', '首页', 'home'],
    ['/library.html', '皮肤库', 'library'],
    ['/my.html', '我的衣柜', 'my'],
    ['/about.html', '关于', 'about'],
  ];

  function injectTopbar() {
    const host = document.getElementById('siteNav');
    if (!host) return;
    const page = document.body.dataset.page || '';
    const me = BB.state.me;
    host.innerHTML = `
      <header class="topbar">
        <div class="topbar-inner wrap">
          <a class="brand" href="/">
            <img class="brand-logo" src="/assets/img/logo-cube.png" alt="">
            <span class="brand-text">方块皮肤站<small>SKIN</small></span>
          </a>
          <nav class="nav-links" aria-label="主导航">
            ${NAV.map(
              ([href, label, key]) =>
                `<a href="${href}" class="${page === key ? 'active' : ''}">${label}</a>`,
            ).join('')}
            ${
              me && (me.role === 'admin' || me.role === 'moderator')
                ? `<a href="/admin.html" class="${page === 'admin' ? 'active' : ''}">管理</a>`
                : ''
            }
          </nav>
          <div class="nav-actions">
            <button class="icon-btn" id="themeToggle" type="button" aria-label="切换主题"></button>
            ${
              me
                ? `<a class="nav-user" href="/my.html" title="我的衣柜">
                     ${BB.avatarHtml(me, 'avatar avatar-sm')}
                     <span class="nav-user-name">${BB.esc(me.player_name || me.profile?.player_name || me.display_name || me.username)}</span>
                   </a>`
                : `<a class="btn btn-ghost btn-sm" href="${BB.loginLink()}">登录</a>
                   <a class="btn btn-primary btn-sm" href="${BB.loginLink('/my.html')}">开始使用</a>`
            }
          </div>
        </div>
      </header>`;
    document.getElementById('themeToggle')?.addEventListener('click', () => {
      const next = BB.state.theme === 'dark' ? 'light' : 'dark';
      try {
        localStorage.setItem('bbskin-theme', next);
      } catch (e) {
        /* ignore */
      }
      BB.applyTheme(next);
    });
  }

  function injectFooter() {
    const host = document.getElementById('siteFooter');
    if (!host) return;
    const links = BB.state.site || {};
    host.innerHTML = `
      <footer class="footer">
        <div class="wrap footer-inner">
          <div class="footer-brand">
            <img src="/assets/img/logo-cube.png" alt="">
            <div>
              <b>方块皮肤站</b>
              <p>与方块盒子论坛账号互通的第三方 Minecraft 账户平台。</p>
            </div>
          </div>
          <div class="footer-links">
            <a href="${BB.esc(links.website || 'https://mcblockbox.top')}" target="_blank" rel="noopener">方块盒子官网</a>
            <a href="${BB.esc(links.forum || 'https://forum.mcblockbox.top')}" target="_blank" rel="noopener">方块盒子论坛</a>
            <a href="${BB.esc(links.launcher || 'https://mcblockbox.top/download.html')}" target="_blank" rel="noopener">下载启动器</a>
            <a href="/about.html">关于皮肤站</a>
            <a href="${BB.esc(links.github || 'https://github.com/Juanyun0601/BlockBox')}" target="_blank" rel="noopener">开源仓库</a>
          </div>
          <div class="footer-copy">© ${new Date().getFullYear()} 方块盒子 · 皮肤站 v${BB.esc(links.version || '0.1.0')}</div>
        </div>
      </footer>`;
  }

  // ------------------------------------------------------------ 弹窗

  BB.modal = function ({ title = '', body = '', footer = '', width = 760, className = '', onClose = null }) {
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    overlay.innerHTML = `
      <div class="modal ${className}" style="max-width:${width}px" role="dialog" aria-modal="true">
        <div class="modal-head">
          <h3>${BB.esc(title)}</h3>
          <button class="icon-btn modal-close" type="button" aria-label="关闭">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="m6 6 12 12M18 6 6 18"/></svg>
          </button>
        </div>
        <div class="modal-body">${body}</div>
        ${footer ? `<div class="modal-foot">${footer}</div>` : ''}
      </div>`;
    document.body.appendChild(overlay);
    document.body.classList.add('modal-open');
    const close = () => {
      if (overlay.dataset.closed) return;
      overlay.dataset.closed = '1';
      overlay.classList.remove('show');
      setTimeout(() => overlay.remove(), 180);
      if (!document.querySelector('.modal-overlay')) document.body.classList.remove('modal-open');
      if (typeof onClose === 'function') onClose();
    };
    overlay.addEventListener('click', (event) => {
      if (event.target === overlay || event.target.closest('.modal-close')) close();
    });
    document.addEventListener(
      'keydown',
      function onKey(event) {
        if (event.key === 'Escape') {
          close();
          document.removeEventListener('keydown', onKey);
        }
      },
      { once: false },
    );
    requestAnimationFrame(() => overlay.classList.add('show'));
    return { overlay, close, root: overlay.querySelector('.modal') };
  };

  // ------------------------------------------------------------ 上传

  BB.pickImage = function ({ accept = 'image/png', maxBytes = 1024 * 1024 } = {}) {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.addEventListener('change', () => {
        const file = input.files && input.files[0];
        if (!file) return reject(new Error('cancelled'));
        if (file.size > maxBytes) return reject(new Error(`图片不能超过 ${Math.round(maxBytes / 1024)} KB`));
        if (!/^image\/png$/i.test(file.type) && !/\.png$/i.test(file.name)) {
          return reject(new Error('请选择 PNG 图片'));
        }
        resolve(file);
      });
      input.click();
    });
  };

  /** 一次选多张 PNG（批量上传用） */
  BB.pickImages = function ({ accept = 'image/png', maxBytes = 1024 * 1024, limit = 20 } = {}) {
    return new Promise((resolve, reject) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.multiple = true;
      input.addEventListener('change', () => {
        const files = [...(input.files || [])].slice(0, limit);
        if (!files.length) return reject(new Error('cancelled'));
        const tooBig = files.find((file) => file.size > maxBytes);
        if (tooBig) return reject(new Error(`「${tooBig.name}」超过 ${Math.round(maxBytes / 1024)} KB`));
        const badType = files.find((file) => !/^image\/png$/i.test(file.type) && !/\.png$/i.test(file.name));
        if (badType) return reject(new Error(`「${badType.name}」不是 PNG 图片`));
        resolve(files);
      });
      input.click();
    });
  };

  /** 把 File 读成 dataURL（预览用） */
  BB.readAsDataURL = (file) =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });

  /** 读 PNG 尺寸，用来在前端先拦一下不合适的图 */
  BB.pngSize = (file) =>
    new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        resolve({ width: img.naturalWidth, height: img.naturalHeight });
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('这张图读不出来，请换一张 PNG'));
      };
      img.src = url;
    });

  // ------------------------------------------------------------ 启动

  /**
   * 所有页面先到这里：拉站点信息 + 登录态，画好顶栏页脚，再交给页面自己的逻辑。
   * 页面脚本用 BB.boot(async (data) => { ... }) 注册。
   */
  const pending = [];
  BB.boot = (fn) => pending.push(fn);

  async function start() {
    try {
      const saved = localStorage.getItem('bbskin-theme');
      BB.applyTheme(saved || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'));
    } catch (e) {
      BB.applyTheme('light');
    }

    try {
      const data = await BB.api('/api/site');
      BB.state.site = data.site;
      BB.state.me = data.me ? { ...data.me.user, profile: data.me.profile } : null;
      BB.state.data = data;
    } catch (error) {
      BB.toast(error.message || '站点信息加载失败', 'error');
    }

    injectTopbar();
    injectFooter();
    BB.applyTheme(BB.state.theme);
    BB.paintHeads();

    for (const fn of pending) {
      try {
        await fn(BB.state.data || {});
      } catch (error) {
        console.error(error);
        BB.toast(error.message || '页面加载失败', 'error');
      }
    }
  }

  document.addEventListener('DOMContentLoaded', start);
  window.BB = BB;
})();
