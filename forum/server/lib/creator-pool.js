/**
 * 创作者流量池
 *
 * 规则：会员收入的三分之一进入创作者池，按「作品数量」比例分给所有发过作品的作者，
 * 次日自动打到作者余额里（一天结算一次，已结算的日期不会重复发放）。
 *
 * 口径：
 *   - 只算会员订单里已支付的钱（开通会员 product_kind = 'member'、升级补差价
 *     product_kind = 'member_upgrade' 都算），方块包和余额充值不进池子；
 *   - 作品 = 插件 / 投影 / 教程三种内容，一个帖子里同类内容只算 1 份；
 *   - 被删除的作品不计入；
 *   - 池子按分计算，除不尽的钱按「谁剩得多」逐分补，保证发出去的总和等于池子金额。
 *
 * 结算在服务启动时补跑最近 7 天、之后每天 00:10（论坛时区）跑一次。
 */
import { db, now, transaction } from '../db.js';
import { addBalance } from './wallet.js';
import { localDay, shiftDay } from './points.js';

/** 进入创作者池的比例（1/3），想改成 30% 就写 0.3 */
export const POOL_RATIO = 1 / 3;

/** 每天最多把池子发到多少钱（分）；0 表示不封顶 */
export const POOL_DAILY_CAP_CENTS = 0;

/** 一个作者的作品数（插件 / 投影 / 教程，按帖子去重，未删除才算） */
function worksCountByAuthor() {
  const rows = db
    .prepare(
      `SELECT author_id AS user_id, COUNT(DISTINCT thread_id) AS n
         FROM (
           SELECT t.id AS thread_id, t.author_id
             FROM threads t
            WHERE t.deleted = 0
              AND (
                EXISTS (SELECT 1 FROM thread_plugins p WHERE p.thread_id = t.id)
                OR EXISTS (SELECT 1 FROM thread_schematics s WHERE s.thread_id = t.id)
                OR EXISTS (SELECT 1 FROM thread_tutorials u WHERE u.thread_id = t.id)
              )
         )
        GROUP BY author_id`,
    )
    .all();
  return rows
    .map((row) => ({ userId: Number(row.user_id), works: Number(row.n) || 0 }))
    .filter((item) => item.userId > 0 && item.works > 0);
}

