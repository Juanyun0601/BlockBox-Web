# 方块盒子接入 Cloudflare 说明书

> 适用范围：`mcblockbox.top` 官网（静态站）、`forum.mcblockbox.top` 论坛、`skin.mcblockbox.top` 皮肤站、`cdn.mcblockbox.top` 公开资源。
>
> 目标：**隐藏源站 IP、抵挡 DDoS / CC、在边缘补一层 WAF 与限流、缓存静态资源**，同时不破坏启动器登录、扫码登录、OAuth、人机验证、上传下载和搜索引擎收录。
>
> 开始前请先按 [`部署.md`](部署.md) 把官网、论坛、皮肤站正常跑起来，并确认手里有华为云控制台的 VNC 入口（改防火墙时防止把自己关在门外）。

---

## 0. 一页看懂

### 0.1 接入前后

```
接入前：用户/攻击者 ──直接──> 源站（202.181.26.188:80/443）
接入后：用户/攻击者 ──> Cloudflare 边缘（抗 DDoS、WAF、限流、缓存）
                              └──只信任 Cloudflare 的源站（80/443 仅放行 Cloudflare 网段）
```

### 0.2 必须做的 6 件事

| 顺序 | 做什么 | 不做会怎样 |
| --- | --- | --- |
| 1 | 所有公开子域都开**橙云代理**（Proxied） | 源站 IP 照样暴露，攻击者可以绕过 Cloudflare |
| 2 | SSL/TLS 选 **Full (strict)** | 选 Flexible 会重定向循环 / 明文回源；选 Full 不校验证书有被中间人风险 |
| 3 | 源站 80/443 **只放行 Cloudflare IP** | 知道源站 IP 的人可以直接攻击服务器，Cloudflare 等于白接 |
| 4 | Nginx 配好 **真实 IP 还原**（`set_real_ip_from` + `CF-Connecting-IP`） | 全站用户被当成同一个 Cloudflare IP：限流误伤所有人、日志和封禁全失效 |
| 5 | 给 `/api/auth/*` 配一条**边缘限流** | 登录接口直接暴露在公网，撞库压力全打在源站 |
| 6 | **不要随手开 Bot Fight Mode / 正在攻击模式** | 启动器和 API 客户端会被 challenge，表现为登录失败、接口 403 |

### 0.3 三个最大兼容性坑

1. **上传超过 100 MB 会 413**：Cloudflare 免费 / Pro 的请求体上限约 100 MB（Business 约 200 MB，企业版更高，以控制台为准）。本站的资源包和后台安装包上限是 300 MB，走代理后的大文件上传要改成 R2 分片直传，或另行规划（见 §8）。
2. **Bot Fight Mode 不能按路径跳过**：免费版 Bot Fight Mode 是域名级开关，WAF 自定义规则也跳过不了，可能 challenge 启动器与 API 流量（见 §7.3）。
3. **不要叠两层 CDN**：现在 `cdn.mcblockbox.top` 指向 yuncname。建议统一到 Cloudflare，或者把 `cdn` 子域也接入 Cloudflare 并收起源站白名单，否则它会成为暴露源站的后门（见 §1.3）。

---

## 1. 当前站点结构与接入方案

### 1.1 域名 / 服务一览

| 域名 | 提供什么 | 源站进程 | 备注 |
| --- | --- | --- | --- |
| `mcblockbox.top`、`www.mcblockbox.top` | 官网静态站、方块图书馆 | Nginx 直接读 `/var/www/blockbox` | 配置文件 `forum/deploy/nginx-main-site.conf` |
| `forum.mcblockbox.top` | 论坛页面 + API | Node `127.0.0.1:3210`（`blockbox-forum`） | 配置文件 `forum/deploy/nginx-forum.conf` |
| `skin.mcblockbox.top` | 皮肤站 | Node `127.0.0.1:3211`（`blockbox-skinsite`） | 配置文件 `skinsite/deploy/nginx-skinsite.conf` |
| `cdn.mcblockbox.top` | 公开资源（`/assets/`、`/uploads/`、封面/全景图） | 目前是 yuncname CDN 回源 | 配置文件 `forum/deploy/cdn-mcblockbox.conf`，由 `开启CDN.sh` 生成 |
| SSH 部署入口 | GitHub Actions 部署、人工运维 | 22 替代端口（见 `部署.md`） | **Cloudflare 不管 SSH**，用安全组限来源或走 Zero Trust |

### 1.2 推荐拓扑（方案 A：全部走 Cloudflare）

```
浏览器 / 启动器
   │  DNS 全部橙云
   ▼
Cloudflare（DDoS、WAF、限流、缓存、TLS 终止）
   │  Full (strict)，源站只信任 Cloudflare IP
   ▼
源站 Nginx（真实 IP 还原）
   ├─ 静态官网 /var/www/blockbox
   ├─ 论坛 → 127.0.0.1:3210
   └─ 皮肤站 → 127.0.0.1:3211
```

- `cdn.mcblockbox.top` 改为 A 记录指向源站、开橙云，由 Cloudflare 缓存 `/assets/`、`/uploads/`、`/textures/`。
- yuncname 回源配置可以保留作应急，但不再作为 DNS 的默认路径。
- 论坛 `.env` 的 `CDN_BASE=https://cdn.mcblockbox.top` 不用改（只是回源方从 yuncname 变成了 Cloudflare）。

### 1.3 备选拓扑（方案 B：保留 yuncname 做静态资源 CDN）

如果暂时离不开 yuncname 的流量包：

