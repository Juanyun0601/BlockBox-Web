# 方块盒子 BlockBox 官网

浅色 · 绿色主题（品牌主绿 `#2E7D32`）· 现代 · 纯静态，零外部依赖，双击 `index.html` 即可打开，也可部署到任意静态托管（GitHub Pages / Vercel / 服务器）。

## 文件结构

```
方块盒子官网/
├── index.html        # 单页官网（导航/英雄区/核心功能/独特魅力/横向对比/常见问题/下载/页脚）
├── download.html     # 下载页（最新版 + 历史版本；自动识别当前系统与架构）
├── docs.html         # 旧地址：插件开发文档已迁入 library/，这里只做跳转（保留锚点转发）
├── library/          # 方块图书馆：全部文档的入口（mcblockbox.top/library/）
├── changelog.html    # 更新日志页（读 latest.json，按版本查看新增/调整/修复）
├── robots.txt        # 搜索引擎抓取规则，里面声明了 sitemap 地址
├── sitemap.xml       # 站点地图；页面有改动时顺手更新 lastmod
├── 8cbafa2b….txt     # IndexNow 密钥（必应 / Yandex 推送用，别删、别改名）
├── SEO.md            # 搜索引擎优化说明：已做了什么、站长平台待办、IndexNow 用法
├── tools/            # 运维脚本（indexnow.mjs 推送搜索引擎；build-library.mjs / check-library.mjs 构建与自检文档站）
├── css/              # 旧文档页样式（docs.html 跳转后仅作历史保留）
├── js/               # 旧文档页脚本（同上）
└── assets/
    ├── style.css     # 首页/下载页全部样式（CSS 变量定义在 :root，可改主题色）
    ├── main.js       # 交互：滚动入场、数字计数、AI 对话演示、立方体视差
    ├── important-notice.js  # 重要公告弹窗：读 announcement.json 的 important 字段，四个页面共用
    ├── important-notice.css # 上面这个弹窗的样式（独立文件，首页与文档页两套样式都能用）
    ├── i18n.js       # 多语言运行时：判定语言、按需加载字典、替换文案、注入语言切换器
    ├── i18n/         # 各语言文案字典（成品已提交；改完记得同步 assets/i18n.js 的 DICT_VER）
    │   ├── zh-TW.js  # 繁體中文
    │   ├── en.js     # English
    │   ├── es.js     # Español
    │   ├── ja.js     # 日本語
    │   ├── ru.js     # Русский
    │   └── library-<code>.js  # 方块图书馆追加字典（只在这些页面加载）
    └── img/          # 品牌 logo，取自现有素材（不自创）
        ├── logo.png      # 立方体 + 字标（源：C-BlockBox/Images/logo.png），导航与页脚
        ├── cube.png      # 品牌立方体（源：promo/poster/cube.png，缩至 640px 高），英雄区
        ├── cube.webp     # 上一张的 WebP 版（17 KB，首屏用；浏览器不支持时回退 cube.png）
        ├── cube-sm.png   # 上图 64px 版，对比表表头
        ├── og-cover.png  # 社交分享封面 1200×630（微信/QQ/B站/Discord 里的链接预览）
        └── icon.ico      # 应用图标（源：C-BlockBox/Images/icon.ico），网站 favicon
```

### 方块图书馆（`library/`）

`https://mcblockbox.top/library/` 是官网的文档中心，四卷文档 + 全站搜索：

```
library/
├── index.html        # 图书馆首页：搜索、四卷入口、阅读路线、全部章节
├── guide.html        # 第 1 卷 方块盒子使用教程（安装到联机、版本切换、统计与排查，29 章）
├── plugin-dev.html   # 第 2 卷 插件开发文档（2026-11 从 docs.html 迁入，本文件即正文源稿；含 AI 工具 aiTools 一章）
├── open-api.html     # 第 3 卷 开放平台 API（由 tools/build-library.mjs 从论坛文档生成，别手改）
├── mcp.html          # 第 4 卷 MCP 接入指南（含接进 DeepSeek Harness 的一键安装）
└── assets/
    ├── library.css       # 文档站样式（明暗双主题，沿用品牌绿）
    ├── library.js        # 侧栏/目录/搜索/复制/进度
    ├── search-index.json # 全站搜索索引（构建生成，别手改）
    └── library-content.json # 给启动器内置图书馆用的四卷正文（构建生成，别手改）
```

