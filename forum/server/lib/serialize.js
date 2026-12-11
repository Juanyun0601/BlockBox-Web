/** 数据库行 → 对外 JSON 形状的统一转换 */

import { cdnBase } from './cdn.js';
import { linkCardForUrl } from './dev.js';

/**
 * 帖子封面（教程 / 资源 / 导航帖才有）：作者上传的展示图。
 * - url：原图（详情页偶尔用得到）
 * - thumb：缩略图，列表瀑布流只加载它，体积小、省服务器流量
 * - cdn：配了 CDN 时给完整地址，启动器可直接从 CDN 取，不经过论坛服务器
 */
function coverOut(row) {
  const url = row.cover || '';
  if (!url) return null;
  const thumb = row.cover_thumb || url;
  return {
    url,
    thumb,
    cdn: cdnBase ? `${cdnBase}${thumb}` : '',
  };
}

export function boardOut(row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    icon: row.icon,
    sort_order: row.sort_order,
    thread_count: row.thread_count || 0,
    post_count: row.post_count || 0,
  };
}

export function authorOut(row, prefix = '') {
  const id = row[`${prefix}id`];
  if (!id) return null;
  return {
    id,
    username: row[`${prefix}username`],
    display_name: row[`${prefix}display_name`] || row[`${prefix}username`],
    avatar: row[`${prefix}avatar`] || '',
  };
}

/**
 * 作品合集 → 对外 JSON。
 * thread_count 由查询里现算（只数未删除的作品），封面没有时给 null，
 * 形状和 threadOut 的 cover 完全一致，网页和启动器能复用同一段渲染。
 */
export function collectionOut(row) {
  return {
    id: row.id,
    title: row.title,
    summary: row.summary || '',
    thread_count: row.thread_count || 0,
    cover: coverOut(row),
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at || 0,
  };
}

/** 列表里的摘要：去掉 Markdown 记号，压成一行 */
export function snippetOf(text, limit = 110) {
  if (!text) return '';
  const flat = String(text)
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片]')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[*_`>#~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...flat];
  return chars.length > limit ? chars.slice(0, limit).join('') + '…' : flat;
}

/**
 * 导航帖的地址信息。
 * 开发者平台审核通过的网站链接卡片会在 domain 命中时附加 card 字段；
 * 没命中（或服务器导航这类不是 http(s) 的地址）就只给 kind / url，前端保持原样式。
 */
function navigationOut(row) {
  const navigation = { kind: row.nav_kind || 'website', url: row.nav_url || '' };
  const card = linkCardForUrl(navigation.url);
  if (card) navigation.card = card;
  return navigation;
}

export function threadOut(row, { withSnippet = true } = {}) {
  return {
    id: row.id,
    title: row.title,
    board: row.board_id
      ? { id: row.board_id, slug: row.board_slug, name: row.board_name, icon: row.board_icon || '' }
      : null,
    author: authorOut(row, 'author_'),
    pinned: !!row.pinned,
    locked: !!row.locked,
    views: row.views || 0,
    reply_count: row.reply_count || 0,
    created_at: row.created_at,
    last_post_at: row.last_post_at,
    tags: row.tag_list ? String(row.tag_list).split(',').filter(Boolean) : [],
    // 转载作品：带上原链接和转载说明；原创（含全部老帖）不给 source，客户端按默认处理
    ...(row.source_type === 'repost' && row.source_url
      ? { source: { type: 'repost', url: row.source_url, note: row.source_note || '' } }
      : {}),
    last_poster: row.last_username
      ? { username: row.last_username, display_name: row.last_display_name || row.last_username }
      : null,
    // 插件帖：thread 上挂了插件才有（plugin_id 是 thread_plugins 行 id）
    ...(row.tp_id ? { plugin: pluginOut(row) } : {}),
    // 投影帖：thread 上挂了投影文件才有
    ...(row.ts_id ? { schematic: schematicOut(row) } : {}),
    // 资源帖：thread 上挂了模组 / 资源包 / 光影包 / 数据包才有
    ...(row.res_id ? { resource: resourceOut(row) } : {}),
    // 教程帖：thread_tutorials 里有行就是；资料附件只在详情接口里给全
    ...(row.tut_id ? { tutorial: true } : {}),
    // 有奖问答：托管中的赏金与结算状态（中奖人 / 能否采纳由详情接口补齐）
    ...(row.tq_id
      ? {
          question: {
            bounty: Number(row.tq_bounty) || 0,
            status: row.tq_status || 'open',
            deadline: row.tq_deadline || 0,
            winner_post_id: row.tq_winner_post_id || null,
            winner_user_id: row.tq_winner_user_id || null,
            settle_source: row.tq_settle_source || '',
            settled_at: row.tq_settled_at || 0,
          },
        }
      : {}),
    // 导航帖：thread_navigations 里有行才有（kind：website 网站 / server 服务器）。
    // 域名命中开发者平台「已通过」的链接卡片时附带 card（品牌色 / 图标 / 徽章），没有就保持原样。
    ...(row.nav_id ? { navigation: navigationOut(row) } : {}),
    // 所属合集：只在合集还在（未软删）时给。合集删掉后作品自动退回「不属于任何合集」，
    // 这里靠 collection_title 有没有值判断（LEFT JOIN 带 c.deleted = 0）
    ...(row.collection_id > 0 && row.collection_title
      ? { collection: { id: row.collection_id, title: row.collection_title } }
      : {}),
    // 封面：教程 / 资源 / 导航帖的作者上传的展示图，列表瀑布流拿 thumb
    ...(row.cover ? { cover: coverOut(row) } : {}),
    // 资源帖 / 教程帖的评论数（楼层回复数仍在 reply_count 里，两者互不混算）
    comment_count: row.comment_count || 0,
    // 打赏累计（方块）：方块转给作者，同时提升这个帖子的推流
    tip_points: row.tip_points || 0,
    ...(withSnippet ? { snippet: snippetOf(row.first_post) } : {}),
    ...(row.bookmarked === undefined ? {} : { bookmarked: !!row.bookmarked }),
  };
}