- 主域、`forum`、`skin` 走 Cloudflare；`cdn` 仍指向 yuncname。
- 源站防火墙要同时放行 **Cloudflare IP 段 + yuncname 回源 IP**。
- 必须清楚：**`cdn` 这条链路仍会暴露源站 IP**，攻击者完全可以绕过 Cloudflare 直接打服务；Cloudflare 的保护会打折。

> 除非有明确的流量成本原因，否则选方案 A。

---

## 2. 接入前准备

- [ ] 一个 Cloudflare 账号，并开启两步验证（2FA）。
- [ ] 域名注册商账号（需要把 NS 改成 Cloudflare 给的两个域名服务器）。
- [ ] 源站服务器的 VNC / 控制台入口（华为云），以及当前 SSH 连接正常。
- [ ] 把当前 DNS 记录完整截图 / 导出，方便回滚。
- [ ] 记录所有需要保留的验证记录：`TXT` 验证、`BingSiteAuth.xml` 所在主站、`ByteDanceVerify.html`、IndexNow 密钥文件（这些是文件或 TXT，与代理无关，别误删）。
- [ ] 选一个访问低峰时段操作，涉及 DNS 生效和一次 Nginx 重载。

---

## 3. 第一步：域名接入与 DNS 解析

### 3.1 添加站点

1. 登录 Cloudflare 控制台 → **添加站点（Add a site）** → 输入 `mcblockbox.top`。
2. 套餐选 **Free** 即可开始，后续按需升级。
3. Cloudflare 会扫描现有 DNS 记录，先核对，不要直接确认，按下面的表逐条检查。

### 3.2 DNS 记录

| 类型 | 名称 | 内容 | 代理状态 | 说明 |
| --- | --- | --- | --- | --- |
| A | `@`（`mcblockbox.top`） | 源站 IPv4 | **已代理（橙云）** | 官网 |
| A | `www` | 源站 IPv4 | **已代理** | 或 CNAME 到 `mcblockbox.top`，同样开橙云；Nginx 会 301 到主域 |
| A | `forum` | 源站 IPv4 | **已代理** | 论坛 |
| A | `skin` | 源站 IPv4 | **已代理** | 皮肤站 |
| A | `cdn` | 源站 IPv4 | **已代理** | 方案 A；方案 B 保留原有 CNAME，代理状态按原样 |
| TXT | 各种验证记录 | 原内容 | 不适用（按 TXT 原样解析） | 保持不动 |
| MX / 其他 | —— | —— | 仅 DNS | 保持不动 |

注意事项：

- **迁移前不要删旧记录**：先添加 Cloudflare 分配的 NS，在注册商处替换 NS，确认解析正常并稳定一天后再清理旧 DNS 服务商里的记录。
- **橙色云 = 代理**：DNS 解析结果会指向 Cloudflare 的任播 IP，不再是源站 IP。
- **灰云 = 仅 DNS**：直接返回源站 IP，等于没用 Cloudflare 防护。
- 主域、`www`、`forum`、`skin`、`cdn` 在代理状态下共用 Cloudflare 的同一套边缘证书（Universal SSL），首次启用通常几分钟内签发。
- `robots.txt`、`sitemap.xml`、`latest.json`、`announcement.json` 都是源站文件，不需要额外处理；只是确认缓存规则不要缓存后两个（见 §6）。

### 3.3 改 NS 并验证

在域名注册商把 NS 改成 Cloudflare 控制台给出的两个（形如 `xxx.ns.cloudflare.com`），等待生效：

```bash
dig +short NS mcblockbox.top
# 应返回两个 *.ns.cloudflare.com

dig +short mcblockbox.top
# 应返回 Cloudflare 的 IP（104.x / 172.x / 162.x 等），而不是源站 IP

curl -sI https://mcblockbox.top/ | head -n 15
# 应能看到 server: cloudflare 和 cf-ray 响应头
```

> 如果迁移后打不开站点，先在 Cloudflare DNS 把对应记录切成**仅 DNS（灰云）**确认源站本身正常（同时确认 SSL 模式），再排查代理问题。

---

## 4. 第二步：SSL / TLS 配置

### 4.1 加密模式

Cloudflare 控制台 → **SSL/TLS → 概述（Overview）** → 选择 **完全（严格） / Full (strict)**。

- 源站已经有 Let's Encrypt 证书，可以直接用 Full (strict)。
- **不要选 Flexible**：Cloudflare 到源站走 HTTP，而源站 Nginx 又把 HTTP 301 到 HTTPS，会形成重定向循环；同时回源流量不加密。
- **不要长期用 Full（非严格）**：不校验源站证书，有中间人风险。

### 4.2 源站证书：两种做法

#### 做法 1（推荐）：Cloudflare Origin Certificate（源站证书）

在 Cloudflare → **SSL/TLS → 源站服务器（Origin Server）→ 创建证书**：

- 主机名填：`mcblockbox.top, *.mcblockbox.top`（一行一个或逗号分隔；必须同时包含主域和通配符，通配符不覆盖主域）。
- 有效期选 15 年。
- 复制生成的 **Certificate** 和 **Private Key** 到服务器：

```bash
sudo mkdir -p /etc/ssl/cloudflare
sudo nano /etc/ssl/cloudflare/mcblockbox.top.pem   # 粘贴 Certificate 全部内容（含 BEGIN/END）
sudo nano /etc/ssl/cloudflare/mcblockbox.top.key   # 粘贴 Private Key 全部内容
sudo chmod 600 /etc/ssl/cloudflare/mcblockbox.top.key
sudo chmod 644 /etc/ssl/cloudflare/mcblockbox.top.pem
```

