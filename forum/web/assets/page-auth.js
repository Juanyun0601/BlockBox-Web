// 登录表单在 BB.boot 绑定 submit 监听之前就被回车提交时，浏览器会按原生 GET 提交，
// 把账号密码带进 URL 和访问日志。这里先挂一个捕获阶段的拦截；正式登录仍由下面的
// submit 监听处理，正常点击/回车都不受影响。
(function guardEarlySubmit() {
  const form = document.getElementById('authForm');
  if (!form) return;
  form.addEventListener('submit', (event) => event.preventDefault(), true);
})();

BB.boot(async () => {
  // 登录回跳加固（统一登录设计 §2.5）：next 只接受站内相对路径，或服务端注入的
  // window.__BBF_LOGIN_NEXT_ALLOW__ 里登记的源；进入登录页时写入 sessionStorage，
  // 登录后查询参数丢失时用它兜底。allowlist 为空时保持原来的站内行为。
  const NEXT_KEY = 'bbf-next';
  const ALLOWED_ORIGINS = Array.isArray(window.__BBF_LOGIN_NEXT_ALLOW__)
    ? window.__BBF_LOGIN_NEXT_ALLOW__.map((item) => String(item || '').trim()).filter(Boolean)
    : [];

  function isAllowedOrigin(target) {
    let origin = '';
    try {
      origin = new URL(target, location.origin).origin;
    } catch {
      return false;
    }
    return ALLOWED_ORIGINS.some((entry) => {
      try {
        return new URL(entry, location.origin).origin === origin;
      } catch {
        return false;
      }
    });
  }

  function normalizeNext(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    if (raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') && !raw.includes('\\')) {
      return raw;
    }
    return isAllowedOrigin(raw) ? raw : '';
  }

  let storedNext = '';
  try {
    storedNext = sessionStorage.getItem(NEXT_KEY) || '';
  } catch {
    storedNext = '';
  }

  const clearStoredNext = () => {
    try {
      sessionStorage.removeItem(NEXT_KEY);
    } catch {
      /* 隐私模式忽略 */
    }
  };

  const rawQueryNext = BB.param('next');
  const queryNext = normalizeNext(rawQueryNext);
  // 查询参数缺失才用 sessionStorage 兜底；参数存在但不合法时直接回首页，并清掉旧值，避免被带偏
  const next = queryNext || (rawQueryNext ? '' : normalizeNext(storedNext)) || '/';
  if (queryNext) {
    try {
      sessionStorage.setItem(NEXT_KEY, queryNext);
    } catch {
      /* 隐私模式忽略 */
    }
  } else if (rawQueryNext) {
    clearStoredNext();
  }

  // 找回账号已经从「登录页的第三个 tab」搬去独立页面了，老链接跳过去
  if (BB.param('tab') === 'recover') {
    const keep = rawQueryNext ? `?next=${encodeURIComponent(rawQueryNext)}` : '';
    location.replace(`/forgot.html${keep}`);
    return;
  }

  let mode = BB.param('tab') === 'register' ? 'register' : 'login';

  // 绑定 / 授权失败带回来的原因：先说出来再决定去向，否则「已登录」那条分支会把它一起跳掉
  const oauthErrorParam = BB.param('oauth_error');
  let pendingOauthError = '';
  if (oauthErrorParam) {
    pendingOauthError = oauthErrorParam;
    BB.showError(document.getElementById('authError'), oauthErrorParam);
    BB.toast(oauthErrorParam, 'error');
    const url = new URL(location.href);
    url.searchParams.delete('oauth_error');
    url.searchParams.delete('oauth_bind');
    history.replaceState(null, '', url.toString());
  }

  // 微信内置浏览器：QuickAuth 的公众号方式在微信里不用扫码，直接静默授权。
  // 页面一打开就自己发起一次，用户不用点任何按钮；失败回来时下面还会给手动入口。
  const inWeChat = /MicroMessenger/i.test(navigator.userAgent || '');
  const WX_SILENT_KEY = 'bbf-wx-silent';

  function silentAuthAllowed() {
    // 90 秒内只自动试一次：授权没成不能把用户困在来回跳转里
    let last = 0;
    try {
      last = Number(sessionStorage.getItem(WX_SILENT_KEY) || 0) || 0;
    } catch {
      return false;   // 隐私模式拿不到 sessionStorage，就不自动跳
    }
    return !last || Date.now() - last > 90000;
  }

  function startSilentWeChatAuth(notice) {
    try {
      sessionStorage.setItem(WX_SILENT_KEY, String(Date.now()));
    } catch {
      return false;
    }
    const host = document.getElementById('authNotice');
    if (host) host.innerHTML = `<div class="notice">${BB.esc(notice)}</div>`;
    location.replace(
      `/oauth/start/wechat?detail=offiaccount&next=${encodeURIComponent(next)}`,
    );
    return true;
  }

  // 微信里刚自动试过、回来还是没登录：说明公众号那条路没走通，给一句能看懂的说明
  if (inWeChat && mode === 'login' && !oauthErrorParam && !silentAuthAllowed()) {
    const host = document.getElementById('authNotice');
    if (host) {
      host.innerHTML =
        '<div class="notice">微信自动登录没完成（公众号授权还没配好），可以用下面的其他方式登录。</div>';
    }
  }

  if (inWeChat && mode === 'login' && !oauthErrorParam && silentAuthAllowed()) {
    let wechatReady = false;
    try {
      const data = await BB.api('/api/auth/oauth/providers');
      wechatReady = (data?.providers || []).some(
        (item) => item.id === 'wechat' && item.enabled !== false,
      );
    } catch {
      wechatReady = false;
    }
    if (wechatReady && startSilentWeChatAuth('正在用微信静默登录…')) return;
  }

  if (BB.state.me) {
    document.getElementById('authNotice').innerHTML = `<div class="notice">你已经以「${BB.esc(
      BB.state.me.display_name || BB.state.me.username,
    )}」的身份登录。正在返回…</div>`;
    setTimeout(() => {
      clearStoredNext();
      location.replace(next);
    }, 800);
    return;
  }

  const title = document.getElementById('authTitle');
  const sub = document.getElementById('authSub');
  const form = document.getElementById('authForm');
  const errorHost = document.getElementById('authError');
  const usernameField = document.getElementById('usernameField');
  const usernameInput = document.getElementById('username');
  const passwordLabel = document.getElementById('passwordLabel');
  const passwordInput = document.getElementById('password');
  const forgotBtn = document.getElementById('forgotBtn');
  const confirmField = document.getElementById('confirmField');
  const emailField = document.getElementById('emailField');
  const codeField = document.getElementById('codeField');
  const emailInput = document.getElementById('email');
  const codeInput = document.getElementById('code');
  const sendCodeBtn = document.getElementById('sendCodeBtn');
  const codeHint = document.getElementById('codeHint');
  const submit = document.getElementById('submitBtn');

  // 忘记密码：变成一个纯文字按钮，点了去独立的重设密码页面（带上原来的回跳地址）
  if (forgotBtn) {
    forgotBtn.addEventListener('click', () => {
      const keep = rawQueryNext ? `?next=${encodeURIComponent(rawQueryNext)}` : '';
      location.href = `/forgot.html${keep}`;
    });
  }

  // 注册要填邮箱并过验证码验证；服务端把这条规矩关掉时（REGISTER_EMAIL_REQUIRED=0）
  // 就从「/api/me」带回来的站点信息里读出来，把这两栏收起来，别挡着注册
  const emailRequired = BB.state.site?.register_email_required !== false;
  let codeCooldown = 0;
  let codeTimer = null;

  function tickCooldown() {
    if (codeCooldown > 0) codeCooldown -= 1;
    if (!sendCodeBtn) return;
    if (codeCooldown > 0) {
      sendCodeBtn.disabled = true;
      sendCodeBtn.textContent = `重新发送(${codeCooldown}s)`;
    } else {
      sendCodeBtn.disabled = false;
      sendCodeBtn.textContent = '发送验证码';
      if (codeTimer) {
        clearInterval(codeTimer);
        codeTimer = null;
      }
    }
  }

  function startCooldown() {
    codeCooldown = 60;
    tickCooldown();
    if (!codeTimer) codeTimer = setInterval(tickCooldown, 1000);
  }

  async function sendCode() {
    if (sendCodeBtn.disabled) return;
    const mail = emailInput.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      return BB.showError(errorHost, '请先填写正确的邮箱地址');
    }
    BB.showError(errorHost, '');
    sendCodeBtn.disabled = true;
    sendCodeBtn.textContent = '发送中…';
    try {
      await BB.api('/api/auth/register/code', { method: 'POST', body: { email: mail } });
      startCooldown();
      if (codeHint) codeHint.textContent = '验证码已发送，10 分钟内有效；没收到就看看垃圾邮件箱。';
      BB.toast('验证码已发到填的邮箱', 'ok');
      codeInput.focus();
    } catch (error) {
      BB.showError(errorHost, error.message);
      sendCodeBtn.disabled = false;
      sendCodeBtn.textContent = '发送验证码';
    }
  }

  if (sendCodeBtn) sendCodeBtn.addEventListener('click', sendCode);

  function applyMode() {
    document.querySelectorAll('.auth-tabs button').forEach((button) => {
      button.classList.toggle('active', button.dataset.tab === mode);
    });
    const registering = mode === 'register';
    title.textContent = registering ? '注册方块盒子论坛' : '登录方块盒子论坛';
    sub.textContent = registering ? '取个名字，之后就能发帖和回复了。' : '用你注册的账号继续参与讨论。';
    if (passwordLabel) passwordLabel.textContent = '密码';
    if (passwordInput) passwordInput.placeholder = registering ? '设置密码，至少 6 位' : '至少 6 位';
    confirmField.classList.toggle('hidden', !registering);
    const showEmail = registering && emailRequired;
    emailField.classList.toggle('hidden', !showEmail);
    codeField.classList.toggle('hidden', !showEmail);
    submit.textContent = registering ? '注册并登录' : '登录';
    document.getElementById('password').autocomplete = registering ? 'new-password' : 'current-password';
    BB.showError(errorHost, '');
  }

  document.querySelectorAll('.auth-tabs button').forEach((button) => {
    button.addEventListener('click', () => {
      mode = button.dataset.tab;
      applyMode();
    });
  });

  applyMode();
  // applyMode() 会清掉表单上方的错误，授权失败的原因要在这之后补回来
  if (pendingOauthError) BB.showError(errorHost, pendingOauthError);

  /* ---------------- 底栏：第三方快捷登录 ---------------- */

  // 只有服务端配好了相应应用的 client id / secret 才显示入口
  const QUICK_ORDER = ['littleskin', 'github', 'shimu', 'wechat', 'qq'];
  const QUICK_LABELS = { littleskin: 'LittleSkin', github: 'GitHub', shimu: '拾木空间', wechat: '微信', qq: 'QQ' };
  // 微信 / QQ 在电脑上要走扫码，所以只在移动端的小屏上摆出来
  const MOBILE_ONLY = ['wechat', 'qq'];
  const QUICK_ICONS = {
    // 小方脸 + 方眼睛：一眼看出是「皮肤站」
    littleskin:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<rect x="3.6" y="3.6" width="16.8" height="16.8" rx="5"/>' +
      '<rect x="7.7" y="9.2" width="2.7" height="2.7" fill="currentColor" stroke="none"/>' +
      '<rect x="13.6" y="9.2" width="2.7" height="2.7" fill="currentColor" stroke="none"/>' +
      '<path d="M9.5 15.2h5"/></svg>',
    github:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.88-1.37-3.88-1.37-.53-1.34-1.29-1.7-1.29-1.7-1.05-.72.08-.7.08-.7 1.16.08 1.77 1.2 1.77 1.2 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.56-.29-5.25-1.28-5.25-5.7 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.18 1.18a11 11 0 0 1 5.79 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.12 3.05.74.81 1.18 1.84 1.18 3.1 0 4.43-2.69 5.4-5.26 5.69.41.35.78 1.05.78 2.12v3.14c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5z"/></svg>',
    // 拾木：一棵小树
    shimu:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
      '<path d="M12 2.8 7.4 9.4h9.2z"/><path d="M12 7.4 6 14.6h12z"/><path d="M12 14.6v6"/></svg>',
    wechat:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<path d="M9.2 3C4.9 3 1.5 5.9 1.5 9.4c0 2 1.2 3.8 3 5l-.7 2.3 2.7-1.4c.8.2 1.7.4 2.6.4h.5a5.9 5.9 0 0 1-.2-1.5c0-3.5 3.2-6.3 7.1-6.3h.6C16.6 4.9 13.2 3 9.2 3zm-2.5 3.1a1 1 0 1 1 0 2 1 1 0 0 1 0-2zm5 0a1 1 0 1 1 0 2 1 1 0 0 1 0-2z"/>' +
      '<path d="M22.5 14.2c0-3-2.9-5.4-6.4-5.4s-6.4 2.4-6.4 5.4 2.9 5.4 6.4 5.4c.7 0 1.5-.1 2.1-.3l2.2 1.2-.6-1.9c1.6-1 2.7-2.6 2.7-4.4zm-8.5-2a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8zm4.3 0a.9.9 0 1 1 0 1.8.9.9 0 0 1 0-1.8z"/></svg>',
    // 企鹅画小了容易糊，直接用 QQ 两个字
    qq:
      '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">' +
      '<text x="12" y="16.4" text-anchor="middle" font-size="10.5" font-weight="800" ' +
      'font-family="Segoe UI, Arial, sans-serif">QQ</text></svg>',
  };

  const quickHost = document.getElementById('quickLogin');
  const quickRow = document.getElementById('quickRow');

  function renderQuickLogin(providers) {
    const enabled = providers
      .filter((item) => item.enabled !== false)
      .slice()
      .sort((a, b) => {
        const ai = QUICK_ORDER.indexOf(a.id);
        const bi = QUICK_ORDER.indexOf(b.id);
        return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
      });
    if (!enabled.length || !quickRow) {
      quickHost?.remove();
      return;
    }
    quickRow.innerHTML = enabled
      .map((item) => {
        const id = String(item.id || '');
        const name = QUICK_LABELS[id] || item.name || id;
        let href = `/oauth/start/${encodeURIComponent(id)}?next=${encodeURIComponent(next)}`;
        // 在微信里打开登录页时，「微信登录」直接用公众号静默授权，不用再让用户扫一次码
        if (id === 'wechat' && inWeChat) href += '&detail=offiaccount';
        const mobileOnly = MOBILE_ONLY.includes(id) ? ' is-mobile-only' : '';
        return `<a class="quick-btn quick-${BB.esc(id)}${mobileOnly}" href="${href}" rel="nofollow"
                   title="用 ${BB.esc(name)} 登录" aria-label="用 ${BB.esc(name)} 登录"><span class="quick-ico">${
          QUICK_ICONS[id] || ''
        }</span><span>${BB.esc(name)}</span></a>`;
      })
      .join('');
    quickHost.hidden = false;
  }

  // 第三方登录：只有服务端配好了相应应用的 client id / secret 才显示入口
  let wechatReady = false;
  try {
    const data = await BB.api('/api/auth/oauth/providers');
    const providers = data?.providers || [];
    renderQuickLogin(providers);
    wechatReady = providers.some((item) => item.id === 'wechat' && item.enabled !== false);
  } catch {
    quickHost?.remove();
  }

  /* ---------------- 左栏：电脑上扫码登录 ---------------- */

  const qrPanel = document.getElementById('qrPanel');
  const qrWechatImg = document.getElementById('qrWechatImg');
  const qrCanvas = document.getElementById('qrCanvas');
  const qrMask = document.getElementById('qrMask');
  const qrMaskText = document.getElementById('qrMaskText');
  const qrMaskNote = document.getElementById('qrMaskNote');
  const qrNote = document.getElementById('qrNote');
  const qrRefresh = document.getElementById('qrRefresh');
  const qrSwitch = document.getElementById('qrSwitch');
  const desktopQuery = window.matchMedia('(min-width: 901px)');
  const authShell = document.querySelector('.auth-shell');

  const QR_NOTE = '用<b>方块盒子手机端</b>扫一扫，微信 / QQ 也能扫';
  let qrTicket = '';
  let qrDeadline = 0;
  let qrPollTimer = null;
  let qrTickTimer = null;
  let qrRunning = false;
  let qrDone = false;
  // 微信专用码：qid 是 QuickAuth 那张码的编号，客户端拿它问「扫了没有」
  let qrWechatQid = '';
  let qrWechatTimer = null;
  let qrWechatAt = 0;

  function qrStop() {
    qrRunning = false;
    resetWechatCode();
    if (qrPollTimer) {
      clearTimeout(qrPollTimer);
      qrPollTimer = null;
    }
    if (qrTickTimer) {
      clearInterval(qrTickTimer);
      qrTickTimer = null;
    }
  }

  function qrMaskShow(text, note, expired) {
    if (!qrMask) return;
    qrMaskText.textContent = text || '';
    qrMaskNote.textContent = note || '';
    qrMask.classList.toggle('is-expired', !!expired);
    qrMask.hidden = false;
  }

  function qrMaskHide() {
    if (qrMask) qrMask.hidden = true;
    if (qrRefresh) qrRefresh.hidden = true;
  }

  /** 二维码这块用不了（接口限流 / 脚本没加载）时整栏收掉，表单改成单栏居中 */
  function qrDisable() {
    qrStop();
    if (qrPanel) qrPanel.hidden = true;
    authShell?.classList.add('auth-shell-solo');
  }

  function qrSetNote(html) {
    if (qrNote) qrNote.innerHTML = html;
  }

  function stopWechatPolling() {
    if (qrWechatTimer) {
      clearInterval(qrWechatTimer);
      qrWechatTimer = null;
    }
    qrWechatQid = '';
  }

  /** 切换条上的选中态：'app' = 通用码，'wechat' = 微信扫码 */
  function setQrMode(mode) {
    if (!qrSwitch) return;
    qrSwitch.querySelectorAll('button').forEach((button) => {
      button.classList.toggle('active', button.dataset.mode === mode);
    });
  }

  /** 换回通用码：图收起、画布放出来 */
  function resetWechatCode() {
    stopWechatPolling();
    if (qrWechatImg) {
      qrWechatImg.hidden = true;
      qrWechatImg.removeAttribute('src');
    }
    if (qrCanvas) qrCanvas.hidden = false;
    setQrMode('app');
  }

  /** 通用码被微信扫了：向服务端要一张微信专用码贴到框里，然后等它被扫 */
  async function switchToWechatCode() {
    let data = null;
    try {
      data = await BB.api(`/api/auth/qr/wechat-code?next=${encodeURIComponent(next)}`);
    } catch {
      return;   // 拿不到就继续用通用码，不打扰用户
    }
    if (!data || !data.image || !data.qid || !qrWechatImg) return;
    qrWechatQid = data.qid;
    qrWechatAt = Date.now();
    qrWechatImg.src = data.image;
    qrWechatImg.hidden = false;
    if (qrCanvas) qrCanvas.hidden = true;
    setQrMode('wechat');
    qrMaskHide();
    qrSetNote('用<b>微信</b>扫上面这张就行<br><span class="muted">扫完这里会自动登录</span>');
    if (qrWechatTimer) clearInterval(qrWechatTimer);
    qrWechatTimer = setInterval(async () => {
      if (!qrWechatQid) return;
      let status = null;
      try {
        status = await BB.api(`/api/auth/qr/wechat-status?qid=${encodeURIComponent(qrWechatQid)}`);
      } catch {
        return;
      }
      if (!status) return;
      if (status.state === 'auth' && status.redirect) {
        // 微信那边授权完成：跳到我们自己的回调，登录态就落到这台电脑上
        stopWechatPolling();
        location.replace(status.redirect);
        return;
      }
      if (status.state === 'reject') {
        stopWechatPolling();
        qrSetNote('微信授权被拒绝了，点「刷新二维码」重来');
        if (qrRefresh) qrRefresh.hidden = false;
        return;
      }
      // 微信那张码自己也有有效期（约 5 分钟）：一直没人扫就提示重来
      if (qrWechatQid && Date.now() - qrWechatAt > 240000) {
        stopWechatPolling();
        qrSetNote('微信专用码过期了，点「刷新二维码」重来');
        if (qrRefresh) qrRefresh.hidden = false;
      }
    }, 2000);
  }

  function qrCountdown() {
    // 换上微信专用码之后，盯着的是微信那张码，通用码的倒计时就不显示了
    if (qrWechatQid) {
      qrSetNote('用<b>微信</b>扫上面这张就行<br><span class="muted">扫完这里会自动登录</span>');
      return;
    }
    if (!qrDeadline) return;
    const left = Math.max(0, Math.round((qrDeadline - Date.now()) / 1000));
    const mm = Math.floor(left / 60);
    const ss = String(left % 60).padStart(2, '0');
    const timer = `<span class="muted">二维码 ${mm}:${ss} 后失效</span>`;
    qrSetNote(`${QR_NOTE}<br>${timer}`);
    if (left <= 0) qrExpired();
  }

  function qrExpired() {
    // 通用码过期时如果已经换成微信专用码，就让它继续等（那张码有自己的有效期）
    if (qrWechatQid)
      return;
    qrStop();
    qrMaskShow('二维码已过期', '点「刷新二维码」再来一次', true);
    qrSetNote('二维码已过期，刷新后再用手机扫一次');
    if (qrRefresh) qrRefresh.hidden = false;
  }

  function qrFailed(text, note) {
    qrStop();
    qrMaskShow(text, note, true);
    if (qrRefresh) qrRefresh.hidden = false;
  }

  async function qrAdopt() {
    qrStop();
    qrMaskShow('登录成功', '正在进入…');
    try {
      const data = await BB.api('/api/auth/qr/adopt', { method: 'POST', body: { ticket: qrTicket } });
      BB.state.me = data?.user || BB.state.me;
      clearStoredNext();
      location.replace(next);
    } catch (error) {
      // 服务端还没更新（接口 404）时给一句能动手的提示，别只丢一个「接口不存在」
      const note = error.status === 404 ? '服务端还没更新，重启一下论坛服务再试' : error.message || '请刷新二维码重试';
      qrFailed('登录没能完成', note);
    }
  }

  function qrSchedulePoll(delay) {
    if (!qrRunning) return;
    if (qrPollTimer) clearTimeout(qrPollTimer);
    qrPollTimer = setTimeout(qrPoll, delay);
  }

  async function qrPoll() {
    if (!qrRunning || !qrTicket) return;
    let data;
    try {
      data = await BB.api('/api/auth/qr/status', { method: 'POST', body: { ticket: qrTicket } });
    } catch (error) {
      // 网络抖动或者限流：过一会儿接着问，别让用户自己刷新
      qrSchedulePoll(3000);
      return;
    }
    if (!data || !data.status) {
      qrSchedulePoll(3000);
      return;
    }
    if (data.status === 'pending') {
      // 这张通用码被微信扫过：换成微信专用码，同时继续盯着票据（万一改用手机端扫）
      if (data.channel === 'wechat' && !qrWechatQid) switchToWechatCode();
      qrSchedulePoll(2000);
      return;
    }
    if (data.status === 'scanned') {
      qrMaskShow('已扫码', '请在手机上确认登录');
      qrSchedulePoll(1500);
      return;
    }
    if (data.status === 'confirmed') {
      await qrAdopt();
      return;
    }
    if (data.status === 'rejected') {
      qrFailed('已在手机上取消登录', '需要的话刷新二维码再扫一次');
      return;
    }
    qrExpired();
  }

  async function qrStart() {
    if (!qrPanel || !qrCanvas || !window.BBQR) {
      qrDisable();
      return;
    }
    qrStop();
    qrDone = false;
    qrMaskHide();
    resetWechatCode();
    qrSetNote('正在生成二维码…');
    let data;
    try {
      data = await BB.api('/api/auth/qr/create', { method: 'POST', body: { device: '电脑浏览器' } });
    } catch {
      // 拿不到票据就把左栏收起来、表单占满宽度，别留一块空白
      qrDisable();
      return;
    }
    if (!data || !data.ticket || !data.scan_url) {
      qrDisable();
      return;
    }
    qrTicket = data.ticket;
    qrDeadline = Date.now() + Number(data.expires_in || 180) * 1000;
    try {
      window.BBQR.draw(qrCanvas, data.scan_url, { size: 168, ecc: 'M' });
    } catch {
      qrDisable();
      return;
    }
    authShell?.classList.remove('auth-shell-solo');
    qrPanel.hidden = false;
    qrRunning = true;
    qrCountdown();
    if (qrTickTimer) clearInterval(qrTickTimer);
    qrTickTimer = setInterval(qrCountdown, 1000);
    qrSchedulePoll(1500);
  }

  if (qrSwitch) {
    // 微信配好了才给切换（没配就只能用通用码）
    if (wechatReady) qrSwitch.hidden = false;
    qrSwitch.addEventListener('click', (event) => {
      const button = event.target.closest('button');
      if (!button) return;
      const mode = button.dataset.mode;
      if (mode === 'wechat') {
        if (qrWechatQid) return;
        switchToWechatCode();
        return;
      }
      // 切回通用码：微信那张码的轮询停掉，票据继续等手机端扫
      if (!qrWechatQid) {
        setQrMode('app');
        return;
      }
      resetWechatCode();
      if (qrDeadline) qrCountdown();
      else qrSetNote(QR_NOTE);
    });
  }

  if (qrPanel) {
    qrRefresh?.addEventListener('click', () => {
      qrMaskHide();
      qrStart();
    });
    if (desktopQuery.matches) {
      qrStart();
    } else {
      qrPanel.hidden = true;
    }
    // 拉窗口跨过断点时收掉 / 重新开始，别在手机上白白轮询
    const onWideChange = (event) => {
      if (event.matches && !qrDone) {
        if (!qrRunning) qrStart();
      } else if (!event.matches) {
        qrStop();
        qrPanel.hidden = true;
      }
    };
    if (desktopQuery.addEventListener) desktopQuery.addEventListener('change', onWideChange);
    else desktopQuery.addListener(onWideChange);
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    const confirmValue = document.getElementById('confirm').value;
    const registering = mode === 'register';
    const needEmail = registering && emailRequired;
    const mail = emailInput.value.trim();
    const code = codeInput.value.trim();

    if (!username) return BB.showError(errorHost, '请输入用户名');
    if (password.length < 6) return BB.showError(errorHost, '密码至少 6 位');
    if (registering && password !== confirmValue) {
      return BB.showError(errorHost, '两次输入的密码不一样');
    }
    if (needEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      return BB.showError(errorHost, '请填写正确的邮箱地址');
    }
    if (needEmail && !/^\d{6}$/.test(code)) {
      return BB.showError(errorHost, '请填写邮箱收到的 6 位数字验证码');
    }

    submit.disabled = true;
    submit.textContent = registering ? '注册中…' : '登录中…';
    try {
      const path = registering ? '/api/auth/register' : '/api/auth/login';
      const body = registering
        ? { username, password, email: mail, code }
        : { username, password };
      const data = await BB.api(path, { method: 'POST', body });
      BB.state.me = data.user;
      if (registering && data.first_user) {
        BB.toast('已创建管理员账号，欢迎！', 'ok');
      }
      qrDone = true;
      qrStop();
      clearStoredNext();
      location.replace(next);
    } catch (error) {
      BB.showError(errorHost, error.message);
      submit.disabled = false;
      submit.textContent = registering ? '注册并登录' : '登录';
    }
  });
});
