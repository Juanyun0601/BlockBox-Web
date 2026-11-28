import crypto from 'node:crypto';
import { db, now } from '../db.js';
import { badRequest, forbidden } from '../lib/http.js';
import { enforce } from '../lib/rate-limit.js';
import { bool, text } from '../lib/validate.js';
import { createSession, destroySession, publicUser, requireUser, sessionCookie } from '../lib/auth.js';
import { requestOrigin } from '../lib/oauth.js';

/**
 * 电脑端用手机扫码登录。
 *
 * 票据（ticket）本身就是凭据，和启动器设备码一个道理：所以两个轮询 / 确认接口
 * 都把它放在 POST body 里，不放 URL，免得凭据跟着访问日志留下来。
 * 二维码里的地址只指向静态落地页，手机端扫到的是 ticket，真正的扫码 / 确认走接口。
 */

/** 二维码存活时间（秒）：电脑端最迟要在这之前完成扫码和确认 */
const QR_TICKET_TTL = 180;
/** 过期票据再多留一小时才删：刚过期的轮询还能认出「已过期」，不会突然变成查无此码 */
const QR_TICKET_KEEP = 3600;

/** 电脑端轮询看到的提示（电脑上刷新二维码即可） */
const POLL_EXPIRED = '二维码已过期，请刷新后重新扫码';
/** 手机端看到的提示（这时人就在电脑旁边，直接说回电脑上刷新） */
const PHONE_EXPIRED = '二维码已过期，请在电脑上刷新后重新扫码';

/** 32 字节随机串转 base64url，只会出现 [A-Za-z0-9_-]，原样拼进 URL 不用再转义 */
function newTicket() {
  return crypto.randomBytes(32).toString('base64url');
}

/**
 * 票据格式不合法（空、太短、被人手改过）等同于「没有这张票」：
 * 各接口都按过期处理，客户端只需要认 expired 一个分支，不会冒出额外的 400 分支。
 */
function readTicket(value) {
  try {
    return text(value, { field: '二维码票据', min: 16, max: 128 });
  } catch {
    return '';
  }
}

/** 取一张还活着的票据；不存在 / 已过期都返回 null，措辞交给调用方 */
function liveTicket(ticket) {
  if (!ticket) return null;
  const row = db.prepare('SELECT * FROM qr_login_tickets WHERE ticket = ?').get(ticket);
  if (!row) return null;
  return Number(row.expires_at) > now() ? row : null;
}

/** 剩余有效秒数，客户端拿它画倒计时；过期就停在 0，不给负数 */
const expiresIn = (row) => Math.max(0, Number(row.expires_at) - now());

/** 票据上的账号（扫码的人）；账号被注销后返回 null */
const userRow = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(Number(id) || 0) || null;

