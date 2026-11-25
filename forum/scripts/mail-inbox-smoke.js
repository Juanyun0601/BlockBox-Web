import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 邮件收件自测：起一个假的 IMAP 服务器，喂两封不同格式的邮件，
 * 验证「收下来 → 解析 → 入库 → 去重 → 增量收新信」这条链路。
 *
 * 运行：npm run mail:smoke
 */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data', '_mail_smoke');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 挑一个空闲端口给子进程里的论坛服务用 */
function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const encodeSubject = (text) => `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`;

const greetingText = '你好，这是第一封测试邮件。这是第二行。';

/** 第一封：multipart/alternative，UTF-8 base64 正文 + quoted-printable HTML */
function messageOne() {
  return Buffer.from(
    [
      'From: =?UTF-8?B?' + Buffer.from('张三', 'utf8').toString('base64') + '?= <zhangsan@example.com>',
      'To: support@mcblockbox.top',
      `Subject: ${encodeSubject('测试邮件一')}`,
      'Date: Wed, 25 Nov 2026 10:00:00 +0800',
      'Message-ID: <msg-1@example.com>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/alternative; boundary="b1"',
      '',
      '--b1',
      'Content-Type: text/plain; charset=UTF-8',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(greetingText, 'utf8').toString('base64'),
      '--b1',
      'Content-Type: text/html; charset=UTF-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      '<p>=E4=BD=A0=E5=A5=BD</p>',
      '--b1--',
      '',
    ].join('\r\n'),
    'utf8',
  );
}

/** 第二封：multipart/mixed，GBK 正文 + 附件 */
function messageTwo() {
  // GBK 编码的「正文测试」：Node 的 TextDecoder 认得 gb18030，不需要额外依赖
  const gbkBody = Buffer.from([0xd5, 0xfd, 0xce, 0xc4, 0xb2, 0xe2, 0xca, 0xd4]);
  return Buffer.from(
    [
      'From: "Alice" <alice@example.com>',
      'To: support@mcblockbox.top',
      `Subject: ${encodeSubject('附件测试')}`,
      'Date: Wed, 25 Nov 2026 11:00:00 +0800',
      'Message-ID: <msg-2@example.com>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="mix"',
      '',
      '--mix',
      'Content-Type: text/plain; charset=gbk',
      'Content-Transfer-Encoding: base64',
      '',
      gbkBody.toString('base64'),
      '--mix',
      'Content-Type: application/octet-stream; name="log.txt"',
      'Content-Disposition: attachment; filename="log.txt"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('Hello', 'utf8').toString('base64'),
      '--mix--',
      '',
    ].join('\r\n'),
    'utf8',
  );
}

/** 增量收取用的第三封 */
function messageThree() {
  return Buffer.from(
    [
      'From: Bob <bob@example.com>',
      'To: support@mcblockbox.top',
      `Subject: ${encodeSubject('第三封')}`,
      'Date: Wed, 25 Nov 2026 12:00:00 +0800',
      'Message-ID: <msg-3@example.com>',
      'Content-Type: text/plain; charset=UTF-8',
      '',
      '新来的一封信',
    ].join('\r\n'),
    'utf8',
  );
}

/** HTTP 层测试用的第四封 */
function messageFour() {
  return Buffer.from(
    [
      'From: Carol <carol@example.com>',
      'To: support@mcblockbox.top',
      `Subject: ${encodeSubject('第四封')}`,
      'Date: Wed, 25 Nov 2026 13:00:00 +0800',
      'Message-ID: <msg-4@example.com>',
      'Content-Type: text/plain; charset=UTF-8',
      '',
      '从后台点「立即收信」收下来的',
    ].join('\r\n'),
    'utf8',
  );
}

