import { db, now } from '../db.js';
import { badRequest, notFound } from '../lib/http.js';
import { enforce } from '../lib/rate-limit.js';
import { int } from '../lib/validate.js';

/**
 * 人数统计：官网和启动器（C-BlockBox）把「服务器 / 联机房间」的在线人数定时采样到这里，
 * 查询时再按时间桶聚合成一条趋势线，用来画「最近一小时 / 一天 / 一周」的人数曲线。
 *
 * 表里只存最原始的采样，桶宽由查询方决定：同一份数据既能看到最近一小时的细节，
 * 也能拉长到一周看整体走势，不用为每种粒度各存一份聚合结果。
 *
 * 采样频率不低（启动器对同一个服务器可能每分钟都报一次），所以：
 * - 同一个 subject + key 15 秒内的重复上报直接忽略，网络重试不会把数据灌重；
 * - 写采样时顺手清理过期数据（服务器 30 天、房间 7 天），用模块级时间戳节流，不每次全表扫。
 */

const SUBJECT_SERVER = 'server';
const SUBJECT_LOBBY = 'lobby';

/** 地址没写端口时按 Minecraft 默认端口算 */
const DEFAULT_PORT = 25565;
/** 规范化后的 key（host:port）最长 160 个字符，挡住异常长的地址 */
const MAX_ADDRESS_LENGTH = 160;
/** 人数上限：百万级足够覆盖任何 MC 服务器 */
const MAX_PLAYERS = 100000;
/** 同一服务器 / 房间 15 秒内只留一条采样（启动器重试、多标签同时上报都会撞上） */
const SAMPLE_DEDUPE_SECONDS = 15;
/** 保留期：服务器长期趋势留 30 天；房间本来就只活几分钟，7 天足够回看历史 */
const SERVER_RETENTION_SECONDS = 30 * 24 * 3600;
const LOBBY_RETENTION_SECONDS = 7 * 24 * 3600;
/** 清理节流：写采样很频繁，最多 10 分钟扫一次过期数据 */
const PURGE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * 主机名只收常见的域名 / IPv4 写法：字母数字与点、下划线、短横线，首尾不能是符号。
 * 协议头、路径、空格、IPv6 字面量一律按非法地址处理（启动器上报的都是 host[:port]）。
 */
const HOST_RE = /^[a-z0-9](?:[a-z0-9._-]{0,118}[a-z0-9])?$/;
const PORT_RE = /^\d{1,5}$/;

/**
 * 服务器地址规范化：去首尾空白、转小写、去掉 minecraft:// 前缀，
 * 端口缺省 25565，统一返回 host:port 作为统计 key。
 */
function normalizeAddress(raw) {
  let value = String(raw == null ? '' : raw).trim().toLowerCase();
  if (!value) throw badRequest('服务器地址不能为空', 'stats_address_required');
  if (value.startsWith('minecraft://')) value = value.slice('minecraft://'.length);
  if (!value) throw badRequest('服务器地址不能为空', 'stats_address_required');

  // 只接受 host 或 host:port 两种写法，多出来的冒号（比如带协议、IPv6）都算非法
  const parts = value.split(':');
  if (parts.length > 2) throw badRequest('服务器地址格式不正确', 'stats_address_invalid');
  const host = parts[0];
  const hasPort = parts.length === 2;
  const portText = hasPort ? parts[1] : '';
  if (!HOST_RE.test(host) || (hasPort && !PORT_RE.test(portText))) {
    throw badRequest('服务器地址格式不正确', 'stats_address_invalid');
  }
  let port = DEFAULT_PORT;
  if (hasPort) {
    port = Number(portText);
    if (port < 1 || port > 65535) {
      throw badRequest('服务器端口需要在 1~65535 之间', 'stats_address_invalid');
    }
  }

  const key = `${host}:${port}`;
  if (key.length > MAX_ADDRESS_LENGTH) throw badRequest('服务器地址太长', 'stats_address_invalid');
  return key;
}

/** 上次清理过期数据的时间戳（毫秒），模块级节流用 */
let lastPurgeAt = 0;

/** 删除超过保留期的采样：server 30 天、lobby 7 天 */
function purgeExpiredSamples() {
  const current = Date.now();
  if (current - lastPurgeAt < PURGE_INTERVAL_MS) return;
  lastPurgeAt = current;
  const timestamp = now();
  db.prepare('DELETE FROM player_stat_samples WHERE subject = ? AND created_at < ?').run(
    SUBJECT_SERVER,
    timestamp - SERVER_RETENTION_SECONDS,
  );
  db.prepare('DELETE FROM player_stat_samples WHERE subject = ? AND created_at < ?').run(
    SUBJECT_LOBBY,
    timestamp - LOBBY_RETENTION_SECONDS,
  );
}

