import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import {
  db,
  ensureProfile,
  now,
  playerNamePattern,
  playerNameTaken,
  sha256Hex,
  suggestPlayerName,
  textureUrl,
} from '../db.js';
import { badRequest, enforce, notFound, readRawBody, readJsonBody, sendJson, serializeCookie } from '../lib/http.js';
import {
  publicUser,
  requireAdmin,
  requireUser,
  safeNext,
  loginUrl,
  forumLoginUrl,
} from '../lib/auth.js';
import { handleForumOAuthCallback, oauthEnabled, oauthStateCookie, startForumOAuth } from '../lib/oauth.js';
import { validateTexture } from '../lib/png.js';
import {
  addComment,
  applyTexture,
  commentCount,
  copyTextureToWardrobe,
  createReport,
  deleteTexture,
  favoriteCount,
  favoritesForUser,
  featuredTextures,
  getComment,
  getReport,
  getTexture,
  historyForUser,
  isFavorited,
  isLiked,
  listComments,
  listLibrary,
  listReports,
  markDownload,
  myTextures,
  openReportExists,
  profileJson,
  publicProfile,
  relatedByOwner,
  removeComment,
  resolveReport,
  saveTexture,
  siteStats,
  textureJson,
  toggleFavorite,
  toggleLike,
  yggdrasilProfile,
} from '../lib/store.js';
import { issueToken, metaPayload } from '../lib/yggdrasil.js';

/** 官方内置皮肤：从 web/assets/skins 直接读，不占用户上传空间 */
const PRESETS = [
  { key: 'steve', name: 'Steve', model: 'classic', desc: '经典史蒂夫' },
  { key: 'alex', name: 'Alex', model: 'slim', desc: '经典艾利克斯' },
  { key: 'ari', name: 'Ari', model: 'classic', desc: '默认角色 Ari' },
  { key: 'efe', name: 'Efe', model: 'classic', desc: '默认角色 Efe' },
  { key: 'kai', name: 'Kai', model: 'classic', desc: '默认角色 Kai' },
  { key: 'makena', name: 'Makena', model: 'classic', desc: '默认角色 Makena' },
  { key: 'noor', name: 'Noor', model: 'classic', desc: '默认角色 Noor' },
  { key: 'sunny', name: 'Sunny', model: 'classic', desc: '默认角色 Sunny' },
  { key: 'zuri', name: 'Zuri', model: 'classic', desc: '默认角色 Zuri' },
];

const PRESET_DIR = path.join(config.webDir, 'assets', 'skins');

function presetJson(item) {
  return {
    key: item.key,
    name: item.name,
    model: item.model,
    desc: item.desc,
    url: `/assets/skins/${item.key}.png`,
  };
}

/**
 * 档案 JSON + 首次起名弹窗的预填词。
 * 网页（core.js）和启动器（皮肤站整页）都读同一份，弹窗里的建议名字不会两处不一样。
 */
function profilePayload(user) {
  const profile = ensureProfile(user);
  const data = profileJson(profile, publicUser(user));
  if (data) data.name_suggestion = suggestPlayerName(user, profile);
  return data;
}

/** 我的资料 + 衣柜 + 预设，一次拿全，前端不用来回请求 */
function mePayload(user) {
  return {
    user: publicUser(user),
    profile: profilePayload(user),
    textures: myTextures(user.id, 'skin'),
    capes: myTextures(user.id, 'cape'),
    presets: PRESETS.map(presetJson),
    server: {
      yggdrasil: `${config.publicOrigin}/api/yggdrasil`,
      launcher: config.launcherDownloadUrl,
    },
  };
}

