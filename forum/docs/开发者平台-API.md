# 方块盒子开发者平台 · 产品与接口契约（v1）

> 这份文档是本次「开发者平台」开发的**唯一口径**。后端、前端、文档三方都以它为准；
> 实现时如果有更好的做法，先改这份契约再改代码，并同步 Owner（Lead）。

平台由「论坛服务」承载：页面在 `web/dev/`，接口在 `/api/dev/`、评审接口在 `/api/admin/`。
站点地址：

- 生产：`https://forum.mcblockbox.top/dev/`
- 本地：`http://127.0.0.1:3210/dev/`

---

## 1. 范围

### 1.1 本次一定要有

1. **开发者平台首页**（`/dev/`）：介绍平台、六项能力、接入三步、快速示例、数据概览、入口导航。
2. **应用控制台**（`/dev/console.html`、`/dev/app.html`）：
   - 创建 / 编辑 / 删除自己的应用；
   - 查看 `client_id` / 一次性 `client_secret` / 重置密钥；
   - 六项**论坛能力申请**（提交理由、查看审核状态、被拒后重新申请）；
   - 配置**网站链接专属卡片**（域名、名称、简介、图标、品牌色、徽章）。
3. **OAuth 授权**（`/dev/authorize.html` + `/api/dev/oauth/*`）：
   - 标准授权码流程，支持 PKCE（S256）与 `state`；
   - 刷新令牌、撤销令牌、`userinfo`；
   - 服务端应用可用 `client_credentials` 拿只读令牌。
4. **六项能力 API**（`/api/dev/v1/*`）：
   - OAuth 登录（授权码 → 令牌 → 用户资料）；
   - 发布作品（以授权用户身份在论坛指定板块发作品介绍帖）；
   - 发布联机大厅（以授权用户身份发布自己的房间）；
   - 获取论坛投影列表；
   - 获取论坛联机大厅列表；
   - 网站链接专属卡片（论坛导航帖自动套用已审核卡片样式 + 查询接口）。
5. **审核台**（`/dev/review.html`，仅管理员/次级管理员）：应用下架、能力通过/驳回、链接卡片审核。
6. **文档中心**（`/dev/docs.html`）：平台接入文档 + 插件开发文档（含现有 `plugin.json` 规范摘要与完整文档入口）。
7. **官网入口**：官网四个页面加上开发者平台入口；本机更新日志补条目。

### 1.2 本次不做

- 第三方应用上传安装包 / 投影文件（作品文件由开发者自己托管，接口只发介绍帖与外链）。
- 应用级用量计费、API Key（非 OAuth）方式、Webhook。
- 多语言（开发者平台先做中文；论坛原有六语言不受影响）。

---

## 2. 数据模型

新增表写进 `forum/server/schema.sql`（`CREATE TABLE IF NOT EXISTS`，服务启动时会执行，
老库也能自动补上）。时间一律为 Unix 秒（与论坛现状一致）。

