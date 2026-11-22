/**
 * 社区活动：活动详情页与排行榜。
 *
 * 活动规则和发放在 lib/activity.js 里；这里只对外提供只读数据：
 *   GET /api/activity  活动信息 + 全站统计 + 排行榜 + 当前账号的活动收益
 */
import { activityOverview } from '../lib/activity.js';

export default function register(router) {
  router.get('/api/activity', async (ctx) => activityOverview(ctx.user ? ctx.user.id : 0));
}
