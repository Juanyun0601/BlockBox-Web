// 和登录页一样：表单在 BB.boot 绑定 submit 之前被回车提交的话，会按原生 GET 把邮箱带进 URL。
(function guardEarlySubmit() {
  const form = document.getElementById('authForm');
  if (!form) return;
  form.addEventListener('submit', (event) => event.preventDefault(), true);
})();

BB.boot(async () => {
  // 回跳地址和登录页同一套规矩：只认站内相对路径，或服务端注入的 allowlist 源
  const ALLOWED_ORIGINS = Array.isArray(window.__BBF_LOGIN_NEXT_ALLOW__)
    ? window.__BBF_LOGIN_NEXT_ALLOW__.map((item) => String(item || '').trim()).filter(Boolean)
    : [];

  function normalizeNext(value) {
    const raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    if (raw.startsWith('/') && !raw.startsWith('//') && !raw.startsWith('/\\') && !raw.includes('\\')) return raw;
    try {
      const origin = new URL(raw, location.origin).origin;
      return ALLOWED_ORIGINS.some((entry) => {
        try {
          return new URL(entry, location.origin).origin === origin;
        } catch {
          return false;
        }
      })
        ? raw
        : '';
    } catch {
      return '';
    }
  }

  const rawNext = BB.param('next');
  const next = normalizeNext(rawNext) || '/';

  // 已经登录就不用再找回密码了
  if (BB.state.me) {
    document.getElementById('authNotice').innerHTML = `<div class="notice">你已经以「${BB.esc(
      BB.state.me.display_name || BB.state.me.username,
    )}」的身份登录。正在返回…</div>`;
    setTimeout(() => location.replace(next), 800);
    return;
  }

  const form = document.getElementById('authForm');
  const errorHost = document.getElementById('authError');
  const emailInput = document.getElementById('email');
  const codeInput = document.getElementById('code');
  const codeHint = document.getElementById('codeHint');
  const passwordInput = document.getElementById('password');
  const confirmInput = document.getElementById('confirm');
  const sendCodeBtn = document.getElementById('sendCodeBtn');
  const submit = document.getElementById('submitBtn');
  const backLogin = document.getElementById('backLogin');

  if (backLogin) {
    backLogin.href = rawNext ? `/login.html?next=${encodeURIComponent(rawNext)}` : '/login.html';
  }

  let cooldown = 0;
  let timer = null;

  function tick() {
    if (cooldown > 0) cooldown -= 1;
    if (cooldown > 0) {
      sendCodeBtn.disabled = true;
      sendCodeBtn.textContent = `重新发送(${cooldown}s)`;
    } else {
      sendCodeBtn.disabled = false;
      sendCodeBtn.textContent = '发送验证码';
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    }
  }

  sendCodeBtn.addEventListener('click', async () => {
    if (sendCodeBtn.disabled) return;
    const mail = emailInput.value.trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return BB.showError(errorHost, '请先填写注册时用的邮箱');
    BB.showError(errorHost, '');
    sendCodeBtn.disabled = true;
    sendCodeBtn.textContent = '发送中…';
    try {
      const data = await BB.api('/api/auth/recover/code', { method: 'POST', body: { email: mail } });
      cooldown = 60;
      tick();
      if (!timer) timer = setInterval(tick, 1000);
      // 顺便告诉用户这个邮箱对应哪个账号，省得再猜用户名
      if (data?.username && codeHint) {
        codeHint.textContent = `验证码已发到 ${mail}，这个邮箱对应的账号是「${data.username}」。`;
      } else if (codeHint) {
        codeHint.textContent = '验证码已发送，10 分钟内有效；没收到就看看垃圾邮件箱。';
      }
      BB.toast('验证码已发到填的邮箱', 'ok');
      codeInput.focus();
    } catch (error) {
      BB.showError(errorHost, error.message);
      sendCodeBtn.disabled = false;
      sendCodeBtn.textContent = '发送验证码';
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const mail = emailInput.value.trim();
    const code = codeInput.value.trim();
    const password = passwordInput.value;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mail)) return BB.showError(errorHost, '请填写正确的邮箱地址');
    if (!/^\d{6}$/.test(code)) return BB.showError(errorHost, '请填写邮箱收到的 6 位数字验证码');
    if (password.length < 6) return BB.showError(errorHost, '新密码至少 6 位');
    if (password !== confirmInput.value) return BB.showError(errorHost, '两次输入的密码不一样');

    submit.disabled = true;
    submit.textContent = '重设中…';
    try {
      const data = await BB.api('/api/auth/recover/reset', {
        method: 'POST',
        body: { email: mail, code, password },
      });
      BB.state.me = data.user;
      BB.toast('密码已重设，已登录', 'ok');
      setTimeout(() => location.replace(next), 400);
    } catch (error) {
      BB.showError(errorHost, error.message);
      submit.disabled = false;
      submit.textContent = '重设密码并登录';
    }
  });
});
