/**
 * 免登录客服冒烟测试：不登录的访客能直接给官方客服发消息，后台能看到并回复，
 * 回复下一轮就被访客收到；顺便校验口令失效和空消息等边界。
 * 用法：npm run support:smoke
 */
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-support-guest-'));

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

async function main() {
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
      PUBLIC_ORIGIN: 'https://forum.example.com',
      LOG_REQUESTS: '0',
      SESSION_DAYS: '1',
      REGISTER_EMAIL_REQUIRED: '0',
      HUMAN_CHECK: '0',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });

  const cleanup = () => {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };
  process.on('exit', cleanup);

  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(200);
  }
  check('服务启动', ready, '10 秒内没有响应 /api/health');
  if (!ready) return;

  /** 每个请求单独带 Cookie（访客和后台各用各的登录态） */
  async function call(method, urlPath, body, cookie = '') {
    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    const json = await res.json().catch(() => null);
    return {
      status: res.status,
      json,
      cookie: setCookie ? setCookie.split(';')[0] : '',
    };
  }

  // ── 访客：不登录直接开会话、发消息 ──
  const session = await call('POST', '/api/support/guest/session', {});
  const token = session.json?.token || '';
  check(
    '访客不用登录就能开会话',
    session.status === 200 && token.length >= 20 && session.json?.support?.official === true,
    JSON.stringify(session.json),
  );
  check('客服卡片是官方账号', session.json?.support?.display_name === '方块盒子官方客服', JSON.stringify(session.json?.support));

  const again = await call('POST', '/api/support/guest/session', { token });
  check('带上口令能找回同一段会话', again.status === 200 && again.json?.token === token, JSON.stringify(again.json));

  const first = await call('POST', '/api/support/guest/messages', { token, body: '启动器登录不了，怎么处理？' });
  check('访客不登录就能发消息', first.status === 200 && first.json?.message?.mine === true, JSON.stringify(first.json));
  const guestMessageId = first.json?.message?.id || 0;

  const selfPoll = await call('POST', '/api/support/guest/poll', { token, after_id: 0 });
  check(
    '访客能拉回自己的消息',
    selfPoll.status === 200 && selfPoll.json?.messages?.length === 1 && selfPoll.json.messages[0].mine === true,
    JSON.stringify(selfPoll.json),
  );

  const badToken = await call('POST', '/api/support/guest/poll', { token: 'not-a-real-token' });
  check('无效口令被拒绝', badToken.status === 401, `${badToken.status} ${JSON.stringify(badToken.json)}`);

  const empty = await call('POST', '/api/support/guest/messages', { token, body: '   ' });
  check('空消息被拒绝', empty.status === 400, `${empty.status} ${JSON.stringify(empty.json)}`);

  // ── 管理员：注册第一个账号（自动是管理员）→ 后台看到访客提问并回复 ──
  const registered = await call('POST', '/api/auth/register', {
    username: 'supportsmoke',
    password: 'Passw0rd!',
    email: '',
  });
  check('注册后台管理员', registered.status === 200, JSON.stringify(registered.json));
  const adminCookie = registered.cookie;

  const overview = await call('GET', '/api/admin/support/overview', undefined, adminCookie);
  const guestRow = (overview.json?.guests || []).find((item) => item.guest?.id > 0);
  check(
    '后台列表能看到未登录访客的提问',
    overview.status === 200 &&
      guestRow &&
      guestRow.unread === 1 &&
      guestRow.last_message?.body === '启动器登录不了，怎么处理？' &&
      guestRow.last_message?.mine === false,
    JSON.stringify(overview.json),
  );
  check('后台未读总数把访客算进去', overview.json?.unread_total === 1, `unread_total=${overview.json?.unread_total}`);

  const guestId = guestRow?.guest?.id || 0;
  const opened = await call('GET', `/api/admin/support/guests/${guestId}`, undefined, adminCookie);
  check(
    '后台能打开访客会话',
    opened.status === 200 &&
      opened.json?.guest?.display_name === `未登录访客 #${guestId}` &&
      opened.json?.messages?.length === 1 &&
      opened.json.messages[0].mine === false,
    JSON.stringify(opened.json),
  );

  const readOverview = await call('GET', '/api/admin/support/overview', undefined, adminCookie);
  check('打开会话后访客提问标为已读', readOverview.json?.unread_total === 0, `unread_total=${readOverview.json?.unread_total}`);

  const reply = await call('POST', `/api/admin/support/guests/${guestId}`, { body: '您好，请先把启动器更新到最新版。' }, adminCookie);
  check('后台以客服身份回复访客', reply.status === 200 && reply.json?.message?.mine === true, JSON.stringify(reply.json));

  const guestPoll = await call('POST', '/api/support/guest/poll', { token, after_id: guestMessageId });
  check(
    '访客下一轮轮询就收到客服回复',
    guestPoll.status === 200 &&
      guestPoll.json?.messages?.length === 1 &&
      guestPoll.json.messages[0].mine === false &&
      guestPoll.json.messages[0].body === '您好，请先把启动器更新到最新版。' &&
      guestPoll.json.messages[0].read_at > 0,
    JSON.stringify(guestPoll.json),
  );

  const noAdmin = await call('GET', '/api/admin/support/overview');
  check('后台接口仍然要求管理员登录', noAdmin.status === 401, `${noAdmin.status} ${JSON.stringify(noAdmin.json)}`);

  const failed = results.filter((item) => !item.ok);
  console.log(`\n${results.length - failed.length}/${results.length} 通过`);
  if (failed.length > 0) process.exitCode = 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    setTimeout(() => process.exit(process.exitCode || 0), 200);
  });
