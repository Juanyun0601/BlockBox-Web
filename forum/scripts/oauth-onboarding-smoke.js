/**
 * 第三方登录「没有对应账号 → 新页面（注册新账号 / 绑定现有账号）」冒烟测试。
 *
 * 起一个假的服务商（GitHub OAuth + QuickAuth 微信 / QQ），再用真实论坛服务走一遍：
 *   1. 网页版：第三方回调不再自动建号，而是去 /oauth/complete.html；
 *      选「注册新账号」建号并登录；选「绑定现有账号」用用户名密码把第三方绑到老账号；
 *      已经绑过的第三方账号再登录直接放行，不再进新页面。
 *   2. 启动器设备码：回调只让浏览器提示「回启动器」，轮询拿到 needs_account；
 *      注册 / 绑定后设备码立刻变成已授权，启动器拿到会话。
 *   3. 启动器微信 / QQ 扫码：换会话接口返回 needs_account，注册 / 绑定后直接拿令牌。
 *
 * 用法：node --disable-warning=ExperimentalWarning scripts/oauth-onboarding-smoke.js
 */
import { spawn } from 'node:child_process';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-oauth-smoke-'));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  <- ${detail}`}`);
}

// ── 假服务商：GitHub（授权码换 token 再读资料）+ QuickAuth（code 直接换资料） ──

const ghProfiles = new Map();
const qauthProfiles = new Map();

const mockProvider = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const sendJson = (data) => {
    const body = JSON.stringify(data);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  };
  if (url.pathname === '/gh/authorize') {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<html>mock github authorize</html>');
    return;
  }
  if (url.pathname === '/gh/token') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const params = new URLSearchParams(raw);
    sendJson({ access_token: params.get('code') || '', token_type: 'bearer' });
    return;
  }
  if (url.pathname === '/gh/user') {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const profile = ghProfiles.get(token);
    if (!profile) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'bad token' }));
      return;
    }
    sendJson({ id: profile.id, login: profile.login, name: profile.name, avatar_url: '' });
    return;
  }
  if (url.pathname === '/gh/emails') {
    sendJson([]);
    return;
  }
  if (url.pathname === '/oauth') {
    // QuickAuth 授权页探测：返回带二维码字样的 HTML 就算可用
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<html><body><img src="/qrcode.png" alt="扫码"></body></html>');
    return;
  }
  if (url.pathname === '/authinfo') {
    const code = url.searchParams.get('code') || '';
    const profile = qauthProfiles.get(code);
    if (!profile) {
      sendJson({ code: 1, msg: 'bad code' });
      return;
    }
    sendJson({
      code: 0,
      res: {
        userInfo: {
          openId: profile.openId,
          nickName: profile.nickName,
          avatarUrl: profile.avatarUrl || '',
        },
      },
    });
    return;
  }
  res.writeHead(404);
  res.end('not found');
});

function cookieList(res) {
  if (typeof res.headers.getSetCookie === 'function') return res.headers.getSetCookie();
  const raw = res.headers.get('set-cookie') || '';
  return raw ? [raw] : [];
}

function cookieValue(res, name) {
  for (const cookie of cookieList(res)) {
    const first = cookie.split(';')[0];
    const eq = first.indexOf('=');
    if (eq <= 0) continue;
    if (first.slice(0, eq).trim() === name) return first.slice(eq + 1).trim();
  }
  return '';
}

function hasClearedPending(res) {
  return cookieList(res).some((cookie) => {
    const first = cookie.split(';')[0];
    return first.startsWith('bbf_oauth_pending=') && /max-age=0/i.test(cookie);
  });
}

function stateFromLocation(location) {
  try {
    return new URL(location).searchParams.get('state') || '';
  } catch {
    return '';
  }
}

