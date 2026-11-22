/**
 * 开发者平台端到端冒烟测试：临时复制一份论坛数据库 → 插测试用户 → 起服务 →
 * 走完「创建应用 / 密钥重置 / 六能力申请与审核 / OAuth PKCE / 发布作品 / 导航帖 /
 * 发布房间 / 投影列表 / 大厅列表 / 链接卡片 / 下架拦截 / 非管理员 403」全链路。
 *
 * 用法：
 *   node scripts/dev-smoke.js
 *   DB_SOURCE=data/forum.db node scripts/dev-smoke.js     （换源库）
 *
 * 脚本自己准备临时库与临时目录，跑完清理子进程和临时文件；失败退出码 1。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-dev-smoke-'));
const dbPath = path.join(tempRoot, 'forum.db');
const sourceDb = path.resolve(ROOT, process.env.DB_SOURCE || path.join('data', 'forum.db'));

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  <- ${detail}`}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

// ---------------------------------------------------------------- 临时库

if (!fs.existsSync(sourceDb)) {
  console.error(`源数据库不存在：${sourceDb}`);
  process.exit(1);
}
fs.copyFileSync(sourceDb, dbPath);
// 源库可能还有没 checkpoint 的 WAL 内容，一并搬过去，保证副本和线上一致
for (const suffix of ['-wal', '-shm']) {
  if (fs.existsSync(`${sourceDb}${suffix}`)) fs.copyFileSync(`${sourceDb}${suffix}`, `${dbPath}${suffix}`);
}

const timestamp = Math.floor(Date.now() / 1000);
const seedDb = new DatabaseSync(dbPath);

function ensureUser(username, role, quizPassed = true) {
  const existing = seedDb.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').get(username);
  if (existing) return existing.id;
  const inserted = seedDb
    .prepare(
      `INSERT INTO users (username, display_name, pass_hash, role, status, quiz_passed_at, created_at, last_seen_at)
       VALUES (?, ?, ?, ?, 'active', ?, ?, ?)`,
    )
    .run(username, username, 'smoke-not-a-real-hash', role, quizPassed ? timestamp : 0, timestamp, timestamp);
  return Number(inserted.lastInsertRowid);
}

function ensureSession(userId) {
  const token = crypto.randomBytes(24).toString('base64url');
  seedDb
    .prepare('INSERT INTO sessions (token, user_id, created_at, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?, ?)')
    .run(token, userId, timestamp, timestamp + 86400, '127.0.0.1', 'dev-smoke');
  return token;
}

const ownerId = ensureUser('devsmoke_owner', 'user');
const adminId = ensureUser('devsmoke_admin', 'admin');
const modId = ensureUser('devsmoke_mod', 'moderator');
const plainId = ensureUser('devsmoke_plain', 'user');
const ownerCookie = `bbf_sid=${ensureSession(ownerId)}`;
const adminCookie = `bbf_sid=${ensureSession(adminId)}`;
const modCookie = `bbf_sid=${ensureSession(modId)}`;
const plainCookie = `bbf_sid=${ensureSession(plainId)}`;
seedDb.close();

/** 服务跑起来后偶尔要看一下临时库（校验 meta 里的 secret、篡改 state 测试 PKCE） */
function withDb(fn) {
  const database = new DatabaseSync(dbPath);
  try {
    return fn(database);
  } finally {
    database.close();
  }
}

// ---------------------------------------------------------------- 服务进程

let child = null;
let base = '';

function startServer({ humanCheck = false } = {}) {
  return freePort().then((port) => {
    base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(port),
        DB_PATH: dbPath,
        UPLOAD_DIR: path.join(tempRoot, 'uploads'),
        ANNOUNCEMENT_FILE: path.join(tempRoot, 'announcement.json'),
        PUBLIC_ORIGIN: base,
        LOG_REQUESTS: '0',
        SESSION_DAYS: '1',
        HUMAN_CHECK: humanCheck ? '1' : '0',
        HUMAN_CHECK_SECRET: 'dev-smoke-human-secret',
        // 统一登录：固定官方 client_id，外部回跳白名单放一个皮肤站测试源
        DEV_PLATFORM_CLIENT_ID: 'bbx_devplatformofficial00',
        LOGIN_NEXT_ALLOW: 'https://skin.smoke.test',
        SMTP_HOST: '',
        PAY_ENABLED: '0',
      },
      stdio: ['ignore', 'ignore', 'ignore'],
    });
    return waitReady();
  });
}

async function waitReady() {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return true;
    } catch {
      /* 还没起来 */
    }
    await sleep(150);
  }
  return false;
}

async function stopServer() {
  if (!child) return;
  const proc = child;
  child = null;
  try {
    if (process.platform === 'win32') {
      // Windows 下要连子进程树一起结束，否则会留下占端口的孤儿进程
      spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      proc.kill('SIGTERM');
    }
  } catch {
    /* ignore */
  }
  await sleep(300);
}

function cleanup() {
  try {
    if (child) {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
      child = null;
    }
  } catch {
    /* ignore */
  }
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
}
process.on('exit', cleanup);

// ---------------------------------------------------------------- HTTP

async function request(pathname, { method = 'GET', cookie = '', bearer = '', json, form, headers = {}, redirect = 'follow' } = {}) {
  const options = { method, headers: { ...headers }, redirect };
  if (cookie) options.headers.cookie = cookie;
  if (bearer) options.headers.authorization = `Bearer ${bearer}`;
  if (json !== undefined) {
    options.headers['content-type'] = 'application/json';
    options.body = JSON.stringify(json);
  }
  if (form !== undefined) {
    options.headers['content-type'] = 'application/x-www-form-urlencoded';
    options.body = new URLSearchParams(form).toString();
  }
  const response = await fetch(`${base}${pathname}`, options);
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = text;
  }
  return { status: response.status, data, headers: response.headers };
}

function query(params) {
  return `?${new URLSearchParams(params).toString()}`;
}

/** 一次响应可能带多条 Set-Cookie（bbf_sid + 清 bbf_sso_state），统一取成数组 */
function setCookiesOf(response) {
  if (typeof response.headers.getSetCookie === 'function') return response.headers.getSetCookie();
  const raw = response.headers.get('set-cookie');
  return raw ? [raw] : [];
}

function basic(clientId, secret) {
  return `Basic ${Buffer.from(`${clientId}:${secret}`).toString('base64')}`;
}

