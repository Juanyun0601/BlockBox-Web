/**
 * 端到端冒烟测试：临时数据库启动一个服务，跑完注册 → 发帖 → 回复 → 搜索 → 管理 → 权限
 * 用法：npm run smoke
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-smoke-'));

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

import { decodePng, encodePng } from '../server/lib/png.js';

const results = [];
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

/** 生成一张纯 PNG 测试图（渐变，方便验证缩放/缩略图） */
function makePng(width, height) {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      data[index] = x % 256;
      data[index + 1] = y % 256;
      data[index + 2] = (x + y) % 256;
      data[index + 3] = 255;
    }
  }
  return encodePng({ width, height, data });
}
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  <- ${detail}`}`);
}

/**
 * 把滑块拼图「解」出来：拼图是从缺口那块原图上切下来的，
 * 只要拿拼图内容去跟背景里被压暗的区域逐像素比对，就能找到缺口的位置。
 * 真实用户是拖滑块对上去的，这里用同样的思路验证这道题确实做得出来。
 *
 * 很暗的夜景（平均亮度低于 human-check.js 的阈值）在挖洞时会多垫一层
 * 很淡的冷色亮边，亮度不够时用第二套公式试，两套里取误差最小的位置。
 */
function solvePuzzle(challenge) {
  const fromDataUrl = (url) => Buffer.from(String(url).split(',')[1], 'base64');
  const bg = decodePng(fromDataUrl(challenge.bg));
  const piece = decodePng(fromDataUrl(challenge.piece_img));
  const { pad, size } = challenge.piece;
  const span = challenge.piece.w;
  const holeY = challenge.piece.top + pad;

  const opaque = (u, v) =>
    u >= 0 && v >= 0 && u < span && v < span && piece.data[(v * span + u) * 4 + 3] > 200;
  // 只用拼图内部像素：边缘那圈描边和投影是加工过的，参与比对只会干扰
  const inner = [];
  for (let v = 2; v < span - 2; v += 2) {
    for (let u = 2; u < span - 2; u += 2) {
      let edge = false;
      for (let dy = -2; dy <= 2 && !edge; dy += 1) {
        for (let dx = -2; dx <= 2; dx += 1) {
          if (!opaque(u + dx, v + dy)) {
            edge = true;
            break;
          }
        }
      }
      if (!edge) inner.push([u, v]);
    }
  }

  // 普通场景、以及很暗的夜景多垫的那层亮边（见 human-check.js 的 punchHole）
  const models = [
    { tint: 0 },
    { tint: 0.15 },
  ];
  const scale = [0.45, 0.46, 0.5];
  const bias = [4, 7, 16];
  const rimColor = [206, 218, 238];
  let bestX = -1;
  let bestScore = Infinity;
  for (const model of models) {
    for (let x = 0; x <= challenge.width - size; x += 1) {
      let score = 0;
      let count = 0;
      for (const [u, v] of inner) {
        const px = x + u - pad;
        const py = holeY + v - pad;
        if (px < 0 || py < 0 || px >= challenge.width || py >= challenge.height) continue;
        const pi = (v * span + u) * 4;
        const bi = (py * challenge.width + px) * 4;
        for (let c = 0; c < 3; c += 1) {
          // 缺口被压暗了：通道系数和 human-check.js 里保持一致
          let expect = piece.data[pi + c] * scale[c] + bias[c];
          if (model.tint > 0) expect = expect * (1 - model.tint) + rimColor[c] * model.tint;
          score += (bg.data[bi + c] - expect) ** 2;
        }
        count += 1;
      }
      if (count < 50) continue;
      const avg = score / count;
      if (avg < bestScore) {
        bestScore = avg;
        bestX = x;
      }
    }
  }
  return { x: bestX, score: bestScore };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 冒烟测试用的极简 SMTP 收件箱。
 * 注册现在必须邮箱验证码，这里假扮邮件服务器把信收下来，
 * 测试再把正文里的 6 位验证码取出来填回注册接口。
 */
function startSmtpInbox() {
  const mails = [];
  const server = net.createServer((socket) => {
    let buffer = '';
    let inData = false;
    let current = { to: '', data: [] };
    socket.setEncoding('utf8');
    socket.write('220 smoke-inbox ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\r\n')) >= 0) {
        const line = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        if (inData) {
          if (line === '.') {
            inData = false;
            mails.push(current);
            current = { to: '', data: [] };
            socket.write('250 queued\r\n');
          } else {
            current.data.push(line);
          }
          continue;
        }
        const command = line.toUpperCase();
        if (command.startsWith('EHLO')) socket.write('250-smoke-inbox\r\n250 SIZE 10485760\r\n');
        else if (command.startsWith('HELO')) socket.write('250 smoke-inbox\r\n');
        else if (command.startsWith('RCPT TO')) {
          current.to = (line.match(/<([^>]+)>/)?.[1] || '').toLowerCase();
          socket.write('250 ok\r\n');
        } else if (command === 'DATA') {
          inData = true;
          socket.write('354 go ahead\r\n');
        } else if (command === 'QUIT') {
          socket.write('221 bye\r\n');
          socket.end();
        } else socket.write('250 ok\r\n');
      }
    });
    socket.on('error', () => {});
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, mails, port: server.address().port }));
  });
}

/** 从收件箱里取出某个地址最新一封邮件正文里的 6 位验证码（正文是 base64） */
function emailCodeFor(mails, to) {
  const mail = [...mails].reverse().find((item) => item.to === String(to).toLowerCase());
  if (!mail) return '';
  const blank = mail.data.indexOf('');
  const body = mail.data.slice(Math.max(0, blank + 1)).join('');
  try {
    return Buffer.from(body, 'base64').toString('utf8').match(/(\d{6})/)?.[1] || '';
  } catch {
    return '';
  }
}

/** 解出邮件正文（base64），用来检查反馈回复邮件里写了什么 */
function mailText(mail) {
  if (!mail) return '';
  const blank = mail.data.indexOf('');
  const body = mail.data.slice(Math.max(0, blank + 1)).join('');
  try {
    return Buffer.from(body, 'base64').toString('utf8');
  } catch {
    return '';
  }
}

