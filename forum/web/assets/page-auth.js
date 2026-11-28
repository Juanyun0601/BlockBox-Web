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

  let mode = BB.param('tab') === 'register' ? 'register' : BB.param('tab') === 'recover' ? 'recover' : 'login';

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
  const recoverHint = document.getElementById('recoverHint');
  const confirmField = document.getElementById('confirmField');
  const emailField = document.getElementById('emailField');
  const codeField = document.getElementById('codeField');
  const emailInput = document.getElementById('email');
  const codeInput = document.getElementById('code');
  const sendCodeBtn = document.getElementById('sendCodeBtn');
  const codeHint = document.getElementById('codeHint');
  const submit = document.getElementById('submitBtn');
  const divider = document.getElementById('oauthDivider');
  const buttons = document.getElementById('oauthButtons');
  const hint = document.getElementById('oauthHint');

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
    const recovering = mode === 'recover';
    BB.showError(errorHost, '');
    sendCodeBtn.disabled = true;
    sendCodeBtn.textContent = '发送中…';
    try {
      const data = await BB.api(
        recovering ? '/api/auth/recover/code' : '/api/auth/register/code',
        { method: 'POST', body: { email: mail } },
      );
      startCooldown();
      // 找回时顺便告诉用户这个邮箱对应哪个账号，省得再猜用户名
      if (recovering && data?.username && codeHint) {
        codeHint.textContent = `验证码已发到 ${mail}，这个邮箱对应的账号是「${data.username}」，10 分钟内有效。`;
        BB.toast(`验证码已发到填的邮箱，账号是「${data.username}」`, 'ok');
      } else {
        if (codeHint) codeHint.textContent = '验证码已发送，10 分钟内有效；没收到就看看垃圾邮件箱。';
        BB.toast('验证码已发到填的邮箱', 'ok');
      }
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
    const recovering = mode === 'recover';
    title.textContent = registering
      ? '注册方块盒子论坛'
      : recovering
        ? '找回方块盒子账号'
        : '登录方块盒子论坛';
    sub.textContent = registering
      ? '取个名字，之后就能发帖和回复了。'
      : recovering
        ? '忘了密码或忘了用户名都不要紧：用注册时填的邮箱收验证码，重设密码后直接登录。'
        : '用你注册的账号继续参与讨论。';
    // 找回账号只认邮箱，用户名那栏用不上
    if (usernameField) usernameField.classList.toggle('hidden', recovering);
    if (passwordLabel) passwordLabel.textContent = recovering ? '新密码' : '密码';
    if (passwordInput) passwordInput.placeholder = recovering ? '设置新密码，至少 6 位' : '至少 6 位';
    if (recoverHint) recoverHint.classList.toggle('hidden', !recovering);
    confirmField.classList.toggle('hidden', !(registering || recovering));
    const showEmail = (registering && emailRequired) || recovering;
    emailField.classList.toggle('hidden', !showEmail);
    codeField.classList.toggle('hidden', !showEmail);
    submit.textContent = registering ? '注册并登录' : recovering ? '重设密码并登录' : '登录';
    document.getElementById('password').autocomplete =
      registering || recovering ? 'new-password' : 'current-password';
    BB.showError(errorHost, '');
  }

  document.querySelectorAll('.auth-tabs button').forEach((button) => {
    button.addEventListener('click', () => {
      mode = button.dataset.tab;
      applyMode();
    });
  });

  applyMode();

  // 第三方登录：只有服务端配好了相应应用的 client id / secret 才显示入口
  const badges = { github: 'GH', littleskin: 'LS', shimu: 'SM', wechat: '微', qq: 'Q' };
  // 徽章底色直接写在元素上：CSS 文件带版本号，老缓存里的样式也能拿到新配色
  const badgeColors = {
    github: '#24292f',
    littleskin: 'linear-gradient(135deg, #39c5bb, #1f8f87)',
    shimu: 'linear-gradient(135deg, #eab308, #a16207)',
    wechat: 'linear-gradient(135deg, #22c55e, #15803d)',
    qq: 'linear-gradient(135deg, #38bdf8, #0284c7)',
  };
  try {
    const data = await BB.api('/api/auth/oauth/providers');
    const enabled = (data?.providers || []).filter((item) => item.enabled);
    // 在微信里打开登录页时，「微信登录」直接用公众号静默授权，不用再让用户扫一次码
    const inWeChat = /MicroMessenger/i.test(navigator.userAgent || '');
    if (enabled.length) {
      buttons.innerHTML = enabled
        .map((item) => {
          const label = `使用 ${BB.esc(item.name)} 登录`;
          let href = `/oauth/start/${encodeURIComponent(item.id)}?next=${encodeURIComponent(next)}`;
          if (item.id === 'wechat' && inWeChat) href += '&detail=offiaccount';
          return `<a class="oauth-btn oauth-${BB.esc(item.id)}" href="${href}" rel="nofollow">
            <span class="oauth-badge" style="background:${BB.esc(badgeColors[item.id] || '#24292f')}">${BB.esc(badges[item.id] || item.name.slice(0, 1))}</span>
            <span>${label}</span>
          </a>`;
        })
        .join('');
    } else {
      divider?.remove();
      buttons?.remove();
      hint?.remove();
    }
  } catch {
    divider?.remove();
    buttons?.remove();
    hint?.remove();
  }

  // 从授权页回来时可能带着错误（用户拒绝、链接过期等），直接显示在表单上方
  const oauthError = BB.param('oauth_error');
  if (oauthError) {
    BB.showError(errorHost, oauthError);
    const url = new URL(location.href);
    url.searchParams.delete('oauth_error');
    history.replaceState(null, '', url.toString());
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const password = passwordInput.value;
    const confirmValue = document.getElementById('confirm').value;
    const registering = mode === 'register';
    const recovering = mode === 'recover';
    const needEmail = (registering && emailRequired) || recovering;
    const mail = emailInput.value.trim();
    const code = codeInput.value.trim();

    if (!recovering && !username) return BB.showError(errorHost, '请输入用户名');
    if (password.length < 6) return BB.showError(errorHost, '密码至少 6 位');
    if ((registering || recovering) && password !== confirmValue) {
      return BB.showError(errorHost, '两次输入的密码不一样');
    }
    if (needEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) {
      return BB.showError(errorHost, '请填写正确的邮箱地址');
    }
    if (needEmail && !/^\d{6}$/.test(code)) {
      return BB.showError(errorHost, '请填写邮箱收到的 6 位数字验证码');
    }

    submit.disabled = true;
    submit.textContent = registering ? '注册中…' : recovering ? '重设中…' : '登录中…';
    try {
      const path = registering
        ? '/api/auth/register'
        : recovering
          ? '/api/auth/recover/reset'
          : '/api/auth/login';
      const body = registering
        ? { username, password, email: mail, code }
        : recovering
          ? { email: mail, code, password }
          : { username, password };
      const data = await BB.api(path, { method: 'POST', body });
      BB.state.me = data.user;
      if (registering && data.first_user) {
        BB.toast('已创建管理员账号，欢迎！', 'ok');
      } else if (recovering) {
        BB.toast('密码已重设，已登录', 'ok');
      }
      clearStoredNext();
      location.replace(next);
    } catch (error) {
      BB.showError(errorHost, error.message);
      submit.disabled = false;
      submit.textContent = registering ? '注册并登录' : recovering ? '重设密码并登录' : '登录';
    }
  });
});