export default function register(router) {
  // 浏览器默认会请求 /favicon.ico：302 到站点图标，避免控制台 404
  router.get('/favicon.ico', async (ctx) => {
    ctx.res.writeHead(302, {
      location: '/assets/img/favicon.png',
      'cache-control': 'public, max-age=86400',
    });
    ctx.res.end();
    return null;
  });

  // ------------------------------------------------------------ 站点信息
  router.get('/api/site', async (ctx) => ({
    site: {
      name: config.siteName,
      desc: config.siteDesc,
      version: config.siteVersion,
      origin: config.publicOrigin,
      forum: config.forumBaseUrl,
      website: config.links.website,
      github: config.links.github,
      launcher: config.launcherDownloadUrl,
      yggdrasil: `${config.publicOrigin}/api/yggdrasil`,
      login_url: loginUrl('/'),
    },
    stats: siteStats(),
    featured: featuredTextures(8),
    presets: PRESETS.map(presetJson),
    me: ctx.user ? { user: publicUser(ctx.user), profile: profilePayload(ctx.user) } : null,
  }));

  router.get('/api/presets', async () => PRESETS.map(presetJson));

  // 服务端地址：给「如何加入」区块和启动器复制用
  router.get('/api/server', async () => ({
    yggdrasil: `${config.publicOrigin}/api/yggdrasil`,
    meta: metaPayload().meta,
    skin_domains: config.skinDomains,
  }));

  // ------------------------------------------------------------ 当前账号
  router.get('/api/me', async (ctx) => {
    if (!ctx.user) return { me: null, login_url: loginUrl('/my.html') };
    return mePayload(ctx.user);
  });

  router.get('/api/me/favorites', async (ctx) => {
    const user = requireUser(ctx);
    return { items: favoritesForUser(user.id) };
  });

  router.get('/api/me/history', async (ctx) => {
    const user = requireUser(ctx);
    return { items: historyForUser(user.id, ctx.url.searchParams.get('limit') || 30) };
  });

  // 启动器皮肤站窗口用论坛登录态直接换游戏令牌：拿到就能把皮肤站角色
  // 同步成可进游戏的账户，省得再手填一次论坛密码走 authenticate。
  // 令牌和 authenticate 发出的同源同有效期，游戏端验证 / 刷新逻辑不变。
  router.post('/api/me/game-token', async (ctx) => {
    const user = requireUser(ctx);
    enforce(`game-token:${user.id}`, 10, 10 * 60 * 1000, '同步游戏令牌太频繁，稍后再试');
    const profile = yggdrasilProfile(ensureProfile(user));
    const { accessToken, clientToken } = issueToken(user.id);
    return { accessToken, clientToken, profile };
  });

  router.post('/api/profile', async (ctx) => {
    const user = requireUser(ctx);
    enforce(`profile:${user.id}`, 30, 60 * 60 * 1000, '修改资料太频繁');
    const body = await ctx.json();
    const profile = ensureProfile(user);

    let playerName = profile.player_name;
    // 玩家名一律要本人确认一次：确认后不再弹「起个名字」，中途只改模型 / 简介不影响这个标记
    let nameSet = profile.name_set ? 1 : 0;
    if (body.player_name !== undefined) {
      const name = String(body.player_name || '').trim();
      if (!playerNamePattern.test(name)) {
        throw badRequest('玩家名只能包含字母、数字、下划线，长度 3–16 位', 'bad_player_name');
      }
      if (/^_+$/.test(name)) throw badRequest('玩家名不能全是下划线', 'bad_player_name');
      if (playerNameTaken(name, user.id)) throw badRequest('这个玩家名已经被占用了', 'player_name_taken');
      playerName = name;
      nameSet = 1;
    }

    const model =
      body.model === 'slim' || body.model === 'classic' ? body.model : profile.model;
    const about = body.about === undefined ? profile.about : String(body.about).slice(0, 200);

    db.prepare(
      'UPDATE skin_profiles SET player_name = ?, model = ?, about = ?, name_set = ?, updated_at = ? WHERE user_id = ?',
    ).run(playerName, model, about, nameSet, now(), user.id);
    return { profile: profilePayload(user) };
  });

  // ------------------------------------------------------------ 衣柜：上传
  router.post('/api/textures', async (ctx) => {
    const user = requireUser(ctx);
    enforce(`upload:${user.id}`, 60, 60 * 60 * 1000, '上传皮肤太频繁，稍后再试');
    enforce(`upload-ip:${ctx.ip}`, 120, 60 * 60 * 1000, '上传皮肤太频繁，稍后再试');

    const kind = ctx.url.searchParams.get('kind') === 'cape' ? 'cape' : 'skin';
    const model = ctx.url.searchParams.get('model') === 'slim' ? 'slim' : 'classic';
    const name = String(ctx.url.searchParams.get('name') || '').slice(0, 40);
    const isPublic = ctx.url.searchParams.get('public') === '1';
    const limit = kind === 'cape' ? config.maxCapeBytes : config.maxSkinBytes;

    const raw = await readRawBody(ctx.req, limit);
    if (!raw.length) throw badRequest('没有收到图片内容', 'empty_file');
    const checked = validateTexture(raw, kind);
    if (!checked.ok) throw badRequest(checked.message, 'bad_texture');

    const texture = saveTexture(user.id, raw, { kind, model, name, isPublic });
    return { texture: textureJson(getTexture(texture.id), { liked: isLiked(texture.id, user.id) }) };
  });

  // 直接上传一张本地选择的内置皮肤（不用把文件先下载到本机）
  router.post('/api/presets/:key/use', async (ctx) => {
    const user = requireUser(ctx);
    const preset = PRESETS.find((item) => item.key === ctx.params.key);
    if (!preset) throw notFound('预设皮肤不存在');
    const file = path.join(PRESET_DIR, `${preset.key}.png`);
    if (!fs.existsSync(file)) throw notFound('预设文件缺失');
    const raw = fs.readFileSync(file);
    const texture = saveTexture(user.id, raw, {
      kind: 'skin',
      model: preset.model,
      name: preset.name,
      isPublic: false,
    });
    applyTexture(user, texture);
    return { texture: textureJson(texture), profile: profileJson(ensureProfile(user)) };
  });

  // 把公开皮肤复制进自己的衣柜并立刻穿上
  router.post('/api/textures/:id/use', async (ctx) => {
    const user = requireUser(ctx);
    const source = getTexture(ctx.params.id);
    if (!source) throw notFound('皮肤不存在');
    if (!source.public && source.user_id !== user.id) {
      throw badRequest('这位玩家没有公开这张皮肤', 'not_public');
    }
    const mine = copyTextureToWardrobe(user.id, source);
    applyTexture(user, mine);
    return { texture: textureJson(mine), profile: profileJson(ensureProfile(user)) };
  });

  router.post('/api/textures/:id/apply', async (ctx) => {
    const user = requireUser(ctx);
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    if (texture.user_id !== user.id) {
      // 别人的公开皮肤：先复制一份再穿，避免以后对方删了这里跟着丢
      if (!texture.public) throw badRequest('不能使用别人未公开的皮肤', 'not_public');
      const mine = copyTextureToWardrobe(user.id, texture);
      applyTexture(user, mine);
      return { texture: textureJson(mine), profile: profileJson(ensureProfile(user)) };
    }
    applyTexture(user, texture);
    return { texture: textureJson(texture), profile: profileJson(ensureProfile(user)) };
  });

  router.patch('/api/textures/:id', async (ctx) => {
    const user = requireUser(ctx);
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    if (texture.user_id !== user.id) throw notFound('皮肤不存在');
    const body = await ctx.json();
    const name = body.name === undefined ? texture.name : String(body.name).slice(0, 40);
    const isPublic = body.public === undefined ? texture.public : body.public ? 1 : 0;
    db.prepare('UPDATE skin_textures SET name = ?, public = ? WHERE id = ?').run(name, isPublic, texture.id);
    return { texture: textureJson(getTexture(texture.id)) };
  });

  router.delete('/api/textures/:id', async (ctx) => {
    const user = requireUser(ctx);
    const texture = getTexture(ctx.params.id);
    deleteTexture(user, texture);
    return { ok: true };
  });

  router.post('/api/textures/:id/like', async (ctx) => {
    const user = requireUser(ctx);
    enforce(`like:${user.id}`, 120, 60 * 60 * 1000, '点赞太频繁');
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    if (texture.user_id === user.id) throw badRequest('不能给自己的皮肤点赞', 'self_like');
    return toggleLike(user.id, texture);
  });

  // 收藏 / 取消收藏（与点赞分开：收藏是给自己看的书签）
  router.post('/api/textures/:id/favorite', async (ctx) => {
    const user = requireUser(ctx);
    enforce(`favorite:${user.id}`, 200, 60 * 60 * 1000, '操作太频繁');
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    if (!texture.public && texture.user_id !== user.id) throw notFound('皮肤不存在');
    return toggleFavorite(user.id, texture);
  });

  // ------------------------------------------------------------ 评论
  router.get('/api/textures/:id/comments', async (ctx) => {
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    const isOwner = !!ctx.user && ctx.user.id === texture.user_id;
    const isModerator = !!ctx.user && (ctx.user.role === 'admin' || ctx.user.role === 'moderator');
    if (!texture.public && !isOwner && !isModerator) throw notFound('皮肤不存在');
    return {
      items: listComments(texture.id),
      count: commentCount(texture.id),
    };
  });

  router.post('/api/textures/:id/comments', async (ctx) => {
    const user = requireUser(ctx);
    enforce(`comment:${user.id}`, 30, 60 * 60 * 1000, '评论太频繁，歇一会儿再发');
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    if (!texture.public && texture.user_id !== user.id) throw badRequest('这件皮肤没有公开，不能评论', 'not_public');
    const body = await ctx.json();
    const content = String(body.content || '').trim();
    if (!content) throw badRequest('评论不能为空', 'empty_comment');
    if (content.length > 300) throw badRequest('评论最多 300 个字', 'comment_too_long');
    const id = addComment(texture.id, user.id, content);
    return { comment: getComment(id), count: commentCount(texture.id) };
  });

  router.delete('/api/comments/:id', async (ctx) => {
    const user = requireUser(ctx);
    const comment = getComment(ctx.params.id);
    if (!comment) throw notFound('评论不存在');
    const isModerator = user.role === 'admin' || user.role === 'moderator';
    if (comment.user_id !== user.id && !isModerator) throw badRequest('只能删除自己的评论', 'forbidden');
    removeComment(comment.id);
    return { ok: true, count: commentCount(comment.texture_id) };
  });

  // ------------------------------------------------------------ 举报
  const REPORT_REASONS = new Set(['sexual', 'violence', 'hate', 'ad', 'copyright', 'other']);
  router.post('/api/textures/:id/report', async (ctx) => {
    const user = requireUser(ctx);
    enforce(`report:${user.id}`, 10, 60 * 60 * 1000, '举报太频繁');
    const texture = getTexture(ctx.params.id);
    if (!texture || !texture.public) throw notFound('皮肤不存在');
    if (texture.user_id === user.id) throw badRequest('不能举报自己的皮肤', 'self_report');
    if (openReportExists(texture.id, user.id)) throw badRequest('你已经举报过这件皮肤了，管理员正在处理', 'duplicate_report');
    const body = await ctx.json();
    const reason = REPORT_REASONS.has(String(body.reason)) ? String(body.reason) : 'other';
    const detail = String(body.detail || '').slice(0, 200);
    createReport(texture.id, user.id, reason, detail);
    return { ok: true };
  });

  // ------------------------------------------------------------ 皮肤库
  router.get('/api/library', async (ctx) => {
    const data = listLibrary({
      kind: ctx.url.searchParams.get('kind') === 'cape' ? 'cape' : 'skin',
      sort: ctx.url.searchParams.get('sort') || 'new',
      q: ctx.url.searchParams.get('q') || '',
      model: ctx.url.searchParams.get('model') || '',
      page: ctx.url.searchParams.get('page') || 1,
      pageSize: ctx.url.searchParams.get('page_size') || 24,
    });
    if (ctx.user) {
      for (const item of data.items) {
        item.liked = isLiked(item.id, ctx.user.id);
        item.favorited = isFavorited(item.id, ctx.user.id);
      }
    }
    return data;
  });

  router.get('/api/textures/:id', async (ctx) => {
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    const isOwner = !!ctx.user && ctx.user.id === texture.user_id;
    const isModerator = !!ctx.user && (ctx.user.role === 'admin' || ctx.user.role === 'moderator');
    if (!texture.public && !isOwner && !isModerator) {
      throw notFound('皮肤不存在');
    }
    const owner = db
      .prepare(
        `SELECT u.username, u.display_name, u.avatar, p.player_name
           FROM users u LEFT JOIN skin_profiles p ON p.user_id = u.id
          WHERE u.id = ?`,
      )
      .get(texture.user_id);
    return {
      texture: textureJson(texture, {
        liked: ctx.user ? isLiked(texture.id, ctx.user.id) : false,
        favorited: ctx.user ? isFavorited(texture.id, ctx.user.id) : false,
        comments: commentCount(texture.id),
        owner: owner
          ? {
              id: texture.user_id,
              username: owner.username,
              display_name: owner.display_name || owner.username,
              avatar: owner.avatar || '',
              player_name: owner.player_name || '',
            }
          : null,
      }),
      favorite_count: favoriteCount(texture.id),
      related: relatedByOwner(texture.user_id, texture.id, texture.kind, 4),
      can_manage: isOwner || isModerator,
    };
  });

  // ------------------------------------------------------------ 玩家主页
  router.get('/api/users/:name', async (ctx) => {
    const profile = publicProfile(ctx.params.name);
    if (!profile) throw notFound('还没有这位玩家');
    return { profile };
  });

  // ------------------------------------------------------------ 管理员
  router.post('/api/admin/textures/:id/hide', async (ctx) => {
    requireAdmin(ctx);
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    db.prepare('UPDATE skin_textures SET public = 0 WHERE id = ?').run(texture.id);
    return { ok: true };
  });

  router.get('/api/admin/reports', async (ctx) => {
    requireAdmin(ctx);
    const status = ['open', 'handled', 'all'].includes(ctx.url.searchParams.get('status'))
      ? ctx.url.searchParams.get('status')
      : 'open';
    const items = listReports(status).map((row) => ({
      id: row.id,
      reason: row.reason,
      detail: row.detail,
      status: row.status,
      created_at: row.created_at,
      reporter: {
        username: row.reporter_username || '',
        display_name: row.reporter_display_name || row.reporter_username || '',
        avatar: row.reporter_avatar || '',
      },
      texture: row.texture_file
        ? {
            id: row.texture_id,
            name: row.texture_name || '',
            kind: row.texture_kind || 'skin',
            model: row.texture_model || 'classic',
            public: !!row.texture_public,
            url: `/textures/${row.texture_file}`,
            owner: {
              id: row.owner_id,
              username: row.owner_username || '',
              display_name: row.owner_display_name || row.owner_username || '',
              player_name: row.owner_player_name || '',
            },
          }
        : null,
    }));
    return {
      items,
      counts: {
        open_reports: db.prepare("SELECT COUNT(*) AS n FROM skin_reports WHERE status = 'open'").get().n,
        comments: db.prepare('SELECT COUNT(*) AS n FROM skin_comments').get().n,
        public_skins: db.prepare("SELECT COUNT(*) AS n FROM skin_textures WHERE public = 1").get().n,
      },
    };
  });

  router.post('/api/admin/reports/:id', async (ctx) => {
    const admin = requireAdmin(ctx);
    const report = getReport(ctx.params.id);
    if (!report) throw notFound('举报不存在');
    const body = await ctx.json();
    const action = String(body.action || '');
    if (!['hide', 'delete', 'ignore'].includes(action)) {
      throw badRequest('处理方式不正确', 'bad_action');
    }
    const texture = getTexture(report.texture_id);
    if (action === 'delete' && texture) {
      // 删除皮肤会连带清掉引用它的举报、评论和收藏
      deleteTexture(admin, texture);
      return { ok: true };
    }
    if (action === 'hide' && texture) {
      db.prepare('UPDATE skin_textures SET public = 0 WHERE id = ?').run(texture.id);
    }
    resolveReport(report.id, admin.id);
    return { ok: true };
  });

  // ------------------------------------------------------------ 登录 / 退出
  /**
   * 登录入口保持 /login?next= 不变（前端按钮都指向它）：
   * OAuth 可用时 302 到 /oauth/forum/start，否则回退论坛登录页 + next 回跳。
   */
  router.get('/login', async (ctx) => {
    const next = safeNext(ctx.url.searchParams.get('next'), '/my.html');
    const location = oauthEnabled()
      ? `/oauth/forum/start?next=${encodeURIComponent(next)}`
      : forumLoginUrl(next);
    ctx.res.writeHead(302, {
      location,
      'cache-control': 'no-store',
    });
    ctx.res.end();
    return null;
  });

  // OAuth 第一步：生成 state + PKCE 存库，把浏览器送到论坛授权页
  router.get('/oauth/forum/start', async (ctx) => {
    const next = safeNext(ctx.url.searchParams.get('next'), '/my.html');
    if (!oauthEnabled()) {
      ctx.res.writeHead(302, { location: forumLoginUrl(next), 'cache-control': 'no-store' });
      ctx.res.end();
      return null;
    }
    let started;
    try {
      started = startForumOAuth(next);
    } catch (error) {
      // 未就绪（如论坛库暂时不可写）时也不要把用户卡在皮肤站：退回旧登录
      console.error('[皮肤站] 发起论坛 OAuth 失败：', error.message);
      ctx.res.writeHead(302, { location: forumLoginUrl(next), 'cache-control': 'no-store' });
      ctx.res.end();
      return null;
    }
    // 防登录 CSRF：state 同时写进当前浏览器的 HttpOnly Cookie，回调时比对
    ctx.res.setHeader('set-cookie', oauthStateCookie(started.state));
    ctx.res.writeHead(302, { location: started.location, 'cache-control': 'no-store' });
    ctx.res.end();
    return null;
  });

  // OAuth 第二步：校验 state + 浏览器绑定 Cookie → 换 token → userinfo → 建会话 → 回跳原页面
  router.get('/oauth/forum/callback', async (ctx) => {
    const result = await handleForumOAuthCallback(ctx);
    if (!result || ctx.res.writableEnded) return null;
    ctx.res.writeHead(302, { location: result.next, 'cache-control': 'no-store' });
    ctx.res.end();
    return null;
  });

  /**
   * 退出：清皮肤站自己的 bbs_sid；旧论坛 Cookie bbf_sid 也要清，
   * 否则皮肤站会通过旧 Cookie 又自动登录（本机 127.0.0.1 不区分端口；
   * 生产配置了 COOKIE_DOMAIN 时同时清父域，论坛那边也会一起退出）。
   */
  router.get('/logout', async (ctx) => {
    // 服务端会话也删掉，别让旧令牌在退出后还能用
    if (ctx.token) {
      try {
        db.prepare('DELETE FROM skin_sessions WHERE token_hash = ?').run(sha256Hex(ctx.token));
      } catch (error) {
        console.error('[皮肤站] 删除皮肤站会话失败：', error.message);
      }
    }
    // 请求里带了旧论坛 Cookie（bbf_sid）时，论坛 sessions 表的会话也一并删掉：
    // 否则退出后这个旧令牌还能直接调论坛 API（本地同域、COOKIE_DOMAIN 父域都一样）。
    const forumToken = String(ctx.cookies?.[config.sessionCookie] || '').trim();
    const forumTokens = new Set();
    if (forumToken) forumTokens.add(forumToken);
    // ctx.token 也可能是 bbf_sid（没有 bbs_sid 时），一起删没有副作用
    if (ctx.token) forumTokens.add(ctx.token);
    for (const token of forumTokens) {
      try {
        // 论坛 sessions 表按令牌哈希存，老会话可能还是明文，两种形态一起删
        db.prepare('DELETE FROM sessions WHERE token IN (?, ?)').run(sha256Hex(token), token);
      } catch (error) {
        console.error('[皮肤站] 删除论坛会话失败：', error.message);
      }
    }
    const cookies = [
      serializeCookie(config.skinSessionCookie, '', {
        maxAge: 0,
        secure: config.secureCookie,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
      }),
      serializeCookie(config.sessionCookie, '', {
        maxAge: 0,
        secure: config.secureCookie,
        httpOnly: true,
        sameSite: 'Lax',
        path: '/',
      }),
    ];
    if (config.cookieDomain) {
      cookies.push(
        serializeCookie(config.sessionCookie, '', {
          maxAge: 0,
          secure: config.secureCookie,
          httpOnly: true,
          sameSite: 'Lax',
          path: '/',
          domain: config.cookieDomain,
        }),
      );
    }
    ctx.res.setHeader('set-cookie', cookies);
    ctx.res.writeHead(302, { location: '/', 'cache-control': 'no-store' });
    ctx.res.end();
    return null;
  });

  // 材质下载：计数 + 作为附件下载（浏览器点「下载皮肤」）
  router.get('/textures/:file', async (ctx) => {
    const file = String(ctx.params.file || '');
    if (!/^[a-f0-9]{64}\.png$/.test(file)) throw notFound('皮肤不存在');
    const row = db.prepare('SELECT * FROM skin_textures WHERE file = ? LIMIT 1').get(file);
    if (!row) throw notFound('皮肤不存在');
    const target = path.join(config.skinDir, file);
    if (!fs.existsSync(target)) throw notFound('皮肤文件缺失');
    if (ctx.url.searchParams.get('download') === '1') {
      markDownload(row.id);
      ctx.res.writeHead(200, {
        'content-type': 'image/png',
        'content-length': fs.statSync(target).size,
        'content-disposition': `attachment; filename="${String(row.name || 'skin').replace(/["\\\r\n]/g, '_').slice(0, 60)}-${file.slice(0, 8)}.png"`,
        'cache-control': 'public, max-age=86400',
      });
      fs.createReadStream(target).pipe(ctx.res);
      return null;
    }
    return sendFilePng(ctx, target);
  });

  // 给启动器 / 第三方读取绝对地址（材质 URL 必须是绝对地址）
  router.get('/api/textures/:id/url', async (ctx) => {
    const texture = getTexture(ctx.params.id);
    if (!texture) throw notFound('皮肤不存在');
    return { url: textureUrl(texture.file) };
  });
}

/** 直接输出 PNG 文件（不经过 sendJson） */
function sendFilePng(ctx, target) {
  const stat = fs.statSync(target);
  ctx.res.writeHead(200, {
    'content-type': 'image/png',
    'content-length': stat.size,
    'cache-control': 'public, max-age=2592000, immutable',
    'access-control-allow-origin': '*',
  });
  fs.createReadStream(target).pipe(ctx.res);
  return null;
}