```sql
-- 开发者应用 ---------------------------------------------------------
CREATE TABLE IF NOT EXISTS dev_apps (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  owner_id           INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name               TEXT    NOT NULL,
  description        TEXT    NOT NULL DEFAULT '',
  homepage           TEXT    NOT NULL DEFAULT '',
  icon               TEXT    NOT NULL DEFAULT '',
  callback_urls      TEXT    NOT NULL DEFAULT '[]',   -- JSON 数组，OAuth 回调白名单
  client_id          TEXT    NOT NULL UNIQUE,
  client_secret_hash TEXT    NOT NULL,                -- sha256(client_secret)
  client_secret_prefix TEXT  NOT NULL DEFAULT '',     -- 明文前 9 位，列表里给人认
  status             TEXT    NOT NULL DEFAULT 'active', -- active | suspended
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dev_apps_owner ON dev_apps(owner_id);

-- 能力申请（每个应用 × 能力一条） ------------------------------------
CREATE TABLE IF NOT EXISTS dev_app_capabilities (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id      INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  capability  TEXT    NOT NULL,
  status      TEXT    NOT NULL DEFAULT 'pending', -- pending | approved | rejected | revoked
  reason      TEXT    NOT NULL DEFAULT '',        -- 申请理由
  review_note TEXT    NOT NULL DEFAULT '',        -- 审核备注
  config      TEXT    NOT NULL DEFAULT '{}',      -- JSON，能力附加配置（预留）
  reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at INTEGER NOT NULL DEFAULT 0,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  UNIQUE(app_id, capability)
);
CREATE INDEX IF NOT EXISTS idx_dev_caps_status ON dev_app_capabilities(status, created_at);

-- OAuth 授权码（一次性，10 分钟） ------------------------------------
CREATE TABLE IF NOT EXISTS dev_oauth_codes (
  code           TEXT    PRIMARY KEY,
  app_id         INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  user_id        INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri   TEXT    NOT NULL,
  scope          TEXT    NOT NULL,
  code_challenge TEXT    NOT NULL DEFAULT '',
  expires_at     INTEGER NOT NULL,
  used_at        INTEGER NOT NULL DEFAULT 0,
  created_at     INTEGER NOT NULL
);

-- OAuth 令牌（只存 sha256，明文只返回一次） ---------------------------
CREATE TABLE IF NOT EXISTS dev_tokens (
  token_hash TEXT    PRIMARY KEY,
  app_id     INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  user_id    INTEGER NOT NULL DEFAULT 0,           -- 0 = client_credentials 应用令牌
  kind       TEXT    NOT NULL,                     -- access | refresh
  scope      TEXT    NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_dev_tokens_app ON dev_tokens(app_id, kind);

-- 网站链接专属卡片 ---------------------------------------------------
CREATE TABLE IF NOT EXISTS dev_link_cards (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  app_id      INTEGER NOT NULL REFERENCES dev_apps(id) ON DELETE CASCADE,
  domain      TEXT    NOT NULL UNIQUE,             -- 小写、不带端口，如 example.com
  title       TEXT    NOT NULL,
  description TEXT    NOT NULL DEFAULT '',
  icon        TEXT    NOT NULL DEFAULT '',
  color       TEXT    NOT NULL DEFAULT '#2e7d32',  -- #rrggbb
  badge       TEXT    NOT NULL DEFAULT '',         -- 如「官方合作」
  status      TEXT    NOT NULL DEFAULT 'pending',  -- pending | approved | rejected
  review_note TEXT    NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
```

> 说明：`client_secret` 明文只在「创建应用」「重置密钥」响应里出现一次；
> 数据库只存 `sha256(secret)`。前端不得把 secret 写进 URL、日志或 localStorage。

---

## 3. 能力目录与 scope

| capability | 名称 | scope | 说明 |
| --- | --- | --- | --- |
| `oauth_login` | 论坛 OAuth 登录 | `user:read` | 用方块盒子账号登录第三方站点，读取公开资料 |
| `publish_work` | 发布作品 | `work:write` | 以授权用户身份在论坛发布作品介绍帖（插件 / 教程 / 导航） |
| `publish_lobby` | 发布联机大厅 | `lobby:write` | 以授权用户身份发布 / 更新自己的联机房间 |
| `read_projections` | 获取论坛投影列表 | `projection:read` | 读取论坛「投影分享」作品与文件信息 |
| `read_lobby` | 获取论坛联机大厅列表 | `lobby:read` | 读取当前在线联机房间 |
| `link_card` | 网站链接专属卡片 | `link:card` | 为申请域名配置专属卡片样式，查询卡片元数据 |

规则：

- 应用创建后**没有任何能力**；每一项都要单独申请，由管理员在审核台通过后才生效。
- 应用状态 `suspended` 时，所有能力立即失效（OAuth 授权与 v1 接口统一返回 403 `app_suspended`）。
- `client_credentials` 令牌只能包含只读 scope（`projection:read`、`lobby:read`、`link:card`）。
- 授权码流程的最终 scope = 请求 scope ∩ 该应用已通过的能力 scope，且必须包含 `user:read`。

