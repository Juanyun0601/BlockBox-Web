/**
 * 会员到期提醒
 *
 * 还在有效期内、且离到期不到「提醒窗口」（默认 3 天）的会员，每天扫一遍，
 * 各发一次站内信 + 邮件：
 *   - 站内信：进通知中心，点开去会员中心续费；
 *   - 邮件：发到账号里填的邮箱（没填就只发站内信），站点没配 SMTP 时也只会发站内信。
 *
 * 去重靠 member_reminders 表：同一次到期时间只提醒一次；
 * 续费 / 升级后到期时间变了，会按新的到期时间再提醒一轮。
 */
import { config } from '../config.js';
import { db, now } from '../db.js';
import { timeText } from './datetime.js';
import { sendMailQuiet } from './mail.js';
import { findTier } from './membership.js';
import { notifyAdminMessage } from './notify.js';

const DAY = 86400;
/** 提醒窗口上限：再长就成广告了，最多提前 30 天 */
const MAX_WINDOW_DAYS = 30;

/** 提醒窗口（天）；0 表示关闭到期提醒 */
export function remindWindowDays() {
  const value = Math.min(MAX_WINDOW_DAYS, Math.max(0, Number(config.memberRemindDays) || 0));
  return value;
}

/** 这一轮需要提醒的会员：还在期内、离到期不超过窗口天数 */
function dueMembers(windowDays) {
  const timestamp = now();
  return db
    .prepare(
      `SELECT id, username, display_name, email, member_tier, member_until
         FROM users
        WHERE member_until > ?
          AND member_until <= ?
          AND member_tier IN ('trial', 'standard')
          AND status <> 'banned'
        ORDER BY member_until ASC`,
    )
    .all(timestamp, timestamp + windowDays * DAY);
}

/** 某个账号针对某次到期时间的提醒状态 */
function reminderState(userId, memberUntil) {
  const row = db
    .prepare('SELECT site_at, mail_at FROM member_reminders WHERE user_id = ? AND member_until = ?')
    .get(userId, memberUntil);
  return row || { site_at: 0, mail_at: 0 };
}

/** 记下「站内信 / 邮件已经发过」，重复调用不会把时间改回 0 */
function markReminder(userId, memberUntil, patch = {}) {
  db.prepare(
    `INSERT INTO member_reminders (user_id, member_until, site_at, mail_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(user_id, member_until) DO UPDATE SET
       site_at = MAX(member_reminders.site_at, excluded.site_at),
       mail_at = MAX(member_reminders.mail_at, excluded.mail_at)`,
  ).run(userId, memberUntil, Number(patch.site_at) || 0, Number(patch.mail_at) || 0);
}

/** 站内信正文：写完一眼知道还剩几天、去哪儿续费 */
function noticeText(tierName, leftDays, untilText) {
  return `你的「${tierName}」还有 ${leftDays} 天到期（${untilText}），到期后会员权益会暂停。想接着用可以在会员中心续费，同档续费会在原来的到期时间上顺延。`;
}

/** 邮件正文：说清到期时间、到期后的影响和续费入口 */
export function reminderMailText({ name = '', tierName, leftDays, untilText }) {
  const origin = config.publicOrigin || '';
  const lines = [
    `你好，${name || '玩家'}：`,
    '',
    `你开通的「${tierName}」还有 ${leftDays} 天到期，到期时间是 ${untilText}。`,
    '',
    '到期后会员权益会暂停（会员勋章、会员专属内容等会一起收回）；',
    '现在续费不会浪费剩下的天数——同档续费会直接接在原到期时间后面。',
  ];
  if (origin) {
    lines.push('');
    lines.push(`会员中心（查看到期时间、直接续费）：${origin}/member.html`);
  }
  lines.push('');
  lines.push('这封邮件由系统自动发出，不需要回复。');
  return lines.join('\n');
}

/**
 * 扫一轮会员到期提醒。
 * @param {{days?: number}} options 不传 days 用配置里的窗口；传 0 直接跳过（测试 / 临时关闭都方便）
 * @returns {Promise<{checked:number, notified:number, mailed:number}>}
 */
export async function runMembershipReminders({ days } = {}) {
  const windowDays = days === undefined ? remindWindowDays() : Math.max(0, Math.min(MAX_WINDOW_DAYS, Number(days) || 0));
  if (windowDays <= 0) return { checked: 0, notified: 0, mailed: 0 };

  const timestamp = now();
  const members = dueMembers(windowDays);
  let notified = 0;
  let mailed = 0;

  for (const user of members) {
    const tier = findTier(user.member_tier);
    // 只提醒「按天到期」的两档会员；支持者是永久的，没有到期一说
    if (!tier || !tier.monthly) continue;

    const state = reminderState(user.id, user.member_until);
    const leftDays = Math.max(1, Math.ceil((user.member_until - timestamp) / DAY));
    const untilText = timeText(user.member_until);

    if (!state.site_at) {
      const created = notifyAdminMessage(user.id, '会员即将到期', noticeText(tier.name, leftDays, untilText), {
        targetKind: 'member',
      });
      if (created) {
        markReminder(user.id, user.member_until, { site_at: timestamp });
        notified += 1;
      }
    }

    // 没填邮箱就只发站内信；填了就照发，不再纠结邮箱验证状态——
    // 提醒本身是账号自身的会员信息，用户当时填的地址就是收件地址
    const mailReady = !state.mail_at && !!user.email;
    if (mailReady) {
      const sent = await sendMailQuiet({
        kind: 'member',
        to: user.email,
        subject: `方块盒子：你的${tier.name}还有 ${leftDays} 天到期`,
        text: reminderMailText({
          name: user.display_name || user.username,
          tierName: tier.name,
          leftDays,
          untilText,
        }),
      });
      if (sent) {
        markReminder(user.id, user.member_until, { mail_at: timestamp });
        mailed += 1;
      }
    }
  }

  // 顺手清掉半年前的记录，别让这张表一直长（到期时间早就过去的那批不再需要）
  db.prepare('DELETE FROM member_reminders WHERE member_until < ?').run(timestamp - 180 * DAY);

  return { checked: members.length, notified, mailed };
}

/**
 * 启动定时任务：开机先补跑一轮（停机期间到期的也照常提醒），之后每 6 小时扫一次。
 * 去重表保证重启、重复执行都不会多发。
 */
export function startMembershipReminderTimer() {
  if (remindWindowDays() <= 0) {
    console.log('[会员] 到期提醒已关闭（MEMBER_REMIND_DAYS=0）');
    return null;
  }
  const tick = () => {
    runMembershipReminders()
      .then((result) => {
        if (result.notified > 0 || result.mailed > 0) {
          console.log(
            `[会员] 到期提醒：站内信 ${result.notified} 条，邮件 ${result.mailed} 封（检查 ${result.checked} 位会员）`,
          );
        }
      })
      .catch((error) => {
        console.error('[会员] 到期提醒任务出错：', error.message);
      });
  };
  // 等服务完全起来再跑，别和启动时的补结算抢数据库
  setTimeout(tick, 20_000).unref();
  const timer = setInterval(tick, 6 * 60 * 60 * 1000);
  timer.unref();
  return timer;
}
