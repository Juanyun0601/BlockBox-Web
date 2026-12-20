/**
 * 问卷调研：管理后台发起，方块盒子启动器在右下角弹窗收取反馈。
 *
 * 一道题支持单选、多选、单行文本、多行文本和 1–5 星评分；答案里的选项
 * 存下标而不是文字，问卷发布后就不再允许改题目，避免历史答案错位。
 * 同一时间只有一份问卷处于 active（进行中），发布新问卷会自动结束旧的。
 */
import { db, now, transaction } from '../db.js';
import { badRequest, conflict, notFound } from './http.js';

export const MAX_QUESTIONS = 30;
export const MAX_OPTIONS = 30;

const STATUSES = new Set(['draft', 'active', 'closed']);
const QUESTION_TYPES = {
  single: { label: '单选', choice: true },
  multiple: { label: '多选', choice: true },
  text: { label: '单行文本', choice: false, maxLength: 500 },
  textarea: { label: '多行文本', choice: false, maxLength: 2000 },
  rating: { label: '星级评分', choice: false, max: 5 },
};

/** 压掉首尾空白与零宽字符，保留换行的地方由调用方决定 */
function cleanLine(value) {
  return String(value == null ? '' : value)
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** 多行文本：只统一换行，不把段落压成一行 */
function cleanMultiline(value) {
  return String(value == null ? '' : value)
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\r\n?/g, '\n')
    .trim();
}

function sliceText(value, max) {
  // 按字符（码点）截断，避免把 emoji 之类切成半个代理对
  const text = String(value == null ? '' : value);
  return Array.from(text).slice(0, max).join('');
}

function lengthOf(value) {
  return Array.from(String(value == null ? '' : value)).length;
}

