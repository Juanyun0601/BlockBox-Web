/**
 * 测试辅助：造一个「有作品」的作者，再结算指定日期的创作者流量池
 * 用法：node --disable-warning=ExperimentalWarning scripts/pool-settle.js [YYYY-MM-DD]
 *
 * 只在 npm run pay:smoke 里调用：用临时库跑，不动线上数据。
 * 输出一行 JSON：{ day, pool_cents, creators, balances: [{ user_id, balance_cents }] }
 */
import { db, now } from '../server/db.js';
import { settleCreatorPool } from '../server/lib/creator-pool.js';

const day = process.argv[2] || new Date().toISOString().slice(0, 10);

// 1. 造一个作者账号
const username = 'pool_creator_test';
let user = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (!user) {
  const timestamp = now();
  const result = db
    .prepare(
      `INSERT INTO users (username, display_name, pass_hash, created_at, last_seen_at)
       VALUES (?, ?, 'x', ?, ?)`,
    )
    .run(username, '流量池测试作者', timestamp, timestamp);
  user = { id: Number(result.lastInsertRowid) };
}

// 2. 给他挂一个教程作品（教程表只有 thread_id + created_at，不用真的传文件）
const board =
  db.prepare("SELECT id FROM boards WHERE slug = 'tutorial-share'").get() ||
  db.prepare('SELECT id FROM boards LIMIT 1').get();
const existing = db
  .prepare('SELECT id FROM threads WHERE author_id = ? AND deleted = 0 LIMIT 1')
  .get(user.id);
let threadId = existing?.id;
if (!threadId) {
  const timestamp = now();
  threadId = Number(
    db
      .prepare(
        `INSERT INTO threads (board_id, author_id, title, created_at, last_post_at, last_post_user_id)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(board.id, user.id, '流量池测试作品', timestamp, timestamp, user.id).lastInsertRowid,
  );
  db.prepare('INSERT OR IGNORE INTO thread_tutorials (thread_id, created_at) VALUES (?, ?)').run(
    threadId,
    timestamp,
  );
}

// 3. 结算
const result = settleCreatorPool(day);
const balances = db
  .prepare('SELECT id AS user_id, balance_cents FROM users WHERE balance_cents > 0 ORDER BY id')
  .all()
  .map((row) => ({ user_id: Number(row.user_id), balance_cents: Number(row.balance_cents) }));

console.log(
  JSON.stringify({
    day,
    pool_cents: result.pool_cents,
    creators: result.creators,
    skipped: result.skipped || '',
    balances,
  }),
);
db.close();