把 Nginx 模板里各域名的证书路径改成同一份（主域、论坛、皮肤站、CDN 回源都用这一张通配符证书）：

```nginx
ssl_certificate     /etc/ssl/cloudflare/mcblockbox.top.pem;
ssl_certificate_key /etc/ssl/cloudflare/mcblockbox.top.key;
```

对应文件：

- `forum/deploy/nginx-main-site.conf`
- `forum/deploy/nginx-forum.conf`
- `skinsite/deploy/nginx-skinsite.conf`
- `forum/deploy/cdn-mcblockbox.conf`（以及生成它的 `forum/deploy/开启CDN.sh`）

改完执行 `sudo nginx -t && sudo systemctl reload nginx`。源站证书 15 年有效，记得在日历上设一个到期提醒。

#### 做法 2：继续用 Let's Encrypt

可以继续用现有证书。Cloudflare 代理下 Let's Encrypt 的 HTTP-01 验证会先到 Cloudflare 再到源站，通常没问题；如果续期异常，改用做法 1，或者把验证方式换为 DNS-01。

### 4.3 边缘 TLS 选项

Cloudflare → **SSL/TLS → 边缘证书（Edge Certificates）**：

- **始终使用 HTTPS（Always Use HTTPS）**：开。
- **最低 TLS 版本**：TLS 1.2。
- **TLS 1.3**：开。
- **HTTP/3（QUIC）**：开（Network 页面，若单独列出）。
- **自动 HTTPS 重写（Automatic HTTPS Rewrites）**：可选开。
- **HSTS**：源站 Nginx 已经下发 `Strict-Transport-Security`。在 Cloudflare 再开一份时保持 max-age 一致即可，不要一边 6 个月一边 1 年；确认所有子域都能 HTTPS 再考虑 `includeSubDomains`，不要急着上 preload。
- **机会性加密（Opportunistic Encryption）**：可不开。

### 4.4 可选：Authenticated Origin Pulls（源站双向认证）

开启后，Cloudflare 回源时携带客户端证书，源站校验通过才响应。配合源站防火墙白名单一起用，属于额外一层保险。配置方法见 Cloudflare 官方文档（§13），开启前先在测试域名验证，避免把整站弄成 526。

---

## 5. 第三步：源站保护与真实 IP 还原（最关键）

### 5.1 防火墙只放行 Cloudflare

Cloudflare 官方 IP 段（会不定期更新，**不要手抄一次用到底**）：

- IPv4：<https://www.cloudflare.com/ips-v4/>
- IPv6：<https://www.cloudflare.com/ips-v6/>

在 **华为云安全组** 和/或 **服务器本机防火墙** 上设置入站规则：

- TCP 80、443：**只允许 Cloudflare 的 IPv4 / IPv6 网段**，删除原来对 `0.0.0.0/0`、`::/0` 的放行。
- SSH 管理端口（部署与人工运维用）：只允许可信来源；至少保持仅密钥登录，不要因为改防火墙把自己的 SSH 也锁死。
- 保留 VNC / 控制台入口。
- 方案 B（保留 yuncname）还要放行 yuncname 的回源 IP。
- 如果安全组规则条数有限制：可以只在安全组放开少量临时来源，把真正的大名单放在服务器本机防火墙（`ufw` / `firewalld` / `nftables`），或考虑 Cloudflare Tunnel（§7.5）。

> 顺序建议：**先配好真实 IP 与 Nginx，确认站点通过 Cloudflare 正常访问，再收紧防火墙**。防火墙一旦只放行 Cloudflare，直连源站 IP 的测试会超时，这是预期行为。

### 5.2 自动生成 Nginx 真实 IP 配置

在服务器上创建 `/usr/local/sbin/update-cloudflare-ips.sh`：

```bash
#!/usr/bin/env bash
# 同步 Cloudflare 官方 IP 段到 Nginx 的 real_ip 配置。
# 用法：sudo bash /usr/local/sbin/update-cloudflare-ips.sh
set -euo pipefail

TARGET="/etc/nginx/conf.d/cloudflare-real-ip.conf"
TMP="$(mktemp)"
trap 'rm -f "$TMP"' EXIT

{
  echo "# 由 update-cloudflare-ips.sh 自动生成，不要手改"
  echo "# 来源：https://www.cloudflare.com/ips-v4/ 与 /ips-v6/"
  curl -fsSL --max-time 20 https://www.cloudflare.com/ips-v4/ | sed '/^\s*$/d' | while read -r cidr; do
    echo "set_real_ip_from ${cidr};"
  done
  curl -fsSL --max-time 20 https://www.cloudflare.com/ips-v6/ | sed '/^\s*$/d' | while read -r cidr; do
    echo "set_real_ip_from ${cidr};"
  done
  echo "real_ip_header CF-Connecting-IP;"
  echo "real_ip_recursive on;"
} > "$TMP"

# 至少要有两条记录、且两种协议都在，防止半截结果把配置写坏
if [ "$(grep -c '^set_real_ip_from ' "$TMP")" -lt 10 ] || ! grep -q '^set_real_ip_from .*:' "$TMP"; then
  echo "Cloudflare IP 列表下载不完整，已放弃更新" >&2
  exit 1
fi

install -m 644 "$TMP" "$TARGET"
nginx -t
systemctl reload nginx
echo "已更新 $(grep -c '^set_real_ip_from ' "$TARGET") 条 Cloudflare 网段"
```

执行并加入定时任务（每周一次即可）：

