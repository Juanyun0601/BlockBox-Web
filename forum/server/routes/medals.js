import { db, now, transaction } from '../db.js';
import { badRequest, notFound } from '../lib/http.js';
import { isAdminRole, requireUser } from '../lib/auth.js';
import { enforce } from '../lib/rate-limit.js';
import { evaluateMedals } from '../lib/medals.js';

/** 客户端同步上来的成就 id：<namespace>:<path>，和游戏内 advancement 键一致 */
const ACHIEVEMENT_ID = /^[a-z0-9_.-]+:[a-z0-9_./-]+$/;

export default function register(router) {
  // 我的勋章墙：顺带结算一遍达成条件，新点亮的会在 new_medals 里返回
  router.get('/api/medals', async (ctx) => {
    const user = requireUser(ctx.user);
    return evaluateMedals(user.id, { announce: true });
  });

  // 实例助手同步「生存模式无作弊」下新获得的游戏成就。
  // 只接受新成就（客户端负责排除打开助手之前拿到的），重复 id 自动忽略。
  router.post('/api/medals/game', async (ctx) => {
    const user = requireUser(ctx.user);
    enforce(`medals-game:${user.id}`, 60, 60 * 60 * 1000, '成就同步太频繁，稍后再试');

    const body = await ctx.json();
    const input = Array.isArray(body.achievements) ? body.achievements.slice(0, 50) : [];
    if (input.length === 0) throw badRequest('没有要同步的游戏成就', 'empty');

    const added = [];
    const timestamp = now();
    transaction(() => {
      const insert = db.prepare(
        `INSERT OR IGNORE INTO user_game_achievements
           (user_id, achievement_id, title, condition, world, earned_at, recorded_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const raw of input) {
        const id = String(raw?.id || '').trim().toLowerCase();
        if (!ACHIEVEMENT_ID.test(id) || id.length > 120) continue;
        const title = String(raw?.title || '').trim().slice(0, 80) || id;
        const condition = String(raw?.condition || '').trim().slice(0, 200);
        const world = String(raw?.world || '').trim().slice(0, 60);
        const earnedAt = Math.floor(Number(raw?.earned_at) || 0);
        if (earnedAt <= 0 || earnedAt > timestamp + 86400) continue;
        const result = insert.run(user.id, id, title, condition, world, earnedAt, timestamp);
        if (Number(result.changes) > 0) added.push({ id, title });
      }
    });

    const total = db
      .prepare('SELECT COUNT(*) AS n FROM user_game_achievements WHERE user_id = ?')
      .get(user.id).n;
    return { ok: true, added, total };
  });

  // 别人的勋章：公开只返回已点亮的，未解锁条件不外露
  router.get('/api/users/:id/medals', async (ctx) => {
    const userId = Number(ctx.params.id);
    const row = db.prepare('SELECT id, status FROM users WHERE id = ?').get(userId);
    if (!row) throw notFound('用户不存在');
    if (row.status === 'banned' && !isAdminRole(ctx.user?.role) && ctx.user?.id !== row.id) {
      throw notFound('用户不存在');
    }
    return evaluateMedals(row.id, { onlyEarned: true });
  });
}
