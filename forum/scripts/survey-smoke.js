/**
 * 问卷调研端到端冒烟测试：临时库 → 起服务 → 管理员登录 → 发布问卷 →
 * 启动器取题 → 校验必答 / 选项 → 提交 → 防重复 → 后台看汇总 → 结束 / 删除。
 *
 * 用法：npm run survey:smoke
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-survey-smoke-'));
const dbPath = path.join(tempRoot, 'forum.db');
const adminUser = 'surveysmoke';
const adminPass = 'survey-smoke-pass-123';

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

let child = null;
let base = '';

/** 先等子进程真正退出，再删临时目录，Windows 上数据库文件还被占用时删不掉 */
async function stopChild() {
  if (!child) return;
  const proc = child;
  child = null;
  await new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    proc.once('exit', done);
    proc.kill();
    setTimeout(done, 1500);
  });
}

async function waitReady() {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) return;
    } catch {
      /* 还没起来 */
    }
    await sleep(150);
  }
  throw new Error('论坛服务没有在 15 秒内启动');
}

async function api(method, pathname, { body, cookie } = {}) {
  const response = await fetch(`${base}${pathname}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(cookie ? { cookie } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  return { status: response.status, data, response };
}

async function main() {
  const port = await freePort();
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
      HUMAN_CHECK: '0',
      REGISTER_EMAIL_REQUIRED: '0',
      ADMIN_BOOTSTRAP_USER: adminUser,
      ADMIN_BOOTSTRAP_PASS: adminPass,
      SUPPORT_EMAIL: '',
      SMTP_HOST: '',
      PAY_ENABLED: '0',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });
  await waitReady();

  const login = await api('POST', '/api/auth/login', {
    body: { username: adminUser, password: adminPass },
  });
  assert.equal(login.status, 200, JSON.stringify(login.data));
  const cookie = (login.response.headers.getSetCookie ? login.response.headers.getSetCookie() : [login.response.headers.get('set-cookie') || ''])
    .map((item) => (item || '').split(';')[0])
    .find((item) => item.startsWith('bbf_sid='));
  assert.ok(cookie, '管理员登录后没有拿到会话 Cookie');

  // 未登录的管理接口必须被挡住
  const denied = await api('GET', '/api/admin/surveys');
  assert.equal(denied.status, 401);

  // 还没发布时，启动器拿到 null
  const empty = await api('GET', '/api/app/surveys/active?client_id=client-a');
  assert.equal(empty.status, 200);
  assert.equal(empty.data.survey, null);
  assert.equal(empty.data.submitted, false);

  const questions = [
    { type: 'single', title: '你主要玩哪个版本？', description: '', required: true, options: ['Java 版', '基岩版', '两个都玩'] },
    { type: 'multiple', title: '你最常使用哪些功能？', required: false, options: ['整合包', '模组', '皮肤', '联机大厅'] },
    { type: 'text', title: '你希望启动器改进什么？', required: false, description: '' },
    { type: 'textarea', title: '其它建议', required: false },
    { type: 'rating', title: '整体满意度', required: true },
  ];

  const created = await api('POST', '/api/admin/surveys', {
    cookie,
    body: { title: '方块盒子体验调研', description: '两分钟说说你的使用感受', questions, status: 'active' },
  });
  assert.equal(created.status, 200, JSON.stringify(created.data));
  const survey = created.data.survey;
  assert.equal(survey.status, 'active');
  assert.equal(survey.questions.length, 5);
  assert.deepEqual(survey.questions.map((item) => item.id), ['q1', 'q2', 'q3', 'q4', 'q5']);
  assert.equal(survey.questions[2].max_length, 500);
  assert.equal(survey.questions[3].max_length, 2000);

  // 启动器取题：选项只下发文字，答案提交下标
  const active = await api('GET', '/api/app/surveys/active?client_id=client-a');
  assert.equal(active.status, 200);
  assert.equal(active.data.survey.id, survey.id);
  assert.equal(active.data.survey.questions[0].options.length, 3);

  // 必答题没答 → 400，不能写进库
  const missing = await api('POST', `/api/app/surveys/${survey.id}/responses`, {
    body: { client_id: 'client-a', answers: [{ id: 'q1', value: 0 }] },
  });
  assert.equal(missing.status, 400);
  assert.match(String(missing.data.error), /评分|至少|还没有/);

  // 选项越界 → 400
  const badOption = await api('POST', `/api/app/surveys/${survey.id}/responses`, {
    body: { client_id: 'client-a', answers: [{ id: 'q1', value: 9 }, { id: 'q5', value: 5 }] },
  });
  assert.equal(badOption.status, 400);

  // 正常交卷
  const good = await api('POST', `/api/app/surveys/${survey.id}/responses`, {
    body: {
      client_id: 'client-a',
      answers: [
        { id: 'q1', value: 0 },
        { id: 'q2', value: [0, 2] },
        { id: 'q3', value: '希望启动更快' },
        { id: 'q4', value: '皮肤站也可以加搜索' },
        { id: 'q5', value: 4 },
      ],
    },
  });
  assert.equal(good.status, 200, JSON.stringify(good.data));
  assert.equal(good.data.ok, true);

  // 同一个客户端再取题 / 交卷都不能重复
  const afterSubmit = await api('GET', '/api/app/surveys/active?client_id=client-a');
  assert.equal(afterSubmit.data.survey, null);
  assert.equal(afterSubmit.data.submitted, true);
  const duplicate = await api('POST', `/api/app/surveys/${survey.id}/responses`, {
    body: { client_id: 'client-a', answers: [] },
  });
  assert.equal(duplicate.status, 409);

  // 另一个客户端还能正常取题和交卷
  const other = await api('GET', '/api/app/surveys/active?client_id=client-b');
  assert.equal(other.data.survey.id, survey.id);
  const second = await api('POST', `/api/app/surveys/${survey.id}/responses`, {
    body: {
      client_id: 'client-b',
      answers: [
        { id: 'q1', value: 2 },
        { id: 'q5', value: 5 },
      ],
    },
  });
  assert.equal(second.status, 200);

  // 后台列表 + 汇总
  const list = await api('GET', '/api/admin/surveys', { cookie });
  assert.equal(list.status, 200);
  assert.equal(list.data.active_id, survey.id);
  assert.equal(list.data.surveys[0].response_count, 2);

  const results = await api('GET', `/api/admin/surveys/${survey.id}/responses`, { cookie });
  assert.equal(results.status, 200);
  assert.equal(results.data.total, 2);
  const rating = results.data.summary.find((item) => item.id === 'q5');
  assert.equal(rating.type, 'rating');
  assert.equal(rating.average, 4.5);
  const single = results.data.summary.find((item) => item.id === 'q1');
  assert.equal(single.options[0].count, 1);
  assert.equal(single.options[2].count, 1);
  const multiple = results.data.summary.find((item) => item.id === 'q2');
  assert.equal(multiple.options[0].count, 1);
  assert.equal(multiple.options[2].count, 1);
  const textSummary = results.data.summary.find((item) => item.id === 'q3');
  assert.ok(textSummary.answers.includes('希望启动更快'));
  assert.ok(results.data.responses[0].user === null);

  // 再发布一份：旧的自动结束
  const secondSurvey = await api('POST', '/api/admin/surveys', {
    cookie,
    body: {
      title: '第二份问卷',
      description: '',
      questions: [{ type: 'text', title: '一句话建议', required: false }],
      status: 'active',
    },
  });
  assert.equal(secondSurvey.status, 200);
  const oldAfterPublish = await api('GET', '/api/admin/surveys', { cookie });
  const old = oldAfterPublish.data.surveys.find((item) => item.id === survey.id);
  assert.equal(old.status, 'closed');
  assert.equal(oldAfterPublish.data.active_id, secondSurvey.data.survey.id);

  // 已经结束的问卷，启动器拿不到
  const activeAfterPublish = await api('GET', '/api/app/surveys/active?client_id=client-c');
  assert.equal(activeAfterPublish.data.survey.id, secondSurvey.data.survey.id);

  // 草稿可以改，发布后不能再改题目
  const draft = await api('POST', '/api/admin/surveys', {
    cookie,
    body: {
      title: '草稿问卷',
      description: '',
      questions: [{ type: 'single', title: '选择一项', required: true, options: ['A', 'B'] }],
      status: 'draft',
    },
  });
  assert.equal(draft.status, 200);
  const edited = await api('PATCH', `/api/admin/surveys/${draft.data.survey.id}`, {
    cookie,
    body: { title: '改过标题的草稿', questions: [{ type: 'rating', title: '打个分', required: true }] },
  });
  assert.equal(edited.status, 200, JSON.stringify(edited.data));
  assert.equal(edited.data.survey.title, '改过标题的草稿');
  assert.equal(edited.data.survey.questions[0].type, 'rating');
  const publishedDraft = await api('PATCH', `/api/admin/surveys/${draft.data.survey.id}`, {
    cookie,
    body: { status: 'active' },
  });
  assert.equal(publishedDraft.status, 200);
  const editPublished = await api('PATCH', `/api/admin/surveys/${draft.data.survey.id}`, {
    cookie,
    body: { title: '发布后还改' },
  });
  assert.equal(editPublished.status, 400);

  // 删除问卷连同答卷一起清掉
  const removed = await api('DELETE', `/api/admin/surveys/${survey.id}`, { cookie });
  assert.equal(removed.status, 200);
  const missingResults = await api('GET', `/api/admin/surveys/${survey.id}/responses`, { cookie });
  assert.equal(missingResults.status, 404);

  console.log('PASS  问卷调研全链路（发布 / 取题 / 校验 / 交卷 / 防重复 / 汇总 / 结束 / 删除）');
}

try {
  await main();
} catch (error) {
  console.error('FAIL', error && error.stack ? error.stack : error);
  process.exitCode = 1;
} finally {
  await stopChild();
  try {
    fs.rmSync(tempRoot, { recursive: true, force: true });
  } catch {
    /* Windows 偶尔还差一拍才释放文件；临时目录留着不影响测试结果 */
  }
}
