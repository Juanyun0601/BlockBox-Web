# 方块盒子论坛

方块盒子官网的玩家社区后端 + 前端。**零第三方依赖**：只用 Node.js 内置模块（`node:http`、`node:sqlite`、`node:crypto`），
`npm install` 都不用跑，`node server/index.js` 就能用。

- 技术栈：Node.js ≥ 22.5（内置 SQLite）+ 原生 HTML/CSS/JS
- 数据库：单个 SQLite 文件（默认 `data/forum.db`），备份就是复制文件
- 页面：服务端直接托管 `web/`，与官网同一套绿色主题，自带深色模式与手机端适配

## 已经做好的功能

| 模块 | 内容 |
| --- | --- |
| 账号 | 注册 / 登录 / 退出、scrypt 加盐存密码、会话 Cookie（HttpOnly、SameSite）、改密码后其他设备自动下线 |
| 第三方登录 | 支持 GitHub / LittleSkin / 拾木空间 一键登录，首次使用自动建号并绑定，已登录时直接绑定；启动器点按钮打开浏览器授权后自动完成登录；个人设置里可绑定 / 解除绑定，第三方建号可首次设置密码 |
| 用户中心 | 昵称、简介、邮箱、头像上传（自动裁成圆形显示）、个人主页封面图（拖拽裁成 3:1 横图）、我发过的主题 / 回复 |
| 板块 | 6 个默认板块（综合讨论 / 使用求助 / 教程与分享 / 插件与开发 / 意见建议 / 闲聊灌水），管理员可增删改 |
| 主题 | 发帖、编辑标题、删除、置顶、锁定、换板块、浏览量、按最新回复 / 最新发布 / 最热排序、分页 |
| 回复 | 楼层、楼中楼（回复某层会挂在它下面）、引用、编辑（显示“已编辑”）、删除（保留楼层占位）、锁定后不能回复 |
| 互动 | 每个楼层可点赞；主题可收藏，收藏列表在个人主页；主题最多 4 个标签，按标签筛选和搜索；个人主页能看「我赞过的」和「我的收藏」 |
| 通知 | 有人回复我的主题、回复我的楼层（楼中楼）、或在帖子里 @ 我时进站内通知；同一主题的消息会折叠成一组，顶栏铃铛显示未读数，点进去定位到对应楼层。付款到账和会员快到期也会自动发站内信（订单详情 / 会员到期提醒），点开分别去账单和会员中心 |
| 图片 | 站内图床：粘贴截图或拖进输入框就上传并插入正文；超过 2560px 自动等比压缩，同时生成 520px 缩略图，正文里先加载缩略图、点开看原图；头像支持拖拽/缩放裁剪；「我的相册」可以统一管理上传过的图片 |
| 封面 | 教程 / 资源（插件、投影）/ 导航帖可以带一张 16:9 封面，板块列表按瀑布流封面卡展示：卡片只加载压缩后的小图（配了 CDN 就直接从 CDN 取），没传封面显示类型渐变占位；网页版发教程、启动器发教程 / 资源 / 导航时都能选 |
| 举报 | 任意楼层可举报，进入管理后台「审核队列」，可删除该楼层并把举报标记为已处理，或直接忽略 |
| 搜索 | 标题 + 正文 + 标签关键词，中文两个字也能搜，结果带命中片段 |
| 联机大厅 | 启动器把开好的联机房间发布到论坛，网页端能按房间名 / 房主 / 联机方式 / 版本筛选并复制邀请码；房间靠心跳续期，房主关房自动下架。分享邀请链接时房间信息存在服务器上，链接里只带一小段房间号，联机结束（离开房间 / 断线两分钟）后自动删除，旧链接打开会提示「联机可能已经结束」 |
| 好友私信 | 按用户名或昵称加好友，同意后一对一聊天，支持表情、图片、引用回复和 10 分钟内撤回；聊天页左栏只有搜索框和一列会话（好友与群聊按最近聊天时间排在一起），右上角菜单里能创建群聊 / 添加好友 / 刷新；有人申请加好友时列表顶部出现「系统通知」，点开就能同意或拒绝，右上角账号菜单里的「好友」会显示未读和待处理申请的角标 |
| 问卷调研 | 管理后台「问卷」页签发起（单选、多选、单行 / 多行文本、1–5 星评分）；同一时间只有一份进行中，打开方块盒子的用户会在右下角收到弹窗直接填答，按论坛账号 / 本机标识去重；后台可看各选项占比、平均分和文字回答 |
| 官方客服 | 每位玩家默认带一位「方块盒子官方客服」好友，不用申请也删不掉；启动器和网页聊天页没登录时也能直接和官方客服对话，管理员在后台「客服消息」里一并回复 |
| 邮件收件 | 用户把问题发到方块盒子的收件地址（默认 `support@mcblockbox.top`），服务器可以直接用内置 SMTP 收（按 MX 记录、投递即入库），也可以从 IMAP 邮箱定时拉取；纯文本、HTML、附件都能收，只收信不回信，用来兜住没有论坛账号或不便登录的玩家 |
| 管理后台 | 首页只放站点统计（成员 / 主题 / 回复 / 在线）和各功能入口；其余按子页面分：公告（首页公告填写文字和可选链接后一键发布到启动器首页，发错可直接删除；启动重要公告写标题和 Markdown 正文后一键发布，启动器启动时弹窗，官网和论坛打开时也会显示；可下线 / 重新上线 / 删除，关掉后同一条不再打扰）、版本发布、访问数据（今日 / 7 天 / 30 天的浏览量、访客数，日活与月活，趋势图、今日 24 小时和热门页面）、内容管理（板块增删改、标签推荐 / 合并 / 删除、主题置顶 / 锁定 / 删除）、举报审核、反馈管理、客服消息、用户管理（设为管理员 / 一键禁言，勾选禁止发帖、回复或私信，填理由和时长，到点自动恢复 / 解除） |
| 其他 | 输入 @ 自动补全用户名、全站深色模式、手机端布局、草稿自动保存、限流（登录 / 注册 / 发帖 / 搜索 / 上传 / 点赞都有）、统一错误提示、404 页面 |
| 资源分发 | 页面脚本样式（`/assets/`）和站内图片（`/uploads/`）可以整个交给 CDN：填 `CDN_BASE` 即可，接口和页面仍走论坛自己的域名 |
| 投影预览 | 投影帖里每个版本都能点「3D 预览」直接看：换视角、缩放、按层剖开看内部（上下 / 左右 / 前后）、逐层扫描、鼠标悬停看方块名和坐标、看材料清单；独立页面 `/preview.html` 支持拖入 `.litematic` / `.schem` / `.schematic` / `.nbt`，也能把预览链接发给别人，手机上单指转、双指缩放、点一下看方块 |
| 人机验证 | 进站先过一道滑块拼图验证（服务端现场画图、不接第三方），通过后默认 8 小时内不再询问；网页版和启动器共用同一套 |