```bash
sudo chmod +x /usr/local/sbin/update-cloudflare-ips.sh
sudo bash /usr/local/sbin/update-cloudflare-ips.sh

# 每周一凌晨 4:10 自动同步
( sudo crontab -l 2>/dev/null; echo "10 4 * * 1 /usr/local/sbin/update-cloudflare-ips.sh >> /var/log/cloudflare-ips.log 2>&1" ) | sudo crontab -
```

说明：

- `/etc/nginx/conf.d/*.conf` 通常已被 `nginx.conf` 的 `http {}` 包含，上述 `set_real_ip_from` 指令在 http 上下文生效。若你的 Nginx 没有自动包含，需要在 `http {}` 里手动 `include /etc/nginx/conf.d/cloudflare-real-ip.conf;`。
- 论坛 / 皮肤站模板里也留有 `set_real_ip_from` + `real_ip_header CF-Connecting-IP;` 的注释示例，二者作用相同，**保留一处即可**；用自动生成文件时把模板里的注释示例保持注释状态，避免重复。
- `nginx -t` 失败时脚本会退出、不会重载旧配置；确认 `cloudflare-real-ip.conf` 内容后再 `systemctl reload nginx`。

### 5.3 应用配置检查

论坛（`/opt/blockbox-forum/.env`）和皮肤站（`/opt/blockbox-skinsite/.env`）确认：

| 变量 | 值 | 说明 |
| --- | --- | --- |
| `PUBLIC_ORIGIN` | `https://forum.mcblockbox.top` / `https://skin.mcblockbox.top` | 对外地址，不要写成源站 IP |
| `TRUST_PROXY` | `1` | 让应用取 Nginx 传进来的真实客户端 IP |
| `SECURE_COOKIE` | `1`（或留空，`PUBLIC_ORIGIN` 是 https 时会自动开） | 登录 Cookie 仅 HTTPS 发送 |
| `COOKIE_DOMAIN` | `.mcblockbox.top` | 需要论坛/皮肤站互通登录时保持原值 |
| `CDN_BASE` | `https://cdn.mcblockbox.top` | 方案 A 保持不变 |

应用里按 IP 的限流（登录、注册、上传、找回密码等）依赖 `X-Real-IP`。更新后的 Nginx 模板在 server 级统一写了：

```nginx
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
```

经过上一步的 `real_ip` 模块后，`$remote_addr` 就是 Cloudflare 还原出来的真实玩家 IP，Nginx 再把它写进 `X-Real-IP` 给应用。

> 安全前提：**只有源站防火墙放行了 Cloudflare 网段，`CF-Connecting-IP` 才可信**。如果源站还能被公网直连，攻击者可以自己伪造这个头；所以 §5.1 不能省。

### 5.4 验证真实 IP

```bash
# 在源站另开一个窗口盯 Nginx 访问日志
sudo tail -f /var/log/nginx/access.log
```

用手机（或另一条网络）访问 `https://forum.mcblockbox.top/`，看日志里 `$remote_addr` 是不是你的公网 IP，而不是 `172.x` / `104.x` 的 Cloudflare 节点 IP。若还是 Cloudflare IP：

1. 确认 `cloudflare-real-ip.conf` 已被 Nginx 加载，且 `real_ip_header` 拼写正确（`CF-Connecting-IP`，大小写不敏感）。
2. 确认在 `nginx -t` 后确实 reload 过。
3. 用 `curl -sI` 看请求是否真的经过 Cloudflare（`server: cloudflare`）。

再测试应用内限流是否区分用户：用两台不同网络的设备连续触发某接口的限流，确认不是一台被限后另一台也立刻被限（按 IP 的桶不应把所有人算成一个）。

---

## 6. 第四步：缓存规则

### 6.1 原则

- **动态与登录相关一律不缓存**：`/api/`、`/oauth/`、`/verify.html`、`/admin*.html`、`/qrlogin.html` 等。
- **静态资源可以缓存**：`/assets/`、`/textures/`、`/uploads/` 下的图片，以及官网的 css / js / 图片 / 字体。
- **发版后要立刻生效的文件不要缓存**：`/latest.json`、`/announcement.json`。
- 不要开 **Rocket Loader**、**Auto Minify**、**Web Analytics** 这类会向页面注入或改写脚本的功能：本站页面已经启用了强制 CSP（内联脚本走 nonce），注入的脚本容易触发 CSP 报错或破坏页面逻辑。

### 6.2 建议的缓存规则（Caching → Cache Rules）

界面是英文时字段名为示例，中文控制台按对应项填写即可。

| 规则 | 匹配（表达式） | 动作 |
| --- | --- | --- |
| 静态资源缓存 | `(http.request.uri.path starts_with "/assets/")` 或 `http.request.uri.path starts_with "/textures/"` | 符合缓存资格；Edge TTL 使用源站缓存头 / 1 个月；Browser TTL 使用源站缓存头（Respect origin） |
| 上传的图片缓存 | `(http.request.uri.path starts_with "/uploads/")` 且后缀是 png/jpg/jpeg/gif/webp | 同上（`/uploads/` 下其它附件默认不额外强缓存；它们的源站头本来就是附件下载） |
| 论坛 API 不缓存 | `(http.request.uri.path starts_with "/api/")` 或 `http.request.uri.path starts_with "/oauth/"` | 绕过缓存（Bypass cache） |
| 官网页面不缓存 | 主机是 `mcblockbox.top` 且路径以 `.html` 结尾或为 `/` | 不走缓存（源站已经发了 `no-cache`） |
| 版本 / 公告文件不缓存 | `http.request.uri.path in {"/latest.json" "/announcement.json"}` | 绕过缓存 |

