/**
 * 游玩时长接口冒烟测试：用临时数据库和临时端口起一个论坛服务，跑完
 * 「未登录 401 → 上报 5 条会话 → 重复上报去重 → 非法条目跳过 → 汇总数字正确 → 两个账号数据隔离」
 * 整条链路。
 *
 * 用法（在 方块盒子官网/forum 目录下）：
 *   node --disable-warning=ExperimentalWarning scripts/playtime-smoke.js
 *
 * 说明：
 * - 脚本自己起服务、跑完自己关掉，默认用 3998 端口，可通过 SMOKE_PORT 覆盖；
 * - 默认数据库是 D:\BlockBox\_tmp\playtime_smoke.db，每次运行前删掉重建，不会碰真实库；
 * - 两个测试账号和登录会话直接写进临时库（等价于已登录用户发请求），只影响临时库；
 * - 会话日期用固定的 2025 / 2026 年，不受运行当天影响，年度统计断言因此可以写死。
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
  : path.join(TMP_DIR, 'playtime_smoke.db');
const PORT = Number(process.env.SMOKE_PORT || 3998);
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const TOKEN_A = 'playtime-smoke-token-a';
const TOKEN_B = 'playtime-smoke-token-b';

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
    // Windows 下要连子进程树一起结束，否则可能留下占口的孤儿进程
    try {
      spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } catch {
      /* ignore */
    }
  }
}
process.on('exit', stopServer);