## 快速开始

```bash
cd 方块盒子论坛
node server/index.js
```

打开 <http://127.0.0.1:3210> 就能看到论坛。

- **第一个注册的账号会自动成为管理员**，直接点右上角「注册」。
- 想直接用命令行建号 / 重置密码：`npm run admin` 或 `node scripts/set-admin.js 账号 密码`。
- 想先看有内容的样子：`npm run seed -- --demo`（演示账号密码都是 `demo1234`，管理员 `admin` / `admin123`）。

改端口等配置：把 `.env.example` 复制成 `.env` 按需修改，不建也能跑。

## 开发者平台

论坛同时承载「方块盒子开发者平台」：第三方站点可以用方块盒子账号登录，按能力授权后发布作品、发布联机大厅、读取投影与大厅列表，或给自己的网站配一张导航帖专属卡片。

- 生产地址：<https://forum.mcblockbox.top/dev/>
- 本地地址：<http://127.0.0.1:3210/dev/>
- 接入文档：`/dev/docs.html`；接口契约：`docs/开发者平台-API.md`

| 能力 | scope | 用途 |
| --- | --- | --- |
| 论坛 OAuth 登录 | `user:read` | 用方块盒子账号登录第三方站点，读取公开资料 |
| 发布作品 | `work:write` | 以授权用户身份发布作品 / 教程 / 导航介绍帖 |
| 发布联机大厅 | `lobby:write` | 发布并续期自己的联机房间 |
| 获取论坛投影列表 | `projection:read` | 读取投影作品与文件信息 |
| 获取论坛联机大厅列表 | `lobby:read` | 读取当前在线房间 |
| 网站链接专属卡片 | `link:card` | 为申请域名配置卡片样式并查询元数据 |

应用创建后没有任何能力，需要逐项申请，由管理员在审核台通过后生效；应用被下架时所有接口返回 403 `app_suspended`。

### 本地启动与访问

```bash
node server/index.js
```

打开 <http://127.0.0.1:3210/dev/> 就是开发者平台首页。第一个注册的账号会自动成为管理员，登录后可在 `/dev/review.html` 审核能力申请与链接卡片；普通账号在 `/dev/console.html` 创建应用。

### 测试

```bash
npm run dev:smoke
# 如果 package.json 里还没有这个脚本，直接运行：
node scripts/dev-smoke.js

# 邮件收件：起一个假 IMAP 服务器，验证收取 / 解析 / 去重与后台接口
npm run mail:smoke

# 服务器直收：走完整 SMTP 会话验证投递入库、点号转义、拒收与后台接口
npm run smtp:smoke

# 免登录客服：访客不登录发消息 → 后台看到并回复 → 访客下一轮收到
npm run support:smoke
```

### 目录说明

