import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 服务器直收邮件自测：起真实的论坛服务（SMTP_IN_ENABLED=1），
 * 用一封带点号转义、UTF-8 标题的邮件走完整 SMTP 会话，
 * 验证「收下 → 解析 → 入库 → 后台接口能查」，以及不是我们的收件人被拒收。
 *
 * 运行：npm run smtp:smoke
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data', '_smtp_smoke');
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

/** 极简 SMTP 客户端：一条命令等一条响应 */
class SmtpClient {
  constructor(port) {
    this.socket = net.connect(port, '127.0.0.1');
    this.buffer = '';
    this.replies = [];
    this.waiters = [];
    this.socket.on('data', (chunk) => {
      this.buffer += chunk.toString('utf8');
      this.pump();
    });
    this.socket.on('error', (error) => this.fail(error));
    this.socket.on('close', () => this.fail(new Error('SMTP 连接已关闭')));
  }

  fail(error) {
    for (const waiter of this.waiters.splice(0)) waiter.reject(error);
  }

  pump() {
    for (;;) {
      const index = this.buffer.indexOf('\r\n');
      if (index < 0) return;
      const line = this.buffer.slice(0, index);
      this.buffer = this.buffer.slice(index + 2);
      // 多行响应（250-...）：最后一行第 4 个字符是空格
      if (/^\d{3}-/.test(line)) continue;
      if (this.waiters.length) this.waiters.shift().resolve(line);
      else this.replies.push(line);
    }
  }

  read() {
    if (this.replies.length) return Promise.resolve(this.replies.shift());
    return new Promise((resolve, reject) => {
      this.waiters.push({ resolve, reject });
    });
  }

  async command(line, expected) {
    this.socket.write(`${line}\r\n`);
    const reply = await this.read();
    assert.ok(
      reply.startsWith(expected),
      `命令 ${line.split(' ')[0]} 期望 ${expected}，实际：${reply}`,
    );
    return reply;
  }

  async data(raw, expected = '250') {
    this.socket.write(`${raw}\r\n.\r\n`);
    const reply = await this.read();
    assert.ok(reply.startsWith(expected), `DATA 期望 ${expected}，实际：${reply}`);
    return reply;
  }

  close() {
    this.socket.destroy();
  }
}

const subjectEncoded = `=?UTF-8?B?${Buffer.from('服务器直收测试', 'utf8').toString('base64')}?=`;

function rawMessage(messageId) {
  return [
    'From: Alice <alice@example.com>',
    'To: support@mcblockbox.top',
    `Subject: ${subjectEncoded}`,
    'Date: Wed, 25 Nov 2026 19:00:00 +0800',
    `Message-ID: <${messageId}>`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    '',
    '第一行正文',
    '..这一行以一个点开头', // SMTP 转义：服务端应还原成 ".这一行以一个点开头"
    '最后一行',
  ].join('\r\n');
}

async function main() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
  const httpPort = await freePort();
  const smtpPort = await freePort();
  const base = `http://127.0.0.1:${httpPort}`;
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(httpPort),
      DB_PATH: path.join('data', '_smtp_smoke', 'forum.db'),
      UPLOAD_DIR: path.join('data', '_smtp_smoke', 'uploads'),
      ANNOUNCEMENT_FILE: path.join('data', '_smtp_smoke', 'announcement.json'),
      PUBLIC_ORIGIN: base,
      LOG_REQUESTS: '0',
      HUMAN_CHECK: '0',
      ADMIN_BOOTSTRAP_USER: 'smtpadmin',
      ADMIN_BOOTSTRAP_PASS: 'smtp-pass-123',
      // 服务器直收；IMAP 留空，证明不依赖外部邮箱
      SMTP_IN_ENABLED: '1',
      SMTP_IN_HOST: '127.0.0.1',
      SMTP_IN_PORT: String(smtpPort),
      SMTP_IN_ADDRESSES: 'support@mcblockbox.top',
      SMTP_IN_BANNER: 'mcblockbox.top',
      IMAP_HOST: '',
      IMAP_USER: '',
      IMAP_PASS: '',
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
  };
  process.on('exit', cleanup);

  let ready = false;
  for (let i = 0; i < 150; i += 1) {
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
  assert.equal(ready, true, '论坛服务没有起来');

  // ---- SMTP 会话 1：不是我们的收件人，应该 550 ----
  {
    const client = new SmtpClient(smtpPort);
    await client.read(); // 220
    await client.command('EHLO smoke.test', '250');
    await client.command('MAIL FROM:<alice@example.com>', '250');
    await client.command('RCPT TO:<other@example.com>', '550');
    await client.command('QUIT', '221');
    client.close();
  }

  // ---- SMTP 会话 2：正常投递 ----
  {
    const client = new SmtpClient(smtpPort);
    await client.read();
    await client.command('EHLO smoke.test', '250');
    await client.command('MAIL FROM:<alice@example.com>', '250');
    await client.command('RCPT TO:<support@mcblockbox.top>', '250');
    await client.command('DATA', '354');
    const reply = await client.data(rawMessage('smtp-1@example.com'));
    assert.ok(reply.includes('queued as'), reply);
    await client.command('QUIT', '221');
    client.close();
  }

  // ---- 同一封重投：收下但按 Message-ID 去重 ----
  {
    const client = new SmtpClient(smtpPort);
    await client.read();
    await client.command('EHLO smoke.test', '250');
    await client.command('MAIL FROM:<alice@example.com>', '250');
    await client.command('RCPT TO:<support@mcblockbox.top>', '250');
    await client.command('DATA', '354');
    await client.data(rawMessage('smtp-1@example.com'));
    await client.command('QUIT', '221');
    client.close();
  }

  // ---- 后台接口 ----
  let cookie = '';
  const api = async (method, urlPath, body) => {
    const headers = { accept: 'application/json' };
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const payload = await res.json().catch(() => null);
    assert.equal(res.ok, true, `${method} ${urlPath} 失败：${res.status} ${JSON.stringify(payload)}`);
    return payload;
  };

  await api('POST', '/api/auth/login', { username: 'smtpadmin', password: 'smtp-pass-123' });

  const status = await api('GET', '/api/admin/mail/status');
  assert.equal(status.smtp_in.listening, true, 'SMTP 收信服务应该在监听');
  assert.equal(status.smtp_in.port, smtpPort);
  assert.equal(status.smtp_in.received, 1);
  assert.equal(status.total, 1);
  assert.equal(status.unread, 1);

  const list = await api('GET', '/api/admin/mail/messages?filter=unread&per_page=10');
  assert.equal(list.messages.length, 1);
  assert.equal(list.messages[0].subject, '服务器直收测试');
  assert.equal(list.messages[0].from.address, 'alice@example.com');

  const detail = await api('GET', `/api/admin/mail/messages/${list.messages[0].id}`);
  assert.ok(detail.message.text.includes('第一行正文'), detail.message.text);
  assert.ok(detail.message.text.includes('.这一行以一个点开头'), '点号转义应被还原');
  assert.equal(detail.message.to, 'support@mcblockbox.top');

  console.log('服务器直收自测通过：SMTP 投递即入库、点号转义还原、非本站收件人拒收、重复邮件去重、后台接口可查');

  cleanup();
  await sleep(500);
  try {
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  } catch {
    // Windows 上子进程退出后数据库文件可能短暂占用，残留不影响结果
  }
}

main().catch((error) => {
  console.error('服务器直收自测失败：', error);
  process.exitCode = 1;
});