/** 日期 → 0=周一 … 6=周日（和客户端上报的 dow 口径一致） */
function weekdayOf(day) {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** 日期当天正午的秒级时间戳：day 校验只看到「天」，start_at 随便取当天的合理时刻 */
function noonOf(day) {
  return Math.floor(new Date(`${day}T12:00:00Z`).getTime() / 1000);
}

/** 一条上报会话（dow 按 day 自动算好，省得手写错星期） */
function sessionOf(id, day, seconds, extra = {}) {
  return {
    id,
    day,
    start_at: noonOf(day),
    seconds,
    instance: extra.instance || '',
    version: extra.version || '',
    save: extra.save || '',
    hour: extra.hour === undefined ? 0 : extra.hour,
    dow: weekdayOf(day),
  };
}

/** 汇总用的固定数据：5 条会话，跨 2025 / 2026 两个年份、两个实例 */
const SESSIONS_A = [
  sessionOf('a-1', '2026-03-01', 3600, { instance: '1.21.9-Fabric', version: '1.21.9', save: '新世界', hour: 20 }),
  sessionOf('a-2', '2026-03-01', 1800, { instance: '1.21.9-Fabric', version: '1.21.9', hour: 21 }),
  sessionOf('a-3', '2026-07-01', 14400, { instance: '1.20.1-Forge', version: '1.20.1', save: '红石工厂', hour: 9 }),
  sessionOf('a-4', '2026-11-20', 600, { instance: '1.20.1-Forge', version: '1.20.1', hour: 19 }),
  sessionOf('a-5', '2025-12-31', 7200, { instance: '1.18.2-Vanilla', version: '1.18.2', hour: 23 }),
];

/** 删掉旧临时库，建一份带 schema 的空库，塞两个账号（含登录会话）以及成就 / 勋章各两条 */
function resetDatabase() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${DB_FILE}${suffix}`, { force: true });
  }
  // 上一轮留下的临时公告文件也清掉，免得旧公告被导入新库
  fs.rmSync(path.join(TMP_DIR, 'playtime_smoke_announcement.json'), { force: true });
  const db = new DatabaseSync(DB_FILE);
  try {
    db.exec('PRAGMA journal_mode = WAL');
    db.exec(fs.readFileSync(path.join(ROOT, 'server', 'schema.sql'), 'utf8'));
    const timestamp = Math.floor(Date.now() / 1000);
    const insertUser = db.prepare(
      `INSERT INTO users (username, display_name, pass_hash, role, status, created_at, last_seen_at)
       VALUES (?, ?, 'x', 'user', 'active', ?, ?)`,
    );
    const userIdA = Number(insertUser.run('playtime_smoke_a', '游玩时长冒烟 A', timestamp, timestamp).lastInsertRowid);
    const userIdB = Number(insertUser.run('playtime_smoke_b', '游玩时长冒烟 B', timestamp, timestamp).lastInsertRowid);

    const insertSession = db.prepare(
      `INSERT INTO sessions (token, user_id, created_at, expires_at, ip, ua)
       VALUES (?, ?, ?, ?, '', 'playtime-smoke')`,
    );
    insertSession.run(TOKEN_A, userIdA, timestamp, timestamp + 86400);
    insertSession.run(TOKEN_B, userIdB, timestamp, timestamp + 86400);

    // 年度报告里的「点亮成就数 / 勋章数」是既有功能：各塞 2026 一条、2025 一条，
    // 验证接口按年归属，不会把往年的也算进今年。
    const earned2026 = Math.floor(new Date(2026, 5, 15, 12, 0, 0).getTime() / 1000);
    const earned2025 = Math.floor(new Date(2025, 5, 15, 12, 0, 0).getTime() / 1000);
    const insertAchievement = db.prepare(
      `INSERT INTO user_game_achievements (user_id, achievement_id, title, condition, world, earned_at, recorded_at)
       VALUES (?, ?, ?, '', '', ?, ?)`,
    );
    insertAchievement.run(userIdA, 'minecraft:story/mine_stone', '石器时代', earned2026, timestamp);
    insertAchievement.run(userIdA, 'minecraft:story/smelt_iron', '来硬的', earned2025, timestamp);
    const insertMedal = db.prepare('INSERT INTO user_medals (user_id, medal_id, awarded_at) VALUES (?, ?, ?)');
    insertMedal.run(userIdA, 'newcomer', earned2026);
    insertMedal.run(userIdA, 'first_thread', earned2025);

    // 账号 B 只核对隔离，不需要成就 / 勋章
    return { userIdA, userIdB };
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
      UPLOAD_DIR: path.join(TMP_DIR, 'playtime_smoke_uploads'),
      RELEASE_DIR: path.join(TMP_DIR, 'playtime_smoke_releases'),
      // 公告 / latest.json 都落到临时目录，避免改动仓库里的官网文件
      ANNOUNCEMENT_FILE: path.join(TMP_DIR, 'playtime_smoke_announcement.json'),
      LOG_REQUESTS: '0',
      HUMAN_CHECK: '0',
    },
    // 日志直接继承到当前控制台，起不来时能看到原因（也不用管道，避免某些环境限制）
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  return serverProcess;
}

async function request(method, urlPath, body, token = '') {
  const headers = { accept: 'application/json' };
  // 登录态直接用在临时库里预置的会话令牌（Cookie 名与 lib/auth.js 的 SESSION_COOKIE 一致）
  if (token) headers.cookie = `bbf_sid=${token}`;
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

const sum = (list) => list.reduce((total, value) => total + (Number(value) || 0), 0);

/** 期望的星期分布：把每条会话的秒数按 day 对应的星期累加（和服务端聚合结果对照） */
function expectedWeekdays(sessions) {
  const buckets = new Array(7).fill(0);
  for (const session of sessions) buckets[weekdayOf(session.day)] += session.seconds;
  return buckets;
}

async function main() {
  resetDatabase();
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

  // ── 未登录：两个接口都要 401 ──
  const anonymousSync = await request('POST', '/api/playtime/sync', { sessions: SESSIONS_A });
  check('未登录上报返回 401', anonymousSync.status === 401, anonymousSync.text);
  const anonymousStats = await request('GET', '/api/playtime/stats?year=2026');
  check('未登录查询汇总返回 401', anonymousStats.status === 401, anonymousStats.text);

  // ── 上报 5 条 ──
  const first = await request('POST', '/api/playtime/sync', { sessions: SESSIONS_A }, TOKEN_A);
  check('上报 5 条会话成功', first.status === 200 && first.json?.ok === true, first.text);
  check(
    '首次上报 stored=5、duplicates=0、累计 27600 秒 / 5 次',
    first.json?.stored === 5 &&
      first.json?.duplicates === 0 &&
      first.json?.total_seconds === 27600 &&
      first.json?.sessions === 5,
    JSON.stringify(first.json),
  );

  // ── 重复上报：全部撞 (user_id, session_id) 唯一键 ──
  const duplicate = await request('POST', '/api/playtime/sync', { sessions: SESSIONS_A }, TOKEN_A);
  check(
    '重复上报去重：stored=0、duplicates=5',
    duplicate.status === 200 && duplicate.json?.stored === 0 && duplicate.json?.duplicates === 5,
    duplicate.text,
  );
  check(
    '重复上报后累计秒数不变（27600）',
    duplicate.json?.total_seconds === 27600 && duplicate.json?.sessions === 5,
    JSON.stringify(duplicate.json),
  );

  // ── 非法条目跳过（整批不报错，坏的一条都不入库）──
  const invalid = await request(
    'POST',
    '/api/playtime/sync',
    {
      sessions: [
        sessionOf('bad-seconds', '2026-05-01', -5, { instance: '负时长', hour: 1 }),
        sessionOf('bad-date', '2026-02-31', 600, { instance: '假日期', hour: 2 }),
        sessionOf('bad-instance', '2026-05-02', 600, { instance: '实'.repeat(81), hour: 3 }),
      ],
    },
    TOKEN_A,
  );
  check(
    '非法条目被跳过（负秒数 / 假日期 / 超长实例名），整批仍返回 200',
    invalid.status === 200 &&
      invalid.json?.ok === true &&
      invalid.json?.stored === 0 &&
      invalid.json?.duplicates === 0,
    invalid.text,
  );
  check(
    '跳过非法条目后累计仍为 27600 秒 / 5 次',
    invalid.json?.total_seconds === 27600 && invalid.json?.sessions === 5,
    JSON.stringify(invalid.json),
  );

  // ── 汇总数字 ──
  const statsRes = await request('GET', '/api/playtime/stats?year=2026', undefined, TOKEN_A);
  const stats = statsRes.json || {};
  const year = stats.year_stats || {};
  check('查询汇总成功且 year=2026', statsRes.status === 200 && stats.ok === true && stats.year === 2026, statsRes.text);
  check(
    'lifetime：27600 秒 / 5 次 / 4 个活跃日 / 首日 2025-12-31 / 末日 2026-11-20',
    stats.lifetime === 27600 &&
      stats.total_sessions === 5 &&
      stats.active_days === 4 &&
      stats.first_day === '2025-12-31' &&
      stats.last_day === '2026-11-20',
    JSON.stringify({
      lifetime: stats.lifetime,
      total_sessions: stats.total_sessions,
      active_days: stats.active_days,
      first_day: stats.first_day,
      last_day: stats.last_day,
    }),
  );
  check(
    'years 降序且只含两年 [2026, 2025]',
    Array.isArray(stats.years) && stats.years.length === 2 && stats.years[0] === 2026 && stats.years[1] === 2025,
    JSON.stringify(stats.years),
  );
  check(
    '该年合计：20400 秒 / 4 次 / 3 个活跃日，起止日正确',
    year.seconds === 20400 &&
      year.sessions === 4 &&
      year.active_days === 3 &&
      year.first_day === '2026-03-01' &&
      year.last_day === '2026-11-20',
    JSON.stringify({
      seconds: year.seconds,
      sessions: year.sessions,
      active_days: year.active_days,
      first_day: year.first_day,
      last_day: year.last_day,
    }),
  );
  check(
    'longest 是 2026-07-01 的 14400 秒（实例 1.20.1-Forge）',
    year.longest?.seconds === 14400 && year.longest?.day === '2026-07-01' && year.longest?.instance === '1.20.1-Forge',
    JSON.stringify(year.longest),
  );

  const monthly = Array.isArray(year.monthly) ? year.monthly : [];
  check(
    'monthly 是 12 项且按月份归：3 月 5400、7 月 14400、11 月 600',
    monthly.length === 12 &&
      sum(monthly) === 20400 &&
      monthly[2] === 5400 &&
      monthly[6] === 14400 &&
      monthly[10] === 600,
    JSON.stringify(monthly),
  );

  const hours = Array.isArray(year.hours) ? year.hours : [];
  check(
    'hours 是 24 项且按开始时刻归：9 点 14400、19 点 600、20 点 3600、21 点 1800',
    hours.length === 24 &&
      sum(hours) === 20400 &&
      hours[9] === 14400 &&
      hours[19] === 600 &&
      hours[20] === 3600 &&
      hours[21] === 1800,
    JSON.stringify(hours),
  );

  const weekdays = Array.isArray(year.weekdays) ? year.weekdays : [];
  const expectedWeekdayBuckets = expectedWeekdays(SESSIONS_A.filter((item) => item.day.startsWith('2026-')));
  check(
    'weekdays 是 7 项且 0=周一，分布与日期一致',
    weekdays.length === 7 &&
      sum(weekdays) === 20400 &&
      weekdays.every((value, index) => value === expectedWeekdayBuckets[index]),
    JSON.stringify({ actual: weekdays, expected: expectedWeekdayBuckets }),
  );

  const instances = Array.isArray(year.instances) ? year.instances : [];
  check(
    'instances 按秒数倒序，最多 10 个：1.20.1-Forge 15000 / 1.21.9-Fabric 5400',
    instances.length === 2 &&
      instances[0].name === '1.20.1-Forge' &&
      instances[0].version === '1.20.1' &&
      instances[0].seconds === 15000 &&
      instances[0].sessions === 2 &&
      instances[1].name === '1.21.9-Fabric' &&
      instances[1].seconds === 5400 &&
      instances[1].sessions === 2,
    JSON.stringify(instances),
  );

  check(
    'achievements 按年归属：全量 2、2026 年 1',
    stats.achievements?.total === 2 && stats.achievements?.year === 1,
    JSON.stringify(stats.achievements),
  );
  check('medals 按年归属：2026 年 1 枚', stats.medals === 1, String(stats.medals));

  // ── 该年没有数据：返回 0 / 空数组，不报错 ──
  const emptyYear = await request('GET', '/api/playtime/stats?year=2020', undefined, TOKEN_A);
  const empty = emptyYear.json || {};
  const emptyYearStats = empty.year_stats || {};
  check(
    '没有数据的年份返回 0 / 空数组',
    emptyYear.status === 200 &&
      empty.ok === true &&
      empty.lifetime === 27600 &&
      emptyYearStats.seconds === 0 &&
      emptyYearStats.sessions === 0 &&
      emptyYearStats.active_days === 0 &&
      emptyYearStats.first_day === '' &&
      emptyYearStats.last_day === '' &&
      emptyYearStats.longest?.seconds === 0 &&
      emptyYearStats.monthly.length === 12 &&
      emptyYearStats.hours.length === 24 &&
      emptyYearStats.weekdays.length === 7 &&
      emptyYearStats.instances.length === 0,
    emptyYear.text,
  );

  // ── 账号隔离：B 的数据不影响 A ──
  const sessionB = [sessionOf('b-1', '2026-05-05', 999, { instance: 'B 的实例', version: '1.20.1', hour: 12 })];
  const postB = await request('POST', '/api/playtime/sync', { sessions: sessionB }, TOKEN_B);
  check(
    '账号 B 上报成功（累计 999 秒 / 1 次）',
    postB.status === 200 && postB.json?.stored === 1 && postB.json?.total_seconds === 999 && postB.json?.sessions === 1,
    postB.text,
  );

  const statsB = await request('GET', '/api/playtime/stats?year=2026', undefined, TOKEN_B);
  const bodyB = statsB.json || {};
  const yearB = bodyB.year_stats || {};
  check(
    '账号 B 的汇总只看得到自己的 1 条（999 秒、单实例、单年）',
    statsB.status === 200 &&
      bodyB.lifetime === 999 &&
      bodyB.total_sessions === 1 &&
      bodyB.first_day === '2026-05-05' &&
      bodyB.years.length === 1 &&
      bodyB.years[0] === 2026 &&
      yearB.seconds === 999 &&
      yearB.sessions === 1 &&
      yearB.instances.length === 1 &&
      yearB.instances[0].name === 'B 的实例' &&
      bodyB.achievements?.total === 0 &&
      bodyB.medals === 0,
    statsB.text,
  );

  const statsAAgain = await request('GET', '/api/playtime/stats?year=2026', undefined, TOKEN_A);
  const bodyAAgain = statsAAgain.json || {};
  check(
    '账号 A 的数据没被 B 污染（仍是 27600 秒 / 5 次 / 2 个实例）',
    bodyAAgain.lifetime === 27600 &&
      bodyAAgain.total_sessions === 5 &&
      bodyAAgain.year_stats?.instances?.length === 2,
    JSON.stringify({
      lifetime: bodyAAgain.lifetime,
      total_sessions: bodyAAgain.total_sessions,
      instances: bodyAAgain.year_stats?.instances,
    }),
  );
}

function finish() {
  const failed = results.filter((item) => !item.ok).length;
  console.log('');
  console.log(`游玩时长冒烟：${results.length - failed}/${results.length} 项通过${failed ? '，存在失败项' : ''}`);
  if (failed) {
    for (const item of results.filter((entry) => !entry.ok)) {
      console.log(`  FAIL  ${item.name}${item.detail ? `  <- ${item.detail}` : ''}`);
    }
  } else {
    console.log('ALL PASS');
  }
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
