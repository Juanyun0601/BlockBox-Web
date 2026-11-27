/**
 * 网页端投影预览接口冒烟：临时数据库起一个服务，走「注册 → 传投影 → 发投影帖」，
 * 再验证预览接口返回真实文件地址、且不会把下载数刷上去（下载接口才计数）。
 *
 * 用法：node scripts/projection-preview-smoke.js
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-preview-'));
const results = [];

function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  <- ${detail}`}`);
}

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

/** 造一份最小的合法 .litematic（5×3×5 的小屋），上传接口只校验文件头 */
function makeLitematic() {
  const tag = (type, name) => {
    const buf = Buffer.from(name, 'utf8');
    const head = Buffer.alloc(3 + buf.length);
    head.writeUInt8(type, 0);
    head.writeUInt16BE(buf.length, 1);
    buf.copy(head, 3);
    return head;
  };
  const intP = (v) => {
    const b = Buffer.alloc(4);
    b.writeInt32BE(v, 0);
    return b;
  };
  const strP = (s) => {
    const b = Buffer.from(s, 'utf8');
    const len = Buffer.alloc(2);
    len.writeUInt16BE(b.length, 0);
    return Buffer.concat([len, b]);
  };
  const compound = (entries) => Buffer.concat([...entries.flatMap(([t, n, p]) => [tag(t, n), p]), Buffer.from([0])]);
  const palette = ['minecraft:air', 'minecraft:stone'];
  const cells = 5 * 3 * 5;
  const bits = 2;
  const longs = Math.ceil((cells * bits) / 64);
  const words = Buffer.alloc(longs * 8);
  for (let i = 0; i < cells; i += 1) {
    const value = i % 7 === 0 ? 1 : 0;
    const start = i * bits;
    const word = Math.floor(start / 64);
    const offset = start % 64;
    words[word * 8 + 7 - Math.floor(offset / 8)] |= (value << (offset % 8)) & 0xff;
  }
  const longLength = Buffer.alloc(4);
  longLength.writeInt32BE(longs, 0);
  const region = compound([
    [3, 'Position', compound([[3, 'x', intP(0)], [3, 'y', intP(0)], [3, 'z', intP(0)]])],
    [3, 'Size', compound([[3, 'x', intP(5)], [3, 'y', intP(3)], [3, 'z', intP(5)]])],
    [9, 'BlockStatePalette', Buffer.concat([Buffer.from([10]), intP(2), ...palette.map((name) => compound([[8, 'Name', strP(name)]]))])],
    [12, 'BlockStates', Buffer.concat([longLength, words])],
  ]);
  const nbt = Buffer.concat([
    tag(10, ''),
    compound([
      [3, 'MinecraftDataVersion', intP(3955)],
      [3, 'Version', intP(6)],
      [10, 'Regions', compound([[10, 'main', region]])],
    ]),
  ]);
  return zlib.gzipSync(nbt);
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
      PUBLIC_ORIGIN: base,
      LOG_REQUESTS: '0',
      SESSION_DAYS: '1',
      // 这一条只测投影预览接口，注册和人机验证都关掉，免得依赖假 SMTP
      HUMAN_CHECK: '0',
      REGISTER_EMAIL_REQUIRED: '0',
      REGISTER_OPEN: '1',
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
  check('服务启动', ready, '30 秒内没有响应 /api/health');
  if (!ready) {
    cleanup();
    process.exit(1);
  }

  let cookie = '';
  async function request(method, urlPath, body, extraHeaders = {}) {
    const headers = { accept: 'application/json', ...extraHeaders };
    if (cookie) headers.cookie = cookie;
    let payload;
    if (body !== undefined) {
      if (Buffer.isBuffer(body)) payload = body;
      else {
        headers['content-type'] = 'application/json';
        payload = JSON.stringify(body);
      }
    }
    const res = await fetch(`${base}${urlPath}`, { method, headers, body: payload });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON */
    }
    return { status: res.status, json, text };
  }

  // ── 注册 ──
  const registered = await request('POST', '/api/auth/register', {
    username: 'previewtester',
    password: 'Preview-Test-2026',
  });
  check('注册成功', registered.status === 200 && !!registered.json?.user, registered.text);

  // 发帖前要过入站答题：直接按满分提交（接口只认分数）
  const quiz = await request('POST', '/api/quiz/complete', { score: 100 });
  check('入站答题通过', quiz.status === 200 && quiz.json?.quiz_passed === true, quiz.text);

  // ── 传投影 ──
  const schematic = makeLitematic();
  const uploaded = await request('POST', '/api/upload/schematic', schematic, {
    'content-type': 'application/octet-stream',
    'x-file-name': encodeURIComponent('测试小屋.litematic'),
  });
  check('投影上传成功', uploaded.status === 200 && uploaded.json?.upload_id > 0, uploaded.text);
  const uploadId = uploaded.json?.upload_id;

  // ── 发投影帖 ──
  const thread = await request('POST', '/api/threads', {
    board: 'schematic-share',
    title: '冒烟测试的投影帖',
    content: '这条帖子用来验证网页端投影预览接口。',
    schematic_uploads: [{ upload_id: uploadId, label: '主世界版' }],
  });
  check('投影帖发布成功', thread.status === 200 && thread.json?.id > 0, thread.text);
  const threadId = thread.json?.id;
  if (!threadId) {
    cleanup();
    process.exit(1);
  }

  const detailBefore = await request('GET', `/api/threads/${threadId}`);
  const downloadsBefore = detailBefore.json?.thread?.schematic?.downloads || 0;

  // ── 预览接口 ──
  const preview = await request('GET', `/api/threads/${threadId}/schematic/preview?file=0`);
  check('预览接口返回 200', preview.status === 200, preview.text);
  check(
    '预览接口给了可下载地址',
    typeof preview.json?.url === 'string' && preview.json.url.includes('/uploads/'),
    preview.text,
  );
  check('预览接口带文件大小', preview.json?.size === schematic.length, `${preview.json?.size} vs ${schematic.length}`);
  check('预览接口带文件名', preview.json?.filename === '测试小屋.litematic', preview.json?.filename);
  check('预览接口带版本名', preview.json?.label === '主世界版', preview.json?.label);

  const detailAfter = await request('GET', `/api/threads/${threadId}`);
  const downloadsAfterPreview = detailAfter.json?.thread?.schematic?.downloads || 0;
  check('预览不增加下载数', downloadsAfterPreview === downloadsBefore, `${downloadsBefore} → ${downloadsAfterPreview}`);

  // 文件本身能下下来（走静态托管），内容一致
  if (preview.json?.url) {
    const fileRes = await fetch(`${base}${new URL(preview.json.url).pathname}`);
    const body = Buffer.from(await fileRes.arrayBuffer());
    check('预览地址能取到文件', fileRes.ok && body.length === schematic.length, `${fileRes.status} ${body.length}`);
    check('取到的内容和上传的一致', body.equals(schematic));
  }

  // ── 下载接口仍然计数 ──
  const download = await request('GET', `/api/threads/${threadId}/schematic/download?file=0`);
  check('下载接口返回 200', download.status === 200, download.text);
  const detailAfterDownload = await request('GET', `/api/threads/${threadId}`);
  const downloadsAfterDownload = detailAfterDownload.json?.thread?.schematic?.downloads || 0;
  check('下载会累加下载数', downloadsAfterDownload === downloadsBefore + 1, `${downloadsBefore} → ${downloadsAfterDownload}`);

  // ── 不存在 / 非法参数 ──
  const missing = await request('GET', '/api/threads/99999/schematic/preview');
  check('帖子不存在时 404', missing.status === 404, missing.text);
  const badFile = await request('GET', `/api/threads/${threadId}/schematic/preview?file=abc`);
  check('非法版本参数被拒', badFile.status === 400, badFile.text);

  const failed = results.filter((item) => !item.ok);
  console.log(failed.length ? `\n✗ ${failed.length} 项失败` : '\n✓ 全部通过');
  cleanup();
  process.exit(failed.length ? 1 : 0);
}

main().catch((error) => {
  console.error('失败：', error);
  process.exit(1);
});
