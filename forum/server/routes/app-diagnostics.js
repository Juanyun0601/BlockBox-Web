/**
 * 启动器诊断：崩溃自动上报 + 匿名使用统计。
 *
 * 两个公开接口都挂在 /api/app/ 下，和版本发布、公告一样：
 *   - 免登录：崩溃 / 统计发生在用户登录之前，不能要求论坛账号；
 *   - 免人机验证：启动器不是浏览器，过不了滑块；
 *   - 只收匿名数据：install_id 是客户端随机生成的 UUID，服务端不关联账号。
 *
 * 客户端只会在用户同意后上传崩溃报告；匿名统计默认关闭，用户主动开启才发。
 * 管理端接口按天给出 DAU、版本 / 平台分布、页面访问和崩溃数量，用来决定
 * 下一步优化什么；单条崩溃报告可标记处理状态和备注。
 */
import { db, now, paginate } from '../db.js';
import { badRequest, notFound } from '../lib/http.js';
import { requireAdmin } from '../lib/auth.js';
import { enforce } from '../lib/rate-limit.js';

const CRASH_STATUSES = ['new', 'investigating', 'fixed', 'ignored'];
const MAX_EVENTS_PER_BATCH = 120;
const DAY = 24 * 60 * 60;

/** 截断文本，避免一条请求把库撑爆 */
function clip(value, max) {
  const text = value == null ? '' : String(value);
  return text.length > max ? text.slice(0, max) : text;
}

/** 合法的客户端标识：UUID / 时间戳-进程号等，只允许字母数字和 - _ */
function validId(value, max = 80) {
  const text = String(value || '');
  return /^[A-Za-z0-9_-]{6,80}$/.test(text) && text.length <= max ? text : '';
}

function safeProps(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  try {
    const text = JSON.stringify(value);
    if (text.length > 2000) return { truncated: true };
    return value;
  } catch {
    return {};
  }
}

/** 一台设备/安装的汇总行：启动次数、会话时长、最后版本与系统都累计在这里 */
function upsertInstallation(info) {
  const timestamp = info.seenAt || now();
  db.prepare(
    `INSERT INTO app_installations
       (install_id, first_seen_at, last_seen_at, launch_count, app_version, platform,
        os, os_version, arch, locale, total_session_seconds)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(install_id) DO UPDATE SET
       last_seen_at = excluded.last_seen_at,
       launch_count = app_installations.launch_count + excluded.launch_count,
       total_session_seconds = app_installations.total_session_seconds + excluded.total_session_seconds,
       app_version = CASE WHEN excluded.app_version <> '' THEN excluded.app_version ELSE app_installations.app_version END,
       platform = CASE WHEN excluded.platform <> '' THEN excluded.platform ELSE app_installations.platform END,
       os = CASE WHEN excluded.os <> '' THEN excluded.os ELSE app_installations.os END,
       os_version = CASE WHEN excluded.os_version <> '' THEN excluded.os_version ELSE app_installations.os_version END,
       arch = CASE WHEN excluded.arch <> '' THEN excluded.arch ELSE app_installations.arch END,
       locale = CASE WHEN excluded.locale <> '' THEN excluded.locale ELSE app_installations.locale END`,
  ).run(
    info.installId,
    timestamp,
    timestamp,
    Number(info.launches) || 0,
    clip(info.appVersion, 40),
    clip(info.platform, 40),
    clip(info.os, 60),
    clip(info.osVersion, 120),
    clip(info.arch, 40),
    clip(info.locale, 40),
    Math.max(0, Math.round(Number(info.sessionSeconds) || 0)),
  );
}

function crashCounts() {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM app_crash_reports GROUP BY status').all();
  const counts = { new: 0, investigating: 0, fixed: 0, ignored: 0, total: 0 };
  for (const row of rows) {
    counts[row.status] = row.n;
    counts.total += row.n;
  }
  return counts;
}