/** links 列的 JSON 字符串 → [{label, url}]，脏数据一律折返成空数组 */
export function linksOut(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === 'object' && item.url)
      .map((item) => ({ label: String(item.label || '').slice(0, 20), url: String(item.url) }))
      .filter((item) => /^https?:\/\//i.test(item.url));
  } catch {
    return [];
  }
}

/** JSON 数组列 → 字符串数组（脏数据一律折返成空数组） */
function stringArrayOut(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item) => typeof item === 'string' && item).map((item) => item.slice(0, 40));
  } catch {
    return [];
  }
}

/** 资源版本 → 对外 JSON（res 字段来自 resource_versions 的 rv_* 列） */
function resourceVersionOut(row) {
  return {
    id: row.rv_id,
    upload_id: row.rv_upload_id,
    name: row.rv_name || '',
    version: row.rv_version || '',
    game_versions: stringArrayOut(row.rv_game_versions),
    loaders: stringArrayOut(row.rv_loaders),
    release_type: row.rv_release_type || 'release',
    changelog: row.rv_changelog || '',
    file_name: row.rv_file_name || '',
    file_size: row.rv_file_size || 0,
    file_hash: row.rv_file_hash || '',
    downloads: row.rv_downloads || 0,
    created_at: row.rv_created_at || 0,
    download_url: `/api/forum-resources/versions/${row.rv_id}/file`,
  };
}

/**
 * thread_resources 行 → 资源帖详情里的 resource 对象。
 * 版本清单只在详情接口补全；列表接口带 version_count 与 latest_version，够画卡片。
 */
export function resourceOut(row) {
  const resource = {
    id: row.res_id,
    thread_id: row.id,
    kind: row.res_kind || '',
    name: row.res_name || row.title || '',
    summary: row.res_summary || '',
    categories: stringArrayOut(row.res_categories),
    license: row.res_license || '',
    links: linksOut(row.res_links),
    icon: row.res_icon || '',
    gallery: stringArrayOut(row.res_gallery),
    downloads: row.res_downloads || 0,
    version_count: row.res_version_count || 0,
  };
  if (row.rv_id) resource.latest_version = resourceVersionOut(row);
  return resource;
}

/** thread_plugins 行 → 卡片展示用的插件 JSON */
export function pluginOut(row) {
  return {
    id: row.tp_id,
    upload_id: row.tp_upload_id,
    plugin_id: row.tp_plugin_id,
    name: row.tp_name,
    version: row.tp_version || '',
    author: row.tp_author || '',
    description: row.tp_description || '',
    icon: row.tp_icon || '',
    file_size: row.tp_file_size || 0,
    links: linksOut(row.tp_links),
    downloads: row.tp_downloads || 0,
  };
}