- **改文档**：使用教程、插件开发、MCP 三卷直接编辑对应 HTML；开放平台 API 改论坛的
  `forum/web/dev/docs.html`（契约以那份为准），再在官网目录跑 `node tools/build-library.mjs`。
- **构建会做三件事**：同步开放平台卷、给手写页补齐小节锚点、重建搜索索引与首页章节目录。
- **提交前自检**：`node tools/check-library.mjs` 检查断链、失效锚点、重复 id、索引与实际章节是否一致。
- 文档站只维护简体中文（正文），不接官网的六语言运行时——界面和正文都固定中文，免得切了语言只有导航变。
- assets/library-content.json 是给**启动器内置图书馆**（软件里顶栏「文档」页）用的数据包：四卷正文按章切好、转成 Qt 富文本能吃的 HTML，外加一份检索条目。改完文档必须重新生成并部署，否则客户端同步到的是旧内容；客户端本身带本地缓存，断网时显示上次同步的版本。
- 旧地址 `docs.html` 保留为跳转页：带 `#permissions` 这类锚点的老链接会转发到插件开发卷的同一节。


`assets/panorama/` 存放旋转背景的六面全景图（`<主题>/panorama_0.jpg` ～ `panorama_5.jpg`），
启动器在用户选择全景主题时按需下载；新增或更新主题时同步这个目录。

`assets/home-covers/` 存放启动器首页轮播的 8 张预设风景图（`preset_1.jpg` ～ `preset_8.jpg`，
1920 宽、单张 200～450 KB），这些图不再打进安装包，由客户端首页的「下载预设图」按需下载到本机。
换图时保持文件名和顺序不变（客户端按 `preset_1…8` 依次请求，8 张全部下到才算完成）；要加减张数则需同时改客户端。

这两类图线上都通过 `cdn.mcblockbox.top` 分发（回源 nginx 直接从 `/var/www/blockbox` 发，
见 `forum/docs/部署.md` 第 9 节）；换图后记得在 CDN 控制台刷新对应 URL，否则最多 30 天还是旧图。

`assets/translations/` 存放启动器的语言包：`BlockBox_es.qm`（Español）、`BlockBox_ja.qm`（日本語）、
`BlockBox_ru.qm`（Русский）、`BlockBox_zh_Hant.qm`（繁體中文）。简体中文和英文的翻译随安装包内置，
这四个 `.qm` 不再打进安装包，客户端在「设置 > 界面设置 > 语言」里选中对应语言时才按需下载
（请求路径 `/assets/translations/<文件名>?v=<客户端版本号>`，同样走上面的 CDN + 官网兜底；
因为 URL 带了版本号，新版本会自动拿到新文件，不必等旧缓存过期）。
**每次发版补齐新版界面文案后**，在 `C-BlockBox/translations` 里用 `lrelease` 重新生成这四个 `.qm`
覆盖到本目录并推上去，否则用户下到的语言包会缺句子（缺的部分退回简体中文）。

## 搜索引擎优化

`robots.txt`、`sitemap.xml`、各页的 canonical / Open Graph / JSON-LD 结构化数据、首页常见问题区块都已内置；
具体做了什么、还需要在百度 / 必应 / 谷歌后台做哪些一次性操作、IndexNow 怎么用，见 [SEO.md](SEO.md)。

## 部署与服务器

- 线上地址：https://mcblockbox.top/，服务器 202.181.26.188，**SSH 端口 3220**
- 自动部署：push 到 main 触发 GitHub Actions（.github/workflows/deploy.yml），用 deploy 账号的密钥把官网同步到 /var/www/blockbox、论坛同步到 /opt/blockbox-forum，最后重启论坛服务并做一次外部访问校验
- SSH **只允许密钥登录**，密码登录已关闭：
  - 自动部署用 deploy，私钥放在仓库 Secrets 的 DEPLOY_SSH_KEY
  - 人工运维用 
oot，公钥已写入服务器的 /root/.ssh/authorized_keys（本机 ~/.ssh/blockbox_admin_ed25519）
- 应急入口：华为云控制台 VNC 登录（root 密码仍然有效，只走控制台，不走 SSH）
- **换 IP、换端口、换密钥时，deploy.yml 与本节要一起改**；改完 sshd -t 再 systemctl reload ssh，别把自己关在外面
- 文档站是纯静态目录 `library/`，跟着官网一起 rsync 上去，不需要额外配置；上线后确认
  `https://mcblockbox.top/library/` 返回 200、`/library`（不带斜杠）会 301 到带斜杠的地址即可。
  如果站点 nginx 的 `location /` 里写死了 `try_files $uri $uri/ =404` 之外的规则导致目录不跳转，
  补一条 `try_files $uri $uri/ $uri.html =404;` 或 `index index.html;` 就正常了。