- `server/routes/dev.js`：控制台接口、OAuth 与 `/api/dev/v1` 能力接口
- `server/lib/dev.js`：令牌、scope、能力与链接卡片的公共逻辑
- `web/dev/`：平台首页、控制台、应用详情、授权页、审核台与文档中心（`docs.html`）
- `docs/开发者平台-API.md`：产品与接口契约，字段和错误码以它为准

## 多语言

论坛支持简体中文（默认）/ 繁體中文 / English / Español / 日本語 / Русский 六种界面语言；
开发者平台（`web/dev/`）与 OAuth 回调页也使用同一套运行时和字典。

- **切换方式**：未登录时是顶栏右侧的语言下拉框，登录后在右上角账号菜单（点自己头像）里；选择存在 `localStorage` 的 `bbf-lang`，
  同时写入主域 Cookie `bb_lang`，下次打开以及在官网 / 皮肤站之间跳转都会自动生效。
- **分享固定语言**：任意页面 URL 加 `?lang=`，取值 `zh-CN` / `zh-TW` / `en` / `es` / `ja` / `ru`，
  例如 `/board.html?slug=general&lang=en`。
- **工作原理**：`web/assets/i18n.js` 在 `<head>` 里按需加载 `/assets/i18n/<code>.js`（简体中文不下载字典），
  按文本节点、`placeholder` / `title` / `aria-label` / `alt` 以及元素整句 HTML 查表替换；脚本动态渲染出来的内容由
  `MutationObserver` 自动补翻，所以发帖、聊天、后台、开发者平台等页面切换语言后不需要改业务代码。
- **数字占位**：字典键里的 `{n}` 会按原文中的数字顺序还原，例如 `"{n} 分钟前"` 能匹配「5 分钟前」；
  `{s}` 用于用户名、时间等模板占位，按整句形状匹配。
- **入站答题**：中文界面使用 300 题中文题库，其他语言使用 400 题国际版英文题库（`server/quiz_bank_en.txt`）；
  `/api/quiz/bank?lang=en` 可指定题库，英文题库缺失时自动回退中文。
- **不翻译的内容**：用户发的帖子/回复/简介、用户名、板块与标签名、人机验证题目、后台发布的历史公告正文，
  这些属于用户内容或运行时数据，保持原文。
- **改文案**：改完中文原文后，在 `web/assets/i18n/*.js` 里同步键（键就是中文原文），并更新 `i18n.js` 的 `DICT_VER`。
- **加语言**：在 `i18n.js` 的 `LANGS` 里加一项，再放一份 `web/assets/i18n/<code>.js`
  （形如 `window.BBF_I18N_DICT = { "中文原文": "译文" }`）。

## 目录结构