async function main() {
  await new Promise((resolve) => mockProvider.listen(0, '127.0.0.1', resolve));
  const mockBase = `http://127.0.0.1:${mockProvider.address().port}`;
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DB_PATH: path.join(tempRoot, 'forum.db'),
      UPLOAD_DIR: path.join(tempRoot, 'uploads'),
      ANNOUNCEMENT_FILE: path.join(tempRoot, 'announcement.json'),
      PUBLIC_ORIGIN: base,
      LOG_REQUESTS: '0',
      HUMAN_CHECK: '0',
      TRUST_PROXY: '0',
      REGISTER_OPEN: '1',
      REGISTER_EMAIL_REQUIRED: '0',
      GITHUB_OAUTH_CLIENT_ID: 'smoke-client',
      GITHUB_OAUTH_CLIENT_SECRET: 'smoke-secret',
      GITHUB_OAUTH_AUTHORIZE_URL: `${mockBase}/gh/authorize`,
      GITHUB_OAUTH_TOKEN_URL: `${mockBase}/gh/token`,
      GITHUB_OAUTH_USER_URL: `${mockBase}/gh/user`,
      GITHUB_OAUTH_EMAILS_URL: `${mockBase}/gh/emails`,
      QAUTH_APP_KEY: 'smoke-qauth-key',
      QAUTH_SECRET: 'smoke-qauth-secret',
      QAUTH_API_BASE: mockBase,
      WECHAT_OAUTH_DETAIL_TYPE: 'miniprogram',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let serverLog = '';
  child.stdout.on('data', (chunk) => {
    serverLog += chunk.toString();
  });
  child.stderr.on('data', (chunk) => {
    serverLog += chunk.toString();
  });

  const cleanup = () => {
    try {
      mockProvider.close();
    } catch {
      /* ignore */
    }
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      /* ignore */
    }
  };

  async function request(method, target, { cookie = '', body, redirect = 'manual', headers: extraHeaders = {} } = {}) {
    const headers = { accept: 'application/json', ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    let payload;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${base}${target}`, { method, headers, body: payload, redirect });
    const text = await res.text();
    let json = null;
    try {
      json = text.startsWith('{') ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, location: res.headers.get('location') || '', text, json, res };
  }

  let ready = false;
  for (let i = 0; i < 80; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* not up yet */
    }
    await sleep(100);
  }
  if (!ready) {
    console.error('forum server did not start:\n' + serverLog);
    cleanup();
    process.exit(1);
  }

  try {
    // ── 先注册一个老账号（用来测「绑定现有账号」）──
    const registered = await request('POST', '/api/auth/register', {
      body: { username: 'alice', password: 'alice-pass-1' },
    });
    check('测试老账号注册成功', registered.status === 200 && registered.json?.user?.username === 'alice', registered.text);
    const aliceId = registered.json?.user?.id;
    const aliceSid = cookieValue(registered.res, 'bbf_sid');
    check('注册后拿到会话 Cookie', !!aliceSid);

    // 第三方登录起点：拿到服务商授权地址里的 state，再模拟服务商回调
    async function beginGithub(profile, next = '/') {
      const mapKey = `gh-${profile.id}-${profile.login}`;
      ghProfiles.set(mapKey, profile);
      const start = await request('GET', `/oauth/start/github?next=${encodeURIComponent(next)}`);
      const state = stateFromLocation(start.location);
      if (!state) throw new Error(`no state in authorize location: ${start.location}`);
      const cb = await request(
        'GET',
        `/oauth/callback/github?code=${encodeURIComponent(mapKey)}&state=${encodeURIComponent(state)}`,
      );
      return { callback: cb, state, code: mapKey };
    }

    // ════════════════ 1. 网页版：注册新账号 ════════════════
    {
      const { callback } = await beginGithub({ id: 101, login: 'newbie', name: 'Newbie' }, '/user.html');
      check('网页回调：没账号时跳去完成账号设置页', callback.status === 302 && callback.location === '/oauth/complete.html', `${callback.status} ${callback.location}`);
      const pending = cookieValue(callback.res, 'bbf_oauth_pending');
      check('网页回调：下发了 HttpOnly 待办 Cookie', !!pending && /httponly/i.test(cookieList(callback.res).join(';')));
      check('网页回调：没有直接发会话', !cookieValue(callback.res, 'bbf_sid'));
      check('网页回调：没有偷偷建号并登录', !/oauth_created|oauth_linked|oauth_login/.test(callback.location));

      const pendingInfo = await request('GET', '/api/auth/oauth/pending', {
        cookie: `bbf_oauth_pending=${pending}`,
      });
      check(
        '待办资料：返回第三方昵称和资料',
        pendingInfo.status === 200 &&
          pendingInfo.json?.provider === 'github' &&
          pendingInfo.json?.display_name === 'Newbie' &&
          !!pendingInfo.json?.username,
        pendingInfo.text,
      );

      // 用户名填了已存在的：拒绝但待办还能继续用
      const taken = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: {
          username: 'alice',
          password: 'newpass123',
          confirm_password: 'newpass123',
        },
      });
      check('注册新账号：用户名已被占用时拒绝', taken.status === 400 && taken.json?.code === 'username_taken', taken.text);

      // 必须设置并确认密码：没填 / 太短 / 两次不一样都拒绝，且待办不能被用掉
      const noPassword = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'newbie_web' },
      });
      check('注册新账号：没设置密码时拒绝', noPassword.status === 400 && noPassword.json?.code === 'password_required', noPassword.text);

      const shortPassword = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'newbie_web', password: '12345', confirm_password: '12345' },
      });
      check(
        '注册新账号：密码少于 6 位时拒绝',
        shortPassword.status === 400 && String(shortPassword.json?.error || '').includes('至少 6 位'),
        shortPassword.text,
      );

      const mismatch = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'newbie_web', password: 'newpass123', confirm_password: 'newpass124' },
      });
      check(
        '注册新账号：两次密码不一致时拒绝',
        mismatch.status === 400 && mismatch.json?.code === 'password_mismatch',
        mismatch.text,
      );

      const noConfirm = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'newbie_web', password: 'newpass123' },
      });
      check(
        '注册新账号：没填确认密码时拒绝',
        noConfirm.status === 400 && noConfirm.json?.code === 'password_confirm_required',
        noConfirm.text,
      );

      const weak = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'newbie_web', password: '123456', confirm_password: '123456' },
      });
      check('注册新账号：太简单的弱密码被拒绝', weak.status === 400 && weak.json?.code === 'password_weak', weak.text);

      const create = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'newbie_web', password: 'newpass123', confirm_password: 'newpass123' },
      });
      check(
        '注册新账号：创建并登录成功',
        create.status === 200 &&
          create.json?.created === true &&
          create.json?.provider === 'github' &&
          create.json?.next === '/user.html' &&
          create.json?.user?.username === 'newbie_web' &&
          create.json?.user?.password_set === true,
        create.text,
      );

      const passwordLogin = await request('POST', '/api/auth/login', {
        body: { username: 'newbie_web', password: 'newpass123' },
      });
      check(
        '注册新账号：设好的密码可以直接登录',
        passwordLogin.status === 200 && passwordLogin.json?.user?.username === 'newbie_web',
        passwordLogin.text,
      );
      check('注册新账号：网页版只发 Cookie，不在 JSON 里回令牌', !create.json?.token);
      const newSid = cookieValue(create.res, 'bbf_sid');
      check('注册新账号：种下登录会话并清掉待办 Cookie', !!newSid && hasClearedPending(create.res));

      const me = await request('GET', '/api/me', { cookie: `bbf_sid=${newSid}` });
      check('注册新账号：新会话能读到新账号', me.json?.user?.username === 'newbie_web', me.text);
      const links = await request('GET', '/api/me/oauth', { cookie: `bbf_sid=${newSid}` });
      check(
        '注册新账号：第三方账号已绑定到新账号',
        (links.json?.links || []).some((item) => item.provider === 'github' && item.display_name === 'Newbie'),
        links.text,
      );

      const replay = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'newbie_web2', password: 'newpass123', confirm_password: 'newpass123' },
      });
      check('注册新账号：待办令牌用过即失效', replay.status === 400 && replay.json?.code === 'oauth_pending_expired', replay.text);

      // 已经绑过的第三方账号再登录：直接回原页面，不再进新页面
      const linked = await beginGithub({ id: 101, login: 'newbie', name: 'Newbie' }, '/user.html');
      check(
        '已绑定的第三方账号登录直接回跳',
        linked.callback.status === 302 &&
          linked.callback.location.startsWith('/user.html?') &&
          linked.callback.location.includes('oauth_login=github'),
        `${linked.callback.status} ${linked.callback.location}`,
      );
      check('已绑定的第三方账号登录直接拿到会话', !!cookieValue(linked.callback.res, 'bbf_sid'));
    }

    // ════════════════ 2. 网页版：绑定现有账号 ════════════════
    {
      const { callback } = await beginGithub({ id: 202, login: 'octo2', name: 'Octo Two' }, '/');
      const pending = cookieValue(callback.res, 'bbf_oauth_pending');
      check('绑定流程：先进入完成账号设置页', callback.status === 302 && callback.location === '/oauth/complete.html' && !!pending);

      const wrong = await request('POST', '/api/auth/oauth/pending/bind', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'alice', password: 'wrong-password' },
      });
      check('绑定现有账号：密码错误被拒绝', wrong.status === 400 && wrong.json?.code === 'bad_credentials', wrong.text);

      const stillThere = await request('GET', '/api/auth/oauth/pending', { cookie: `bbf_oauth_pending=${pending}` });
      check('绑定现有账号：输错密码后还能重试', stillThere.status === 200);

      const bind = await request('POST', '/api/auth/oauth/pending/bind', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'alice', password: 'alice-pass-1' },
      });
      check(
        '绑定现有账号：绑定并登录老账号成功',
        bind.status === 200 &&
          bind.json?.created === false &&
          bind.json?.linked === true &&
          bind.json?.user?.username === 'alice' &&
          bind.json?.next === '/',
        bind.text,
      );
      check('绑定现有账号：网页版不在 JSON 里回令牌', !bind.json?.token);
      const bindSid = cookieValue(bind.res, 'bbf_sid');
      check('绑定现有账号：种下会话并清掉待办 Cookie', !!bindSid && hasClearedPending(bind.res));
      const links = await request('GET', '/api/me/oauth', { cookie: `bbf_sid=${bindSid}` });
      check(
        '绑定现有账号：第三方账号已挂到老账号名下',
        (links.json?.links || []).some((item) => item.provider === 'github' && item.display_name === 'Octo Two'),
        links.text,
      );
      const me = await request('GET', '/api/me', { cookie: `bbf_sid=${bindSid}` });
      check('绑定现有账号：登录的仍是原来的账号', me.json?.user?.id === aliceId && me.json?.user?.username === 'alice', me.text);
    }

    // ════════════════ 3. 网页扫码登录（next 指向 /qrlogin.html） ════════════════
    {
      const { callback } = await beginGithub({ id: 303, login: 'qruser', name: 'QR User' }, '/qrlogin.html?t=abc123');
      check('扫码落地页：没账号时也进完成账号设置页', callback.location === '/oauth/complete.html');
      const pending = cookieValue(callback.res, 'bbf_oauth_pending');
      const create = await request('POST', '/api/auth/oauth/pending/register', {
        cookie: `bbf_oauth_pending=${pending}`,
        body: { username: 'qr_user', password: 'qrpass123', confirm_password: 'qrpass123' },
      });
      check(
        '扫码落地页：注册完成后带回原来的 next',
        create.status === 200 && create.json?.next === '/qrlogin.html?t=abc123',
        create.text,
      );
    }

    // ════════════════ 4. 启动器设备码流程 ════════════════
    async function startDevice(provider = 'github') {
      const device = await request('POST', '/api/auth/oauth/device', { body: { provider } });
      const userCode = new URL(device.json.verification_url).searchParams.get('device') || '';
      const start = await request(
        'GET',
        `/oauth/start/${provider}?device=${encodeURIComponent(userCode)}&next=${encodeURIComponent('/')}`,
      );
      return { device: device.json, state: stateFromLocation(start.location) };
    }

    {
      const { device, state } = await startDevice();
      ghProfiles.set('c-device-new', { id: 404, login: 'deviceguy', name: 'Device Guy' });
      const cb = await request(
        'GET',
        `/oauth/callback/github?code=c-device-new&state=${encodeURIComponent(state)}`,
      );
      check(
        '启动器设备码：没账号时浏览器只提示回启动器',
        cb.status === 302 &&
          cb.location === '/oauth/done.html?status=choose&provider=github' &&
          !cookieValue(cb.res, 'bbf_sid'),
        `${cb.status} ${cb.location}`,
      );

      let status = await request('POST', '/api/auth/oauth/device/status', {
        body: { device_code: device.device_code },
      });
      check(
        '启动器设备码：轮询拿到 needs_account 和待办令牌',
        status.status === 200 &&
          status.json?.status === 'needs_account' &&
          !!status.json?.pending_token &&
          status.json?.provider === 'github' &&
          status.json?.display_name === 'Device Guy' &&
          !!status.json?.username,
        status.text,
      );
      const pendingToken = status.json.pending_token;

      // 用户名被占用：失败后还能继续提交
      const taken = await request('POST', '/api/auth/oauth/pending/register', {
        body: {
          token: pendingToken,
          username: 'alice',
          password: 'devicepass1',
          confirm_password: 'devicepass1',
        },
      });
      check('启动器注册新账号：用户名已占用时拒绝', taken.status === 400 && taken.json?.code === 'username_taken', taken.text);

      const registeredByDevice = await request('POST', '/api/auth/oauth/pending/register', {
        body: {
          token: pendingToken,
          username: 'device_user',
          password: 'devicepass1',
          confirm_password: 'devicepass1',
        },
      });
      check(
        '启动器注册新账号：成功并直接拿到会话令牌',
        registeredByDevice.status === 200 &&
          registeredByDevice.json?.created === true &&
          !!registeredByDevice.json?.token &&
          registeredByDevice.json?.user?.username === 'device_user',
        registeredByDevice.text,
      );
      const launcherToken = registeredByDevice.json.token;

      status = await request('POST', '/api/auth/oauth/device/status', {
        body: { device_code: device.device_code },
      });
      check(
        '启动器设备码：注册后设备码立刻变成已授权',
        status.json?.status === 'authorized' &&
          status.json?.token === launcherToken &&
          status.json?.user?.username === 'device_user',
        status.text,
      );
      const meByDevice = await request('GET', '/api/me', { cookie: `bbf_sid=${launcherToken}` });
      check('启动器注册新账号：令牌可以读到新账号', meByDevice.json?.user?.username === 'device_user', meByDevice.text);

      // 绑定现有账号：再走一遍设备码，轮询到 needs_account 后调用 bind
      const second = await startDevice();
      ghProfiles.set('c-device-bind', { id: 505, login: 'devbind', name: 'Dev Bind' });
      const cb2 = await request(
        'GET',
        `/oauth/callback/github?code=c-device-bind&state=${encodeURIComponent(second.state)}`,
      );
      check('启动器设备码（绑定）：回调先提示回启动器', cb2.location.includes('status=choose'));
      const status2 = await request('POST', '/api/auth/oauth/device/status', {
        body: { device_code: second.device.device_code },
      });
      const bind = await request('POST', '/api/auth/oauth/pending/bind', {
        body: { token: status2.json?.pending_token, username: 'alice', password: 'alice-pass-1' },
      });
      check(
        '启动器绑定现有账号：成功并拿到老账号的会话令牌',
        bind.status === 200 &&
          bind.json?.linked === true &&
          bind.json?.created === false &&
          bind.json?.user?.id === aliceId &&
          !!bind.json?.token,
        bind.text,
      );
      const pollAfterBind = await request('POST', '/api/auth/oauth/device/status', {
        body: { device_code: second.device.device_code },
      });
      check(
        '启动器绑定现有账号：设备码也跟着变成已授权',
        pollAfterBind.json?.status === 'authorized' && pollAfterBind.json?.user?.id === aliceId,
        pollAfterBind.text,
      );

      // 已绑定的第三方账号再次走设备码：直接授权，不再需要选择
      const third = await startDevice();
      ghProfiles.set('c-device-linked', { id: 404, login: 'deviceguy', name: 'Device Guy' });
      const direct = await request(
        'GET',
        `/oauth/callback/github?code=c-device-linked&state=${encodeURIComponent(third.state)}`,
      );
      check(
        '启动器设备码：已绑定的第三方账号直接登录成功',
        direct.status === 302 && direct.location === '/oauth/done.html?status=ok&provider=github',
        `${direct.status} ${direct.location}`,
      );
      const directStatus = await request('POST', '/api/auth/oauth/device/status', {
        body: { device_code: third.device.device_code },
      });
      check(
        '启动器设备码：已绑定的第三方账号轮询直接拿到会话',
        directStatus.json?.status === 'authorized' && directStatus.json?.user?.username === 'device_user',
        directStatus.text,
      );

      // 设备码 + 启动器直接提交（令牌放请求体，不靠 Cookie）：注册走同一条路也应能直接拿到会话
      const fourth = await startDevice();
      ghProfiles.set('c-device-body', { id: 606, login: 'devbody', name: 'Dev Body' });
      await request('GET', `/oauth/callback/github?code=c-device-body&state=${encodeURIComponent(fourth.state)}`);
      const fourthStatus = await request('POST', '/api/auth/oauth/device/status', {
        body: { device_code: fourth.device.device_code },
      });
      const bodyCreate = await request('POST', '/api/auth/oauth/pending/register', {
        body: { token: fourthStatus.json?.pending_token, password: 'autoname123', confirm_password: 'autoname123' },
      });
      check(
        '启动器设备码：不填用户名也能按昵称自动起名注册',
        bodyCreate.status === 200 &&
          bodyCreate.json?.user?.username &&
          bodyCreate.json?.user?.username !== 'alice' &&
          !!bodyCreate.json?.token,
        bodyCreate.text,
      );
    }

    // ════════════════ 5. 启动器微信 / QQ 扫码（/api/auth/oauth/session） ════════════════
    async function beginQauth(provider) {
      const start = await request('GET', `/oauth/start/${provider}?next=${encodeURIComponent('/')}`);
      return stateFromLocation(start.location);
    }

    {
      // 微信登录页的调用方式跟着访问设备走：电脑上扫码，手机上要能一键拉起微信
      const desktopStart = await request('GET', '/oauth/start/wechat?next=%2F');
      const desktopAuthorize = new URL(desktopStart.location);
      check(
        '微信登录起点（电脑）：用扫码方式',
        desktopAuthorize.searchParams.get('detailType') === 'miniprogram',
        desktopStart.location,
      );
      const mobileStart = await request('GET', '/oauth/start/wechat?next=%2F', {
        headers: {
          'user-agent':
            'Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36',
        },
      });
      const mobileAuthorize = new URL(mobileStart.location);
      check(
        '微信登录起点（手机）：自动选择可拉起微信的授权方式',
        mobileAuthorize.searchParams.get('detailType') === 'offiaccount',
        mobileStart.location,
      );

      const state = await beginQauth('wechat');
      check('微信登录起点：拿到 state', !!state);
      qauthProfiles.set('wx-new-code', { openId: 'wx-open-1', nickName: '微信新玩家' });
      const session = await request('POST', '/api/auth/oauth/session', {
        body: { provider: 'wechat', code: 'wx-new-code', state },
      });
      check(
        '微信扫码登录：没对应账号时返回 needs_account 和待办令牌',
        session.status === 200 &&
          session.json?.needs_account === true &&
          !!session.json?.pending_token &&
          session.json?.provider === 'wechat' &&
          session.json?.display_name === '微信新玩家' &&
          !!session.json?.username &&
          !session.json?.token,
        session.text,
      );
      const wxPending = session.json.pending_token;
      const create = await request('POST', '/api/auth/oauth/pending/register', {
        body: { token: wxPending, username: 'wx_new_user', password: 'wxpass123', confirm_password: 'wxpass123' },
      });
      check(
        '微信扫码登录：注册新账号后直接拿到会话',
        create.status === 200 && create.json?.created === true && !!create.json?.token && create.json?.user?.username === 'wx_new_user',
        create.text,
      );

      // 同个微信账号再登录：已绑定 → 直接给会话
      const state2 = await beginQauth('wechat');
      const again = await request('POST', '/api/auth/oauth/session', {
        body: { provider: 'wechat', code: 'wx-new-code', state: state2 },
      });
      check(
        '微信扫码登录：已绑定的账号直接登录成功',
        again.status === 200 && !!again.json?.token && again.json?.user?.username === 'wx_new_user' && !again.json?.needs_account,
        again.text,
      );

      // QQ 新账号 → needs_account → 绑定现有 alice
      const state3 = await beginQauth('qq');
      check('QQ 登录起点：拿到 state', !!state3);
      qauthProfiles.set('qq-new-code', { openId: 'qq-open-1', nickName: 'QQ新玩家' });
      const qq = await request('POST', '/api/auth/oauth/session', {
        body: { provider: 'qq', code: 'qq-new-code', state: state3 },
      });
      check(
        'QQ 扫码登录：没对应账号时返回 needs_account',
        qq.status === 200 && qq.json?.needs_account === true && !!qq.json?.pending_token && qq.json?.provider === 'qq',
        qq.text,
      );
      const bind = await request('POST', '/api/auth/oauth/pending/bind', {
        body: { token: qq.json.pending_token, username: 'alice', password: 'alice-pass-1' },
      });
      check(
        'QQ 扫码登录：绑定现有账号后直接登录老账号',
        bind.status === 200 &&
          bind.json?.linked === true &&
          bind.json?.user?.id === aliceId &&
          !!bind.json?.token,
        bind.text,
      );

      // 无效待办令牌 → 明确的过期错误
      const expired = await request('POST', '/api/auth/oauth/pending/register', {
        body: { token: 'not-a-real-token', password: 'whatever123', confirm_password: 'whatever123' },
      });
      check('无效待办令牌被拒绝', expired.status === 400 && expired.json?.code === 'oauth_pending_expired', expired.text);
    }
  } catch (error) {
    check('测试脚本未抛出异常', false, error && error.stack ? error.stack : String(error));
  } finally {
    cleanup();
  }

  const failed = results.filter((item) => !item.ok);
  for (const item of failed) console.log(`FAILED: ${item.name} -> ${item.detail}`);
  console.log(`\n${failed.length === 0 ? 'ALL PASS' : `${failed.length} FAILED`} (${results.length} checks)`);
  if (failed.length !== 0) {
    console.error('--- server log ---\n' + serverLog.slice(-4000));
  }
  process.exit(failed.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