- **安全与防护**：官网、论坛、皮肤站、CDN 回源各有一份加固版 Nginx 模板（`forum/deploy/nginx-main-site.conf`、
  `forum/deploy/nginx-forum.conf`、`skinsite/deploy/nginx-skinsite.conf`、`forum/deploy/cdn-mcblockbox.conf`），
  带 HSTS、强制 CSP、隐藏文件拒绝、按接口收窄的上传上限和按 IP 限流；论坛 / 皮肤站进程自己也会发 CSP
  （内联脚本走每次请求一个的 nonce）和安全响应头。上传目录只给图片按原类型显示，其它附件强制下载并套
  CSP sandbox。Nginx 配置是手动装到 `/etc/nginx/conf.d/` 的，改完模板要上服务器
  `nginx -t && systemctl reload nginx` 才会生效（详见 `forum/docs/部署.md`）。以后给官网加脚本请放
  `assets/*.js`，不要写内联 `<script>`，否则会被官网 CSP 拦掉。
- 需要接 Cloudflare 时看 `forum/docs/Cloudflare接入说明书.md`：从域名接入、SSL/TLS、源站防火墙与真实 IP 还原，
  到缓存规则、限流 / WAF、启动器兼容注意项、300 MB 大文件上传限制与回滚 / 应急流程，按步骤照做即可。

## 多语言

默认简体中文，支持繁體中文 / English / Español / 日本語 / Русский。官网、方块图书馆、论坛（含开发者平台）和皮肤站都能切换界面语言。

- **切换方式**：顶部导航右侧的语言下拉框；选择结果写进 `localStorage` 和主域 Cookie `bb_lang`，
  下次访问、以及从官网跳到论坛 / 皮肤站时都会保持同一个语言（只对 `mcblockbox.top`、`blockbox.cc.cd` 生效）。
- **分享固定语言**：在任意页面 URL 后加 `?lang=`，取值 `zh-CN` / `zh-TW` / `en` / `es` / `ja` / `ru`，
  例如 `https://blockbox.cc.cd/download.html?lang=en`。
- **覆盖范围**：首页、下载页、更新日志页、网站地图、可信下载校验、`docs.html` 迁移提示、
  方块图书馆（含四卷正文、目录、首页与页脚）、论坛与开发者平台（`forum/web/dev/`）、
  皮肤站（首页、皮肤库、我的衣柜、关于、玩家主页、皮肤详情、管理页）。导航、按钮、表单提示、
  下载页的「已识别你的系统」提示、重要公告弹窗、更新日志页的版本标签与分区标题都会跟着切换。
- **不翻译的内容**：更新日志各版本的正文（发布时写下的历史记录）、用户发布的帖子 / 评论 / 简介 / 皮肤名、
  后台发布的历史公告正文，以及 `<code>` / `<pre>` 里的代码、命令、路径、文件名、URL。
- **图书馆额外字典**：图书馆页面在 `<head>` 里给运行时加 `data-i18n-extra="library"`，
  运行时会再加载 `assets/i18n/library-<code>.js` 并合并进主字典；这样四卷文档的译文不会拖慢官网首页，
  图书馆也能覆盖少量导航短标签（例如把「开放平台 API」在导航里缩成「Platform API」）。
- **工作原理**：`assets/i18n.js` 在 `<head>` 里按顺序同步插入当前语言的字典（简体中文不加载任何文件），
  页面无需 `data-i18n` 标记——脚本按「元素整句 innerHTML」和「纯文本节点」两种粒度查表替换，
  也支持 `{n}` 数字占位和 `{s}` 模板占位；`MutationObserver` 会补翻脚本动态插入的文字
  （系统识别结果、AI 对话演示、皮肤站顶栏与弹窗等）。
- **翻译范围**：`<title>`、`<meta name="description">`、`aria-label` / `title` / `alt` / `placeholder`、
  正文与按钮；`<code>`、`<pre>` 里的代码与命令保持原样。