```
方块盒子论坛/
├── server/
│   ├── index.js          # HTTP 服务入口：路由分发、静态托管、错误处理
│   ├── config.js         # 读取 .env 与默认配置
│   ├── db.js             # SQLite 连接、事务、分页、计数刷新
│   ├── schema.sql        # 建表语句 + 默认板块
│   ├── lib/
│   │   ├── http.js       # JSON 响应、Cookie、静态文件、跨站检查
│   │   ├── cdn.js        # 公开资源改走 CDN：HTML 里的地址改写与域名注入
│   │   ├── auth.js       # 密码哈希、会话、权限判断
│   │   ├── queries.js    # 主题 / 楼层 / 楼中楼 / 点赞 / 收藏 / 标签的公共查询
│   │   ├── serialize.js  # 数据库行 → 接口 JSON
│   │   ├── notify.js     # 回复通知、@ 提及解析
│   │   ├── images.js     # 图片校验、压缩、缩略图、sharp 可选集成
│   │   ├── png.js        # 纯 JS 的 PNG 解码 / 缩放 / 编码
│   │   ├── human-check.js # 人机验证：滑块拼图的画图、判定与令牌
│   │   ├── rate-limit.js # 进程内限流
│   │   ├── visits.js     # 页面浏览记录、浏览 / 访客 / 日活 / 月活统计
│   │   ├── announcements.js # 首页公告：后台发布、写官网 announcement.json
│   │   └── validate.js   # 入参校验
│   └── routes/
│       ├── auth.js           # 注册、登录、个人资料、改密码、头像
│       ├── boards-threads.js # 板块、主题、楼层、楼中楼、点赞、收藏、标签
│       ├── community.js      # 站内图床、举报、通知、审核队列
│       ├── users.js          # 用户主页、@ 补全用的用户搜索
│       ├── search.js         # 搜索（标题 / 正文 / 标签）
│       ├── lobby.js          # 联机大厅：发布 / 列表 / 心跳 / 关闭 / 加入计数 / 分享短链
│       ├── human.js          # 人机验证：出题 / 交卷 / 免验状态
│       ├── notice.js         # 公开接口：后台发布的重要公告（官网与论坛弹窗读它）
│       └── admin.js          # 后台数据、访问统计与用户管理
├── web/                  # 前端页面（服务端直接托管）
│   ├── index.html        # 首页：公告区、板块卡片、最新讨论
│   ├── board.html        # 板块主题列表
│   ├── thread.html       # 主题详情 + 回复
│   ├── new.html          # 发帖
│   ├── login.html        # 登录 / 注册
│   ├── verify.html       # 人机验证（滑块拼图）
│   ├── user.html         # 用户主页（自己可编辑资料）
│   ├── notifications.html# 站内通知（同主题折叠）
│   ├── gallery.html      # 我的相册（上传记录、复制 Markdown、删除）
│   ├── search.html       # 搜索结果
│   ├── lobby.html        # 联机大厅（网页端只读邀请码）
│   ├── preview.html      # 网页端投影 3D 预览（.litematic / .schem / .schematic / .nbt）
│   ├── admin.html        # 管理后台（含审核队列）
│   ├── 404.html
│   └── assets/           # forum.css、core.js（公共库）、page-*.js（各页面逻辑）
│       ├── i18n.js       # 多语言运行时（加载字典、查表替换、语言切换器）
│       ├── projection-format.js  # 投影解析 + 网格生成（纯计算，Node 里也能跑）
│       ├── projection-viewer.js  # WebGL 渲染（转 / 缩 / 平移 / 剖切 / 悬停拾取）
│       ├── projection-worker.js  # 解析与网格放到后台线程，大投影不卡页面
│       ├── page-preview.js       # 预览页逻辑（加载、工具条、材料清单、逐层扫描）
│       └── i18n/         # 各语言文案字典（zh-TW / en / es / ja / ru）
├── scripts/
│   ├── seed.js           # 造测试数据
│   ├── set-admin.js      # 建 / 提升管理员
│   ├── backup.js         # 备份数据库与上传文件
│   ├── projection-format-test.mjs    # 投影解析自测（样例 + 位打包往返）
│   ├── projection-preview-smoke.js   # 投影预览接口冒烟
│   ├── support-guest-smoke.js        # 免登录客服冒烟（npm run support:smoke）
│   └── smoke.js          # 端到端冒烟测试（npm run smoke，129 项）
├── deploy/               # 部署物料：systemd、Caddy、Nginx 配置
├── Dockerfile            # 生产镜像（Node 22 alpine）
├── docker-compose.yml
├── docs/
│   ├── API.md            # 接口文档（给启动器 / 第三方接入用）
│   └── 部署.md            # 上线步骤、HTTPS、备份恢复、常见问题
├── data/                 # 运行时生成：数据库与上传的图片（已在 .gitignore）
└── .env.example
```