/** 极简 IMAP 服务器：只实现收信会用到的命令 */
function startFakeServer(messages) {
  const server = net.createServer((socket) => {
    let buffer = '';
    let tagSeq = 0;
    socket.write('* OK fake IMAP ready\r\n');

    const nextTag = () => `S${String((tagSeq += 1)).padStart(4, '0')}`;

    const onData = (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        const index = buffer.indexOf('\r\n');
        if (index < 0) return;
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const tag = (line.match(/^(\S+)\s/) || [])[1] || nextTag();
        const rest = line.slice(tag.length + 1);

        if (/^CAPABILITY$/i.test(rest)) {
          socket.write(`* CAPABILITY IMAP4rev1 ID\r\n${tag} OK CAPABILITY completed\r\n`);
        } else if (/^LOGIN\b/i.test(rest)) {
          socket.write(`${tag} OK LOGIN completed\r\n`);
        } else if (/^ID\b/i.test(rest)) {
          socket.write(`* ID NIL\r\n${tag} OK ID completed\r\n`);
        } else if (/^SELECT\b/i.test(rest)) {
          socket.write(`* ${messages.size} EXISTS\r\n* OK [UIDVALIDITY 1] UIDs valid\r\n${tag} OK [READ-WRITE] SELECT completed\r\n`);
        } else if (/^UID SEARCH ALL$/i.test(rest)) {
          const uids = [...messages.keys()].sort((a, b) => a - b);
          socket.write(`* SEARCH ${uids.join(' ')}\r\n${tag} OK SEARCH completed\r\n`);
        } else if (/^UID FETCH (\d+)/i.test(rest)) {
          const uid = Number(rest.match(/^UID FETCH (\d+)/i)[1]);
          const raw = messages.get(uid);
          if (!raw) {
            socket.write(`${tag} OK FETCH completed\r\n`);
            continue;
          }
          socket.write(`* 1 FETCH (UID ${uid} BODY[] {${raw.length}}\r\n`);
          socket.write(raw);
          socket.write(')\r\n');
          socket.write(`${tag} OK FETCH completed\r\n`);
        } else if (/^UID STORE\b/i.test(rest)) {
          socket.write(`${tag} OK STORE completed\r\n`);
        } else if (/^LOGOUT$/i.test(rest)) {
          socket.write(`* BYE logging out\r\n${tag} OK LOGOUT completed\r\n`);
          socket.end();
        } else {
          socket.write(`${tag} BAD unsupported\r\n`);
        }
      }
    };
    socket.on('data', onData);
    socket.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

async function main() {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });

  const messages = new Map();
  messages.set(1, messageOne());
  messages.set(2, messageTwo());
  const server = await startFakeServer(messages);
  const port = server.address().port;

  process.env.DB_PATH = path.join('data', '_mail_smoke', 'forum.db');
  process.env.UPLOAD_DIR = path.join('data', '_mail_smoke', 'uploads');
  process.env.IMAP_HOST = '127.0.0.1';
  process.env.IMAP_PORT = String(port);
  process.env.IMAP_SECURE = '0';
  process.env.IMAP_USER = 'support@test.local';
  process.env.IMAP_PASS = 'secret';
  process.env.IMAP_MAILBOX = 'INBOX';
  process.env.MAIL_INBOX_ADDRESS = 'support@mcblockbox.top';
  process.env.MAIL_INBOX_BACKFILL = '2';
  process.env.MAIL_INBOX_MAX_PER_POLL = '10';

  const { fetchMailbox, mailInboxStatus } = await import('../server/lib/mail-inbox.js');
  const { db } = await import('../server/db.js');
  let passed = false;
  let httpChild = null;

  try {
    // 第一轮：把两封历史邮件回捞进来
    const first = await fetchMailbox();
    assert.equal(first.ok, true, `首轮收信失败：${first.error || ''}`);
    assert.equal(first.fetched, 2);
    assert.equal(first.stored, 2);
    assert.equal(first.last_uid, 2);

    const rows = db
      .prepare('SELECT * FROM mail_messages ORDER BY uid ASC')
      .all();
    assert.equal(rows.length, 2);

    assert.equal(rows[0].subject, '测试邮件一');
    assert.equal(rows[0].from_name, '张三');
    assert.equal(rows[0].from_addr, 'zhangsan@example.com');
    assert.ok(rows[0].body_text.includes('你好，这是第一封测试邮件。'), rows[0].body_text);
    assert.ok(rows[0].body_html.includes('你好'));

    assert.equal(rows[1].subject, '附件测试');
    assert.equal(rows[1].from_name, 'Alice');
    assert.equal(rows[1].body_text, '正文测试');
    const attachments = JSON.parse(rows[1].attachments);
    assert.equal(attachments.length, 1);
    assert.equal(attachments[0].name, 'log.txt');
    assert.equal(attachments[0].size, 5);

    // 第二轮：没有新邮件，不该重复入库
    const second = await fetchMailbox();
    assert.equal(second.ok, true);
    assert.equal(second.fetched, 0);
    assert.equal(second.stored, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM mail_messages').get().n, 2);

    // 第三封到达：只收新的这一封
    messages.set(3, messageThree());
    const third = await fetchMailbox();
    assert.equal(third.ok, true);
    assert.equal(third.fetched, 1);
    assert.equal(third.stored, 1);
    assert.equal(third.last_uid, 3);

    const latest = db.prepare('SELECT * FROM mail_messages WHERE uid = 3').get();
    assert.equal(latest.subject, '第三封');
    assert.equal(latest.body_text.trim(), '新来的一封信');

    const status = mailInboxStatus();
    assert.equal(status.total, 3);
    assert.equal(status.unread, 3);
    assert.equal(status.configured, true);
    assert.equal(status.last_uid, 3);
    assert.equal(status.last_error, '');

    // ---- 第二段：起真实的论坛服务，走 HTTP 后台接口 ----
    db.close();
    const httpPort = await freePort();
    const base = `http://127.0.0.1:${httpPort}`;
    httpChild = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
      cwd: ROOT,
      env: {
        ...process.env,
        HOST: '127.0.0.1',
        PORT: String(httpPort),
        DB_PATH: path.join('data', '_mail_smoke', 'forum.db'),
        UPLOAD_DIR: path.join('data', '_mail_smoke', 'uploads'),
        ANNOUNCEMENT_FILE: path.join('data', '_mail_smoke', 'announcement.json'),
        PUBLIC_ORIGIN: base,
        LOG_REQUESTS: '0',
        HUMAN_CHECK: '0',
        ADMIN_BOOTSTRAP_USER: 'smokeadmin',
        ADMIN_BOOTSTRAP_PASS: 'smoke-pass-123',
        // 别让后台定时收信和下面的手动收信抢同一封：首轮只跑一次，间隔拉长
        MAIL_INBOX_POLL_SECONDS: '3600',
      },
      stdio: ['ignore', 'ignore', 'ignore'],
    });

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
    assert.equal(ready, true, '30 秒内没有响应 /api/health');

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

    const login = await api('POST', '/api/auth/login', {
      username: 'smokeadmin',
      password: 'smoke-pass-123',
    });
    assert.equal(login.user.role, 'admin');

    let statusPayload = await api('GET', '/api/admin/mail/status');
    assert.equal(statusPayload.total, 3);
    assert.equal(statusPayload.unread, 3);
    assert.equal(statusPayload.configured, true);
    assert.equal(statusPayload.address, 'support@mcblockbox.top');

    const list = await api('GET', '/api/admin/mail/messages?filter=unread&per_page=10');
    assert.equal(list.messages.length, 3);
    assert.equal(list.counts.unread, 3);
    const firstId = list.messages[0].id;

    // 打开详情：正文能拿到，并且自动变成已读
    const detail = await api('GET', `/api/admin/mail/messages/${firstId}`);
    assert.equal(detail.message.is_read, true);
    assert.ok(detail.message.text.length > 0, '详情里应该有正文');
    statusPayload = await api('GET', '/api/admin/mail/status');
    assert.equal(statusPayload.unread, 2);

    // 手动标回未读
    await api('PATCH', `/api/admin/mail/messages/${firstId}`, { read: false });
    statusPayload = await api('GET', '/api/admin/mail/status');
    assert.equal(statusPayload.unread, 3);

    // 没有新邮件时点「立即收信」：不重复入库
    const noopFetch = await api('POST', '/api/admin/mail/fetch');
    assert.equal(noopFetch.ok, true);
    assert.equal(noopFetch.stored, 0);

    // 来一封新信再点一次：能收下来（和后台 5 秒时的首轮轮询谁先收到都算）
    messages.set(4, messageFour());
    const newFetch = await api('POST', '/api/admin/mail/fetch');
    assert.equal(newFetch.ok, true);
    assert.ok([0, 1].includes(newFetch.stored));
    statusPayload = await api('GET', '/api/admin/mail/status');
    assert.equal(statusPayload.total, 4);

    const all = await api('GET', '/api/admin/mail/messages?filter=all&per_page=10');
    const fourth = all.messages.find((item) => item.subject === '第四封');
    assert.ok(fourth, '应该能查到第四封');

    // 删除后台这份副本
    await api('DELETE', `/api/admin/mail/messages/${firstId}`);
    statusPayload = await api('GET', '/api/admin/mail/status');
    assert.equal(statusPayload.total, 3);

    console.log('邮件收件自测通过：2 封历史 + 1 封增量 + HTTP 后台列表 / 详情 / 标记 / 收信 / 删除都正常');
    passed = true;
  } finally {
    server.close();
    try {
      db.close();
    } catch {
      /* ignore */
    }
    if (httpChild) {
      try {
        if (process.platform === 'win32') {
          spawn('taskkill', ['/PID', String(httpChild.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
          httpChild.kill('SIGTERM');
        }
      } catch {
        /* ignore */
      }
    }
    if (passed) {
      try {
        fs.rmSync(DATA_DIR, { recursive: true, force: true });
      } catch {
        // Windows 上子进程刚被 taskkill，数据库文件可能还被占用一会儿；残留临时目录不影响结果
      }
    }
  }
}

main().catch((error) => {
  console.error('邮件收件自测失败：', error);
  process.exitCode = 1;
});
