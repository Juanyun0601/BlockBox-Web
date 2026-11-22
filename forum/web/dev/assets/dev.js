/* ============================================================
   方块盒子开发者平台 · 公共脚本（零依赖，纯 ES2020）
   包含：接口封装、登录态、顶部导航 / 页脚、Toast、Modal、复制、
        日期格式化、能力目录、human_required 跳验证页，
        以及五个页面（首页 / 控制台 / 应用详情 / 授权 / 审核台）的交互。
   所有用户内容一律通过 textContent 或 setAttribute 写入，不拼未转义 HTML。
   ============================================================ */
(function () {
  'use strict';

  const Dev = {};

  const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  Dev.esc = (value) => String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ESCAPES[ch]);

  Dev.state = { me: null, capabilities: null, humanRedirect: false };

  // 页面注册表：必须定义在所有 Dev.page(...) 调用之前，否则模块注册会直接抛错
  const PAGES = {};
  Dev.page = function (name, init) {
    PAGES[name] = init;
  };

  const CUBE_SVG =
    '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round"><path d="M12 2.6 21 7.4v9.2L12 21.4 3 16.6V7.4z"/><path d="m3 7.4 9 4.8 9-4.8"/><path d="M12 12.2v9.2"/></svg>';
  const SUN_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M2 12h2M20 12h2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M19.1 4.9l-1.4 1.4M6.3 17.7l-1.4 1.4"/></svg>';
  const MOON_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/></svg>';
  const MENU_SVG =
    '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>';
  const LOGOUT_SVG =
    '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/></svg>';

  // ------------------------------------------------------------ DOM 构造

  /**
   * 轻量 createElement：字符串子节点一律作为文本节点插入，天然转义。
   * props 支持 class / text / html（仅限调用方传入的可信常量，如内置 SVG）/ dataset /
   * 以 on 开头的事件 / style 对象 / 普通属性。
   */
  Dev.h = function (tag, props, ...children) {
    const node = document.createElement(tag);
    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (value == null || value === false) continue;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = String(value);
        else if (key === 'html') node.innerHTML = value;
        else if (key === 'value') node.value = String(value);
        else if (key === 'dataset') Object.assign(node.dataset, value);
        else if (key === 'style' && typeof value === 'object') Object.assign(node.style, value);
        else if (key.startsWith('on') && typeof value === 'function') {
          node.addEventListener(key.slice(2).toLowerCase(), value);
        } else node.setAttribute(key, value === true ? '' : String(value));
      }
    }
    const append = (child) => {
      if (child == null || child === false) return;
      if (Array.isArray(child)) child.forEach(append);
      else if (child instanceof Node) node.appendChild(child);
      else node.appendChild(document.createTextNode(String(child)));
    };
    children.forEach(append);
    return node;
  };

  Dev.frag = (...children) => {
    const fragment = document.createDocumentFragment();
    children.flat().forEach((child) => {
      if (child == null || child === false) return;
      fragment.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
    });
    return fragment;
  };

  // ------------------------------------------------------------ 格式化

  const pad2 = (n) => String(n).padStart(2, '0');

  Dev.num = (value) => {
    const n = Number(value || 0);
    if (n >= 10000) return `${(n / 10000).toFixed(n >= 100000 ? 0 : 1)} 万`;
    if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
    return String(n);
  };

  /** 相对时间：刚刚 / x 分钟前 / x 天前 / 2026-11-22 */
  Dev.time = (seconds) => {
    const value = Number(seconds || 0);
    if (!value) return '—';
    const diff = Date.now() / 1000 - value;
    if (diff < 60) return '刚刚';
    if (diff < 3600) return `${Math.floor(diff / 60)} 分钟前`;
    if (diff < 86400) return `${Math.floor(diff / 3600)} 小时前`;
    if (diff < 86400 * 7) return `${Math.floor(diff / 86400)} 天前`;
    const d = new Date(value * 1000);
    const sameYear = d.getFullYear() === new Date().getFullYear();
    return `${sameYear ? '' : `${d.getFullYear()}-`}${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  };

  /** 绝对时间：2026-11-22 16:30 */
  Dev.datetime = (seconds) => {
    const value = Number(seconds || 0);
    if (!value) return '—';
    const d = new Date(value * 1000);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  };

  Dev.selfUrl = () => location.pathname + location.search;
  Dev.param = (name) => new URLSearchParams(location.search).get(name);
  Dev.skeleton = (text = '正在加载…') => Dev.h('div', { class: 'card skeleton', text });

  // ------------------------------------------------------------ 接口

  /** 统一请求：同源 Cookie；错误带 status/code；human_required 自动去验证页 */
  Dev.api = async function (path, options = {}) {
    const { method = 'GET', body, headers = {} } = options;
    const init = { method, headers: { accept: 'application/json', ...headers }, credentials: 'same-origin' };
    if (body !== undefined) {
      init.headers['content-type'] = 'application/json';
      init.body = JSON.stringify(body);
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
      if (error.code === 'human_required' && !Dev.state.humanRedirect) {
        Dev.state.humanRedirect = true;
        location.replace(`/verify.html?next=${encodeURIComponent(Dev.selfUrl())}`);
      }
      throw error;
    }
    return data;
  };

  /** 把接口错误翻成人话；401/403 一定有可读提示 */
  Dev.errorText = function (error, fallback = '操作失败，请稍后重试。') {
    if (!error) return fallback;
    const code = error.code || '';
    if (code === 'login_required' || error.status === 401) return '登录状态已失效，请重新登录后再试。';
    if (code === 'forbidden' || error.status === 403 && !code) return '没有权限执行这个操作。';
    if (code === 'app_suspended') return '这个应用已被下架，暂时不能使用开发者能力。';
    if (code === 'capability_required') return error.message || '这个应用还没有通过对应能力的审核。';
    if (code === 'rate_limited' || error.status === 429) return '操作太频繁了，请稍后再试。';
    if (code === 'not_found' || error.status === 404) return '内容不存在或已经被删除。';
    if (code === 'validation_failed') return error.message || '提交的内容不合法，请检查后重试。';
    if (code === 'human_required') return '需要先完成人机验证，正在跳转…';
    if (code === 'invalid_client') return 'client_id 不正确，或应用已被下架。';
    if (code === 'invalid_redirect_uri') return '回调地址不在应用登记的白名单里。';
    if (code === 'invalid_scope') return '请求了应用还没有获批的权限。';
    return error.message || fallback;
  };

  /** 只允许站内相对路径；用于 next / 回跳参数（和论坛登录页的口径保持一致） */
  Dev.safeNext = function (value, fallback = '/dev/console.html') {
    const raw = String(value == null ? '' : value).trim();
    if (raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') && !raw.includes('\\')) return raw;
    return fallback;
  };

  /** 旧版论坛账号密码登录页：授权页 / OAuth 回调页自己用它，避免套娃跳转 */
  Dev.forumLoginLink = (next) => `/login.html?next=${encodeURIComponent(next || Dev.selfUrl())}`;

  /** 开发者平台统一登录：走平台 OAuth，登录成功后回到 next */
  Dev.loginLink = (next) => `/dev/oauth-login.html?next=${encodeURIComponent(next || Dev.selfUrl())}`;

  // ------------------------------------------------------------ Toast

  Dev.toast = function (message, kind = '') {
    let stack = document.querySelector('.toast-stack');
    if (!stack) {
      stack = Dev.h('div', { class: 'toast-stack' });
      document.body.appendChild(stack);
    }
    const node = Dev.h('div', { class: `toast${kind ? ` toast-${kind}` : ''}`, text: message, role: 'status' });
    stack.appendChild(node);
    setTimeout(() => node.remove(), 3000);
  };

  // ------------------------------------------------------------ 弹窗

  let modalSeq = 0;

  /**
   * 通用弹窗。
   * actions: [{ label, kind: 'primary'|'ghost'|'danger', onClick? }]，onClick 抛错会显示在弹窗里。
   * closable=false 时只能点按钮关闭（一次性密钥用）。
   */
  Dev.modal = function (options = {}) {
    const { title, description, content, actions = [], wide = false, closable = true, onClose } = options;
    const previousFocus = document.activeElement;
    const mask = Dev.h('div', { class: 'modal-mask', 'data-dev-modal': '1' });
    const card = Dev.h('div', { class: `modal-card${wide ? ' modal-wide' : ''}`, role: 'dialog', 'aria-modal': 'true' });
    const titleId = `devModalTitle${modalSeq += 1}`;
    if (title) {
      const heading = Dev.h('h3', { text: title, id: titleId });
      card.appendChild(heading);
      card.setAttribute('aria-labelledby', titleId);
    }
    if (description) card.appendChild(Dev.h('p', { text: description }));
    if (content) {
      if (content instanceof Node) card.appendChild(content);
      else card.appendChild(Dev.h('div', { class: 'small', text: String(content) }));
    }
    const errorBox = Dev.h('div', { class: 'modal-error', role: 'alert' });
    card.appendChild(errorBox);
    const footer = Dev.h('div', { class: 'modal-actions' });

    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      mask.remove();
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
      if (typeof onClose === 'function') onClose();
    };

    for (const action of actions) {
      const kind = action.kind || 'ghost';
      const cls = kind === 'primary' ? 'btn-primary' : kind === 'danger' ? 'btn-danger-solid' : 'btn-ghost';
      const button = Dev.h('button', { type: 'button', class: `btn ${cls}`, text: action.label });
      button.addEventListener('click', async () => {
        errorBox.textContent = '';
        if (typeof action.onClick !== 'function') {
          close();
          return;
        }
        const all = footer.querySelectorAll('button');
        all.forEach((item) => { item.disabled = true; });
        try {
          await action.onClick({ close, card, errorBox, setError: (message) => { errorBox.textContent = message || ''; } });
        } catch (error) {
          errorBox.textContent = Dev.errorText(error);
        } finally {
          all.forEach((item) => { item.disabled = false; });
          button.disabled = false;
        }
      });
      footer.appendChild(button);
    }
    if (footer.childNodes.length) card.appendChild(footer);

    const onKey = (event) => {
      if (event.key === 'Escape' && closable) close();
    };
    if (closable) {
      mask.addEventListener('click', (event) => {
        if (event.target === mask) close();
      });
    }
    document.addEventListener('keydown', onKey);
    mask.appendChild(card);
    document.querySelectorAll('.modal-mask[data-dev-modal]').forEach((node) => node.remove());
    document.body.appendChild(mask);
    document.body.classList.add('modal-open');
    setTimeout(() => {
      const target = card.querySelector('textarea, input, .btn-primary, button');
      if (target) target.focus();
    }, 0);
    return { close, card, mask, errorBox, setError: (message) => { errorBox.textContent = message || ''; } };
  };

  /** 二次确认，返回 Promise<boolean> */
  Dev.confirm = function (options = {}) {
    const { title = '确认操作', message = '', confirmText = '确定', cancelText = '取消', danger = false } = options;
    return new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };
      Dev.modal({
        title,
        content: message ? Dev.h('p', { class: 'small muted', text: message }) : null,
        actions: [
          { label: cancelText, kind: 'ghost', onClick: ({ close }) => { done(false); close(); } },
          { label: confirmText, kind: danger ? 'danger' : 'primary', onClick: ({ close }) => { done(true); close(); } },
        ],
        onClose: () => done(false),
      });
    });
  };

  /** 一次性 client_secret 弹窗：明确「只显示一次」，可复制，不能误关 */
  Dev.showSecret = function (options = {}) {
    const { title = '请保存 client_secret', appName = '', secret = '' } = options;
    const body = Dev.h('div');
    if (appName) body.appendChild(Dev.h('p', { class: 'small muted', text: `应用：${appName}` }));
    const row = Dev.h('div', { class: 'secret-box' });
    row.appendChild(Dev.h('code', { class: 'secret-value', text: secret }));
    const copyBtn = Dev.h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '复制' });
    copyBtn.addEventListener('click', () => Dev.copy(secret, 'client_secret 已复制'));
    row.appendChild(copyBtn);
    body.appendChild(row);
    body.appendChild(
      Dev.h('div', {
        class: 'secret-warning',
        text: '这串 client_secret 只显示这一次，关闭后无法再次查看。请立刻保存到服务器的环境变量里，不要写进前端代码，也不要提交到仓库。',
      }),
    );
    return Dev.modal({
      title,
      content: body,
      closable: false,
      actions: [{ label: '我已保存，关闭', kind: 'primary' }],
    });
  };

  // ------------------------------------------------------------ 复制

  Dev.copy = async function (text, okMessage = '已复制') {
    const value = String(text == null ? '' : text);
    if (!value) return false;
    try {
      await navigator.clipboard.writeText(value);
      Dev.toast(okMessage, 'ok');
      return true;
    } catch {
      // 剪贴板权限被拒时退回 execCommand
      const area = Dev.h('textarea', { text: value, readonly: true });
      area.style.position = 'fixed';
      area.style.opacity = '0';
      area.style.pointerEvents = 'none';
      document.body.appendChild(area);
      let ok = false;
      try {
        area.select();
        ok = document.execCommand('copy');
      } catch {
        ok = false;
      }
      area.remove();
      Dev.toast(ok ? okMessage : '复制失败，请手动选中复制', ok ? 'ok' : 'error');
      return ok;
    }
  };

  // ------------------------------------------------------------ 头像 / 顶栏 / 页脚

  const AVATAR_HUES = [138, 160, 122, 172, 105, 150, 88, 145];

  Dev.avatar = function (user) {
    if (!user) return Dev.h('span', { class: 'avatar', text: '?' });
    if (user.avatar) {
      const span = Dev.h('span', { class: 'avatar' });
      const img = Dev.h('img', { src: user.avatar, alt: user.display_name || user.username || '', loading: 'lazy' });
      img.addEventListener('error', () => {
        span.replaceChildren(document.createTextNode([...String(user.display_name || user.username || '?')][0] || '?'));
      });
      span.appendChild(img);
      return span;
    }
    const name = String(user.display_name || user.username || '?');
    const initial = [...name][0] || '?';
    const key = String(user.username || name);
    let hash = 0;
    for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) % 997;
    const span = Dev.h('span', { class: 'avatar', text: initial });
    span.style.background = `hsl(${AVATAR_HUES[hash % AVATAR_HUES.length]} 42% 44%)`;
    return span;
  };

  Dev.isAdmin = function (me) {
    const user = me || Dev.state.me;
    return !!user && (user.role === 'admin' || user.role === 'moderator');
  };

  Dev.mountNav = function (active) {
    const host = document.getElementById('devNav');
    if (!host) return;
    const me = Dev.state.me;
    const bar = Dev.h('div', { class: 'dev-topbar' });
    const inner = Dev.h('div', { class: 'dev-wrap dev-topbar-inner' });

    const brand = Dev.h('a', { class: 'brand', href: '/dev/', 'aria-label': '方块盒子开发者平台首页' });
    brand.appendChild(Dev.h('span', { class: 'brand-mark', html: CUBE_SVG }));
    const brandText = Dev.h('span', { class: 'brand-text', text: '方块盒子' });
    brandText.appendChild(Dev.h('small', { text: '开发者平台' }));
    brand.appendChild(brandText);

    const nav = Dev.h('nav', { class: 'nav-links', 'aria-label': '开发者平台导航' });
    const items = [
      { key: 'home', href: '/dev/', label: '平台首页' },
      { key: 'console', href: '/dev/console.html', label: '控制台' },
      { key: 'docs', href: '/dev/docs.html', label: '开发文档' },
    ];
    if (Dev.isAdmin(me)) items.push({ key: 'review', href: '/dev/review.html', label: '审核台' });
    items.push({ key: 'forum', href: '/', label: '论坛' });
    items.push({ key: 'site', href: 'https://mcblockbox.top', label: '官网', external: true });
    for (const item of items) {
      const link = Dev.h('a', {
        href: item.href,
        text: item.label,
        class: item.key === active ? 'active' : '',
      });
      if (item.external) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      link.addEventListener('click', () => bar.classList.remove('menu-open'));
      nav.appendChild(link);
    }

    const actions = Dev.h('div', { class: 'nav-actions' });
    const dark = document.documentElement.dataset.theme === 'dark';
    const themeBtn = Dev.h('button', {
      type: 'button',
      class: 'icon-btn',
      title: '切换深色模式',
      'aria-label': '切换深色模式',
      html: dark ? SUN_SVG : MOON_SVG,
    });
    themeBtn.addEventListener('click', () => {
      const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = next;
      try {
        localStorage.setItem('bbf-theme', next);
      } catch {
        /* 隐私模式忽略 */
      }
      themeBtn.innerHTML = next === 'dark' ? SUN_SVG : MOON_SVG;
    });
    actions.appendChild(themeBtn);

    if (me) {
      const userLink = Dev.h('a', { class: 'nav-user', href: `/user.html?id=${encodeURIComponent(me.id)}`, title: me.display_name || me.username || '' });
      userLink.appendChild(Dev.avatar(me));
      userLink.appendChild(Dev.h('span', { class: 'nav-username', text: me.display_name || me.username || '我' }));
      actions.appendChild(userLink);

      const logout = Dev.h('button', { type: 'button', class: 'icon-btn', title: '退出登录', 'aria-label': '退出登录', html: LOGOUT_SVG });
      logout.addEventListener('click', async () => {
        logout.disabled = true;
        try {
          await Dev.api('/api/auth/logout', { method: 'POST' });
        } catch {
          /* 退出失败也按已退出处理 */
        }
        Dev.state.me = null;
        location.href = '/dev/';
      });
      actions.appendChild(logout);
    } else {
      // 授权页 / OAuth 登录页本身不能再走平台 OAuth 登录（会套娃），直接用账号密码登录
      const plainLoginPages = new Set(['authorize', 'oauth-login', 'oauth-callback']);
      const loginHref = plainLoginPages.has(active) ? Dev.forumLoginLink(Dev.selfUrl()) : Dev.loginLink(Dev.selfUrl());
      actions.appendChild(Dev.h('a', { class: 'btn btn-ghost btn-sm', href: loginHref, text: '登录' }));
    }

    const toggle = Dev.h('button', {
      type: 'button',
      class: 'nav-toggle',
      title: '展开导航',
      'aria-label': '展开导航',
      'aria-expanded': 'false',
      html: MENU_SVG,
    });
    toggle.addEventListener('click', () => {
      const open = bar.classList.toggle('menu-open');
      toggle.setAttribute('aria-expanded', String(open));
    });

    inner.appendChild(brand);
    inner.appendChild(nav);
    inner.appendChild(actions);
    inner.appendChild(toggle);
    bar.appendChild(inner);
    host.replaceChildren(bar);
  };

  Dev.mountFooter = function () {
    const host = document.getElementById('devFooter');
    if (!host) return;
    const inner = Dev.h('div', { class: 'dev-wrap dev-footer-inner' });
    inner.appendChild(Dev.h('span', { text: `© ${new Date().getFullYear()} 方块盒子 · 开发者平台` }));
    const links = Dev.h('div', { class: 'links' });
    const entries = [
      ['GitHub 仓库', 'https://github.com/Juanyun0601/BlockBox/'],
      ['论坛', '/'],
      ['官网', 'https://mcblockbox.top'],
      ['更新日志', 'https://mcblockbox.top/changelog.html'],
    ];
    for (const [label, href] of entries) {
      const link = Dev.h('a', { href, text: label });
      if (/^https?:/i.test(href)) {
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
      }
      links.appendChild(link);
    }
    inner.appendChild(links);
    host.replaceChildren(inner);
  };

  Dev.boot = async function (active) {
    try {
      const data = await Dev.api('/api/me');
      Dev.state.me = (data && data.user) || null;
    } catch (error) {
      Dev.state.me = null;
      if (error && error.status && error.status !== 401 && error.code !== 'human_required') {
        console.warn('[开发者平台] 读取登录状态失败：', error.message);
      }
    }
    Dev.mountNav(active);
    Dev.mountFooter();
    return Dev.state.me;
  };

  // ------------------------------------------------------------ 能力目录 / 状态

  const CAP_ICONS = {
    oauth_login: '🔐',
    publish_work: '📝',
    publish_lobby: '🎮',
    read_projections: '🧱',
    read_lobby: '🌐',
    link_card: '🃏',
  };

  Dev.FALLBACK_CAPABILITIES = [
    { capability: 'oauth_login', name: '论坛 OAuth 登录', scope: 'user:read', description: '用方块盒子账号登录第三方站点，读取公开资料。' },
    { capability: 'publish_work', name: '发布作品', scope: 'work:write', description: '以授权用户身份在论坛发布作品介绍帖（插件 / 教程 / 导航）。' },
    { capability: 'publish_lobby', name: '发布联机大厅', scope: 'lobby:write', description: '以授权用户身份发布或更新自己的联机房间。' },
    { capability: 'read_projections', name: '获取论坛投影列表', scope: 'projection:read', description: '读取论坛「投影分享」作品与文件信息。' },
    { capability: 'read_lobby', name: '获取论坛联机大厅列表', scope: 'lobby:read', description: '读取当前在线的联机房间列表。' },
    { capability: 'link_card', name: '网站链接专属卡片', scope: 'link:card', description: '为申请域名配置专属卡片样式，查询卡片元数据。' },
  ].map((item) => ({ ...item, icon: CAP_ICONS[item.capability] || '🧩' }));

  Dev.loadCapabilities = async function () {
    if (Dev.state.capabilities) return Dev.state.capabilities;
    let list = Dev.FALLBACK_CAPABILITIES.map((item) => ({ ...item }));
    try {
      const data = await Dev.api('/api/dev/capabilities');
      const items = (data && Array.isArray(data.items) && data.items)
        || (data && Array.isArray(data.capabilities) && data.capabilities)
        || [];
      if (items.length) {
        const byCode = new Map(items.map((item) => [item.capability, item]));
        list = list.map((base) => {
          const remote = byCode.get(base.capability);
          return remote ? { ...base, ...remote, icon: base.icon } : base;
        });
        for (const item of items) {
          if (!list.some((base) => base.capability === item.capability)) {
            list.push({ ...item, icon: CAP_ICONS[item.capability] || '🧩' });
          }
        }
      }
    } catch {
      /* 目录接口不可用时用内置目录兜底，不影响页面 */
    }
    Dev.state.capabilities = list;
    return list;
  };

  const CAP_STATUS = {
    none: { label: '未申请', cls: 'chip-grey' },
    pending: { label: '审核中', cls: 'chip-warn' },
    approved: { label: '已通过', cls: 'chip-ok' },
    rejected: { label: '已驳回', cls: 'chip-danger' },
    revoked: { label: '已撤销', cls: 'chip-grey' },
  };
  const APP_STATUS = {
    active: { label: '正常', cls: 'chip-ok' },
    suspended: { label: '已下架', cls: 'chip-danger' },
  };
  const CARD_STATUS = {
    pending: { label: '待审核', cls: 'chip-warn' },
    approved: { label: '已通过', cls: 'chip-ok' },
    rejected: { label: '已驳回', cls: 'chip-danger' },
  };

  Dev.chip = function (text, cls = '') {
    return Dev.h('span', { class: `chip${cls ? ` ${cls}` : ''}`, text });
  };
  Dev.capStatusChip = (status) => {
    const meta = CAP_STATUS[status] || CAP_STATUS.none;
    return Dev.chip(meta.label, meta.cls);
  };
  Dev.appStatusChip = (status) => {
    const meta = APP_STATUS[status] || { label: status || '未知', cls: 'chip-grey' };
    return Dev.chip(meta.label, meta.cls);
  };
  Dev.cardStatusChip = (status) => {
    const meta = CARD_STATUS[status] || { label: status || '未知', cls: 'chip-grey' };
    return Dev.chip(meta.label, meta.cls);
  };

  Dev.approvedCount = function (app) {
    const list = app && Array.isArray(app.capabilities) ? app.capabilities : [];
    const approved = list.filter((item) => item.status === 'approved').length;
    if (approved) return approved;
    const summary = app && app.capability_summary;
    return Number((summary && summary.approved) || app.approved_capabilities || 0) || 0;
  };

  Dev.ownerName = function (app) {
    if (!app) return '';
    const owner = app.owner || app.user;
    if (!owner) return app.owner_name || app.owner_username || '';
    if (typeof owner === 'string') return owner;
    return owner.display_name || owner.username || owner.name || '';
  };

  Dev.hostOf = function (url) {
    try {
      return new URL(String(url)).host || '';
    } catch {
      return '';
    }
  };

  // ------------------------------------------------------------ 表单校验

  const LOCAL_HTTP = /^http:\/\/(127\.0\.0\.1|localhost)(:\d{1,5})?(\/|$)/i;

  Dev.isValidCallback = (url) => /^https:\/\//i.test(url) || LOCAL_HTTP.test(url);
  Dev.isValidHttps = (url) => /^https:\/\//i.test(url);

  Dev.parseLines = (text) =>
    String(text || '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);

  /** 返回错误提示，通过时返回空串 */
  Dev.validateApp = function (input) {
    const name = String(input.name || '').trim();
    if ([...name].length < 2 || [...name].length > 40) return '应用名称需要 2–40 个字符。';
    if ([...String(input.description || '')].length > 200) return '应用简介最多 200 个字符。';
    const homepage = String(input.homepage || '').trim();
    if (homepage && !Dev.isValidHttps(homepage)) return '应用主页必须是 https 地址（或留空）。';
    const icon = String(input.icon || '').trim();
    if (icon && !Dev.isValidHttps(icon)) return '应用图标必须是 https 地址（或留空）。';
    const callbacks = input.callbackUrls || [];
    if (callbacks.length > 5) return '回调地址最多 5 条。';
    for (const url of callbacks) {
      if (url.length > 300) return '单条回调地址不能超过 300 个字符。';
      if (!Dev.isValidCallback(url)) return `回调地址必须是 https（本地可用 http://127.0.0.1）：${url}`;
    }
    return '';
  };

  Dev.callbackInputHint = '每行一个，最多 5 条；必须是 https，本地开发可用 http://127.0.0.1 或 http://localhost。';

  // ------------------------------------------------------------ 通用状态视图

  Dev.renderLoginGuide = function (host, options = {}) {
    const {
      title = '请先登录',
      text = '使用方块盒子论坛账号登录后才能继续操作。',
      buttonText = '使用方块盒子论坛账号登录',
      next = Dev.selfUrl(),
    } = options;
    const card = Dev.h('div', { class: 'card auth-callout' });
    card.appendChild(Dev.h('div', { class: 'callout-icon', text: '🔐' }));
    card.appendChild(Dev.h('h1', { text: title }));
    card.appendChild(Dev.h('p', { text }));
    const row = Dev.h('div', { class: 'dev-row' });
    row.appendChild(Dev.h('a', { class: 'btn btn-primary', href: Dev.loginLink(next), text: buttonText }));
    row.appendChild(Dev.h('a', { class: 'btn btn-ghost', href: '/dev/', text: '返回平台首页' }));
    card.appendChild(row);
    host.replaceChildren(card);
    return card;
  };

  Dev.renderNoAccess = function (host, options = {}) {
    const { title = '没有访问权限', text = '这个页面只对管理员和次级管理员开放。' } = options;
    const card = Dev.h('div', { class: 'card auth-callout' });
    card.appendChild(Dev.h('div', { class: 'callout-icon', text: '🚫' }));
    card.appendChild(Dev.h('h1', { text: title }));
    card.appendChild(Dev.h('p', { text }));
    const row = Dev.h('div', { class: 'dev-row' });
    row.appendChild(Dev.h('a', { class: 'btn btn-primary', href: '/dev/', text: '返回平台首页' }));
    row.appendChild(Dev.h('a', { class: 'btn btn-ghost', href: '/dev/console.html', text: '我的应用' }));
    card.appendChild(row);
    host.replaceChildren(card);
    return card;
  };

  Dev.errorCard = function (message, options = {}) {
    const { retry = null, backHref = '/dev/console.html', backText = '返回控制台' } = options;
    const card = Dev.h('div', { class: 'card auth-callout' });
    card.appendChild(Dev.h('div', { class: 'callout-icon', text: '⚠️' }));
    card.appendChild(Dev.h('h1', { text: '出了点问题' }));
    card.appendChild(Dev.h('p', { text: message || '操作失败，请稍后重试。' }));
    const row = Dev.h('div', { class: 'dev-row' });
    if (typeof retry === 'function') {
      const button = Dev.h('button', { type: 'button', class: 'btn btn-primary', text: '重试' });
      button.addEventListener('click', retry);
      row.appendChild(button);
    }
    if (backHref) row.appendChild(Dev.h('a', { class: 'btn btn-ghost', href: backHref, text: backText }));
    card.appendChild(row);
    return card;
  };

  // ------------------------------------------------------------ 首页

  const OAUTH_SAMPLE = [
    '// 1. 把用户带到授权页（state 用来防 CSRF；PKCE 推荐必带）',
    "const authUrl = 'https://forum.mcblockbox.top/dev/authorize.html?' + new URLSearchParams({",
    '  client_id: process.env.BB_CLIENT_ID,',
    "  redirect_uri: 'https://example.com/oauth/callback',",
    "  response_type: 'code',",
    "  scope: 'user:read',",
    '  state: crypto.randomUUID(),',
    '});',
    'location.href = authUrl;',
    '',
    '// 2. 用户同意后回到你的回调地址，用 code 换令牌',
    "const token = await fetch('https://forum.mcblockbox.top/api/dev/oauth/token', {",
    "  method: 'POST',",
    "  headers: { 'content-type': 'application/json' },",
    '  body: JSON.stringify({',
    "    grant_type: 'authorization_code',",
    '    client_id: process.env.BB_CLIENT_ID,',
    '    client_secret: process.env.BB_CLIENT_SECRET,',
    "    code: new URL(location.href).searchParams.get('code'),",
    "    redirect_uri: 'https://example.com/oauth/callback',",
    '  }),',
    '}).then((res) => res.json());',
    '',
    '// 3. 带上令牌读取用户资料',
    "const me = await fetch('https://forum.mcblockbox.top/api/dev/oauth/userinfo', {",
    '  headers: { authorization: `Bearer ${token.access_token}` },',
    '}).then((res) => res.json());',
  ].join('\n');

  Dev.page('home', async function () {
    const note = document.getElementById('heroNote');
    if (note) {
      note.replaceChildren();
      if (Dev.state.me) {
        const name = Dev.state.me.display_name || Dev.state.me.username || '开发者';
        note.appendChild(Dev.h('span', { text: `已登录为 ${name}，可以直接创建应用。` }));
        note.appendChild(Dev.h('a', { href: '/dev/console.html', text: '进入控制台 →' }));
      } else {
        note.appendChild(Dev.h('span', { text: '还没有登录？' }));
        note.appendChild(Dev.h('a', { href: Dev.loginLink('/dev/console.html'), text: '使用论坛账号登录 →' }));
      }
    }

    const capabilities = await Dev.loadCapabilities();
    const grid = document.getElementById('capGrid');
    if (grid) {
      grid.replaceChildren(...capabilities.map((cap) => {
        const card = Dev.h('article', { class: 'cap-card' });
        card.appendChild(Dev.h('div', { class: 'cap-icon', text: cap.icon || '🧩', 'aria-hidden': 'true' }));
        card.appendChild(Dev.h('h3', { text: cap.name || cap.capability }));
        card.appendChild(Dev.h('p', { text: cap.description || '—' }));
        const foot = Dev.h('div', { class: 'cap-foot' });
        foot.appendChild(Dev.h('span', { class: 'scope-chip', text: cap.scope || '' }));
        foot.appendChild(Dev.h('span', { class: 'cap-code', text: cap.capability || '' }));
        card.appendChild(foot);
        return card;
      }));
    }

    const sampleCode = document.getElementById('sampleCode');
    if (sampleCode) {
      sampleCode.textContent = OAUTH_SAMPLE;
      const copyBtn = document.getElementById('copySample');
      if (copyBtn) copyBtn.addEventListener('click', () => Dev.copy(OAUTH_SAMPLE, '示例代码已复制'));
    }

    const statsRow = document.getElementById('statsRow');
    if (statsRow) {
      const stat = (value, label) => Dev.h('div', { class: 'stat' }, Dev.h('b', { text: value }), Dev.h('span', { text: label }));
      statsRow.replaceChildren(
        stat('—', '开发者应用'),
        stat('—', '已通过能力'),
        stat('—', '在线联机房间'),
        stat('—', '投影作品'),
      );
      try {
        const data = await Dev.api('/api/dev/overview');
        const approvedCaps = data.approved_capabilities != null
          ? data.approved_capabilities
          : data.capabilities && data.capabilities.approved;
        statsRow.replaceChildren(
          stat(Dev.num(data.apps || 0), '开发者应用'),
          stat(Dev.num(approvedCaps || 0), '已通过能力'),
          stat(Dev.num(data.lobby_rooms || 0), '在线联机房间'),
          stat(Dev.num(data.projections || 0), '投影作品'),
        );
      } catch {
        // 统计接口失败就静默降级，保留占位符，不影响首页其它内容
        statsRow.setAttribute('title', '统计暂时拉不到，稍后再看');
      }
    }
  });

  // ------------------------------------------------------------ 控制台

  Dev.page('console', async function () {
    const body = document.getElementById('consoleBody');
    const newBtn = document.getElementById('newAppBtn');
    const createHost = document.getElementById('createHost');
    if (!body) return;

    if (!Dev.state.me) {
      Dev.renderLoginGuide(body, {
        title: '登录后管理你的应用',
        text: '应用、密钥和能力申请都绑定在方块盒子账号上；登录后会回到这里。',
        next: Dev.selfUrl(),
      });
      return;
    }

    if (newBtn) newBtn.hidden = false;
    let createForm = null;

    function closeCreate() {
      if (createForm) {
        createForm.remove();
        createForm = null;
      }
      if (newBtn) {
        newBtn.textContent = '+ 创建应用';
        newBtn.setAttribute('aria-expanded', 'false');
      }
    }

    function openCreate() {
      if (!createHost || createForm) return;
      createForm = buildCreateForm();
      createHost.appendChild(createForm);
      if (newBtn) {
        newBtn.textContent = '收起';
        newBtn.setAttribute('aria-expanded', 'true');
      }
      const first = createForm.querySelector('input, textarea');
      if (first) first.focus();
    }

    if (newBtn) {
      newBtn.addEventListener('click', () => {
        if (createForm) closeCreate();
        else openCreate();
      });
    }

    function buildCreateForm() {
      const panel = Dev.h('section', { class: 'panel', id: 'createPanel', 'aria-label': '创建应用' });
      const head = Dev.h('div', { class: 'panel-head' });
      head.appendChild(Dev.h('h2', { text: '创建应用' }));
      head.appendChild(Dev.h('p', { text: '创建后再逐项申请论坛能力。' }));
      panel.appendChild(head);

      const errorBox = Dev.h('div', { class: 'form-error', role: 'alert' });
      const form = Dev.h('form', { class: 'dev-form', novalidate: true });

      const nameInput = Dev.h('input', { class: 'input', id: 'newAppName', maxlength: '40', placeholder: '例如：Example 社区', autocomplete: 'off' });
      form.appendChild(Dev.field('应用名称', nameInput, { required: true, hint: '2–40 字符' }));

      const descInput = Dev.h('textarea', { class: 'textarea', id: 'newAppDesc', maxlength: '200', rows: '3', placeholder: '一句话介绍这个应用是做什么的' });
      const descCounter = Dev.h('div', { class: 'counter', text: '0 / 200' });
      descInput.addEventListener('input', () => {
        const length = [...descInput.value].length;
        descCounter.textContent = `${length} / 200`;
        descCounter.classList.toggle('over', length > 200);
      });
      form.appendChild(Dev.field('应用简介', descInput, { hint: '选填，最多 200 字', foot: descCounter }));

      const homeInput = Dev.h('input', { class: 'input', id: 'newAppHome', maxlength: '300', placeholder: 'https://example.com', autocomplete: 'off' });
      form.appendChild(Dev.field('应用主页', homeInput, { hint: '选填，必须是 https 地址' }));

      const iconInput = Dev.h('input', { class: 'input', id: 'newAppIcon', maxlength: '300', placeholder: 'https://example.com/icon.png', autocomplete: 'off' });
      form.appendChild(Dev.field('图标 URL', iconInput, { hint: '选填，https 图片地址' }));

      const callbackInput = Dev.h('textarea', {
        class: 'textarea',
        id: 'newAppCallback',
        rows: '3',
        maxlength: '1600',
        placeholder: 'https://example.com/oauth/callback',
      });
      form.appendChild(Dev.field('OAuth 回调地址', callbackInput, { hint: Dev.callbackInputHint }));

      const actions = Dev.h('div', { class: 'form-actions' });
      const submit = Dev.h('button', { type: 'submit', class: 'btn btn-primary', text: '创建应用' });
      const cancel = Dev.h('button', { type: 'button', class: 'btn btn-ghost', text: '取消' });
      cancel.addEventListener('click', closeCreate);
      actions.appendChild(submit);
      actions.appendChild(cancel);
      form.appendChild(actions);
      form.appendChild(errorBox);

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.textContent = '';
        const payload = {
          name: nameInput.value.trim(),
          description: descInput.value.trim(),
          homepage: homeInput.value.trim(),
          icon: iconInput.value.trim(),
          callback_urls: Dev.parseLines(callbackInput.value),
        };
        const invalid = Dev.validateApp({ ...payload, callbackUrls: payload.callback_urls });
        if (invalid) {
          errorBox.textContent = invalid;
          return;
        }
        submit.disabled = true;
        submit.textContent = '创建中…';
        try {
          const data = await Dev.api('/api/dev/apps', { method: 'POST', body: payload });
          const app = (data && data.app) || data || {};
          closeCreate();
          await loadApps();
          if (data && data.client_secret) {
            Dev.showSecret({ appName: app.name || payload.name, secret: data.client_secret });
          }
          Dev.toast('应用创建成功', 'ok');
        } catch (error) {
          errorBox.textContent = Dev.errorText(error);
        } finally {
          submit.disabled = false;
          submit.textContent = '创建应用';
        }
      });

      panel.appendChild(form);
      return panel;
    }

    function buildAppCard(app) {
      const card = Dev.h('article', { class: 'app-card' });
      const icon = Dev.h('span', { class: 'app-icon', 'aria-hidden': 'true' });
      const initial = [...String(app.name || '?')][0] || '?';
      icon.textContent = initial;
      if (app.icon) {
        const img = Dev.h('img', { src: app.icon, alt: '', loading: 'lazy' });
        img.addEventListener('error', () => {
          icon.replaceChildren(document.createTextNode(initial));
        });
        icon.replaceChildren(img);
      }
      card.appendChild(icon);

      const main = Dev.h('div', { class: 'app-card-main' });
      const title = Dev.h('div', { class: 'app-card-title' });
      title.appendChild(Dev.h('a', { href: `/dev/app.html?id=${encodeURIComponent(app.id)}`, text: app.name || '未命名应用' }));
      title.appendChild(Dev.appStatusChip(app.status));
      main.appendChild(title);

      if (app.description) main.appendChild(Dev.h('div', { class: 'app-card-desc', text: app.description }));

      const meta = Dev.h('div', { class: 'app-card-meta' });
      meta.appendChild(Dev.h('span', { class: 'mono', text: app.client_id || '' }));
      const copyBtn = Dev.h('button', { type: 'button', class: 'copy-inline', text: '复制 client_id' });
      copyBtn.addEventListener('click', () => Dev.copy(app.client_id || '', 'client_id 已复制'));
      meta.appendChild(copyBtn);
      meta.appendChild(Dev.h('span', { text: `已通过能力 ${Dev.approvedCount(app)} / 6` }));
      meta.appendChild(Dev.h('span', { text: `创建于 ${Dev.time(app.created_at)}` }));
      main.appendChild(meta);

      const actions = Dev.h('div', { class: 'app-card-actions' });
      actions.appendChild(Dev.h('a', { class: 'btn btn-ghost btn-sm', href: `/dev/app.html?id=${encodeURIComponent(app.id)}`, text: '管理应用' }));
      if (app.homepage) {
        const visit = Dev.h('a', { class: 'btn btn-ghost btn-sm', href: app.homepage, text: '打开主页' });
        visit.target = '_blank';
        visit.rel = 'noopener noreferrer';
        actions.appendChild(visit);
      }
      main.appendChild(actions);

      card.appendChild(main);
      return card;
    }

    async function loadApps() {
      body.replaceChildren(Dev.skeleton('正在加载应用…'));
      try {
        const data = await Dev.api('/api/dev/apps');
        const apps = (data && (data.items || data.apps)) || [];
        if (!apps.length) {
          const empty = Dev.h('div', { class: 'card empty' });
          empty.appendChild(Dev.h('b', { text: '还没有应用' }));
          empty.appendChild(Dev.h('span', { text: '创建第一个应用，然后申请需要的能力。' }));
          body.replaceChildren(empty);
          return;
        }
        const list = Dev.h('div', { class: 'app-list' });
        apps.forEach((app) => list.appendChild(buildAppCard(app)));
        body.replaceChildren(list);
      } catch (error) {
        if (error.status === 401) {
          Dev.renderLoginGuide(body, {
            title: '登录状态已失效',
            text: '重新登录后会回到这个页面。',
            next: Dev.selfUrl(),
          });
          return;
        }
        body.replaceChildren(Dev.errorCard(Dev.errorText(error), { retry: loadApps }));
      }
    }

    await loadApps();
  });

  // ------------------------------------------------------------ 应用详情

  Dev.field = function (label, control, options = {}) {
    const wrap = Dev.h('div', { class: 'field' });
    if (label) {
      const labelNode = Dev.h('label', { text: label });
      if (control && control.id) labelNode.htmlFor = control.id;
      if (options.required) labelNode.appendChild(Dev.h('span', { class: 'req', text: '*' }));
      if (options.hint) labelNode.appendChild(Dev.h('span', { class: 'label-hint', text: options.hint }));
      wrap.appendChild(labelNode);
    }
    wrap.appendChild(control);
    if (options.foot) wrap.appendChild(options.foot);
    return wrap;
  };

  const hexToRgba = (hex, alpha) => {
    const value = String(hex || '').replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(value)) return `rgba(46, 125, 50, ${alpha})`;
    const r = parseInt(value.slice(0, 2), 16);
    const g = parseInt(value.slice(2, 4), 16);
    const b = parseInt(value.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  };

  Dev.linkCardPreview = function (values = {}) {
    const color = /^#[0-9a-f]{6}$/i.test(values.color || '') ? values.color : '#2e7d32';
    const root = Dev.h('div', { class: 'lc-preview' });
    root.style.setProperty('--lc', color);
    root.style.setProperty('--lc-soft', hexToRgba(color, 0.14));
    root.style.setProperty('--lc-line', hexToRgba(color, 0.36));
    const head = Dev.h('div', { class: 'lc-head' });
    const icon = Dev.h('span', { class: 'lc-icon', 'aria-hidden': 'true' });
    if (/^https:\/\//i.test(values.icon || '')) {
      const img = Dev.h('img', { src: values.icon, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => icon.replaceChildren(document.createTextNode('🌐')));
      icon.replaceChildren(img);
    } else {
      icon.textContent = '🌐';
    }
    head.appendChild(icon);

    const text = Dev.h('div', { class: 'lc-text' });
    const titleLine = Dev.h('div', { class: 'lc-title-line' });
    titleLine.appendChild(Dev.h('span', { class: 'lc-title', text: values.title || '网站标题' }));
    if (values.badge) titleLine.appendChild(Dev.h('span', { class: 'lc-badge', text: values.badge }));
    text.appendChild(titleLine);
    if (values.description) text.appendChild(Dev.h('div', { class: 'lc-desc', text: values.description }));
    text.appendChild(Dev.h('div', { class: 'lc-domain', text: values.domain || 'example.com' }));
    head.appendChild(text);
    root.appendChild(head);
    return root;
  };

  Dev.page('app', async function () {
    const host = document.getElementById('appBody');
    if (!host) return;
    const appId = Number(Dev.param('id'));
    if (!Number.isInteger(appId) || appId <= 0) {
      host.replaceChildren(Dev.errorCard('地址里缺少应用 id，请从控制台进入。', { backHref: '/dev/console.html', backText: '返回控制台' }));
      return;
    }
    if (!Dev.state.me) {
      Dev.renderLoginGuide(host, {
        title: '登录后管理应用',
        text: '这个应用的设置只对它的 Owner 和管理员开放。',
        next: Dev.selfUrl(),
      });
      return;
    }

    const capabilities = await Dev.loadCapabilities();
    let app = null;

    function handleLoadError(error) {
      if (error.status === 401) {
        Dev.renderLoginGuide(host, {
          title: '登录状态已失效',
          text: '重新登录后会回到这个应用。',
          next: Dev.selfUrl(),
        });
        return;
      }
      if (error.status === 403) {
        host.replaceChildren(Dev.errorCard('这个应用不属于你，或你没有权限查看它。', { retry: null }));
        return;
      }
      if (error.status === 404) {
        host.replaceChildren(Dev.errorCard('应用不存在，可能已经被删除了。', { retry: null }));
        return;
      }
      host.replaceChildren(Dev.errorCard(Dev.errorText(error), { retry: load }));
    }

    async function load() {
      host.replaceChildren(Dev.skeleton('正在加载应用…'));
      try {
        const data = await Dev.api(`/api/dev/apps/${appId}`);
        app = (data && data.app) || data;
        render();
      } catch (error) {
        handleLoadError(error);
      }
    }

    function saveApp(patch, button, errorBox) {
      return Dev.api(`/api/dev/apps/${appId}`, { method: 'PATCH', body: patch }).then((data) => {
        app = (data && data.app) || app;
        return app;
      });
    }

    function buildHeader() {
      const headWrap = Dev.h('div');
      const crumbs = Dev.h('nav', { class: 'crumbs', 'aria-label': '面包屑' });
      crumbs.appendChild(Dev.h('a', { href: '/dev/console.html', text: '控制台' }));
      crumbs.appendChild(Dev.h('span', { text: '›' }));
      crumbs.appendChild(Dev.h('span', { text: app.name || '应用详情' }));
      headWrap.appendChild(crumbs);

      const head = Dev.h('div', { class: 'dev-page-head' });
      const icon = Dev.h('span', { class: 'app-icon', 'aria-hidden': 'true' });
      icon.textContent = [...String(app.name || '?')][0] || '?';
      if (app.icon) {
        const img = Dev.h('img', { src: app.icon, alt: '', loading: 'lazy' });
        img.addEventListener('error', () => icon.replaceChildren(document.createTextNode([...String(app.name || '?')][0] || '?')));
        icon.replaceChildren(img);
      }
      head.appendChild(icon);
      const grow = Dev.h('div', { class: 'grow' });
      const title = Dev.h('div', { class: 'dev-row' });
      title.appendChild(Dev.h('h1', { text: app.name || '未命名应用' }));
      title.appendChild(Dev.appStatusChip(app.status));
      grow.appendChild(title);
      const idLine = Dev.h('div', { class: 'dev-row small muted' });
      idLine.appendChild(Dev.h('span', { class: 'mono', text: app.client_id || '' }));
      const copyBtn = Dev.h('button', { type: 'button', class: 'copy-inline', text: '复制' });
      copyBtn.addEventListener('click', () => Dev.copy(app.client_id || '', 'client_id 已复制'));
      idLine.appendChild(copyBtn);
      idLine.appendChild(Dev.h('span', { text: `创建于 ${Dev.datetime(app.created_at)}` }));
      grow.appendChild(idLine);
      head.appendChild(grow);
      const back = Dev.h('a', { class: 'btn btn-ghost btn-sm', href: '/dev/console.html', text: '← 返回控制台' });
      head.appendChild(back);
      headWrap.appendChild(head);
      return headWrap;
    }

    function buildInfoPanel() {
      const panel = Dev.h('section', { class: 'panel' });
      const head = Dev.h('div', { class: 'panel-head' });
      head.appendChild(Dev.h('h2', { text: '基本信息' }));
      head.appendChild(Dev.h('p', { text: '展示在授权页与审核台。' }));
      panel.appendChild(head);

      const errorBox = Dev.h('div', { class: 'form-error', role: 'alert' });
      const form = Dev.h('form', { class: 'dev-form', novalidate: true });

      const nameInput = Dev.h('input', { class: 'input', id: 'appName', maxlength: '40', value: app.name || '' });
      form.appendChild(Dev.field('应用名称', nameInput, { required: true, hint: '2–40 字符' }));

      const descInput = Dev.h('textarea', { class: 'textarea', id: 'appDesc', maxlength: '200', rows: '3', value: app.description || '' });
      const descCounter = Dev.h('div', { class: 'counter', text: `${[...String(app.description || '')].length} / 200` });
      descInput.addEventListener('input', () => {
        const length = [...descInput.value].length;
        descCounter.textContent = `${length} / 200`;
        descCounter.classList.toggle('over', length > 200);
      });
      form.appendChild(Dev.field('应用简介', descInput, { foot: descCounter }));

      const homeInput = Dev.h('input', { class: 'input', id: 'appHome', maxlength: '300', value: app.homepage || '', placeholder: 'https://example.com' });
      form.appendChild(Dev.field('应用主页', homeInput, { hint: '选填，https 地址' }));

      const iconInput = Dev.h('input', { class: 'input', id: 'appIcon', maxlength: '300', value: app.icon || '', placeholder: 'https://example.com/icon.png' });
      form.appendChild(Dev.field('图标 URL', iconInput, { hint: '选填，https 图片地址' }));

      const actions = Dev.h('div', { class: 'form-actions' });
      const submit = Dev.h('button', { type: 'submit', class: 'btn btn-primary', text: '保存基本信息' });
      actions.appendChild(submit);
      form.appendChild(actions);
      form.appendChild(errorBox);

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.textContent = '';
        const patch = {
          name: nameInput.value.trim(),
          description: descInput.value.trim(),
          homepage: homeInput.value.trim(),
          icon: iconInput.value.trim(),
        };
        const invalid = Dev.validateApp({ ...patch, callbackUrls: app.callback_urls || [] });
        if (invalid) {
          errorBox.textContent = invalid;
          return;
        }
        submit.disabled = true;
        submit.textContent = '保存中…';
        try {
          await saveApp(patch);
          Dev.toast('基本信息已保存', 'ok');
          render();
        } catch (error) {
          errorBox.textContent = Dev.errorText(error);
        } finally {
          submit.disabled = false;
          submit.textContent = '保存基本信息';
        }
      });

      panel.appendChild(form);
      return panel;
    }

    function buildCallbackPanel() {
      const panel = Dev.h('section', { class: 'panel' });
      const head = Dev.h('div', { class: 'panel-head' });
      head.appendChild(Dev.h('h2', { text: 'OAuth 回调地址' }));
      head.appendChild(Dev.h('p', { text: '授权成功后只允许跳回这些地址。' }));
      panel.appendChild(head);

      const errorBox = Dev.h('div', { class: 'form-error', role: 'alert' });
      const form = Dev.h('form', { class: 'dev-form', novalidate: true });
      const textarea = Dev.h('textarea', {
        class: 'textarea',
        id: 'appCallbacks',
        rows: '4',
        value: (app.callback_urls || []).join('\n'),
        placeholder: 'https://example.com/oauth/callback',
      });
      form.appendChild(Dev.field('回调地址', textarea, { hint: Dev.callbackInputHint }));

      const actions = Dev.h('div', { class: 'form-actions' });
      const submit = Dev.h('button', { type: 'submit', class: 'btn btn-primary', text: '保存回调地址' });
      actions.appendChild(submit);
      form.appendChild(actions);
      form.appendChild(errorBox);

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.textContent = '';
        const callbackUrls = Dev.parseLines(textarea.value);
        const invalid = Dev.validateApp({
          name: app.name,
          description: app.description,
          homepage: app.homepage,
          icon: app.icon,
          callbackUrls,
        });
        if (invalid) {
          errorBox.textContent = invalid;
          return;
        }
        submit.disabled = true;
        submit.textContent = '保存中…';
        try {
          await saveApp({ callback_urls: callbackUrls });
          Dev.toast('回调地址已保存', 'ok');
          render();
        } catch (error) {
          errorBox.textContent = Dev.errorText(error);
        } finally {
          submit.disabled = false;
          submit.textContent = '保存回调地址';
        }
      });

      panel.appendChild(form);
      return panel;
    }

    function openApplyModal(capability, current) {
      const textarea = Dev.h('textarea', {
        class: 'textarea',
        maxlength: '500',
        rows: '4',
        placeholder: '例如：站点需要让玩家用方块盒子账号登录，读取昵称与头像。',
      });
      const counter = Dev.h('div', { class: 'counter', text: '0 / 500' });
      textarea.addEventListener('input', () => {
        counter.textContent = `${[...textarea.value].length} / 500`;
        counter.classList.toggle('over', [...textarea.value].length > 500);
      });
      const body = Dev.h('div');
      body.appendChild(Dev.h('p', {
        class: 'small muted',
        text: `请求的 scope：${capability.scope || '—'}。写清用途能让审核更快通过。`,
      }));
      body.appendChild(textarea);
      body.appendChild(counter);
      if (current && current.review_note) {
        body.appendChild(Dev.h('div', { class: 'cap-item-note reject', text: `上次被驳回的原因：${current.review_note}` }));
      }
      const isRetry = !!(current && (current.status === 'rejected' || current.status === 'revoked'));
      Dev.modal({
        title: `${isRetry ? '重新申请' : '申请'}「${capability.name || capability.capability}」`,
        content: body,
        actions: [
          { label: '取消', kind: 'ghost' },
          {
            label: isRetry ? '重新提交' : '提交申请',
            kind: 'primary',
            onClick: async ({ close }) => {
              const reason = textarea.value.trim();
              if ([...reason].length < 2) throw new Error('请先写一句申请理由（至少 2 个字符）。');
              await Dev.api(`/api/dev/apps/${appId}/capabilities`, {
                method: 'POST',
                body: { capability: capability.capability, reason },
              });
              close();
              Dev.toast('已提交，等待管理员审核', 'ok');
              await load();
            },
          },
        ],
      });
    }

    function buildCapabilityPanel() {
      const panel = Dev.h('section', { class: 'panel' });
      const head = Dev.h('div', { class: 'panel-head' });
      head.appendChild(Dev.h('h2', { text: '论坛能力' }));
      head.appendChild(Dev.h('p', { text: '每项能力需要单独申请，管理员通过后才会在令牌里生效。' }));
      panel.appendChild(head);

      const current = new Map(((app.capabilities || [])).map((item) => [item.capability, item]));
      const list = Dev.h('div', { class: 'cap-list' });
      for (const cap of capabilities) {
        const state = current.get(cap.capability);
        const status = state ? state.status : 'none';
        const item = Dev.h('div', { class: 'cap-item' });
        item.appendChild(Dev.h('span', { class: 'cap-item-icon', text: cap.icon || '🧩', 'aria-hidden': 'true' }));
        const main = Dev.h('div', { class: 'cap-item-main' });
        const line = Dev.h('div', { class: 'cap-item-head' });
        line.appendChild(Dev.h('h3', { text: cap.name || cap.capability }));
        line.appendChild(Dev.capStatusChip(status));
        line.appendChild(Dev.h('span', { class: 'scope-chip', text: cap.scope || '' }));
        main.appendChild(line);
        main.appendChild(Dev.h('div', { class: 'cap-item-desc', text: cap.description || '' }));

        if (state && state.reason) {
          main.appendChild(Dev.h('div', { class: 'cap-item-note', text: `申请理由：${state.reason}` }));
        }
        if ((status === 'rejected' || status === 'revoked') && state && state.review_note) {
          main.appendChild(Dev.h('div', { class: 'cap-item-note reject', text: `${status === 'rejected' ? '被驳回' : '被撤销'}的原因：${state.review_note}` }));
        }
        if (status === 'approved' && state && state.reviewed_at) {
          main.appendChild(Dev.h('div', { class: 'hint', text: `通过于 ${Dev.datetime(state.reviewed_at)}` }));
        }
        item.appendChild(main);

        const side = Dev.h('div', { class: 'cap-item-side' });
        if (status === 'none' || status === 'rejected' || status === 'revoked') {
          const button = Dev.h('button', {
            type: 'button',
            class: `btn ${status === 'none' ? 'btn-ghost' : 'btn-primary'} btn-sm`,
            text: status === 'none' ? '申请能力' : '重新申请',
          });
          button.addEventListener('click', () => openApplyModal(cap, state));
          side.appendChild(button);
        } else if (status === 'pending') {
          side.appendChild(Dev.h('span', { class: 'hint', text: '等待审核' }));
        }
        item.appendChild(side);
        list.appendChild(item);
      }
      panel.appendChild(list);
      return panel;
    }

    function buildLinkCardPanel() {
      const panel = Dev.h('section', { class: 'panel' });
      const current = new Map(((app.capabilities || [])).map((item) => [item.capability, item]));
      const linkCapState = current.get('link_card');
      const approved = !!(linkCapState && linkCapState.status === 'approved');
      const linkCap = capabilities.find((item) => item.capability === 'link_card')
        || { capability: 'link_card', name: '网站链接专属卡片', scope: 'link:card', description: '' };

      const head = Dev.h('div', { class: 'panel-head' });
      head.appendChild(Dev.h('h2', { text: '网站链接专属卡片' }));
      head.appendChild(Dev.h('p', { text: '论坛导航帖里命中域名时，自动套用这套样式。' }));
      panel.appendChild(head);

      if (!approved) {
        const locked = Dev.h('div', { class: 'notice' });
        locked.appendChild(Dev.h('b', { text: '这项能力还没有通过审核。' }));
        locked.appendChild(Dev.h('div', { text: '先申请「网站链接专属卡片」能力，通过后才能配置域名和样式。', style: { marginTop: '3px' } }));
        panel.appendChild(locked);
        const actions = Dev.h('div', { class: 'form-actions' });
        const apply = Dev.h('button', {
          type: 'button',
          class: 'btn btn-primary btn-sm',
          text: linkCapState && linkCapState.status === 'pending' ? '审核中，等待通过' : '去申请能力',
        });
        apply.disabled = !!(linkCapState && linkCapState.status === 'pending');
        apply.addEventListener('click', () => openApplyModal(linkCap, linkCapState));
        actions.appendChild(apply);
        panel.appendChild(actions);
        return panel;
      }

      const card = app.link_card || {};
      if (card.status) {
        const statusLine = Dev.h('div', { class: 'dev-row', style: { marginBottom: '12px' } });
        statusLine.appendChild(Dev.cardStatusChip(card.status));
        if (card.status === 'pending') statusLine.appendChild(Dev.h('span', { class: 'hint', text: '新的样式正在等待管理员审核。' }));
        if (card.status === 'approved') statusLine.appendChild(Dev.h('span', { class: 'hint', text: '已生效，论坛导航帖会自动套用。' }));
        panel.appendChild(statusLine);
        if (card.status === 'rejected' && card.review_note) {
          panel.appendChild(Dev.h('div', { class: 'notice notice-danger', text: `被驳回的原因：${card.review_note}` }));
        }
      }

      const previewHost = Dev.h('div', { style: { marginBottom: '16px' } });
      const errorBox = Dev.h('div', { class: 'form-error', role: 'alert' });
      const form = Dev.h('form', { class: 'dev-form', novalidate: true });

      const domainInput = Dev.h('input', { class: 'input', maxlength: '120', value: card.domain || '', placeholder: 'example.com', autocomplete: 'off' });
      const titleInput = Dev.h('input', { class: 'input', maxlength: '60', value: card.title || '', placeholder: 'Example 社区' });
      const descInput = Dev.h('textarea', { class: 'textarea', maxlength: '160', rows: '2', value: card.description || '', placeholder: '一句话介绍这个网站' });
      const iconInput = Dev.h('input', { class: 'input', maxlength: '300', value: card.icon || '', placeholder: 'https://example.com/icon.png' });
      const badgeInput = Dev.h('input', { class: 'input', maxlength: '16', value: card.badge || '', placeholder: '如：官方合作（选填）' });

      const colorText = Dev.h('input', { class: 'input', maxlength: '7', value: card.color || '#2e7d32', placeholder: '#2e7d32' });
      const colorPicker = Dev.h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(card.color || '') ? card.color : '#2e7d32', 'aria-label': '品牌色' });
      const colorRow = Dev.h('div', { class: 'color-row' });
      colorRow.appendChild(colorPicker);
      colorRow.appendChild(colorText);

      const fields = [domainInput, titleInput, descInput, iconInput, badgeInput, colorText];

      const refreshPreview = () => {
        previewHost.replaceChildren(
          Dev.linkCardPreview({
            domain: domainInput.value.trim(),
            title: titleInput.value.trim(),
            description: descInput.value.trim(),
            icon: iconInput.value.trim(),
            color: colorText.value.trim(),
            badge: badgeInput.value.trim(),
          }),
        );
      };

      colorPicker.addEventListener('input', () => {
        colorText.value = colorPicker.value;
        refreshPreview();
      });
      colorText.addEventListener('input', () => {
        if (/^#[0-9a-f]{6}$/i.test(colorText.value.trim())) colorPicker.value = colorText.value.trim();
        refreshPreview();
      });
      fields.forEach((field) => field.addEventListener('input', refreshPreview));

      form.appendChild(Dev.field('域名', domainInput, { required: true, hint: '小写域名，不带协议和端口' }));
      form.appendChild(Dev.field('卡片标题', titleInput, { required: true }));
      form.appendChild(Dev.field('一句话介绍', descInput));
      form.appendChild(Dev.field('图标 URL', iconInput, { hint: 'https 图片地址，选填' }));
      form.appendChild(Dev.field('品牌色', colorRow, { hint: '取色器或直接填 #rrggbb' }));
      form.appendChild(Dev.field('徽章文案', badgeInput, { hint: '选填，如「官方合作」' }));

      const actions = Dev.h('div', { class: 'form-actions' });
      const submit = Dev.h('button', { type: 'submit', class: 'btn btn-primary', text: card.status ? '更新卡片' : '提交审核' });
      actions.appendChild(submit);
      form.appendChild(actions);
      form.appendChild(errorBox);

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        errorBox.textContent = '';
        const payload = {
          domain: domainInput.value.trim().toLowerCase(),
          title: titleInput.value.trim(),
          description: descInput.value.trim(),
          icon: iconInput.value.trim(),
          color: colorText.value.trim(),
          badge: badgeInput.value.trim(),
        };
        if (!/^([a-z0-9-]+\.)+[a-z]{2,}$/i.test(payload.domain)) {
          errorBox.textContent = '域名格式不正确，只需要域名本身，例如 example.com。';
          return;
        }
        if ([...payload.title].length < 1) {
          errorBox.textContent = '请填写卡片标题。';
          return;
        }
        if (!/^#[0-9a-f]{6}$/i.test(payload.color)) {
          errorBox.textContent = '品牌色需要是 #rrggbb 格式。';
          return;
        }
        if (payload.icon && !Dev.isValidHttps(payload.icon)) {
          errorBox.textContent = '图标必须是 https 地址（或留空）。';
          return;
        }
        submit.disabled = true;
        submit.textContent = '提交中…';
        try {
          await Dev.api(`/api/dev/apps/${appId}/link-card`, { method: 'PUT', body: payload });
          Dev.toast('卡片已提交，等待管理员审核', 'ok');
          await load();
        } catch (error) {
          errorBox.textContent = Dev.errorText(error);
        } finally {
          submit.disabled = false;
          submit.textContent = card.status ? '更新卡片' : '提交审核';
        }
      });

      refreshPreview();
      panel.appendChild(previewHost);
      panel.appendChild(form);
      return panel;
    }

    function buildCredentialsPanel() {
      const panel = Dev.h('section', { class: 'panel' });
      const head = Dev.h('div', { class: 'panel-head' });
      head.appendChild(Dev.h('h2', { text: '应用凭证' }));
      panel.appendChild(head);

      const list = Dev.h('dl', { class: 'kv' });
      list.appendChild(Dev.h('dt', { text: 'client_id' }));
      const idValue = Dev.h('dd');
      const idRow = Dev.h('div', { class: 'secret-row' });
      idRow.appendChild(Dev.h('span', { class: 'secret-prefix', text: app.client_id || '—' }));
      const copyId = Dev.h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '复制' });
      copyId.addEventListener('click', () => Dev.copy(app.client_id || '', 'client_id 已复制'));
      idRow.appendChild(copyId);
      idValue.appendChild(idRow);
      list.appendChild(idValue);

      list.appendChild(Dev.h('dt', { text: 'secret 前缀' }));
      list.appendChild(Dev.h('dd', { class: 'secret-prefix', text: app.client_secret_prefix || '—' }));
      panel.appendChild(list);

      panel.appendChild(Dev.h('div', {
        class: 'hint',
        text: 'client_secret 只在创建应用和重置密钥时显示一次，数据库只保存哈希。',
      }));

      const actions = Dev.h('div', { class: 'form-actions' });
      const reset = Dev.h('button', { type: 'button', class: 'btn btn-ghost btn-sm', text: '重置密钥' });
      reset.addEventListener('click', async () => {
        const ok = await Dev.confirm({
          title: '重置 client_secret？',
          message: '旧密钥会立即失效，正在使用它的服务会中断。新的密钥只显示一次。',
          confirmText: '重置密钥',
          danger: true,
        });
        if (!ok) return;
        reset.disabled = true;
        try {
          const data = await Dev.api(`/api/dev/apps/${appId}/secret/rotate`, { method: 'POST' });
          if (data && data.app) app = data.app;
          Dev.showSecret({ appName: app.name || '', secret: (data && data.client_secret) || '' });
          render();
        } catch (error) {
          Dev.toast(Dev.errorText(error), 'error');
        } finally {
          reset.disabled = false;
        }
      });
      actions.appendChild(reset);
      panel.appendChild(actions);
      return panel;
    }

    function buildDangerPanel() {
      const panel = Dev.h('section', { class: 'panel danger' });
      const head = Dev.h('div', { class: 'panel-head' });
      head.appendChild(Dev.h('h2', { text: '危险操作' }));
      panel.appendChild(head);
      panel.appendChild(Dev.h('p', {
        class: 'hint',
        text: '删除应用会同时删除它的能力、令牌、授权码和链接卡片，且无法恢复。',
      }));

      const input = Dev.h('input', { class: 'input', maxlength: '40', placeholder: `输入「${app.name}」确认`, autocomplete: 'off' });
      const actions = Dev.h('div', { class: 'form-actions' });
      const remove = Dev.h('button', { type: 'button', class: 'btn btn-danger', text: '删除应用', disabled: true });
      input.addEventListener('input', () => {
        remove.disabled = input.value !== app.name;
      });
      remove.addEventListener('click', async () => {
        if (input.value !== app.name) return;
        const ok = await Dev.confirm({
          title: '删除这个应用？',
          message: `「${app.name}」及其全部能力、令牌、授权码、链接卡片都会被永久删除。`,
          confirmText: '永久删除',
          danger: true,
        });
        if (!ok) return;
        remove.disabled = true;
        try {
          await Dev.api(`/api/dev/apps/${appId}`, { method: 'DELETE' });
          Dev.toast('应用已删除', 'ok');
          setTimeout(() => { location.href = '/dev/console.html'; }, 400);
        } catch (error) {
          Dev.toast(Dev.errorText(error), 'error');
          remove.disabled = false;
        }
      });
      actions.appendChild(remove);
      panel.appendChild(input);
      panel.appendChild(actions);
      return panel;
    }

    function render() {
      const fragment = document.createDocumentFragment();
      fragment.appendChild(buildHeader());
      const grid = Dev.h('div', { class: 'detail-grid' });
      const left = Dev.h('div');
      left.appendChild(buildInfoPanel());
      left.appendChild(buildCallbackPanel());
      left.appendChild(buildCapabilityPanel());
      left.appendChild(buildLinkCardPanel());
      const right = Dev.h('div');
      right.appendChild(buildCredentialsPanel());
      right.appendChild(buildDangerPanel());
      grid.appendChild(left);
      grid.appendChild(right);
      fragment.appendChild(grid);
      host.replaceChildren(fragment);
    }

    await load();
  });

  // ------------------------------------------------------------ OAuth 授权页

  Dev.page('authorize', async function () {
    const host = document.getElementById('authBody');
    if (!host) return;
    const query = new URLSearchParams(location.search);

    if (!Dev.state.me) {
      const card = Dev.h('div', { class: 'card auth-callout' });
      card.appendChild(Dev.h('div', { class: 'callout-icon', text: '🔐' }));
      card.appendChild(Dev.h('h1', { text: '登录后继续授权' }));
      card.appendChild(Dev.h('p', {
        text: '使用方块盒子论坛账号登录后会自动回到这个授权页面，client_id、回调地址、scope、state 等参数都会保留。',
      }));
      const row = Dev.h('div', { class: 'dev-row' });
      row.appendChild(Dev.h('a', {
        class: 'btn btn-primary',
        href: Dev.forumLoginLink(Dev.selfUrl()),
        text: '使用方块盒子论坛账号登录',
      }));
      row.appendChild(Dev.h('a', { class: 'btn btn-ghost', href: '/dev/', text: '取消并返回' }));
      card.appendChild(row);
      host.replaceChildren(card);
      return;
    }

    const missing = [];
    if (!query.get('client_id')) missing.push('client_id');
    if (!query.get('redirect_uri')) missing.push('redirect_uri');
    if (missing.length) {
      host.replaceChildren(Dev.errorCard(`授权链接不完整，缺少：${missing.join('、')}。请回到应用重新发起授权。`, {
        backHref: '/dev/',
        backText: '返回平台首页',
      }));
      return;
    }
    if ((query.get('response_type') || '') !== 'code') {
      host.replaceChildren(Dev.errorCard('这个授权请求的 response_type 不是 code，暂时不支持。', {
        backHref: '/dev/',
        backText: '返回平台首页',
      }));
      return;
    }

    let info = null;
    try {
      info = await Dev.api(`/api/dev/oauth/authorize${location.search}`);
    } catch (error) {
      if (error.status === 401) {
        const card = Dev.h('div', { class: 'card auth-callout' });
        card.appendChild(Dev.h('div', { class: 'callout-icon', text: '🔐' }));
        card.appendChild(Dev.h('h1', { text: '请先登录' }));
        card.appendChild(Dev.h('p', { text: '使用方块盒子论坛账号登录，登录后会回到这个页面继续授权。' }));
        const row = Dev.h('div', { class: 'dev-row' });
        row.appendChild(Dev.h('a', {
          class: 'btn btn-primary',
          href: Dev.forumLoginLink(Dev.selfUrl()),
          text: '使用方块盒子论坛账号登录',
        }));
        card.appendChild(row);
        host.replaceChildren(card);
        return;
      }
      let message = Dev.errorText(error);
      if (error.code === 'capability_required') {
        message = '这个应用还没有通过「论坛 OAuth 登录」能力审核，暂时不能发起授权。可以联系应用开发者，或稍后再试。';
      } else if (error.code === 'app_suspended') {
        message = '这个应用已经被下架，无法继续授权。';
      } else if (error.code === 'invalid_redirect_uri') {
        message = '回调地址与应用登记的白名单不一致，出于安全考虑已经阻止授权。';
      } else if (error.code === 'invalid_client') {
        message = 'client_id 不存在，或应用已被删除。';
      } else if (error.code === 'invalid_scope') {
        message = '应用请求了它还没有获批的权限，无法授权。';
      }
      host.replaceChildren(Dev.errorCard(message, { backHref: '/dev/', backText: '返回平台首页' }));
      return;
    }

    // 官方应用（trusted）：服务端已直接生成授权码，拿到 auto_redirect 就立刻跳回，不显示同意按钮
    if (info && info.auto_redirect) {
      const target = String(info.redirect_url || '');
      if (!/^https?:\/\//i.test(target)) {
        host.replaceChildren(Dev.errorCard('自动授权返回的跳转地址无效，已停止跳转。', {
          backHref: '/dev/',
          backText: '返回平台首页',
        }));
        return;
      }
      const waitCard = Dev.h('div', { class: 'card auth-callout' });
      waitCard.appendChild(Dev.h('div', { class: 'callout-icon', text: '🔐' }));
      waitCard.appendChild(Dev.h('h1', { text: '正在完成登录…' }));
      waitCard.appendChild(Dev.h('p', { text: '这是官方应用，已自动完成授权，正在跳回原页面。' }));
      host.replaceChildren(waitCard);
      location.replace(target);
      return;
    }

    const app = (info && info.app) || {};
    const user = (info && info.user) || Dev.state.me || {};
    const requested = Array.isArray(info && info.requested_scopes) ? info.requested_scopes : [];
    const redirectUri = (info && info.redirect_uri) || query.get('redirect_uri') || '';
    const redirectHost = Dev.hostOf(redirectUri) || redirectUri;
    const capabilities = await Dev.loadCapabilities();
    const capsByScope = new Map(capabilities.map((cap) => [cap.scope, cap]));
    const capsByCode = new Map(capabilities.map((cap) => [cap.capability, cap]));

    const shell = Dev.h('div', { class: 'auth-shell' });
    const card = Dev.h('div', { class: 'card auth-card' });

    const appRow = Dev.h('div', { class: 'auth-app' });
    const appIcon = Dev.h('span', { class: 'auth-app-icon', 'aria-hidden': 'true' });
    appIcon.textContent = [...String(app.name || '?')][0] || '?';
    if (app.icon) {
      const img = Dev.h('img', { src: app.icon, alt: '', loading: 'lazy' });
      img.addEventListener('error', () => appIcon.replaceChildren(document.createTextNode([...String(app.name || '?')][0] || '?')));
      appIcon.replaceChildren(img);
    }
    appRow.appendChild(appIcon);
    const appText = Dev.h('div', { class: 'auth-app-text' });
    appText.appendChild(Dev.h('h1', { text: app.name || '未命名应用' }));
    const ownerName = typeof app.owner === 'string' ? app.owner : Dev.ownerName(app);
    appText.appendChild(Dev.h('p', { text: ownerName ? `开发者：${ownerName}` : '请求访问你的方块盒子账号' }));
    if (app.homepage) {
      const home = Dev.h('a', { class: 'small', href: app.homepage, text: app.homepage });
      home.target = '_blank';
      home.rel = 'noopener noreferrer';
      home.style.color = 'var(--brand)';
      home.style.overflowWrap = 'anywhere';
      appText.appendChild(home);
    }
    appRow.appendChild(appText);
    card.appendChild(appRow);

    const userRow = Dev.h('div', { class: 'auth-user' });
    userRow.appendChild(Dev.avatar(user));
    const userText = Dev.h('div', { class: 'grow' });
    userText.appendChild(Dev.h('b', { text: user.display_name || user.username || '当前账号' }));
    userText.appendChild(Dev.h('span', { text: user.username ? `@${user.username}` : '已登录' }));
    userRow.appendChild(userText);
    if (info && info.pkce) userRow.appendChild(Dev.chip('PKCE · S256', 'chip-brand'));
    card.appendChild(userRow);

    card.appendChild(Dev.h('h2', {
      text: '请求以下权限',
      style: { fontSize: '15px', marginTop: '18px' },
    }));
    if (!requested.length) {
      card.appendChild(Dev.h('div', { class: 'notice', text: '这个请求没有列出任何权限，请谨慎确认来源。' }));
    } else {
      const list = Dev.h('ul', { class: 'perm-list' });
      for (const scopeItem of requested) {
        const cap = capsByCode.get(scopeItem.capability) || capsByScope.get(scopeItem.scope) || {};
        const item = Dev.h('li', { class: 'perm-item' });
        item.appendChild(Dev.h('span', { class: 'perm-icon', text: cap.icon || '•', 'aria-hidden': 'true' }));
        const main = Dev.h('div', { class: 'perm-main' });
        main.appendChild(Dev.h('b', { text: scopeItem.name || cap.name || scopeItem.scope || '未知权限' }));
        main.appendChild(Dev.h('p', { text: cap.description || scopeItem.description || '—' }));
        const codeLine = Dev.h('p');
        codeLine.appendChild(Dev.h('code', { text: scopeItem.scope || cap.scope || '' }));
        main.appendChild(codeLine);
        item.appendChild(main);
        list.appendChild(item);
      }
      card.appendChild(list);
    }

    const redirectBox = Dev.h('div', { class: 'redirect-box' });
    redirectBox.appendChild(Dev.h('b', { text: `授权后跳回：${redirectHost}` }));
    redirectBox.appendChild(Dev.h('div', { class: 'mono', text: redirectUri }));
    card.appendChild(redirectBox);

    card.appendChild(Dev.h('p', {
      class: 'hint',
      text: '同意后只会获得上方列出的、且应用已审核通过的权限；随时可以在论坛里撤销授权。',
    }));
    if (info && info.state) {
      const stateText = String(info.state);
      card.appendChild(Dev.h('p', {
        class: 'hint mono',
        text: `state：${stateText.length > 24 ? `${stateText.slice(0, 24)}…` : stateText}`,
      }));
    }

    const errorBox = Dev.h('div', { class: 'form-error', role: 'alert' });
    card.appendChild(errorBox);

    const actions = Dev.h('div', { class: 'auth-actions' });
    const denyBtn = Dev.h('button', { type: 'button', class: 'btn btn-ghost', text: '取消' });
    const allowBtn = Dev.h('button', { type: 'button', class: 'btn btn-primary', text: '同意授权' });
    actions.appendChild(denyBtn);
    actions.appendChild(allowBtn);
    card.appendChild(actions);

    card.appendChild(Dev.h('p', {
      class: 'auth-footnote',
      text: '只会获得你已审核通过的权限。如果这个应用看起来可疑，请点「取消」。',
    }));
    shell.appendChild(card);
    host.replaceChildren(shell);

    const decide = async (decision) => {
      errorBox.textContent = '';
      denyBtn.disabled = true;
      allowBtn.disabled = true;
      const original = allowBtn.textContent;
      allowBtn.textContent = decision === 'allow' ? '正在授权…' : '正在取消…';
      try {
        const payload = { ...((info && info.params) || {}) };
        for (const key of ['client_id', 'redirect_uri', 'response_type', 'scope', 'state', 'code_challenge', 'code_challenge_method']) {
          const fromQuery = query.get(key);
          if ((payload[key] == null || payload[key] === '') && fromQuery != null) payload[key] = fromQuery;
        }
        if (!payload.response_type) payload.response_type = 'code';
        if (!payload.scope) payload.scope = 'user:read';
        payload.decision = decision;
        const data = await Dev.api('/api/dev/oauth/authorize', { method: 'POST', body: payload });
        const redirectUrl = data && data.redirect_url;
        if (!redirectUrl || !/^https?:\/\//i.test(String(redirectUrl))) {
          throw new Error('服务端返回的跳转地址无效，已停止跳转。');
        }
        location.href = redirectUrl;
      } catch (error) {
        errorBox.textContent = Dev.errorText(error);
        denyBtn.disabled = false;
        allowBtn.disabled = false;
        allowBtn.textContent = original;
      }
    };

    allowBtn.addEventListener('click', () => decide('allow'));
    denyBtn.addEventListener('click', () => decide('deny'));
  });

  // ------------------------------------------------------------ 审核台

  Dev.page('review', async function () {
    const panel = document.getElementById('reviewPanel');
    const tabsHost = document.getElementById('reviewTabs');
    const refreshBtn = document.getElementById('reviewRefresh');
    const pageHead = document.getElementById('reviewHead');
    if (!panel) return;

    if (!Dev.state.me) {
      if (tabsHost) tabsHost.replaceChildren();
      Dev.renderLoginGuide(panel, {
        title: '登录后进入审核台',
        text: '审核台只对管理员和次级管理员开放。',
        next: Dev.selfUrl(),
      });
      return;
    }
    if (!Dev.isAdmin(Dev.state.me)) {
      if (tabsHost) tabsHost.replaceChildren();
      Dev.renderNoAccess(panel, {
        title: '没有审核权限',
        text: '审核台只对管理员和次级管理员开放。如果你认为这是误判，可以在论坛反馈。',
      });
      return;
    }

    const TABS = [
      { key: 'caps', label: '待审能力' },
      { key: 'cards', label: '待审卡片' },
      { key: 'apps', label: '全部应用' },
    ];
    const counts = { caps: 0, cards: 0, apps: 0 };
    let current = (location.hash || '').replace(/^#/, '');
    if (!TABS.some((tab) => tab.key === current)) current = 'caps';
    let queryText = '';
    let statusFilter = '';

    function renderTabs() {
      if (!tabsHost) return;
      tabsHost.replaceChildren();
      for (const tab of TABS) {
        const count = counts[tab.key] || 0;
        const button = Dev.h('button', {
          type: 'button',
          class: 'dev-tab',
          role: 'tab',
          'aria-selected': String(tab.key === current),
          'data-tab': tab.key,
        });
        button.appendChild(document.createTextNode(tab.label));
        if (tab.key !== 'apps') {
          button.appendChild(Dev.h('span', { class: 'count', text: String(count) }));
        }
        button.addEventListener('click', () => {
          if (current === tab.key) return;
          current = tab.key;
          try {
            history.replaceState(null, '', `#${tab.key}`);
          } catch {
            /* file:// 等场景忽略 */
          }
          renderTabs();
          renderTab();
        });
        tabsHost.appendChild(button);
      }
    }

    async function refreshOverview() {
      try {
        const data = await Dev.api('/api/admin/dev/overview');
        counts.caps = Number(data.pending_capabilities || 0);
        counts.cards = Number(data.pending_cards || 0);
        counts.apps = Number(data.apps || 0);
      } catch {
        /* 概览失败不阻塞页签内容 */
      }
      renderTabs();
    }

    function reviewRow(options) {
      const row = Dev.h('div', { class: 'review-row' });
      const head = Dev.h('div', { class: 'review-head' });
      head.appendChild(Dev.h('b', { text: options.title }));
      if (options.chip) head.appendChild(options.chip);
      if (options.appName) head.appendChild(Dev.h('span', { class: 'muted small', text: options.appName }));
      const meta = Dev.h('div', { class: 'review-meta' });
      if (options.owner) meta.appendChild(Dev.h('span', { text: `申请者：${options.owner}` }));
      if (options.time) meta.appendChild(Dev.h('span', { text: Dev.datetime(options.time) }));
      if (options.extra) meta.appendChild(Dev.h('span', { text: options.extra }));
      row.appendChild(head);
      row.appendChild(meta);
      if (options.reason) row.appendChild(Dev.h('div', { class: 'review-reason', text: options.reason }));
      if (options.body) row.appendChild(options.body);
      if (options.actions && options.actions.length) {
        const actions = Dev.h('div', { class: 'review-actions' });
        options.actions.forEach((action) => actions.appendChild(action));
        row.appendChild(actions);
      }
      return row;
    }

    function makeActionButton(label, cls, onClick) {
      const button = Dev.h('button', { type: 'button', class: `btn ${cls} btn-sm`, text: label });
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          await onClick();
        } catch (error) {
          Dev.toast(Dev.errorText(error), 'error');
        } finally {
          button.disabled = false;
        }
      });
      return button;
    }

    function openRejectModal(options) {
      const textarea = Dev.h('textarea', { class: 'textarea', rows: '3', maxlength: '300', placeholder: '写清原因，应用 Owner 会看到这条备注（选填）' });
      Dev.modal({
        title: options.title || '驳回申请',
        description: options.description || '可以补充一句原因，方便开发者修改后重新提交。',
        content: textarea,
        actions: [
          { label: '取消', kind: 'ghost' },
          {
            label: '确认驳回',
            kind: 'danger',
            onClick: async ({ close }) => {
              await options.onConfirm(textarea.value.trim());
              close();
            },
          },
        ],
      });
    }

    async function decideCapability(app, cap, status, note = '') {
      const body = { status };
      if (note) body.note = note;
      await Dev.api(`/api/admin/dev/apps/${encodeURIComponent(app.id)}/capabilities/${encodeURIComponent(cap.capability)}`, {
        method: 'PATCH',
        body,
      });
      Dev.toast(status === 'approved' ? '能力已通过' : '能力已驳回', status === 'approved' ? 'ok' : '');
      await refreshOverview();
      await renderTab();
    }

    async function renderCaps() {
      const data = await Dev.api('/api/admin/dev/apps?page=1&per_page=50');
      const apps = (data && (data.items || data.apps)) || [];
      const rows = [];
      for (const app of apps) {
        for (const cap of (Array.isArray(app.capabilities) ? app.capabilities : [])) {
          if (cap.status === 'pending') rows.push({ app, cap });
        }
      }
      rows.sort((a, b) => Number(a.cap.requested_at || a.cap.created_at || 0) - Number(b.cap.requested_at || b.cap.created_at || 0));
      if (!rows.length) {
        panel.replaceChildren(Dev.h('div', { class: 'card empty' }, Dev.h('b', { text: '没有待审的能力申请' }), Dev.h('span', { text: '新的申请会出现在这里。' })));
        return;
      }
      const list = Dev.h('div', { class: 'review-list' });
      for (const { app, cap } of rows) {
        list.appendChild(reviewRow({
          title: cap.name || cap.capability,
          chip: Dev.capStatusChip('pending'),
          appName: app.name || '',
          owner: Dev.ownerName(app),
          time: cap.requested_at || cap.created_at,
          extra: cap.scope || '',
          reason: cap.reason ? `申请理由：${cap.reason}` : '申请理由：（未填写）',
          actions: [
            makeActionButton('通过', 'btn-primary', () => decideCapability(app, cap, 'approved')),
            makeActionButton('驳回', 'btn-ghost', () => {
              openRejectModal({
                title: `驳回「${cap.name || cap.capability}」`,
                onConfirm: (note) => decideCapability(app, cap, 'rejected', note),
              });
            }),
          ],
        }));
      }
      panel.replaceChildren(list);
    }

    async function decideCard(item, status, note = '') {
      const body = { status };
      if (note) body.note = note;
      await Dev.api(`/api/admin/dev/link-cards/${encodeURIComponent(item.id)}`, { method: 'PATCH', body });
      Dev.toast(status === 'approved' ? '卡片已通过' : '卡片已驳回', status === 'approved' ? 'ok' : '');
      await refreshOverview();
      await renderTab();
    }

    async function renderCards() {
      const data = await Dev.api('/api/admin/dev/link-cards?status=pending');
      const items = (data && (data.items || data.cards)) || [];
      if (!items.length) {
        panel.replaceChildren(Dev.h('div', { class: 'card empty' }, Dev.h('b', { text: '没有待审的链接卡片' }), Dev.h('span', { text: '开发者提交后会出现在这里。' })));
        return;
      }
      const list = Dev.h('div', { class: 'review-list' });
      for (const item of items) {
        const appInfo = item.app || {};
        const preview = Dev.linkCardPreview({
          domain: item.domain,
          title: item.title,
          description: item.description,
          icon: item.icon,
          color: item.color,
          badge: item.badge,
        });
        preview.style.marginTop = '10px';
        list.appendChild(reviewRow({
          title: item.domain || '未填写域名',
          chip: Dev.cardStatusChip('pending'),
          appName: appInfo.name || item.app_name || '',
          owner: appInfo.name ? '' : '',
          time: item.created_at || item.updated_at,
          extra: item.badge ? `徽章：${item.badge}` : '',
          reason: item.description ? `简介：${item.description}` : '',
          body: preview,
          actions: [
            makeActionButton('通过', 'btn-primary', () => decideCard(item, 'approved')),
            makeActionButton('驳回', 'btn-ghost', () => {
              openRejectModal({
                title: `驳回「${item.domain || item.title}」的卡片`,
                onConfirm: (note) => decideCard(item, 'rejected', note),
              });
            }),
          ],
        }));
      }
      panel.replaceChildren(list);
    }

    async function decideAppStatus(app, status, note = '') {
      const body = { status };
      if (note) body.note = note;
      await Dev.api(`/api/admin/dev/apps/${encodeURIComponent(app.id)}`, { method: 'PATCH', body });
      Dev.toast(status === 'suspended' ? '应用已下架' : '应用已恢复', status === 'suspended' ? '' : 'ok');
      await refreshOverview();
      await renderTab();
    }

    function askSuspend(app) {
      const textarea = Dev.h('textarea', { class: 'textarea', rows: '3', maxlength: '300', placeholder: '下架原因（选填，会记在审核记录里）' });
      Dev.modal({
        title: `下架「${app.name}」？`,
        description: '下架后，这个应用的所有能力立即失效，OAuth 授权与 v1 接口统一返回 403。',
        content: textarea,
        actions: [
          { label: '取消', kind: 'ghost' },
          {
            label: '确认下架',
            kind: 'danger',
            onClick: async ({ close }) => {
              await decideAppStatus(app, 'suspended', textarea.value.trim());
              close();
            },
          },
        ],
      });
    }

    async function renderApps() {
      const params = new URLSearchParams({ page: '1', per_page: '50' });
      if (statusFilter) params.set('status', statusFilter);
      if (queryText) params.set('q', queryText);
      const data = await Dev.api(`/api/admin/dev/apps?${params.toString()}`);
      const items = (data && (data.items || data.apps)) || [];

      const toolbar = Dev.h('form', { class: 'dev-row', style: { marginBottom: '12px' } });
      const search = Dev.h('input', {
        class: 'input',
        type: 'search',
        placeholder: '搜索应用名 / client_id',
        value: queryText,
        style: { maxWidth: '260px' },
      });
      const select = Dev.h('select', { class: 'select', style: { maxWidth: '140px' } });
      [['', '全部状态'], ['active', '正常'], ['suspended', '已下架']].forEach(([value, label]) => {
        const option = Dev.h('option', { value, text: label });
        if (value === statusFilter) option.selected = true;
        select.appendChild(option);
      });
      const submit = Dev.h('button', { type: 'submit', class: 'btn btn-ghost btn-sm', text: '筛选' });
      toolbar.appendChild(search);
      toolbar.appendChild(select);
      toolbar.appendChild(submit);
      toolbar.addEventListener('submit', (event) => {
        event.preventDefault();
        queryText = search.value.trim();
        statusFilter = select.value;
        renderTab();
      });

      const wrap = Dev.h('div', { class: 'table-wrap' });
      if (!items.length) {
        wrap.replaceChildren(Dev.h('div', { class: 'empty' }, Dev.h('b', { text: '没有符合条件的应用' }), Dev.h('span', { text: '换个筛选条件试试。' })));
        panel.replaceChildren(toolbar, wrap);
        return;
      }
      const table = Dev.h('table', { class: 'dev-table' });
      const thead = Dev.h('thead');
      const headRow = Dev.h('tr');
      ['应用', '申请者', '状态', '能力概况', '创建时间', '操作'].forEach((label) => headRow.appendChild(Dev.h('th', { text: label })));
      thead.appendChild(headRow);
      table.appendChild(thead);
      const tbody = Dev.h('tbody');
      for (const app of items) {
        const tr = Dev.h('tr');
        const nameCell = Dev.h('td');
        nameCell.appendChild(Dev.h('div', { class: 'cell-name', text: app.name || '未命名应用' }));
        nameCell.appendChild(Dev.h('div', { class: 'mono small muted', text: app.client_id || '' }));
        tr.appendChild(nameCell);
        tr.appendChild(Dev.h('td', { text: Dev.ownerName(app) || '—' }));
        const statusCell = Dev.h('td');
        statusCell.appendChild(Dev.appStatusChip(app.status));
        tr.appendChild(statusCell);
        const list = Array.isArray(app.capabilities) ? app.capabilities : [];
        const summary = app.capability_summary || {};
        const approved = summary.approved != null ? summary.approved : list.filter((item) => item.status === 'approved').length;
        const pending = summary.pending != null ? summary.pending : list.filter((item) => item.status === 'pending').length;
        const total = summary.total != null ? summary.total : (list.length || 6);
        tr.appendChild(Dev.h('td', { text: `已通过 ${approved} / ${total}${pending ? ` · 待审 ${pending}` : ''}` }));
        tr.appendChild(Dev.h('td', { text: Dev.datetime(app.created_at), class: 'nowrap' }));
        const actionCell = Dev.h('td', { class: 'actions' });
        if (app.status === 'suspended') {
          actionCell.appendChild(makeActionButton('恢复', 'btn-ghost', () => decideAppStatus(app, 'active')));
        } else {
          actionCell.appendChild(makeActionButton('下架', 'btn-danger', () => askSuspend(app)));
        }
        tr.appendChild(actionCell);
        tbody.appendChild(tr);
      }
      table.appendChild(tbody);
      wrap.appendChild(table);
      panel.replaceChildren(toolbar, wrap);
    }

    async function renderTab() {
      panel.replaceChildren(Dev.skeleton('正在加载…'));
      try {
        if (current === 'caps') await renderCaps();
        else if (current === 'cards') await renderCards();
        else await renderApps();
      } catch (error) {
        if (error.status === 401) {
          Dev.renderLoginGuide(panel, { title: '登录状态已失效', text: '重新登录后会回到审核台。', next: Dev.selfUrl() });
          return;
        }
        if (error.status === 403) {
          Dev.renderNoAccess(panel, { title: '没有审核权限', text: '审核台只对管理员和次级管理员开放。' });
          return;
        }
        panel.replaceChildren(Dev.errorCard(Dev.errorText(error), { retry: renderTab }));
      }
    }

    if (refreshBtn) {
      refreshBtn.addEventListener('click', () => {
        refreshOverview().then(renderTab);
      });
    }
    if (pageHead) pageHead.hidden = false;

    renderTabs();
    await refreshOverview();
    await renderTab();
  });

  // ------------------------------------------------------------ 平台 OAuth 登录

  /** /dev/oauth-login.html：未登录先去论坛登录，登录后回来继续 OAuth；401 不来回套娃 */
  Dev.page('oauth-login', async function () {
    const host = document.getElementById('oauthLoginBody');
    if (!host) return;
    const next = Dev.safeNext(Dev.param('next'), '/dev/console.html');
    const selfWithNext = `/dev/oauth-login.html?next=${encodeURIComponent(next)}`;
    const guardKey = 'bbf-dev-oauth-start';

    const clearGuard = () => {
      try {
        sessionStorage.removeItem(guardKey);
      } catch {
        /* 隐私模式忽略 */
      }
    };

    function showError(message, options = {}) {
      const card = Dev.h('div', { class: 'card auth-callout' });
      card.appendChild(Dev.h('div', { class: 'callout-icon', text: '⚠️' }));
      card.appendChild(Dev.h('h1', { text: options.title || '暂时无法完成登录' }));
      card.appendChild(Dev.h('p', { text: message }));
      const row = Dev.h('div', { class: 'dev-row' });
      const retry = Dev.h('button', { type: 'button', class: 'btn btn-primary', text: '重试' });
      retry.addEventListener('click', () => {
        clearGuard();
        start();
      });
      row.appendChild(retry);
      row.appendChild(Dev.h('a', {
        class: 'btn btn-ghost',
        href: `/login.html?next=${encodeURIComponent(next)}`,
        text: '使用账号密码登录',
      }));
      row.appendChild(Dev.h('a', { class: 'btn btn-ghost', href: '/dev/', text: '返回平台首页' }));
      card.appendChild(row);
      host.replaceChildren(card);
    }

    async function start() {
      host.replaceChildren(Dev.skeleton('正在准备登录…'));
      try {
        const data = await Dev.api('/api/dev/oauth/platform/start', { method: 'POST', body: { next } });
        const authorizeUrl = String((data && data.authorize_url) || '');
        if (!/^\/[^/]/.test(authorizeUrl)) {
          throw new Error('服务端返回的授权地址无效，请稍后再试。');
        }
        clearGuard();
        location.href = authorizeUrl;
      } catch (error) {
        if (error.status === 401 || error.code === 'login_required') {
          goLogin();
          return;
        }
        showError(Dev.errorText(error, '暂时无法发起开发者平台登录，请稍后再试。'));
      }
    }

    // 同一分钟内只自动去登录页一次，避免“登录成功但 Cookie 没生效”时来回跳
    function goLogin() {
      let attempted = false;
      try {
        const stamp = Number(sessionStorage.getItem(guardKey) || 0);
        attempted = stamp > 0 && Date.now() - stamp < 120000;
      } catch {
        attempted = false;
      }
      if (attempted) {
        showError('登录状态似乎没有生效，请用账号密码登录，或稍后再试一次。', { title: '登录状态未生效' });
        return;
      }
      try {
        sessionStorage.setItem(guardKey, String(Date.now()));
      } catch {
        /* 隐私模式忽略 */
      }
      location.href = `/login.html?next=${encodeURIComponent(selfWithNext)}`;
    }

    // 还没登录就不必先打一次 401：直接去论坛登录页，登录后回来继续
    if (!Dev.state.me) {
      goLogin();
      return;
    }
    await start();
  });

  /** /dev/oauth-callback.html：拿 code + state 换论坛会话，然后回到 next */
  Dev.page('oauth-callback', async function () {
    const host = document.getElementById('oauthCallbackBody');
    if (!host) return;
    const params = new URLSearchParams(location.search);
    const next = Dev.safeNext(params.get('next'), '/dev/console.html');
    const code = String(params.get('code') || '');
    const state = String(params.get('state') || '');
    const oauthError = String(params.get('error') || '');

    function showError(title, message, options = {}) {
      const card = Dev.h('div', { class: 'card auth-callout' });
      card.appendChild(Dev.h('div', { class: 'callout-icon', text: '⚠️' }));
      card.appendChild(Dev.h('h1', { text: title }));
      card.appendChild(Dev.h('p', { text: message }));
      const row = Dev.h('div', { class: 'dev-row' });
      if (options.retry) {
        const retry = Dev.h('button', { type: 'button', class: 'btn btn-primary', text: '重试' });
        retry.addEventListener('click', () => submit());
        row.appendChild(retry);
      }
      row.appendChild(Dev.h('a', { class: 'btn btn-ghost', href: Dev.loginLink(next), text: '重新登录' }));
      row.appendChild(Dev.h('a', { class: 'btn btn-ghost', href: '/dev/', text: '返回平台首页' }));
      card.appendChild(row);
      host.replaceChildren(card);
    }

    async function submit() {
      host.replaceChildren(Dev.skeleton('正在完成登录…'));
      try {
        const data = await Dev.api('/api/dev/oauth/platform/session', { method: 'POST', body: { code, state } });
        if (data && data.user) Dev.state.me = data.user;
        location.replace(Dev.safeNext((data && data.next) || next, '/dev/console.html'));
      } catch (error) {
        let message = Dev.errorText(error, '登录没有完成，请重新试一次。');
        if (error.code === 'state_expired') message = '这次登录等待太久已经过期，请重新登录。';
        else if (error.code === 'invalid_grant') message = '授权码无效或已经使用过，请重新登录。';
        else if (error.code === 'capability_required') message = '开发者平台官方应用还没有获得 OAuth 登录能力，请联系管理员。';
        else if (error.code === 'app_suspended') message = '开发者平台官方应用已被下架，暂时无法登录。';
        // invalid_request 的文案由服务端给（可能是缺参，也可能是 state 与当前浏览器不匹配），原样展示
        showError('登录没有完成', message, { retry: true });
      }
    }

    if (oauthError) {
      showError(
        '登录未完成',
        oauthError === 'access_denied'
          ? '你取消了这次授权，还没有登录。可以重新登录，或返回平台首页。'
          : `论坛返回了错误（${oauthError}），请重新登录试试。`,
      );
      return;
    }
    if (!code || !state) {
      showError('登录回调不完整', '地址里缺少 code 或 state，可能是链接被截断了。请重新登录。');
      return;
    }

    await submit();
  });

  // ------------------------------------------------------------ 启动

  async function start() {
    const name = document.body.dataset.devPage || '';
    const init = PAGES[name];
    await Dev.boot(name);
    if (typeof init === 'function') {
      try {
        await init();
      } catch (error) {
        console.error('[开发者平台] 页面初始化失败：', error);
        const host = document.querySelector('main .dev-wrap > div[id$="Body"]') || document.querySelector('main');
        if (host && !Dev.state.humanRedirect) {
          host.replaceChildren(Dev.errorCard(Dev.errorText(error, '页面加载失败，请刷新重试。'), { retry: () => location.reload() }));
        }
      }
    }
  }

  window.Dev = Dev;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => { start(); });
  } else {
    start();
  }
})();