export default function register(router) {
  // 电脑端发起：生成票据 + 二维码地址，手机扫这个地址就能把票据带进手机端
  router.post('/api/auth/qr/create', async (ctx) => {
    enforce(`qr-create:${ctx.ip}`, 20, 10 * 60 * 1000, '发起扫码登录太频繁');

    const body = await ctx.json();
    // 设备名只用来在手机上提示「哪台电脑正在登录」，不参与鉴权，所以超长直接截断而不是报错
    const rawDevice = typeof body.device === 'string' ? body.device.slice(0, 80) : '';
    const device = text(rawDevice, { field: '设备名', max: 80, optional: true });

    const timestamp = now();
    // 顺手清掉过期票据，否则这张表会随扫码次数一直变长（留着最近一小时的，方便刚过期还能报「已过期」）
    db.prepare('DELETE FROM qr_login_tickets WHERE expires_at < ?').run(timestamp - QR_TICKET_KEEP);

    const ticket = newTicket();
    db.prepare(
      `INSERT INTO qr_login_tickets (ticket, device, status, ip, ua, created_at, expires_at)
       VALUES (?, ?, 'pending', ?, ?, ?, ?)`,
    ).run(
      ticket,
      device,
      String(ctx.ip).slice(0, 64),
      String(ctx.userAgent).slice(0, 200),
      timestamp,
      timestamp + QR_TICKET_TTL,
    );

    const origin = requestOrigin(ctx.req).replace(/\/+$/, '');
    return {
      ticket,
      scan_url: `${origin}/qrlogin.html?t=${ticket}`,
      expires_in: QR_TICKET_TTL,
    };
  });

  // 电脑端轮询结果：票据在 body 里（见文件头注释），按状态分支回 200，不用 404
  router.post('/api/auth/qr/status', async (ctx) => {
    enforce(`qr-status:${ctx.ip}`, 120, 60 * 1000, '刷新太频繁');

    const body = await ctx.json();
    const row = liveTicket(readTicket(body.ticket));
    if (!row) return { status: 'expired', message: POLL_EXPIRED };

    if (row.status === 'pending') return { status: 'pending', expires_in: expiresIn(row) };

    const scanner = userRow(row.user_id);

    if (row.status === 'scanned') {
      // 扫码的账号中途注销了：这张票已经没人能确认，让电脑端刷新重来
      if (!scanner) return { status: 'expired', message: POLL_EXPIRED };
      return {
        status: 'scanned',
        user_name: scanner.display_name || scanner.username,
        expires_in: expiresIn(row),
      };
    }

    if (row.status === 'confirmed') {
      // 确认之后才被封禁 / 注销的账号：令牌不交出去，电脑端据此提示换号登录
      if (!scanner || scanner.status === 'banned') {
        return { status: 'rejected', expires_in: 0, message: '账号不可用' };
      }
      return { status: 'confirmed', token: row.session_token, user: publicUser(scanner, { self: true }) };
    }

    if (row.status === 'rejected') return { status: 'rejected', message: '已在手机上取消登录' };

    return { status: 'expired', message: POLL_EXPIRED };
  });

  // 手机端扫码：把票据标成 scanned，并记下是谁扫的、从哪扫的；
  // 电脑端靠这一步把二维码翻成「已扫码，请在手机上确认」
  router.post('/api/auth/qr/scan', async (ctx) => {
    const user = requireUser(ctx.user);
    enforce(`qr-scan:${user.id}`, 30, 10 * 60 * 1000, '扫码太频繁');

    const body = await ctx.json();
    const ticket = readTicket(body.ticket);
    const row = liveTicket(ticket);
    // 已确认 / 已拒绝的票都用过了，同一张码不能换第二次登录
    if (!row || row.status === 'confirmed' || row.status === 'rejected') {
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }
    if (Number(row.user_id) && Number(row.user_id) !== Number(user.id)) {
      throw badRequest('这张二维码已经被别的账号扫描', 'qr_taken');
    }
    // 封禁账号不能把电脑端登进去；在这儿挡住，免得等到确认时才发现
    if (user.status === 'banned') throw forbidden('该账号已被封禁，如有疑问请联系管理员', 'banned');

    db.prepare(
      `UPDATE qr_login_tickets
          SET status = 'scanned', user_id = ?, scanned_at = ?, scan_ip = ?, scan_ua = ?
        WHERE ticket = ?`,
    ).run(
      user.id,
      now(),
      String(ctx.ip).slice(0, 64),
      String(ctx.userAgent).slice(0, 200),
      ticket,
    );

    return {
      ok: true,
      ticket,
      device: row.device || '',
      ip: row.ip || '',
      expires_in: expiresIn(row),
      user: publicUser(user, { self: true }),
    };
  });

  // 手机端点确认 / 拒绝：确认时替扫码的账号新建一个会话，令牌存进票据，
  // 由电脑端轮询 status 取走。手机自己不种 Cookie —— 手机上本来就有自己的会话。
  router.post('/api/auth/qr/confirm', async (ctx) => {
    const user = requireUser(ctx.user);
    enforce(`qr-confirm:${user.id}`, 60, 10 * 60 * 1000, '操作太频繁');

    const body = await ctx.json();
    // approve 不传按「同意」处理：手机端点确认时通常不带额外参数
    const approve = bool(body.approve, { field: '确认结果', fallback: true });
    const ticket = readTicket(body.ticket);
    const row = liveTicket(ticket);
    // 只有还等着确认的票、并且不是别人扫的票才允许操作
    if (!row || (row.status !== 'pending' && row.status !== 'scanned')) {
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }
    if (Number(row.user_id) && Number(row.user_id) !== Number(user.id)) {
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }

    const timestamp = now();
    if (!approve) {
      db.prepare(
        `UPDATE qr_login_tickets
            SET status = 'rejected', confirmed_at = ?
          WHERE ticket = ? AND status IN ('pending', 'scanned') AND expires_at > ?`,
      ).run(timestamp, ticket, timestamp);
      return { ok: true, status: 'rejected' };
    }

    const session = createSession(user.id, { ip: row.ip || '', ua: 'BlockBox Launcher (QR)' });
    // 用条件更新兜住「两个人同时点确认 / 刚好过期」：更新不到说明票已经被别的请求用掉了
    const saved = db.prepare(
      `UPDATE qr_login_tickets
          SET status = 'confirmed', user_id = ?, session_token = ?, confirmed_at = ?
        WHERE ticket = ? AND status IN ('pending', 'scanned') AND expires_at > ?`,
    ).run(user.id, session.token, timestamp, ticket, timestamp);
    if (Number(saved.changes) === 0) {
      // 刚建的会话送不出去了，直接删掉，别留一条没人认领的登录态
      destroySession(session.token);
      throw badRequest(PHONE_EXPIRED, 'qr_expired');
    }

    return { ok: true, status: 'confirmed' };
  });

  // 网页端把确认过的票据换成自己的登录态：扫码确认时服务端已经建好会话，
  // 这里只负责把它种进 Cookie（手机端启动器直接拿走 token，不用这一步）。
  router.post('/api/auth/qr/adopt', async (ctx) => {
    enforce(`qr-adopt:${ctx.ip}`, 30, 10 * 60 * 1000, '操作太频繁');

    const body = await ctx.json();
    const ticket = readTicket(body.ticket);
    const row = liveTicket(ticket);
    if (!row || row.status !== 'confirmed' || !row.session_token) {
      throw badRequest(POLL_EXPIRED, 'qr_expired');
    }

    const user = userRow(row.user_id);
    // 确认之后才被封禁 / 注销的账号：令牌不交出去
    if (!user || user.status === 'banned') {
      throw badRequest('这个账号现在不能登录', 'banned');
    }

    const session = db.prepare('SELECT expires_at FROM sessions WHERE token = ?').get(row.session_token);
    if (!session || Number(session.expires_at) <= now()) {
      throw badRequest(POLL_EXPIRED, 'qr_expired');
    }

    // 一次性：换走之后把令牌从票据上抹掉，同一张二维码不能再登第二次
    db.prepare(`UPDATE qr_login_tickets SET session_token = '' WHERE ticket = ?`).run(ticket);
    sessionCookie(ctx.res, row.session_token, session.expires_at);
    return { ok: true, user: publicUser(user, { self: true }) };
  });
}
