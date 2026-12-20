# 方块盒子皮肤站

与「方块盒子论坛」账号互通的第三方 Minecraft 皮肤 / 账户平台，站点地址 **https://skin.mcblockbox.top**。

它同时提供两件事：

1. **网页端**：上传皮肤和披风、3D 预览、公开皮肤库、玩家主页；
2. **启动器端**：标准 Yggdrasil 认证接口，方块盒子 / HMCL / PCL / BakaXL 等启动器用论坛账号密码登录后，服务器直接读到角色皮肤。

网页和启动器共用同一份账号：皮肤站用「方块盒子论坛账号」登录，不需要二次注册。

---

## 目录结构

```
skinsite/
├── server/
│   ├── index.js              HTTP 服务、路由、静态资源
│   ├── config.js             环境配置（.env）
│   ├── db.js                 复用论坛 SQLite，并建皮肤站自己的表
│   ├── lib/
│   │   ├── auth.js           登录态读取（bbs_sid / 旧 bbf_sid / Bearer）、登录入口
│   │   ├── oauth.js          论坛 OAuth：发起授权、state+PKCE、换令牌、建会话、错误页
│   │   ├── next.js           登录回跳白名单（防开放重定向）
│   │   ├── http.js           JSON、Cookie、静态文件、限流
│   │   ├── password.js       与论坛一致的 scrypt 校验
│   │   ├── png.js            PNG 头解析与皮肤尺寸校验
│   │   ├── store.js          皮肤 / 披风 / 点赞 / 档案的数据库操作
│   │   └── yggdrasil.js      RSA 密钥、材质签名、令牌、进服 JOIN
│   └── routes/
│       ├── web.js            网页与启动器共用的 JSON 接口
│       └── yggdrasil.js      Yggdrasil / authlib-injector 接口
├── web/                      纯静态前端（原生 HTML/CSS/JS，零依赖）
│   ├── index.html            首页
│   ├── library.html          皮肤库
│   ├── my.html               我的衣柜
│   ├── skin.html             皮肤详情页（评论 / 收藏 / 分享）
│   ├── profile.html          玩家公开主页
│   ├── admin.html            管理员举报处理
│   ├── about.html            关于页（功能、接入方式、开源致谢）
│   └── assets/
│       ├── style.css         与官网 / 论坛同源的绿色主题
│       ├── core.js           顶栏、登录态、接口、头像、弹窗
│       ├── viewer.js         自写 WebGL 3D 皮肤渲染器
│       ├── skin-ui.js        皮肤卡片与详情弹窗
│       ├── page-*.js         各页面逻辑
│       └── skins/            官方内置预设皮肤
├── deploy/
│   ├── nginx-skinsite.conf   反向代理示例
│   └── blockbox-skinsite.service  systemd 服务示例
├── data/                     运行时生成（皮肤文件、Yggdrasil 私钥）
├── .env.example
└── package.json
```

---

## 本地运行

1. 先按论坛的说明把论坛跑起来（`forum/启动论坛服务.bat`，默认 `127.0.0.1:3210`），至少注册一个账号。
2. 本目录执行：

   ```bash
   node server/index.js
   # 或双击「启动皮肤站.bat」
   ```

3. 打开 http://127.0.0.1:3211/ 。

本地默认读取 `../forum/data/forum.db`，皮肤文件写入 `data/textures/`，Yggdrasil 签名私钥首次启动生成在 `data/yggdrasil-key.pem`（**请备份，换钥匙会让旧客户端验签失败**）。

> 本地 Cookie 不区分端口，所以在 `127.0.0.1:3210` 论坛登录后，`127.0.0.1:3211` 皮肤站也能直接读到同一个会话（旧 Cookie 兼容路径）。OAuth 登录本身不依赖共享 Cookie；正式环境如果要保留这条兼容路径，论坛和皮肤站都要配 `COOKIE_DOMAIN=.mcblockbox.top`，见下一节。

---

## 与论坛账号互通（论坛 OAuth 登录）

皮肤站不建账号表，网页端登录统一走论坛的 OAuth 授权码 + PKCE：

1. 点「使用方块盒子论坛账号登录」→ 皮肤站 `/oauth/forum/start` 生成 state + PKCE 并存入数据库；
2. 跳到论坛 `/dev/authorize.html`：没登录先去论坛登录，官方应用（trusted）自动同意，不弹授权按钮；
3. 论坛带 `code` + `state` 回跳 `/oauth/forum/callback`；
4. 皮肤站服务端用 `client_secret` + `code_verifier` 换 token、读 `userinfo`，写入自己的
   `skin_sessions`，下发 `bbs_sid`（默认 30 天），然后回到最初要去的页面。

