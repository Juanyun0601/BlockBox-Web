import { db, ensureProfile } from '../db.js';
import { enforce } from '../lib/http.js';
import { yggdrasilProfile } from '../lib/store.js';
import {
  YggError,
  assertUsable,
  checkPassword,
  findAccount,
  findJoined,
  invalidateToken,
  issueToken,
  metaPayload,
  profileResponse,
  recordJoin,
  refreshToken,
  tokenRow,
  validateToken,
} from '../lib/yggdrasil.js';

/** Yggdrasil 成功但无内容：204 No Content */
function noContent(ctx) {
  ctx.res.writeHead(204, { 'cache-control': 'no-store' });
  ctx.res.end();
  return null;
}

function profileFor(user) {
  return yggdrasilProfile(ensureProfile(user));
}

function selectedProfile(profile) {
  return {
    id: profile.id,
    name: profile.name,
    ...(profile.model === 'slim' ? { model: 'slim' } : {}),
  };
}

export default function register(router) {
  // 服务端元数据：authlib-injector 启动时先读这里，拿到签名公钥和信任域名
  router.get('/api/yggdrasil', async () => metaPayload());
  router.get('/api/yggdrasil/', async () => metaPayload());

  // 用论坛账号密码登录（第三方启动器里填的就是这个）
  router.post('/api/yggdrasil/authserver/authenticate', async (ctx) => {
    const body = await ctx.json();
    const name = String(body.username || '').trim();
    enforce(`ygg-auth:${ctx.ip}`, 30, 10 * 60 * 1000, '登录尝试太频繁');
    if (name) enforce(`ygg-auth-user:${name.toLowerCase()}`, 15, 10 * 60 * 1000, '该账号尝试太频繁');

    const user = findAccount(name);
    if (!user || !checkPassword(user, body.password)) {
      throw new YggError('ForbiddenOperationException', '用户名或密码不正确');
    }
    assertUsable(user);

    const profile = profileFor(user);
    const { accessToken, clientToken } = issueToken(user.id, String(body.clientToken || ''));
    return {
      accessToken,
      clientToken,
      availableProfiles: [selectedProfile(profile)],
      selectedProfile: selectedProfile(profile),
      ...(body.requestUser ? { user: { id: user.id.toString(16), username: user.username, properties: [] } } : {}),
    };
  });

  // 刷新令牌：给启动器续期用，旧令牌立刻作废
  router.post('/api/yggdrasil/authserver/refresh', async (ctx) => {
    const body = await ctx.json();
    const oldToken = String(body.accessToken || '');
    const row = tokenRow(oldToken);
    if (!row) throw new YggError('ForbiddenOperationException', '无效的 accessToken');
    const refreshed = refreshToken(oldToken);
    if (!refreshed) throw new YggError('ForbiddenOperationException', 'accessToken 已过期');

    if (body.clientToken && refreshed.client_token && String(body.clientToken) !== refreshed.client_token) {
      throw new YggError('ForbiddenOperationException', 'clientToken 不匹配');
    }

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(refreshed.user_id);
    assertUsable(user);
    const profile = profileFor(user);
    const { accessToken, clientToken } = issueToken(user.id, refreshed.client_token);
    invalidateToken(oldToken);

    return {
      accessToken,
      clientToken,
      selectedProfile: selectedProfile(profile),
      availableProfiles: [selectedProfile(profile)],
      ...(body.requestUser ? { user: { id: user.id.toString(16), username: user.username, properties: [] } } : {}),
    };
  });

  router.post('/api/yggdrasil/authserver/validate', async (ctx) => {
    const body = await ctx.json();
    if (!validateToken(String(body.accessToken || ''))) {
      throw new YggError('ForbiddenOperationException', 'invalid token');
    }
    return noContent(ctx);
  });

  router.post('/api/yggdrasil/authserver/invalidate', async (ctx) => {
    const body = await ctx.json();
    invalidateToken(String(body.accessToken || ''));
    return noContent(ctx);
  });

  // 退出登录：用密码确认身份后清掉该账号所有令牌
  router.post('/api/yggdrasil/authserver/signout', async (ctx) => {
    const body = await ctx.json();
    const user = findAccount(String(body.username || ''));
    if (!user || !checkPassword(user, body.password)) {
      throw new YggError('ForbiddenOperationException', '用户名或密码不正确');
    }
    db.prepare('DELETE FROM skin_tokens WHERE user_id = ?').run(user.id);
    return noContent(ctx);
  });

  // 皮肤 / 披风展示：客户端（或 authlib-injector）按 UUID 取签名后的材质
  router.get('/api/yggdrasil/sessionserver/session/minecraft/profile/:uuid', async (ctx) => {
    const uuid = String(ctx.params.uuid || '').replace(/-/g, '').toLowerCase();
    const profile = db
      .prepare("SELECT * FROM skin_profiles WHERE REPLACE(player_uuid, '-', '') = ? COLLATE NOCASE")
      .get(uuid);
    if (!profile) return noContent(ctx);
    const unsigned = String(ctx.url.searchParams.get('unsigned') || '').toLowerCase() === 'true';
    return profileResponse(yggdrasilProfile(profile), { unsigned });
  });

  // 进服：启动器拿到服务器 serverId 后回调这里
  router.post('/api/yggdrasil/sessionserver/session/minecraft/join', async (ctx) => {
    const body = await ctx.json();
    recordJoin(String(body.accessToken || ''), String(body.serverId || ''), String(body.selectedProfile || ''));
    return noContent(ctx);
  });

  // 服务器侧校验：刚进服的玩家会在这里被查到，带完整材质
  router.get('/api/yggdrasil/sessionserver/session/minecraft/hasJoined', async (ctx) => {
    const username = ctx.url.searchParams.get('username') || '';
    const serverId = ctx.url.searchParams.get('serverId') || '';
    const profile = findJoined(username, serverId);
    if (!profile) return noContent(ctx);
    return profileResponse(yggdrasilProfile(profile));
  });

  // 按名字批量查 UUID（部分启动器 / 服务器插件会用到）
  router.post('/api/yggdrasil/api/profiles/minecraft', async (ctx) => {
    const parsed = await ctx.json();
    const list = Array.isArray(parsed) ? parsed : parsed.names;
    if (!Array.isArray(list)) throw new YggError('IllegalArgumentException', '请求内容必须是名字数组');
    return list
      .slice(0, 20)
      .map((name) => db.prepare('SELECT * FROM skin_profiles WHERE player_name = ? COLLATE NOCASE').get(String(name || '')))
      .filter(Boolean)
      .map((profile) => ({ id: profile.player_uuid.replace(/-/g, ''), name: profile.player_name }));
  });

  // 兼容部分启动器探测的根路径
  router.get('/api/yggdrasil/api/user/profile/:uuid', async (ctx) => {
    const uuid = String(ctx.params.uuid || '').replace(/-/g, '').toLowerCase();
    const profile = db
      .prepare("SELECT * FROM skin_profiles WHERE REPLACE(player_uuid, '-', '') = ? COLLATE NOCASE")
      .get(uuid);
    if (!profile) return noContent(ctx);
    return { id: profile.player_uuid.replace(/-/g, ''), name: profile.player_name, properties: [] };
  });
}