async function main() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  // 注册要邮箱验证码：起一个假的 SMTP 收件箱，服务端把验证码邮件真发过来
  const inbox = await startSmtpInbox();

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
      HUMAN_CHECK_SECRET: 'smoke-test-secret',
      // 这几项显式钉住：本机开发用的 .env 可能为了省事关掉了验证、放宽了注册，
      // 用例要按正式配置跑，不能被本地 .env 带偏
      HUMAN_CHECK: '1',
      REGISTER_EMAIL_REQUIRED: '1',
      REGISTER_OPEN: '1',
      // 收件箱就是本机这个临时端口，明文、无认证
      SMTP_HOST: '127.0.0.1',
      SMTP_PORT: String(inbox.port),
      SMTP_SECURE: '0',
      SMTP_USER: '',
      SMTP_PASS: '',
      MAIL_FROM: 'noreply@smoke.test',
      // 注册限流按 IP 算，测试里个别请求会带上 X-Forwarded-For 换个来源
      TRUST_PROXY: '1',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });

  const cleanup = () => {
    try {
      inbox.server.close();
    } catch {
      /* ignore */
    }
    try {
      if (process.platform === 'win32') {
        // Windows 下要连子进程树一起结束，否则会留下占端口的孤儿进程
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
  // 前面那一轮可能刚有好几个服务在起：给到 30 秒，别让慢一点的机器误判成「起不来」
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
    // 收尾再退出：假 SMTP 收件箱还开着，直接 return 会让脚本一直挂着
    cleanup();
    process.exit(1);
  }

  // 极简 cookie jar
  let cookie = '';
  // 人机验证令牌：过了验证之后每个请求都带上（模拟启动器的做法）
  let humanToken = '';
  async function request(method, urlPath, body, { raw = false, ip } = {}) {
    const headers = { accept: 'application/json' };
    if (cookie) headers.cookie = cookie;
    if (humanToken) headers['x-human-token'] = humanToken;
    // 只有少数几条要绕开「同一 IP 每小时 6 次注册」的限流时才指定来源
    if (ip) headers['x-forwarded-for'] = ip;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : raw ? body : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON */
    }
    return { status: res.status, json, text, headers: res.headers };
  }

  let playerSeq = 0;
  /** 走完整注册流程：请求验证码 → 从假收件箱取码 → 带邮箱 + 验证码注册 */
  async function registerPlayer(username, password, options = {}) {
    playerSeq += 1;
    const email = (options.email || `player${playerSeq}@smoke.test`).toLowerCase();
    const sent = await request('POST', '/api/auth/register/code', { email }, options);
    if (sent.status !== 200) return sent;
    const code = emailCodeFor(inbox.mails, email);
    const body = { username, password, email, code };
    // 故意填一个和真码不一样的验证码（1/900000 的概率撞上，那就换一个）
    if (options.wrongCode) body.code = code === '000000' ? '111111' : '000000';
    return request('POST', '/api/auth/register', body, options);
  }

  const health = await request('GET', '/api/health');
  check('健康检查', health.json?.ok === true);

  // ── 人机验证门禁 ──
  const gated = await request('GET', '/api/boards');
  check('没过人机验证时接口被拦', gated.status === 403 && gated.json?.code === 'human_required', gated.text);

  const pageRedirect = await fetch(`${base}/`, { redirect: 'manual' });
  const redirectTo = String(pageRedirect.headers.get('location') || '');
  check(
    '没过人机验证时页面跳验证页',
    pageRedirect.status === 302 && redirectTo.startsWith('/verify.html?next='),
    `${pageRedirect.status} ${redirectTo}`,
  );

  const verifyPage = await fetch(`${base}/verify.html`);
  check('验证页本身打得开', verifyPage.status === 200);

  const challenge = await request('GET', '/api/human/challenge');
  const puzzle = challenge.status === 200 ? challenge.json : null;
  check(
    '能拿到滑块验证题',
    !!puzzle?.id && String(puzzle.bg).startsWith('data:image/png') && !!puzzle.piece?.pad,
    challenge.text,
  );

  const solved = puzzle ? solvePuzzle(puzzle) : { x: 0, score: Infinity };
  check('验证题的缺口位置能算出来', puzzle ? solved.score < 50 : false, `残差 ${solved.score?.toFixed?.(1)}`);

  const badId = await request('POST', '/api/human/verify', { id: 'not-a-real-id', answer: solved.x, duration: 800 });
  check('题目对不上号时交卷被拒', badId.status === 400, badId.text);

  const passed = puzzle
    ? await request('POST', '/api/human/verify', { id: puzzle.id, answer: solved.x, duration: 800 })
    : { status: 0, json: null, text: '' };
  check('拼图对准缺口后通过验证', passed.status === 200 && !!passed.json?.token, passed.text);
  humanToken = passed.json?.token || '';
  // 丢掉验证 Cookie，后面全靠 X-Human-Token 请求头（启动器就是这么走的）
  cookie = '';

  const humanStatus = await request('GET', '/api/human/status');
  check(
    '免验状态生效',
    humanStatus.json?.verified === true && humanStatus.json?.remaining > 0,
    humanStatus.text,
  );

  const afterVerify = await request('GET', '/api/boards');
  check('验证后接口放行', afterVerify.status === 200 && afterVerify.json?.boards?.length >= 6);

  const anonMe = await request('GET', '/api/me');
  check('未登录时 /api/me 返回空用户', anonMe.status === 200 && anonMe.json?.user === null);

  const boards = await request('GET', '/api/boards');
  check('默认板块存在', boards.json?.boards?.length >= 6, `板块数 ${boards.json?.boards?.length}`);

  const activity = await request('GET', '/api/activity');
  check(
    '活动接口带奖励规则',
    activity.status === 200 &&
      activity.json?.activity?.rewards?.post === 100 &&
      activity.json?.activity?.rewards?.resource === 500 &&
      activity.json?.activity?.rewards?.view === 5 &&
      activity.json?.activity?.rewards?.download === 20 &&
      Array.isArray(activity.json?.leaderboard),
    activity.text,
  );

  // 注册规矩：邮箱必填、且必须过验证码（这几条用不同的 X-Forwarded-For，免得撞上注册限流）
  const policy = await request('GET', '/api/auth/register/policy');
  check('注册规矩：要求邮箱验证', policy.status === 200 && policy.json?.email_required === true, policy.text);

  const noEmail = await request(
    'POST',
    '/api/auth/register',
    { username: '没填邮箱', password: 'test123456' },
    { ip: '10.9.9.1' },
  );
  check('注册不填邮箱被拒绝', noEmail.status === 400 && noEmail.json?.code === 'email_required', noEmail.text);

  const noCode = await request(
    'POST',
    '/api/auth/register',
    { username: '没填验证码', password: 'test123456', email: 'nocode@smoke.test' },
    { ip: '10.9.9.2' },
  );
  check('注册不填验证码被拒绝', noCode.status === 400 && noCode.json?.code === 'email_code_required', noCode.text);

  const badCode = await registerPlayer('验证码不对', 'test123456', {
    ip: '10.9.9.3',
    email: 'badcode@smoke.test',
    wrongCode: true,
  });
  check('验证码不对时注册被拒绝', badCode.status === 400 && badCode.json?.code === 'email_code_invalid', badCode.text);

  const register = await registerPlayer('测试管理员', 'test123456', { email: 'admin@smoke.test' });
  check('首个注册用户自动成为管理员', register.status === 200 && register.json?.user?.role === 'admin', register.text);
  check('注册后邮箱直接标记为已验证', register.json?.user?.email_verified === true, register.text);
  const adminId = register.json?.user?.id;
  // 发帖 / 回复要求先通过入站答题，这里直接上报及格成绩
  const adminQuiz = await request('POST', '/api/quiz/complete', { score: 96 });
  check('管理员通过入站答题', adminQuiz.json?.quiz_passed === true, adminQuiz.text);

  const takenMail = await request(
    'POST',
    '/api/auth/register',
    { username: '邮箱重复', password: 'test123456', email: 'admin@smoke.test' },
    { ip: '10.9.9.4' },
  );
  check('同一个邮箱不能注册两个账号', takenMail.status === 400 && takenMail.json?.code === 'email_taken', takenMail.text);

  const dup = await registerPlayer('测试管理员', 'test123456', { email: 'dup@smoke.test' });
  check('重复用户名被拒绝', dup.status === 400 && dup.json?.code === 'username_taken', dup.text);

  // ---------- 电脑端扫码登录 ----------
  // 电脑生成票据 → 手机上（当前账号）扫码确认 → 电脑拿票据换自己的登录态
  const qrCreated = await request('POST', '/api/auth/qr/create', { device: '冒烟测试电脑' });
  check(
    '扫码登录能生成票据',
    qrCreated.status === 200
      && !!qrCreated.json?.ticket
      && String(qrCreated.json?.scan_url).includes('/qrlogin.html?t='),
    qrCreated.text,
  );
  const qrTicket = qrCreated.json?.ticket || '';

  const qrPending = await request('POST', '/api/auth/qr/status', { ticket: qrTicket });
  check('没人扫码时状态是 pending', qrPending.json?.status === 'pending', qrPending.text);

  const qrScan = await request('POST', '/api/auth/qr/scan', { ticket: qrTicket });
  check('手机端扫码成功', qrScan.status === 200 && qrScan.json?.ok === true, qrScan.text);

  const qrScanned = await request('POST', '/api/auth/qr/status', { ticket: qrTicket });
  check(
    '电脑端能看到「已扫码」和账号名',
    qrScanned.json?.status === 'scanned' && !!qrScanned.json?.user_name,
    qrScanned.text,
  );

  const qrConfirm = await request('POST', '/api/auth/qr/confirm', { ticket: qrTicket, approve: true });
  check('手机端确认登录', qrConfirm.status === 200 && qrConfirm.json?.status === 'confirmed', qrConfirm.text);

  const qrAdopted = await request('POST', '/api/auth/qr/adopt', { ticket: qrTicket });
  check(
    '电脑端用票据换到登录态并下发 Cookie',
    qrAdopted.status === 200 && qrAdopted.json?.user?.id === adminId && /bbf_sid=/.test(String(qrAdopted.headers.get('set-cookie'))),
    qrAdopted.text,
  );

  const qrMe = await request('GET', '/api/me');
  check('扫码登录后 /api/me 就是那个账号', qrMe.json?.user?.id === adminId, qrMe.text);

  const qrAdoptedAgain = await request('POST', '/api/auth/qr/adopt', { ticket: qrTicket });
  check(
    '同一张二维码不能换第二次登录态',
    qrAdoptedAgain.status === 400 && qrAdoptedAgain.json?.code === 'qr_expired',
    qrAdoptedAgain.text,
  );

  const thread = await request('POST', '/api/threads', {
    board: 'general',
    title: '冒烟测试主题：方块盒子论坛',
    content: '这是一条**测试**内容，包含 `代码` 和 [官网](https://mcblockbox.top)。',
  });
  check('发帖成功', thread.status === 200 && thread.json?.id > 0, thread.text);
  const threadId = thread.json?.id;

  const detail = await request('GET', `/api/threads/${threadId}`);
  check('主题详情含首楼', detail.json?.posts?.length === 1 && detail.json?.posts[0]?.floor === 1);
  check('浏览量自增', detail.json?.thread?.views >= 1);

  const reply = await request('POST', `/api/threads/${threadId}/posts`, { content: '第一条回复' });
  check('回复成功且楼层为 2', reply.status === 200 && reply.json?.post?.floor === 2, reply.text);

  const afterReply = await request('GET', `/api/threads/${threadId}`);
  check('回复后主题回复数为 1', afterReply.json?.thread?.reply_count === 1);

  // ---------- 账号勋章 ----------
  const medals = await request('GET', '/api/medals');
  const medalList = medals.json?.medals || [];
  check(
    '勋章墙返回全部勋章',
    medals.status === 200 && medals.json?.total >= 20 && medalList.length === medals.json?.total,
    medals.text,
  );
  check(
    '注册 / 答题 / 首帖后自动点亮入门勋章',
    ['newcomer', 'quiz', 'first_thread'].every(
      (id) => medalList.find((item) => item.id === id)?.earned === true,
    ),
    medals.text,
  );
  check(
    '第一次拉取带回新获得的勋章',
    Array.isArray(medals.json?.new_medals) && medals.json.new_medals.length >= 3,
    medals.text,
  );
  check(
    '没达成的勋章带进度和目标',
    medalList.some(
      (item) => item.id === 'helper' && item.earned === false && item.target === 50 && item.current >= 2,
    ),
    medals.text,
  );
  check(
    '高难勋章包含神话档并带进度',
    medalList.filter((item) => item.rarity === 'mythic').length === 3 &&
      medalList.some((item) => item.id === 'likes500' && item.target === 500),
    medals.text,
  );

  const medalsAgain = await request('GET', '/api/medals');
  check('勋章结算幂等，不会重复点亮', (medalsAgain.json?.new_medals || []).length === 0, medalsAgain.text);

  // 实例助手同步「生存模式无作弊」下新获得的游戏成就
  const gameEarnedAt = Math.floor(Date.now() / 1000);
  const gameSync = await request('POST', '/api/medals/game', {
    achievements: [
      {
        id: 'minecraft:story/mine_stone',
        title: '石器时代',
        condition: '用镐挖下第一块石头',
        world: '冒烟世界',
        earned_at: gameEarnedAt,
      },
    ],
  });
  check(
    '游戏成就同步成功',
    gameSync.status === 200 && (gameSync.json?.added || []).some((item) => item.id === 'minecraft:story/mine_stone'),
    gameSync.text,
  );

  const gameWall = await request('GET', '/api/medals');
  check(
    '勋章墙带游戏成就和达成条件',
    (gameWall.json?.game_total || 0) >= 1 &&
      (gameWall.json?.game_achievements || []).some(
        (item) =>
          item.id === 'minecraft:story/mine_stone' &&
          item.title === '石器时代' &&
          item.condition === '用镐挖下第一块石头',
      ),
    gameWall.text,
  );

  const gameDup = await request('POST', '/api/medals/game', {
    achievements: [
      { id: 'minecraft:story/mine_stone', title: '石器时代', world: '冒烟世界', earned_at: gameEarnedAt },
    ],
  });
  check('重复的游戏成就不会重复入库', (gameDup.json?.added || []).length === 0, gameDup.text);

  const gameBad = await request('POST', '/api/medals/game', {
    achievements: [{ id: '../evil', title: '非法', earned_at: gameEarnedAt }],
  });
  check('非法的游戏成就 id 被忽略', (gameBad.json?.added || []).length === 0, gameBad.text);

  const publicMedals = await request('GET', `/api/users/${adminId}/medals`);
  check(
    '公开主页只返回已点亮的勋章',
    publicMedals.status === 200 &&
      (publicMedals.json?.medals || []).length >= 3 &&
      (publicMedals.json?.medals || []).every((item) => item.earned === true),
    publicMedals.text,
  );

  const search = await request('GET', '/api/search?q=' + encodeURIComponent('冒烟'));
  check('搜索命中刚发的主题', search.json?.results?.some((item) => item.id === threadId), search.text);

  const searchZh = await request('GET', '/api/search?q=' + encodeURIComponent('回复'));
  check('中文两字搜索可用', searchZh.json?.results?.length >= 1, searchZh.text);

  const profile = await request('GET', `/api/users/${adminId}`);
  check('用户主页可访问', profile.status === 200 && profile.json?.user?.username === '测试管理员');

  const pin = await request('PATCH', `/api/admin/threads/${threadId}`, { pinned: true });
  check('管理员置顶', pin.status === 200 && pin.json?.thread?.pinned === true, pin.text);

  const lock = await request('PATCH', `/api/admin/threads/${threadId}`, { locked: true });
  check('管理员锁定', lock.json?.thread?.locked === true);

  // 头像上传走原始二进制（1x1 透明 PNG），绕过 JSON 解析
  const avatar2 = await fetch(`${base}/api/me/avatar`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    ),
  });
  check('上传头像', avatar2.status === 200, `status ${avatar2.status}`);

  // 封面同样走原始二进制
  const coverRes = await fetch(`${base}/api/me/cover`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: Buffer.from(PNG_BASE64, 'base64'),
  });
  const coverJson = await coverRes.json();
  check(
    '上传主页封面',
    coverRes.status === 200 && String(coverJson.cover || '').startsWith('/uploads/cover-'),
    JSON.stringify(coverJson),
  );
  const coverProfile = await request('GET', `/api/users/${adminId}`);
  check('用户主页带封面地址', coverProfile.json?.user?.cover === coverJson.cover, coverProfile.text);

  const coverRemove = await request('DELETE', '/api/me/cover');
  check('删除主页封面', coverRemove.status === 200);
  const coverCleared = await request('GET', `/api/me`);
  check('删除后封面为空', !coverCleared.json?.user?.cover, coverCleared.text);

  const logout = await request('POST', '/api/auth/logout');
  check('退出登录', logout.status === 200);

  const afterLogout = await request('POST', '/api/threads', { board: 'chat', title: '退出后发帖', content: '应该失败' });
  check('退出后发帖返回 401', afterLogout.status === 401, afterLogout.text);

  const second = await registerPlayer('普通玩家', 'test123456', { email: 'player2@smoke.test' });
  check('第二个用户是普通用户', second.json?.user?.role === 'user');
  const playerQuiz = await request('POST', '/api/quiz/complete', { score: 96 });
  check('普通玩家通过入站答题', playerQuiz.json?.quiz_passed === true, playerQuiz.text);

  const replyLocked = await request('POST', `/api/threads/${threadId}/posts`, { content: '锁定后还能回吗' });
  check('锁定后普通用户回复被拒绝', replyLocked.status === 400, replyLocked.text);

  const denied = await request('PATCH', `/api/admin/users/${adminId}`, { role: 'user' });
  check('普通用户不能调用管理接口', denied.status === 403, denied.text);

  // ---------- 站内通知 / @提及 ----------

  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const notifyThread = await request('POST', '/api/threads', {
    board: 'general',
    title: '通知测试主题',
    content: '楼主在这里',
  });
  const notifyThreadId = notifyThread.json?.id;
  check('管理员新建未锁定主题', notifyThread.status === 200 && notifyThreadId > 0, notifyThread.text);

  await request('POST', '/api/auth/logout');
  const third = await registerPlayer('路人甲', 'test123456', { email: 'player3@smoke.test' });
  check('第三个用户注册成功', third.status === 200 && third.json?.user?.id > 0, third.text);
  const thirdId = third.json?.user?.id;
  const thirdQuiz = await request('POST', '/api/quiz/complete', { score: 96 });
  check('路人甲通过入站答题', thirdQuiz.json?.quiz_passed === true, thirdQuiz.text);

  await request('POST', '/api/auth/login', { username: '普通玩家', password: 'test123456' });
  const mentionReply = await request('POST', `/api/threads/${notifyThreadId}/posts`, {
    content: '同意楼主说的，顺便 @路人甲 也来看看',
  });
  check('回复并 @ 成功', mentionReply.status === 200, mentionReply.text);
  const mentionedPostId = mentionReply.json?.post?.id;

  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const adminMe = await request('GET', '/api/me');
  check('/api/me 带未读通知数', adminMe.json?.unread === 1, JSON.stringify(adminMe.json));
  const adminNotifs = await request('GET', '/api/notifications');
  check('楼主收到回复通知', adminNotifs.json?.items?.[0]?.type === 'reply', adminNotifs.text);

  await request('POST', '/api/auth/login', { username: '路人甲', password: 'test123456' });
  const thirdNotifs = await request('GET', '/api/notifications');
  check('被 @ 的人收到提及通知', thirdNotifs.json?.items?.[0]?.type === 'mention', thirdNotifs.text);
  const marked = await request('POST', '/api/notifications/read', {});
  check('标记已读后未读清零', marked.json?.unread === 0, marked.text);

  // ---------- 站内图床 ----------

  const uploadRes = await fetch(`${base}/api/upload`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: Buffer.from(PNG_BASE64, 'base64'),
  });
  const uploadJson = await uploadRes.json();
  check(
    '上传图片返回站内地址',
    uploadRes.status === 200 && String(uploadJson.url || '').startsWith('/uploads/'),
    JSON.stringify(uploadJson),
  );
  const imageRes = await fetch(`${base}${uploadJson.url}`);
  check('上传后的图片可访问', imageRes.status === 200, `status ${imageRes.status}`);

  const fakeUpload = await fetch(`${base}/api/upload`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: Buffer.from('这不是图片，只是一段文本内容而已', 'utf8'),
  });
  check('伪装成图片的文件被拒绝', fakeUpload.status === 400, `status ${fakeUpload.status}`);

  // ---------- 举报与审核 ----------

  const reportRes = await request('POST', '/api/reports', { post_id: mentionedPostId, reason: '测试举报' });
  check('提交举报', reportRes.status === 200, reportRes.text);

  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const reportList = await request('GET', '/api/admin/reports?status=open');
  check(
    '管理后台能看到举报',
    reportList.json?.reports?.some((item) => item.post_id === mentionedPostId),
    reportList.text,
  );
  const reportId = reportList.json?.reports?.find((item) => item.post_id === mentionedPostId)?.id;
  const handleReport = await request('PATCH', `/api/admin/reports/${reportId}`, {
    status: 'resolved',
    delete_post: true,
  });
  check('处理举报并删除楼层', handleReport.status === 200, handleReport.text);

  const afterReportThread = await request('GET', `/api/threads/${notifyThreadId}`);
  check(
    '被举报楼层已标记删除',
    afterReportThread.json?.posts?.some((post) => post.id === mentionedPostId && post.deleted === true),
    afterReportThread.text,
  );

  const secondUserReplies = await request('GET', `/api/users/${second.json?.user?.id}/posts`);
  check(
    '用户回复列表带真实总数',
    typeof secondUserReplies.json?.pagination?.total === 'number' &&
      secondUserReplies.json.pagination.total >= 0,
    secondUserReplies.text,
  );

  check('第三个用户 id 有效', Number.isInteger(thirdId) && thirdId > 0);

  // ---------- 楼中楼 / 点赞 / 收藏 / 标签 ----------

  const nestThread = await request('POST', '/api/threads', {
    board: 'general',
    title: '楼中楼测试主题',
    content: '我是楼主',
    tags: '测试,楼中楼',
  });
  check('发帖带标签', (nestThread.json?.thread?.tags || []).length === 2, nestThread.text);
  const nestThreadId = nestThread.json?.id;

  const nestDetail = await request('GET', `/api/threads/${nestThreadId}`);
  const firstPostId = nestDetail.json?.posts?.[0]?.id;

  const childReply = await request('POST', `/api/threads/${nestThreadId}/posts`, {
    content: '这是一条楼中楼',
    reply_to: firstPostId,
  });
  check(
    '楼中楼回复挂在父楼层下',
    childReply.status === 200 && childReply.json?.post?.parent_post_id === firstPostId,
    childReply.text,
  );

  const nestAgain = await request('GET', `/api/threads/${nestThreadId}`);
  check(
    '主题详情返回 children',
    (nestAgain.json?.posts?.[0]?.children || []).some((child) => child.id === childReply.json?.post?.id),
    nestAgain.text,
  );

  const likeOnce = await request('POST', `/api/posts/${firstPostId}/like`, {});
  check('点赞成功', likeOnce.json?.liked === true && likeOnce.json?.likes === 1, likeOnce.text);
  const likeTwice = await request('POST', `/api/posts/${firstPostId}/like`, {});
  check('再点一次取消赞', likeTwice.json?.liked === false && likeTwice.json?.likes === 0, likeTwice.text);

  const bookmark = await request('POST', `/api/threads/${nestThreadId}/bookmark`, {});
  check('收藏主题', bookmark.json?.bookmarked === true, bookmark.text);
  const bookmarkList = await request('GET', '/api/me/bookmarks');
  check(
    '收藏列表包含刚收藏的主题',
    (bookmarkList.json?.threads || []).some((item) => item.id === nestThreadId),
    bookmarkList.text,
  );

  const tagList = await request('GET', '/api/tags');
  check('标签聚合有数据', (tagList.json?.tags || []).length >= 2, tagList.text);
  const taggedThreads = await request('GET', `/api/threads?tag=${encodeURIComponent('楼中楼')}`);
  check(
    '按标签筛选主题',
    (taggedThreads.json?.threads || []).some((item) => item.id === nestThreadId),
    taggedThreads.text,
  );

  const userSearch = await request('GET', `/api/users/search?q=${encodeURIComponent('路')}`);
  check(
    '用户名搜索（@ 补全用）',
    (userSearch.json?.users || []).some((user) => user.username === '路人甲'),
    userSearch.text,
  );

  // ---------- 图片压缩与缩略图 ----------

  const normalUpload = await fetch(`${base}/api/upload`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: makePng(1200, 800),
  });
  const normalJson = await normalUpload.json();
  check('大图生成缩略图', !!normalJson.thumb, JSON.stringify(normalJson));
  const thumbResponse = await fetch(`${base}${normalJson.thumb}`);
  check('缩略图可访问', thumbResponse.status === 200, `status ${thumbResponse.status}`);

  const hugeUpload = await fetch(`${base}/api/upload`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: makePng(3000, 600),
  });
  const hugeJson = await hugeUpload.json();
  check(
    '超大图被压到长边上限内',
    hugeJson.width > 0 && hugeJson.width <= 2560 && hugeJson.height <= 2560,
    JSON.stringify(hugeJson),
  );

  // ---------- 教程 / 资源 / 导航帖封面 ----------

  const coverUpload = await fetch(`${base}/api/upload`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: makePng(1200, 675),
  });
  const coverUploadJson = await coverUpload.json();
  check('封面图上传生成缩略图', !!coverUploadJson.thumb, JSON.stringify(coverUploadJson));

  const coverThread = await request('POST', '/api/threads', {
    board: 'tutorial-share',
    title: '带封面的教程',
    content: '## 第一步\n正文',
    tutorial: true,
    cover_upload_id: coverUploadJson.id,
  });
  check('教程帖可以带封面发布', coverThread.status === 200, coverThread.text);
  const coverThreadId = coverThread.json?.id;
  check(
    '发布回执带封面缩略图',
    coverThread.json?.thread?.cover?.thumb === coverUploadJson.thumb,
    coverThread.text,
  );

  const boardWithCover = await request('GET', '/api/boards/tutorial-share');
  const coverRow = (boardWithCover.json?.threads || []).find((item) => item.id === coverThreadId);
  check('板块列表带封面信息', !!coverRow?.cover?.thumb, boardWithCover.text);

  const coverEdit = await request('PATCH', `/api/threads/${coverThreadId}`, { cover_upload_id: 0 });
  check(
    '封面可以清掉',
    coverEdit.status === 200 && !coverEdit.json?.thread?.cover,
    coverEdit.text,
  );

  const plainCoverThread = await request('POST', '/api/threads', {
    board: 'general',
    title: '普通帖不认封面',
    content: '普通帖子正文',
    cover_upload_id: coverUploadJson.id,
  });
  check(
    '普通帖忽略封面字段',
    plainCoverThread.status === 200 && !plainCoverThread.json?.thread?.cover,
    plainCoverThread.text,
  );

  // ---------- 楼中楼通知 / 通知折叠 ----------

  const foldThread = await request('POST', '/api/threads', {
    board: 'general',
    title: '通知折叠测试',
    content: '楼主在这里',
  });
  const foldThreadId = foldThread.json?.id;
  const foldDetail = await request('GET', `/api/threads/${foldThreadId}`);
  const foldFirstPost = foldDetail.json?.posts?.[0]?.id;

  await request('POST', '/api/auth/login', { username: '普通玩家', password: 'test123456' });
  const foldReply1 = await request('POST', `/api/threads/${foldThreadId}/posts`, { content: '补充一下' });
  const foldReply2 = await request('POST', `/api/threads/${foldThreadId}/posts`, { content: '再补充一下' });

  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const replyToPlayer = await request('POST', `/api/threads/${foldThreadId}/posts`, {
    content: '谢谢补充',
    reply_to: foldReply1.json?.post?.id,
  });
  check('管理员回复楼中楼', replyToPlayer.status === 200, replyToPlayer.text);

  const adminNotifs2 = await request('GET', '/api/notifications');
  const foldGroup = (adminNotifs2.json?.items || []).find((item) => item.thread_id === foldThreadId);
  check('同一主题的回复通知折叠成一组', !!foldGroup && foldGroup.count === 2, JSON.stringify(foldGroup));
  check('通知组带 ids 便于批量已读', Array.isArray(foldGroup?.ids) && foldGroup.ids.length >= 2);

  await request('POST', '/api/auth/login', { username: '普通玩家', password: 'test123456' });
  const playerNotifs = await request('GET', '/api/notifications');
  const replyToMe = (playerNotifs.json?.items || []).find(
    (item) => item.thread_id === foldThreadId && item.target_kind === 'post',
  );
  check('回复楼中楼会通知被回复的人', !!replyToMe, playerNotifs.text);

  // ---------- 我赞过的 / 相册 ----------

  const likeForList = await request('POST', `/api/posts/${foldReply2.json?.post?.id}/like`, {});
  check('点赞用于「我赞过的」', likeForList.json?.liked === true, likeForList.text);
  const myLikes = await request('GET', '/api/me/likes');
  check(
    '我赞过的列表包含刚赞的楼层',
    (myLikes.json?.likes || []).some((item) => item.post_id === foldReply2.json?.post?.id),
    myLikes.text,
  );

  // 图片是管理员上传的，相册要切回管理员才看得到
  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const album = await request('GET', '/api/me/uploads');
  check('我的相册列出上传记录', (album.json?.uploads || []).length >= 1, album.text);
  const albumId = album.json?.uploads?.[0]?.id;
  const albumDelete = await request('DELETE', `/api/me/uploads/${albumId}`);
  check('删除相册里的图片', albumDelete.status === 200, albumDelete.text);

  // ---------- 标签管理 ----------

  const adminTags = await request('GET', '/api/admin/tags');
  check(
    '后台能看到标签',
    (adminTags.json?.tags || []).some((item) => item.tag === '楼中楼'),
    adminTags.text,
  );

  const featureTag = await request('POST', '/api/admin/tags/feature', { tag: '楼中楼', featured: true });
  check('设为推荐标签', featureTag.json?.featured === true, featureTag.text);
  const publicTags = await request('GET', '/api/tags');
  check(
    '公开标签接口带推荐标记',
    (publicTags.json?.tags || []).some((item) => item.tag === '楼中楼' && item.featured),
    publicTags.text,
  );

  const mergeTags = await request('POST', '/api/admin/tags/merge', {
    from: ['楼中楼', '测试'],
    to: '社区测试',
  });
  check('合并标签', mergeTags.status === 200 && mergeTags.json?.into === '社区测试', mergeTags.text);
  const mergedThreads = await request('GET', `/api/threads?tag=${encodeURIComponent('社区测试')}`);
  check(
    '合并后的主题带新标签',
    (mergedThreads.json?.threads || []).some((item) => item.id === nestThreadId),
    mergedThreads.text,
  );

  const removeTag = await request('POST', '/api/admin/tags/delete', { tag: '社区测试' });
  check('删除标签', removeTag.status === 200, removeTag.text);

  // ---------- 联机大厅 ----------

  const lobbyEmpty = await request('GET', '/api/lobby/rooms');
  check('联机大厅初始为空', Array.isArray(lobbyEmpty.json?.rooms), lobbyEmpty.text);

  const lobbyInvalid = await request('POST', '/api/lobby/rooms', { title: '没有邀请码的房间' });
  check(
    '发布房间必须带邀请码或地址',
    lobbyInvalid.status === 400 && lobbyInvalid.json?.code === 'lobby_join_info_required',
    lobbyInvalid.text,
  );

  const lobbyPublish = await request('POST', '/api/lobby/rooms', {
    title: '冒烟联机房间',
    description: '来自冒烟测试',
    core: 'terracotta',
    invite_code: 'U/ABCD-EFGH-IJKL-MNOP',
    game_version: '1.20.1',
    loader: 'Forge',
    mods: ['jei.jar', 'sodium.jar'],
    max_players: 6,
  });
  check('发布联机房间', lobbyPublish.status === 200 && lobbyPublish.json?.room?.id > 0, lobbyPublish.text);
  const lobbyRoomId = lobbyPublish.json?.room?.id;
  check(
    '房间带房主、模组和在线时长',
    lobbyPublish.json?.room?.mine === true
      && lobbyPublish.json?.room?.mods?.length === 2
      && lobbyPublish.json?.room?.expires_in > 0,
    lobbyPublish.text,
  );

  const lobbyList = await request('GET', '/api/lobby/rooms');
  const listedRoom = (lobbyList.json?.rooms || []).find((room) => room.id === lobbyRoomId);
  check('大厅列表能看到刚发布的房间', !!listedRoom, lobbyList.text);
  check('大厅房间带邀请码（网页端只读）', listedRoom?.invite_code === 'U/ABCD-EFGH-IJKL-MNOP', lobbyList.text);

  const lobbyHeartbeat = await request('POST', `/api/lobby/rooms/${lobbyRoomId}/heartbeat`, {
    status: 'playing',
  });
  check('心跳续期并同步状态', lobbyHeartbeat.json?.room?.status === 'playing', lobbyHeartbeat.text);

  const lobbyJoin = await request('POST', `/api/lobby/rooms/${lobbyRoomId}/join`, {});
  check('记录一次加入', lobbyJoin.json?.room?.join_count === 1, lobbyJoin.text);

  // 「正在游玩」：房主固定排第一位，客户端上报后其他人按进房时间排上
  const roomPlayers = lobbyJoin.json?.room?.players || [];
  check(
    '房间带正在游玩列表（房主在第一位）',
    roomPlayers.length === 1 && roomPlayers[0].is_host === true,
    lobbyJoin.text,
  );
  const presenceMine = await request('POST', `/api/lobby/rooms/${lobbyRoomId}/presence`, {});
  check(
    '房主上报不会重复出现',
    presenceMine.status === 200
      && (presenceMine.json?.room?.players || []).filter((player) => player.is_host).length === 1,
    presenceMine.text,
  );
  await request('DELETE', `/api/lobby/rooms/${lobbyRoomId}/presence`);
  const presenceGone = await request('POST', '/api/lobby/rooms/999999/presence', {});
  check('给不存在的房间上报会失败', presenceGone.status === 404, presenceGone.text);

  const lobbyUpdate = await request('POST', '/api/lobby/rooms', {
    title: '冒烟联机房间（改名）',
    core: 'terracotta',
    invite_code: 'U/ABCD-EFGH-IJKL-MNOP',
  });
  check('重复发布是覆盖而不是新增', lobbyUpdate.json?.room?.id === lobbyRoomId, lobbyUpdate.text);
  const lobbyAfterUpdate = await request('GET', '/api/lobby/rooms');
  check(
    '同一账号只保留一个房间',
    (lobbyAfterUpdate.json?.rooms || []).filter((room) => room.id === lobbyRoomId).length === 1,
    lobbyAfterUpdate.text,
  );

  // 未登录也能看列表，但 mine 是 false，也不能关闭房间
  await request('POST', '/api/auth/logout');
  const lobbyAnon = await request('GET', '/api/lobby/rooms');
  const anonRoom = (lobbyAnon.json?.rooms || []).find((room) => room.id === lobbyRoomId);
  check('未登录可见房间但 mine 为 false', !!anonRoom && anonRoom.mine === false, lobbyAnon.text);
  const lobbyAnonClose = await request('DELETE', `/api/lobby/rooms/${lobbyRoomId}`);
  check('未登录不能关闭房间', lobbyAnonClose.status === 401, lobbyAnonClose.text);

  // 换另一位玩家进房：房主之外的人上报后，大厅列表里就能看到「正在游玩」多了谁
  await request('POST', '/api/auth/login', { username: '普通玩家', password: 'test123456' });
  const presenceGuest = await request('POST', `/api/lobby/rooms/${lobbyRoomId}/presence`, {});
  check(
    '另一位玩家上报后出现在正在游玩里',
    (presenceGuest.json?.room?.players || []).filter((player) => !player.is_host).length === 1,
    presenceGuest.text,
  );
  const presenceLeave = await request('DELETE', `/api/lobby/rooms/${lobbyRoomId}/presence`);
  const lobbyAfterLeave = await request('GET', '/api/lobby/rooms');
  check(
    '结束游玩后大厅里不再显示这个人',
    presenceLeave.status === 200
      && (lobbyAfterLeave.json?.rooms || []).find((room) => room.id === lobbyRoomId)?.players?.length === 1,
    presenceLeave.text,
  );

  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const lobbyClose = await request('DELETE', `/api/lobby/rooms/${lobbyRoomId}`);
  check('关闭联机房间', lobbyClose.status === 200 && lobbyClose.json?.removed === true, lobbyClose.text);
  const lobbyAfterClose = await request('GET', '/api/lobby/rooms');
  check(
    '关闭后大厅不再列出',
    !(lobbyAfterClose.json?.rooms || []).some((room) => room.id === lobbyRoomId),
    lobbyAfterClose.text,
  );

  // ---------- 首页公告 ----------

  const announceList = await request('GET', '/api/admin/announcements');
  check(
    '公告列表可读',
    announceList.status === 200 && Array.isArray(announceList.json?.announcements),
    announceList.text,
  );
  check('公告文件状态可写', announceList.json?.file?.writable === true, announceList.text);

  const publishedAnnouncement = await request('POST', '/api/admin/announcements', {
    text: '冒烟测试公告：管理后台一键发布',
    link: '/download.html',
  });
  check(
    '一键发布公告',
    publishedAnnouncement.status === 200 && publishedAnnouncement.json?.announcement?.id > 0,
    publishedAnnouncement.text,
  );
  const announcementId = publishedAnnouncement.json?.announcement?.id;

  const announcementFile = path.join(tempRoot, 'announcement.json');
  const readAnnouncementFile = () => JSON.parse(fs.readFileSync(announcementFile, 'utf8'));
  const announcementJson = readAnnouncementFile();
  check(
    '公告写进官网文件并排在最前',
    announcementJson.announcements?.[0]?.text === '冒烟测试公告：管理后台一键发布',
    JSON.stringify(announcementJson),
  );
  check(
    '公告跳转链接写进官网文件',
    announcementJson.announcements?.[0]?.link === '/download.html',
    JSON.stringify(announcementJson),
  );

  const emptyAnnouncement = await request('POST', '/api/admin/announcements', { text: '   ' });
  check('空公告被拒绝', emptyAnnouncement.status === 400, emptyAnnouncement.text);
  const badLinkAnnouncement = await request('POST', '/api/admin/announcements', {
    text: '坏链接公告',
    link: 'javascript:alert(1)',
  });
  check('危险链接被拒绝', badLinkAnnouncement.status === 400, badLinkAnnouncement.text);

  const deletedAnnouncement = await request('DELETE', `/api/admin/announcements/${announcementId}`);
  check('删除公告', deletedAnnouncement.status === 200, deletedAnnouncement.text);
  const announcementAfterDelete = readAnnouncementFile();
  check(
    '删除后官网文件里不再有这条',
    !(announcementAfterDelete.announcements || []).some((item) => item.text === '冒烟测试公告：管理后台一键发布'),
    JSON.stringify(announcementAfterDelete),
  );

  // ---------- 启动重要公告 ----------

  const publishedImportant = await request('POST', '/api/admin/important-announcements', {
    title: '冒烟测试重要公告',
    content: '## 维护通知\n- 22:00 停机\n- **请提前退出游戏**',
    link: '/download.html',
  });
  check(
    '发布启动重要公告',
    publishedImportant.status === 200 && publishedImportant.json?.important?.id > 0,
    publishedImportant.text,
  );
  const importantId = publishedImportant.json?.important?.id;

  const importantFile = readAnnouncementFile();
  check(
    '重要公告正文按 Markdown 原样写入文件',
    importantFile.important?.title === '冒烟测试重要公告'
      && importantFile.important?.content === '## 维护通知\n- 22:00 停机\n- **请提前退出游戏**',
    JSON.stringify(importantFile),
  );
  check(
    '重要公告跳转链接写进文件',
    importantFile.important?.link === '/download.html',
    JSON.stringify(importantFile),
  );

  // 官网 / 论坛打开时弹的就是这个公开接口，不需要登录、也不走人机验证
  const publicImportant = await request('GET', '/api/app/important-announcement');
  check(
    '官网与论坛能读到生效中的重要公告',
    publicImportant.status === 200
      && publicImportant.json?.important?.title === '冒烟测试重要公告'
      && String(publicImportant.json?.important?.content || '').includes('维护通知'),
    publicImportant.text,
  );

  const publishedSecondImportant = await request('POST', '/api/admin/important-announcements', {
    title: '第二条重要公告',
    content: '新公告会顶替旧公告',
  });
  const secondImportantId = publishedSecondImportant.json?.important?.id;
  const importantAfterSecond = readAnnouncementFile();
  check(
    '新重要公告顶替旧的',
    importantAfterSecond.important?.title === '第二条重要公告',
    JSON.stringify(importantAfterSecond),
  );
  const publicImportantAfterSecond = await request('GET', '/api/app/important-announcement');
  check(
    '公开接口跟着换成最新一条',
    publicImportantAfterSecond.json?.important?.title === '第二条重要公告',
    publicImportantAfterSecond.text,
  );
  const importantAfterSecondList = await request('GET', '/api/admin/announcements');
  const firstInHistory = (importantAfterSecondList.json?.important || []).find((item) => item.id === importantId);
  check('旧重要公告保留在历史里并已下线', firstInHistory?.enabled === 0, importantAfterSecondList.text);

  const reenabledImportant = await request('PATCH', `/api/admin/important-announcements/${importantId}`, {
    enabled: true,
  });
  check('重新上线旧重要公告', reenabledImportant.status === 200, reenabledImportant.text);
  check(
    '上线后文件里的重要公告跟着换',
    readAnnouncementFile().important?.title === '冒烟测试重要公告',
    JSON.stringify(readAnnouncementFile()),
  );

  const emptyImportant = await request('POST', '/api/admin/important-announcements', {
    title: '空正文',
    content: '   ',
  });
  check('空重要公告正文被拒绝', emptyImportant.status === 400, emptyImportant.text);
  const badLinkImportant = await request('POST', '/api/admin/important-announcements', {
    title: '坏链接',
    content: '正文',
    link: 'javascript:alert(1)',
  });
  check('重要公告危险链接被拒绝', badLinkImportant.status === 400, badLinkImportant.text);

  await request('DELETE', `/api/admin/important-announcements/${importantId}`);
  await request('DELETE', `/api/admin/important-announcements/${secondImportantId}`);
  const importantAfterDelete = readAnnouncementFile();
  check(
    '删除重要公告后文件里不再有 important 字段',
    !importantAfterDelete.important,
    JSON.stringify(importantAfterDelete),
  );
  const publicImportantEmpty = await request('GET', '/api/app/important-announcement');
  check(
    '没有生效的重要公告时公开接口返回 null',
    publicImportantEmpty.status === 200 && publicImportantEmpty.json?.important === null,
    publicImportantEmpty.text,
  );

  await request('POST', '/api/auth/logout');
  const announceAnon = await request('POST', '/api/admin/announcements', { text: '未登录公告' });
  check('未登录不能发布公告', announceAnon.status === 401, announceAnon.text);
  await request('POST', '/api/auth/login', { username: '路人甲', password: 'test123456' });
  const announceForbidden = await request('POST', '/api/admin/announcements', { text: '普通用户公告' });
  check('普通用户不能发布公告', announceForbidden.status === 403, announceForbidden.text);

  // ---------- 好友与群聊 ----------

  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const friendReq = await request('POST', '/api/friends/requests', { username: '普通玩家' });
  check('发好友申请', friendReq.json?.status === 'pending', friendReq.text);

  await request('POST', '/api/auth/login', { username: '普通玩家', password: 'test123456' });
  const friendSnapshot = await request('GET', '/api/friends');
  const incomingId = friendSnapshot.json?.incoming?.[0]?.id;
  check('好友页能看到收到的申请', friendSnapshot.json?.incoming?.length >= 1 && incomingId > 0, friendSnapshot.text);
  const acceptReq = await request('POST', `/api/friends/requests/${incomingId}/accept`);
  check('通过好友申请', acceptReq.json?.status === 'friends', acceptReq.text);
  const playerFriends = await request('GET', '/api/friends');
  check(
    '成为好友后列表里有对方和官方客服，群字段就绪',
    (playerFriends.json?.friends || []).some((item) => item.official) &&
      (playerFriends.json?.friends || []).length >= 2 &&
      Array.isArray(playerFriends.json?.groups),
    playerFriends.text,
  );

  // 建群：不是好友的路人甲会被自动跳过
  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const createGroup = await request('POST', '/api/groups', {
    name: '冒烟测试群',
    member_ids: [second?.json?.user?.id, thirdId],
  });
  const groupId = createGroup.json?.group?.id;
  check(
    '建群成功且只拉了好友进群',
    createGroup.status === 200 && groupId > 0 && createGroup.json?.group?.member_count === 2,
    createGroup.text,
  );

  const groupOpen = await request('GET', `/api/groups/${groupId}/messages`);
  check(
    '打开群会话带成员列表和群主标记',
    groupOpen.json?.members?.length === 2 && groupOpen.json?.members?.some((item) => item.owner),
    groupOpen.text,
  );

  // 建群时的群图标：表情原样返回，打开会话也能拿到
  const iconGroup = await request('POST', '/api/groups', {
    name: '带图标的群',
    avatar: '🎮',
    member_ids: [second?.json?.user?.id],
  });
  const iconGroupId = iconGroup.json?.group?.id;
  check(
    '建群时能带表情群图标',
    iconGroup.status === 200 && iconGroup.json?.group?.avatar === '🎮',
    iconGroup.text,
  );
  const iconGroupOpen = await request('GET', `/api/groups/${iconGroupId}/messages`);
  check('打开群会话能拿到群图标', iconGroupOpen.json?.group?.avatar === '🎮', iconGroupOpen.text);

  // 群图标也能是上传到图床的站内图片地址
  const iconUpload = await fetch(`${base}/api/upload`, {
    method: 'POST',
    headers: { cookie, 'x-human-token': humanToken, 'content-type': 'image/png' },
    body: Buffer.from(PNG_BASE64, 'base64'),
  });
  const iconUploadJson = await iconUpload.json();
  const imageGroup = await request('POST', '/api/groups', {
    name: '图片图标群',
    avatar: iconUploadJson.url,
    member_ids: [second?.json?.user?.id],
  });
  check(
    '建群时能用上传的图片当图标',
    imageGroup.status === 200 && imageGroup.json?.group?.avatar === iconUploadJson.url,
    imageGroup.text,
  );
  const longIconGroup = await request('POST', '/api/groups', {
    name: '图标太长',
    avatar: '😀😀😀😀😀😀😀😀😀',
    member_ids: [second?.json?.user?.id],
  });
  check('群图标超过 8 个字符被拒', longIconGroup.status === 400, longIconGroup.text);

  const groupMsg = await request('POST', `/api/groups/${groupId}/messages`, { body: '大家晚上好' });
  check('发群消息', groupMsg.json?.message?.id > 0 && groupMsg.json?.message?.mine === true, groupMsg.text);
  const groupReply = await request('POST', `/api/groups/${groupId}/messages`, {
    body: '引用一下',
    reply_to: groupMsg.json?.message?.id,
  });
  check('群消息带回复引用摘要', groupReply.json?.message?.reply_body === '大家晚上好', groupReply.text);
  check('群消息带发送者信息', groupReply.json?.message?.sender?.id === adminId, groupReply.text);

  await request('POST', '/api/auth/login', { username: '路人甲', password: 'test123456' });
  const groupDenied = await request('GET', `/api/groups/${groupId}/messages`);
  check('不是成员看不到群会话', groupDenied.status === 403, groupDenied.text);
  const strangerGroup = await request('POST', '/api/groups', { name: '拉不进来', member_ids: [adminId] });
  check('邀请的人里没有好友时建群被拒', strangerGroup.status === 400, strangerGroup.text);

  await request('POST', '/api/auth/login', { username: '普通玩家', password: 'test123456' });
  const groupPoll = await request('GET', `/api/messages/poll?group_id=${groupId}&group_after_id=0`);
  check(
    '轮询能看到群列表、未读与新群消息',
    (groupPoll.json?.groups || []).some((item) => item.id === groupId && item.unread >= 2) &&
      (groupPoll.json?.group_messages || []).length >= 2,
    groupPoll.text,
  );
  const groupOpenPlayer = await request('GET', `/api/groups/${groupId}/messages`);
  check('成员打开群会话后未读清零', groupOpenPlayer.json?.group?.unread === 0, groupOpenPlayer.text);
  const playerGroupMsg = await request('POST', `/api/groups/${groupId}/messages`, { body: '晚上好啊' });
  check('普通成员发群消息', playerGroupMsg.status === 200, playerGroupMsg.text);
  const leaveGroup = await request('DELETE', `/api/groups/${groupId}`);
  check('普通成员退出群聊', leaveGroup.json?.dissolved === false, leaveGroup.text);
  const groupAfterLeave = await request('GET', `/api/groups/${groupId}/messages`);
  check('退出后看不到群会话', groupAfterLeave.status === 403, groupAfterLeave.text);

  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  const withdrawGroupMsg = await request('DELETE', `/api/group-messages/${groupMsg.json?.message?.id}`);
  check('撤回自己的群消息', withdrawGroupMsg.status === 200, withdrawGroupMsg.text);
  const dissolveGroup = await request('DELETE', `/api/groups/${groupId}`);
  check('群主退出即解散群聊', dissolveGroup.json?.dissolved === true, dissolveGroup.text);
  const groupGone = await request('GET', `/api/groups/${groupId}/messages`);
  check('解散后群会话返回 404', groupGone.status === 404, groupGone.text);

  // ---------- 违禁词 ----------
  // 切账号用「换回原来的 cookie」而不是反复登录：登录接口有频率限制，
  // 测试里每多登一次都会挤占后面「访问统计」那段的额度。

  const adminCookie = cookie; // 上一节结束时是管理员身份
  const emptyWord = await request('POST', '/api/admin/banned-words', { word: '   ', hours: 24 });
  check('违禁词不能为空', emptyWord.status === 400, emptyWord.text);

  const addWord = await request('POST', '/api/admin/banned-words', {
    word: '违禁词甲',
    reason: '发帖带违禁词',
    hours: 7,
  });
  check('后台添加违禁词', addWord.status === 200 && addWord.json?.word?.id > 0, addWord.text);
  const wordId = addWord.json?.word?.id;

  const dupWord = await request('POST', '/api/admin/banned-words', { word: '违禁词甲', hours: 24 });
  check('重复违禁词被拒绝', dupWord.status === 400, dupWord.text);

  const wordList = await request('GET', '/api/admin/banned-words');
  check(
    '违禁词列表带原因与封禁时长',
    (wordList.json?.words || []).some(
      (item) => item.id === wordId && item.reason === '发帖带违禁词' && item.ban_hours === 7,
    ),
    wordList.text,
  );

  const wordPlayer = await registerPlayer('违禁测试员', 'test123456', { email: 'word1@smoke.test' });
  check('违禁词测试账号注册成功', wordPlayer.status === 200 && wordPlayer.json?.user?.role === 'user', wordPlayer.text);
  const wordQuiz = await request('POST', '/api/quiz/complete', { score: 96 });
  check('违禁词测试账号通过答题', wordQuiz.json?.quiz_passed === true, wordQuiz.text);

  const cleanThread = await request('POST', '/api/threads', { board: 'general', title: '正常标题', content: '正常正文' });
  check('没命中违禁词时正常发帖', cleanThread.status === 200, cleanThread.text);

  const hitThread = await request('POST', '/api/threads', {
    board: 'general',
    title: '带违禁词的主题',
    content: '这里写了违禁词甲',
  });
  check(
    '命中违禁词的发帖被拦下',
    hitThread.status === 403 && hitThread.json?.code === 'banned_word',
    hitThread.text,
  );
  check('拦截提示带违禁原因', /发帖带违禁词/.test(hitThread.json?.error || ''), hitThread.text);

  const mutedMe = await request('GET', '/api/me');
  const mutedUser = mutedMe.json?.user;
  check('命中后账号自动禁言', mutedUser?.status === 'muted' && mutedUser?.mute_scope === 'all', mutedMe.text);
  check('禁言理由沿用违禁原因', mutedUser?.mute_reason === '发帖带违禁词', mutedMe.text);
  check(
    '禁言到期时间按设置的 7 小时',
    Math.abs(Number(mutedUser?.muted_until || 0) - (Math.floor(Date.now() / 1000) + 7 * 3600)) < 120,
    `muted_until=${mutedUser?.muted_until}`,
  );

  const blockedReply = await request('POST', `/api/threads/${threadId}/posts`, { content: '正常回复' });
  check('禁言期间正常回复也被拒', blockedReply.status === 403 && blockedReply.json?.code === 'muted', blockedReply.text);

  // 修改内容也要拦：换成永久禁言的规则再测一遍，同时验证时长填 0 的写法
  cookie = adminCookie;
  const permWord = await request('POST', '/api/admin/banned-words', {
    word: '违禁词乙',
    reason: '编辑时带违禁词',
    hours: 0,
  });
  check('添加永久禁言的违禁词', permWord.status === 200 && permWord.json?.word?.ban_hours === 0, permWord.text);
  const permWordId = permWord.json?.word?.id;

  // 注册即登录，直接换到新账号
  await registerPlayer('违禁测试员乙', 'test123456', { email: 'word2@smoke.test' });
  await request('POST', '/api/quiz/complete', { score: 96 });
  const editThread = await request('POST', '/api/threads', { board: 'general', title: '编辑测试主题', content: '正文没问题' });
  const editDetail = editThread.json?.id ? await request('GET', `/api/threads/${editThread.json.id}`) : null;
  const editPostId = editDetail?.json?.posts?.[0]?.id;
  const badEdit = await request('PATCH', `/api/posts/${editPostId}`, { content: '改成带违禁词乙' });
  check('修改回复时命中违禁词被拦下', badEdit.status === 403 && badEdit.json?.code === 'banned_word', badEdit.text);
  const permMuted = await request('GET', '/api/me');
  check(
    '永久规则命中后禁言不到期',
    permMuted.json?.user?.status === 'muted' && Number(permMuted.json?.user?.muted_until) === 0,
    permMuted.text,
  );

  // 普通账号看不到违禁词设置（这时正好是普通玩家的身份）
  const wordForbidden = await request('GET', '/api/admin/banned-words');
  check('普通玩家看不到违禁词设置', wordForbidden.status === 403, wordForbidden.text);

  cookie = adminCookie;
  const disableWord = await request('PATCH', `/api/admin/banned-words/${permWordId}`, { enabled: false });
  check('停用违禁词', disableWord.status === 200 && disableWord.json?.word?.enabled === false, disableWord.text);
  const deleteWord = await request('DELETE', `/api/admin/banned-words/${permWordId}`);
  check('删除违禁词', deleteWord.status === 200, deleteWord.text);
  const wordsAfterDelete = await request('GET', '/api/admin/banned-words');
  check(
    '删除后列表里不再有这条规则',
    !(wordsAfterDelete.json?.words || []).some((item) => item.id === permWordId),
    wordsAfterDelete.text,
  );

  // ---------- 帖子打赏与推流热榜 ----------

  // 两个同作者的新帖、互动一样，只给 A 打赏，热榜里 A 应该排在 B 前面
  await registerPlayer('热榜作者', 'test123456', { email: 'hot@smoke.test', ip: '10.9.9.9' });
  await request('POST', '/api/quiz/complete', { score: 96 });
  const hotA = await request('POST', '/api/threads', { board: 'general', title: '推流测试帖 A', content: '看推流' });
  const hotB = await request('POST', '/api/threads', { board: 'general', title: '推流测试帖 B', content: '看推流' });
  check('推流测试帖创建成功', hotA.status === 200 && hotB.status === 200, hotA.text + hotB.text);
  const hotAId = hotA.json?.id;
  const hotBId = hotB.json?.id;

  // 这时还是热榜作者本人：记下余额，顺便确认自己的帖子打赏不出去
  const authorBefore = await request('GET', '/api/points');
  const selfTip = await request('POST', `/api/threads/${hotAId}/tip`, { amount: 2 });
  check('不能打赏自己的帖子', selfTip.status === 400 && selfTip.json?.code === 'tip_self', selfTip.text);

  cookie = adminCookie;
  const checkin = await request('POST', '/api/points/check-in', {});
  check('签到拿到打赏用的方块', checkin.status === 200 && checkin.json?.points >= 10, checkin.text);

  const badTip = await request('POST', `/api/threads/${hotAId}/tip`, { amount: 1 });
  check('打赏金额太少被拒绝', badTip.status === 400 && badTip.json?.code === 'bad_tip_amount', badTip.text);

  const tip = await request('POST', `/api/threads/${hotAId}/tip`, { amount: 10 });
  check(
    '打赏成功并扣掉方块',
    tip.status === 200 && tip.json?.tip_points === 10 && tip.json?.points === checkin.json.points - 10,
    tip.text,
  );

  // 换回作者：打赏的 10 个方块应该已经到账
  await request('POST', '/api/auth/login', { username: '热榜作者', password: 'test123456' });
  const authorAfter = await request('GET', '/api/points');
  check(
    '打赏的方块转给作者',
    authorAfter.json?.points === (authorBefore.json?.points || 0) + 10,
    `${authorBefore.text} -> ${authorAfter.text}`,
  );
  cookie = adminCookie;

  const tippedDetail = await request('GET', `/api/threads/${hotAId}`);
  check('帖子详情带打赏累计', tippedDetail.json?.thread?.tip_points === 10, tippedDetail.text);

  // 公共热榜用未登录身份看：登录后是按各人口味重排的定制榜
  const signedCookie = cookie;
  cookie = '';
  const hotList = await request('GET', '/api/threads?sort=hot&per_page=60');
  cookie = signedCookie;
  check('未登录热榜不做个性化', hotList.json?.personalized === false, hotList.text);
  const hotIds = (hotList.json?.threads || []).map((item) => item.id);
  check(
    '打赏后的帖子在热榜里排在未打赏的前面',
    hotIds.indexOf(hotAId) !== -1 && hotIds.indexOf(hotAId) < hotIds.indexOf(hotBId),
    JSON.stringify(hotIds),
  );
  check('热榜分页总数与返回条数一致', hotList.json?.pagination?.total >= hotIds.length, hotList.text);

  // ---------- 定制推流：每个账号的热榜按自己的兴趣重排 ----------

  // 一个只看不改的观众 + 一个专门发两篇同质帖的作者，避免作者限流把两篇剪掉一篇
  await registerPlayer('口味测试员', 'test123456', { email: 'taste@smoke.test', ip: '10.9.9.10' });
  await registerPlayer('口味作者', 'test123456', { email: 'taste-author@smoke.test', ip: '10.9.9.12' });
  await request('POST', '/api/quiz/complete', { score: 96 });
  // 发帖有「同一 IP 每小时 12 帖」的限流，换一个来源地址避开前面测试的累计次数
  const tasteC = await request(
    'POST',
    '/api/threads',
    { board: 'chat', title: '口味测试帖 C', content: '兴趣测试' },
    { ip: '10.9.9.13' },
  );
  const tasteD = await request(
    'POST',
    '/api/threads',
    { board: 'chat', title: '口味测试帖 D', content: '兴趣测试' },
    { ip: '10.9.9.13' },
  );
  check('口味测试帖创建成功', tasteC.status === 200 && tasteD.status === 200, tasteC.text + tasteD.text);
  const tasteCId = tasteC.json?.id;
  const tasteDId = tasteD.json?.id;
  const tasteDPost = (await request('GET', `/api/threads/${tasteDId}`)).json?.posts?.[0]?.id;

  // 换到观众账号：只对 D 点赞，D 应该排到同样没互动的 C 前面
  await request('POST', '/api/auth/login', { username: '口味测试员', password: 'test123456' });
  await request('POST', `/api/posts/${tasteDPost}/like`, {});
  const tasteHot = await request('GET', '/api/threads?sort=hot&per_page=60');
  check('登录后热榜标记为个性化', tasteHot.json?.personalized === true, tasteHot.text);
  const tasteIds = (tasteHot.json?.threads || []).map((item) => item.id);
  const tasteIndexC = tasteIds.indexOf(tasteCId);
  const tasteIndexD = tasteIds.indexOf(tasteDId);
  check(
    '点赞过的帖子在定制热榜里排在同类前面',
    tasteIndexD !== -1 && tasteIndexC !== -1 && tasteIndexD < tasteIndexC,
    `D=${tasteIndexD} C=${tasteIndexC}`,
  );

  cookie = adminCookie;

  // ---------- 反馈回复邮件 ----------

  // 「口味测试员」提交一条反馈，管理员回复后结果应该发到它的邮箱
  await request('POST', '/api/auth/login', { username: '口味测试员', password: 'test123456' });
  const feedback = await request('POST', '/api/feedback', {
    type: 'bug',
    app_version: 'beta9',
    platform: 'Windows（x64）',
    description: '冒烟测试反馈：启动时闪退',
    steps: '1. 打开启动器\n2. 点启动',
  });
  check('提交反馈', feedback.status === 200 && !!feedback.json?.id, feedback.text);
  const feedbackId = feedback.json?.id;

  // 换回管理员处理，清空收件箱只认这次回复发出的信
  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });
  inbox.mails.length = 0;
  const replyText = '已在 beta9 修复，更新后即可正常启动。';
  const handled = await request('PATCH', `/api/admin/feedbacks/${feedbackId}`, {
    status: 'resolved',
    reply: replyText,
  });
  check('管理员回复反馈', handled.status === 200 && handled.json?.status === 'resolved', handled.text);

  // 邮件在后台异步发出，等它进收件箱（最多 5 秒）
  let replyMail = null;
  for (let i = 0; i < 25 && !replyMail; i += 1) {
    replyMail = inbox.mails.find((item) => item.to === 'taste@smoke.test');
    if (!replyMail) await sleep(200);
  }
  const replyMailBody = mailText(replyMail);
  check('反馈被回复后会给提交人发邮件', !!replyMail, '5 秒内没收到反馈回复邮件');
  check(
    '反馈回复邮件里有反馈标题和回复内容',
    replyMailBody.includes(replyText) && replyMailBody.includes('冒烟测试反馈：启动时闪退'),
    replyMailBody.slice(0, 200),
  );

  // 同一条回复再提交一次（比如只改状态）不应该重复发信
  inbox.mails.length = 0;
  await request('PATCH', `/api/admin/feedbacks/${feedbackId}`, { status: 'resolved', reply: replyText });
  await sleep(700);
  check(
    '同一回复不会重复发信',
    inbox.mails.length === 0,
    JSON.stringify(inbox.mails.map((item) => item.to)),
  );

  // ---------- 访问统计 ----------

  await request('GET', '/');
  await request('GET', '/board.html?slug=general');
  await request('GET', '/thread.html?id=1');
  await request('GET', '/admin.html'); // 管理后台自己不算访问量
  await request('GET', '/admin-users.html'); // 管理后台子页面也不算

  const visits = await request('GET', '/api/admin/visits?days=7');
  const visitSummary = visits.json?.summary || {};
  check('访问统计：今日浏览量', visitSummary.today?.pv >= 3, visits.text);
  check('访问统计：今日访客（日活）', visitSummary.today?.uv >= 1, visits.text);
  check('访问统计：近 30 天访客（月活）', visitSummary.month?.uv >= 1, visits.text);
  check('访问统计：累计浏览量', visitSummary.total?.pv >= 3, visits.text);
  check('访问统计：趋势图补齐到请求天数', (visits.json?.series || []).length === 7, visits.text);
  check('访问统计：今日 24 小时固定 24 条', (visits.json?.hours || []).length === 24, visits.text);
  check(
    '访问统计：热门页面里有帖子页',
    (visits.json?.pages || []).some((item) => item.path === '/thread.html'),
    visits.text,
  );
  check(
    '访问统计：管理后台浏览量不计入',
    !(visits.json?.pages || []).some((item) => item.path.startsWith('/admin')),
    visits.text,
  );
  check(
    '访问统计：人机验证页浏览量不计入',
    !(visits.json?.pages || []).some((item) => item.path === '/verify.html'),
    visits.text,
  );

  await request('POST', '/api/auth/logout', {});
  const visitsAnon = await request('GET', '/api/admin/visits');
  check('访问统计：未登录看不到', visitsAnon.status === 401, visitsAnon.text);
  await request('POST', '/api/auth/login', { username: '测试管理员', password: 'test123456' });

  const notFoundPage = await request('GET', '/no-such-page');
  check('未知页面返回 404 页面', notFoundPage.status === 404);

  // ---------- 找回账号 ----------
  const recoveryEmail = 'recover@smoke.test';
  const recoveryOldPass = 'recover123456';
  const recoveryNewPass = 'newrecover456';
  const recoveryUser = await registerPlayer('找回测试员', recoveryOldPass, {
    email: recoveryEmail,
    // 注册限流按 IP 算，整轮测试已经注册了不少账号，这里换个来源
    ip: '10.9.9.240',
  });
  check('找回账号：测试账号注册成功', recoveryUser.status === 200, recoveryUser.text);

  // ---------- 入站答题不再是发帖门槛 ----------
  const noQuizMe = await request('GET', '/api/me');
  check('新账号还没答过入站答题', noQuizMe.json?.user?.quiz_passed === false, noQuizMe.text);
  const noQuizThread = await request('POST', '/api/threads', {
    board: 'general',
    title: '没答题也能发帖',
    content: '入站答题不再作为发帖门槛。',
  });
  check('没通过入站答题也能发帖', noQuizThread.status === 200 && noQuizThread.json?.id > 0, noQuizThread.text);
  const noQuizReply = noQuizThread.json?.id
    ? await request('POST', `/api/threads/${noQuizThread.json.id}/posts`, { content: '没通过入站答题也能回复' })
    : { status: 0, text: '' };
  check('没通过入站答题也能回复', noQuizReply.status === 200, noQuizReply.text);

  const recoverUnknown = await request('POST', '/api/auth/recover/code', {
    email: 'nobody@smoke.test',
  });
  check(
    '找回账号：没绑定的邮箱被拒绝',
    recoverUnknown.status === 400 && recoverUnknown.json?.code === 'email_not_found',
    recoverUnknown.text,
  );

  inbox.mails.length = 0;
  const recoverSent = await request('POST', '/api/auth/recover/code', { email: recoveryEmail });
  check(
    '找回账号：验证码发到绑定邮箱并带回账号名',
    recoverSent.status === 200 && recoverSent.json?.username === '找回测试员',
    recoverSent.text,
  );
  const recoverCode = emailCodeFor(inbox.mails, recoveryEmail);
  check(
    '找回账号：邮件里写了账号名和验证码',
    !!recoverCode && mailText(inbox.mails.find((item) => item.to === recoveryEmail)).includes('找回测试员'),
    mailText(inbox.mails.find((item) => item.to === recoveryEmail)).slice(0, 160),
  );

  const wrongRecover = await request('POST', '/api/auth/recover/reset', {
    email: recoveryEmail,
    code: recoverCode === '000000' ? '111111' : '000000',
    password: recoveryNewPass,
  });
  check(
    '找回账号：验证码不对时被拒绝',
    wrongRecover.status === 400 && wrongRecover.json?.code === 'email_code_invalid',
    wrongRecover.text,
  );

  // 上面那次输错会消耗一次尝试，但验证码本身还有效，接着用真码重设
  const recoverReset = await request('POST', '/api/auth/recover/reset', {
    email: recoveryEmail,
    code: recoverCode,
    password: recoveryNewPass,
  });
  check(
    '找回账号：重设密码后直接登录，邮箱顺手标记为已验证',
    recoverReset.status === 200 &&
      recoverReset.json?.user?.username === '找回测试员' &&
      recoverReset.json?.user?.email_verified === true,
    recoverReset.text,
  );

  const oldPassLogin = await request('POST', '/api/auth/login', {
    username: '找回测试员',
    password: recoveryOldPass,
  });
  check(
    '找回账号：旧密码登不上了',
    oldPassLogin.status === 400 && oldPassLogin.json?.code === 'bad_credentials',
    oldPassLogin.text,
  );

  const newPassLogin = await request('POST', '/api/auth/login', {
    username: '找回测试员',
    password: recoveryNewPass,
  });
  check(
    '找回账号：新密码能登录',
    newPassLogin.status === 200 && newPassLogin.json?.user?.username === '找回测试员',
    newPassLogin.text,
  );

  const reusedCode = await request('POST', '/api/auth/recover/reset', {
    email: recoveryEmail,
    code: recoverCode,
    password: 'another123',
  });
  check(
    '找回账号：验证码用过就作废',
    reusedCode.status === 400 && reusedCode.json?.code === 'email_code_invalid',
    reusedCode.text,
  );

  // ---------- 安全加固：强制 CSP / 上传文件防脚本执行 / 隐藏文件 ----------
  const homePage = await request('GET', '/');
  const homeCsp = homePage.headers.get('content-security-policy') || '';
  const homeNonce = /'nonce-([^']+)'/.exec(homeCsp)?.[1] || '';
  const inlineWithoutNonce = [...homePage.text.matchAll(/<script(?![^>]*\bsrc\s*=)([^>]*)>/gi)].filter(
    (match) => !homeNonce || !match[1].includes(`nonce="${homeNonce}"`),
  );
  check(
    '安全：首页发强制 CSP 且内联脚本都带同一个 nonce',
    homePage.status === 200 &&
      homeCsp.includes("default-src 'self'") &&
      !!homeNonce &&
      !/script-src[^;]*unsafe-inline/.test(homeCsp) &&
      inlineWithoutNonce.length === 0,
    `nonce=${!!homeNonce} missing=${inlineWithoutNonce.length} csp=${homeCsp.slice(0, 160)}`,
  );

  const badPath = await request('GET', '/api/threads/%E0%A4%A');
  check('安全：坏编码的路径参数返回 400 而不是 500', badPath.status === 400, `${badPath.status}`);

  const hiddenFile = await request('GET', '/uploads/.env');
  check('安全：上传目录里的隐藏文件不对外', hiddenFile.status === 404, `${hiddenFile.status}`);

  const evilUpload = await fetch(`${base}/api/upload/chat`, {
    method: 'POST',
    headers: {
      cookie,
      'x-human-token': humanToken,
      'x-file-name': encodeURIComponent('evil.html'),
      'content-type': 'application/octet-stream',
    },
    body: '<script>alert(document.cookie)</script>',
  });
  const evilJson = await evilUpload.json().catch(() => ({}));
  const evilFile = evilJson.url ? await request('GET', evilJson.url) : null;
  check(
    '安全：聊天里上传的 .html 被强制当附件下载且套 CSP sandbox',
    evilUpload.status === 200 &&
      !!evilFile &&
      evilFile.status === 200 &&
      (evilFile.headers.get('content-type') || '').startsWith('application/octet-stream') &&
      /^attachment/i.test(evilFile.headers.get('content-disposition') || '') &&
      (evilFile.headers.get('content-security-policy') || '').includes('sandbox'),
    `upload=${evilUpload.status} file=${evilFile?.status || '-'} type=${evilFile?.headers?.get('content-type') || '-'} disp=${evilFile?.headers?.get('content-disposition') || '-'}`,
  );

  const imageFile = uploadJson?.url ? await request('GET', uploadJson.url) : null;
  check(
    '安全：正常图片仍按 image/png 内联显示',
    imageFile?.status === 200 && (imageFile.headers.get('content-type') || '').startsWith('image/png'),
    `file=${imageFile?.status || '-'} type=${imageFile?.headers?.get('content-type') || '-'}`,
  );

  const summary = results.filter((item) => !item.ok);
  console.log(`\n${results.length - summary.length}/${results.length} 项通过`);
  if (summary.length > 0) {
    console.log('失败项：');
    for (const item of summary) console.log(` - ${item.name} ${item.detail}`);
    process.exitCode = 1;
  }

  // 显式收尾，避免残留的子进程 / 连接让脚本卡住
  cleanup();
  process.exit(process.exitCode || 0);
}

main().catch((error) => {
  console.error('冒烟测试异常：', error);
  process.exitCode = 1;
});