---

## 4. 公共约定

### 4.1 响应

- 成功：HTTP 200，JSON 对象（列表统一 `{ ...页信息, items: [...] }`）。
- 失败：HTTP 4xx/5xx，`{ "error": "人话说明", "code": "snake_case" }`。
- 控制台接口用论坛会话 Cookie（`bbf_sid`，同源自动携带）；v1 接口用 `Authorization: Bearer <token>`。

### 4.2 错误码

| code | HTTP | 含义 |
| --- | --- | --- |
| `login_required` | 401 | 需要论坛登录 |
| `forbidden` | 403 | 无权访问该资源 |
| `app_suspended` | 403 | 应用已被下架 |
| `capability_required` | 403 | 缺少对应能力（附 `capability` 字段） |
| `quiz_required` | 403 | 授权账号还没通过入站答题，不能发帖 |
| `invalid_client` | 400 | client_id / client_secret 不对 |
| `invalid_redirect_uri` | 400 | 回调地址不在白名单 |
| `invalid_grant` | 400 | 授权码/刷新令牌无效或过期 |
| `invalid_scope` | 400 | 请求了未获批的 scope |
| `rate_limited` | 429 | 触发限流 |
| `not_found` | 404 | 资源不存在 |
| `bad_request` | 400 | 参数不合法（`error` 里给具体字段说明；早期文档里的 `validation_failed` 是它的旧称） |

### 4.3 限流（服务端用 `lib/rate-limit.js` 的 `enforce`）

- 创建应用：每账号 10 次 / 天。
- 能力申请：每应用 30 次 / 天。
- OAuth 授权页 GET：每 IP 60 次 / 分钟；同意 POST：每 IP 30 次 / 分钟。
- token 端点：每 IP 60 次 / 分钟；失败 10 次 / 分钟后暂时锁定。
- v1 接口：每令牌 120 次 / 分钟；发布类接口另加每用户 6 次 / 小时。
- 链接卡片查询：每 IP 120 次 / 分钟。

### 4.4 安全

- 回调地址只接受 `https://`（本地开发允许 `http://127.0.0.1` / `http://localhost`），
  保存前逐条 URL 解析校验；授权时要求与登记值**完全一致**。
- 授权码一次性、10 分钟过期；授权码/令牌在日志与前端页面只显示前后各 4 位。
- `PATCH` / `POST` / `DELETE` 沿用论坛的 Origin 校验。
- `GET /api/dev/oauth/token`、`/api/dev/oauth/userinfo`、`/api/dev/oauth/revoke`、
  `/api/dev/v1/` 必须在 `humanGateExempt()` 里放行（第三方服务器过不了滑块）。
- 应用只能由 Owner 或管理员管理；能力审核只能由 `admin` / `moderator` 操作。

---

## 5. 页面与交互

页面统一使用 `web/dev/assets/dev.css` + `dev.js`，风格与论坛一致（品牌绿 `#2e7d32`、
支持深色模式、手机端单列）。顶部导航：**平台首页 / 控制台 / 开发文档 / 审核台（仅管理员） / 论坛 / 官网**。

### 5.1 `/dev/` 首页

- Hero：标题「方块盒子开发者平台」+ 一句定位 + 「创建应用」「查看文档」按钮 + 登录态提示。
- 六张能力卡（名称、scope、一句话说明、所需能力 code）。
- 接入三步：创建应用 → 申请能力 → 按文档调用；右侧附最小 OAuth 示例（可复制）。
- 数据概览：应用数、已通过能力数、在线房间数、投影作品数（公开统计接口）。
- 能力状态 / 常见问题 / 页脚（GitHub、论坛、官网、更新日志）。

### 5.2 `/dev/console.html`