## 配置项

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `HOST` | `127.0.0.1` | 监听地址。放服务器上对外服务改成 `0.0.0.0`（或用 Nginx 反代保持 `127.0.0.1`） |
| `PORT` | `3210` | 端口 |
| `SITE_NAME` / `SITE_DESC` | 方块盒子论坛 | 站点名与简介，显示在 `/api/me` 与页面标题 |
| `DB_PATH` | `data/forum.db` | 数据库文件路径 |
| `UPLOAD_DIR` | `data/uploads` | 头像存放目录 |
| `PUBLIC_ORIGIN` | 空 | 对外访问地址，例如 `https://forum.blockbox.cc.cd`，用于生成分享链接和跨站校验 |
| `ALLOWED_ORIGINS` | 空 | 允许跨域调接口的前端地址，逗号分隔（官网页面想直接调论坛接口时用） |
| `CDN_BASE` | 空 | 公开资源走 CDN 时填 `https://cdn.你的域名`（只填协议 + 域名，不带路径）。`/assets/` 与 `/uploads/` 会改从这个域名加载，留空则由论坛自己发 |
| `SESSION_DAYS` | `30` | 登录保持天数 |
| `REGISTER_OPEN` | `1` | `0` 表示关闭注册，只能管理员开号 |
| `REGISTER_EMAIL_REQUIRED` | `1` | 注册必须填邮箱并过验证码；要先把 `SMTP_*` / `MAIL_FROM` 配好。设成 `0` 退回「邮箱选填、不验证」 |
| `TRUST_PROXY` | `0` | 在 Nginx / Caddy 后面时设为 `1`。按反代写进来的 `X-Real-IP` 取真实 IP，取不到才用 `X-Forwarded-For` 的最后一跳（不再取最左那段——那段谁都能伪造，会让按 IP 的限流失效） |
| `SECURE_COOKIE` | `0` | 全站 HTTPS 后设为 `1` |
| `LOG_REQUESTS` | `1` | 是否打印访问日志 |
| `ANNOUNCEMENT_FILE` | 服务器 `/var/www/blockbox/announcement.json`，本地 `../announcement.json` | 启动器首页公告文件：管理后台发布后写到这里 |
| `RELEASE_DIR` | `data/releases` | 版本发布安装包目录：管理后台「版本发布」上传到这里，经 `/releases/files/<版本>/<文件名>` 提供下载 |
| `MAX_RELEASE_FILE_BYTES` | `314572800` | 单个安装包上传上限（300 MB），要和反代的 `client_max_body_size` 对齐 |
| `PUBLIC_DOWNLOADS_BASE` | 依次取 CDN 域名 → `PUBLIC_ORIGIN` | 拼进启动器下载直链（`browser_download_url`），配了 CDN 就会让安装包下载走 CDN |
| `DOWNLOAD_RATE_LIMIT_KB` | `400` | 官网安装包每个下载请求的限速（KB/s），`0` 表示不限速；官网一键下载和启动器应用内更新都算在内 |
| `PUBLIC_GATE_BASE` | 依次取 `PUBLIC_ORIGIN` → CDN 域名 | 官网「一键下载」的验证跳转域（需与论坛同域才能复用已过验证的 Cookie） |
| `MAX_AVATAR_BYTES` | `524288` | 头像大小上限（512 KB） |
| `MAX_COVER_BYTES` | `3145728` | 个人主页封面大小上限（3 MB） |
| `MAX_IMAGE_BYTES` | `4194304` | 帖子内图片大小上限（4 MB），要和反代的 `client_max_body_size` 对齐 |
| `MAX_IMAGE_DIMENSION` | `2560` | 原图长边上限，超过会被等比压缩 |
| `MAX_COVER_DIMENSION` | `1920` | 封面长边上限，超过会被等比压缩 |
| `THUMB_SIZE` | `520` | 缩略图长边，正文里优先加载缩略图 |
| `AVATAR_SIZE` | `256` | 头像最大边长 |
| `ADMIN_BOOTSTRAP_USER` / `ADMIN_BOOTSTRAP_PASS` | 空 | 首次启动时自动建的管理员账号，之后不再生效 |
| `SUPPORT_USERNAME` | `blockbox_support` | 官方客服账号的用户名，只在第一次启动创建时使用；账号建好后改这里不会再建新号 |
| `SUPPORT_DISPLAY_NAME` | 方块盒子官方客服 | 官方客服的昵称，之后也可以在管理后台用户管理里改 |
| `SUPPORT_BIO` | 使用方块盒子遇到问题？… | 官方客服的个人简介 |
| `IMAP_HOST` / `IMAP_PORT` / `IMAP_SECURE` | 空 / `993` / `1` | 邮件收件（IMAP 方式）：IMAP 服务器；`IMAP_HOST` 留空表示不用这种方式。QQ 邮箱填 `imap.qq.com`，163 填 `imap.163.com` |
| `SMTP_IN_ENABLED` | `0` | 服务器直接收信：`1` 时监听 25 端口收 `SMTP_IN_ADDRESSES` 的来信，需要域名 MX 指向本机、放行 25 入站、有监听权限（详见 `docs/部署.md`） |
| `SMTP_IN_HOST` / `SMTP_IN_PORT` | `0.0.0.0` / `25` | 收信监听地址与端口；与 Postfix 共存时改成 `127.0.0.1` / `2525` 让它转发进来 |
| `SMTP_IN_ADDRESSES` | `support@mcblockbox.top` | 只收这些地址（逗号分隔），`support+任意后缀@` 别名也认；其余收件人一律 550，不做开放中继 |
| `SMTP_IN_BANNER` | `mcblockbox.top` | EHLO 回报的主机名 |
| `SMTP_IN_MAX_BYTES` / `SMTP_IN_MAX_CONNECTIONS` / `SMTP_IN_TIMEOUT_SECONDS` | `20971520` / `50` / `300` | 单封上限、最大连接数、连接空闲超时 |
| `IMAP_USER` / `IMAP_PASS` | 空 | 收件邮箱账号与授权码（不是登录密码），要在邮箱设置里打开 IMAP 服务 |
| `IMAP_MAILBOX` | `INBOX` | 收哪个文件夹 |
| `MAIL_INBOX_ADDRESS` | 空 | 管理后台展示的收件地址；不填就显示 `IMAP_USER` |
| `MAIL_INBOX_POLL_SECONDS` / `MAIL_INBOX_MAX_PER_POLL` / `MAIL_INBOX_BACKFILL` | `120` / `50` / `20` | 收信频率（秒，最少 30）、每轮最多收几封、首次启用只回捞最近几封 |
| `MAIL_INBOX_MAX_BODY_BYTES` | `262144` | 单封邮件正文最多存多少字节（纯文本 / HTML 各自截断），附件只记文件名和大小 |
| `HUMAN_CHECK` | `1` | 是否开启进站人机验证（滑块拼图）。`0` 关掉，接口脚本自测时很方便 |
| `HUMAN_CHECK_TTL_HOURS` | `8` | 通过验证后多少小时内免验 |
| `HUMAN_CHECK_SECRET` | 空 | 验证令牌的签名密钥。不配则每次重启换一把，用户要重新验证 |
| `GITHUB_OAUTH_CLIENT_ID` / `GITHUB_OAUTH_CLIENT_SECRET` | 空 | GitHub 第三方登录；不填就隐藏 GitHub 入口。回调地址填 `https://你的论坛/oauth/callback/github` |
| `LITTLESKIN_OAUTH_CLIENT_ID` / `LITTLESKIN_OAUTH_CLIENT_SECRET` | 空 | LittleSkin 第三方登录；不填就隐藏 LittleSkin 入口。回调地址填 `https://你的论坛/oauth/callback/littleskin` |
| `LITTLESKIN_BASE_URL` | `https://littleskin.cn` | LittleSkin（Blessing Skin）站点地址；换成别的站时授权、换令牌、读资料都跟着变 |
| `SHIMU_OAUTH_CLIENT_ID` | 空 | 拾木空间（mcimg.com）第三方登录；只填 client_id（公共客户端，走 PKCE，没有 secret），不填就隐藏入口。回调地址填 `https://你的论坛/oauth/callback/shimu` |
| `OAUTH_PUBLIC_BASE` | 依次取 `PUBLIC_ORIGIN` → 请求 Host | 生成 OAuth 回调地址用的对外地址；正式环境建议直接配 `PUBLIC_ORIGIN` |
| `OAUTH_DEVICE_TTL` / `OAUTH_DEVICE_INTERVAL` | `600` / `3` | 启动器设备码有效期与轮询间隔（秒） |
| `LOGIN_NEXT_ALLOW` | 空 | 登录回跳白名单：允许作为 `next` 的站外源（逗号分隔，只填 `https://域名`）。皮肤站旧登录回退、第三方登录带外部 next 时用；留空只允许站内相对路径 |
| `DEV_PLATFORM_CLIENT_ID` / `DEV_PLATFORM_CLIENT_SECRET` | `bbx_devplatformofficial00` / 自动生成 | 开发者平台官方 OAuth 应用凭据。不填时首次启动自动生成并写入数据库 `meta`，一般不用改 |
| `PAY_PID` | 空 | 源开易支付商户 ID；和 `PAY_KEY` 一起填才算开通方块充值，没填时启动器与网页都隐藏购买入口 |
| `PAY_KEY` | 空 | 源开易支付商户密钥（商户后台「API信息」里那串），**只放服务端**，不要写进启动器或网页 |
| `PAY_GATEWAY` | `https://pay.ykmcn.com` | 支付网关地址，换服务商时改这里 |
| `PAY_TYPES` | 空 | 支付方式，留空跳收银台让用户自己选；填 `alipay` 或 `wxpay` 直达对应通道 |
| `PAY_NOTIFY_BASE` | 依次取 `PUBLIC_ORIGIN` → 请求 Host | 支付回调地址前缀，拼出来是 `<前缀>/api/pay/notify`，必须是外网能访问到的论坛地址 |
| `PAY_ORDER_TTL` | `1800` | 一笔订单多久内还允许主动向支付方查单（秒）；回调正常时用不到，只作兜底 |
| `MEMBER_REMIND_DAYS` | `3` | 会员到期前多少天开始提醒：发一条站内信 + 一封邮件（`0` 关闭提醒）。同一次到期时间只提醒一次，续费后按新到期时间再提醒；邮件发到账号里填的邮箱，没填邮箱或站点没配 SMTP 时只发站内信 |