/** 距离同 key 的上一条采样是否还不到 15 秒（是的话这次就不落库） */
function isTooRecent(subject, key) {
  const last = db
    .prepare(
      `SELECT created_at FROM player_stat_samples
        WHERE subject = ? AND subject_key = ?
        ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(subject, key);
  return !!last && now() - Number(last.created_at) < SAMPLE_DEDUPE_SECONDS;
}

/** 写一条采样；15 秒去重命中时返回 false（表示没有入库） */
function storeSample(subject, key, online, maxPlayers) {
  if (isTooRecent(subject, key)) return false;
  db.prepare(
    `INSERT INTO player_stat_samples (subject, subject_key, online, max_players, created_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(subject, key, online, maxPlayers, now());
  purgeExpiredSamples();
  return true;
}

/** hours 没指定桶宽时的默认粒度：越长的窗口用越粗的桶，一个窗口最多几十个点 */
function defaultBucket(hours) {
  if (hours <= 6) return 300;
  if (hours <= 24) return 900;
  return 3600;
}

/** 查询参数里的数字：空值 / 非数字用默认值，其余向下取整后钳在 [min, max] */
function readInteger(raw, fallback, min, max) {
  if (raw === null || raw === undefined || String(raw).trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

/**
 * 按时间桶聚合：
 * - t 是桶起点（unix 秒，bucket 的整数倍）；
 * - online 是桶内在线人数的平均值四舍五入；
 * - max 是桶内出现过的最大「人数上限」；
 * - samples 是桶里的采样条数，只返回有样本的桶。
 * latest 是最新一条原始采样；total 是窗口内的采样总条数。
 */
function collectStats(subject, key, hours, bucket) {
  const since = now() - hours * 3600;

  const rows = db
    .prepare(
      `SELECT CAST(created_at / ? AS INTEGER) * ? AS t,
              AVG(online) AS avg_online,
              MAX(max_players) AS max_players,
              COUNT(*) AS samples
         FROM player_stat_samples
        WHERE subject = ? AND subject_key = ? AND created_at >= ?
        GROUP BY t
        ORDER BY t ASC`,
    )
    .all(bucket, bucket, subject, key, since);

  const points = rows.map((row) => ({
    t: Number(row.t),
    online: Math.round(Number(row.avg_online) || 0),
    max: Number(row.max_players) || 0,
    samples: Number(row.samples) || 0,
  }));

  const latestRow = db
    .prepare(
      `SELECT online, max_players, created_at
         FROM player_stat_samples
        WHERE subject = ? AND subject_key = ? AND created_at >= ?
        ORDER BY created_at DESC, id DESC LIMIT 1`,
    )
    .get(subject, key, since);

  return {
    subject,
    key,
    hours,
    bucket,
    points,
    // 窗口里还没有采样时给一组 0，前端不用额外判空
    latest: latestRow
      ? { online: Number(latestRow.online), max: Number(latestRow.max_players), t: Number(latestRow.created_at) }
      : { online: 0, max: 0, t: 0 },
    total: points.reduce((sum, point) => sum + point.samples, 0),
    server_time: now(),
  };
}

export default function register(router) {
  // ---------------- 服务器人数：上报（公开，启动器 / 官网） ----------------

  router.post('/api/player-stats/server', async (ctx) => {
    enforce(`stats:report:${ctx.ip}`, 60, 60 * 1000, '上报太频繁，请稍后再试');

    const body = await ctx.json();
    const key = normalizeAddress(body.address);
    const maxPlayers = int(body.max, { field: '人数上限', min: 0, max: MAX_PLAYERS, fallback: 0 });
    let online = int(body.online, { field: '在线人数', min: 0, max: MAX_PLAYERS });
    // 服务器实际人数不可能超过上限；max 为 0 表示上报方没给上限，这时不压
    if (maxPlayers > 0 && online > maxPlayers) online = maxPlayers;

    return { ok: true, stored: storeSample(SUBJECT_SERVER, key, online, maxPlayers) };
  });

  // ---------------- 服务器人数：按时间桶取趋势（公开） ----------------

  router.get('/api/player-stats/server', async (ctx) => {
    const key = normalizeAddress(ctx.url.searchParams.get('address'));
    const hours = readInteger(ctx.url.searchParams.get('hours'), 24, 1, 168);
    const bucket = readInteger(ctx.url.searchParams.get('bucket'), defaultBucket(hours), 60, 7200);
    return collectStats(SUBJECT_SERVER, key, hours, bucket);
  });

  // ---------------- 房间人数：上报（公开，启动器） ----------------

  router.post('/api/player-stats/lobby', async (ctx) => {
    enforce(`stats:report:${ctx.ip}`, 60, 60 * 1000, '上报太频繁，请稍后再试');

    const body = await ctx.json();
    const roomId = int(body.room_id, { field: '房间号', min: 1 });
    const players = int(body.players, { field: '在线人数', min: 0, max: 64 });

    // 房间必须真实存在，免得给随便编的 id 攒一堆没人看得懂的历史数据
    const room = db.prepare('SELECT id FROM lobby_rooms WHERE id = ?').get(roomId);
    if (!room) throw notFound('房间不存在', 'lobby_room_gone');

    return { ok: true, stored: storeSample(SUBJECT_LOBBY, String(roomId), players, 0) };
  });

  // ---------------- 房间人数：按时间桶取趋势（公开） ----------------

  router.get('/api/player-stats/lobby', async (ctx) => {
    const roomId = int(ctx.url.searchParams.get('room_id'), { field: '房间号', min: 1 });
    const hours = readInteger(ctx.url.searchParams.get('hours'), 6, 1, 168);
    const bucket = readInteger(ctx.url.searchParams.get('bucket'), defaultBucket(hours), 60, 7200);
    return collectStats(SUBJECT_LOBBY, String(roomId), hours, bucket);
  });
}