/** 平台 start 返回的是前端授权页地址；冒烟测试直接拿同一串参数打后端授权接口 */
function authorizeApiOf(authorizeUrl) {
  return `/api/dev/oauth/authorize?${new URL(authorizeUrl, base).searchParams.toString()}`;
}

// ---------------------------------------------------------------- 主流程

async function main() {
  const capabilities = ['oauth_login', 'publish_work', 'publish_lobby', 'read_projections', 'read_lobby', 'link_card'];
  const redirectUri = 'https://client.example/oauth/callback';
  const cardDomain = 'devsmoke.example.com';

  // ---------- 0. 人机验证放行（单独起一个开启滑块的实例，不挡第三方服务器） ----------
  const gateUp = await startServer({ humanCheck: true });
  check('滑块实例启动', gateUp);
  if (gateUp) {
    const blocked = await request('/api/dev/overview');
    check(
      '控制台接口仍走滑块',
      blocked.status === 403 && blocked.data.code === 'human_required',
      `status=${blocked.status} code=${blocked.data && blocked.data.code}`,
    );
    const tokenExempt = await request('/api/dev/oauth/token', {
      method: 'POST',
      json: { grant_type: 'client_credentials', client_id: 'bbx_none', client_secret: 'bbxs_none' },
    });
    check(
      'token 端点放行（不是 human_required）',
      tokenExempt.data && tokenExempt.data.code !== 'human_required',
      `status=${tokenExempt.status} code=${tokenExempt.data && tokenExempt.data.code}`,
    );
    const v1Exempt = await request('/api/dev/v1/me', { bearer: 'bbxa_bogus' });
    check(
      'v1 接口放行（不是 human_required）',
      v1Exempt.status === 401 && v1Exempt.data.code === 'invalid_token',
      `status=${v1Exempt.status} code=${v1Exempt.data && v1Exempt.data.code}`,
    );
    await stopServer();
  }

  // ---------- 1. 起主服务 ----------
  const up = await startServer();
  check('服务启动', up, '10 秒内没有响应 /api/health');
  if (!up) return;

  // ---------- 2. 回归：老接口不能坏 ----------
  for (const [name, endpoint] of [
    ['/api/health', '/api/health'],
    ['/api/boards', '/api/boards'],
    ['/api/threads?per_page=3', '/api/threads?per_page=3'],
    ['/api/lobby/rooms', '/api/lobby/rooms'],
  ]) {
    const res = await request(endpoint);
    check(`回归 ${name}`, res.status === 200, `status=${res.status}`);
  }

  // ---------- 3. 公开目录 / 概览 ----------
  const catalog = await request('/api/dev/capabilities');
  check(
    '能力目录 6 项',
    catalog.status === 200 && Array.isArray(catalog.data.items) && catalog.data.items.length === 6,
    `status=${catalog.status}`,
  );
  check(
    '能力目录字段齐全',
    catalog.data.items.every((item) => item.capability && item.name && item.scope),
    JSON.stringify(catalog.data.items && catalog.data.items[0]),
  );
  const overview = await request('/api/dev/overview');
  check(
    '公开概览字段',
    overview.status === 200 &&
      typeof overview.data.apps === 'number' &&
      typeof overview.data.approved_capabilities === 'number' &&
      typeof overview.data.projections === 'number',
    JSON.stringify(overview.data),
  );

  // ---------- 4. 创建应用 + 一次性 secret ----------
  const created = await request('/api/dev/apps', {
    method: 'POST',
    cookie: ownerCookie,
    json: {
      name: '冒烟开发者应用',
      description: '端到端冒烟测试用',
      homepage: 'https://devsmoke.example.com',
      icon: 'https://devsmoke.example.com/icon.png',
      callback_urls: [redirectUri],
    },
  });
  const app = created.data && created.data.app;
  const clientSecret = created.data && created.data.client_secret;
  check('创建应用', created.status === 200 && !!app && !!clientSecret, JSON.stringify(created.data));
  check(
    'client_id / secret 格式',
    !!app &&
      /^bbx_[a-z0-9]{24}$/.test(app.client_id) &&
      /^bbxs_[a-z0-9]{40}$/.test(clientSecret) &&
      app.client_secret_prefix === clientSecret.slice(0, 9),
    `${app && app.client_id} / ${app && app.client_secret_prefix}`,
  );
  const appId = app.id;
  const clientId = app.client_id;

  const detail = await request(`/api/dev/apps/${appId}`, { cookie: ownerCookie });
  check('应用详情不回显 secret', detail.status === 200 && detail.data.app && detail.data.app.client_secret === undefined, JSON.stringify(detail.data));
  check(
    '应用详情 callback_urls',
    Array.isArray(detail.data.app.callback_urls) && detail.data.app.callback_urls[0] === redirectUri,
  );

  const myApps = await request('/api/dev/apps', { cookie: ownerCookie });
  check(
    '我的应用列表带能力与卡片',
    myApps.status === 200 &&
      Array.isArray(myApps.data.items) &&
      myApps.data.items.some((item) => item.id === appId && Array.isArray(item.capabilities)),
    JSON.stringify(myApps.data),
  );

  const edited = await request(`/api/dev/apps/${appId}`, {
    method: 'PATCH',
    cookie: ownerCookie,
    json: { description: '更新后的简介', callback_urls: [redirectUri, 'http://127.0.0.1:4321/cb'] },
  });
  check(
    '编辑应用资料与回调地址',
    edited.status === 200 &&
      edited.data.app.description === '更新后的简介' &&
      edited.data.app.callback_urls.length === 2,
    JSON.stringify(edited.data),
  );
  // 改回只留 https 的回调，后面 OAuth 用原地址
  await request(`/api/dev/apps/${appId}`, {
    method: 'PATCH',
    cookie: ownerCookie,
    json: { callback_urls: [redirectUri] },
  });

  const plainRead = await request(`/api/dev/apps/${appId}`, { cookie: plainCookie });
  check('非 Owner 不能读应用', plainRead.status === 403, `status=${plainRead.status}`);

  const rotated = await request(`/api/dev/apps/${appId}/secret/rotate`, { method: 'POST', cookie: ownerCookie });
  const freshSecret = rotated.data && rotated.data.client_secret;
  check(
    '重置密钥返回新 secret 且前缀更新',
    rotated.status === 200 &&
      /^bbxs_[a-z0-9]{40}$/.test(freshSecret || '') &&
      rotated.data.app.client_secret_prefix === freshSecret.slice(0, 9) &&
      freshSecret !== clientSecret,
    JSON.stringify(rotated.data && rotated.data.app),
  );

  // ---------- 5. 六项能力申请 ----------
  for (const code of capabilities) {
    const res = await request(`/api/dev/apps/${appId}/capabilities`, {
      method: 'POST',
      cookie: ownerCookie,
      json: { capability: code, reason: `冒烟测试申请 ${code}` },
    });
    check(`申请能力 ${code}`, res.status === 200 && res.data.capability.status === 'pending', `status=${res.status}`);
  }
  const duplicate = await request(`/api/dev/apps/${appId}/capabilities`, {
    method: 'POST',
    cookie: ownerCookie,
    json: { capability: 'oauth_login', reason: '重复申请' },
  });
  check('重复申请被拒', duplicate.status === 400 && duplicate.data.code === 'already_pending', JSON.stringify(duplicate.data));

  // 驳回 → 开发者补充理由后重新申请
  const reject = await request(`/api/admin/dev/apps/${appId}/capabilities/link_card`, {
    method: 'PATCH',
    cookie: adminCookie,
    json: { status: 'rejected', note: '请补充说明' },
  });
  check(
    '驳回能力带审核备注',
    reject.status === 200 && reject.data.capability.status === 'rejected' && reject.data.capability.review_note === '请补充说明',
    JSON.stringify(reject.data),
  );
  const reapply = await request(`/api/dev/apps/${appId}/capabilities`, {
    method: 'POST',
    cookie: ownerCookie,
    json: { capability: 'link_card', reason: '补充说明后重新申请' },
  });
  check(
    '驳回后可重新申请',
    reapply.status === 200 && reapply.data.capability.status === 'pending' && reapply.data.capability.review_note === '',
    JSON.stringify(reapply.data),
  );

  const modOverview = await request('/api/admin/dev/overview', { cookie: modCookie });
  check('次级管理员可进审核台', modOverview.status === 200 && typeof modOverview.data.pending_capabilities === 'number', `status=${modOverview.status}`);

  const plainReview = await request(`/api/admin/dev/apps/${appId}`, {
    method: 'PATCH',
    cookie: plainCookie,
    json: { status: 'suspended' },
  });
  check('非管理员不能审核应用', plainReview.status === 403, `status=${plainReview.status}`);
  const plainOverview = await request('/api/admin/dev/overview', { cookie: plainCookie });
  check('非管理员不能看审核概览', plainOverview.status === 403, `status=${plainOverview.status}`);

  // ---------- 6. 管理员审核能力 ----------
  for (const code of capabilities) {
    const res = await request(`/api/admin/dev/apps/${appId}/capabilities/${code}`, {
      method: 'PATCH',
      cookie: adminCookie,
      json: { status: 'approved', note: '冒烟测试通过' },
    });
    check(`审核通过 ${code}`, res.status === 200 && res.data.capability.status === 'approved', `status=${res.status}`);
  }
  const afterApprove = await request(`/api/dev/apps/${appId}`, { cookie: ownerCookie });
  check(
    '应用详情 6 项能力全部通过',
    Array.isArray(afterApprove.data.app.capabilities) &&
      afterApprove.data.app.capabilities.filter((item) => item.status === 'approved').length === 6,
    JSON.stringify(afterApprove.data.app && afterApprove.data.app.capabilities),
  );

  // ---------- 7. 链接卡片提交 + 审核 ----------
  const cardSubmit = await request(`/api/dev/apps/${appId}/link-card`, {
    method: 'PUT',
    cookie: ownerCookie,
    json: {
      domain: `https://${cardDomain}/path`,
      title: '冒烟社区',
      description: '一句话介绍',
      icon: 'https://devsmoke.example.com/card.png',
      color: '#2e7d32',
      badge: '官方合作',
    },
  });
  check(
    '提交链接卡片进入待审',
    cardSubmit.status === 200 && cardSubmit.data.card.status === 'pending' && cardSubmit.data.card.domain === cardDomain,
    JSON.stringify(cardSubmit.data),
  );
  const pendingCards = await request('/api/admin/dev/link-cards?status=pending', { cookie: adminCookie });
  const pendingCard = pendingCards.data.items.find((item) => item.domain === cardDomain);
  check('待审卡片列表带应用信息', !!pendingCard && !!pendingCard.app && pendingCard.app.name === '冒烟开发者应用', JSON.stringify(pendingCards.data));
  const cardApprove = await request(`/api/admin/dev/link-cards/${pendingCard.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    json: { status: 'approved', note: '样式合格' },
  });
  check('链接卡片审核通过', cardApprove.status === 200 && cardApprove.data.card.status === 'approved', JSON.stringify(cardApprove.data));

  // ---------- 8. client_credentials（只读 scope） ----------
  const cc = await request('/api/dev/oauth/token', {
    method: 'POST',
    headers: { authorization: basic(clientId, freshSecret) },
    form: { grant_type: 'client_credentials', scope: 'projection:read lobby:read link:card' },
  });
  check(
    'client_credentials 拿只读令牌',
    cc.status === 200 && /^bbxa_/.test(cc.data.access_token || '') && cc.data.token_type === 'Bearer',
    JSON.stringify(cc.data),
  );
  const ccToken = cc.data.access_token;

  const ccMe = await request('/api/dev/v1/me', { bearer: ccToken });
  check('client_credentials 的 user 为 null', ccMe.status === 200 && ccMe.data.user === null, JSON.stringify(ccMe.data));

  const ccDenied = await request('/api/dev/oauth/token', {
    method: 'POST',
    headers: { authorization: basic(clientId, freshSecret) },
    form: { grant_type: 'client_credentials', scope: 'work:write' },
  });
  check('client_credentials 拒绝写权限', ccDenied.status === 400 && ccDenied.data.code === 'invalid_scope', JSON.stringify(ccDenied.data));

  const oldSecret = await request('/api/dev/oauth/token', {
    method: 'POST',
    json: { grant_type: 'client_credentials', client_id: clientId, client_secret: clientSecret },
  });
  check('重置后旧密钥立即失效', oldSecret.status === 400 && oldSecret.data.code === 'invalid_client', JSON.stringify(oldSecret.data));

  // ---------- 9. 授权码 + PKCE ----------
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const allScopes = 'user:read work:write lobby:write projection:read lobby:read link:card';
  const authorizeQuery = query({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: allScopes,
    state: 'smoke-state',
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });

  const authorizePage = await request(`/api/dev/oauth/authorize${authorizeQuery}`, { cookie: ownerCookie });
  check(
    '授权页数据',
    authorizePage.status === 200 &&
      authorizePage.data.app.name === '冒烟开发者应用' &&
      authorizePage.data.pkce === true &&
      authorizePage.data.trusted === false &&
      authorizePage.data.auto_redirect === false &&
      Array.isArray(authorizePage.data.requested_scopes) &&
      authorizePage.data.requested_scopes.length === 6,
    JSON.stringify(authorizePage.data),
  );
  const authorizeAnon = await request(`/api/dev/oauth/authorize${authorizeQuery}`);
  check('未登录授权页 401', authorizeAnon.status === 401 && authorizeAnon.data.code === 'login_required', `status=${authorizeAnon.status}`);
  const badRedirect = await request(
    `/api/dev/oauth/authorize${query({ client_id: clientId, redirect_uri: 'https://evil.example/cb', response_type: 'code', scope: 'user:read' })}`,
    { cookie: ownerCookie },
  );
  check(
    '回调地址不在白名单被拒',
    badRedirect.status === 400 && badRedirect.data.code === 'invalid_redirect_uri',
    JSON.stringify(badRedirect.data),
  );

  const deny = await request('/api/dev/oauth/authorize', {
    method: 'POST',
    cookie: ownerCookie,
    json: {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: allScopes,
      state: 'smoke-state',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      decision: 'deny',
    },
  });
  const denyUrl = deny.data && deny.data.redirect_url ? new URL(deny.data.redirect_url) : null;
  check(
    '拒绝授权带 access_denied',
    deny.status === 200 && denyUrl && denyUrl.searchParams.get('error') === 'access_denied' && denyUrl.searchParams.get('state') === 'smoke-state',
    JSON.stringify(deny.data),
  );

  const allow = await request('/api/dev/oauth/authorize', {
    method: 'POST',
    cookie: ownerCookie,
    json: {
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: allScopes,
      state: 'smoke-state',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      decision: 'allow',
    },
  });
  const allowUrl = allow.data && allow.data.redirect_url ? new URL(allow.data.redirect_url) : null;
  const authCode = allowUrl ? allowUrl.searchParams.get('code') : '';
  check(
    '同意授权返回 code + state',
    allow.status === 200 && !!authCode && allowUrl.searchParams.get('state') === 'smoke-state',
    JSON.stringify(allow.data),
  );

  const wrongVerifier = await request('/api/dev/oauth/token', {
    method: 'POST',
    form: {
      grant_type: 'authorization_code',
      code: authCode,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: freshSecret,
      code_verifier: 'wrong-verifier',
    },
  });
  check(
    '错误 code_verifier 被拒',
    wrongVerifier.status === 400 && wrongVerifier.data.code === 'invalid_grant',
    JSON.stringify(wrongVerifier.data),
  );

  const exchanged = await request('/api/dev/oauth/token', {
    method: 'POST',
    form: {
      grant_type: 'authorization_code',
      code: authCode,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: freshSecret,
      code_verifier: verifier,
    },
  });
  const accessToken = exchanged.data && exchanged.data.access_token;
  const refreshToken = exchanged.data && exchanged.data.refresh_token;
  check(
    'PKCE 换令牌成功',
    exchanged.status === 200 &&
      /^bbxa_/.test(accessToken || '') &&
      /^bbxr_/.test(refreshToken || '') &&
      exchanged.data.expires_in === 7200 &&
      String(exchanged.data.scope).includes('work:write'),
    JSON.stringify(exchanged.data),
  );

  const reuse = await request('/api/dev/oauth/token', {
    method: 'POST',
    form: {
      grant_type: 'authorization_code',
      code: authCode,
      redirect_uri: redirectUri,
      client_id: clientId,
      client_secret: freshSecret,
      code_verifier: verifier,
    },
  });
  check('授权码一次性', reuse.status === 400 && reuse.data.code === 'invalid_grant', JSON.stringify(reuse.data));

  const userinfo = await request('/api/dev/oauth/userinfo', { bearer: accessToken });
  check(
    'userinfo 返回本人资料',
    userinfo.status === 200 && userinfo.data.sub === String(ownerId) && userinfo.data.scope.includes('user:read'),
    JSON.stringify(userinfo.data),
  );

  const refreshed = await request('/api/dev/oauth/token', {
    method: 'POST',
    json: {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: clientId,
      client_secret: freshSecret,
    },
  });
  const secondAccess = refreshed.data && refreshed.data.access_token;
  const secondRefresh = refreshed.data && refreshed.data.refresh_token;
  check(
    '刷新令牌轮换',
    refreshed.status === 200 && /^bbxa_/.test(secondAccess || '') && secondRefresh && secondRefresh !== refreshToken,
    JSON.stringify(refreshed.data),
  );
  const oldRefreshReuse = await request('/api/dev/oauth/token', {
    method: 'POST',
    json: { grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: freshSecret },
  });
  check('旧刷新令牌立即失效', oldRefreshReuse.status === 400 && oldRefreshReuse.data.code === 'invalid_grant', JSON.stringify(oldRefreshReuse.data));

  // ---------- 10. 发布作品 / 导航帖 ----------
  const work = await request('/api/dev/v1/works', {
    method: 'POST',
    bearer: secondAccess,
    json: {
      board: 'plugin',
      title: '冒烟测试插件作品',
      content: '这是开发者平台冒烟测试发的作品介绍帖，正文至少两个字。',
      tags: ['测试', '插件'],
    },
  });
  check(
    '发布作品',
    work.status === 200 && work.data.thread && work.data.thread.board === 'plugin' && work.data.thread.id > 0,
    JSON.stringify(work.data),
  );
  const workThreadId = work.data.thread.id;
  const workThread = await request(`/api/threads/${workThreadId}`);
  check(
    '作品帖可在论坛读到',
    workThread.status === 200 && workThread.data.thread.title === '冒烟测试插件作品',
    `status=${workThread.status}`,
  );

  const navWork = await request('/api/dev/v1/works', {
    method: 'POST',
    bearer: secondAccess,
    json: {
      board: 'website-nav',
      title: '冒烟测试导航帖',
      content: '分享一个开发者平台测试站点，正文至少两个字。',
      url: `https://${cardDomain}/`,
    },
  });
  check('发布导航帖', navWork.status === 200 && navWork.data.thread.board === 'website-nav', JSON.stringify(navWork.data));
  const navThread = await request(`/api/threads/${navWork.data.thread.id}`);
  check(
    '导航帖自动套用已审核链接卡片',
    navThread.status === 200 &&
      navThread.data.thread.navigation &&
      navThread.data.thread.navigation.card &&
      navThread.data.thread.navigation.card.title === '冒烟社区' &&
      navThread.data.thread.navigation.card.badge === '官方合作',
    JSON.stringify(navThread.data.thread && navThread.data.thread.navigation),
  );

  const noQuiz = await request('/api/dev/v1/works', {
    method: 'POST',
    bearer: secondAccess,
    json: { board: 'plugin-share', title: '非法板块', content: '这个板块不在白名单里。' },
  });
  check('作品板块白名单', noQuiz.status === 400, JSON.stringify(noQuiz.data));

  // ---------- 11. 发布房间 + 两个列表 ----------
  const roomPayload = {
    title: '冒烟测试联机房间',
    description: '开发者平台冒烟测试',
    game_version: '1.20.4',
    loader: 'fabric',
    core: 'custom',
    invite_code: 'ABCD12',
    address: '127.0.0.1:25565',
    max_players: 8,
  };
  const room1 = await request('/api/dev/v1/lobby/rooms', { method: 'POST', bearer: secondAccess, json: roomPayload });
  check('发布联机房间', room1.status === 200 && room1.data.room && room1.data.room.title === '冒烟测试联机房间', JSON.stringify(room1.data));
  const room2 = await request('/api/dev/v1/lobby/rooms', {
    method: 'POST',
    bearer: secondAccess,
    json: { ...roomPayload, title: '冒烟测试联机房间（改名）' },
  });
  check(
    '同账号覆盖旧房间',
    room2.status === 200 && room1.data.room.id === room2.data.room.id && room2.data.room.title.includes('改名'),
    JSON.stringify(room2.data.room),
  );

  const lobbyList = await request('/api/dev/v1/lobby/rooms?page=1&per_page=20', { bearer: secondAccess });
  check(
    'v1 大厅列表',
    lobbyList.status === 200 &&
      Array.isArray(lobbyList.data.items) &&
      lobbyList.data.items.some((item) => item.id === room2.data.room.id && typeof item.player_count === 'number'),
    JSON.stringify(lobbyList.data && lobbyList.data.total),
  );

  const projections = await request('/api/dev/v1/projections?page=1&per_page=20', { bearer: secondAccess });
  check(
    'v1 投影列表',
    projections.status === 200 && Array.isArray(projections.data.items) && typeof projections.data.total === 'number',
    JSON.stringify(projections.data && projections.data.total),
  );

  // ---------- 12. 链接卡片查询 ----------
  const linkCard = await request(`/api/dev/v1/link-card${query({ url: `https://${cardDomain}/some/path` })}`, {
    bearer: secondAccess,
  });
  check(
    '链接卡片查询命中',
    linkCard.status === 200 && linkCard.data.matched === true && linkCard.data.card.domain === cardDomain,
    JSON.stringify(linkCard.data),
  );
  const linkCardMiss = await request(`/api/dev/v1/link-card${query({ url: 'https://not-matched.example.org/' })}`, {
    bearer: secondAccess,
  });
  check('链接卡片查询未命中', linkCardMiss.status === 200 && linkCardMiss.data.matched === false, JSON.stringify(linkCardMiss.data));

  // 已通过的卡片再次保存会重新进入待审（审核通过后才重新生效）
  const cardResubmit = await request(`/api/dev/apps/${appId}/link-card`, {
    method: 'PUT',
    cookie: ownerCookie,
    json: { domain: cardDomain, title: '冒烟社区（改版）', color: '#123456' },
  });
  check(
    '再次保存链接卡片回到待审',
    cardResubmit.status === 200 && cardResubmit.data.card.status === 'pending' && cardResubmit.data.card.title === '冒烟社区（改版）',
    JSON.stringify(cardResubmit.data),
  );

  // ---------- 13. 撤销令牌 ----------
  const revoked = await request('/api/dev/oauth/revoke', { method: 'POST', json: { token: secondAccess } });
  check('撤销令牌', revoked.status === 200 && revoked.data.ok === true, JSON.stringify(revoked.data));
  const afterRevoke = await request('/api/dev/oauth/userinfo', { bearer: secondAccess });
  check('撤销后令牌失效', afterRevoke.status === 401, `status=${afterRevoke.status}`);

  // 再换一对令牌：后面的「回收能力 / 下架」要用一个仍然有效的 access token
  const refreshedAgain = await request('/api/dev/oauth/token', {
    method: 'POST',
    json: { grant_type: 'refresh_token', refresh_token: secondRefresh, client_id: clientId, client_secret: freshSecret },
  });
  const thirdAccess = refreshedAgain.data && refreshedAgain.data.access_token;
  const thirdRefresh = refreshedAgain.data && refreshedAgain.data.refresh_token;
  check('撤销后再刷新得到新令牌', refreshedAgain.status === 200 && !!thirdAccess && !!thirdRefresh, JSON.stringify(refreshedAgain.data));

  // ---------- 14. 回收能力 / 下架 ----------
  const revokeCap = await request(`/api/admin/dev/apps/${appId}/capabilities/publish_work`, {
    method: 'PATCH',
    cookie: adminCookie,
    json: { status: 'revoked', note: '冒烟测试回收' },
  });
  check('回收能力', revokeCap.status === 200 && revokeCap.data.capability.status === 'revoked', JSON.stringify(revokeCap.data));
  const workDenied = await request('/api/dev/v1/works', {
    method: 'POST',
    bearer: thirdAccess,
    json: { board: 'plugin', title: '回收后发帖', content: '应该被能力校验拦下。' },
  });
  check(
    '能力回收后 403 capability_required',
    workDenied.status === 403 &&
      workDenied.data.code === 'capability_required' &&
      workDenied.data.capability === 'publish_work',
    JSON.stringify(workDenied.data),
  );

  const suspend = await request(`/api/admin/dev/apps/${appId}`, {
    method: 'PATCH',
    cookie: adminCookie,
    json: { status: 'suspended', note: '冒烟测试下架' },
  });
  check('管理员下架应用', suspend.status === 200 && suspend.data.app.status === 'suspended', JSON.stringify(suspend.data));
  const suspendedMe = await request('/api/dev/v1/me', { bearer: thirdAccess });
  check(
    '下架后 v1 接口 403 app_suspended',
    suspendedMe.status === 403 && suspendedMe.data.code === 'app_suspended',
    JSON.stringify(suspendedMe.data),
  );
  const suspendedToken = await request('/api/dev/oauth/token', {
    method: 'POST',
    json: { grant_type: 'refresh_token', refresh_token: thirdRefresh, client_id: clientId, client_secret: freshSecret },
  });
  check('下架后 token 端点 403', suspendedToken.status === 403 && suspendedToken.data.code === 'app_suspended', JSON.stringify(suspendedToken.data));

  const resume = await request(`/api/admin/dev/apps/${appId}`, {
    method: 'PATCH',
    cookie: adminCookie,
    json: { status: 'active', note: '冒烟测试恢复' },
  });
  check('管理员恢复应用', resume.status === 200 && resume.data.app.status === 'active');

  // ---------- 15. 统一登录：trusted 官方应用 + 平台 start/session ----------
  const adminApps = await request('/api/admin/dev/apps?per_page=60', { cookie: adminCookie });
  const officialApp =
    adminApps.status === 200
      ? (adminApps.data.items || []).find((item) => item.client_id === 'bbx_devplatformofficial00')
      : null;
  check(
    '启动引导官方应用（trusted / active / oauth_login 通过）',
    !!officialApp &&
      officialApp.trusted === true &&
      officialApp.status === 'active' &&
      Array.isArray(officialApp.capabilities) &&
      officialApp.capabilities.some((item) => item.capability === 'oauth_login' && item.status === 'approved'),
    JSON.stringify(adminApps.data),
  );
  check(
    '普通应用 trusted=false',
    (adminApps.data.items || []).some((item) => item.id === appId && item.trusted === false),
    JSON.stringify(adminApps.data.items && adminApps.data.items.map((item) => [item.id, item.trusted])),
  );
  check(
    '官方应用回调白名单含本机地址',
    !!officialApp && officialApp.callback_urls.includes(`${base}/dev/oauth-callback.html`),
    JSON.stringify(officialApp && officialApp.callback_urls),
  );

  // 官方应用 secret：明文只在 meta，dev_apps 里只有 sha256
  const metaSecret = withDb(
    (database) =>
      (database.prepare("SELECT value FROM meta WHERE key = 'dev_platform_oauth_secret'").get() || {}).value || '',
  );
  const hashMatches = withDb((database) => {
    const row = database.prepare('SELECT client_secret_hash FROM dev_apps WHERE id = ?').get(officialApp.id);
    const expected = crypto.createHash('sha256').update(metaSecret).digest('hex');
    return !!row && row.client_secret_hash === expected;
  });
  check(
    '官方应用 secret 存 meta、库里只存哈希',
    /^bbxs_[a-z0-9]{40}$/.test(metaSecret) && !!officialApp && officialApp.client_secret_prefix === metaSecret.slice(0, 9) && hashMatches,
    `secret=${metaSecret ? `${metaSecret.slice(0, 9)}…` : '(空)'} hashMatches=${hashMatches}`,
  );

  // 控制台不能自己把应用改成 trusted
  const trustAttempt = await request(`/api/dev/apps/${appId}`, {
    method: 'PATCH',
    cookie: ownerCookie,
    json: { trusted: true },
  });
  check(
    '控制台不能自行设置 trusted',
    trustAttempt.status === 200 && trustAttempt.data.app.trusted === false,
    JSON.stringify(trustAttempt.data),
  );

  // 未登录发起平台登录
  const startAnon = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    json: { next: '/dev/console.html' },
  });
  check(
    '未登录平台 start 401 login_required',
    startAnon.status === 401 && startAnon.data.code === 'login_required',
    JSON.stringify(startAnon.data),
  );

  // 显式传未登记的回调地址
  const startBadRedirect = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    cookie: ownerCookie,
    json: { redirect_uri: 'https://evil.example/cb' },
  });
  check(
    '平台 start 拒绝未登记回调',
    startBadRedirect.status === 400 && startBadRedirect.data.code === 'invalid_redirect_uri',
    JSON.stringify(startBadRedirect.data),
  );

  // 正常平台登录：start → authorize（trusted 自动发码）→ session
  const platformStart = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    cookie: ownerCookie,
    json: { next: '/dev/console.html?tab=apps' },
  });
  check(
    '平台 start 返回授权页地址',
    platformStart.status === 200 &&
      typeof platformStart.data.authorize_url === 'string' &&
      platformStart.data.authorize_url.startsWith('/dev/authorize.html?'),
    JSON.stringify(platformStart.data),
  );

  // start 必须把 state 绑进 HttpOnly Cookie（防登录 CSRF）
  const startSetCookies = setCookiesOf(platformStart);
  const ssoCookieHeader = startSetCookies.find((item) => item.startsWith('bbf_sso_state=')) || '';
  const ssoCookie = ssoCookieHeader.split(';')[0];
  check(
    '平台 start 下发绑定 state 的 HttpOnly Cookie',
    /^bbf_sso_state=[A-Za-z0-9_-]+$/.test(ssoCookie) &&
      /HttpOnly/.test(ssoCookieHeader) &&
      /Path=\//.test(ssoCookieHeader) &&
      /Max-Age=600/.test(ssoCookieHeader) &&
      /SameSite=Lax/i.test(ssoCookieHeader),
    ssoCookieHeader,
  );

  const autoAuthorize = await request(authorizeApiOf(platformStart.data.authorize_url), { cookie: ownerCookie });
  check(
    'trusted 应用免同意自动发码',
    autoAuthorize.status === 200 &&
      autoAuthorize.data.trusted === true &&
      autoAuthorize.data.auto_redirect === true &&
      /[?&]code=/.test(String(autoAuthorize.data.redirect_url || '')),
    JSON.stringify(autoAuthorize.data),
  );
  const autoRedirect = new URL(autoAuthorize.data.redirect_url);
  const platformCode = autoRedirect.searchParams.get('code');
  const platformState = autoRedirect.searchParams.get('state');
  check(
    '绑定 Cookie 与授权页 state 一致',
    ssoCookie === `bbf_sso_state=${platformState}`,
    `${ssoCookie} / ${platformState}`,
  );

  // 三态：无 Cookie / 错 Cookie / 正确 Cookie。前两种都必须拒绝且不消耗 DB 里的 state。
  const platformSessionPath = '/api/dev/oauth/platform/session';
  const noCookieSession = await request(platformSessionPath, {
    method: 'POST',
    json: { code: platformCode, state: platformState },
  });
  check(
    '平台 session 无绑定 Cookie 拒绝',
    noCookieSession.status === 400 &&
      noCookieSession.data.code === 'invalid_request' &&
      String(noCookieSession.data.error || '').includes('不匹配'),
    JSON.stringify(noCookieSession.data),
  );
  const noCookieCleared = setCookiesOf(noCookieSession).some(
    (item) => item.startsWith('bbf_sso_state=') && item.includes('Max-Age=0'),
  );
  check('无 Cookie 拒绝时清绑定 Cookie', noCookieCleared, JSON.stringify(setCookiesOf(noCookieSession)));
  check(
    '无 Cookie 拒绝时不消耗 state',
    withDb((database) => !!database.prepare('SELECT 1 FROM dev_sso_states WHERE state = ?').get(platformState)),
    'state 被提前删除',
  );

  const wrongCookieSession = await request(platformSessionPath, {
    method: 'POST',
    cookie: 'bbf_sso_state=wrong-state-value',
    json: { code: platformCode, state: platformState },
  });
  check(
    '平台 session 错绑定 Cookie 拒绝',
    wrongCookieSession.status === 400 && wrongCookieSession.data.code === 'invalid_request',
    JSON.stringify(wrongCookieSession.data),
  );
  check(
    '错 Cookie 拒绝时不消耗 state',
    withDb((database) => !!database.prepare('SELECT 1 FROM dev_sso_states WHERE state = ?').get(platformState)),
    'state 被提前删除',
  );

  const platformSession = await request(platformSessionPath, {
    method: 'POST',
    cookie: ssoCookie,
    json: { code: platformCode, state: platformState },
  });
  const platformSetCookies = setCookiesOf(platformSession);
  const platformSetCookieText = platformSetCookies.join('\n');
  check(
    '平台 session 建立论坛会话（正确 Cookie）',
    platformSession.status === 200 &&
      platformSession.data.ok === true &&
      platformSession.data.user &&
      platformSession.data.user.id === ownerId &&
      platformSession.data.next === '/dev/console.html?tab=apps' &&
      /bbf_sid=/.test(platformSetCookieText),
    JSON.stringify(platformSession.data),
  );
  const platformCookie = (platformSetCookies.find((item) => item.startsWith('bbf_sid=')) || '').split(';')[0];
  check(
    '平台 session 成功也清绑定 Cookie',
    platformSetCookies.some((item) => item.startsWith('bbf_sso_state=') && item.includes('Max-Age=0')),
    platformSetCookieText,
  );
  check(
    '平台 session 成功后 state 已消费',
    withDb((database) => !database.prepare('SELECT 1 FROM dev_sso_states WHERE state = ?').get(platformState)),
    'state 仍在库里',
  );
  const platformMe = await request('/api/me', { cookie: platformCookie });
  check(
    '平台 session 的 Cookie 能访问 /api/me',
    platformMe.status === 200 && platformMe.data.user && platformMe.data.user.id === ownerId,
    JSON.stringify(platformMe.data && platformMe.data.user),
  );

  // state / code 一次性
  const platformReplay = await request(platformSessionPath, {
    method: 'POST',
    cookie: ssoCookie,
    json: { code: platformCode, state: platformState },
  });
  check(
    '平台 state 一次性（重放拒绝）',
    platformReplay.status === 400 && platformReplay.data.code === 'state_expired',
    JSON.stringify(platformReplay.data),
  );
  const platformBadState = await request(platformSessionPath, {
    method: 'POST',
    cookie: 'bbf_sso_state=not-a-real-state',
    json: { code: platformCode, state: 'not-a-real-state' },
  });
  check(
    '非法 state 拒绝',
    platformBadState.status === 400 && platformBadState.data.code === 'state_expired',
    JSON.stringify(platformBadState.data),
  );

  // PKCE：篡改 state 里的 verifier，session 必须按 invalid_grant 拒绝
  const pkceStart = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    cookie: ownerCookie,
    json: { next: '/dev/console.html' },
  });
  const pkceCookie = (setCookiesOf(pkceStart).find((item) => item.startsWith('bbf_sso_state=')) || '').split(';')[0];
  const pkceAuthorize = await request(authorizeApiOf(pkceStart.data.authorize_url), { cookie: ownerCookie });
  const pkceRedirect = new URL(pkceAuthorize.data.redirect_url);
  const pkceCode = pkceRedirect.searchParams.get('code');
  const pkceState = pkceRedirect.searchParams.get('state');
  withDb((database) => {
    database.prepare('UPDATE dev_sso_states SET verifier = ? WHERE state = ?').run('wrong-verifier', pkceState);
  });
  const pkceMismatch = await request(platformSessionPath, {
    method: 'POST',
    cookie: pkceCookie,
    json: { code: pkceCode, state: pkceState },
  });
  check(
    'PKCE verifier 不匹配拒绝',
    pkceMismatch.status === 400 && pkceMismatch.data.code === 'invalid_grant',
    JSON.stringify(pkceMismatch.data),
  );

  // 外部 next 不进平台登录（只接受站内路径）
  const externalStart = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    cookie: ownerCookie,
    json: { next: 'https://skin.smoke.test/my.html' },
  });
  const externalCookie = (setCookiesOf(externalStart).find((item) => item.startsWith('bbf_sso_state=')) || '').split(';')[0];
  const externalAuthorize = await request(authorizeApiOf(externalStart.data.authorize_url), { cookie: ownerCookie });
  const externalRedirect = new URL(externalAuthorize.data.redirect_url);
  const externalSession = await request(platformSessionPath, {
    method: 'POST',
    cookie: externalCookie,
    json: {
      code: externalRedirect.searchParams.get('code'),
      state: externalRedirect.searchParams.get('state'),
    },
  });
  check(
    '平台登录 next 只认站内路径（外部回控制台）',
    externalSession.status === 200 && externalSession.data.next === '/dev/console.html',
    JSON.stringify(externalSession.data),
  );

  // 第三方登录回跳 allowlist（LOGIN_NEXT_ALLOW）
  const allowExternal = await request(
    `/oauth/start/github${query({ next: 'https://skin.smoke.test/after-login' })}`,
    { redirect: 'manual' },
  );
  const allowLocation = allowExternal.headers.get('location') || '';
  check(
    '第三方登录外部 next 走 allowlist',
    allowExternal.status === 302 &&
      allowLocation.includes('/login.html') &&
      allowLocation.includes(encodeURIComponent('https://skin.smoke.test/after-login')),
    `${allowExternal.status} ${allowLocation}`,
  );
  const denyExternal = await request(
    `/oauth/start/github${query({ next: 'https://evil.example/steal' })}`,
    { redirect: 'manual' },
  );
  const denyLocation = denyExternal.headers.get('location') || '';
  check(
    'allowlist 外的外部 next 回站内',
    denyExternal.status === 302 && !denyLocation.includes('evil.example') && denyLocation.includes('next=%2F'),
    `${denyExternal.status} ${denyLocation}`,
  );
  const internalNext = await request(`/oauth/start/github${query({ next: '/dev/console.html' })}`, {
    redirect: 'manual',
  });
  check(
    '站内 next 行为不变',
    internalNext.status === 302 && (internalNext.headers.get('location') || '').includes('next=%2Fdev%2Fconsole.html'),
    internalNext.headers.get('location') || '',
  );

  // HTML 注入登录 allowlist
  const loginHtml = await request('/login.html');
  check(
    '登录页注入 __BBF_LOGIN_NEXT_ALLOW__',
    loginHtml.status === 200 &&
      typeof loginHtml.data === 'string' &&
      loginHtml.data.includes('window.__BBF_LOGIN_NEXT_ALLOW__=') &&
      loginHtml.data.includes('https://skin.smoke.test'),
    `status=${loginHtml.status}`,
  );

  // 官方应用被下架时，平台 session 统一 403 app_suspended
  const suspendStart = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    cookie: ownerCookie,
    json: { next: '/dev/console.html' },
  });
  const suspendCookie = (setCookiesOf(suspendStart).find((item) => item.startsWith('bbf_sso_state=')) || '').split(';')[0];
  const suspendAuthorize = await request(authorizeApiOf(suspendStart.data.authorize_url), { cookie: ownerCookie });
  const suspendRedirect = new URL(suspendAuthorize.data.redirect_url);
  const suspendCode = suspendRedirect.searchParams.get('code');
  const suspendState = suspendRedirect.searchParams.get('state');
  const suspendOfficial = await request(`/api/admin/dev/apps/${officialApp.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    json: { status: 'suspended', note: '冒烟测试下架官方应用' },
  });
  const suspendedPlatformStart = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    cookie: ownerCookie,
    json: { next: '/dev/console.html' },
  });
  check(
    '官方应用下架后平台 start 403 app_suspended',
    suspendedPlatformStart.status === 403 && suspendedPlatformStart.data.code === 'app_suspended',
    JSON.stringify(suspendedPlatformStart.data),
  );
  const suspendedPlatform = await request('/api/dev/oauth/platform/session', {
    method: 'POST',
    cookie: suspendCookie,
    json: { code: suspendCode, state: suspendState },
  });
  check(
    '官方应用下架后平台 session 403 app_suspended',
    suspendOfficial.status === 200 &&
      suspendedPlatform.status === 403 &&
      suspendedPlatform.data.code === 'app_suspended',
    JSON.stringify(suspendedPlatform.data),
  );

  // 下架后重启论坛：启动引导只能刷新回调/名称/密钥，不能把管理员的下架决定改回 active
  await stopServer();
  const restartedUp = await startServer();
  check('下架后重启服务', restartedUp);
  const appsAfterRestart = await request('/api/admin/dev/apps?per_page=60', { cookie: adminCookie });
  const officialAfterRestart =
    appsAfterRestart.status === 200
      ? (appsAfterRestart.data.items || []).find((item) => item.id === officialApp.id)
      : null;
  check(
    '重启后官方应用仍保持 suspended',
    !!officialAfterRestart &&
      officialAfterRestart.status === 'suspended' &&
      officialAfterRestart.trusted === true &&
      officialAfterRestart.client_secret_prefix === officialApp.client_secret_prefix,
    JSON.stringify(officialAfterRestart),
  );

  const resumeAfterRestart = await request(`/api/admin/dev/apps/${officialApp.id}`, {
    method: 'PATCH',
    cookie: adminCookie,
    json: { status: 'active', note: '冒烟测试恢复官方应用' },
  });
  check(
    '管理员恢复后官方应用 active',
    resumeAfterRestart.status === 200 && resumeAfterRestart.data.app.status === 'active',
    JSON.stringify(resumeAfterRestart.data),
  );
  const startAfterResume = await request('/api/dev/oauth/platform/start', {
    method: 'POST',
    cookie: ownerCookie,
    json: { next: '/dev/console.html' },
  });
  check(
    '恢复后平台 start 正常',
    startAfterResume.status === 200 && typeof startAfterResume.data.authorize_url === 'string',
    JSON.stringify(startAfterResume.data),
  );

  // ---------- 16. 删除应用 ----------
  const deleted = await request(`/api/dev/apps/${appId}`, { method: 'DELETE', cookie: ownerCookie });
  check('删除应用', deleted.status === 200 && deleted.data.ok === true, JSON.stringify(deleted.data));
  const gone = await request(`/api/dev/apps/${appId}`, { cookie: ownerCookie });
  check('删除后应用 404', gone.status === 404, `status=${gone.status}`);
}

try {
  await main();
} catch (error) {
  console.error('冒烟测试异常：', error);
  results.push({ name: '未捕获异常', ok: false, detail: String(error && error.stack) });
} finally {
  await stopServer();
  const failed = results.filter((item) => !item.ok);
  console.log('');
  console.log(`共 ${results.length} 项：通过 ${results.length - failed.length}，失败 ${failed.length}`);
  if (failed.length) {
    for (const item of failed) console.log(`  FAIL ${item.name}${item.detail ? `  <- ${item.detail}` : ''}`);
  }
  process.exitCode = failed.length ? 1 : 0;
  cleanup();
}