export default function register(router) {
  // 明细事件只保留最近半年，避免长期运行后表无限变大；崩溃报告保留不删。
  try {
    db.prepare('DELETE FROM app_telemetry_events WHERE received_at < ?').run(now() - 180 * DAY);
  } catch (error) {
    console.error('[诊断] 清理过期统计数据失败：', error instanceof Error ? error.message : error);
  }

  // ---------------- 公开：启动器匿名上报 ----------------

  /** 匿名使用统计：一批事件 + 会话汇总（不登录、不当场校验账号） */
  router.post('/api/app/telemetry', async (ctx) => {
    enforce(`telemetry:ip:${ctx.ip}`, 240, 60 * 60 * 1000, '上报太频繁');
    const body = await ctx.json();

    const installId = validId(body.install_id);
    if (!installId) throw badRequest('缺少有效的 install_id');
    enforce(`telemetry:install:${installId}`, 240, 60 * 60 * 1000, '上报太频繁');

    const events = Array.isArray(body.events) ? body.events.slice(0, MAX_EVENTS_PER_BATCH) : [];
    if (events.length === 0) return { ok: true, accepted: 0 };

    const sessionId = validId(body.session_id) || '';
    const appVersion = clip(body.app_version, 40);
    const platform = clip(body.platform, 40);
    const os = clip(body.os, 60);
    const osVersion = clip(body.os_version, 120);
    const arch = clip(body.arch, 40);
    const locale = clip(body.locale, 40);
    const receivedAt = now();

    let launches = 0;
    let sessionSeconds = 0;
    const insert = db.prepare(
      `INSERT INTO app_telemetry_events
         (install_id, session_id, name, target, props, app_version, platform, client_ts, received_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    for (const raw of events) {
      if (!raw || typeof raw !== 'object') continue;
      const name = clip(raw.name, 40).replace(/[^\w.:-]/g, '');
      if (!name) continue;
      const props = safeProps(raw.props);
      const target = clip(props.page || props.feature || props.target || '', 60);
      const clientTs = Number.isFinite(Number(raw.ts)) ? Math.floor(Number(raw.ts)) : 0;

      if (name === 'app_start') launches += 1;
      if (name === 'app_exit') {
        const duration = Number(props.duration_seconds);
        if (Number.isFinite(duration)) sessionSeconds += Math.max(0, Math.min(86400, duration));
      }

      insert.run(
        installId,
        sessionId,
        name,
        target,
        JSON.stringify(props).slice(0, 2000),
        appVersion,
        platform,
        clientTs,
        receivedAt,
      );
    }

    upsertInstallation({
      installId,
      appVersion,
      platform,
      os,
      osVersion,
      arch,
      locale,
      launches,
      sessionSeconds,
      seenAt: receivedAt,
    });

    return { ok: true, accepted: events.length };
  });

  /** 崩溃报告：客户端下次启动经用户同意后上传（report_id 去重，重传不会重复入库） */
  router.post('/api/app/crash-reports', async (ctx) => {
    enforce(`crash:ip:${ctx.ip}`, 40, 60 * 60 * 1000, '崩溃报告提交太频繁');
    const body = await ctx.json();

    const reportId = validId(body.report_id);
    if (!reportId) throw badRequest('缺少有效的 report_id');
    const installId = validId(body.install_id);
    enforce(`crash:install:${installId || ctx.ip}`, 30, 60 * 60 * 1000, '崩溃报告提交太频繁');

    const receivedAt = now();
    const row = {
      reportId,
      installId,
      appVersion: clip(body.app_version, 40),
      platform: clip(body.platform, 40),
      os: clip(body.os, 60),
      osVersion: clip(body.os_version, 120),
      arch: clip(body.arch, 40),
      locale: clip(body.locale, 40),
      reason: clip(body.reason, 60),
      signal: clip(body.signal, 60),
      exceptionCode: clip(body.exception_code, 400),
      faultModule: clip(body.fault_module, 400),
      thread: clip(body.thread, 40),
      phase: clip(body.phase, 40),
      page: clip(body.page, 60),
      uptimeSeconds: Math.max(0, Math.round(Number(body.uptime_seconds) || 0)),
      crashTime: Number.isFinite(Number(body.crash_time)) ? Math.floor(Number(body.crash_time)) : 0,
      stack: clip(body.stack, 16000),
      logTail: clip(body.log_tail, 32000),
      context: clip(body.context, 4000),
    };

    const info = db
      .prepare(
        `INSERT INTO app_crash_reports
           (report_id, install_id, app_version, platform, os, os_version, arch, locale,
            reason, signal, exception_code, fault_module, thread, phase, page,
            uptime_seconds, crash_time, stack, log_tail, context, received_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(install_id, report_id) DO NOTHING`,
      )
      .run(
        row.reportId,
        row.installId,
        row.appVersion,
        row.platform,
        row.os,
        row.osVersion,
        row.arch,
        row.locale,
        row.reason,
        row.signal,
        row.exceptionCode,
        row.faultModule,
        row.thread,
        row.phase,
        row.page,
        row.uptimeSeconds,
        row.crashTime,
        row.stack,
        row.logTail,
        row.context,
        receivedAt,
      );

    // 崩溃报告也把设备记进安装表，这样「崩溃率 / 活跃设备」用同一份分母
    if (installId) {
      upsertInstallation({
        installId,
        appVersion: row.appVersion,
        platform: row.platform,
        os: row.os,
        osVersion: row.osVersion,
        arch: row.arch,
        locale: row.locale,
        seenAt: receivedAt,
      });
    }

    const duplicate = info.changes === 0;
    const saved = db
      .prepare('SELECT id FROM app_crash_reports WHERE install_id = ? AND report_id = ?')
      .get(row.installId, reportId);
    return { ok: true, duplicate, id: saved ? Number(saved.id) : 0 };
  });

  // ---------------- 管理：崩溃报告处理 ----------------

  /** 崩溃列表（默认只看未处理；可按状态筛选、按版本/平台查看） */
  router.get('/api/admin/crash-reports', async (ctx) => {
    requireAdmin(ctx.user);
    const statusParam = ctx.url.searchParams.get('status') || 'new';
    const status = [...CRASH_STATUSES, 'all'].includes(statusParam) ? statusParam : 'new';
    const { page, perPage, offset } = paginate(ctx.url.searchParams, 20, 100);
    const where = status === 'all' ? '' : 'WHERE status = ?';
    const params = status === 'all' ? [] : [status];

    const total = db.prepare(`SELECT COUNT(*) AS n FROM app_crash_reports ${where}`).get(...params).n;
    const rows = db
      .prepare(
        `SELECT id, report_id, install_id, app_version, platform, os, os_version, arch, locale,
                reason, signal, exception_code, fault_module, thread, phase, page,
                uptime_seconds, crash_time, status, note, received_at,
                substr(stack, 1, 400) AS stack_head
           FROM app_crash_reports
           ${where}
          ORDER BY received_at DESC, id DESC
          LIMIT ? OFFSET ?`,
      )
      .all(...params, perPage, offset);

    return {
      status,
      reports: rows,
      counts: crashCounts(),
      pagination: { page, per_page: perPage, total, pages: Math.max(1, Math.ceil(total / perPage)) },
    };
  });

  /** 单份崩溃报告全文（调用栈 / 日志 / 复现备注） */
  router.get('/api/admin/crash-reports/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const report = db
      .prepare('SELECT * FROM app_crash_reports WHERE id = ?')
      .get(Number(ctx.params.id));
    if (!report) throw notFound('崩溃报告不存在');
    return { report };
  });

  /** 标记处理状态 / 写备注 */
  router.patch('/api/admin/crash-reports/:id', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const report = db
      .prepare('SELECT id, status FROM app_crash_reports WHERE id = ?')
      .get(Number(ctx.params.id));
    if (!report) throw notFound('崩溃报告不存在');

    const body = await ctx.json();
    const status = CRASH_STATUSES.includes(String(body.status)) ? String(body.status) : 'investigating';
    const note = clip(body.note, 2000);
    db.prepare(
      'UPDATE app_crash_reports SET status = ?, note = ?, handled_by = ?, handled_at = ? WHERE id = ?',
    ).run(status, note, admin.id, now(), report.id);
    return { ok: true, status };
  });

  // ---------------- 管理：遥测汇总 ----------------

  /**
   * 诊断概览：活跃设备、启动次数、平均会话、版本 / 平台分布、热门页面、
   * 事件排行、崩溃统计与最近 14 天趋势。
   */
  router.get('/api/admin/diagnostics/summary', async (ctx) => {
    requireAdmin(ctx.user);
    const requested = Math.floor(Number(ctx.url.searchParams.get('days') || 30));
    const days = [7, 30, 90].includes(requested) ? requested : 30;
    const since = now() - days * DAY;
    const sevenDaysAgo = now() - 7 * DAY;

    const totalInstalls = db.prepare('SELECT COUNT(*) AS n FROM app_installations').get().n;
    const activeToday = db
      .prepare('SELECT COUNT(*) AS n FROM app_installations WHERE last_seen_at >= ?')
      .get(now() - DAY).n;
    const active7d = db
      .prepare('SELECT COUNT(*) AS n FROM app_installations WHERE last_seen_at >= ?')
      .get(sevenDaysAgo).n;
    const new7d = db
      .prepare('SELECT COUNT(*) AS n FROM app_installations WHERE first_seen_at >= ?')
      .get(sevenDaysAgo).n;

    const launches = db
      .prepare("SELECT COUNT(*) AS n FROM app_telemetry_events WHERE name = 'app_start' AND received_at >= ?")
      .get(since).n;
    const avgSession = db
      .prepare(
        `SELECT AVG(CAST(json_extract(props, '$.duration_seconds') AS REAL)) AS avg_seconds
           FROM app_telemetry_events
          WHERE name = 'app_exit' AND received_at >= ?
            AND json_extract(props, '$.duration_seconds') IS NOT NULL`,
      )
      .get(since).avg_seconds;

    const versions = db
      .prepare(
        `SELECT app_version AS version, COUNT(*) AS n
           FROM app_installations
          WHERE last_seen_at >= ?
          GROUP BY app_version ORDER BY n DESC LIMIT 12`,
      )
      .all(since);
    const platforms = db
      .prepare(
        `SELECT platform, COUNT(*) AS n
           FROM app_installations
          WHERE last_seen_at >= ?
          GROUP BY platform ORDER BY n DESC LIMIT 12`,
      )
      .all(since);
    const pages = db
      .prepare(
        `SELECT target AS page, COUNT(*) AS n
           FROM app_telemetry_events
          WHERE name = 'page_view' AND target <> '' AND received_at >= ?
          GROUP BY target ORDER BY n DESC LIMIT 12`,
      )
      .all(since);
    const events = db
      .prepare(
        `SELECT name, COUNT(*) AS n
           FROM app_telemetry_events
          WHERE received_at >= ?
          GROUP BY name ORDER BY n DESC LIMIT 16`,
      )
      .all(since);
    const daily = db
      .prepare(
        `SELECT strftime('%Y-%m-%d', received_at, 'unixepoch', 'localtime') AS day,
                COUNT(DISTINCT install_id) AS active,
                SUM(CASE WHEN name = 'app_start' THEN 1 ELSE 0 END) AS launches
           FROM app_telemetry_events
          WHERE received_at >= ?
          GROUP BY day ORDER BY day`,
      )
      .all(now() - 14 * DAY);

    const crashStatus = crashCounts();
    const crashes7d = db
      .prepare('SELECT COUNT(*) AS n FROM app_crash_reports WHERE received_at >= ?')
      .get(sevenDaysAgo).n;
    const crashVersions = db
      .prepare(
        `SELECT app_version AS version, COUNT(*) AS n
           FROM app_crash_reports
          WHERE received_at >= ?
          GROUP BY app_version ORDER BY n DESC LIMIT 10`,
      )
      .all(since);
    const crashDaily = db
      .prepare(
        `SELECT strftime('%Y-%m-%d', received_at, 'unixepoch', 'localtime') AS day, COUNT(*) AS n
           FROM app_crash_reports
          WHERE received_at >= ?
          GROUP BY day ORDER BY day`,
      )
      .all(now() - 14 * DAY);
    const recentCrashes = db
      .prepare(
        `SELECT id, app_version, platform, reason, signal, phase, page, status, received_at
           FROM app_crash_reports
          ORDER BY received_at DESC, id DESC LIMIT 8`,
      )
      .all();

    return {
      days,
      server_time: now(),
      installations: {
        total: totalInstalls,
        active_today: activeToday,
        active_7d: active7d,
        new_7d: new7d,
      },
      sessions: {
        launches,
        avg_seconds: avgSession ? Math.round(Number(avgSession)) : 0,
      },
      versions,
      platforms,
      pages,
      events,
      daily,
      crashes: {
        counts: crashStatus,
        last_7d: crashes7d,
        by_version: crashVersions,
        daily: crashDaily,
        recent: recentCrashes,
      },
    };
  });
}