说明：

- 源站已经给 `/assets/`、`/uploads/`、`/textures/` 下发 `Cache-Control: public, max-age=2592000, immutable`，Cloudflare 默认就会缓存这些常见静态后缀；上面的规则只是把边界写清楚。
- `/verify.html` 与 `verify` 跳转：默认 HTML 不走缓存，无需额外处理；**不要**把整站设置成 Cache Everything。
- **安装包 `/releases/files/...`**：链接里带 `?t=` 一次性令牌和人工验证，属于「动态校验后下载」。默认不要给它设置强缓存，也不要在 Cache Rule 里忽略查询字符串（Ignore query string），否则可能把校验绕过或缓存住旧文件。大文件下载走 Cloudflare 代理本身就能抗刷量和隐藏源站。
- 皮肤站 `/textures/` 返回的是 PNG，并且带长期缓存头，可直接缓存。
- `cdn.mcblockbox.top` 与 `mcblockbox.top` 同属一个 zone（`mcblockbox.top`），只是主机名不同；上面的路径规则对两者都生效。

### 6.3 验证缓存

```bash
# 第一次 MISS，第二次 HIT
curl -sI https://cdn.mcblockbox.top/assets/forum.css | grep -i 'cf-cache-status'
curl -sI https://cdn.mcblockbox.top/assets/forum.css | grep -i 'cf-cache-status'

# API 应显示 BYPASS / DYNAMIC，且永远不是 HIT
curl -sI https://forum.mcblockbox.top/api/health | grep -i 'cf-cache-status'
```

如果静态资源一直 `MISS`，检查：路径是否命中规则、源站 `Cache-Control` 是否为 `private`/`no-store`、请求是否带了让 Cloudflare 不缓存的 Cookie（论坛图片一般不带敏感 Cookie，正常）。

---

## 7. 第五步：WAF、限流与机器人防护

### 7.1 免费版就能做的

#### (1) Free Managed Ruleset

Cloudflare → **Security → WAF → Managed rules**，部署 **Cloudflare Free Managed Ruleset**（所有套餐可用，主要拦高风险 / 被广泛利用的漏洞）。

- 刚开始先观察日志，确认没有误杀正常发帖、登录、上传请求，再按需调整。
- 完整的 **Cloudflare Managed Ruleset** 与 **OWASP Core Ruleset** 需要 Pro 及以上；免费版只有 Free Managed Ruleset。

#### (2) 限流规则（免费版 1 条）

免费版限流规则只支持 **Path / Verified Bot** 字段，统计周期最长 10 秒，规则数 1 条。建议这一条留给最需要保护的登录 / 注册路径：

- 匹配表达式：`(http.request.uri.path in {"/api/auth/login" "/api/auth/register" "/api/auth/register/code" "/api/auth/recover/code" "/api/auth/recover/reset"})`
- 限流条件：同一 IP，每 10 秒超过 **10 次**（可按实际误报情况调整，比如 20 次）
- 动作：**阻止（Block）**，持续时间 10 秒
- 注意：这是按 IP，校园网 / 公司网出口共享 IP 时可能偶尔被短时拦截 10 秒；不要把「按 IP 的限流」误当成账号封禁。

站内本身已经有更细的登录限流（登录失败按 IP + 账号、每 15 分钟窗口等），Cloudflare 这层是在请求到达 Node 之前先挡掉高频刷量，两者叠加不冲突。

#### (3) 自定义规则（Custom Rules）

可以直接拦掉无意义的扫描，省源站资源，例如：

- 路径包含 `/.env`、`/.git`、`wp-admin`、`wp-login.php`、`xmlrpc.php`、`/.aws` → **阻止**
- 路径匹配 `\.(md|mjs|sh|bat|conf|sql|env|bak|old|log|swp)$` → **阻止**
- 路径以 `/tools/` 开头 → **阻止**

这些与源站 Nginx 的拦截是重复的，但放在边缘能减少回源，也避免源站漏配。

### 7.2 Pro 及以上可以增加的

- 部署 **Cloudflare Managed Ruleset** 和 **OWASP Core Ruleset**（建议先用较低的 Paranoia Level + 观察 / 记录日志，确认无正常业务被误伤后再收紧动作）。
- 更多限流规则与字段：例如对 `/api/upload/`、上传皮肤 `/api/textures`、`/api/search`、`/api/threads` POST 单独限流。
- **Super Bot Fight Mode**（可用 Skip 规则排除 API 路径，见 7.3）。

### 7.3 启动器与 Bot 防护（必读）

本站的方块盒子启动器、手机端以及第三方 OAuth 客户端都会直接调 API，很多请求不带浏览器特征，也不能执行 JS challenge。

**不要开启免费版 Bot Fight Mode**：

- 它是域名级行为，可能 challenge「API / 移动应用」流量；
- **WAF 自定义规则和 Page Rules 都跳过不了 Bot Fight Mode**（官方文档明确说明），只能整个关掉；
- 开启后典型现象：启动器登录 / 检查更新 / 扫码登录 / 回调接口报 403 或被要求人机验证，浏览器也能用但启动器不能用。

如果需要 Bot 防护（Pro 及以上用 Super Bot Fight Mode），配置 Skip 规则放行这些路径，且**只跳过机器人 challenge / 安全级别，不要跳过限流**：

