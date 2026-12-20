/**
 * 问卷调研路由。
 *
 * - 管理后台：/api/admin/surveys 发布、结束、查看答卷；
 * - 方块盒子启动器：/api/app/surveys/active 取当前问卷，提交答案。
 *
 * 都挂在 /api/app/ 下的公开接口绕开人机验证门禁：启动器可能还没登录论坛，
 * 而且弹窗不应该先让用户拖一次滑块才能填问卷。是否登录由 Cookie 自动识别，
 * 未登录时用启动器本机的 client_id 去重。
 */
import { requireAdmin } from '../lib/auth.js';
import { enforce } from '../lib/rate-limit.js';
import {
  createSurvey,
  getActiveSurveyFor,
  getSurveyResponses,
  listSurveys,
  removeSurvey,
  setSurveyStatus,
  submitSurvey,
  updateSurvey,
} from '../lib/surveys.js';

export default function register(router) {
  // ---------------- 方块盒子启动器 ----------------

  /** 当前进行中的问卷；已经交过卷的客户端会拿到 submitted=true */
  router.get('/api/app/surveys/active', async (ctx) => {
    const clientId = String(ctx.url.searchParams.get('client_id') || '').trim();
    return getActiveSurveyFor({ userId: ctx.user ? ctx.user.id : 0, clientId });
  });

  /** 提交答卷（同一账号 / 同一客户端只能交一次） */
  router.post('/api/app/surveys/:id/responses', async (ctx) => {
    enforce(`survey-submit-ip:${ctx.ip}`, 120, 60 * 60 * 1000, '提交太频繁');
    const body = await ctx.json();
    return submitSurvey(ctx.params.id, body, ctx.user);
  });

  // ---------------- 管理后台 ----------------

  router.get('/api/admin/surveys', async (ctx) => {
    requireAdmin(ctx.user);
    const surveys = listSurveys();
    const active = surveys.find((survey) => survey.status === 'active');
    return { surveys, active_id: active ? active.id : 0 };
  });

  router.post('/api/admin/surveys', async (ctx) => {
    const admin = requireAdmin(ctx.user);
    const body = await ctx.json();
    return { survey: createSurvey(body, admin) };
  });

  /** status：active 发布（自动结束其它进行中的问卷）/ closed 结束 / draft 退回编辑 */
  router.patch('/api/admin/surveys/:id', async (ctx) => {
    requireAdmin(ctx.user);
    const body = await ctx.json();
    if (body && body.status !== undefined) {
      return { survey: setSurveyStatus(ctx.params.id, String(body.status)) };
    }
    return { survey: updateSurvey(ctx.params.id, body) };
  });

  router.delete('/api/admin/surveys/:id', async (ctx) => {
    requireAdmin(ctx.user);
    removeSurvey(ctx.params.id);
    return { ok: true };
  });

  router.get('/api/admin/surveys/:id/responses', async (ctx) => {
    requireAdmin(ctx.user);
    return getSurveyResponses(ctx.params.id);
  });
}