function parseJsonArray(value) {
  try {
    const parsed = JSON.parse(String(value || '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/** 把管理端提交的题目洗成固定结构，id 按顺序生成，前端不能自己指定 */
function normalizeQuestions(raw) {
  if (!Array.isArray(raw)) throw badRequest('题目格式不正确');
  if (raw.length < 1) throw badRequest('至少要有一道题目');
  if (raw.length > MAX_QUESTIONS) throw badRequest(`一份问卷最多 ${MAX_QUESTIONS} 道题`);

  return raw.map((item, index) => {
    const source = item && typeof item === 'object' ? item : {};
    const type = String(source.type || '').trim();
    const meta = QUESTION_TYPES[type];
    if (!meta) throw badRequest(`第 ${index + 1} 题的题型不支持`);

    const title = sliceText(cleanLine(source.title).replace(/\s+/g, ' '), 200);
    if (!title) throw badRequest(`第 ${index + 1} 题还没有填写题目`);

    const description = sliceText(cleanMultiline(source.description), 300);
    const required = source.required === true || source.required === 1 || source.required === '1';

    const question = {
      id: `q${index + 1}`,
      type,
      title,
      description,
      required,
    };

    if (meta.choice) {
      if (!Array.isArray(source.options)) throw badRequest(`第 ${index + 1} 题需要填写选项`);
      const options = [];
      const seen = new Set();
      for (const option of source.options) {
        const label = sliceText(cleanLine(option), 100);
        if (!label) continue;
        if (seen.has(label)) continue;
        seen.add(label);
        options.push(label);
      }
      if (options.length < 2) throw badRequest(`第 ${index + 1} 题至少要有两个选项`);
      if (options.length > MAX_OPTIONS) throw badRequest(`第 ${index + 1} 题最多 ${MAX_OPTIONS} 个选项`);
      question.options = options;
    } else if (type === 'rating') {
      question.options = [];
      question.max = 5;
    } else {
      question.options = [];
      question.maxLength = meta.maxLength;
    }
    return question;
  });
}

function normalizeSurveyInput(body, { requireAll = true } = {}) {
  const source = body && typeof body === 'object' ? body : {};
  const result = {};

  if (requireAll || source.title !== undefined) {
    const title = sliceText(cleanLine(source.title), 80);
    if (!title) throw badRequest('问卷标题不能为空');
    result.title = title;
  }
  if (requireAll || source.description !== undefined) {
    result.description = sliceText(cleanMultiline(source.description), 2000);
  }
  if (requireAll || source.questions !== undefined) {
    result.questions = normalizeQuestions(source.questions);
  }
  return result;
}

function rowQuestions(row) {
  return parseJsonArray(row.questions);
}

function responseCount(surveyId) {
  return (
    db.prepare('SELECT COUNT(*) AS n FROM survey_responses WHERE survey_id = ?').get(surveyId).n || 0
  );
}

function adminSurvey(row) {
  if (!row) return null;
  const questions = rowQuestions(row).map((question) => ({
    id: question.id,
    type: question.type,
    title: question.title,
    description: question.description || '',
    required: !!question.required,
    options: Array.isArray(question.options) ? question.options : [],
    // 对管理界面统一用下划线字段，和接口其它字段保持同一种写法
    max_length: question.maxLength || QUESTION_TYPES[question.type]?.maxLength || 0,
    max: question.max || 0,
  }));
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    questions,
    question_count: questions.length,
    status: row.status,
    response_count: responseCount(row.id),
    created_by: row.created_by || '',
    created_at: row.created_at,
    updated_at: row.updated_at,
    published_at: row.published_at || 0,
    closed_at: row.closed_at || 0,
  };
}

function getSurveyRow(id) {
  const numeric = Number(id);
  if (!Number.isInteger(numeric) || numeric <= 0) throw notFound('问卷不存在');
  return db.prepare('SELECT * FROM surveys WHERE id = ?').get(numeric);
}

export function listSurveys() {
  const rows = db.prepare('SELECT * FROM surveys ORDER BY created_at DESC, id DESC').all();
  return rows.map(adminSurvey);
}

export function createSurvey(body, admin) {
  const input = normalizeSurveyInput(body);
  const status = body && body.status === 'active' ? 'active' : 'draft';
  const timestamp = now();
  const creator = admin ? admin.display_name || admin.username || '' : '';

  const id = transaction(() => {
    if (status === 'active') {
      db.prepare("UPDATE surveys SET status = 'closed', closed_at = ?, updated_at = ? WHERE status = 'active'")
        .run(timestamp, timestamp);
    }
    const info = db
      .prepare(
        `INSERT INTO surveys (title, description, questions, status, created_by, created_at, updated_at, published_at, closed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.title,
        input.description || '',
        JSON.stringify(input.questions),
        status,
        sliceText(creator, 40),
        timestamp,
        timestamp,
        status === 'active' ? timestamp : 0,
        0,
      );
    return Number(info.lastInsertRowid);
  });

  return adminSurvey(getSurveyRow(id));
}

/** 修改草稿内容；已发布过的问卷不允许改题目，避免已有答卷对不上 */
export function updateSurvey(id, body) {
  const row = getSurveyRow(id);
  if (!row) throw notFound('问卷不存在');
  if (row.status !== 'draft') {
    throw badRequest('问卷已经发布，不能再改题目；需要调整请结束当前问卷后重新发起');
  }

  const current = {
    title: row.title,
    description: row.description || '',
    questions: rowQuestions(row),
  };
  const input = normalizeSurveyInput(body, { requireAll: false });
  const next = { ...current };
  if (body && body.title !== undefined) next.title = input.title;
  if (body && body.description !== undefined) next.description = input.description || '';
  if (body && body.questions !== undefined) next.questions = input.questions;

  db.prepare('UPDATE surveys SET title = ?, description = ?, questions = ?, updated_at = ? WHERE id = ?').run(
    next.title,
    next.description,
    JSON.stringify(next.questions),
    now(),
    row.id,
  );
  return adminSurvey(getSurveyRow(row.id));
}

function setActive(row) {
  const timestamp = now();
  return transaction(() => {
    db.prepare(
      "UPDATE surveys SET status = 'closed', closed_at = ?, updated_at = ? WHERE status = 'active' AND id != ?",
    ).run(timestamp, timestamp, row.id);
    db.prepare(
      `UPDATE surveys
          SET status = 'active', published_at = CASE WHEN published_at > 0 THEN published_at ELSE ? END,
              closed_at = 0, updated_at = ?
        WHERE id = ?`,
    ).run(timestamp, timestamp, row.id);
  });
}

/** 切换状态：草稿/已结束可以发布，进行中可以结束，没收到答卷的已结束问卷能退回草稿继续改 */
export function setSurveyStatus(id, status) {
  const row = getSurveyRow(id);
  if (!row) throw notFound('问卷不存在');
  if (!STATUSES.has(status)) throw badRequest('问卷状态不正确');

  if (status === 'draft') {
    if (row.status !== 'closed') throw badRequest('只有已结束且还没有答卷的问卷才能退回编辑');
    if (responseCount(row.id) > 0) throw badRequest('这份问卷已经收到答卷，不能再退回编辑');
    const timestamp = now();
    db.prepare("UPDATE surveys SET status = 'draft', closed_at = 0, updated_at = ? WHERE id = ?").run(
      timestamp,
      row.id,
    );
  } else if (status === 'active') {
    if (row.status === 'active') return adminSurvey(row);
    if (row.status === 'draft' && rowQuestions(row).length === 0) throw badRequest('问卷还没有题目，不能发布');
    setActive(row);
  } else if (status === 'closed') {
    if (row.status === 'closed') return adminSurvey(row);
    if (row.status !== 'active') throw badRequest('只有进行中的问卷才能结束');
    const timestamp = now();
    db.prepare("UPDATE surveys SET status = 'closed', closed_at = ?, updated_at = ? WHERE id = ?").run(
      timestamp,
      timestamp,
      row.id,
    );
  }
  return adminSurvey(getSurveyRow(row.id));
}

export function removeSurvey(id) {
  const row = getSurveyRow(id);
  if (!row) throw notFound('问卷不存在');
  db.prepare('DELETE FROM surveys WHERE id = ?').run(row.id);
}

/** 启动器要的问卷：隐藏选项之外的内部字段，也不带已收答卷数量 */
function publicSurvey(row) {
  const questions = rowQuestions(row).map((question) => ({
    id: question.id,
    type: question.type,
    title: question.title,
    description: question.description || '',
    required: !!question.required,
    options: Array.isArray(question.options) ? question.options : [],
    max_length: question.maxLength || QUESTION_TYPES[question.type]?.maxLength || 0,
    max: question.max || 0,
  }));
  return {
    id: row.id,
    title: row.title,
    description: row.description || '',
    questions,
    updated_at: row.updated_at,
    published_at: row.published_at || 0,
  };
}

function findResponse(surveyId, { userId = 0, clientId = '' } = {}) {
  if (userId) {
    const byUser = db.prepare('SELECT id FROM survey_responses WHERE survey_id = ? AND user_id = ? LIMIT 1').get(
      surveyId,
      userId,
    );
    if (byUser) return byUser;
  }
  if (clientId) {
    const byClient = db
      .prepare('SELECT id FROM survey_responses WHERE survey_id = ? AND client_id = ? LIMIT 1')
      .get(surveyId, clientId);
    if (byClient) return byClient;
  }
  return null;
}

/** 客户端取当前进行中的问卷；已经交过卷的客户端会拿到 submitted=true */
export function getActiveSurveyFor({ userId = 0, clientId = '' } = {}) {
  const row = db.prepare("SELECT * FROM surveys WHERE status = 'active' ORDER BY published_at DESC, id DESC LIMIT 1").get();
  if (!row) return { survey: null, submitted: false };
  if (findResponse(row.id, { userId, clientId })) return { survey: null, submitted: true };
  return { survey: publicSurvey(row), submitted: false };
}

function normalizeAnswer(question, rawValue, index) {
  const meta = QUESTION_TYPES[question.type];
  const emptyValue = rawValue === undefined || rawValue === null;

  if (question.type === 'single') {
    if (emptyValue || rawValue === '') {
      if (question.required) throw badRequest(`第 ${index + 1} 题「${question.title}」还没有选择`);
      return null;
    }
    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 0 || value >= question.options.length) {
      throw badRequest(`第 ${index + 1} 题「${question.title}」的选项不正确`);
    }
    return value;
  }

  if (question.type === 'multiple') {
    const list = emptyValue ? [] : rawValue;
    if (!Array.isArray(list)) throw badRequest(`第 ${index + 1} 题「${question.title}」的答案格式不正确`);
    const values = [];
    for (const item of list) {
      const value = Number(item);
      if (!Number.isInteger(value) || value < 0 || value >= question.options.length) {
        throw badRequest(`第 ${index + 1} 题「${question.title}」的选项不正确`);
      }
      if (!values.includes(value)) values.push(value);
    }
    if (question.required && values.length === 0) {
      throw badRequest(`第 ${index + 1} 题「${question.title}」至少选一项`);
    }
    if (values.length === 0) return null;
    values.sort((a, b) => a - b);
    return values;
  }

  if (question.type === 'rating') {
    if (emptyValue || rawValue === '') {
      if (question.required) throw badRequest(`第 ${index + 1} 题「${question.title}」还没有评分`);
      return null;
    }
    const value = Number(rawValue);
    if (!Number.isInteger(value) || value < 1 || value > 5) {
      throw badRequest(`第 ${index + 1} 题「${question.title}」的评分需要在 1–5 星之间`);
    }
    return value;
  }

  const isLong = question.type === 'textarea';
  const text = isLong ? cleanMultiline(rawValue) : cleanLine(rawValue);
  if (!text) {
    if (question.required) throw badRequest(`第 ${index + 1} 题「${question.title}」还没有填写`);
    return null;
  }
  const limit = meta?.maxLength || (isLong ? 2000 : 500);
  if (lengthOf(text) > limit) {
    throw badRequest(`第 ${index + 1} 题「${question.title}」最多 ${limit} 个字`);
  }
  return text;
}

function normalizeAnswers(questions, rawAnswers) {
  if (!Array.isArray(rawAnswers)) throw badRequest('答案格式不正确');
  const byId = new Map();
  for (const item of rawAnswers) {
    if (!item || typeof item !== 'object') continue;
    const id = String(item.id || '');
    if (id) byId.set(id, item.value);
  }

  const answers = [];
  questions.forEach((question, index) => {
    // 没有这道题时按空答案处理，必答题会在 normalizeAnswer 里拦下
    const value = normalizeAnswer(question, byId.get(question.id), index);
    if (value !== null) answers.push({ id: question.id, value });
  });
  return answers;
}

function cleanClientId(value) {
  return sliceText(cleanLine(value), 120);
}

/** 客户端交卷：按客户端标识 + 登录账号双重去重，同一份问卷每人只收一次 */
export function submitSurvey(id, body, user) {
  const row = getSurveyRow(id);
  if (!row) throw notFound('问卷不存在');
  if (row.status !== 'active') throw badRequest('这份问卷已经结束，感谢你的关注');

  const clientId = cleanClientId(body && body.client_id);
  const userId = user && user.id ? Number(user.id) : 0;
  if (!clientId && !userId) throw badRequest('缺少客户端标识，请升级方块盒子后再试');

  if (findResponse(row.id, { userId, clientId })) {
    throw conflict('你已经提交过这份问卷了，感谢你的反馈');
  }

  const questions = rowQuestions(row);
  const answers = normalizeAnswers(questions, body && body.answers);
  const timestamp = now();

  try {
    db.prepare(
      `INSERT INTO survey_responses (survey_id, user_id, client_id, answers, created_at)
       VALUES (?, ?, ?, ?, ?)`,
    ).run(row.id, userId, clientId, JSON.stringify(answers), timestamp);
  } catch (error) {
    // 两个请求同时交卷时，唯一索引兜底；并发下另一条已经写进去了
    if (String(error && error.message).includes('UNIQUE')) {
      throw conflict('你已经提交过这份问卷了，感谢你的反馈');
    }
    throw error;
  }

  return { ok: true, message: '问卷已提交，感谢你的反馈' };
}

function answerMap(answers) {
  const map = new Map();
  for (const item of answers) {
    if (item && typeof item === 'object') map.set(String(item.id || ''), item.value);
  }
  return map;
}

function displayValue(question, value) {
  if (value === undefined || value === null) return '';
  if (question.type === 'single') return question.options[Number(value)] || '';
  if (question.type === 'multiple') {
    return (Array.isArray(value) ? value : [])
      .map((index) => question.options[Number(index)] || '')
      .filter(Boolean)
      .join('、');
  }
  if (question.type === 'rating') return `${Number(value)} 星`;
  return String(value);
}

function summarize(question, answers) {
  const summary = { id: question.id, type: question.type, title: question.title };
  if (question.type === 'single' || question.type === 'multiple') {
    const counts = question.options.map((label) => ({ label, count: 0 }));
    let answered = 0;
    for (const value of answers) {
      if (value === undefined || value === null) continue;
      const picked = question.type === 'single' ? [value] : Array.isArray(value) ? value : [];
      let hit = false;
      for (const index of picked) {
        const target = counts[Number(index)];
        if (!target) continue;
        target.count += 1;
        hit = true;
      }
      if (hit) answered += 1;
    }
    summary.answered = answered;
    summary.options = counts.map((item) => ({
      ...item,
      percent: answered > 0 ? Math.round((item.count / answered) * 100) : 0,
    }));
    return summary;
  }

  if (question.type === 'rating') {
    const counts = [1, 2, 3, 4, 5].map((star) => ({ star, count: 0 }));
    let sum = 0;
    let rated = 0;
    for (const value of answers) {
      const star = Number(value);
      if (!Number.isInteger(star) || star < 1 || star > 5) continue;
      counts[star - 1].count += 1;
      sum += star;
      rated += 1;
    }
    summary.answered = rated;
    summary.average = rated > 0 ? Math.round((sum / rated) * 10) / 10 : 0;
    summary.options = counts;
    return summary;
  }

  const texts = [];
  for (const value of answers) {
    const text = String(value == null ? '' : value).trim();
    if (text) texts.push(text);
  }
  summary.answered = texts.length;
  summary.answers = texts.slice(0, 500).map((text) => sliceText(text, 2000));
  return summary;
}

/** 管理后台看某份问卷的答卷汇总 + 最近 500 条明细 */
export function getSurveyResponses(id) {
  const row = getSurveyRow(id);
  if (!row) throw notFound('问卷不存在');
  const survey = adminSurvey(row);
  const questions = rowQuestions(row);

  const rows = db
    .prepare(
      `SELECT r.id, r.user_id, r.answers, r.created_at,
              u.username, u.display_name, u.avatar
         FROM survey_responses r
         LEFT JOIN users u ON u.id = r.user_id
        WHERE r.survey_id = ?
        ORDER BY r.created_at DESC, r.id DESC`,
    )
    .all(row.id);

  const parsed = rows.map((response) => ({
    response,
    answers: parseJsonArray(response.answers),
  }));

  const summaries = questions.map((question) => {
    const values = parsed.map((item) => answerMap(item.answers).get(question.id));
    return {
      ...summarize(question, values),
      description: question.description || '',
      required: !!question.required,
    };
  });

  return {
    survey,
    total: parsed.length,
    summary: summaries,
    responses: parsed.slice(0, 500).map(({ response, answers }) => ({
      id: response.id,
      created_at: response.created_at,
      user: response.username
        ? {
            id: response.user_id,
            username: response.username,
            display_name: response.display_name || response.username,
            avatar: response.avatar || '',
          }
        : null,
      answers: questions.map((question) => ({
        id: question.id,
        title: question.title,
        value: displayValue(question, answerMap(answers).get(question.id)),
      })),
    })),
  };
}

export const surveyQuestionTypes = QUESTION_TYPES;
export { adminSurvey };