登录成功不再依赖两个子域共享 Cookie；`next` 只接受站内路径和皮肤站 `.env`
`LOGIN_NEXT_ALLOW` 白名单里的地址（一般不用配）。启动器仍然用 `Authorization: Bearer <论坛会话>`。

### 官方应用自动登记

皮肤站启动时会在论坛开发者平台登记 / 更新「方块盒子皮肤站」应用：

- `client_id` / `client_secret` 自动生成（`bbx_…` / `bbxs_…`），保存在论坛库的
  `skin_meta`（键 `forum_oauth_client_id` / `forum_oauth_client_secret`），续跑不会变；
- 环境变量 `FORUM_OAUTH_CLIENT_ID` / `FORUM_OAUTH_CLIENT_SECRET` 可覆盖（优先级最高）；
- 回调地址默认 `<PUBLIC_ORIGIN>/oauth/forum/callback`，可用 `FORUM_OAUTH_REDIRECT_URI` 改，
  但必须和论坛应用里登记的白名单**完全一致**；
- 应用 `trusted=1`、`status=active`，`oauth_login` 能力自动通过；
- 论坛的 `dev_apps` 还没有 `trusted` 列时先不写该列（用 `PRAGMA` 判断），
  升级并重启论坛后，皮肤站再启动一次就会补上 trusted，不会删掉已登记的应用。

### 失败与回退

- 论坛还没有开发者平台表（`dev_apps` / `dev_app_capabilities`）、或 `FORUM_OAUTH_ENABLED=0`
  时，皮肤站自动回退「论坛登录页 + `next` 回跳」的旧流程，不影响使用；
- state 一次性、10 分钟过期；伪造 / 过期的 state、无效 code、论坛不可用都会显示一张
  简洁错误页（带「重新登录 / 回首页」按钮），不会在论坛域或皮肤站之间来回跳转。
- 旧回退路径（论坛登录页 + `next`）还需要论坛 `.env` 的 `LOGIN_NEXT_ALLOW` 放行本站源
  （例如 `https://skin.mcblockbox.top`），否则论坛只会把用户送回论坛站内；OAuth 正常时不依赖它。

### 旧 Cookie 兼容

论坛的 `bbf_sid` 仍然兼容：皮肤站按 `bbs_sid` → 旧版 `bbf_sid` → `Authorization: Bearer`
的顺序找登录态。所以没走 OAuth 的老用户、以及本机 `127.0.0.1:3210` 登录后直接打开
`127.0.0.1:3211` 的调试场景都不会掉登录。退出时 `bbs_sid` 和 `bbf_sid` 都会清掉；
配置了 `COOKIE_DOMAIN` 时同时清父域，论坛那边也会一起退出。

封禁账号在皮肤站侧同样被拒绝；玩家名可以和论坛昵称不同，UUID 在创建后固定（离线 UUID 算法），改名不换 UUID。用第三方登录创建、还没设置密码的账号，需要先在论坛里设置一次密码才能在启动器里认证。

### 第一次进站先起个角色名

论坛昵称里的中文进不了 Minecraft 名字，自动建档案时只能换成下划线（「倦雲juanyun」→
`__juanyun`、「张三丰」→ `player_<id>`）。所以档案带一个「玩家名是否已确认」标记：

- 新档案 `name_set=0`，登录后**第一次进站**会弹一次「起个名字」——网页在任意页面弹（`core.js` 的
  `BB.maybePromptPlayerName`），启动器「账户管理 > 皮肤站」第一次打开也弹同一个框
  （`SkinStationPage::promptPlayerName`）；两边的预填词都来自 `/api/me` 的
  `profile.name_suggestion`，不会各算一套；
- 老库升级时会自动补这一列，并把「名字是系统拼出来的」老档案重新标成未确认，进站时也会提示；
- 名字仍然是字母 / 数字 / 下划线、3–16 位、不能全是下划线、不能和别人重名；确认过一次之后
  `needs_name` 变 false，不再提示，随时能在「编辑资料 / 编辑皮肤站资料」里改。

---

## Yggdrasil 接口

认证地址（填进启动器「第三方服务器」）：

