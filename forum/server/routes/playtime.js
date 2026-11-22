import { db, now, transaction } from '../db.js';
import { requireUser } from '../lib/auth.js';
import { badRequest } from '../lib/http.js';
import { enforce } from '../lib/rate-limit.js';

/**
 * 游玩时长统计（启动器 / 官网「我的 MC 年度报告」）：每次游戏会话结束后，启动器把这段
 * 会话的时长增量上报到这里，和方块盒子账户绑定，换电脑登录也能看到同一份累计。
 *
 * 设计要点：
 * - 上报幂等：会话 id 由客户端生成（UUID），重试上传只会撞 UNIQUE(user_id, session_id)，
 *   同一段时间不会被算两次；
 * - 逐条校验、坏数据跳过：一条脏数据不该让整批同步失败，客户端下次还会重发；
 * - 只存原始会话：年 / 月 / 星期 / 时段分布都在查询时现算，不另外维护聚合表，
 *   避免两份数据对不上；没有数据的年份返回 0 / 空数组，前端不用额外判空。
 */

/** 客户端生成的会话 id：UUID（去掉花括号）/ 时间戳 + 随机串，都落在这个字符集里 */
const SESSION_ID_RE = /^[A-Za-z0-9_-]+$/;
/** 严格 YYYY-MM-DD，日期是否真实另外用 Date 校验（挡住 2 月 30 日这类） */
const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 单批最多 200 条（客户端按 200 条切批上传） */
const MAX_BATCH = 200;
/** 单条会话最长 72 小时：挡住系统时间跳变导致的离谱时长 */
const MAX_SESSION_SECONDS = 72 * 3600;
/** 统计口径从 2010 年开始，更早的基本是脏数据 */
const MIN_YEAR = 2010;
/** day 的下限（字符串比较，零填充后字典序等于时间序） */
const MIN_DAY = '2010-01-01';
/** start_at 的下限：2010-01-01 00:00:00 UTC */
const MIN_START_AT = 1262304000;
/** 文本字段上限（字符数）：实例名 80 / 游戏版本 40 / 存档名 60 */
const MAX_INSTANCE = 80;
const MAX_VERSION = 40;
const MAX_SAVE = 60;
/** 一天后的秒数：允许客户端时区比服务器早一天，避免「今天刚玩完」被判成未来时间 */
const ONE_DAY = 86400;

const pad2 = (value) => String(value).padStart(2, '0');

/** Date → 本地 YYYY-MM-DD（和客户端上报的 day 同一种写法） */
function localDay(date) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** day 的合法上限：服务器本地「明天」（客户端时区最多再早一天） */
function maxDay() {
  return localDay(new Date(Date.now() + ONE_DAY * 1000));
}

/** 该年 1 月 1 日 00:00 的秒级时间戳（成就 / 勋章的年度归属用服务器本地时间） */
function yearStartSeconds(year) {
  return Math.floor(new Date(year, 0, 1, 0, 0, 0).getTime() / 1000);
}

/**
 * 校验并归一化一天：必须是真实的 YYYY-MM-DD，且在 [2010-01-01, 明天] 之内。
 * 不合法返回空串（调用方据此跳过这条会话）。
 */
function normalizeDay(raw) {
  if (typeof raw !== 'string') return '';
  const text = raw.trim();
  const matched = DAY_RE.exec(text);
  if (!matched) return '';
  const year = Number(matched[1]);
  const month = Number(matched[2]);
  const day = Number(matched[3]);
  if (year < MIN_YEAR || month < 1 || month > 12 || day < 1 || day > 31) return '';
  // Date.UTC 会把 2 月 31 日「进位」成 3 月，回读三个分量对不上就说明日期不存在
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return '';
  }
  if (text < MIN_DAY || text > maxDay()) return '';
  return text;
}

/** 整数校验：不是整数或超出范围都返回 null（不抛错，交调用方跳过） */
function readRange(value, min, max) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) return null;
  return parsed;
}

/** 文本字段：缺省当空串；转换后超过上限视为非法，返回 null */
function readText(value, max) {
  if (value === undefined || value === null) return '';
  const text = String(value).trim();
  return [...text].length > max ? null : text;
}

/**
 * 校验一条上报的会话，合法返回入库用的对象，非法返回 null。
 * 规则见 docs/API.md 的「POST /api/playtime/sync」。
 */