> 管理后台的「首页公告」发布后写进 `ANNOUNCEMENT_FILE`，启动器首页公告栏读的就是这个文件。
> 同一个文件里的 `important` 字段就是「启动重要公告」：启动器启动时弹窗，官网与论坛每个页面打开时也会
> 弹一次（网页端通过公开接口 `GET /api/app/important-announcement` 取当前生效的那条）。

> 管理后台的「版本发布」同样写官网根目录的 `latest.json`（官网一键下载按钮读它），安装包经 `/releases/files/<版本>/<文件名>` 下载：带签名令牌（启动器）或过一次人机验证（浏览器）才放行，配了 `CDN_BASE` 时验证通过会 302 到 CDN 直链。启动器检查更新优先打 `https://<论坛域名>/api/app/releases`，拿不到再回退 GitHub。
> 服务器上要给它写权限（systemd 的 `ProtectSystem` 会挡住），步骤见
> [docs/部署.md](docs/部署.md) 的「让管理后台能发布首页公告」。

## 常用命令

```bash
node server/index.js              # 启动（生产）
npm run dev                       # 改代码自动重启（--watch）
npm run smoke                     # 端到端测试：人机验证→邮箱验证码注册→发帖→回复→通知→图床→举报→权限，183 项
npm run backup                    # 备份数据库 + 上传文件到 data/backups
npm run seed -- --demo            # 造演示数据
node scripts/set-admin.js 张三 密码   # 建管理员 / 重置管理员密码
```

## 部署

完整步骤见 [docs/部署.md](docs/部署.md)：systemd 直跑、Docker、Caddy/Nginx 反代、HTTPS、
上线检查清单、备份与恢复、升级迁移、常见问题。最短路径：