```
https://skin.mcblockbox.top/api/yggdrasil
```

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/api/yggdrasil` | 元数据、`skinDomains`、RSA 签名公钥 |
| POST | `/api/yggdrasil/authserver/authenticate` | 用户名/邮箱 + 密码登录，返回 accessToken |
| POST | `/api/yggdrasil/authserver/refresh` | 续期（旧令牌立即作废） |
| POST | `/api/yggdrasil/authserver/validate` | 校验令牌 |
| POST | `/api/yggdrasil/authserver/invalidate` | 作废令牌 |
| POST | `/api/yggdrasil/authserver/signout` | 密码确认后清空该账号全部令牌 |
| GET | `/api/yggdrasil/sessionserver/session/minecraft/profile/:uuid` | 角色资料 + 签名材质 |
| POST | `/api/yggdrasil/sessionserver/session/minecraft/join` | 进服登记 |
| GET | `/api/yggdrasil/sessionserver/session/minecraft/hasJoined` | 服务器侧校验 |
| POST | `/api/yggdrasil/api/profiles/minecraft` | 按名字批量查 UUID |

材质属性用 **RSA-SHA1** 签名，公钥在元数据接口返回，客户端会按 `skinDomains` 校验材质域名。默认信任域名可在 `.env` 的 `SKIN_DOMAINS` 中调整。

---

## 网页 / 启动器共用接口

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/login?next=` | 登录入口：302 到论坛 OAuth（不可用时回退论坛登录页） |
| GET | `/oauth/forum/start?next=` | 发起论坛 OAuth（state + PKCE） |
| GET | `/oauth/forum/callback?code=&state=` | 论坛回调：换令牌、建皮肤站会话、回跳 |
| GET | `/logout` | 退出（清 `bbs_sid` 与旧 `bbf_sid`） |
| GET | `/api/site` | 站点信息、统计、精选皮肤、预设 |
| GET | `/api/me` | 当前账号、档案、衣柜、披风、预设（档案里的 `needs_name` / `name_suggestion` 给首次起名弹窗用） |
| POST | `/api/profile` | 修改玩家名 / 默认模型 / 简介 |
| POST | `/api/textures?kind=skin|cape&model=&name=&public=` | 替换请求体为 PNG 原文件上传 |
| POST | `/api/textures/:id/apply` | 设为当前皮肤 / 披风（别人的公开皮肤会先复制） |
| POST | `/api/textures/:id/use` | 复制并穿上 |
| PATCH | `/api/textures/:id` | 改名 / 公开状态 |
| DELETE | `/api/textures/:id` | 删除（作者或管理员） |
| POST | `/api/textures/:id/like` | 点赞 / 取消 |
| POST | `/api/textures/:id/favorite` | 收藏 / 取消收藏 |
| GET | `/api/textures/:id` | 皮肤详情、收藏数、同作者作品 |
| GET | `/api/textures/:id/comments` | 评论列表 |
| POST | `/api/textures/:id/comments` | 发表评论（≤300 字） |
| DELETE | `/api/comments/:id` | 删除自己的评论（管理员可删任意） |
| POST | `/api/textures/:id/report` | 举报公开皮肤 |
| GET | `/api/me/favorites` | 我的收藏 |
| GET | `/api/me/history` | 最近使用 |
| GET | `/api/library?sort=hot|new|downloads|random&q=&model=&kind=&page=` | 公开皮肤库（random 用于「换一批」） |
| GET | `/api/users/:playerName` | 玩家公开主页（含公开披风） |
| POST | `/api/presets/:key/use` | 穿上官方预设 |
| GET | `/api/admin/reports?status=open|handled|all` | 管理后台举报列表 |
| POST | `/api/admin/reports/:id` | 处理举报：`hide` / `delete` / `ignore` |

---

## 多语言

皮肤站支持简体中文（默认）/ 繁體中文 / English / Español / 日本語 / Русский 六种界面语言。

- 顶栏的「Aあ / 语言」下拉框切换，选择写进 `localStorage` 的 `bbskin-lang` 和主域 Cookie `bb_lang`；
  从官网 / 论坛跳过来时会沿用同一个语言。
- 运行时是 `web/assets/i18n.js`，字典在 `web/assets/i18n/<code>.js`（简体中文不下载字典）。
  它按纯文本节点和 `placeholder` / `title` / `aria-label` / `alt` 查表替换，顶栏、页脚、弹窗、提示条、
  皮肤卡片等由脚本动态渲染的内容由 `MutationObserver` 自动补翻。
- `{n}` 用于数量（如「{n} 分钟前」），`{s}` 用于用户名 / 时间等模板占位，按整句形状匹配。
- 不翻译的内容：玩家名、皮肤 / 披风名称与简介、评论正文、用户上传的图片。
- 改文案后同步 `web/assets/i18n/*.js` 里对应的键（键就是中文原文），并更新 `i18n.js` 的 `DICT_VER`；
  加语言时在 `LANGS` 里加一项并放一份字典文件。