function normalizeSession(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (id.length < 1 || id.length > 80 || !SESSION_ID_RE.test(id)) return null;

  const day = normalizeDay(raw.day);
  if (!day) return null;

  const seconds = readRange(raw.seconds, 1, MAX_SESSION_SECONDS);
  if (seconds === null) return null;

  const startAt = readRange(raw.start_at, MIN_START_AT, now() + ONE_DAY);
  if (startAt === null) return null;

  const hour = raw.hour === undefined || raw.hour === null ? 0 : readRange(raw.hour, 0, 23);
  if (hour === null) return null;
  const dow = raw.dow === undefined || raw.dow === null ? 0 : readRange(raw.dow, 0, 6);
  if (dow === null) return null;

  const instance = readText(raw.instance, MAX_INSTANCE);
  const version = readText(raw.version, MAX_VERSION);
  const save = readText(raw.save, MAX_SAVE);
  if (instance === null || version === null || save === null) return null;

  return { id, day, startAt, seconds, instance, version, save, hour, dow };
}

/** 该账号累计的会话条数与总秒数（同步接口返回给客户端做「云端累计」） */
function lifetimeTotals(userId) {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS sessions, COALESCE(SUM(seconds), 0) AS total_seconds
         FROM user_playtime_sessions
        WHERE user_id = ?`,
    )
    .get(userId);
  return { sessions: Number(row.sessions) || 0, total_seconds: Number(row.total_seconds) || 0 };
}

/** 按列分组求和，把结果铺进固定长度数组（1 月 / 周一 / 0 点都从下标 0 开始） */
function fillBuckets(rows, size, keyName, indexBase) {
  const buckets = new Array(size).fill(0);
  for (const row of rows) {
    const index = Number(row[keyName]) - indexBase;
    if (index >= 0 && index < size) buckets[index] = Number(row.seconds) || 0;
  }
  return buckets;
}

/**
 * 聚合该账号的统计：全量 lifetime + 指定年份的明细。
 * 没有数据时一律给 0 / 空数组 / 空串，不报错。
 */
function collectStats(userId, year) {
  const dayFrom = `${year}-01-01`;
  const dayTo = `${year}-12-31`;

  const lifetime = db
    .prepare(
      `SELECT COUNT(*) AS sessions,
              COALESCE(SUM(seconds), 0) AS seconds,
              COUNT(DISTINCT day) AS active_days,
              COALESCE(MIN(day), '') AS first_day,
              COALESCE(MAX(day), '') AS last_day
         FROM user_playtime_sessions
        WHERE user_id = ?`,
    )
    .get(userId);

  const years = db
    .prepare(
      `SELECT DISTINCT CAST(substr(day, 1, 4) AS INTEGER) AS y
         FROM user_playtime_sessions
        WHERE user_id = ?
        ORDER BY y DESC`,
    )
    .all(userId)
    .map((row) => Number(row.y))
    .filter((value) => Number.isInteger(value));

  const yearRow = db
    .prepare(
      `SELECT COUNT(*) AS sessions,
              COALESCE(SUM(seconds), 0) AS seconds,
              COUNT(DISTINCT day) AS active_days,
              COALESCE(MIN(day), '') AS first_day,
              COALESCE(MAX(day), '') AS last_day
         FROM user_playtime_sessions
        WHERE user_id = ? AND day >= ? AND day <= ?`,
    )
    .get(userId, dayFrom, dayTo);

  // 最长的一次：秒数相同按开始时间早的算，保证结果稳定
  const longestRow = db
    .prepare(
      `SELECT day, seconds, instance_name
         FROM user_playtime_sessions
        WHERE user_id = ? AND day >= ? AND day <= ?
        ORDER BY seconds DESC, start_at ASC
        LIMIT 1`,
    )
    .get(userId, dayFrom, dayTo);
  const longest = longestRow
    ? {
        seconds: Number(longestRow.seconds) || 0,
        day: longestRow.day || '',
        instance: longestRow.instance_name || '',
      }
    : { seconds: 0, day: '', instance: '' };

  const monthly = fillBuckets(
    db
      .prepare(
        `SELECT CAST(substr(day, 6, 2) AS INTEGER) AS m, SUM(seconds) AS seconds
           FROM user_playtime_sessions
          WHERE user_id = ? AND day >= ? AND day <= ?
          GROUP BY m`,
      )
      .all(userId, dayFrom, dayTo),
    12,
    'm',
    1,
  );

  const weekdays = fillBuckets(
    db
      .prepare(
        `SELECT dow, SUM(seconds) AS seconds
           FROM user_playtime_sessions
          WHERE user_id = ? AND day >= ? AND day <= ?
          GROUP BY dow`,
      )
      .all(userId, dayFrom, dayTo),
    7,
    'dow',
    0,
  );

  const hours = fillBuckets(
    db
      .prepare(
        `SELECT hour, SUM(seconds) AS seconds
           FROM user_playtime_sessions
          WHERE user_id = ? AND day >= ? AND day <= ?
          GROUP BY hour`,
      )
      .all(userId, dayFrom, dayTo),
    24,
    'hour',
    0,
  );

  // 实例排行榜：同名但版本不同的实例分开算；参数能不带就不带（启动器有时拿不到版本号）
  const instances = db
    .prepare(
      `SELECT instance_name AS name, version,
              SUM(seconds) AS seconds, COUNT(*) AS sessions
         FROM user_playtime_sessions
        WHERE user_id = ? AND day >= ? AND day <= ?
        GROUP BY instance_name, version
        ORDER BY seconds DESC, sessions DESC, name ASC
        LIMIT 10`,
    )
    .all(userId, dayFrom, dayTo)
    .map((row) => ({
      name: row.name || '',
      version: row.version || '',
      seconds: Number(row.seconds) || 0,
      sessions: Number(row.sessions) || 0,
    }));

  // 成就 / 勋章是既有功能：表不存在（极老的自建库）时退回 0，不让统计接口整个 500
  const yearStart = yearStartSeconds(year);
  const nextYearStart = yearStartSeconds(year + 1);
  let achievementTotal = 0;
  let achievementYear = 0;
  try {
    achievementTotal = Number(
      db.prepare('SELECT COUNT(*) AS n FROM user_game_achievements WHERE user_id = ?').get(userId).n,
    );
    achievementYear = Number(
      db
        .prepare(
          'SELECT COUNT(*) AS n FROM user_game_achievements WHERE user_id = ? AND earned_at >= ? AND earned_at < ?',
        )
        .get(userId, yearStart, nextYearStart).n,
    );
  } catch {
    achievementTotal = 0;
    achievementYear = 0;
  }

  let medals = 0;
  try {
    medals = Number(
      db
        .prepare('SELECT COUNT(*) AS n FROM user_medals WHERE user_id = ? AND awarded_at >= ? AND awarded_at < ?')
        .get(userId, yearStart, nextYearStart).n,
    );
  } catch {
    medals = 0;
  }

  return {
    ok: true,
    year,
    lifetime: Number(lifetime.seconds) || 0,
    total_sessions: Number(lifetime.sessions) || 0,
    active_days: Number(lifetime.active_days) || 0,
    first_day: lifetime.first_day || '',
    last_day: lifetime.last_day || '',
    years,
    year_stats: {
      seconds: Number(yearRow.seconds) || 0,
      sessions: Number(yearRow.sessions) || 0,
      active_days: Number(yearRow.active_days) || 0,
      first_day: yearRow.first_day || '',
      last_day: yearRow.last_day || '',
      longest,
      monthly,
      weekdays,
      hours,
      instances,
    },
    achievements: { total: achievementTotal, year: achievementYear },
    medals,
  };
}

/** 查询参数里的年份：缺省 / 非法用今年，越界钳到 [2010, 明年]（客户端时钟快了也不报错） */
function readYear(raw) {
  const current = new Date().getFullYear();
  if (raw === null || raw === undefined || String(raw).trim() === '') return current;
  const value = Math.floor(Number(raw));
  if (!Number.isFinite(value)) return current;
  if (value < MIN_YEAR || value > current + 1) return current;
  return value;
}

export default function register(router) {
  // ---------------- 同步游玩会话（幂等增量上报） ----------------

  router.post('/api/playtime/sync', async (ctx) => {
    const user = requireUser(ctx.user);
    // 每批 200 条，一小时 120 批 = 2.4 万条，正常玩家远用不到；挡住脚本刷库
    enforce(`playtime:sync:${user.id}`, 120, 3600 * 1000, '同步太频繁，请稍后再试');

    const body = await ctx.json();
    if (!Array.isArray(body.sessions)) throw badRequest('没有要同步的游玩记录', 'empty');
    const input = body.sessions.slice(0, MAX_BATCH);

    let stored = 0;
    let duplicates = 0;
    const timestamp = now();
    transaction(() => {
      const insert = db.prepare(
        `INSERT OR IGNORE INTO user_playtime_sessions
           (user_id, session_id, day, start_at, seconds, instance_name, version, save_name,
            hour, dow, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const raw of input) {
        const session = normalizeSession(raw);
        if (!session) continue;
        const result = insert.run(
          user.id,
          session.id,
          session.day,
          session.startAt,
          session.seconds,
          session.instance,
          session.version,
          session.save,
          session.hour,
          session.dow,
          timestamp,
        );
        if (Number(result.changes) > 0) stored += 1;
        else duplicates += 1;
      }
    });

    const totals = lifetimeTotals(user.id);
    return {
      ok: true,
      stored,
      duplicates,
      total_seconds: totals.total_seconds,
      sessions: totals.sessions,
    };
  });

  // ---------------- 汇总（统计页 / 年度报告共用） ----------------

  router.get('/api/playtime/stats', async (ctx) => {
    const user = requireUser(ctx.user);
    const year = readYear(ctx.url.searchParams.get('year'));
    return collectStats(user.id, year);
  });
}