```bash
# 服务器上
cd /opt/blockbox-forum && cp .env.example .env    # 改 PUBLIC_ORIGIN / TRUST_PROXY / SECURE_COOKIE
sudo cp deploy/blockbox-forum.service /etc/systemd/system/ && sudo systemctl enable --now blockbox-forum
sudo cp deploy/nginx-forum.conf /etc/nginx/conf.d/forum.conf && sudo certbot --nginx -d forum.blockbox.cc.cd
```

或者用 Docker：`docker compose up -d --build`。

## 和官网、启动器的对接

- 论坛是独立服务，官网仍然是静态站。要加「论坛」入口，在 `方块盒子官网` 的导航里直接指向
  `https://forum.blockbox.cc.cd` 即可，不需要改论坛代码。
- 皮肤站（`skinsite/`）复用论坛账号：网页端默认走下面的「统一登录」OAuth；旧 Cookie 兼容路径仍可保留——论坛 `.env` 设 `COOKIE_DOMAIN=.mcblockbox.top` 后，`skin.mcblockbox.top` 也能读到同一个 `bbf_sid`。启动器则用 `Authorization: Bearer <bbf_sid>` 调皮肤站接口。
- 想从官网页面（或以后的启动器内嵌页面）跨域调论坛接口：在 `.env` 里把官网域名写进
  `ALLOWED_ORIGINS`（例如 `ALLOWED_ORIGINS=https://blockbox.cc.cd`），接口就会返回带 credentials 的 CORS 头。
- 接口清单、参数和示例见 [docs/API.md](docs/API.md)。

## 统一登录（皮肤站 / 开发者平台）

皮肤站和开发者平台不再依赖「论坛登录页 + next 回跳 + 共享 Cookie」，网页端统一改为论坛 OAuth 授权码（PKCE）登录。登录成功后由 `redirect_uri` 回到原站，不再要求两个子域共享 Cookie。

### 登录链路

1. 用户在皮肤站 / 开发者平台点「使用方块盒子论坛账号登录」，本站生成 `state` + `code_verifier`，把 `code_challenge` 一起带到论坛授权页。
2. 没登录论坛时先去论坛登录，登录后回到授权页；官方应用 `trusted=1`，已登录用户直接发授权码，不显示「同意授权」。
3. 论坛带 `code` + `state` 回跳本站登记的 `redirect_uri`。
4. 本站服务端用 `client_secret` + `code_verifier` 换 token、读 `userinfo`，建立本站登录态，再 302 回用户最初要去的页面。

`state` 一次性、10 分钟过期；`access_token` 2 小时，`refresh_token` 30 天。失败会回到本站显示可读错误，不会停在论坛域。

### 官方应用与自动登记

- 论坛启动时会确保「方块盒子开发者平台」应用存在：`trusted=1`、`status=active`、`oauth_login` 自动通过；回调白名单包含 `<PUBLIC_ORIGIN>/dev/oauth-callback.html` 和 `http://127.0.0.1:<PORT>/dev/oauth-callback.html`、`http://localhost:<PORT>/dev/oauth-callback.html`。论坛还没有任何用户时会推迟到有账号后第一次用到时再建。
- 皮肤站启动时在论坛库里登记 / 更新「方块盒子皮肤站」应用：凭据自动生成后存 `skin_meta`，`trusted=1`、`oauth_login` 自动通过；回调默认 `<PUBLIC_ORIGIN>/oauth/forum/callback`。论坛库还没有 `dev_apps` / `dev_app_capabilities` 表时，皮肤站会先回退旧论坛登录；如果只是缺少 `trusted` 列，应用会先正常登记但授权页仍会询问，升级论坛重启后再启动一次就会补上 `trusted`。
- 应用被管理员下架（`suspended`）或能力被收回时，官方登录同样会失败并给出提示。

### 开发者平台登录接口

- `POST /api/dev/oauth/platform/start`（需要论坛登录 Cookie）：`{ "next": "/dev/console.html" }`，返回 `{ "authorize_url": "/dev/authorize.html?..." }`。`next` 只接受站内相对路径，默认回控制台。
- `POST /api/dev/oauth/platform/session`：`{ "code": "...", "state": "..." }`，校验 state 与 PKCE 后写入 `bbf_sid` 论坛会话，返回 `{ ok, user, next }`。
- 前端页面是 `/dev/oauth-login.html` 和 `/dev/oauth-callback.html`；未登录时仍可走旧的 `/login.html?next=...` 兜底。

### LOGIN_NEXT_ALLOW

论坛 `.env` 的 `LOGIN_NEXT_ALLOW` 用逗号分隔登记允许回跳的站外源（只填协议 + 域名，例如 `https://skin.mcblockbox.top`）。它用于旧登录页 / 第三方登录带外部 `next` 的场景；留空时只允许站内相对路径，行为和以前一样。皮肤站自己的 `.env` 也有同名变量，控制皮肤站登录回跳，两个站各配各的。