- 未登录：显示登录引导（`/login.html?next=/dev/console.html`）。
- 已登录：应用列表（名称、client_id、状态、能力通过数、创建时间）+「创建应用」。
- 创建表单：名称（2–40）、简介（≤200）、主页（可选 https）、回调地址（每行一个，可后补）。
- 创建成功弹出一次性 `client_secret`，明确提示「只显示一次」。

### 5.3 `/dev/app.html?id=`

- 基本信息编辑、回调地址编辑、密钥前缀 + 「重置密钥」二次确认。
- 六项能力列表：状态徽章（未申请 / 审核中 / 已通过 / 已驳回）、申请按钮与理由输入、被拒原因。
- 链接卡片配置（需 `link_card` 已通过）：域名、标题、简介、图标 URL、品牌色（取色器 + 十六进制）、徽章；
  保存后进入 `pending`，审核通过后生效，展示预览卡。
- 危险区：删除应用（二次确认，输入应用名）。

### 5.4 `/dev/authorize.html`

- 查询参数：`client_id`、`redirect_uri`、`response_type=code`、`scope`、`state`、`code_challenge`、`code_challenge_method`。
- 未登录：引导登录并带回完整参数。
- 已登录：展示应用名 / 图标 / 主页 / 申请者、请求的权限清单（用能力中文名 + 说明）、
  「同意授权」「取消」；同意后把浏览器带到 `redirect_uri?code=…&state=…`；取消带 `error=access_denied`。
- 页面明确提示「只会获得你已审核通过的权限」。

### 5.5 `/dev/review.html`

- 仅 `admin` / `moderator`；否则提示无权限。
- 页签：待审能力、待审链接卡片、全部应用。
- 能力行：应用名 / 申请者 / 能力 / 理由 / 时间 / 通过 / 驳回（可填备注）。
- 应用行：状态、能力概况、下架 / 恢复。
- 操作后局部刷新并保留页签。

### 5.6 论坛导航帖卡片（链接卡片落地）

- 后端在序列化导航帖时（`lib/serialize.js`）若 URL 域名命中**已通过**的 `dev_link_cards`，
  在 `navigation` 里附带：

```json
"navigation": {
  "kind": "website",
  "url": "https://example.com/",
  "card": {
    "domain": "example.com",
    "title": "Example 社区",
    "description": "一句话介绍",
    "icon": "https://example.com/icon.png",
    "color": "#2e7d32",
    "badge": "官方合作"
  }
}
```

- 前端 `page-thread.js` 的地址卡：有 `card` 时使用品牌色描边/渐变、显示图标与徽章、
  标题用卡片标题；无 `card` 时保持现状。深色模式与手机端都要正常。

---

## 6. 控制台接口（Cookie 登录）

