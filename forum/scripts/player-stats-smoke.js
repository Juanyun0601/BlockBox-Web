/**
 * 人数统计接口冒烟测试：用临时数据库和临时端口起一个论坛服务，跑完
 * 「服务器采样上报 → 15 秒去重 → 按时间桶聚合 → 房间采样上报 / 404 → 房间趋势」整条链路。
 *
 * 用法（在 方块盒子官网/forum 目录下）：
 *   node --disable-warning=ExperimentalWarning scripts/player-stats-smoke.js
 *
 * 说明：
 * - 脚本自己起服务、跑完自己关掉，默认用 3999 端口，可通过 SMOKE_PORT 覆盖；
 * - 默认数据库是 D:\BlockBox\_tmp\player_stats_smoke.db，每次运行前删掉重建，不会碰真实库；
 * - 房间数据直接写进临时库（真实接口要求房间真实存在），只影响临时库；
 * - 接口本身有 15 秒去重，脚本会真等 15.5 秒再报第二条；历史多桶聚合用临时库里的
 *   补写数据验证，避免为了造「不同时间」的样本等上几分钟。
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP_DIR = path.resolve(ROOT, '..', '..', '_tmp');
const DB_FILE = process.env.SMOKE_DB
  ? path.resolve(process.env.SMOKE_DB)
  : path.join(TMP_DIR, 'player_stats_smoke.db');
const PORT = Number(process.env.SMOKE_PORT || 3999);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  <- ${detail}`}`);
}

let serverProcess = null;
let stopped = false;
function stopServer() {
  if (stopped) return;
  stopped = true;
  const child = serverProcess;
  if (!child || !child.pid) return;
  try {
    child.kill('SIGTERM');
  } catch {
    /* ignore */
  }
  if (process.platform === 'win32') {
    // Windows 下要连子进程树一起结束，否则可能留下占端口的孤儿进程
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  }
}
process.on('exit', stopServer);

/** 删掉旧临时库，建一份带 schema 的空库，再塞一条联机房间（真实接口要求房间存在） */
function resetDatabase() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${DB_FILE}${suffix}`, { force: true });
  }
  // 上一轮留下的临时公告文件也清掉，免得旧公告被导入新库
  fs.rmSync(path.join(TMP_DIR, 'player_stats_smoke_announcement.json'), { force: true });
  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(fs.readFileSync(path.join(ROOT, 'server', 'schema.sql'), 'utf8'));
    const timestamp = Math.floor(Date.now() / 1000);
    db.prepare(
      `INSERT INTO users (username, display_name, pass_hash, role, status, created_at, last_seen_at)
       VALUES ('stats_smoke', '人数统计冒烟', 'x', 'user', 'active', ?, ?)`,
    ).run(timestamp, timestamp);
    const ownerId = Number(db.prepare("SELECT id FROM users WHERE username = 'stats_smoke'").get().id);
    const room = db.prepare(
      `INSERT INTO lobby_rooms (owner_id, title, heartbeat_at, created_at, updated_at)
       VALUES (?, '人数统计冒烟房间', ?, ?, ?)`,
    ).run(ownerId, timestamp, timestamp, timestamp);
    const roomId = Number(room.lastInsertRowid);

    // 两条早就过期的采样：第一次上报触发清理时应该把它们删掉（server 30 天 / lobby 7 天）
    const insertSample = db.prepare(
      `INSERT INTO player_stat_samples (subject, subject_key, online, max_players, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    insertSample.run('server', 'old.example.com:25565', 5, 10, timestamp - 31 * 86400);
    insertSample.run('lobby', String(roomId), 2, 0, timestamp - 8 * 86400);
    return { roomId };
  } finally {
    db.close();
  }
}

/** 直接读临时库，数一数还留着多少条超过保留期的采样（验证清理确实跑过） */
function countExpiredSamples() {
  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const timestamp = Math.floor(Date.now() / 1000);
    const count = (subject, retentionSeconds) =>
      Number(
        db
          .prepare('SELECT COUNT(*) AS n FROM player_stat_samples WHERE subject = ? AND created_at < ?')
          .get(subject, timestamp - retentionSeconds).n,
      );
    return { server: count('server', 30 * 86400), lobby: count('lobby', 7 * 86400) };
  } finally {
    db.close();
  }
}

function startServer() {
  serverProcess = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(PORT),
      DB_PATH: DB_FILE,
      UPLOAD_DIR: path.join(TMP_DIR, 'player_stats_smoke_uploads'),
      RELEASE_DIR: path.join(TMP_DIR, 'player_stats_smoke_releases'),
      // 公告 / latest.json 都落到临时目录，避免改动仓库里的官网文件
      ANNOUNCEMENT_FILE: path.join(TMP_DIR, 'player_stats_smoke_announcement.json'),
      LOG_REQUESTS: '0',
      HUMAN_CHECK: '0',
    },
    // 日志直接继承到当前控制台，起不来时能看到原因（也不用管道，避免某些环境限制）
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return serverProcess;
}