```
/api/app/
/api/auth/oauth/
/api/auth/qr/
/api/dev/v1/
/api/dev/oauth/
/api/player-stats/
/api/human/
/releases/files/
/uploads/
```

同时检查 Cloudflare 的 **Browser Integrity Check / Security Level**：安全级别默认 Medium 一般没问题，但如果你开了较高的安全级别或 BIC 导致启动器被拦，也要按同样思路放行 API 路径。

**正在攻击模式（I'm Under Attack Mode）** 是最后手段：开启后会向所有访问者下发挑战，启动器 / API 客户端大概率不可用。开启前评估清楚，或仅在浏览器域名上使用；攻击结束后及时关闭。

### 7.4 人机验证的关系

站内原有的滑块人机验证（`/verify.html`）继续保留。Cloudflare 的 Turnstile 可以在以后替换 / 叠加到浏览器页面，但它需要服务端调用 `siteverify`，并且启动器端无法弹 Turnstile：要改就先设计好「启动器继续走原有 `X-Human-Token`，浏览器走 Turnstile」的双路径。**不要**现在直接把验证页换成 Turnstile。

### 7.5 可选：Cloudflare Tunnel 与 Access（管理后台 / SSH）

如果不想在公网开放 80/443 入站（连源站 IP 都完全隐藏）：

- 在源站安装 `cloudflared`，创建 Tunnel，把 `mcblockbox.top`、`forum`、`skin`、`cdn` 的 Public Hostname 指到源站 Nginx 或本地端口；DNS 由 Tunnel 自动创建且必须为代理状态。
- 之后源站安全组可以关闭 80/443 入站；SSH 也可以经 Tunnel + Cloudflare Access 访问，不用把 22/3220 暴露给公网。
- 前提：方案 B 里 yuncname 回源依赖 80/443 的，要一并迁移走；Tunnel 的部署和排错见官方文档。

**Access 保护管理后台** 可选：用 Cloudflare Access 给 `/admin*.html`、`/api/admin/` 加一层邮箱 / 一次性验证码登录。但它也会拦来自脚本或管理工具的请求，需要为管理工具配置 Service Token，且要确认管理后台的桌面端 / 脚本能带上对应 Cookie 或 Token 后再启用。

---

## 8. 第六步：大文件上传（>100 MB）

### 8.1 限制是什么

Cloudflare 代理会限制单个请求体大小：免费 / Pro 大致 **100 MB**（Business 约 200 MB，企业版默认约 500 MB，可在 dashboard / 支持确认）。超过会被 Cloudflare 直接返回 **413**，请求到不了源站。

### 8.2 本站受影响的上传

| 接口 | 上限配置（`.env`） | 走 Cloudflare 后 |
| --- | --- | --- |
| `POST /api/upload` 图片 | `MAX_IMAGE_BYTES` 5 MB | 不受影响 |
| `POST /api/me/avatar` 头像 | `MAX_AVATAR_BYTES` 512 KB | 不受影响 |
| `POST /api/me/cover` 封面 | `MAX_COVER_BYTES` 3 MB | 不受影响 |
| `POST /api/upload/plugin` 插件包 | `MAX_PLUGIN_BYTES` 20 MB | 不受影响 |
| `POST /api/upload/schematic` 投影 | `MAX_SCHEMATIC_BYTES` 50 MB | 不受影响 |
| `POST /api/upload/file` 资料附件 | `MAX_FILE_BYTES` 50 MB | 不受影响 |
| `POST /api/upload/chat` / `log` | 5 MB | 不受影响 |
| `POST /api/upload/resource` 资源包 | `MAX_RESOURCE_BYTES` 300 MB | **>100 MB 会 413** |
| `POST /api/admin/releases/...` 后台安装包 | `MAX_RELEASE_FILE_BYTES` 300 MB | **>100 MB 会 413** |

Nginx 模板里的 `client_max_body_size 320m` 只约束 Nginx，管不到 Cloudflare 边缘的 100 MB 限制。

### 8.3 三种处理方案

| 方案 | 做法 | 优点 | 代价 |
| --- | --- | --- | --- |
| A. R2 分片直传（推荐长期） | 论坛签发一次性上传凭据（Worker / 后端生成 R2 presigned 或带 token 的直传地址），浏览器 / 启动器把大文件分片直传 R2；完成后回调论坛登记 URL | 绕开 Cloudflare 100 MB 请求体限制；安装包/资源包不占源站磁盘和出口带宽 | 需要改上传前后端、扩展启动器上传逻辑、配置 R2 域名与权限 |
| B. 降低上限 | 把 `MAX_RESOURCE_BYTES`、`MAX_RELEASE_FILE_BYTES` 调到 80 MB 以内，>80 MB 的包改用网盘链接 | 立刻可用、不改代码 | 资源包和安装包超 80 MB 就传不了，安装包只能走网盘，体验下降 |
| C. 上传走不经过 Cloudflare 的域名 | 单独开一个未代理的上传域名直连源站 | 改动小、保留 300 MB | 该域名直接暴露源站 IP，等于给防护开缺口，不推荐 |

另外，Cloudflare Free 的 WAF 托管规则只检查请求体前 1 MB，大文件上传本来就不会被深入检查；文件内容安全（类型、魔数、解包校验）仍依赖站内逻辑——上一轮加固已经把这些校验补在服务端。

---

## 9. 第七步：迁移后验收清单

### 9.1 基础与证书