### 旧 Cookie / 旧登录页兼容

- 皮肤站读取登录态的顺序是 `bbs_sid` → 旧论坛 Cookie `bbf_sid` → `Authorization: Bearer`；没走 OAuth 的老用户和本机调试不会掉登录。
- 配了 `COOKIE_DOMAIN=.mcblockbox.top` 时，论坛登录态仍能被皮肤站读到，退出时也会一起清父域 Cookie；OAuth 本身不依赖它。
- 旧的 `/login.html?next=...` 仍可直接使用；论坛第三方登录（GitHub / LittleSkin）带外部 `next` 时靠 `LOGIN_NEXT_ALLOW` 回到 allowlist 站点。

### 本地调试（3210 + 3211）

1. 先起论坛（在 `forum/` 目录执行 `node server/index.js`，`http://127.0.0.1:3210`）并注册一个账号。
2. 再起皮肤站（在 `skinsite/` 目录执行 `node server/index.js`，`http://127.0.0.1:3211`）；启动日志里会出现「论坛 OAuth 已就绪」和登记的应用 ID。
3. 打开 `http://127.0.0.1:3211/` 走一遍登录：论坛（需要时登录）→ 自动同意 → 回到皮肤站原页面。
4. 开发者平台直接访问 `http://127.0.0.1:3210/dev/`，未登录点登录会走 `/dev/oauth-login.html`，成功后回控制台。
5. 本地回调白名单已包含 `127.0.0.1` / `localhost` 的当前端口；换端口时重启论坛，让官方应用回调白名单刷新。

## 安全设计

- 密码用 `crypto.scrypt`（N=16384）加盐哈希，数据库里没有明文密码。
- 会话是 32 字节随机 token，存库并可过期；Cookie 为 `HttpOnly` + `SameSite=Lax`，HTTPS 下开 `Secure`。
- 修改类请求校验 `Origin`，跨站提交被拒；所有 SQL 都用参数绑定。
- 前端渲染用户内容时先转义再做 Markdown 处理，链接与图片只允许 `http(s)`，避免 XSS。
- 上传的图片**按文件头判断真实类型**而不是看客户端给的 `content-type`，只放行 PNG / JPG / WebP / GIF（SVG 不在白名单，避免脚本注入）。
- 登录、注册、发帖、回复、搜索、改密码、换头像、传图、举报都有按 IP / 账号的限流。
- 进站人机验证是服务端现画的滑块拼图：正确答案只留在服务端，前端拿不到；交卷一次性作废，
  拖得比眨眼还快会当成脚本；出题和交卷都有按 IP 的限流。通过后发的令牌带 HMAC 签名和过期时间，
  网页端放 `HttpOnly` Cookie，启动器走 `X-Human-Token` 请求头。
- 举报记录里保留举报人，只有管理员能看；处理动作会写进举报记录（谁处理的、什么时候）。
- 上传文件只存到 `data/uploads`，文件名由服务端生成；删除时只允许删这个目录。

## 已知限制 / 下一步可以做

- 楼中楼固定两层：回复楼中楼里的回复，会挂到同一个父楼层下，没有无限嵌套（这样楼层和分页不会乱）。
- 点赞只到楼层级；主题没有单独的「赞」；没有 RSS 和按标签订阅。
- 图片压缩和缩略图：内置实现只处理 PNG（截图、导出图够用）；JPEG / WebP / GIF 想压缩和出缩略图要装**可选依赖** sharp（见下）。
- 邮件服务没配 `SMTP_*` / `MAIL_FROM` 时注册会被卡住（注册要邮箱验证码）：可以先把
  `REGISTER_EMAIL_REQUIRED=0` 关掉邮箱要求，或者用 `node scripts/set-admin.js 账号 新密码` 手工开号。
  另外还没有「找回密码」邮件（忘记密码同样用这个脚本重置）。
- 全文搜索是 `LIKE` 匹配（中文两字可用、量级到几万帖都够快）；更大规模可以换成 SQLite FTS5。
- 第三方登录目前支持 GitHub / LittleSkin；微软正版账号 / QQ 登录还没做。
- 前端是原生 JS，没做表单实时校验。

## 可选：装 sharp 支持全格式压缩

内置的 PNG 处理不依赖任何第三方库，装好就能用；但 JPEG / WebP / GIF 的压缩、缩略图、EXIF 方向矫正
需要 [sharp](https://sharp.pixelplumbing.com/)：

```bash
npm install sharp        # 只影响图片处理，不影响其他功能
```

装好后启动日志里的处理引擎会变成 `sharp`，上传接口返回的 `engine` 字段也会是 `sharp`；
不装时 `engine` 是 `builtin-png`，其他功能完全不受影响。`npm run smoke` 两种情况下都能跑通。

## 许可

与官网保持一致，按 GPL-3.0 发布，© Juanyun0601。