async function request(method, urlPath, body) {
  const headers = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${BASE}${urlPath}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    /* 非 JSON 响应 */
  }
  return { status: res.status, json, text };
}

/** 往临时库里补历史采样，用来验证多桶聚合与平均值四舍五入（真实接口要等 15 秒去重窗口） */
function seedHistoricalSamples(rows) {
  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    const insert = db.prepare(
      `INSERT INTO player_stat_samples (subject, subject_key, online, max_players, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    );
    for (const row of rows) {
      insert.run(row.subject, row.key, row.online, row.max, row.createdAt);
    }
  } finally {
    db.close();
  }
}

async function main() {
  const seeded = resetDatabase();
  const child = startServer();
  let exited = false;
  child.on('exit', () => {
    exited = true;
  });

  let ready = false;
  for (let i = 0; i < 100; i += 1) {
    if (exited) break;
    try {
      const res = await fetch(`${BASE}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(150);
  }
  check(
    '服务启动（临时库 + 临时端口）',
    ready,
    exited ? '服务进程已退出：端口可能被占用，可用 SMOKE_PORT 换一个' : '15 秒内没有响应 /api/health',
  );
  if (!ready) return;

  // ── 服务器人数：两条采样 + 15 秒去重 ──
  const first = await request('POST', '/api/player-stats/server', {
    address: 'minecraft://MC.Example.COM',
    online: 12,
    max: 20,
  });
  check(
    '第一次上报入库（地址带 protocol / 大小写也能识别）',
    first.status === 200 && first.json?.ok === true && first.json?.stored === true,
    first.text,
  );

  const expired = countExpiredSamples();
  check(
    '保留期清理：写采样时清掉 30 天前的服务器采样和 7 天前的房间采样',
    expired.server === 0 && expired.lobby === 0,
    JSON.stringify(expired),
  );

  // 同 key 15 秒内重复上报不落库，所以第二条要等过窗口
  await sleep(15500);
  const second = await request('POST', '/api/player-stats/server', {
    address: ' mc.example.com ',
    online: 17,
    max: 20,
  });
  check('15 秒后再报同一地址入库（第二条采样）', second.status === 200 && second.json?.stored === true, second.text);

  const duplicate = await request('POST', '/api/player-stats/server', {
    address: 'mc.example.com:25565',
    online: 25,
    max: 20,
  });
  check('15 秒内重复上报被去重（stored:false）', duplicate.status === 200 && duplicate.json?.stored === false, duplicate.text);

  const invalid = await request('POST', '/api/player-stats/server', { address: 'http://bad address', online: 1, max: 2 });
  check('非法地址返回 400', invalid.status === 400, invalid.text);

  // ── 服务器人数：按桶聚合 ──
  const serverStats = await request(
    'GET',
    `/api/player-stats/server?address=${encodeURIComponent('MC.EXAMPLE.COM')}&hours=1&bucket=60`,
  );
  const stats = serverStats.json || {};
  const points = Array.isArray(stats.points) ? stats.points : [];
  const samplesInPoints = points.reduce((sum, point) => sum + point.samples, 0);
  check('GET 服务器统计成功', serverStats.status === 200 && stats.subject === 'server', serverStats.text);
  check(
    '统计 key / hours / bucket 正确',
    stats.key === 'mc.example.com:25565' && stats.hours === 1 && stats.bucket === 60,
    JSON.stringify({ key: stats.key, hours: stats.hours, bucket: stats.bucket }),
  );
  check(
    '两条采样都进了聚合（total=2、samples 合计 2）',
    stats.total === 2 && samplesInPoints === 2,
    JSON.stringify({ total: stats.total, points }),
  );
  check(
    '桶起点是 bucket 整数倍、只回有样本的桶、max 取桶内最大',
    points.length >= 1 &&
      points.length <= 2 &&
      points.every((point) => point.t % 60 === 0 && point.samples >= 1 && point.max === 20),
    JSON.stringify(points),
  );
  check(
    '桶内 online 是平均值四舍五入',
    points.every((point) => Number.isInteger(point.online) && point.online >= 12 && point.online <= 17),
    JSON.stringify(points.map((point) => point.online)),
  );
  check(
    'latest 是最新一条原始采样',
    stats.latest?.online === 17 &&
      stats.latest?.max === 20 &&
      Math.abs(Number(stats.latest?.t) - Math.floor(Date.now() / 1000)) <= 15,
    JSON.stringify(stats.latest),
  );

  // online 超过 max 时要压到 max
  const clampedPost = await request('POST', '/api/player-stats/server', {
    address: 'clamp.example.com',
    online: 99,
    max: 8,
  });
  check('online 超过 max 时上报成功', clampedPost.json?.stored === true, clampedPost.text);
  const clampedStats = await request('GET', '/api/player-stats/server?address=clamp.example.com&hours=1');
  check('统计里 online 被压到 max（8）', clampedStats.json?.latest?.online === 8, clampedStats.text);

  // hours / bucket 越界要钳制：999 → 168，5 → 60
  const clampedWindow = await request('GET', '/api/player-stats/server?address=clamp.example.com&hours=999&bucket=5');
  check(
    'hours / bucket 越界被钳制（168 / 60）',
    clampedWindow.json?.hours === 168 && clampedWindow.json?.bucket === 60,
    clampedWindow.text,
  );

  const badGet = await request('GET', `/api/player-stats/server?address=${encodeURIComponent('http://bad')}`);
  check('GET 非法地址返回 400', badGet.status === 400, badGet.text);

  // 多桶聚合：补三条历史采样（两个桶），验证平均值四舍五入与桶内最大
  const fixtureKey = 'bucket.example.com:25565';
  const bucketStart = Math.floor(Date.now() / 1000 / 900) * 900 - 1800;
  seedHistoricalSamples([
    { subject: 'server', key: fixtureKey, online: 10, max: 30, createdAt: bucketStart + 10 },
    { subject: 'server', key: fixtureKey, online: 21, max: 50, createdAt: bucketStart + 120 },
    { subject: 'server', key: fixtureKey, online: 40, max: 45, createdAt: bucketStart + 930 },
  ]);
  const fixtureStats = await request(
    'GET',
    `/api/player-stats/server?address=bucket.example.com&hours=2&bucket=900`,
  );
  const fixturePoints = fixtureStats.json?.points || [];
  check(
    '跨桶聚合：两个有样本的桶，t/online/max/samples 正确',
    fixturePoints.length === 2 &&
      fixturePoints[0].t === bucketStart &&
      fixturePoints[0].samples === 2 &&
      fixturePoints[0].online === 16 &&
      fixturePoints[0].max === 50 &&
      fixturePoints[1].online === 40 &&
      fixturePoints[1].max === 45 &&
      fixtureStats.json?.total === 3,
    fixtureStats.text,
  );

  // ── 房间人数：上报 / 去重 / 404 / 趋势 ──
  const lobbyPost = await request('POST', '/api/player-stats/lobby', { room_id: seeded.roomId, players: 3 });
  check('房间采样入库', lobbyPost.status === 200 && lobbyPost.json?.stored === true, lobbyPost.text);

  const lobbyDuplicate = await request('POST', '/api/player-stats/lobby', { room_id: seeded.roomId, players: 5 });
  check('房间 15 秒内重复上报被去重', lobbyDuplicate.json?.stored === false, lobbyDuplicate.text);

  const lobbyStats = await request('GET', `/api/player-stats/lobby?room_id=${seeded.roomId}`);
  const lobbyBody = lobbyStats.json || {};
  check(
    'GET 房间统计成功（缺省 hours=6、bucket=300）',
    lobbyStats.status === 200 &&
      lobbyBody.subject === 'lobby' &&
      lobbyBody.key === String(seeded.roomId) &&
      lobbyBody.hours === 6 &&
      lobbyBody.bucket === 300,
    lobbyStats.text,
  );
  check(
    '房间趋势 latest / total 正确',
    lobbyBody.latest?.online === 3 && lobbyBody.latest?.max === 0 && lobbyBody.total === 1,
    JSON.stringify({ latest: lobbyBody.latest, total: lobbyBody.total }),
  );

  const lobbyMissing = await request('POST', '/api/player-stats/lobby', { room_id: 999999, players: 1 });
  check('不存在的房间返回 404', lobbyMissing.status === 404, lobbyMissing.text);

  const lobbyTooMany = await request('POST', '/api/player-stats/lobby', { room_id: seeded.roomId, players: 99 });
  check('房间人数超过 64 返回 400', lobbyTooMany.status === 400, lobbyTooMany.text);
}

function finish() {
  const failed = results.filter((item) => !item.ok).length;
  console.log('');
  console.log(`人数统计冒烟：${results.length - failed}/${results.length} 项通过${failed ? '，存在失败项' : ''}`);
  console.log(`临时数据库：${DB_FILE}`);
  stopServer();
  setTimeout(() => process.exit(failed ? 1 : 0), 300);
}

main()
  .catch((error) => {
    console.error('冒烟脚本执行出错：', error);
    check('冒烟脚本执行', false, error?.stack || String(error));
  })
  .finally(finish);