所有接口都要求登录，只允许操作自己的应用。

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/dev/capabilities` | 能力目录（公开，不需要登录也可） |
| GET | `/api/dev/overview` | 公开概览：`{apps, approved_apps, approved_capabilities, capabilities:{approved}, lobby_rooms, projections, updated_at}` |
| GET | `/api/dev/apps` | 我的应用列表 |
| POST | `/api/dev/apps` | 创建应用 |
| GET | `/api/dev/apps/:id` | 应用详情（含能力、链接卡片） |
| PATCH | `/api/dev/apps/:id` | 改名称 / 简介 / 主页 / 图标 / 回调地址 |
| DELETE | `/api/dev/apps/:id` | 删除应用（同时删能力、令牌、授权码、卡片） |
| POST | `/api/dev/apps/:id/secret/rotate` | 重置密钥，返回一次性 `client_secret` |
| POST | `/api/dev/apps/:id/capabilities` | 申请能力 `{capability, reason}`；被拒后可重提 |
| PUT | `/api/dev/apps/:id/link-card` | 提交/更新链接卡片（需 `link_card` 已通过） |

应用 JSON：

```json
{
  "id": 12,
  "name": "Example 社区",
  "description": "……",
  "homepage": "https://example.com",
  "icon": "https://example.com/icon.png",
  "client_id": "bbx_…",
  "client_secret_prefix": "bbxs_ab12",
  "callback_urls": ["https://example.com/oauth/callback"],
  "status": "active",
  "created_at": 1763800000,
  "capabilities": [
    {
      "capability": "oauth_login",
      "name": "论坛 OAuth 登录",
      "scope": "user:read",
      "status": "approved",
      "reason": "站点需要方块盒子账号登录",
      "review_note": "",
      "requested_at": 1763800000,
      "reviewed_at": 1763900000
    }
  ],
  "link_card": { "domain": "example.com", "title": "…", "status": "approved", "...": "…" }
}
```

创建应用请求：

```json
{
  "name": "Example 社区",
  "description": "可选，≤200 字",
  "homepage": "https://example.com",
  "callback_urls": ["https://example.com/oauth/callback"],
  "icon": "https://example.com/icon.png"
}
```

响应：`{ "app": { ... }, "client_secret": "bbxs_…" }`（`client_secret` 仅此一次）。

校验：名称 2–40 字；简介 ≤200；回调地址 ≤5 条、每条 ≤300、必须 https（本地 http 例外）；
图标只接受 https 且 ≤300；client_id 形如 `bbx_` + 24 位小写字母数字；secret 形如 `bbxs_` + 40 位。

---

## 7. OAuth 2.0 接口

### 7.1 授权页数据

`GET /api/dev/oauth/authorize?client_id&redirect_uri&response_type=code&scope&state&code_challenge&code_challenge_method`

- 校验 client / redirect_uri / response_type / scope；scope 支持空格或逗号分隔，省略时默认 `user:read`。
- 返回：

```json
{
  "app": { "name": "…", "icon": "…", "homepage": "…", "owner": "开发者昵称" },
  "user": { "id": 1, "username": "…", "display_name": "…", "avatar": "…" },
  "requested_scopes": [{ "scope": "user:read", "capability": "oauth_login", "name": "论坛 OAuth 登录" }],
  "redirect_uri": "https://…",
  "state": "…",
  "pkce": true,
  "params": { "client_id": "…", "redirect_uri": "…", "response_type": "code", "scope": "user:read", "state": "…", "code_challenge": "…", "code_challenge_method": "S256" }
}
```

- 未登录返回 401 `login_required`；应用无 `oauth_login` 通过时返回 403 `capability_required`。

### 7.2 同意 / 拒绝

`POST /api/dev/oauth/authorize`

```json
{ "client_id": "…", "redirect_uri": "…", "response_type": "code", "scope": "user:read", "state": "…",
  "code_challenge": "…", "code_challenge_method": "S256", "decision": "allow" }
```

- `allow`：返回 `{ "redirect_url": "https://…?code=…&state=…" }`；PKCE 时带上 `code_challenge`。
- `deny`：返回 `{ "redirect_url": "https://…?error=access_denied&state=…" }`。
- 授权码 10 分钟、一次性。

### 7.3 换令牌

`POST /api/dev/oauth/token`（`application/json` 或 `application/x-www-form-urlencoded`；
client 认证支持 body 里的 `client_id` + `client_secret`，也支持 HTTP Basic）

| grant_type | 参数 | 结果 |
| --- | --- | --- |
| `authorization_code` | `code`、`redirect_uri`、`code_verifier?` | access + refresh |
| `refresh_token` | `refresh_token` | 新 access + 新 refresh（轮换） |
| `client_credentials` | `scope`（只读） | access（`user_id=0`） |

响应：

```json
{ "access_token": "bbxa_…", "token_type": "Bearer", "expires_in": 7200,
  "refresh_token": "bbxr_…", "scope": "user:read work:write" }
```

- access 2 小时；refresh 30 天，每次刷新轮换旧 refresh。
- PKCE 校验：`base64url(sha256(code_verifier)) === code_challenge`。

### 7.4 用户资料 / 撤销

- `GET /api/dev/oauth/userinfo`，`Authorization: Bearer …`：

```json
{ "sub": "1", "username": "juanyun", "display_name": "倦云", "avatar": "/uploads/…",
  "bio": "…", "created_at": 1763000000, "scope": "user:read" }