```bash
# 1) 经过 Cloudflare
curl -sI https://mcblockbox.top/ | grep -iE 'server|cf-ray|strict-transport|x-content-type'
curl -sI https://forum.mcblockbox.top/api/health | grep -iE 'server|cf-ray'

# 2) 健康检查
curl -s https://forum.mcblockbox.top/api/health
curl -s https://skin.mcblockbox.top/api/health

# 3) 证书链与 HTTPS 强制跳转
curl -sI http://mcblockbox.top/ | grep -iE '^HTTP|^location'
```

- [ ] `server: cloudflare`、`cf-ray` 存在。
- [ ] HTTP 自动 301 到 HTTPS；没有重定向循环。
- [ ] 源站 IP 直接从公网访问 80/443 超时（防火墙白名单生效）。
- [ ] Nginx `nginx -t` 通过，源站证书有效（Full strict 不报 526）。

### 9.2 站点与业务功能

- [ ] 官网首页、下载页、更新日志、方块图书馆、可信校验页正常。
- [ ] 论坛首页、板块、帖子、搜索、发帖、回复、编辑正常。
- [ ] 论坛人机验证滑块：首次访问被引到 `/verify.html`，通过后正常回跳。
- [ ] 注册（邮箱验证码）、登录、找回密码、修改密码。
- [ ] 扫码登录（电脑二维码 + 手机确认）、第三方登录（OAuth 回调）、统一登录到皮肤站。
- [ ] 皮肤站：皮肤库、我的衣柜、上传皮肤（>1 MB 以内的正常图片）、点赞评论、Yggdrasil 接口。
- [ ] 后台管理：公告发布、版本发布、用户管理、服务器管理（如启用）。
- [ ] 图片上传 / 头像 / 封面正常显示；聊天文件、资料附件点开是下载（带 sandbox 头，和加固说明一致）。
- [ ] 安装包下载：官网直链、启动器检查更新、大文件下载可完成（观察是否被 524 / 超时打断；100 MB 以内的上传正常，超过 100 MB 的按 §8 处理）。
- [ ] **启动器**：登录 / 注册 / 扫码 / 第三方授权 / 反馈一键上传日志 / 检查更新全部验证一遍。
- [ ] 浏览器控制台无 CSP / 混合内容报错；页面脚本、样式、i18n 语言包加载正常。
- [ ] 搜索引擎可抓取：论坛首页 / 板块 / 帖子对百度、Bing 爬虫正常返回 SSR 内容（Cloudflare 默认允许已验证爬虫，不要在自定义规则里拦掉）。

### 9.3 安全与性能

- [ ] Nginx 访问日志显示真实玩家 IP（不是 Cloudflare 节点 IP）。
- [ ] 登录限流按 IP / 账号独立生效；一个网络被限不会影响另一个网络。
- [ ] Cloudflare 限流规则触发后，源站日志不再持续收到对应请求。
- [ ] `cf-cache-status: HIT` 出现在静态资源第二次请求上；`/api/*` 是 `DYNAMIC` / `BYPASS`。
- [ ] Cloudflare 安全事件里没有大量正常玩家 / 启动器请求被 challenge 或拦截。
- [ ] Cloudflare 控制台 DNS 里没有出现灰云（仅 DNS）的公开业务记录（除刻意保留的验证记录）。

---

## 10. 回滚与应急

### 10.1 快速回滚到「直连源站」

> ⚠️ 回滚时注意顺序：如果已经按 §5.1 把 80/443 限制为只允许 Cloudflare IP，**直接把记录切成灰云会导致全站无法访问**（解析到源站 IP 但被防火墙挡）。

1. 先在华为云安全组 / 本机防火墙恢复公网对 80/443 的访问（或临时放行 `0.0.0.0/0`、`::/0`）。
2. 在源站 Nginx 确认证书仍有效（做法 2 的 Let's Encrypt 证书还在；做法 1 的 Origin 证书只被 Cloudflare 信任，浏览器直接访问会报不受信任，需要切回 Let's Encrypt 证书）。
3. 在 Cloudflare DNS 把 `@`、`www`、`forum`、`skin`、`cdn` 全部切为 **仅 DNS（灰云）**，或把注册商 NS 改回原来的解析商。
4. 如开启了其他 Cloudflare 功能（限流、缓存），灰云后它们自然不再生效。
5. 验证：`dig +short mcblockbox.top` 返回源站 IP，`curl -sI https://forum.mcblockbox.top/api/health` 返回 200。

### 10.2 应急场景

| 场景 | 怎么做 |
| --- | --- |
| 启动器突然大面积接口报错 | 先检查 Cloudflare 安全事件里是否有 Bot Fight Mode / Managed Challenge / 自定义规则拦截；关闭 Bot Fight Mode 或加上 Skip 规则 |
| 被刷 / 正在攻击 | 优先用限流规则与 WAF 拦截目标接口；最后才考虑 I'm Under Attack Mode，并接受启动器 / API 可能暂时不可用 |
| 上传突然全 413 | 检查是否上传文件超过 100 MB；小文件也 413 时检查 Cloudflare 规则 / 源站 Nginx `client_max_body_size` |
| 登录后马上掉登录 | 检查 Full (strict)、`SECURE_COOKIE`、`PUBLIC_ORIGIN`、`COOKIE_DOMAIN`、`TRUST_PROXY=1` 是否一致；确认没有在 Cloudflare 开 Flexible |
| 源站证书报错 526 | 源站证书路径 / 有效期 / SNI 不匹配；切回 Let's Encrypt 或重装 Origin 证书并 reload Nginx |
| 所有人都被限流 | 真实 IP 没还原：检查 `cloudflare-real-ip.conf` 是否加载、IP 列表是否过期、应用 `TRUST_PROXY=1` |