/** 某天已支付的会员订单总额（分）：开通会员 + 升级补差价，都是会员费 */
function memberRevenueCents(day) {
  // created_at / paid_at 都是秒级时间戳；按论坛时区取当天 0 点～次日 0 点
  const [year, month, date] = String(day).split('-').map(Number);
  const start = Math.floor(
    Date.UTC(year, month - 1, date, 0, 0, 0) / 1000 - 8 * 3600,
  );
  const end = start + 86400;
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(money_cents), 0) AS total
         FROM point_orders
        WHERE product_kind IN ('member', 'member_upgrade') AND status = 'paid'
          AND COALESCE(NULLIF(paid_at, 0), created_at) >= ?
          AND COALESCE(NULLIF(paid_at, 0), created_at) < ?`,
    )
    .get(start, end);
  return Number(row.total) || 0;
}

/**
 * 结算某一天。
 * @returns {{day:string, settled:boolean, pool_cents:number, creators:number, skipped?:string}}
 */
export function settleCreatorPool(day = shiftDay(localDay(), -1)) {
  const existed = db.prepare('SELECT day FROM creator_pool_days WHERE day = ?').get(day);
  if (existed) return { day, settled: false, pool_cents: 0, creators: 0, skipped: 'already' };

  const revenue = memberRevenueCents(day);
  // 三分之一按四舍五入取整：池子尽量贴近确切的 1/3，不长期向平台一侧偏
  let pool = Math.round(revenue * POOL_RATIO);
  if (POOL_DAILY_CAP_CENTS > 0) pool = Math.min(pool, POOL_DAILY_CAP_CENTS);
  if (pool <= 0) {
    db.prepare(
      `INSERT INTO creator_pool_days (day, revenue_cents, pool_cents, creator_count, work_count, settled_at)
       VALUES (?, ?, 0, 0, 0, ?)`,
    ).run(day, revenue, now());
    return { day, settled: true, pool_cents: 0, creators: 0 };
  }

  const authors = worksCountByAuthor();
  const totalWorks = authors.reduce((sum, item) => sum + item.works, 0);
  if (authors.length === 0 || totalWorks === 0) {
    db.prepare(
      `INSERT INTO creator_pool_days (day, revenue_cents, pool_cents, creator_count, work_count, settled_at)
       VALUES (?, ?, 0, 0, 0, ?)`,
    ).run(day, revenue, now());
    return { day, settled: true, pool_cents: 0, creators: 0, skipped: 'no_creator' };
  }

  // 按作品数比例分，先取整，余下的分按小数部分从大到小补
  const shares = authors.map((item) => {
    const exact = (pool * item.works) / totalWorks;
    const base = Math.floor(exact);
    return { ...item, amount: base, fraction: exact - base };
  });
  let remain = pool - shares.reduce((sum, item) => sum + item.amount, 0);
  shares
    .slice()
    .sort((a, b) => b.fraction - a.fraction)
    .forEach((item) => {
      if (remain <= 0) return;
      const target = shares.find((s) => s.userId === item.userId);
      if (target) {
        target.amount += 1;
        remain -= 1;
      }
    });

  transaction(() => {
    for (const share of shares) {
      if (share.amount <= 0) continue;
      addBalance(
        share.userId,
        share.amount,
        'creator_pool',
        `创作分成 · ${day}（${share.works} 份作品）`,
        `pool:${day}`,
      );
    }
    db.prepare(
      `INSERT INTO creator_pool_days (day, revenue_cents, pool_cents, creator_count, work_count, settled_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(day, revenue, pool, shares.filter((item) => item.amount > 0).length, totalWorks, now());
  });

  return {
    day,
    settled: true,
    pool_cents: pool,
    creators: shares.filter((item) => item.amount > 0).length,
  };
}

/** 补跑最近 n 天没结算的（启动时用），今天不结算（当天还没过完） */
export function settleRecentDays(days = 7) {
  const results = [];
  for (let i = 1; i <= days; i += 1) {
    const day = shiftDay(localDay(), -i);
    try {
      const result = settleCreatorPool(day);
      if (result.settled && result.pool_cents > 0) results.push(result);
    } catch (error) {
      console.error(`[创作池] ${day} 结算失败：`, error.message);
    }
  }
  return results;
}

/** 池子概览：累计发放、昨日池子、参与作者数（会员页 / 账单页展示） */
export function poolOverview() {
  const total = db
    .prepare('SELECT COALESCE(SUM(pool_cents), 0) AS s, COUNT(*) AS n FROM creator_pool_days')
    .get();
  const last = db
    .prepare(
      `SELECT day, revenue_cents, pool_cents, creator_count, work_count
         FROM creator_pool_days
        ORDER BY day DESC
        LIMIT 1`,
    )
    .get();
  return {
    ratio: '1/3',
    total_cents: Number(total.s) || 0,
    days: Number(total.n) || 0,
    last: last
      ? {
          day: last.day,
          revenue_cents: Number(last.revenue_cents) || 0,
          pool_cents: Number(last.pool_cents) || 0,
          creators: Number(last.creator_count) || 0,
          works: Number(last.work_count) || 0,
        }
      : null,
  };
}

/** 我的创作分成记录（账单页用） */
export function myPoolIncome(userId, limit = 20) {
  return db
    .prepare(
      `SELECT amount_cents, note, created_at
         FROM wallet_transactions
        WHERE user_id = ? AND kind = 'creator_pool'
        ORDER BY created_at DESC
        LIMIT ?`,
    )
    .all(userId, Math.max(1, Math.min(100, Number(limit) || 20)))
    .map((row) => ({
      amount: (Number(row.amount_cents) / 100).toFixed(2),
      note: row.note || '',
      created_at: row.created_at,
    }));
}