```

- `POST /api/dev/oauth/revoke` `{ "token": "…" }`：撤销 access / refresh，返回 `{ "ok": true }`。

---

## 8. 能力 API（`/api/dev/v1`，Bearer）

所有响应带 `"app"` 基本信息与 `"user"`（client_credentials 时为 `null`）。

### 8.1 `GET /api/dev/v1/me`

```json
{ "app": { "id": 12, "name": "…" }, "user": { "id": 1, "username": "…", "display_name": "…" },
  "scopes": ["user:read", "work:write"] }
```

### 8.2 `POST /api/dev/v1/works`（`work:write`）

```json
{
  "board": "plugin",                  // plugin | guide | general | website-nav | server-nav
  "title": "我的插件 v1.2",
  "content": "Markdown 正文，2–20000 字",
  "tags": ["优化", "工具"],
  "links": [{ "label": "下载", "url": "https://example.com/download" }],
  "url": "https://example.com"        // 仅导航板块必填
}
```

- 以授权用户身份发帖；沿用违禁词、禁言、入站答题、发帖频控（每用户 6 帖 / 小时）。
- 导航板块写入 `thread_navigations`（`kind` 由 board 决定），其余为普通帖子。
- 响应：

```json
{ "thread": { "id": 128, "title": "…", "board": "plugin",
  "url": "https://forum.mcblockbox.top/thread.html?id=128", "created_at": 1763800000 } }
```

- 错误：`quiz_required` / `muted` / `banned_word` / `rate_limited` / `bad_request`。

### 8.3 `POST /api/dev/v1/lobby/rooms`（`lobby:write`）

沿用论坛「联机大厅」发布规则（同账号覆盖自己的房间、`heartbeat_at` 续期）：

```json
{
  "title": "周末生存服", "description": "…", "game_version": "1.20.4",
  "loader": "fabric", "core": "terracotta", "invite_code": "ABCD12",
  "address": "127.0.0.1:25565", "max_players": 8,
  "modpack_name": "", "modpack_url": ""
}
```

响应：`{ "room": { ...同论坛房间 JSON... } }`。核心列与现有 `readPublishBody` 校验保持一致。

### 8.4 `GET /api/dev/v1/projections?page=1&per_page=20&sort=latest`

`projection:read`。只返回未删除的投影作品：

```json
{ "page": 1, "per_page": 20, "total": 37, "items": [{
  "id": 88, "title": "…", "url": "https://forum.mcblockbox.top/thread.html?id=88",
  "author": { "id": 3, "display_name": "…" }, "created_at": 1763800000,
  "downloads": 42, "cover": { "thumb": "/uploads/…" },
  "tags": ["建筑"], "files": [{ "label": "主世界", "file_name": "base.litematic", "size": 123456 }]
}] }
```

### 8.5 `GET /api/dev/v1/lobby/rooms?page=1&per_page=20`

`lobby:read`。与 `/api/lobby/rooms` 同源的在线房间，字段至少包含
`id / title / game_version / loader / core / max_players / status / join_count / created_at / updated_at`；
`players` 是玩家对象数组（`id / username / display_name / avatar / joined_at / is_host`），
列表项另带数字字段 `player_count`（不要把它当数组用）。

### 8.6 `GET /api/dev/v1/link-card?url=https%3A%2F%2Fexample.com%2Fpath`

`link:card`：

```json
{ "matched": true, "card": { "domain": "example.com", "title": "…", "description": "…",
  "icon": "https://…", "color": "#2e7d32", "badge": "官方合作" } }