---

## 11. 常见问题

**Q1：接了 Cloudflare，是不是就不用管站内安全了？**  
不是。Cloudflare 挡的是流量层面的攻击（DDoS、常见注入扫描、恶意机器人、高频请求）；应用逻辑漏洞、账号接管、权限越权、存储型 XSS 仍然要靠代码本身。上一轮做的强制 CSP、上传文件强制下载 + sandbox、路径校验、站内限流等全部保留。

**Q2：为什么我直接访问源站 IP 打不开了？**  
因为防火墙已经只放行 Cloudflare 网段，这是正确状态。需要维护时用 VNC / 放行自己的临时 IP / Cloudflare Tunnel。

**Q3：Cloudflare 免费版有中国大陆节点吗？**  
没有。免费版流量走境外 / 香港节点，国内玩家的延迟和速度需要实测；如果明显变慢，可以把 `/assets/`、`/uploads/` 这类静态资源继续放在香港的 CDN 上（方案 B），但要接受源站暴露风险并做好防火墙。Cloudflare 中国网络是企业版付费能力。

**Q4：启用了 Cloudflare 后，ACME / Let's Encrypt 续期会不会坏？**  
继续用 Let's Encrypt 时，HTTP-01 请求会经 Cloudflare 到源站，一般正常。若续期失败，改用 Cloudflare Origin Certificate（推荐）或改为 DNS-01 验证。

**Q5：Cloudflare 的 `__cf_bm` 等 Cookie 会影响站内登录吗？**  
不影响。站内 Cookie（`bbf_sid` / `bbs_sid` / `bb_lang`）由源站下发，Cloudflare 默认不缓存带登录态的 HTML/API。

**Q6：WAF 会不会误杀正常发帖？**  
有可能（尤其是长文、代码帖、含 Markdown 符号的帖子）。免费版先只开 Free Managed Ruleset 并观察 Security Events；Pro 版 OWASP 规则先用日志 / 较低等级观察，确认无正常请求被拦再拦。管理员和启动器的接口用 Skip 规则放行，不要放行限流。

**Q7：`cdn.mcblockbox.top` 换成 Cloudflare 后，旧 CDN 回源配置还需要吗？**  
方案 A 切换完成后就不再需要；保留文件和 systemd/cron 配置作回滚备用即可，但不要让 DNS 再指回旧 CDN，否则又暴露源站。

**Q8：能不能用 Cloudflare 免费版替代站内滑块验证？**  
不建议直接替代。Cloudflare 的挑战 / Turnstile 对启动器和 API 客户端不友好，而启动器是本项目的核心入口；现有 `X-Human-Token` 流程两端都适配好了，保留它，Cloudflare 的机器人防护只作为边缘补充。

---

## 12. 功能与套餐对照（摘要）

| 功能 | Free | Pro | 说明 |
| --- | --- | --- | --- |
| DNS 解析、CDN、DDoS 防护、Universal SSL | ✅ | ✅ | 免费版即可隐藏源站、抗 L3/L4 + L7 DDoS |
| Free Managed Ruleset | ✅ | ✅ | 拦截高风险、广泛利用的漏洞 |
| Cloudflare Managed Ruleset + OWASP Core Ruleset | ❌ | ✅ | 需要 Pro 及以上；OWASP 需调参防误杀 |
| 限流规则 | 1 条，Path / Verified Bot 字段，10 秒周期 | 2 条，更多字段 | 免费版这一条建议给登录 / 注册路径 |
| 机器人防护 | Bot Fight Mode（不能按路径跳过，慎开） | Super Bot Fight Mode（支持 Skip 规则） | 启动器 / API 场景务必先测 |
| 页面 / 缓存规则 | ✅ | ✅ | 免费额度够用；以控制台为准 |
| 单个请求体上限 | 约 100 MB | 约 100 MB | 300 MB 安装包 / 资源包需 R2 直传或降上限 |
| 源站证书 | Origin Certificate / Let's Encrypt | 同左 | 15 年有效期 |
| Cloudflare Tunnel / Access / Turnstile / R2 | 有免费额度 | 有免费额度 | 可选进阶能力，按需接入 |

> 套餐内容和额度会调整，以 Cloudflare 控制台与官方文档为准。

---

## 13. 官方参考链接

- Cloudflare IP 段：[IPv4](https://www.cloudflare.com/ips-v4/) / [IPv6](https://www.cloudflare.com/ips-v6/)
- 托管规则可用性与部署：<https://developers.cloudflare.com/waf/managed-rules/>
- 限流规则（字段与各套餐规则数）：<https://developers.cloudflare.com/waf/rate-limiting-rules/>
- 自定义规则：<https://developers.cloudflare.com/waf/custom-rules/>
- Bot Fight Mode 说明（含对 API / 移动端流量的影响）：<https://developers.cloudflare.com/bots/get-started/bot-fight-mode/>
- Super Bot Fight Mode 与 Skip 规则：<https://developers.cloudflare.com/bots/get-started/super-bot-fight-mode/>
- Origin Certificate：<https://developers.cloudflare.com/ssl/origin-configuration/origin-ca/>
- Authenticated Origin Pulls：<https://developers.cloudflare.com/ssl/origin-configuration/authenticated-origin-pull/>
- Cache Rules：<https://developers.cloudflare.com/cache/how-to/cache-rules/>
- Cloudflare Tunnel：<https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/>
- Turnstile：<https://developers.cloudflare.com/turnstile/>
- Cloudflare R2：<https://developers.cloudflare.com/r2/>
