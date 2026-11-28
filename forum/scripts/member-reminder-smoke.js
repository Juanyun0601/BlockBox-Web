/**
 * 订单详情通知 + 会员到期提醒的冒烟测试。
 *
 * 临时复制一份论坛数据库 → 插一个测试会员和一笔订单 → 直接调服务端模块，
 * 检查站内信内容、去重（同一到期时间只提醒一次）和续费后重新提醒。
 * 邮件在测试环境没有 SMTP，按「发不出去只记日志」验证不会抛错。
 *
 * 用法：
 *   node scripts/member-reminder-smoke.js
 *   DB_SOURCE=data/forum.db node scripts/member-reminder-smoke.js
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDb = path.resolve(ROOT, process.env.DB_SOURCE || path.join('data', 'forum.db'));
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-remind-smoke-'));
const dbPath = path.join(tempRoot, 'forum.db');

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  <- ${detail}`}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const DAY = 86400;

if (!fs.existsSync(sourceDb)) {
  console.error(`找不到源数据库：${sourceDb}`);
  process.exit(1);
}
fs.copyFileSync(sourceDb, dbPath);
// 配置模块在 import 时读环境变量，所以先设好再动态 import
process.env.DB_PATH = dbPath;
process.env.UPLOAD_DIR = path.join(tempRoot, 'uploads');
process.env.MEMBER_REMIND_DAYS = process.env.MEMBER_REMIND_DAYS || '3';
process.env.PUBLIC_ORIGIN = process.env.PUBLIC_ORIGIN || 'https://forum.example.com';

const { db, now } = await import('../server/db.js');
const { runMembershipReminders, remindWindowDays, reminderMailText } = await import(
  '../server/lib/member-reminder.js'
);
const { notifyOrderPaid, orderMailText } = await import('../server/lib/order-notify.js');

const stamp = Date.now();
const username = `remindtest${stamp}`;

function insertUser({ memberUntil, emailVerified = 1, email = `${username}@example.com`, suffix = '' }) {
  const timestamp = now();
  const info = db
    .prepare(
      `INSERT INTO users (username, display_name, pass_hash, email, email_verified_at,
                          role, status, member_tier, member_until, created_at, last_seen_at)
       VALUES (?, ?, 'x', ?, ?, 'user', 'active', 'standard', ?, ?, ?)`,
    )
    .run(`${username}${suffix}`, '提醒测试', email, emailVerified, memberUntil, timestamp, timestamp);
  return Number(info.lastInsertRowid);
}

function notificationsOf(userId) {
  return db
    .prepare(
      `SELECT type, target_kind, thread_title, excerpt, read_at
         FROM notifications WHERE user_id = ? ORDER BY id`,
    )
    .all(userId);
}

function reminderRows(userId) {
  return db
    .prepare('SELECT member_until, site_at, mail_at FROM member_reminders WHERE user_id = ? ORDER BY member_until')
    .all(userId);
}

try {
  // ---------------------------------------------------------------- 会员到期提醒
  check('提醒窗口默认 3 天', remindWindowDays() === 3, String(remindWindowDays()));

  const firstUntil = now() + Math.round(1.5 * DAY); // 还剩 2 天（向上取整）
  const userId = insertUser({ memberUntil: firstUntil });

  const firstRun = await runMembershipReminders();
  check('扫到这位会员', firstRun.checked >= 1, JSON.stringify(firstRun));
  check('发了站内信', firstRun.notified >= 1, JSON.stringify(firstRun));

  let list = notificationsOf(userId);
  check('站内信只有一条', list.length === 1, JSON.stringify(list));
  const notice = list[0] || {};
  check('站内信标题是「会员即将到期」', notice.thread_title === '会员即将到期', notice.thread_title);
  check('站内信指向会员中心', notice.target_kind === 'member', notice.target_kind);
  check('站内信类型是系统通知', notice.type === 'system', notice.type);
  check('站内信写了还剩几天', /还有 \d 天到期/.test(notice.excerpt || ''), notice.excerpt);
  check('站内信带了到期时间', /\d{4}-\d{2}-\d{2} \d{2}:\d{2}/.test(notice.excerpt || ''), notice.excerpt);

  let marks = reminderRows(userId);
  check('去重表记下了站内信', marks.length === 1 && marks[0].site_at > 0, JSON.stringify(marks));
  check('没配 SMTP 时不记为已发邮件', (marks[0] && marks[0].mail_at) === 0, JSON.stringify(marks));

  // 再过 6 小时：同一次到期时间不能再发一遍
  const secondRun = await runMembershipReminders();
  check('同一到期时间不重复提醒', secondRun.notified === 0 && notificationsOf(userId).length === 1, JSON.stringify(secondRun));

  // 模拟续费：到期时间往后挪了一天，仍然在提醒窗口内，应该能再提醒一次
  const renewedUntil = firstUntil + DAY;
  db.prepare('UPDATE users SET member_until = ? WHERE id = ?').run(renewedUntil, userId);
  const thirdRun = await runMembershipReminders();
  check('续费后按新到期时间再提醒', thirdRun.notified === 1 && notificationsOf(userId).length === 2, JSON.stringify(thirdRun));
  check('新到期时间单独记一行', reminderRows(userId).length === 2, JSON.stringify(reminderRows(userId)));

  // 不在窗口内的会员（还剩 20 天）不该被提醒
  const farUntil = now() + 20 * DAY;
  const farUser = insertUser({ memberUntil: farUntil, email: `far${username}@example.com`, suffix: 'far' });
  const farRun = await runMembershipReminders();
  check('还早的会员不提醒', notificationsOf(farUser).length === 0 && farRun.notified === 0, JSON.stringify(farRun));

  // 没填邮箱：只发站内信
  const noMailUser = insertUser({ memberUntil: now() + Math.round(1.2 * DAY), email: '', suffix: 'nomail' });
  await runMembershipReminders();
  const noMailMarks = reminderRows(noMailUser);
  check('没填邮箱只发站内信', noMailMarks.length === 1 && noMailMarks[0].site_at > 0 && noMailMarks[0].mail_at === 0, JSON.stringify(noMailMarks));

  const reminderMail = reminderMailText({ name: '提醒测试', tierName: '标准会员', leftDays: 2, untilText: '2026-12-01 23:10' });
  check('提醒邮件写了到期时间', reminderMail.includes('2026-12-01 23:10'), reminderMail.split('\n')[2]);
  check('提醒邮件带续费入口', reminderMail.includes('/member.html'), reminderMail);

  // ---------------------------------------------------------------- 订单详情通知
  const paidAt = now();
  const orderNo = `BBTEST${stamp}`;
  db.prepare(
    `INSERT INTO point_orders (out_trade_no, user_id, product_kind, package_id, package_name, points, money,
                               money_cents, pay_type, pay_channel, status, created_at, paid_at)
     VALUES (?, ?, 'points', 'p600', '小额包', 600, '6.00', 600, '', 'wechat', 'paid', ?, ?)`,
  ).run(orderNo, userId, paidAt - 60, paidAt);

  const order = db.prepare('SELECT * FROM point_orders WHERE out_trade_no = ?').get(orderNo);
  const created = notifyOrderPaid({ order, granted: { points: 600 }, title: '小额包 600 方块' });
  await sleep(50); // 邮件是后台发的，等它跑完（测试环境会失败，只需确认不抛错）
  check('订单站内信写入成功', created === true, String(created));

  list = notificationsOf(userId);
  const orderNotice = list[list.length - 1] || {};
  check('订单通知标题是「方块已到账」', orderNotice.thread_title === '方块已到账', orderNotice.thread_title);
  check('订单通知指向账单页', orderNotice.target_kind === 'order', orderNotice.target_kind);
  check('订单通知带订单号', (orderNotice.excerpt || '').includes(orderNo), orderNotice.excerpt);
  check('订单通知带金额', (orderNotice.excerpt || '').includes('¥6.00'), orderNotice.excerpt);
  check('订单通知带支付方式', (orderNotice.excerpt || '').includes('微信支付'), orderNotice.excerpt);

  const receipt = orderMailText({
    order: { ...order, paid_at: paidAt },
    granted: { points: 600 },
    title: '小额包 600 方块',
    name: '提醒测试',
  });
  for (const [label, needle] of [
    ['订单号', orderNo],
    ['商品名', '小额包 600 方块'],
    ['金额', '¥6.00'],
    ['支付方式', '微信支付'],
    ['到账内容', '600 方块'],
  ]) {
    check(`订单邮件包含${label}`, receipt.includes(needle), receipt);
  }
  check('订单邮件带账单入口', receipt.includes('/bills.html'), receipt);

  // 会员订单：站内信应指向会员中心，邮件里要带有效期
  const memberOrderNo = `BBTESTM${stamp}`;
  db.prepare(
    `INSERT INTO point_orders (out_trade_no, user_id, product_kind, package_id, package_name, points, money,
                               money_cents, pay_type, pay_channel, status, created_at, paid_at)
     VALUES (?, ?, 'member', 'standard', '标准会员·按月', 2600, '19.90', 1990, '', 'alipay', 'paid', ?, ?)`,
  ).run(memberOrderNo, userId, paidAt - 30, paidAt);
  const memberOrder = db.prepare('SELECT * FROM point_orders WHERE out_trade_no = ?').get(memberOrderNo);
  const memberUntil = now() + 30 * DAY;
  notifyOrderPaid({ order: memberOrder, granted: { points: 2600, cards: 6, until: memberUntil, tier: 'standard' }, title: '标准会员 30 天' });
  await sleep(50);
  const memberNotice = notificationsOf(userId).pop() || {};
  check('会员订单通知标题是「会员已开通」', memberNotice.thread_title === '会员已开通', memberNotice.thread_title);
  check('会员订单通知指向会员中心', memberNotice.target_kind === 'member', memberNotice.target_kind);
  check('会员订单通知带有效期', /会员有效期到 \d{4}-\d{2}-\d{2}/.test(memberNotice.excerpt || ''), memberNotice.excerpt);
} catch (error) {
  check('脚本执行不抛错', false, error.stack || error.message);
}

// ---------------------------------------------------------------- 收尾
try {
  db.close();
} catch {
  /* ignore */
}
fs.rmSync(tempRoot, { recursive: true, force: true });

const failed = results.filter((item) => !item.ok);
console.log(`\n${results.length - failed.length}/${results.length} 项通过`);
if (failed.length > 0) {
  for (const item of failed) console.log(`FAIL  ${item.name}`);
  process.exit(1);
}
