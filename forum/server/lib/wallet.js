/**
 * 余额（钱包）
 *
 * 余额是「元」，库里按分存（整数），避免浮点误差。
 * 用途：
 *   - 买东西（会员 / 方块包）时可以直接用余额付，不走第三方支付；
 *   - 创作者流量池的每日分成直接打到余额里；
 *   - 充值记录、消费记录、分成记录统一记在 wallet_transactions，账单页按它展示。
 *
 * 余额只能通过下面几个函数改，保证「改余额」和「记流水」永远成对出现。
 */
import { db, now } from '../db.js';
import { badRequest, notFound } from './http.js';

/**
 * 充值档位（元）。想加金额改这里即可，前端会跟着列出来。
 */
export const TOPUP_PACKAGES = [
  { id: 't10', amount: '10.00' },
  { id: 't30', amount: '30.00' },
  { id: 't68', amount: '68.00' },
  { id: 't128', amount: '128.00' },
  { id: 't328', amount: '328.00' },
].map((item) => ({ ...item, cents: Math.round(Number(item.amount) * 100) }));

export const TOPUP_MIN_CENTS = 10; // 最低 0.10 元，和支付渠道的最小金额对齐
/** 自定义充值的上限（元），防止误输入把收银台打爆 */
export const TOPUP_MAX_CENTS = 2000000; // ¥20000

/**
 * 自定义充值金额：转成分并校验范围。
 * @returns {{cents:number, amount:string}|null} 不合法返回 null
 */
export function parseCustomTopup(value) {
  const raw = String(value ?? '').trim().replace(/[^\d.]/g, '');
  if (!raw) return null;
  const cents = Math.round(Number(raw) * 100);
  if (!Number.isFinite(cents) || cents < TOPUP_MIN_CENTS || cents > TOPUP_MAX_CENTS) return null;
  return { cents, amount: (cents / 100).toFixed(2) };
}

/** 按 id 找充值档位 */
export function findTopup(id) {
  const key = String(id || '').trim().toLowerCase();
  return TOPUP_PACKAGES.find((item) => item.id === key) || null;
}

/** 分 → "12.34" */
export const money = (cents) => (Number(cents || 0) / 100).toFixed(2);

/** 元 → 分（接受 "6" / "6.00" / 6） */
export const centsOf = (value) => Math.round((Number(value) || 0) * 100);

/** 账号余额（分） */
export function balanceCents(userId) {
  const row = db.prepare('SELECT balance_cents FROM users WHERE id = ?').get(userId);
  if (!row) throw notFound('用户不存在');
  return Number(row.balance_cents) || 0;
}

/**
 * 加余额 + 记流水。调用方要自己包事务（多步操作时）。
 * @param {string} kind recharge / purchase(负数) / creator_pool / admin
 */
export function addBalance(userId, amountCents, kind, note, refNo = '') {
  const amount = Math.round(Number(amountCents) || 0);
  if (!amount) return 0;
  const result = db
    .prepare('UPDATE users SET balance_cents = balance_cents + ? WHERE id = ?')
    .run(amount, userId);
  if (Number(result.changes) < 1) throw notFound('用户不存在');
  db.prepare(
    `INSERT INTO wallet_transactions (user_id, amount_cents, kind, note, ref_no, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(userId, amount, kind, String(note || '').slice(0, 120), String(refNo || ''), now());
  return amount;
}

/** 扣余额 + 记流水；余额不够直接抛错 */
export function spendBalance(userId, amountCents, note, refNo = '') {
  const amount = Math.abs(Math.round(Number(amountCents) || 0));
  const current = balanceCents(userId);
  if (current < amount) {
    throw badRequest(`余额不足，还差 ¥${money(amount - current)}`, 'not_enough_balance');
  }
  return addBalance(userId, -amount, 'purchase', note, refNo);
}

/** 钱包页数据：余额 + 充值档位 + 最近流水 */
export function walletState(userId, { limit = 10 } = {}) {
  return {
    balance: money(balanceCents(userId)),
    balance_cents: balanceCents(userId),
    packages: TOPUP_PACKAGES.map((item) => ({ id: item.id, amount: item.amount, cents: item.cents })),
    transactions: listTransactions(userId, { limit }),
  };
}

/** 流水列表（新 → 旧） */
export function listTransactions(userId, { limit = 20, offset = 0 } = {}) {
  const rows = db
    .prepare(
      `SELECT id, amount_cents, kind, note, ref_no, created_at
         FROM wallet_transactions
        WHERE user_id = ?
        ORDER BY created_at DESC, id DESC
        LIMIT ? OFFSET ?`,
    )
    .all(
      userId,
      Math.max(1, Math.min(100, Number(limit) || 20)),
      Math.max(0, Number(offset) || 0),
    );
  return rows.map((row) => ({
    id: row.id,
    amount: money(row.amount_cents),
    amount_cents: Number(row.amount_cents) || 0,
    kind: row.kind,
    note: row.note || '',
    ref_no: row.ref_no || '',
    created_at: row.created_at,
  }));
}

/** 流水总条数（账单页分页用） */
export function countTransactions(userId) {
  return Number(
    db.prepare('SELECT COUNT(*) AS n FROM wallet_transactions WHERE user_id = ?').get(userId).n || 0,
  );
}

/** 账单里的流水类型文案 */
export const WALLET_KIND_LABELS = {
  recharge: '余额充值',
  purchase: '消费',
  creator_pool: '创作分成',
  admin: '管理员调整',
};