/** thread_schematics 行 → 投影帖详情头部的投影 JSON */
export function schematicOut(row) {
  return {
    id: row.ts_id,
    upload_id: row.ts_upload_id,
    name: row.ts_name || '',
    file_name: row.ts_file_name || '',
    file_size: row.ts_file_size || 0,
    // 一帖可以挂多份投影（主世界 / 下界…）：列表卡片只带份数，完整清单在详情接口
    file_count: row.ts_file_count || 0,
    links: linksOut(row.ts_links),
    downloads: row.ts_downloads || 0,
  };
}

/** thread_attachments 行（JOIN uploads 取 url）→ 教程资料附件 JSON */
export function attachmentOut(row) {
  return {
    id: row.id,
    name: row.name || '',
    file_name: row.file_name || '',
    file_size: row.file_size || 0,
    downloads: row.downloads || 0,
    url: row.url || '',
  };
}

/**
 * 资源帖评论 → 对外 JSON。
 * 形状刻意和 postOut 的 author 对齐（启动器里两者共用一套用户解析）。
 */
export function commentOut(row) {
  return {
    id: row.id,
    thread_id: row.thread_id,
    content: row.deleted ? '' : row.content,
    deleted: !!row.deleted,
    created_at: row.created_at,
    likes: row.like_count || 0,
    liked: !!row.liked,
    author: row.username
      ? {
          id: row.author_id,
          username: row.username,
          display_name: row.display_name || row.username,
          avatar: row.avatar || '',
          role: row.role || 'user',
          status: row.status || 'active',
          thread_count: row.u_thread_count || 0,
          post_count: row.u_post_count || 0,
          joined_at: row.u_created_at || 0,
        }
      : { id: row.author_id, username: '已注销用户', display_name: '已注销用户', avatar: '' },
  };
}

/**
 * 转载认领单 → 对外 JSON。
 * claimant 是提交认领的人（自称原创作者），author 是转载帖作者（当前持作品的人）；
 * message_count / last_message 供列表行直接展示「双方已经聊了几句」。
 */
export function claimOut(row, { withThread = false } = {}) {
  const claim = {
    id: row.id,
    thread_id: row.thread_id,
    message: row.message || '',
    status: row.status || 'pending',
    created_at: row.created_at,
    updated_at: row.updated_at || row.created_at || 0,
    handled_at: row.handled_at || 0,
    claimant: row.claimant_id
      ? {
          id: row.claimant_id,
          username: row.claimant_username || '',
          display_name: row.claimant_display_name || row.claimant_username || '',
          avatar: row.claimant_avatar || '',
        }
      : null,
    author: row.author_id
      ? {
          id: row.author_id,
          username: row.author_username || '',
          display_name: row.author_display_name || row.author_username || '',
          avatar: row.author_avatar || '',
        }
      : null,
    message_count: row.message_count || 0,
    last_message: row.last_message || '',
    last_message_at: row.last_message_at || 0,
  };
  if (withThread) {
    claim.thread = {
      id: row.thread_id,
      title: row.thread_title || '',
      status: row.thread_deleted ? 'deleted' : 'active',
    };
  }
  return claim;
}

/** 认领沟通里的一条消息 → 对外 JSON */
export function claimMessageOut(row) {
  return {
    id: row.id,
    claim_id: row.claim_id,
    content: row.content || '',
    created_at: row.created_at,
    sender: row.sender_id
      ? {
          id: row.sender_id,
          username: row.sender_username || '',
          display_name: row.sender_display_name || row.sender_username || '',
          avatar: row.sender_avatar || '',
        }
      : null,
  };
}

export function postOut(row) {  return {
    id: row.id,
    thread_id: row.thread_id,
    floor: row.floor,
    parent_post_id: row.parent_post_id || null,
    content: row.deleted ? '' : row.content,
    deleted: !!row.deleted,
    edit_count: row.edit_count || 0,
    created_at: row.created_at,
    updated_at: row.updated_at,
    likes: row.like_count || 0,
    liked: !!row.liked,
    children: row.children || [],
    children_count: row.children_count || 0,
    author: row.username
      ? {
          id: row.author_id,
          username: row.username,
          display_name: row.display_name || row.username,
          avatar: row.avatar || '',
          role: row.role || 'user',
          status: row.status || 'active',
          thread_count: row.u_thread_count || 0,
          post_count: row.u_post_count || 0,
          joined_at: row.u_created_at || 0,
        }
      : { id: row.author_id, username: '已注销用户', display_name: '已注销用户', avatar: '' },
  };
}
