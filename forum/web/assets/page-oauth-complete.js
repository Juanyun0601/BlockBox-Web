/**
 * 第三方登录「还没有对应方块盒子账号」的新页面。
 *
 * 进来时浏览器里只有一张服务端种下的 HttpOnly 待办 Cookie（bbf_oauth_pending），
 * 地址栏不带任何令牌。页面先读第三方资料，再让用户二选一：
 *   1. 注册新账号：用这个第三方账号新建一个方块盒子账号；
 *   2. 绑定现有账号：输入已有账号的用户名和密码，把这个第三方账号绑上去。
 * 完成后服务端种好登录会话，离开时把令牌 Cookie 清掉。
 */
(function guardEarlySubmit() {
  // 和登录 / 找回页一样：BB.boot 绑好 submit 之前被回车提交，浏览器会按原生 GET 把密码带进地址栏
  const forms = document.querySelectorAll('#registerForm, #bindForm');
  forms.forEach((form) => {
    form.addEventListener('submit', (event) => event.preventDefault(), true);
  });
})();

BB.boot(async () => {
  const errorHost = document.getElementById('joinError');
  const titleEl = document.getElementById('joinTitle');
  const subEl = document.getElementById('joinSub');
  const identityEl = document.getElementById('joinIdentity');
  const identityIco = document.getElementById('joinIdentityIco');
  const identityName = document.getElementById('joinIdentityName');
  const identityMeta = document.getElementById('joinIdentityMeta');
  const tabsEl = document.getElementById('joinTabs');
  const registerForm = document.getElementById('registerForm');
  const bindForm = document.getElementById('bindForm');
  const regUsername = document.getElementById('regUsername');
  const regPassword = document.getElementById('regPassword');
  const regConfirm = document.getElementById('regConfirm');
  const regPwStrength = document.getElementById('regPwStrength');
  const regPwLevel = document.getElementById('regPwLevel');
  const regPwNote = document.getElementById('regPwNote');
  const bindUsername = document.getElementById('bindUsername');
  const bindPassword = document.getElementById('bindPassword');
  const registerBtn = document.getElementById('registerBtn');
  const bindBtn = document.getElementById('bindBtn');
  const backNote = document.getElementById('joinBackNote');

  let mode = 'register';

  function setMode(next) {
    mode = next === 'bind' ? 'bind' : 'register';
    tabsEl.querySelectorAll('button').forEach((button) => {
      button.classList.toggle('active', button.dataset.mode === mode);
    });
    registerForm.hidden = mode !== 'register';
    bindForm.hidden = mode !== 'bind';
    BB.showError(errorHost, '');
  }

  tabsEl.querySelectorAll('button').forEach((button) => {
    button.addEventListener('click', () => setMode(button.dataset.mode));
  });

  function setBusy(busy, which) {
    registerBtn.disabled = busy;
    bindBtn.disabled = busy;
    registerBtn.textContent = busy && which === 'register' ? '注册中…' : '注册新账号';
    bindBtn.textContent = busy && which === 'bind' ? '绑定中…' : '绑定并登录';
  }

  const WEAK_PASSWORDS = new Set([
    '123456', '1234567', '12345678', '123456789', '111111', '000000', '666666', '888888',
    '123123', 'abc123', 'abc123456', 'a123456', 'qwerty', 'qwertyuiop', 'password', 'passw0rd',
    'admin', 'admin123', 'iloveyou', 'woaini', 'woaini1314', '5201314', '!@#$%^&*',
  ]);

  /** 和启动器注册卡、服务端一致的密码强度粗算：0 空 / 1 弱 / 2 一般 / 3 强 / 4 很强 */
  function passwordStrengthScore(password, usernameHint) {
    const value = String(password || '');
    if (!value) return 0;
    const length = value.length;
    let lower = 0;
    let upper = 0;
    let digit = 0;
    let symbol = 0;
    for (let i = 0; i < length; i += 1) {
      const ch = value[i];
      if (ch >= 'a' && ch <= 'z') lower += 1;
      else if (ch >= 'A' && ch <= 'Z') upper += 1;
      else if (ch >= '0' && ch <= '9') digit += 1;
      else symbol += 1;
    }
    const classes =
      (lower > 0 ? 1 : 0) + (upper > 0 ? 1 : 0) + (digit > 0 ? 1 : 0) + (symbol > 0 ? 1 : 0);

    if (length < 6) return 1;
    let repeated = true;
    for (let i = 1; i < length; i += 1) {
      if (value[i] !== value[0]) {
        repeated = false;
        break;
      }
    }
    let uniformStep = true;
    const step = value.charCodeAt(1) - value.charCodeAt(0);
    for (let i = 2; i < length; i += 1) {
      if (value.charCodeAt(i) - value.charCodeAt(i - 1) !== step) {
        uniformStep = false;
        break;
      }
    }
    if (repeated || uniformStep) return 1;
    if (WEAK_PASSWORDS.has(value.toLowerCase())) return 1;

    let score = 1;
    if (length >= 8) score = 2;
    if (length >= 12) score = 3;
    if (length >= 16) score = 4;
    if (classes >= 3) score += 1;
    if (classes >= 4) score += 1;
    if (classes === 1) score = Math.min(score, 2);
    const name = String(usernameHint || '').trim().toLowerCase();
    if (name.length >= 2 && value.toLowerCase().includes(name)) score = Math.min(score, 2);
    return Math.max(1, Math.min(score, 4));
  }

  function updatePasswordStrengthUi() {
    if (!regPwStrength || !regPwLevel || !regPwNote) return;
    const password = regPassword.value;
    const score = passwordStrengthScore(password, regUsername.value);
    const tones = ['weak', 'fair', 'good', 'great'];
    const tone = score > 0 ? tones[score - 1] : 'empty';
    regPwStrength.dataset.tone = tone;
    regPwStrength.querySelectorAll('.pw-strength-bars i').forEach((bar, index) => {
      bar.classList.toggle('on', score > 0 && index < score);
    });
    let level = '强度';
    let note = '长度至少 6 位，字母、数字和符号混着用更安全。';
    if (score === 1) {
      level = '弱';
      note = password.length < 6
        ? `还差 ${6 - password.length} 位到 6 位底线，先加长一点。`
        : '太简单了：再长一点，混上大写字母、数字和符号更安全。';
    } else if (score === 2) {
      level = '一般';
      note = '能用了，但不算牢靠：加到 12 位以上或加个符号会好很多。';
    } else if (score === 3) {
      level = '强';
      note = '已经不错了，再长一点就是很牢靠的密码。';
    } else if (score === 4) {
      level = '很强';
      note = '这个密码很牢靠，记得自己收好。';
    }
    regPwLevel.textContent = level;
    regPwNote.textContent = note;
  }

  regPassword.addEventListener('input', updatePasswordStrengthUi);
  regUsername.addEventListener('input', updatePasswordStrengthUi);
  updatePasswordStrengthUi();

  /** 与服务端回跳参数一致：保留 next 上的原参数和 # 锚点，再补一个结果标记 */
  function nextUrl(next, extra) {
    const raw = String(next || '/');
    const absolute = /^https?:\/\//i.test(raw);
    let target;
    try {
      target = new URL(raw, absolute ? undefined : 'http://blockbox.local');
    } catch {
      target = new URL('/', 'http://blockbox.local');
    }
    Object.entries(extra || {}).forEach(([key, value]) => target.searchParams.set(key, value));
    return absolute ? target.toString() : `${target.pathname}${target.search}${target.hash}`;
  }

  function finish(data) {
    if (data && data.user) BB.state.me = data.user;
    const provider = String((data && data.provider) || '');
    const extra = data && data.created ? { oauth_created: provider } : { oauth_linked: provider };
    BB.toast(data && data.created ? '新账号已创建，已登录' : '已绑定，已登录', 'ok');
    location.replace(nextUrl(data && data.next, extra));
  }

  registerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = regUsername.value.trim();
    if (username) {
      if (username.length < 2 || username.length > 20) {
        return BB.showError(errorHost, '用户名需要 2–20 位');
      }
      if (!/^[A-Za-z0-9_\u4e00-\u9fa5-]+$/.test(username)) {
        return BB.showError(errorHost, '用户名只能包含中文、字母、数字、下划线和短横线');
      }
      if (/^\d+$/.test(username)) return BB.showError(errorHost, '用户名不能是纯数字');
    }
    const password = regPassword.value;
    const confirmPassword = regConfirm.value;
    if (password.length < 6) return BB.showError(errorHost, '密码至少 6 位');
    if (password.length > 72) return BB.showError(errorHost, '密码最多 72 位');
    if (!confirmPassword) return BB.showError(errorHost, '请再输入一次密码确认');
    if (password !== confirmPassword) return BB.showError(errorHost, '两次输入的密码不一样');
    if (passwordStrengthScore(password, username) < 2) {
      return BB.showError(errorHost, '密码强度太弱：请再长一些，或混入大写字母、数字和符号');
    }
    BB.showError(errorHost, '');
    setBusy(true, 'register');
    try {
      const data = await BB.api('/api/auth/oauth/pending/register', {
        method: 'POST',
        body: { username, password, confirm_password: confirmPassword },
      });
      finish(data);
    } catch (error) {
      BB.showError(errorHost, error.message || '注册没有完成，请重试');
      setBusy(false);
    }
  });

  bindForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const username = bindUsername.value.trim();
    const password = bindPassword.value;
    if (!username) return BB.showError(errorHost, '请填写已有方块盒子账号的用户名');
    if (!password) return BB.showError(errorHost, '请填写密码');
    BB.showError(errorHost, '');
    setBusy(true, 'bind');
    try {
      const data = await BB.api('/api/auth/oauth/pending/bind', {
        method: 'POST',
        body: { username, password },
      });
      finish(data);
    } catch (error) {
      BB.showError(errorHost, error.message || '绑定没有完成，请重试');
      setBusy(false);
    }
  });

  function showExpired(message) {
    if (identityEl) identityEl.hidden = true;
    if (tabsEl) tabsEl.hidden = true;
    registerForm.hidden = true;
    bindForm.hidden = true;
    if (backNote) backNote.hidden = false;
    titleEl.textContent = '这次登录请求已经过期';
    subEl.textContent = message || '请回到登录页重新发起第三方登录。';
    BB.showError(errorHost, '');
  }

  let info;
  try {
    info = await BB.api('/api/auth/oauth/pending');
  } catch (error) {
    showExpired(error && error.message);
    return;
  }

  const providerName = String((info && info.provider_name) || (info && info.provider) || '第三方');
  const displayName = String((info && info.display_name) || (info && info.username) || '');
  titleEl.textContent = '这个' + providerName + '账号还没有绑定方块盒子账号';
  subEl.textContent =
    '你可以用这个' + providerName + '账号注册一个新的方块盒子账号，也可以把它绑定到你已经有的方块盒子账号上。';

  if (identityEl) {
    identityEl.hidden = false;
    identityName.textContent = displayName || providerName + '账号';
    identityMeta.textContent = providerName + (info && info.username ? ' · 建议用户名 ' + info.username : '');
    identityIco.textContent = '';
    if (info && info.avatar && /^https?:\/\//i.test(info.avatar)) {
      const img = document.createElement('img');
      img.src = info.avatar;
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      identityIco.appendChild(img);
    } else {
      identityIco.textContent = providerName.slice(0, 1);
    }
  }
  regUsername.value = (info && info.username) || '';
  tabsEl.hidden = false;
  setMode('register');
  regUsername.focus();
});