```

未命中：`{ "matched": false, "card": null }`。

---

## 9. 管理 / 审核接口（管理员或次级管理员）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/admin/dev/overview` | `{pending_capabilities, pending_cards, apps, suspended}` |
| GET | `/api/admin/dev/apps?status=&q=&page=1&per_page=20` | 应用列表（含 owner、能力概况） |
| GET | `/api/admin/dev/apps/:id` | 应用详情（含全部能力与卡片） |
| PATCH | `/api/admin/dev/apps/:id` | `{status: "active"|"suspended", note?}` |
| PATCH | `/api/admin/dev/apps/:id/capabilities/:code` | `{status: "approved"|"rejected"|"revoked", note?}` |
| GET | `/api/admin/dev/link-cards?status=pending` | 卡片列表 |
| PATCH | `/api/admin/dev/link-cards/:id` | `{status, note?}` |

审核通过能力时写入 `reviewed_by`、`reviewed_at`；卡片通过后才参与导航帖卡片匹配。
所有审核动作以系统通知（`notifications` 表，如已有工具函数）告诉应用 Owner，可选。

---

## 10. 首页公开统计

`GET /api/dev/overview`（无需登录，供首页展示）：

```json
{ "apps": 12, "approved_apps": 8, "approved_capabilities": 21,
  "lobby_rooms": 5, "projections": 37, "updated_at": 1763800000 }
```

---

## 11. 实现分工与文件边界

| 角色 | 文件（只允许改这些） |
| --- | --- |
| 后端 | `forum/server/schema.sql`、`forum/server/db.js`、`forum/server/index.js`、`forum/server/lib/dev.js`（新建）、`forum/server/routes/dev.js`（新建）、`forum/server/lib/serialize.js`、`forum/server/routes/lobby.js`（只导出复用函数）、`forum/scripts/dev-smoke.js`（新建） |
| 前端 | `forum/web/dev/*.html`（`docs.html` 除外）、`forum/web/dev/assets/*`、`forum/web/assets/page-thread.js`、`forum/web/assets/forum.css` |
| 文档 | `forum/web/dev/docs.html`、`方块盒子官网/index.html`、`docs.html`、`download.html`、`changelog.html`、`forum/README.md`、`更新日志/方块盒子官网/beta1.md` |

跨边界需求先在群里说，不要直接改别人的文件。

---

## 12. 验收清单

后端：

- [ ] 老库（现有 `data/forum.db` 副本）启动自动建表，重复启动不报错。
- [ ] 创建应用返回一次性 secret；再次查询不再出现明文；重置密钥后旧密钥立即失效。
- [ ] 六项能力申请 → 管理员通过 → 令牌 scope 生效；驳回后可重提。
- [ ] 授权码 + PKCE 换令牌、刷新轮换、撤销；错误的 redirect_uri / scope / verifier 均拒绝。
- [ ] `client_credentials` 只能拿只读 scope。
- [ ] 发布作品（含导航帖）、发布房间、两个列表、链接卡片查询均可用。
- [ ] 非管理员调审核接口 403；下架应用后所有 v1 接口 403。
- [ ] `npm start` 正常，`node --check` 全部通过，`scripts/dev-smoke.js` 全绿。
- [ ] 老功能不回归：论坛首页、帖子页、大厅页正常。

前端：

- [ ] 5 个页面在桌面 1440 / 手机 390 宽度都可用，深色模式正常。
- [ ] 创建应用 → 一次性密钥弹窗 → 能力申请 → 审核台通过（管理员）→ 状态刷新。
- [ ] 授权页同意/拒绝都能正确跳回 `redirect_uri` 并带 `state`。
- [ ] 导航帖卡片在有专属卡片时显示品牌色 / 图标 / 徽章，无卡片时保持原样。

文档：

- [ ] `/dev/docs.html` 的每个示例请求都能在后端找到对应路由，字段名与本文一致。
- [ ] 官网四个页面均能点到开发者平台，移动端导航不溢出。
- [ ] 更新日志条目面向普通玩家、每条一两句话、文末标注 `（DeepSeek）`，追加在现有
      `更新日志/方块盒子官网/beta1.md` 内。