- **改文案**：改中文原文后，需要同步更新 `assets/i18n/*.js` 里对应的键（键就是中文原文）；
  图书馆长文改稿后没有对应译文的新句子会回退显示中文，补一条译文即可。
- **加语言**：在官网 `assets/i18n.js`、论坛 `forum/web/assets/i18n.js`、皮肤站 `skinsite/web/assets/i18n.js`
  的 `LANGS` 数组里各加一项，再放对应目录下的 `<code>.js`（图书馆还要放 `assets/i18n/library-<code>.js`）。
- **站内搜索**：图书馆的搜索索引仍按中文原文生成，外文界面下搜索框、结果标题会跟着界面语言显示，
  但检索关键词仍以中文原文为主；四卷正文本身已完整翻译。

## 公告文件（客户端首页公告栏）

`announcement.json` 是启动器首页公告栏的数据源，客户端会请求
`https://mcblockbox.top/announcement.json`（约 10 分钟内只取一次），
拿到后缓存到本地，断网时继续显示上一次的内容。

**一条公告 = 一段文字 + 一个可选的跳转链接**，多条公告在首页会分页轮播（鼠标移上去暂停，可点左右箭头切换）。

> 日常发布不用再手改这个文件：登录论坛管理后台 →「首页公告」，填好文字和链接点「一键发布」即可，
> 发错了也能在列表里直接删掉。以后台数据库为准，发布后会自动写回服务器上的 `announcement.json`；
> 部署时会先同步仓库里的这份、重启论坛后再恢复成后台的最新内容（仓库里的用于首次初始化）。
> 服务器上的写权限配置见论坛目录的 `docs/部署.md`。
>
> 需要手工兜底时，修改后直接上传覆盖同名文件也可以，格式如下：

```json
{
  "version": 1,
  "updated": "2026-10-25",
  "announcements": [
    {
      "text": "公告正文，一行显示，太长客户端会自动省略成「…」",
      "link": "https://blockbox.cc.cd/download.html",
      "date": "2026-10-25"
    },
    { "text": "这条没有链接，点击不会有反应" }
  ]
}
```

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `text` | 是 | 公告文字；空文字的条目会被忽略 |
| `link` | 否 | 点击跳转地址，只支持 `http` / `https`，也可写 `/download.html` 这样的站内相对路径；不写则不可点击 |
| `date` | 否 | 发布日期，仅作记录，界面不单独显示 |
| `id` | 否 | 稳定标识，不写时由文字 + 链接自动生成 |
| `enabled` | 否 | 写 `false` 可临时下线这条公告，不必删除 |

- 数组顺序就是首页展示顺序，想把哪条排第一就放到最前面。
- 最多展示 20 条，超出部分客户端不读取。
- 也可以只写一个纯字符串数组 `["第一句公告", "第二句公告"]`（都没有链接）。
- 公告全部删掉（`"announcements": []`）时，首页公告栏会整条隐藏。

### 重要公告（官网与论坛打开时弹窗）

同一个文件里还可以带一条 `important` 字段：管理后台 →「启动重要公告」填标题和 Markdown 正文后发布。
它除了在启动器启动时弹窗，官网首页、下载页、更新日志页、文档页打开时也会弹一次
（`assets/important-notice.js`），论坛每个页面同样会弹（读论坛的公开接口）。

```json
{
  "version": 1,
  "updated": "2026-11-08",
  "announcements": [],
  "important": {
    "title": "维护通知：今晚 22:00 停机升级",
    "content": "## 维护时间\n- 今晚 **22:00 – 23:30** 停机升级",
    "link": "https://mcblockbox.top/download.html",
    "date": "2026-11-08"
  }
}
```

- `title` / `content` 必填（标题不写时显示「重要公告」），正文支持 Markdown，`link` 可选。
- 同一时间只生效一条：后台发布新的会顶替旧的，下线或删除后文件里就不再出现 `important`，弹窗随之消失。
- 关掉弹窗后浏览器按公告 `id` 记住，同一条不再打扰；后台换新公告会重新弹。

## 许可

本仓库的页面、样式与脚本以 [GNU 通用公共许可证第 3 版（GPL-3.0）](LICENSE) 发布，© Juanyun0601。
修改后再分发时，请保留版权声明并以 GPL-3.0 公开源码；页面中提到的第三方库、素材与参考项目仍遵循各自协议。