## 部署

1. 把 `skinsite/` 同步到服务器，例如 `/opt/blockbox-skinsite/`；`data/` 目录不要覆盖。
2. 复制 `.env.example` 为 `.env`，至少改：
   - `PUBLIC_ORIGIN=https://skin.mcblockbox.top`
   - `FORUM_BASE_URL=https://forum.mcblockbox.top`
   - `DB_PATH=/opt/blockbox-forum/data/forum.db`
   - `COOKIE_DOMAIN=.mcblockbox.top`（可选，只在还要兼容旧 Cookie 登录时填）
   - `TRUST_PROXY=1`、`SECURE_COOKIE=1`
   OAuth 凭据默认自动生成并写进论坛库的 `skin_meta`；要固定或和别的实例共用时再加
   `FORUM_OAUTH_CLIENT_ID` / `FORUM_OAUTH_CLIENT_SECRET`，回调地址默认
   `https://skin.mcblockbox.top/oauth/forum/callback`。走旧登录回退时，论坛 `.env` 的
   `LOGIN_NEXT_ALLOW` 还要放行本站源。
3. 先升级并重启论坛（确保有 `dev_apps` / `trusted` 表，并至少有一个注册账号），再启动皮肤站，
   启动时才会自动登记官方应用。论坛的 `.env` 可选加 `COOKIE_DOMAIN=.mcblockbox.top`
   （旧 Cookie 兼容）；如果还要走旧登录回退，把本站源加进论坛的 `LOGIN_NEXT_ALLOW`。
4. 安装 systemd 服务（见 `deploy/blockbox-skinsite.service`），注意运行用户要和论坛数据库属主一致（通常是 `www-data`），并让服务能写 `data/` 与论坛数据库。首次安装时：

   ```bash
   sudo mkdir -p /opt/blockbox-skinsite/data
   sudo cp /opt/blockbox-skinsite/deploy/blockbox-skinsite.service /etc/systemd/system/
   sudo chown -R www-data:www-data /opt/blockbox-skinsite/data
   sudo systemctl daemon-reload && sudo systemctl enable --now blockbox-skinsite
   ```
5. 配置 nginx（见 `deploy/nginx-skinsite.conf`，已带 TLS 1.2/1.3、HSTS、隐藏文件拒绝、限流与安全响应头），证书用 certbot 申请 `skin.mcblockbox.top`。
6. 服务器防火墙 / DNS 放行后访问 `https://skin.mcblockbox.top/api/health`，返回 `{"ok":true}` 即成功。

Nginx 的 `client_max_body_size` 至少给 6 MB（单张皮肤最大 1 MB，留出余量）。

---

## 启动器接入

启动器账户管理页的「编辑资料」左侧新增了「皮肤站」入口，点开可以直接浏览自己的衣柜和皮肤库、预览并设为当前皮肤。

同时，启动器「添加角色 → 第三方」内置了「方块皮肤站」认证服务器，地址就是上面的 Yggdrasil 地址，用论坛账号密码登录即可。

---

## 安全说明

- 上传接口只接受文件头合法的 8 位非隔行 PNG，并按内容哈希落盘，杜绝伪造扩展名；
- 所有写操作校验 Origin（启动器不带 Origin 的请求放行），依赖同域 Cookie 防 CSRF；
- 登录、上传、点赞、改名都有按账号 / IP 的内存限流；
- 皮肤文件按哈希存储，删除最后一条引用才删盘；
- Yggdrasil 私钥只留在服务器 `data/`，不对外暴露；公钥随元数据公开用于验签。

---

## 参考的开源项目

- [Blessing Skin Server](https://github.com/bs-community/blessing-skin-server) —— Yggdrasil 接口与材质签名思路
- [LittleSkin](https://littleskin.cn) —— 皮肤站产品形态参考
- [authlib-injector](https://github.com/yushijinhun/authlib-injector) —— 第三方认证接入协议
- [skinview3d](https://github.com/bs-community/skinview3d) —— 3D 预览交互参考（本站为自写 WebGL 渲染）
- [Minecraft Wiki](https://minecraft.wiki) —— 皮肤 UV 与 Yggdrasil 文档

皮肤站服务端只使用 Node.js 内置模块（`node:http`、`node:sqlite`、`node:crypto`），没有第三方依赖。
