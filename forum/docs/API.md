# 方块盒子论坛 · 接口文档

- 基础地址：本站根路径（例如 `http://127.0.0.1:3210`）
- 除 `/api/health`、`/api/me`、`/api/boards`、`/api/threads*`（GET）、`/api/search`、
  `/api/auth/*`（登录 / 注册相关）外，其余接口都需要登录
- 登录态用 Cookie（`bbf_sid`，HttpOnly）。用脚本调用时把 `set-cookie` 里的值带到后续请求的 `Cookie` 头即可
- 请求体统一 `application/json; charset=utf-8`（上传头像除外，见下）
- 时间字段都是 **Unix 秒**
- 出错时 HTTP 状态码非 2xx，响应体：

```json
{ "error": "用户名或密码不正确", "code": "bad_credentials" }
```

常见状态码：`400` 参数不对 / 业务拒绝，`401` 未登录，`403` 没权限或被禁言，`404` 不存在，
`413` 内容太大，`415` 请求体类型不对，`429` 太频繁。

---

## 认证

### GET /api/auth/register/policy · 注册规矩

返回 `{ "email_required": true, "register_open": true }`。`email_required` 表示注册要不要填邮箱 +
验证码（对应 `.env` 的 `REGISTER_EMAIL_REQUIRED`）。此接口不要求登录，也不经过人机验证。

### POST /api/auth/register/code · 注册前发送邮箱验证码

```json
{ "email": "player@example.com" }
```

给还没注册的邮箱发一封注册验证码（6 位数字，10 分钟内有效），返回
`{ "ok": true, "expires_in": 600 }`。此接口不要求登录，但要先过人机验证；邮箱已被别的账号
注册过返回 `email_taken`。限流：同一 IP 每小时 10 封、同一邮箱每小时 3 封；
没配 SMTP 时返回 `503 mail_disabled`。

### POST /api/auth/register · 注册

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `username` | 是 | 2–20 位，中文 / 字母 / 数字 / 下划线 / 短横线，不能纯数字 |
| `password` | 是 | 6–72 位 |
| `email` | 是 | 一个邮箱只能注册一个账号；`REGISTER_EMAIL_REQUIRED=0` 时是选填 |
| `code` | 是 | 上一步邮件里的 6 位验证码；`REGISTER_EMAIL_REQUIRED=0` 时不用填 |

```json
{ "username": "player", "password": "secret123", "email": "player@example.com", "code": "123456" }
```

验证码校验通过后邮箱直接被标记为已验证（返回的 `user.email_verified` 为 `true`），不需要再走
`/api/me/email/verify`。缺邮箱返回 `email_required`、缺验证码返回 `email_code_required`、
验证码不对 / 过期返回 `email_code_invalid`、邮箱已被注册返回 `email_taken`。

成功返回 `{ "user": {...}, "first_user": true }` 并写入登录 Cookie。
**站点第一个注册的账号自动是管理员。** 限流：同一 IP 每小时 6 次。

### POST /api/auth/recover/code · 找回账号：给绑定邮箱发验证码

```json
{ "email": "player@example.com" }
```

给已绑定该邮箱的账号发一封找回验证码（6 位数字，10 分钟内有效），返回
`{ "ok": true, "expires_in": 600, "username": "player" }`。`username` 用来告诉用户这个
邮箱对应哪个账号，忘了用户名的玩家也能对上号。邮箱没绑账号返回 `email_not_found`、
账号被封禁返回 `banned`。限流：同一 IP 每小时 10 封、同一邮箱每小时 3 封；
没配 SMTP 时返回 `503 mail_disabled`。

### POST /api/auth/recover/reset · 找回账号：重设密码并登录

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `email` | 是 | 注册时绑定的邮箱 |
| `code` | 是 | 上一步邮件里的 6 位验证码 |
| `password` | 是 | 新密码，6–72 位 |

```json
{ "email": "player@example.com", "code": "123456", "password": "newsecret123" }
```

验证码通过后重设密码并**作废该账号所有旧会话**，然后用同一个账号写入新的登录 Cookie，
返回 `{ "user": {...} }`。验证码不对 / 过期返回 `email_code_invalid`。限流：同一 IP 每小时
10 次、同一邮箱每小时 10 次。

### POST /api/auth/login · 登录

```json
{ "username": "admin", "password": "admin123" }
```

返回 `{ "user": {...} }` 并写入 Cookie。同一 IP 15 分钟内 30 次、同一账号 10 次。

### POST /api/auth/logout · 退出

清掉会话与 Cookie，返回 `{ "ok": true }`。

### GET /api/auth/oauth/providers · 可用的第三方登录方式

返回 `{ "providers": [{ "id": "github", "name": "GitHub", "kind": "oauth2", "enabled": true }, …], "enabled": ["github"] }`。
没在 `.env` 配客户端 ID / Secret 的方式 `enabled` 为 `false`，前端据此隐藏按钮。此接口不要求登录。

目前支持 `github`、`littleskin`、`shimu`、`wechat`、`qq`：前三个是标准 OAuth 2.0 服务商，
`wechat` / `qq` 走 QuickAuth（qauth.cn），用 `QAUTH_APP_KEY` + `QAUTH_SECRET` 启用。

### POST /api/auth/oauth/device · 启动器申请第三方登录（设备码）

```json
{ "provider": "github" }
```

返回：

```json
{
  "provider": "github",
  "device_code": "…（只给启动器保存，不要展示）",
  "user_code": "ABCD2345",
  "verification_url": "https://论坛/oauth/start/github?device=ABCD2345",
  "expires_in": 600,
  "interval": 3
}
```

启动器把 `verification_url` 交给系统浏览器打开，然后按 `interval` 轮询下面的状态接口。
`device_code` 等同一次登录凭据，不要把 `user_code` 和它拼在同一段日志里。限流：同一 IP 10 分钟 20 次。

### POST /api/auth/oauth/device/status · 轮询授权结果

```json
{ "device_code": "…" }
```

- 还没授权：`{ "status": "pending", "expires_in": 512 }`
- 授权完成：`{ "status": "authorized", "token": "会话令牌", "user": { … } }`
- 过期 / 失败：`{ "status": "expired" }` 或 `{ "status": "failed", "message": "…" }`

拿到 `token` 后，后续请求用 `Cookie: bbf_sid=<token>` 即可，和网页登录拿到的是同一类会话。
设备码放在请求体里而不是 URL 上，避免被访问日志记下来；手工排查时也支持
`GET /api/auth/oauth/device/status?device_code=…`。

### POST /api/auth/qr/create · 电脑端申请登录二维码

```json
{ "device": "Windows 11 · 方块盒子 beta11" }
```

返回 `{ "ticket": "…", "scan_url": "https://站点/qrlogin.html?t=…", "expires_in": 180 }`。
`ticket` 就是这次登录的凭据（等同设备码），电脑端把它画成二维码；`scan_url` 是二维码里
真正编码的地址，用系统相机扫到会打开一个只做提示的静态页面。限流：同一 IP 10 分钟 20 次。

扫码页对三种扫码人都能用：

- 方块盒子手机端：走 App 内的扫码核验与确认，页面只负责提示；
- 微信 / QQ：页面先引导登录一次（走 `wechat` / `qq` 的第三方登录），登录后再替他确认这台电脑；
  微信内置浏览器里按普通浏览器处理，点「微信登录」走公众号网页授权，当场就能完成；
- 已经登录过的浏览器：进来就能直接点「确认登录」。

登录后的确认仍走下面的 `/api/auth/qr/scan` + `/api/auth/qr/confirm`，服务端按当前 Cookie 里的账号处理。

### POST /api/auth/qr/status · 电脑端轮询扫码结果

```json
{ "ticket": "…" }
```

- 还没人扫：`{ "status": "pending", "expires_in": 172 }`
- 手机已扫待确认：`{ "status": "scanned", "user_name": "扫码人昵称", "expires_in": 165 }`
- 手机确认了：`{ "status": "confirmed", "token": "会话令牌", "user": { … } }`
- 手机取消了：`{ "status": "rejected", "message": "已在手机上取消登录" }`
- 过期 / 不存在：`{ "status": "expired", "message": "…" }`

`token` 和网页、第三方登录拿到的是同一类会话，电脑端存下来即可。票据放请求体里，
别放 URL。限流：同一 IP 每分钟 120 次。

### POST /api/auth/qr/scan · 手机端扫码核验（需登录）

```json
{ "ticket": "…" }
```

返回 `{ "ok": true, "ticket": "…", "device": "电脑设备名", "ip": "发起登录的电脑 IP",
"expires_in": 150, "user": { … } }`，同时把这张码标成「已扫码」，电脑端界面随即变成
「请在手机上确认」。过期 / 已被用过返回 400 `qr_expired`，被别的账号扫过返回 400
`qr_taken`，被封禁返回 403 `banned`。

### POST /api/auth/qr/confirm · 手机端确认 / 取消（需登录）

```json
{ "ticket": "…", "approve": true }
```

`approve` 为 `true` 时给**电脑端**新建一个会话并写进票据，电脑端下次轮询就能拿到
`token`（不会给手机种 Cookie）；为 `false` 时置为 rejected。返回
`{ "ok": true, "status": "confirmed" }` 或 `{ "ok": true, "status": "rejected" }`。

### GET /oauth/start/:provider · 浏览器授权起点

查询参数：

| 参数 | 说明 |
| --- | --- |
| `next` | 授权完成后回跳的站内路径，默认 `/`；只接受以 `/` 开头的站内地址 |
| `device` | 启动器设备码流程的 `user_code`；带上它就表示这次授权结果交给启动器 |
| `bind=1` | 已登录账号主动绑定第三方账号；未登录会先要求登录 |
| `detail` | 仅 `wechat` 有效：临时指定微信调用方式（`miniprogram` / `offiaccount` / `oplatform`），其他值忽略，留空用配置默认值（默认小程序） |

会 302 到 GitHub / LittleSkin 的授权页；`wechat` / `qq` 则 302 到 QuickAuth 的授权页。
微信在**微信内置浏览器**里固定走公众号网页授权（当场授权，不碰小程序）；普通手机浏览器 /
启动器内嵌授权页里优先选公众号授权页（页面上可一键拉起微信），电脑上默认
`detailType=miniprogram`，走小程序扫码。小程序方式要求 QuickAuth 应用主体已认证，没认证时
QuickAuth 只会回一段 JSON 报错、页面出不来二维码，所以跳转前会先探一下这个方式能不能出码，
不能就按 `miniprogram → offiaccount → oplatform → 不指定` 的顺序自动换一个能出码的（缓存 10 分钟）；
手机端优先试 `offiaccount`，出不来再按同一顺序回退。

电脑端 / 启动器那张「微信专用码」（`GET /api/auth/qr/wechat-code`）用同一套规则取码：
优先小程序码（扫完直接进授权小程序），出不来码再自动退到公众号码；请求来自微信内置浏览器时
直接用公众号码。

### GET /oauth/callback/:provider · 服务商回调

服务商回调后由服务端换取 access token、读取用户资料，然后：

1. 这个第三方账号已经绑定过 → 登录对应账号；
2. 发起授权时浏览器已登录、或显式带 `bind=1` → 绑定到当前账号；
3. 服务商返回已验证邮箱，且站内有同邮箱的已验证账号 → 自动绑过去；
4. 以上都没有 → 自动创建新账号（站点关闭注册时返回明确提示）。

QuickAuth（`wechat` / `qq`）没有 access token 这一步：服务端拿回调的 `code` +
`AppKey` + `UserSecretKey` 调 `/authinfo` 直接取资料。它不返回邮箱验证状态，
所以永远不参与「自动合并到已有账号」，只按第 1 / 2 / 4 条走。
第三方账号标识按 `渠道:openId` 存，微信和 QQ 各自独立。

网页流程会种下 `bbf_sid` Cookie 并跳回 `next`；启动器流程会把权限交给启动器并跳到
`/oauth/done.html` 提示「回到启动器」。自动创建的新账号没有密码（`password_set: false`）。

### GET /api/me/oauth · 我的第三方绑定（需登录）

返回 `{ "providers": […], "links": [{ "provider": "github", "name": "GitHub", "display_name": "…", … }] }`。

### DELETE /api/me/oauth/:provider · 解除绑定（需登录）

返回 `{ "ok": true, "links": [...] }`。如果这是账号最后的登录方式（还没设置密码），会返回
`400 last_login_method`，请先在账号设置里设置密码。

### GET /api/me · 当前登录用户

```json
{
  "user": { "id": 1, "username": "admin", "display_name": "admin", "role": "admin", "avatar": "", "cover": "" },
  "unread": 3,
  "friend_unread": 2,
  "site": { "name": "方块盒子论坛", "desc": "…", "register_open": true, "register_email_required": true }
}
```

未登录时 `user` 为 `null`（注意不是 401，方便前端判断），`unread` 为 0。`friend_unread` 是
「未读私信 + 待处理好友申请」合计，给右上角账号菜单里的「好友」角标用。

---

## 个人资料

### PATCH /api/me

`display_name`（≤24 字）、`bio`（≤300 字）、`email`，都可选，传什么改什么。
把 `email` 改成别的地址后，原邮箱的验证状态会被清掉，需要重新走验证码验证；
换成别的账号已经用过的邮箱会返回 `email_taken`。

### POST /api/me/email/code · 发送邮箱验证码（需登录）

向填写的邮箱发送 6 位数字验证码，10 分钟内有效。需要先在 `.env` 配置好
`SMTP_HOST` / `SMTP_PORT` / `SMTP_USER` / `SMTP_PASS` / `MAIL_FROM`，否则返回
`503 {"error": "邮件服务尚未配置，请联系管理员", "code": "mail_disabled"}`。

```json
{ "email": "user@example.com" }
```

成功返回 `{ "ok": true, "expires_in": 600 }`。限流：同一账号 60 秒内只能发一次、
每小时最多 5 封，同一 IP 每小时最多 10 封。邮箱已经验证过再发同一地址会返回
`email_already_verified`。

### POST /api/me/email/verify · 校验邮箱验证码（需登录）

```json
{ "email": "user@example.com", "code": "123456" }
```

校验通过后**绑定该邮箱并标记已验证**，返回 `{ "user": { …, "email_verified": true } }`。
每个验证码最多输错 5 次，超限或过期后需要重新发送。`/api/me` 与本接口返回的
`user` 里，`email_verified` 表示邮箱是否已通过验证。

### POST /api/me/password

```json
{ "current_password": "旧密码", "new_password": "新密码" }
```

改完后除当前设备外的会话全部失效。

第三方登录自动创建的账号 `password_set` 为 `false`，首次设置密码时 `current_password`
可以传空串（服务端认账号这个状态，不是认空密码）；设置成功后 `password_set` 变为 `true`。

### POST /api/me/avatar · 上传头像

请求体是**图片原始字节**，`Content-Type` 为 `image/png` / `image/jpeg` / `image/webp` / `image/gif`，
最大 512 KB。返回 `{ "avatar": "/uploads/u1-1793426400000.png" }`。

```bash
curl -b cookie.txt -X POST http://127.0.0.1:3210/api/me/avatar \
  -H "Content-Type: image/png" --data-binary @avatar.png
```

### DELETE /api/me/avatar · 删除头像

### POST /api/me/cover · 上传个人主页封面

请求体同样是一张图片的原始字节，格式限 PNG / JPG / WebP / GIF，默认最大 3 MB
（`.env` 里的 `MAX_COVER_BYTES`）。服务端会把长边压到 `MAX_COVER_DIMENSION`（默认 1920）以内，
不生成缩略图。返回 `{ "cover": "/uploads/cover-1-1793426400000.png" }`。

建议上传 3:1 的横图（例如 1440×480），显示时会按比例居中裁切。

```bash
curl -b cookie.txt -X POST http://127.0.0.1:3210/api/me/cover \
  -H "Content-Type: image/png" --data-binary @cover.png
```

### DELETE /api/me/cover · 删除个人主页封面

封面地址随用户资料一起返回（`user.cover`），个人主页接口 `/api/users/:id` 同样带这个字段。

---

## 积分（方块）

论坛积分叫「方块」，来自每日签到和充值购买，余额记在 `users.points`；`/api/me` 和
`/api/users/:id` 返回的 `user` 里都带 `points`。

- 日期按论坛时区 **Asia/Shanghai** 的 0 点切换，同一账号一天只能签一次；
- 连续第 1～7 天奖励 `10 / 12 / 14 / 16 / 18 / 20 / 20` 方块，第 8 天起每天 `20`；
- 断签（中间空一天）从第 1 天重新计算；
- 每周天（周日）签到会额外记一份神秘礼包到 `point_gifts`（内容暂未开放）；
- 每次签到同时写一条 `point_transactions` 流水，方便以后接兑换和礼包；
- 补签卡价格 20 方块，可以补上昨天；昨天是周日的话礼包也会一起记上；
- 充值走源开易支付，下单 / 回调 / 查单的流水类型是 `recharge`（详见下文「充值」小节）。

### GET /api/points · 我的方块与签到进度（需登录）

```json
{
  "name": "方块",
  "points": 42,
  "checked_in_today": false,
  "streak": 3,
  "next_day": 4,
  "reward_today": 16,
  "reward_next": 16,
  "week": [
    { "day": 1, "reward": 10, "checked": true, "current": false },
    { "day": 2, "reward": 12, "checked": true, "current": false },
    { "day": 3, "reward": 14, "checked": true, "current": false },
    { "day": 4, "reward": 16, "checked": false, "current": true },
    { "day": 5, "reward": 18, "checked": false, "current": false },
    { "day": 6, "reward": 20, "checked": false, "current": false },
    { "day": 7, "reward": 20, "checked": false, "current": false }
  ],
  "rewards": [10, 12, 14, 16, 18, 20, 20],
  "history": [
    { "day": "2026-11-07", "streak_day": 3, "points": 14, "sunday_gift": false, "created_at": 1762500000 }
  ],
  "total_checkins": 3,
  "makeup_cards": 1,
  "makeup": {
    "price": 20,
    "yesterday": "2026-11-07",
    "yesterday_checked": false,
    "can_buy": true,
    "can_use": true,
    "reason": "ok"
  },
  "sunday": { "is_sunday": false, "gift_pending": 0 },
  "timezone": "Asia/Shanghai"
}
```

`week` 是当前这轮连续签到的 7 天进度（`checked` 已领、`current` 下次要签的那天）；
`reward_today` 是今天已领 / 现在签能领的金额，`reward_next` 是下一次签到（今天或明天）的金额。
`makeup.reason` 为 `ok` / `yesterday_checked` / `no_card`，界面据此决定补签按钮是否可用。

### POST /api/points/check-in · 每日签到（需登录）

请求体为空对象 `{}`。成功后返回的内容和 `GET /api/points` 一样，另外带本次奖励：

```json
{
  "awarded": 16,
  "streak_day": 4,
  "sunday_gift": false,
  "...": "同 GET /api/points 的其余字段"
}
```

今天已经签过时返回 `400 {"error": "今天已经签到过了，明天再来吧", "code": "already_checked_in"}`。

### POST /api/points/makeup-card/buy · 购买补签卡（需登录）

请求体为空对象 `{}`，扣 20 方块换 1 张补签卡。返回的内容和 `GET /api/points` 一样，
另外带 `bought: true` / `price: 20`。方块不够时返回
`400 {"error": "方块不够，补签卡需要 20 方块", "code": "not_enough_points"}`。

### POST /api/points/makeup · 用补签卡补昨天（需登录）

请求体为空对象 `{}`，消耗 1 张补签卡补上昨天的签到。如果今天已经签到过，
服务端会把今天的连续天数和奖励一起修好，少发的方块补到账上：

```json
{
  "awarded": 18,
  "streak_day": 5,
  "day": "2026-11-07",
  "today_bonus": 10,
  "today_repaired": true,
  "today_streak": 6,
  "sunday_gift": false,
  "...": "同 GET /api/points 的其余字段"
}
```

返回前会重新算一遍积分状态，`makeup_cards` 已扣减。昨天已经签到时返回
`400 {"error": "昨天已经签到过了，不需要补签", "code": "nothing_to_makeup"}`，
没有补签卡时返回 `400 {"error": "还没有补签卡，先买一张吧", "code": "no_makeup_card"}`。

### GET /api/points/shop · 充值档位（需登录）

方块可以用钱买（源开易支付），档位由服务端定死，客户端只负责展示：

```json
{
  "enabled": true,
  "name": "方块",
  "packages": [
    { "id": "p600", "name": "小额包", "points": 600, "price": "6.00", "cents": 600 },
    { "id": "p3300", "name": "常用包", "points": 3300, "price": "30.00", "cents": 3000 },
    { "id": "p8000", "name": "高频包", "points": 8000, "price": "68.00", "cents": 6800 },
    { "id": "p16000", "name": "重度包", "points": 16000, "price": "128.00", "cents": 12800 }
  ],
  "methods": [],
  "note": "支付完成后方块自动到账，一般几秒内就会刷新。",
  "points": 42,
  "recent": [
    { "out_trade_no": "BB261121143005123456", "package_name": "小额包", "points": 600,
      "price": "6.00", "status": "paid", "created_at": 1764138605, "paid_at": 1764138639 }
  ]
}
```

`enabled` 为 `false` 表示服务端没配商户号（`PAY_PID` / `PAY_KEY`），两端都应隐藏购买入口；
`methods` 为空时跳收银台让用户自己选支付方式。

### 会员（支持者 / 体验会员 / 标准会员）

会员是「一次付款买一次」，用同一个下单 / 回调流程，只是商品类型不同：

| 档位 id | 名称 | 价格 | 有效期 | 赠送 | 其他 |
| --- | --- | --- | --- | --- | --- |
| `supporter` | 支持者 | ¥3.00 | 永久 | 300 方块 + 1 张补签卡 | 「支持者」勋章 |
| `trial` | 体验会员 | ¥9.90 | 30 天 | 1200 方块 + 3 张补签卡 | 「体验会员」勋章 |
| `standard` | 标准会员 | ¥19.90 | 30 天 | 2600 方块 + 6 张补签卡 | 「标准会员」勋章、联机快速通道资格 |

- 续费：同一档再买一次，从原到期时间往后顺延 30 天，不会浪费剩余时长；
- 升级：买更高档位直接变成高档，到期时间按已剩余时长 + 新档天数算；
- 到期：`member_until` 过了就自动失效（老会员勋章是永久点亮的，不会收回）；
- 联机快速通道：`member.fastlane` 为 `true` 时表示有资格，功能上线后联机大厅按这个字段放行。

`user.member` 的形状（`/api/me`、`/api/users/:id`、`/api/points` 都带）：

```json
{
  "member": {
    "tier": "standard",
    "name": "标准会员",
    "badge": "标准会员",
    "color": "#c08a1e",
    "until": 1797840000,
    "permanent": false,
    "active": true,
    "fastlane": true,
    "perks": ["30 天「标准会员」勋章", "2600 方块", "6 张补签卡", "联机快速通道（即将上线）"]
  }
}
```

没有会员时 `active` 为 `false`、其余字段为空，客户端据此隐藏会员标识。
`GET /api/points/shop` 额外返回 `members`（可购买的会员商品，含 `days` / `cards` / `perks` / `color`）、
`plans`（档位 × 周期 × 价格）和当前的 `member`。

### GET /api/member/plans · 会员页数据（需登录）

```json
{
  "enabled": true,
  "member": { "tier": "standard", "name": "标准会员", "until": 1798341019, "fastlane": true, "active": true },
  "balance": "68.10",
  "remind_days": 3,
  "tiers": [
    {
      "id": "standard", "name": "标准会员", "color": "#c08a1e", "permanent": false,
      "prices": [
        { "cycle": "month", "days": 30, "price": "19.90", "points": 2600, "cards": 6, "product_id": "standard" },
        { "cycle": "quarter", "days": 90, "price": "53.90", "points": 7800, "cards": 18, "product_id": "standard-quarter" },
        { "cycle": "year", "days": 365, "price": "179.00", "points": 31200, "cards": 72, "product_id": "standard-year" }
      ]
    }
  ],
  "cycles": [{ "id": "month", "name": "按月", "days": 30 }],
  "products": ["..."]
}
```

支持者只有一种价格（永久），`prices` 里只给 `cycle: "month"` 那一项，`product_id` 就是 `supporter`。

`remind_days` 是站点配置的「到期前多少天提醒」（`MEMBER_REMIND_DAYS`，0 表示关闭）。
会员到期前会收到一条站内信 + 一封邮件（邮件发到账号里填的邮箱，没填就只发站内信），同一次到期时间只提醒一次；
续费后到期时间变了会按新时间再提醒。订单付款成功后同样会给买家发一份「订单详情」（站内信 + 邮件）。

### 余额（钱包）

余额单位是元，库里按分存。三个接口都需登录：

| 接口 | 说明 |
| --- | --- |
| `GET /api/wallet` | 余额、充值档位、最近 10 条流水、当前会员身份 |
| `GET /api/wallet/transactions?limit=20&page=1` | 余额流水分页，`kind` 为 `recharge` / `purchase` / `creator_pool` / `admin` |
| `GET /api/bills` | 账单页汇总：余额、累计充值、累计消费、创作分成、流水前 20 条、最近 20 笔订单（`orders`）、创作池概览 |

充值档位：`t10 / t30 / t68 / t128 / t328`（¥10 ~ ¥328）。下单方式和方块包一样，`product_kind` 为 `balance`，
付款成功后金额原样进余额（不送方块）。

### 结算（微信 / 支付宝 / 余额）

所有商品（方块包、会员、余额充值）统一走结算页：`/checkout.html?item=<商品 id>`。
接口层面的区别只在 `POST /api/points/shop/order` 的 `channel`：

```json
{ "package": "standard-quarter", "channel": "wechat" }   // 返回 pay_url，直达微信支付页
{ "package": "standard-quarter", "channel": "balance" }  // 当场扣余额、当场发货，返回 paid: true
```

- `channel` 为 `wechat` / `alipay` 时返回 `pay_url`，客户端打开浏览器即可；地址里已经带了对应的支付方式
  （微信对应 `wxpay`），付款页直接展示扫码 / 支付内容，不用再选一次；
- 网页结算页在电脑端拿到 `pay_url` 后会留在本页，把它画成二维码并轮询 `GET /api/points/shop/order/:no`，
  查到 `status=paid` 就自动跳去账单页 `bills.html?order=...`；手机端则直接跳到 `pay_url`，收银台付款后
  的 `return_url` 也指向同一张账单页。账单页「最近订单」里能看到订单号、价格和状态；软件端同样按平台区分，
  支付完成后自动切到账单页；
- `channel` 为 `balance` 时直接扣余额并开通，响应里 `paid: true`，余额不足返回
  `400 {"error": "余额不足，还差 ¥x.xx", "code": "not_enough_balance"}`（订单不会残留）；
- 余额充值不能再用余额支付，返回 `400 balance_for_balance`。

### 创作者流量池

会员收入的三分之一进入创作者池，按「作品数量」比例分给所有发过插件 / 投影 / 教程的作者，
次日自动打进作者余额（`wallet_transactions.kind = 'creator_pool'`）：

- 只统计 `product_kind` 为 `member`（开通会员）或 `member_upgrade`（升级补差价）且已支付的订单，
  方块包和余额充值不进池子；
- 一天结算一次，同一日期结算过就不再重复发放（`creator_pool_days` 表）；
- 除不尽的分按小数部分从大到小补齐，保证发出去的总和等于池子金额；
- 服务启动时补跑最近 7 天，之后每小时检查一次漏结算的日期。

### POST /api/points/shop/order · 创建充值订单（需登录）

请求体 `{"package": "p600"}`（可选 `channel` / `type` 指定支付方式：`wechat` 或 `wxpay` 都是微信，`alipay` 是支付宝）。
返回订单和收银台地址，客户端把 `pay_url` 交给浏览器打开即可：

```json
{
  "order": {
    "out_trade_no": "BB261121143005123456",
    "package_id": "p600",
    "package_name": "小额包",
    "points": 600,
    "price": "6.00",
    "status": "pending",
    "created_at": 1764138605,
    "payable": true,
    "pay_url": "https://pay.ykmcn.com/submit.php?pid=...&sign=..."
  },
  "pay_url": "https://pay.ykmcn.com/submit.php?pid=...&sign=...",
  "points": 42
}
```

半小时内同一账号最多下 20 单；通道未开通返回 `400 pay_disabled`，档位不存在返回
`400 bad_package`，请求太频繁返回 `429 rate_limited`。

### GET /api/points/shop/order/:out_trade_no · 查订单状态（需登录）

只返回自己的订单。状态还是 `pending` 时，服务端会顺带向支付方查一次单（6 秒节流、
每笔最多 40 次），确认已付款就当场加方块，所以关掉支付页也能到账：

```json
{
  "order": { "out_trade_no": "BB261121143005123456", "status": "paid", "points": 600,
             "price": "6.00", "trade_no": "2026112114300512345", "paid_at": 1764138639 },
  "points": 642
}
```

订单不存在返回 `404 not_found`。

### GET /api/pay/notify · 支付异步通知（支付方调用，无需登录）

来自支付方服务器的 GET 回调，不走 JSON：验签、核对商户号与金额后加方块，
成功回纯文本 `success`，否则回 `fail`。同一条通知重复到达只会加一次方块
（订单状态 `pending → paid` 时才入账）。这个地址不受人机验证门禁限制，
所以必须在 `.env` 里把 `PAY_PID` / `PAY_KEY` 配成真实值，否则一律回 `fail`。

---

## 勋章

勋章绑定在论坛账号上（`user_medals` 表），点亮后永久保留。达成条件由服务端按账号数据
判定：注册、通过入站答题、发主题、累计发言、连续签到、发布作品、方块余额、粉丝数、
反馈处理、账号年龄，以及答题满分、发帖板块数、作品下载量、被采纳回答、收到的赞。
目前共 20 枚，稀有度分为 `common / rare / epic / legendary / mythic`（普通 / 稀有 /
史诗 / 传说 / 神话）。每次读取勋章墙会顺手结算一遍，不会重复发放。

除固定勋章外，实例助手还会把「生存模式、未开作弊」下新获得的游戏内成就同步上来，
记在 `user_game_achievements` 表里，和方块盒子账号绑定；同一条成就只记一次。

### GET /api/medals · 我的勋章墙（需登录）

```json
{
  "user_id": 3,
  "total": 20,
  "earned_count": 3,
  "medals": [
    {
      "id": "newcomer",
      "name": "方块新芽",
      "description": "注册方块盒子账号，成为社区的一员。",
      "condition": "注册方块盒子账号",
      "rarity": "common",
      "target": 1,
      "unit": "",
      "current": 1,
      "percent": 100,
      "earned": true,
      "awarded_at": 1793426400
    }
  ],
  "game_achievements": [
    {
      "id": "minecraft:story/mine_stone",
      "title": "石器时代",
      "condition": "用镐挖下第一块石头",
      "world": "我的世界",
      "earned_at": 1793426400,
      "recorded_at": 1793426410
    }
  ],
  "game_total": 1,
  "new_medals": [{ "id": "first_thread", "name": "第一块砖" }]
}
```

- `medals` 按从易到难排列，未点亮的也返回，`current / target / percent` 用来画进度。
- `awarded_at` 是秒级时间戳，未点亮时为 0；`unit` 是进度单位（天 / 块 / 位，空串表示次数）。
- `new_medals` 只在这次读取新点亮了勋章时非空，客户端可以据此弹「获得新勋章」提示。
- `game_achievements` 是已同步的游戏成就（新→旧），`game_total` 是总数；`condition` 是达成条件，`world` 是存档名。

### POST /api/medals/game · 同步游戏成就（需登录）

```json
{
  "achievements": [
    {
      "id": "minecraft:story/mine_stone",
      "title": "石器时代",
      "condition": "用镐挖下第一块石头",
      "world": "我的世界",
      "earned_at": 1793426400
    }
  ]
}
```

```json
{ "ok": true, "added": [{ "id": "minecraft:story/mine_stone", "title": "石器时代" }], "total": 1 }
```

- 一次最多 50 条；`id` 必须是 `命名空间:路径` 形式，重复的 id 会被忽略（`added` 为空）。
- `earned_at` 是成就完成时间（秒级时间戳），服务端不接受未来时间。
- 客户端只上报「打开实例助手之后、生存模式且未开作弊」新拿到的成就，旧成就不补传。

### GET /api/users/:id/medals · 别人的勋章墙（公开）

返回结构相同，但 `medals` 只含已点亮的勋章，`new_medals` 恒为空数组，未解锁条件不外露。
账号不存在或已封禁返回 `404 not_found`。

---

## 入站答题

入站答题是自愿参加的社区小测，不再作为发帖 / 回复的前置条件：发帖、回复、评论、留言都只校验
登录状态与禁言，答不答题都能发。

答题结果绑定账号（`users.quiz_passed_at / quiz_best_score`），`/api/me` 的 `user` 里带
`quiz_passed / quiz_passed_at / quiz_best_score`。通过答题点亮「入站学士」勋章，满分再点亮
「满腹经纶」勋章。

### GET /api/quiz/bank · 题库（需登录）

返回 `rules`（`question_count: 50` / `points_per_question: 2` / `pass_score: 80`）、题目总数
`count`、题库语言 `lang`（`zh` / `en`），以及全部题目 `questions`：每题含
`id / text / options[4] / answer_index / explanation`。判分在客户端完成，答案随题库下发。

语言选择：`?lang=` 优先，其次是请求头 `Accept-Language`；中文（`zh` / `zh-CN` / `zh-TW`）
返回中文题库（300 题），其他语言返回国际版英文题库（400 题）；英文题库缺失时回退中文。
例如 `GET /api/quiz/bank?lang=en`。

```json
{
  "rules": { "question_count": 50, "points_per_question": 2, "pass_score": 80 },
  "lang": "en",
  "count": 400,
  "questions": [
    {
      "id": 0,
      "text": "In Survival mode, what should you do first to make planks?",
      "options": ["Punch leaves with your hand", "Mine stone directly", "Punch a log with your hand", "Buy planks from a villager"],
      "answer_index": 2,
      "explanation": "Logs can be broken by hand, and planks are crafted from logs."
    }
  ]
}
```

### POST /api/quiz/complete · 记录答题结果（需登录）

请求体 `{"score": 96}`（0–100 整数，限每小时 12 次）。达到及格线才把账号标记为已通过，
`quiz_best_score` 保留历史最高分：

```json
{ "ok": true, "quiz_passed": true, "quiz_best_score": 96, "first_time": true }
```

---

## 站内图床

### POST /api/upload · 上传帖子图片

请求体和头像一样是**图片原始字节**，`Content-Type` 给 `image/png` 等即可（服务端按文件头校验，
只认 PNG / JPG / WebP / GIF）。默认上限 4 MB（`.env` 里的 `MAX_IMAGE_BYTES`）。

```json
{
  "url": "/uploads/img-1-1793426400000-a1b2c3.png",
  "thumb": "/uploads/thumbs/img-1-1793426400000-a1b2c3.png",
  "width": 1600, "height": 1000,
  "size": 183975, "original_size": 183975,
  "optimized": false, "engine": "builtin-png", "mime": "image/png"
}
```

- **压缩**：长边超过 `MAX_IMAGE_DIMENSION`（默认 2560）会被等比缩到上限内；
  装了 `sharp` 时还会按格式重压（JPEG 82%、PNG 调色板、WebP 82%）
- **缩略图**：长边超过 `THUMB_SIZE`（默认 520）时生成到 `/uploads/thumbs/`，
  前端渲染正文时把 `![](原图)` 自动换成缩略图，点开才是原图（缩略图缺失时服务端自动回退原图，不会 404）
- `engine`：`builtin-png`（内置 PNG 处理）或 `sharp`（装了 sharp 的全格式处理）

返回的 `url` 直接放进正文的 Markdown 里：`![](/uploads/img-1-....png)`。
限流：每账号每小时 40 张。

```bash
curl -b cookie.txt -X POST http://127.0.0.1:3210/api/upload \
  -H "Content-Type: image/png" --data-binary @shot.png
```

---

## 插件帖

发帖时带 `plugin_upload_id`，主题就成了插件帖：列表和详情都带 `plugin` 字段，
详情页渲染插件卡，读者可以下载整个 `.BlockBox` 包。

### POST /api/upload/plugin · 上传插件包

请求体是 **`.BlockBox` 插件包的原始字节**（实为 zip，`Content-Type` 给
`application/octet-stream`）。上限 20 MB（`MAX_PLUGIN_BYTES`），限流每账号 10 个/小时。

服务端校验链（任一不过都 400）：扩展名 `.BlockBox` → 文件头 `PK\x03\x04` →
包内能解出 `plugin.json` 且 `id` / `name` 齐全。**清单信息一律以服务端解包结果为准**，
包内 PNG/JPG 图标会顺手提取成站内图片。

```json
{
  "upload_id": 12,
  "url": "/uploads/plg-2-1794018714826-121eba.BlockBox",
  "plugin_id": "memory_optimizer",
  "name": "内存优化",
  "version": "1.1.0",
  "author": "BlockBox Team",
  "description": "…",
  "icon": "/uploads/plg-2-1794018714826-121eba_icon.png",
  "file_size": 5410,
  "file_hash": "59b3672b…（sha256）"
}
```

### POST /api/threads 的插件字段

发帖请求体多一个可选字段：

```json
{ "board": "plugin", "title": "…", "content": "…", "tags": [],
  "plugin_upload_id": 12 }
```

- 上传必须是自己刚传的、类别为插件、且**还没绑给别的主题**（一帖一个包）
- 绑定后主题输出多一个对象（列表 / 搜索 / 详情都有）：

```json
"plugin": {
  "id": 5, "upload_id": 12, "plugin_id": "memory_optimizer",
  "name": "内存优化", "version": "1.1.0", "author": "…",
  "description": "…", "icon": "/uploads/…_icon.png",
  "file_size": 5410, "downloads": 3
}
```

- 插件帖删除主题时，对应 `uploads` 记录一起软删，下载接口即 404

### GET /api/threads/:id/plugin/download · 拿下载地址

匿名可访问（仍受人机验证门禁），返回**绝对下载地址**——配了 CDN 时就是 CDN 域名，
否则论坛自供（`/uploads/...` 补全后的完整 URL）：

```json
{
  "url": "https://cdn.blockbox.cc.cd/uploads/plg-2-….BlockBox",
  "size": 5410,
  "content_type": "application/octet-stream",
  "filename": "plg-2-….BlockBox",
  "downloads": 4
}
```

`downloads` 按「同一 IP 对同一插件 10 分钟只记一次」去抖累加。
下载字节建议与发帖时返回的 `file_hash`（sha256）比对后再交给安装流程。

### GET /api/forum-plugins · 插件列表（软件端专用）

把所有插件帖（主题未删）聚成一份插件列表，给启动器资源页「插件」子页用。
**只对 `User-Agent: BlockBoxLauncher` 开放**，其他 UA 一律 403——
网页端不提供这个列表，普通浏览仍走帖子；下载接口仍匿名可走。

| 参数 | 说明 |
|---|---|
| `page` / `per_page` | 分页（默认 24 条/页，最大 60） |
| `sort` | `latest`（默认，按最后活动）/ `hot`（回复+浏览）/ `downloads`（下载次数） |

```json
{
  "plugins": [
    {
      "id": 5, "upload_id": 12, "plugin_id": "memory_optimizer",
      "thread_id": 88, "name": "内存优化", "version": "1.1.0",
      "author": "…", "description": "…", "icon": "/uploads/…_icon.png",
      "file_size": 5410, "downloads": 3,
      "views": 210, "reply_count": 8, "created_at": 1794018729,
      "posted_by": { "id": 2, "username": "…", "display_name": "…", "avatar": "" }
    }
  ],
  "pagination": { "page": 1, "per_page": 24, "total": 1, "pages": 1 }
}
```

`thread_id` 用于跳回原帖；`plugin_id` 可与本地已装插件对账。

---

## 资源分享（模组 / 资源包 / 光影包 / 数据包）

和插件帖、投影帖并列的第三类资源帖：发帖时只带 `resource_kind` 和作品信息，
主题固定发到「资源分享」（`resource-share`）板块；版本文件与版本信息在发布后由作者
通过 `POST /api/forum-resources/:id/versions` 补上（创作中心 / 资源详情页的「上传新版本」）。
作品信息按 Modrinth 的项目字段存，版本单独一张表，启动器「资源」页的「方块盒子」下载源直接读这套接口。
老版本客户端仍可以带 `resource_upload_id` 与 `resource_version` 随帖传第一个版本（向后兼容）。

### POST /api/upload/resource · 上传资源文件

请求体是 **资源文件的原始字节**，`?kind=mod|resourcepack|shader|datapack` 指定类型，
原始文件名放在 `X-File-Name` 头里（URL 编码）。上限 300 MB（`MAX_RESOURCE_BYTES`），
限流每账号 10 个/小时。

校验：模组只收 `.jar`，资源包 / 光影包只收 `.zip`，数据包收 `.zip` / `.jar`；
文件头必须是 zip（`PK\x03\x04`）——挡住改后缀的其它文件。

```json
{
  "upload_id": 31,
  "kind": "mod",
  "name": "示例模组",
  "file_name": "示例模组-1.0.jar",
  "file_size": 204800,
  "file_hash": "…（sha256）",
  "url": "/uploads/res-2-….jar"
}
```

### POST /api/threads 的资源字段

```json
{
  "board": "general",
  "title": "示例模组",
  "content": "详细介绍（Markdown）",
  "resource_kind": "mod",
  "resource_summary": "一句话简介",
  "resource_categories": ["冒险", "装饰"],
  "resource_license": "MIT",
  "resource_icon_upload_id": 12,
  "links": [{ "label": "官网", "url": "https://example.com" }]
}
```

- 板块由服务端固定成 `resource-share`；和插件帖、投影帖、教程、问答、导航互斥（400 `resource_conflict`）
- 作品信息可以没有版本文件；作者发布后在创作中心或资源详情页上传第一个版本
- 随帖传版本（可选、向后兼容）：带 `resource_upload_id` 时必须同时带 `resource_version`，版本号必填；
  `game_versions` / `loaders` 只做声明，服务端不解析 jar
- 一个文件只能绑一个版本（400 `resource_upload_taken`）
- 详情接口的 `thread.resource` 带全部版本；列表接口只带 `latest_version` 与 `version_count`
  （一个版本都还没有时 `latest_version` 不出现、`version_count` 为 0）

### GET /api/forum-resources · 资源列表（启动器在线资源源）

| 参数 | 说明 |
|---|---|
| `kind` | `mod` / `resourcepack` / `shader` / `datapack`，省略 = 不限 |
| `q` | 按资源名 / 简介 / 帖子标题模糊搜 |
| `game_version` / `loader` | 只保留存在兼容版本的资源 |
| `sort` | `latest`（默认）/ `updated` / `downloads` / `name` |
| `page` / `per_page` | 默认 24 条/页，最大 60 |

返回 `{ "resources": [{ id, thread_id, kind, name, summary, categories, license,
links, icon, gallery, downloads, version_count, latest_version, author, thread }],
"pagination": {…} }`。

### GET /api/forum-resources/:id · 资源详情

返回单个资源，附带 `description`（主题 1 楼正文）与 `versions`（新的在前），
版本里的 `download_url` 是公开直下地址。

### POST /api/forum-resources/:id/versions · 作者补版本

作者 / 管理员调用，body `{ "upload_id": 32, "version": { "version": "1.1.0", … } }`；
文件类型必须与作品类型一致，单个作品最多 100 个版本。

### GET /api/forum-resources/versions/:vid/file · 下载文件

同一 IP 10 分钟内只计一次下载，然后 **302** 到 CDN / 站内文件。
这个口子免人机验证（下载线程不带令牌），文件本身在 `/uploads/` 下也是公开的。

> 启动器收藏方块盒子资源时 `POST /api/me/content-favorites` 的 `source` 传 `blockbox`。

---

## 投影帖

发帖时带 `schematic_upload_id`，主题就成了投影帖：列表和详情都带 `schematic`
字段，详情页渲染投影卡，读者可以下载原始投影文件。投影内容不在服务端解析，
材料清单与方块统计由启动器本地算。

### POST /api/upload/schematic · 上传投影文件

请求体是 **投影文件的原始字节**（`Content-Type: application/octet-stream`），
原始文件名放在 `X-File-Name` 头里（URL 编码）。上限 50 MB（`MAX_SCHEMATIC_BYTES`），
限流每账号 10 个/小时。

校验：扩展名只收 `.litematic` / `.schem` / `.schematic` / `.nbt`，
文件头必须是 gzip（`1f 8b`）或裸 NBT（`0x0a`）——挡住改后缀的压缩包。

```json
{
  "upload_id": 21,
  "name": "中世纪小镇",
  "file_name": "中世纪小镇.litematic",
  "file_size": 1048576,
  "file_hash": "c85d09…（sha256）",
  "url": "/uploads/sch-2-1794668124117-3ba769.litematic"
}
```

### POST /api/threads 的投影字段

一条投影帖可以挂多份投影（主世界 / 下界，或者不同版本各一份），每份自己命名：

```json
{ "board": "schematic-share", "title": "…", "content": "…",
  "schematic_uploads": [
    { "upload_id": 21, "label": "主世界" },
    { "upload_id": 22, "label": "下界" }
  ] }
```

- 老的 `"schematic_upload_id": 21` 仍然可用（等同于只挂一份，名字默认取文件名）
- 一帖最多 8 份（超出返回 400 `schematic_limit`）；名字最长 20 字，留空自动用文件名
- 上传必须是自己的、类别为投影、且**还没绑给别的主题**（同一上传重复提交只算一份）
- 一条帖子只能挂一种资源：`plugin_upload_id` 与投影字段同时出现返回 400
- 绑定后主题输出多一个对象（列表接口按第一份给出，`file_count` 是份数）：

```json
"schematic": {
  "id": 3, "upload_id": 21, "name": "中世纪小镇",
  "file_name": "中世纪小镇.litematic", "file_size": 1048576,
  "file_count": 2, "downloads": 2
}
```

- **详情接口**的 `schematic` 再附 `files` 数组，按上传顺序排：

```json
"files": [
  { "id": 7, "upload_id": 21, "label": "主世界",
    "file_name": "中世纪小镇.litematic", "file_size": 1048576, "downloads": 1 },
  { "id": 8, "upload_id": 22, "label": "下界",
    "file_name": "下界塔.litematic", "file_size": 524288, "downloads": 1 }
]
```

- 删主题时对应 `uploads` 记录一起软删，下载接口即 404

### POST /api/threads/:id/schematic/files · 作者补一份投影（需要登录）

```json
{ "upload_id": 22, "label": "下界" }
```

只允许帖子作者或管理员调用；校验口径同发帖（本人、投影类别、没绑过），
同名版本会返回 400 `schematic_label_taken`。返回 `{ ok, files: [...] }`。

### PATCH /api/threads/:id/schematic/files/:fid · 改版本名

```json
{ "label": "下界 · 1.20" }
```

### DELETE /api/threads/:id/schematic/files/:fid · 删一份投影

删掉的文件随之软删、不再可下载；**至少要留一份**（否则 400 `schematic_last_file`）。
删的是第一份时，剩下的第一份会顶到 `thread_schematics`，老客户端照旧能下载。

### GET /api/threads/:id/schematic/download · 拿下载地址

匿名可访问（人机验证门禁照旧）。不传 `file` 就发第一份（老客户端行为），
一帖多份时传 `?file=<files[].id>` 发选中的那份：

```json
{
  "url": "https://cdn.blockbox.cc.cd/uploads/sch-2-….litematic",
  "size": 1048576,
  "content_type": "application/octet-stream",
  "filename": "中世纪小镇.litematic",
  "downloads": 3,
  "file_id": 7,
  "label": "主世界"
}
```

`downloads` 同样按「同一 IP 10 分钟只记一次」去抖；`thread_schematics.downloads`
是该帖所有版本下载数的总和。

### GET /api/threads/:id/schematic/preview · 拿预览用的文件地址

网页端 3D 预览用：和下载接口同一个文件、同一套地址拼接，但**不累加下载数**
（预览只是「看一眼」，不该把作者的下载数刷上去）。匿名可访问，参数与下载接口一致
（不传 `file` 取第一份，一帖多份时传 `?file=<files[].id>`）：

```json
{
  "url": "https://cdn.blockbox.cc.cd/uploads/sch-2-….litematic",
  "size": 1048576,
  "filename": "中世纪小镇.litematic",
  "label": "主世界",
  "name": "中世纪小镇",
  "thread_title": "中世纪小镇（主世界 + 下界）"
}
```

拿到地址后由浏览器直接取文件、在本地解析并渲染（`/preview.html`），
服务端不解读投影内容。

---

## 教程帖

和帖子 / 资源并列的第三种大类：发帖时带 `tutorial: true`，主题固定发进
「教程分享」（`tutorial-share`）板块，列表和详情多一个 `"tutorial": true` 标志。
教程帖的回复走普通楼层（不是资源帖的平铺评论）；正文目录由渲染端按
`#` / `##` / `###` 标题自动生成，服务端不存目录。

正文增强语法（网页版与启动器一致）：`::: fold 标题 … :::` 折叠块、
` ```mindmap ` 思维导图（缩进列表）、GFM 表格、B 站视频链接自动变播放卡。

### POST /api/upload/file · 上传资料附件

请求体是 **文件的原始字节**（`Content-Type: application/octet-stream`），
原始文件名放在 `X-File-Name` 头里（URL 编码）。单文件上限 50 MB（`MAX_FILE_BYTES`），
限流每账号 20 个/小时。扩展名白名单（`ATTACHMENT_EXTS`）：
`.pdf` `.zip` `.rar` `.7z` `.txt` `.md` `.json` `.csv` `.log` `.mp3` `.wav` `.ogg`。

返回与投影上传同构：`{ upload_id, name, file_name, file_size, file_hash, url }`。

### POST /api/threads 的教程字段

```json
{ "board": "tutorial-share", "title": "…", "content": "…",
  "tags": [], "tutorial": true, "attachment_ids": [31, 32] }
```

- 附件上传必须是自己的、类别为 `file`、且还没绑给别的主题，一帖最多 10 个
  （超出返回 400 `attachment_limit`）
- 教程与资源互斥：`tutorial` 与 `plugin_upload_id` / `schematic_upload_id`
  同时出现返回 400 `resource_conflict`
- 主题输出多一个 `"tutorial": true`；**详情接口**再附 `attachments` 数组：

```json
"attachments": [
  { "id": 5, "name": "地图资料", "file_name": "地图资料.pdf",
    "file_size": 1048576, "downloads": 2, "url": "/uploads/att-2-….pdf" }
]
```

### POST /api/threads 的封面字段（教程 / 资源 / 导航）

作者发布时可以先 `POST /api/upload` 把封面图传进图床，再把返回的 `id` 随帖带上：

```json
{ "board": "tutorial-share", "title": "…", "content": "…",
  "tutorial": true, "cover_upload_id": 88 }
```

- 只对教程 / 资源（插件、投影）/ 导航帖生效；普通帖和问答帖忽略这个字段
- 上传必须是自己的、`kind = img`、未删除，否则 400 / 404
- 列表与详情接口在主题上多一个 `cover` 对象（没有封面就不带这个字段）：

```json
"cover": {
  "url":   "/uploads/img-2-1794744259535-bff03f.png",
  "thumb": "/uploads/thumbs/img-2-1794744259535-bff03f.jpg",
  "cdn":   "https://cdn.example.com/uploads/thumbs/img-2-….jpg"
}
```

`thumb` 是压缩过的小图（默认长边 520），板块瀑布流只加载它；`cdn` 只在
配置了 `CDN_BASE` 时出现，是可直接使用的完整地址（启动器据此让封面走 CDN，
不经过论坛服务器）。编辑主题 `PATCH /api/threads/:id` 传 `cover_upload_id`
可以换封面，传 `0` 或空串清掉。

### GET /api/threads/:id/attachments/:aid/download · 附件下载地址

匿名可访问，返回结构与投影下载一致（`url` / `size` / `filename` / `downloads`），
计数同样按「同一 IP 10 分钟只记一次」去抖。删主题时附件的 `uploads`
记录一起软删，下载地址即失效。

---

## 有奖问答

和帖子 / 资源 / 教程并列的第四个大类：发帖时带 `question: true` 和 `bounty`，
主题固定发进「有奖问答」（`qa`）板块，回复照常走楼层（盖楼）。

赏金规则（服务端托管，保证一定发得出去）：

1. **发起即托管**：发帖时从作者账户里扣掉 `bounty` 个方块（流水 `bounty_lock`），
   余额不足返回 400 `not_enough_points`，整帖都发不出去；
2. **作者采纳**：作者挑任意一层回答采纳，赏金当场打进那一层的作者账户
   （流水 `bounty_award`）；
3. **30 天兜底**：30 天内作者一直没采纳，服务端每 10 分钟扫一次，
   把赏金发给「点赞最多」的回答楼层（同赞数取楼层靠前的）；
4. **无人回答**：到期一层有效回答都没有，赏金退回作者（流水 `bounty_refund`）；
5. **删帖退款**：还没结算的问答被删除时，赏金立刻退回作者。

### POST /api/threads 的问答字段

```json
{ "title": "…", "content": "…", "tags": [], "question": true, "bounty": 10 }
```

- `bounty` 必须是 1~500 的整数，否则返回 400 `bad_bounty`
- 问答与资源 / 教程互斥：和 `plugin_upload_id` / `schematic_upload_id` /
  `tutorial` 同时出现返回 400 `resource_conflict`
- 板块不用传，服务端固定发到 `qa`
- 主题输出多一个 `question` 对象：

```json
"question": {
  "bounty": 10, "status": "open", "deadline": 1796000000,
  "winner_post_id": null, "winner_user_id": null,
  "settle_source": "", "settled_at": 0
}
```

**详情接口**再补 `remaining` / `days_left` / `can_accept`（当前登录用户是不是
提问者或管理员），已结算时补 `winner`：

```json
"question": {
  "bounty": 10, "status": "settled", "deadline": 1796000000,
  "winner_post_id": 88, "winner_user_id": 7, "settle_source": "author",
  "remaining": 0, "days_left": 0, "can_accept": false,
  "winner": { "post_id": 88, "floor": 5,
              "user": { "id": 7, "username": "…", "display_name": "…", "avatar": "" } }
}
```

`status`：`open` 托管中 / `settled` 已发放 / `refunded` 已退回作者；
`settle_source`：`author` 作者采纳 / `admin` 管理员采纳 / `likes` 到期按赞数 /
`refund` 无人回答退款 / `thread_deleted` 删帖退款。

### POST /api/threads/:id/question/accept · 采纳回答（需登录）

请求体 `{ "post_id": 88 }`。只有提问者本人（或管理员）能采纳，
只能采纳别人的楼层（`floor > 1`）。成功返回 `{ question, thread }`，
重复采纳返回 400 `question_settled`，不重复发钱。

---

## 社区活动（创作激励）

活动期间（当前活动：`community-2026-11`，11 月 22 日 — 12 月 21 日），
发布内容和内容被浏览 / 下载会自动给作者加「方块」：

| 动作 | 奖励 | 说明 |
| --- | --- | --- |
| 发帖子 / 问答 | +100 | 每个作品只发一次 |
| 发资源（插件 / 投影）/ 教程 / 导航 | +500 | 每个作品只发一次 |
| 内容被浏览一次 | +5 | 自己看自己的内容不算 |
| 内容被下载一次 | +20 | 插件 / 投影 / 教程资料附件；自己下自己的不算 |

- 只有活动期间发布的内容参加：发布时服务端在 `activity_threads` 记一行，
  之后浏览 / 下载奖励按这一行找作者；活动开始前的老帖不补发；
- 浏览 / 下载奖励只在活动时间内发放（按 `Asia/Shanghai` 时区），结束后自动停止；
- 发帖 / 浏览 / 下载接口本身不需要传活动参数，服务端在对应流程里自动记账；
  奖励写入 `point_transactions`（`kind = activity`）并同步更新余额；
- 浏览和下载沿用接口原有的去抖：同一 IP 对同一内容短时间重复请求只计一次。

### GET /api/activity · 活动总览

游客可读；登录后 `me` 会带上当前账号的收益。返回：

```json
{
  "activity": {
    "id": "community-2026-11",
    "name": "社区创作激励季",
    "status": "active",
    "starts_at": 1795276800,
    "ends_at": 1796572800,
    "timezone": "Asia/Shanghai",
    "days_left": 12,
    "days_to_start": 0,
    "rewards": {
      "post": 100, "question": 100, "resource": 500,
      "tutorial": 500, "navigation": 500, "view": 5, "download": 20
    }
  },
  "stats": {
    "participants": 12, "threads": 20, "views": 300, "downloads": 40,
    "publish_points": 4000, "view_points": 1500, "download_points": 800,
    "total_points": 6300
  },
  "leaderboard": [
    { "rank": 1, "points": 1200, "threads": 3,
      "user": { "id": 7, "username": "…", "display_name": "…", "avatar": "" } }
  ],
  "me": {
    "points": 125, "publish_points": 100, "view_points": 5, "download_points": 20,
    "threads": 1, "views": 1, "downloads": 1,
    "contents": [
      { "thread_id": 88, "title": "…", "kind": "post", "kind_label": "帖子",
        "board": { "slug": "general", "name": "综合讨论" },
        "created_at": 1796000000, "views": 10, "reply_count": 2, "deleted": false,
        "publish_points": 100, "view_points": 50, "download_points": 0,
        "points": 150, "paid_views": 10, "paid_downloads": 0 }
    ],
    "recent": [
      { "kind": "view", "amount": 5, "note": "活动奖励：帖子被浏览",
        "created_at": 1796000100, "thread_id": 88 }
    ]
  }
}
```

`activity.status`：`upcoming` 未开始 / `active` 进行中 / `ended` 已结束；
游客访问时 `me` 为 `null`。`leaderboard` 最多 20 名，按活动收益从高到低排。

---

## 资源帖评论（插件帖 / 投影帖）

插件帖和投影帖的详情页是资源详情页：**没有楼层号、没有楼中楼**，正文下面是
一条条平铺的评论（`thread_comments`），和楼层（`posts`）完全分开，不影响主题的
`reply_count` 与楼层号。主题输出里的 `comment_count` 是评论数。

排序由服务端算，规则是「最热 + 最新」综合：

```
score = (点赞数 + 1) × 48 / (2 + 评论年龄/小时)
```

刚发出的评论拿满分 24，一小时前发的掉到 16，收到一个赞又能回到 32——新评论能
立刻被看到，好评多的评论也会慢慢浮上来。

### GET /api/threads/:id/comments?page=1&per_page=20

公开可读，无需登录（`liked` 只有登录后才有意义）。

```json
{
  "comments": [
    {
      "id": 9, "thread_id": 88, "content": "看着不错",
      "deleted": false, "created_at": 1794668124,
      "likes": 2, "liked": false,
      "author": { "id": 2, "username": "…", "display_name": "…", "avatar": "",
                  "role": "user", "status": "active",
                  "thread_count": 3, "post_count": 12, "joined_at": 1794000000 }
    }
  ],
  "total": 1,
  "pagination": { "page": 1, "per_page": 20, "total": 1, "pages": 1 }
}
```

### POST /api/threads/:id/comments · 发表评论（需登录）

```json
{ "content": "说点什么，支持 Markdown（≤ 2000 字）" }
```

同样过违禁词与频率限制（每账号 20 条 / 5 分钟）；主题被锁定时返回 400
`thread_locked`。成功返回 `{ comment, thread_id, total }`，并给楼主与评论里
@ 到的人发站内通知。

### POST /api/comments/:id/like · 点赞 / 取消点赞

请求体 `{}` 表示切换，也可以显式给 `{ "like": true }`。返回 `{ liked, likes }`。

### DELETE /api/comments/:id · 删除（作者本人或管理员，软删除）

返回 `{ ok, total }`；删除是软删，页面上直接消失，评论数按未删的统计。

### POST /api/comments/:id/report · 举报评论

```json
{ "category": "spam", "reason": "补充说明（≤ 200 字）" }
```

分类与楼层举报共用同一套白名单（`spam/insult/porn/illegal/ infringe/privacy/flooding/other`）。
举报进 `comment_reports`，管理后台的 `GET /api/admin/reports` 会把它和楼层举报
合并成同一份队列，通过 `kind: "comment"` 区分，处理时也带上 `kind`。

---

## 通知

### GET /api/notifications?page=1&per_page=20

**按「同一主题 + 同一类型」折叠**：一个人连回三句只占一行，`count` 是条数、`actors` 是去重后的人。

```json
{
  "items": [
    {
      "id": 12, "type": "reply", "target_kind": "thread",
      "thread_id": 4, "post_id": 9,
      "thread_title": "分享一个 1.20.4 的整合包配置",
      "excerpt": "Sodium 那几项在 1.20.4 上确实稳…",
      "count": 3, "actor_count": 2,
      "actors": [ { "id": 2, "username": "红石工程师", "display_name": "红石工程师", "avatar": "" } ],
      "ids": [12, 11, 10],
      "unread": true, "unread_count": 3,
      "created_at": 1793428700
    }
  ],
  "unread": 3,
  "pagination": { "page": 1, "per_page": 20, "total": 1, "pages": 1 }
}
```

- `type`：`reply` / `mention` / `system` / `friend`（好友申请）/ `friend_accepted`（对方通过了我的申请）
- `target_kind`：`thread`（回复我的主题）、`post`（回复我的楼层 / 楼中楼）、`friend`（好友相关）、`claim`（转载认领相关，见下文「转载认领」）、`admin`（管理员发来的系统消息）、`order`（订单详情，点开去账单页）、`member`（会员到期提醒，点开去会员中心），前端据此显示不同文案
- `ids`：这一组里所有通知的 id，点开时一次性标记已读
- `request_id`：仅好友申请类通知带，是那条待处理申请的记录 id，前端可直接 `POST /api/friends/requests/:id/accept`（申请已被处理时为 0）
- `pagination.total` 是**分组后**的条数

订单通知（`target_kind = "order"`）在付款到账时自动生成，标题是「方块已到账 / 余额已到账 / 会员已开通 / 会员已升级」，
摘要里带金额、支付方式、订单号和到账内容；会员到期提醒（`target_kind = "member"`）在到期前的提醒窗口内生成，
标题是「会员即将到期」。这两类都是 `type = "system"`、一人一条不参与折叠，也不带 `actor`。

好友申请写进同一张通知表：有人申请加你为好友时生成一条 `type = "friend"` 的通知（`target_kind = "friend"`，`actors` 是申请人）；同意 / 拒绝 / 撤回后，收件人那条未读的申请通知会被自动删除，通过时再给申请人补一条 `friend_accepted`。`friend` / `friend_accepted` 和 `system` 一样一人一条，不参与折叠。

### POST /api/notifications/read · 标记已读

```json
{ "ids": [12, 13] }     // 只标记指定几条（通知组传整组 ids）
{}                      // 不传 ids 表示全部标为已读
```

返回 `{ "ok": true, "changed": 2, "unread": 0 }`。

### DELETE /api/notifications/:id · 删除一条通知

返回 `{ "ok": true, "unread": 0 }`。

---

## 转载认领

转载作品（`source.type = "repost"`）的原创作者可以「认领该内容」：先提交认领并和转载作者沟通，
转载作者同意后，作品作者改成认领人，转载标记与原链接一并清掉，同帖其他待处理认领自动作废。

只能认领别人发的转载作品；不能认领自己的作品；每人每帖同时只能有一条待处理认领。

### GET /api/threads/:id 的认领字段

主题详情里，转载帖会多带一个 `claim`（原创帖没有这个字段）：

```json
"claim": {
  "can_claim": true,
  "mine": { "id": 3, "status": "pending", "message": "我是这个作品的原创作者", "created_at": 1793428700 },
  "incoming": 0
}
```

- `can_claim`：当前登录用户能不能提交认领（未登录、本帖作者、已有待处理认领时为 false）
- `mine`：我自己最近一次认领（被拒绝 / 已撤回也会带上一次结果），没有就是 `null`
- `incoming`：我是本帖作者时，等待我处理的认领数量

### POST /api/threads/:id/claim · 提交认领（需登录）

```json
{ "message": "我是这个作品的原创作者，原帖在 https://…" }
```

`message` 可空，最多 300 字。返回 `{ "claim": {…} }`；重复提交、认领自己的帖子、
原创帖都会返回带 `code` 的 400（`claim_exists` / `claim_self` / `not_repost`）。

### GET /api/me/claims?box=incoming&status=pending&thread_id=0&page=1 · 我的认领列表

`box=incoming` 是别人认领我的作品（创作中心用），`box=outgoing` 是我认领的作品。
`status` 可选 `pending` / `approved` / `rejected` / `cancelled` / `all`（默认 `all`，待处理的排前面）。
`thread_id` 可选，只看某个帖子。返回：

```json
{
  "box": "incoming",
  "claims": [
    {
      "id": 3, "thread_id": 12, "status": "pending",
      "message": "我是这个作品的原创作者",
      "claimant": { "id": 2, "username": "红石工程师", "display_name": "红石工程师", "avatar": "" },
      "author": { "id": 5, "username": "搬运工", "display_name": "搬运工", "avatar": "" },
      "thread": { "id": 12, "title": "1.20.4 整合包配置", "status": "active" },
      "message_count": 2, "last_message": "能发一下原帖链接吗？",
      "created_at": 1793428700, "updated_at": 1793428800, "handled_at": 0
    }
  ],
  "pagination": { "page": 1, "per_page": 20, "total": 1, "pages": 1 }
}
```

### GET /api/claims/:id · 认领详情与沟通记录（仅当事人与管理员）

```json
{
  "claim": { "id": 3, "status": "pending", "thread": { "id": 12, "title": "…" }, "...": "同上" },
  "messages": [
    { "id": 9, "claim_id": 3, "content": "能发一下原帖链接吗？", "created_at": 1793428800,
      "sender": { "id": 5, "username": "搬运工", "display_name": "搬运工", "avatar": "" } }
  ],
  "my_role": "author"
}
```

`my_role`：`claimant`（认领人）/ `author`（转载作者）/ `admin`。

### POST /api/claims/:id/messages · 在认领单里发消息

```json
{ "content": "原帖链接在这里：https://…" }
```

双方都能发，最多 500 字；认领处理完成后不能再发（`code: "claim_closed"`）。
返回 `{ "message": {…} }`。

### POST /api/claims/:id/approve · 同意转移作品（仅转载作者或管理员）

作品作者改成认领人，`source_type` 变回 `original` 并清空原链接与转载说明，
一楼作者同步改成认领人；同帖其他待处理认领自动作废。返回 `{ "claim": {…}, "thread": {…} }`。

### POST /api/claims/:id/reject · 拒绝认领（仅转载作者或管理员）

```json
{ "reply": "这个作品其实也是我自己的，抱歉" }
```

`reply` 可空，最多 300 字，会作为一条消息记进沟通记录。返回 `{ "claim": {…} }`。

### POST /api/claims/:id/cancel · 认领人撤回

返回 `{ "claim": {…} }`。

---

## 我的相册

### GET /api/me/uploads?page=1&per_page=24

```json
{
  "uploads": [
    { "id": 7, "url": "/uploads/img-1-....png", "thumb": "/uploads/thumbs/img-1-....png",
      "mime": "image/png", "width": 900, "height": 600, "size": 48123, "kind": "img",
      "created_at": 1793428700 }
  ],
  "pagination": { "page": 1, "per_page": 24, "total": 1, "pages": 1 }
}
```

### DELETE /api/me/uploads/:id · 删除相册图片

同时删除原图与缩略图文件（帖子里的引用会变成裂图，前端会二次确认）。

---

## 举报

### POST /api/reports · 举报楼层

```json
{ "post_id": 9, "category": "spam", "reason": "补充说明…" }
```

- 不能举报自己，同一人对同一楼层重复举报只更新分类和理由，不会重复入队
- `category` 可选，举报分类 slug，白名单：`spam`（垃圾广告/导流）、`insult`（人身攻击/辱骂）、`porn`（色情低俗）、`illegal`（违法违规）、`infringe`（侵权/盗搬）、`privacy`（泄露隐私）、`flooding`（引战/刷屏）、`other`（其他），非法值按空处理
- `reason` 最多 200 字
- 限流：每账号每小时 10 次

返回 `{ "ok": true }`，重复提交时带 `"duplicated": true`。

---

## 用户反馈

官网/论坛页脚与启动器「设置 > 关于」提交的软件问题反馈，登录后可提交，管理员在后台处理。

### POST /api/feedback · 提交反馈（需登录）

问题反馈（`type = bug`）字段与 GitHub Issue 模板（`.github/ISSUE_TEMPLATE/bug_report.yml`）一致，由服务端校验并组装成 `### 标题` 格式的正文：

```json
{
  "type": "bug",
  "app_version": "beta6",
  "platform": "Windows（x64）",
  "os_version": "Windows 11 23H2",
  "description": "启动 1.20.1 实例时闪退",
  "steps": "1. 选择实例\n2. 点启动",
  "expected": "正常进入游戏",
  "actual": "闪退回到主页",
  "logs": "（可选）导出日志的关键行",
  "screenshots": "（可选）截图链接或说明",
  "source": "web"
}
```

- 必填：`app_version`（启动器版本，1–40 字）、`platform`（运行平台，五选一：Windows（x64）/ Windows（ARM64）/ Android / 鸿蒙 HarmonyOS / 其他）、`description`（问题描述，5–800 字）、`steps`（复现步骤，2–800 字）
- 选填：`os_version`（系统版本 ≤100）、`expected` / `actual`（期望 / 实际结果 ≤400）、`logs`（日志 ≤2000）、`screenshots`（截图 / 录屏 ≤500）

功能建议（`type = feature`）只需 `description`（建议内容，5–800 字），可选 `scene`（使用场景 ≤800 字）：

```json
{ "type": "feature", "description": "希望能批量导出截图", "scene": "做整合包宣传时" }
```

- 兼容旧写法：只传 `content`（5–1000 字）也可以
- `source` 为 `web`（网页）或 `launcher`（启动器）
- 限流：每账号每小时 5 条

返回 `{ "ok": true, "id": 12 }`。

### GET /api/feedbacks?status=all&page=1 · 公开反馈列表（无需登录）

仿 GitHub Issues 列表页：所有人可见，带状态筛选与计数。`title` 为从正文提取的第一行问题描述 / 建议内容。

```json
{
  "status": "all",
  "feedbacks": [ { "id": 12, "type": "bug", "status": "open", "title": "启动 1.20.1 实例时闪退",
                   "content": "### 启动器版本\n…", "reply": "", "handled_at": 0,
                   "created_at": 1793600000, "user": { "id": 2, "username": "…", "display_name": "…" } } ],
  "counts": { "open": 3, "resolved": 1, "ignored": 0 },
  "pagination": { "page": 1, "per_page": 20, "total": 4, "pages": 1 }
}
```

`status` 支持 `all`（默认）/ `open` / `resolved` / `ignored`；`reply` 为管理员的公开回复。

### GET /api/me/feedbacks?page=1&per_page=20 · 我的反馈（需登录）

```json
{
  "feedbacks": [ { "id": 12, "type": "bug", "source": "launcher", "content": "【问题】…\n\n【复现步骤】…",
                   "app_version": "beta7",
                   "status": "open", "reply": "", "handled_at": 0, "created_at": 1793600000 } ],
  "pagination": { "page": 1, "per_page": 20, "total": 1, "pages": 1 }
}
```

`type`：`bug`（问题反馈）/ `feature`（功能建议）；`status`：`open`（待处理）/ `resolved`（已处理）/ `ignored`（已忽略）；管理员回复在 `reply`。

### GET /api/admin/feedbacks?status=open&page=1 · 反馈列表（管理员）

`status` 支持 `open` / `resolved` / `ignored` / `all`。每条带提交人 `user`（未登录提交为 null）、处理人 `handled_by` 与三种状态的 `counts`，带 `pagination`。

### PATCH /api/admin/feedbacks/:id · 处理反馈（管理员）

```json
{ "status": "resolved", "reply": "下个版本修复，感谢反馈！" }
```

`status` 为 `resolved` / `ignored` / `open`（重开），`reply` 最多 500 字、可选；处理人与处理时间自动记录。返回 `{ "ok": true, "status": "resolved" }`。

标记为 `resolved` / `ignored` 时，会自动给反馈人发一条系统通知（「您的反馈有了新回复」，正文用 `reply`，为空则用固定文案）；重新打开不通知。反馈人已注销时不发。

回复内容有变化时，还会把处理结果同时发到反馈人的注册邮箱（邮箱已验证才发，邮件里带反馈标题、管理员回复和反馈页链接）；同一回复重复处理不会重复发信，SMTP 未配置时只发站内通知。发信在后台进行，发信失败不影响处理结果。

---

## 邮件收件箱

用户把问题发到方块盒子的收件地址（默认 `support@mcblockbox.top`），论坛有两种收法：
服务器内置 SMTP 直接收（`SMTP_IN_*`，投递即入库），或按 `IMAP_*` 配置定时从外部邮箱拉取。
两种方式都写进 `mail_messages`，管理员在「管理后台 → 邮件」查看。
只收信、不回信；邮件正文截断到 `MAIL_INBOX_MAX_BODY_BYTES`，附件只记录文件名和大小。
以下接口都需要管理员权限。

### GET /api/admin/mail/status · 收信状态

```json
{ "configured": false, "address": "support@mcblockbox.top", "imap_host": "",
  "mailbox": "INBOX", "last_uid": 0, "last_checked_at": 0,
  "last_error": "", "total": 12, "unread": 3,
  "smtp_in": { "enabled": true, "listening": true, "host": "0.0.0.0", "port": 25,
               "addresses": ["support@mcblockbox.top"], "started_at": 1793600000,
               "accepted": 12, "last_error": "", "received": 12 } }
```

`configured` 只表示 IMAP 方式是否配置；`smtp_in.listening` 表示内置 SMTP 是否在监听。
两种方式可以同时开，`total` / `unread` 统计的是全部邮件。

### GET /api/admin/mail/messages?filter=unread&page=1 · 邮件列表

`filter` 支持 `unread` / `all`，缺省 `all`；按收信时间倒序，带 `counts` 与 `pagination`。
列表里的 `preview` 是正文前 140 字，`attachments` 是附件数量。

```json
{ "filter": "unread",
  "messages": [ { "id": 9, "from": { "name": "张三", "address": "zhangsan@example.com" },
                  "subject": "启动 1.20.1 实例闪退", "received_at": 1793600000,
                  "is_read": false, "size": 4321, "preview": "你好，我这边启动时……",
                  "attachments": 1 } ],
  "counts": { "total": 12, "unread": 3 },
  "pagination": { "page": 1, "per_page": 20, "total": 3, "pages": 1 } }
```

### GET /api/admin/mail/messages/:id · 邮件详情

返回纯文本 `text` 与 HTML `html`（原文，前端用沙箱 iframe 预览）、附件清单；打开时自动标记为已读。

### PATCH /api/admin/mail/messages/:id · 标记已读 / 未读

```json
{ "read": true }
```

### DELETE /api/admin/mail/messages/:id · 删除后台副本

只删后台这份记录，原邮箱里的邮件不受影响。

### POST /api/admin/mail/fetch · 立即收一轮（IMAP 方式）

```json
{ "ok": true, "configured": true, "fetched": 2, "stored": 2, "last_uid": 130, "mailbox": "INBOX" }
```

只有 IMAP 拉取方式需要它；服务器直收是投递即入库，不需要手动触发。
收信失败时返回 `{ "ok": false, "error": "…" }`（HTTP 仍是 200，错误原因会同时写进 `status.last_error`）。

---

## 内容翻译

启动器在线详情页（CurseForge / Modrinth 的模组、整合包、资源包、光影包等）的「创建翻译 / 完善翻译」。
用户把资源的简介和详细信息翻成中文提交，进审核队列，管理员通过后公开：其他用户打开同一个详情页时，
右下角翻译条会自动切到中文并显示这条人工翻译。每次提交一条记录，公开显示「最近一条审核通过的」。

### GET /api/content-translations?source=&project_id=&lang= · 获取公开翻译（无需登录）

`source`：`curseforge` / `modrinth`；`project_id`：资源在来源站的项目 id；`lang`：目标语言（目前只有 `zh-CN`，缺省同此）。

```json
{ "translation": { "source": "curseforge", "project_id": "238222", "project_name": "Just Enough Items",
  "lang": "zh-CN", "summary": "JEI 是一款物品查询与合成表查看模组", "detail_html": "<p>…</p>",
  "author_name": "某位玩家", "status": "approved", "review_note": "", "created_at": 1795276537, "updated_at": 1795276537 } }
```

还没有审核通过的翻译时 `translation` 为 `null`（HTTP 仍是 200），启动器据此回退到 AI 翻译。

### GET /api/content-translations/mine?source=&project_id=&lang= · 我的最新提交（需登录）

返回自己在该资源、该语言下的最新一条提交（含待审核 / 已驳回），「完善翻译」预填与状态展示用：

```json
{ "translation": { "summary": "…", "detail_html": "…", "status": "pending", "review_note": "", "updated_at": 1795276537 } }
```

`status`：`pending`（待审核）/ `approved`（已通过）/ `rejected`（已驳回，`review_note` 为驳回理由）。没提交过时 `translation` 为 `null`。

### POST /api/content-translations · 提交翻译（需登录，每小时 10 条）

```json
{ "source": "curseforge", "project_id": "238222", "project_name": "Just Enough Items", "lang": "zh-CN",
  "summary": "JEI 是一款物品查询与合成表查看模组", "detail_html": "<p>物品查询模组</p>",
  "source_summary": "Just Enough Items", "source_detail_html": "<p>JEI is an item and recipe viewing mod</p>" }
```

- `summary` 必填（2~500 字）；`detail_html` 可选（≤200KB，没翻译详情区就不传，公开时两项各自独立覆盖）。
- `project_name` / `source_summary` / `source_detail_html` 为审核对照用的原文快照，可选。
- 返回 `{ "ok": true, "id": 12, "status": "pending" }`，全部进审核队列。
- 违禁词命中的直接拦下（按发帖同款规则处理）。

### GET /api/admin/content-translations?status=pending&page=1 · 审核队列（管理员）

`status` 支持 `pending` / `approved` / `rejected` / `all`。每条带提交人 `user`、原文快照（`source_summary` / `source_detail_html`）、审核人 `reviewed_by` 与三种状态的 `counts`，带 `pagination`。管理后台「翻译」页签使用。

### PATCH /api/admin/content-translations/:id · 审核翻译（管理员）

```json
{ "status": "approved", "review_note": "" }
```

`status` 为 `approved` / `rejected`，`review_note` 最多 300 字（驳回时建议写理由）。返回 `{ "ok": true, "status": "approved" }`。

审核结果会以系统通知发给提交人：通过为「您的翻译已通过审核」；驳回为「您的翻译未通过审核」，正文用 `review_note`（为空则用固定文案）。提交人已注销时不发。

---

## 联机大厅

启动器在「实例助手 → 联机」里把本机开好的房间发布到大厅。房间靠心跳续命：客户端每 40 秒调一次心跳，
超过 **2 分钟**没有心跳的房间会被自动清掉（离开房间时客户端也会主动删除）。网页端只展示邀请码 / 连接地址。

### GET /api/lobby/rooms · 房间列表（公开）

查询参数：`q`（房间名 / 简介 / 房主，最多 40 字）、`core`（`terracotta` / `hongshi` / `frp` / `custom`）、
`version`（游戏版本前缀）、`page`、`per_page`（默认 30，最多 60）。

```json
{
  "rooms": [
    {
      "id": 4,
      "title": "1.20.1 原版生存",
      "description": "长期开，欢迎萌新",
      "core": "terracotta",
      "core_label": "陶瓦联机",
      "invite_code": "U/ABCD-EFGH-IJKL-MNOP",
      "address": "",
      "game_version": "1.20.1",
      "loader": "Forge",
      "mods": ["jei.jar", "sodium.jar"],
      "max_players": 8,
      "status": "waiting",
      "join_count": 12,
      "host": { "id": 2, "username": "红石工程师", "display_name": "红石工程师", "avatar": "" },
      "players": [
        { "id": 2, "username": "红石工程师", "display_name": "红石工程师", "avatar": "", "joined_at": 1793600000, "is_host": true },
        { "id": 7, "username": "Steve", "display_name": "史蒂夫", "avatar": "/uploads/img-1-x.png", "joined_at": 1793600500, "is_host": false }
      ],
      "created_at": 1793600000,
      "updated_at": 1793600120,
      "expires_in": 90,
      "mine": false
    }
  ],
  "total": 1,
  "pagination": { "page": 1, "per_page": 30, "total": 1, "pages": 1 },
  "server_time": 1793600130
}
```

- `core`：`terracotta`（陶瓦联机，用 `invite_code`）/ `hongshi`（红石联机，用 `address`）/
  `frp`（樱花或 OpenFrp 内网穿透，用 `address`）/ `custom`（直连地址）。
- `status`：`waiting`（等待中）/ `playing`（游戏中）/ `full`（人数已满）。
- `expires_in`：距离过期还有多少秒，`0` 表示已经过期（列表里不会出现）。
- `players`：正在游玩的人，房主固定排第一位（`is_host: true`），后面是通过客户端进游戏、
  还在上报的玩家（见下面的 presence 接口）；老版本客户端忽略这个字段也能正常工作。
- 登录后请求时 `mine` 表示这条房间是不是自己的；未登录一律 `false`。

### POST /api/lobby/rooms · 发布 / 更新自己的房间（需登录）

同一个账号只会保留一个房间，重复发布会覆盖上一条，并刷新心跳。

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `title` | 是 | 房间名，2–40 字 |
| `description` | 否 | 简介，最多 200 字 |
| `core` | 否 | `terracotta` / `hongshi` / `frp` / `custom`，默认 `custom` |
| `invite_code` | 二选一 | 陶瓦邀请码，最多 120 字符 |
| `address` | 二选一 | 红石 / frp 的连接地址（`主机:端口`），最多 120 字符 |
| `game_version` | 否 | 游戏版本，最多 32 字符 |
| `loader` | 否 | 加载器（`Vanilla` / `Forge` / `Fabric` / `NeoForge` / `Quilt`） |
| `mods` | 否 | 模组文件名数组，最多 80 个、单个最多 120 字符 |
| `max_players` | 否 | 1–64，默认 8 |
| `status` | 否 | `waiting` / `playing` / `full`，默认 `waiting` |

`invite_code` 与 `address` 至少要有一个，否则返回
`400 {"error": "请提供邀请码或连接地址", "code": "lobby_join_info_required"}`。
限流：同一账号每分钟 20 次。成功返回 `{ "room": { … } }`（结构同列表里的单条）。

### POST /api/lobby/rooms/:id/heartbeat · 心跳续期（需登录，仅房主）

```json
{ "status": "playing" }
```

`status` 可选，用来同步「等待中 / 游戏中 / 已满」。房间已过期或不是自己的会返回
`404 {"error": "房间已过期，请重新发布", "code": "lobby_room_gone"}`，客户端应重新发布。
成功返回 `{ "ok": true, "room": { … } }`。

### DELETE /api/lobby/rooms/:id · 关闭房间（需登录，房主或管理员）

删除后大厅里立刻看不到。房间已经过期时返回 `{ "ok": true, "removed": false }`，不报错。

### POST /api/lobby/rooms/:id/join · 记录一次加入（公开）

客户端点「一键加入」时调用，给房间的 `join_count` 加一，并返回最新房间信息
（`{ "room": { … } }`）。房间不存在或已过期返回 `404 lobby_room_gone`。
限流：同一 IP 每分钟 60 次。

### POST /api/lobby/rooms/:id/presence · 上报「我正在这个房间里玩」（需登录）

客户端进游戏后每 **40 秒**调一次，大厅详情页据此显示「正在游玩」的人。
同一个房间同一个人只记一条，`joined_at` 不会因为重新上报而变。
超过 **2 分钟**没上报就当作已经离开，房间被删除时这些记录也一起清掉。

成功返回 `{ "ok": true, "room": { … } }`（带最新的 `players`）。房间不存在或已过期返回
`404 lobby_room_gone`。限流：同一账号每分钟 40 次。

### DELETE /api/lobby/rooms/:id/presence · 结束游玩（需登录）

游戏退出 / 主动离开房间时调用，大厅里马上少一个人。返回 `{ "ok": true }`，重复调用不报错。

### GET /api/lobby/rooms/:id/comments · 房间评论（公开）

联机大厅房间详情页的评论区，每次返回最近 **50** 条，按时间正序（旧 → 新）。
房间已过期 / 已下架返回 `404 lobby_room_gone`。

```json
{
  "comments": [
    { "id": 12, "content": "原版就能进，欢迎来玩", "created_at": 1793426400,
      "is_host": true, "mine": false,
      "user": { "id": 2, "username": "房主", "display_name": "房主", "avatar": "", "role": "user" } }
  ],
  "total": 1,
  "room_id": 5
}
```

`is_host` 表示这条评论是房主自己留的；`mine` 是当前登录用户发的（未登录时恒为 `false`）。

### POST /api/lobby/rooms/:id/comments · 发表评论（需登录）

```json
{ "content": "还缺哪个模组？" }
```

`content` 1–300 字，会过违禁词检查；账号被禁言会被拦下。
成功返回 `{ "comment": { … } }`，结构同上面的评论项。
限流：同一账号每分钟 8 条（`429 rate_limited`）。

### DELETE /api/lobby/comments/:id · 删除评论（需登录）

评论者本人、该房间房主和管理员可以删，其他人返回 `404`。
成功返回 `{ "ok": true, "removed": true }`。

评论跟着房间走：房间过期下架后由数据库级联清理，不会留在大厅里。

---

## 游玩时长（启动器）

启动器在每次游戏会话结束后，把「这一局玩了多久」上报到方块盒子账号上（`user_playtime_sessions` 表），
统计页的云端累计和「我的 MC 年度报告」读的都是同一份数据，换电脑登录后能看到跨设备累计。
会话 id 由客户端生成（UUID），重复上传只会被判成重复，不会把同一段时间算两次。

### POST /api/playtime/sync · 同步游玩会话（需登录）

一次最多 200 条，只传还没同步过的会话：

```json
{
  "sessions": [
    {
      "id": "3f2a5c1e-9b6d-4a71-8e2f-0c5d7b1a4e93",
      "day": "2026-11-22",
      "start_at": 1795000000,
      "seconds": 3600,
      "instance": "1.21.9-Fabric",
      "version": "1.21.9",
      "save": "新世界",
      "hour": 20,
      "dow": 5
    }
  ]
}
```

```json
{ "ok": true, "stored": 1, "duplicates": 0, "total_seconds": 456789, "sessions": 120 }
```

- `day` 是会话结束日（客户端本地时区的 `YYYY-MM-DD`）；`start_at` 是真实开始时间（Unix 秒），
  `hour` / `dow` 按开始时间填，`dow` 为 `0=周一 … 6=周日`。
- 单条限制：`id` 1–80 位、只允许 `A-Za-z0-9_-`；`day` 必须是真实日期且在 `2010-01-01` ~ 明天之间；
  `seconds` 1–259200（上限 72 小时，防系统时间跳变）；`start_at` 从 2010 年至今 +1 天；
  `hour` 0–23、`dow` 0–6（可缺省，按 0 算）；`instance` / `version` / `save` 分别最多 80 / 40 / 60 个字。
- 不合法的条目**直接跳过**，不会让整批同步失败；已经存在的会话 id 计入 `duplicates`，不重复计时。
- `total_seconds` / `sessions` 是这次同步之后该账号的累计总秒数与总次数（含历史上报）。
- 限流：同一账号每小时 120 次（`429 rate_limited`）。

### GET /api/playtime/stats?year=2026 · 汇总与年度报告（需登录）

```json
{
  "ok": true,
  "year": 2026,
  "lifetime": 456789,
  "total_sessions": 120,
  "active_days": 45,
  "first_day": "2025-06-01",
  "last_day": "2026-11-22",
  "years": [2026, 2025],
  "year_stats": {
    "seconds": 123456,
    "sessions": 30,
    "active_days": 20,
    "first_day": "2026-01-02",
    "last_day": "2026-11-22",
    "longest": { "seconds": 14400, "day": "2026-07-01", "instance": "1.21.9-Fabric" },
    "monthly": [0, 0, 5400, 0, 0, 0, 14400, 0, 0, 0, 600, 0],
    "weekdays": [0, 0, 0, 0, 0, 3600, 0],
    "hours": [0, 0, 0, 0, 0, 0, 0, 0, 0, 14400, 0, 0, 0, 0, 0, 0, 0, 0, 0, 600, 3600, 1800, 0, 0],
    "instances": [
      { "name": "1.20.1-Forge", "version": "1.20.1", "seconds": 15000, "sessions": 2 },
      { "name": "1.21.9-Fabric", "version": "1.21.9", "seconds": 5400, "sessions": 2 }
    ]
  },
  "achievements": { "total": 57, "year": 20 },
  "medals": 12
}
```

- `lifetime` / `total_sessions` / `active_days` / `first_day` / `last_day` 是全部年份的累计，
  `years` 是有数据的年份（新→旧）。统计页的云端累计卡片用这几个字段。
- `year_stats` 是 `year` 这一年的明细：`monthly` 固定 12 项（1 月开始）、`weekdays` 固定 7 项（0=周一）、
  `hours` 固定 24 项（0 点开始），没数据的格子是 0；`instances` 按秒数倒序，最多 10 个。
- `year` 缺省为今年，非法或越界（早于 2010 / 晚于明年）时按今年算。
- 没有数据的年份不报错：数字字段为 0、数组字段是对应长度的全 0、`first_day` / `last_day` 为空串、
  `instances` 为空数组、`longest` 为 `{ "seconds": 0, "day": "", "instance": "" }`。
- `achievements.total` 是账号累计的游戏成就数，`achievements.year` 是 `earned_at` 落在该年的数量；
  `medals` 是 `user_medals` 里该年点亮的勋章数。年度报告页的「点亮成就 / 勋章」用这两个数。

---

## 用户

### GET /api/users/search?q=关键词

给「@ 自动补全」用的轻量搜索，按用户名 / 昵称匹配，最多 8 个，已封禁用户不返回。

```json
{ "users": [ { "id": 2, "username": "红石工程师", "display_name": "红石工程师", "avatar": "", "role": "user" } ] }
```

### GET /api/users/:id

```json
{
  "user": { "id": 2, "username": "小白玩家", "display_name": "小白玩家", "bio": "", "avatar": "",
            "cover": "/uploads/cover-2-1793426400000.png", "role": "user",
            "status": "active", "thread_count": 1, "post_count": 1, "created_at": 1793426400 },
  "friendship": "none",
  "following": false,
  "follower_count": 3,
  "following_count": 8,
  "threads": [ /* 最近 8 个主题 */ ],
  "replies": [ { "thread_id": 3, "thread_title": "…", "snippet": "…" } ],
  "thread_total": 1
}
```

`friendship` 只有登录时才有意义：`self`（自己）/ `none` / `outgoing`（我申请了对方）/ `incoming`（对方申请了我）/ `friends`。

`following` 表示当前登录账号是否关注了 TA（未登录恒为 `false`）；`follower_count` / `following_count` 是这个人的粉丝数与关注数，被封禁的账号不计入。

### POST /api/users/:id/follow · 关注（需登录）

关注是**单向**的，不需要对方同意，也不需要先加好友。重复关注不报错。

```json
{ "ok": true, "following": true, "follower_count": 4, "following_count": 9 }
```

不能关注自己（400）、未登录返回 401、对方已封禁按「用户不存在」处理。每分钟最多 120 次关注 / 取关操作。

### DELETE /api/users/:id/follow · 取消关注（需登录）

返回结构与关注相同，`following` 为 `false`。

### GET /api/users/:id/followers?page=1&per_page=20 · 粉丝名单

谁关注了这位用户，按关注时间倒序。

```json
{
  "users": [
    { "id": 5, "username": "红石工程师", "display_name": "红石工程师", "avatar": "",
      "bio": "…", "role": "user", "last_seen_at": 1793426400, "online": true,
      "official": false, "following": true }
  ],
  "pagination": { "page": 1, "per_page": 20, "total": 1, "pages": 1 }
}
```

`following` 表示「我是否也关注了这一行的用户」，网页和启动器据此显示关注按钮的状态。

### GET /api/users/:id/following?page=1&per_page=20 · 关注名单

这位用户关注了谁，结构与粉丝名单相同。

### GET /api/users/:id/threads?page=1&per_page=20

用户发过的主题，带 `threads` 与 `pagination`。

### GET /api/users/:id/posts?page=1&per_page=20

用户发过的回复（不含 1 楼），带所属主题标题、`total` 与分页信息。

---

## 好友与私信

好友关系是双向的：A 申请 → B 通过后才能互发私信。申请发给别人时如果对方恰好也申请过我，会直接成为好友。

每位玩家都默认带一位好友「方块盒子官方客服」（`official: true`）：不用申请、删不掉，遇到问题直接在这个会话里提问即可。管理员在管理后台的「客服消息」里以客服账号的身份回复，回复会直接出现在玩家的聊天窗口。

没登录论坛的访客也能找官方客服：启动器未登录时打开「聊天」、或者论坛聊天页未登录时，都会直接进入和官方客服的免登录会话，不需要登录 Cookie，也不会出现在好友列表里；接口见下方「官方客服（免登录）」。

### GET /api/friends · 好友页数据（一次拉全）

```json
{
  "friends": [
    { "id": 1, "username": "blockbox_support", "display_name": "方块盒子官方客服", "avatar": "",
      "last_seen_at": 1793426400, "online": false, "official": true, "unread": 0,
      "last_message": null },
    { "id": 2, "username": "红石工程师", "display_name": "红石工程师", "avatar": "",
      "last_seen_at": 1793426400, "online": true, "official": false, "unread": 1,
      "last_message": { "body": "晚上一起开黑？", "created_at": 1793426400, "mine": false } }
  ],
  "incoming": [ { "id": 7, "created_at": 1793426400, "user": { "id": 3, "username": "小白玩家", "…": "…" } } ],
  "outgoing": [ { "id": 8, "created_at": 1793426400, "user": { "id": 4, "username": "老玩家", "…": "…" } } ],
  "total_unread": 1
}
```

`online` 为最近 10 分钟内活跃。`last_message` 为空表示还没聊过。官方客服始终排在最前面，其余好友按最近联系排序；最多返回 200 个好友。响应里还带 `groups`（我参与的群聊列表，结构见下方「群聊」一节）。

### POST /api/friends/requests · 发好友申请

`user_id` 或 `username` 二选一。返回 `{ "ok": true, "status": "pending" | "friends" }`，
`friends` 表示对方之前也申请过我、已直接通过。限流：每小时 20 次。

### POST /api/friends/requests/:id/accept · 通过申请

只能处理发给自己的申请，返回 `{ "ok": true, "status": "friends", "user_id": 对方id }`。

### POST /api/friends/requests/:id/decline · 拒绝申请

### DELETE /api/friends/requests/:id · 撤回我发出的申请

### DELETE /api/friends/:userId · 删除好友

官方客服是默认好友，删除会被拒绝（400「官方客服是默认好友，不能删除」）；即使关系被手动清掉，下次打开好友页也会自动补回。

### GET /api/messages/:userId · 与某好友的私信历史

可选 `before_id`（取更早的一页）与 `limit`（默认 40，最大 100）。**调用即把对方发来的未读消息标记已读。**

```json
{
  "user": { "id": 2, "username": "红石工程师", "…": "…" },
  "messages": [ { "id": 12, "body": "好啊几点", "mine": true, "created_at": 1793426400, "read_at": 1793426410 } ],
  "has_more": false
}
```

`messages` 按时间升序。不是好友时返回 403。

### POST /api/messages/:userId · 发私信

```json
{ "body": "晚上 8 点？" }
```

内容 1–1000 字，限流：每分钟 30 条。返回 `{ "message": { "id": 13, "body": "…", "mine": true, "created_at": … } }`。

### GET /api/messages/poll · 轮询（角标 / 会话列表 / 新消息）

可选 `peer_id`（当前打开的会话）与 `after_id`（已拿到的最大消息 id）；打开的是群会话时传 `group_id` 与 `group_after_id`。不标记已读。

```json
{
  "total_unread": 2,
  "incoming_requests": 1,
  "friends": [ { "id": 2, "unread": 2, "online": true, "last_message": { "…": "…" } } ],
  "groups": [ { "id": 1, "name": "周末开黑群", "unread": 3, "last_message": { "…": "…" } } ],
  "messages": [ { "id": 14, "body": "就现在？", "mine": false, "created_at": 1793426500, "read_at": 0 } ],
  "group_messages": [ { "id": 5, "body": "来了来了", "mine": false, "sender": { "id": 2, "…": "…" } } ]
}
```

`friends` 字段与 GET /api/friends 相同（含头像昵称，新好友出现时可以直接补进列表）；`groups` 同样每次全量返回。限流：每分钟 240 次。

---

## 群聊

基础版群聊：从自己的好友里挑人建群（最多 50 人含群主），群里可以发文字 / 图片 / 回复引用，自己 10 分钟内的消息可撤回。建群时可选群图标（内置表情或上传的图片）；没有进群审批，群里任何成员都能邀请自己的好友进来；群主退出即解散（群和消息一并删除）。

群消息的字段与私信一致（`kind` / `body` / `image` / `reply_to` / `mine` / `created_at`），额外多一个 `sender` 对象（`id` / `username` / `display_name` / `avatar`），客户端用来在气泡上方显示发言人。群消息没有已读回执，未读数按「自己入群记录里的 `last_read_id` 指针」计算。

### POST /api/groups · 建群（需登录）

```json
{ "name": "周末开黑群", "avatar": "🎮", "member_ids": [2, 3, 5] }
```

`name` 1–20 字；`member_ids` 1–49 个，必须都是自己的好友（不是好友或已封禁的自动跳过，一个都没有时返回 400）。自己自动进群并成为群主。`avatar` 可选：一个表情（最多 8 个字符，不能带空格），或先 `POST /api/upload` 拿到的站内图片地址（`/uploads/…`）；不传或空串表示按群名首字显示。限流：每小时 10 次。

返回 `{ "group": { "id": 1, "name": "周末开黑群", "avatar": "🎮", "owner_id": 1, "member_count": 4, "unread": 0, "last_message": null } }`。

### POST /api/groups/:id/members · 邀请好友进群（需登录，仅成员）

```json
{ "member_ids": [6, 7] }
```

群里**任何成员**都能邀请自己的好友：`member_ids` 必须都是自己的好友（不是好友、已封禁或已在群里的自动跳过）；群总人数上限 50，超出部分自动截断。官方全用户群直接返回 400。限流：每小时 20 次。

成功后新成员的已读指针推到入群前的最新消息（历史随时能翻，但旧消息不计未读），并向群里发一条 `kind: "system"` 的系统消息（如 `张三 邀请 李四、王五 加入了群聊`）。返回 `{ "ok": true, "added": 2, "member_count": 6 }`。

### GET /api/groups/:id/messages · 打开群会话（需登录，仅成员）

可选 `before_id`（取更早的一页）与 `limit`（默认 40，最大 100）。**调用即把已读指针推到最新消息。**

返回 `{ "group": {…}, "members": [ { "id": 2, "display_name": "红石工程师", "owner": false, "…": "…" } ], "messages": […], "has_more": false }`。`members` 按入群先后排序，`owner` 标记群主。不是成员返回 403，群不存在 / 已解散返回 404。

### POST /api/groups/:id/messages · 发群消息（需登录，仅成员）

```json
{ "body": "晚上 8 点老地方" }
```

与发私信同款：文字 1–1000 字；图片传 `{ "kind": "image", "image": "/uploads/…", "body": "可选附言" }`；`reply_to` 只能引用本群消息。限流：每分钟 30 条。返回 `{ "message": {…} }`。

### DELETE /api/group-messages/:id · 撤回群消息（需登录）

只能撤回自己 10 分钟内发出的消息，消息变为「已撤回」占位。

### DELETE /api/groups/:id · 退出群聊（需登录，仅成员）

## 官方客服（免登录）

没登录论坛的访客（启动器或论坛聊天页未登录时）也能直接找官方客服。下面三个接口不需要登录 Cookie、不用先加好友；凭证是保存在本机的一段随机口令（`token`），只通过 POST 请求体传，不放进 URL，所以不会出现在访问日志里。服务端只保存口令的哈希。官方客服回复后，访客下一次 `poll` 就能收到。

### POST /api/support/guest/session · 打开 / 找回免登录会话

请求 `{}`，或者带上上次保存的 `{ "token": "…" }`。没有口令或口令失效时签发一个新口令；带有效口令时继续同一段会话。

```json
{
  "token": "…",
  "support": { "id": 1, "username": "blockbox_support", "display_name": "方块盒子官方客服", "official": true }
}
```

新开 / 找回会话按来源 IP 限流：每小时 60 次（带有效口令的不计次）。

### POST /api/support/guest/poll · 拉免登录客服消息

请求体（后三项都可省）：`{ "token": "…", "after_id": 0, "before_id": 0, "limit": 60 }`。

- `after_id > 0`：拉这条之后的新消息（轮询用，按时间升序，一次最多 50 条）
- `before_id > 0`：往前翻一页更早的消息
- 两者都为 0：取最近一页

返回：

```json
{
  "support": { "id": 1, "username": "blockbox_support", "display_name": "方块盒子官方客服", "official": true },
  "messages": [ { "id": 3, "kind": "text", "body": "您好，请先把启动器更新到最新版。", "mine": false, "created_at": 1793426500, "read_at": 1793426501 } ],
  "has_more": false
}
```

`mine` 表示是不是访客自己发的；调用即把客服发来的未读消息标记已读，并刷新最近活跃。轮询按会话限流：每分钟 240 次。

### POST /api/support/guest/messages · 访客发消息

请求 `{ "token": "…", "body": "…" }`，内容 1–1000 字。返回 `{ "message": { "id": 4, "kind": "text", "body": "…", "mine": true, "created_at": 1793426600 } }`。

限流：每个免登录会话每分钟 20 条，同一来源 IP 每 10 分钟 120 条。

口令失效（比如服务端数据被清过）时 `poll` / `messages` 回 `401`，并带 `code: "guest_session_invalid"`；客户端重新调用 `session` 换新口令即可。

普通成员退出返回 `{ "ok": true, "dissolved": false }`；群主退出即解散，返回 `{ "ok": true, "dissolved": true }`。

---

## 板块

### GET /api/boards

```json
{
  "boards": [
    { "id": 1, "slug": "general", "name": "综合讨论", "description": "…", "icon": "💬",
      "thread_count": 12, "post_count": 34, "last_thread": { "id": 7, "title": "…" } }
  ],
  "stats": { "users": 4, "threads": 3, "posts": 3, "online": 4, "new_users": 4, "newest_user": {…} }
}
```

`online` 指 15 分钟内活跃过的用户数。

### GET /api/boards/:slug?sort=latest|new|hot&tag=优化&page=1&per_page=25

返回 `{ "board": {...}, "threads": [...], "pagination": {...} }`。默认板块 slug：
`general` `help` `guide` `plugin` `feedback` `chat`。

---

## 主题

### GET /api/threads?sort=latest|new|hot&tag=优化&page=1&per_page=20

全站主题列表（首页用）。`tag` 可选，按标签筛选。

`sort=hot` 登录后是**每个账号单独算的定制推流**（响应里 `personalized: true`）：
按这个账号近 90 天点赞、收藏、评论过的板块和标签，以及 TA 关注的作者，对公共热榜重排；
未登录时退回公共热榜（`personalized: false`），板块页 / 个人主页的 `hot` 仍是公共顺序。

公共推流算法本身也不是简单的「浏览 + 回复」：

- 互动分由浏览量、回复数、点赞、评论、收藏、打赏加权组成，各项都取对数，浏览量不会一家独大；
- 整体按 7 天半衰，老帖自动让位，新帖有 1 分冷启动底分；
- 打赏是单独的助推，每条按 2 天半衰、最多计 15 分；打赏的方块会转给作者；
- 同一个作者在热榜里最多占 2 个位置（置顶帖不受限），避免刷榜。

### GET /api/tags

标签云：管理员设为「推荐」的标签排在前面（`featured: true`），其余按使用次数排序，最多 20 个。

```json
{ "tags": [ { "tag": "优化", "n": 3, "featured": true } ] }
```

### GET /api/threads/:id?page=1&per_page=20

```json
{
  "thread": {
    "id": 1, "title": "…", "pinned": false, "locked": false, "views": 3, "reply_count": 4,
    "board": {…}, "author": {…}, "created_at": 1793426400,
    "tags": ["优化", "1.20.4"], "bookmarked": true
  },
  "posts": [
    {
      "id": 1, "floor": 1, "parent_post_id": null, "content": "原文（Markdown）",
      "likes": 3, "liked": true, "children_count": 2,
      "children": [
        { "id": 8, "floor": 2, "parent_post_id": 1, "content": "楼中楼内容", "likes": 1, "liked": false }
      ],
      "author": {…}, "deleted": false
    }
  ],
  "pagination": { "page": 1, "per_page": 20, "total": 2, "pages": 1 }
}
```

- `posts` 只含**顶层楼层**（`parent_post_id: null`），分页按顶层楼层算
- 楼中楼放在父楼层的 `children` 里；`children_count` 是不含已删除楼层的数量
- 挂了插件的主题多一个 `plugin` 对象，挂了投影的多一个 `schematic` 对象；
  资源帖的讨论走评论（`comment_count`），`reply_count` 只记楼层
- `liked` / `bookmarked` 需要带登录 Cookie，未登录时是 `false`
- `tip_points` 是这个帖子累计收到的打赏方块（打赏会转给作者，同时提升推流）
- 同一 IP 对同一主题 10 分钟内只计一次浏览量

### POST /api/threads · 发主题

```json
{ "board": "help", "title": "启动报 Java 找不到", "content": "正文，支持 Markdown", "tags": ["优化", "1.20.4"] }
```

`board` 可以写 slug 或板块 id，不写默认 `general`；标题 2–80 字，正文 2–20000 字；
`tags` 最多 4 个、每个最多 12 字。返回 `{ "id": 12, "thread": {...} }`。限流：每账号每小时 6 帖。

### PATCH /api/threads/:id · 改标题 / 改标签

```json
{ "title": "新标题", "tags": "优化,低配" }
```

传 `tags`（数组或逗号分隔字符串）会整体替换标签。作者本人或管理员可用。

### DELETE /api/threads/:id · 删主题（软删除）

作者本人或管理员可用，同时清掉搜索索引、通知和待处理举报，并重算板块计数。

### POST /api/threads/:id/bookmark · 收藏 / 取消收藏

不传 body 就是切换，返回 `{ "bookmarked": true }`。

### POST /api/threads/:id/tip · 打赏（方块转给作者，并提升帖子推流）

```json
{ "amount": 10 }
```

- `amount` 取 2～10 的整数，从当前账号的方块余额里扣，扣掉的方块原样转给帖子作者；
- 打赏同时给这个帖子加一段按 2 天半衰的推流助推（最多计 15 分），和以前一样；
- 自己的帖子不能打赏自己，返回 400 `tip_self`；
- 返回 `{ "ok": true, "amount": 10, "points": 20, "tip_points": 10 }`，
  `points` 是扣完后的余额，`tip_points` 是这个帖子累计收到的打赏；
- 热榜缓存会立即失效，打赏后刷新 `sort=hot` 就能看到名次变化；限流：每账号每小时 30 次。

### GET /api/me/bookmarks?page=1&per_page=20

我收藏的主题，返回 `{ "threads": [...], "pagination": {...} }`。

### POST /api/me/content-favorites · 收藏启动器在线资源

启动器「资源」页的收藏（模组 / 整合包等，CurseForge / Modrinth），跟论坛帖子收藏相互独立。

```json
{ "source": "curseforge", "remote_id": "12345", "content_type": "Mod",
  "meta": { "name": "JEI", "chineseName": "...", "iconUrl": "...", "author": "..." } }
```

- `source` 仅支持 `curseforge` / `modrinth`；`meta` 是客户端资源快照，最大 8KB
- 同一资源重复收藏会刷新 `content_type` / `meta`，返回 `{ "ok": true }`

### GET /api/me/content-favorites?page=1&per_page=20

我收藏的在线资源，返回 `{ "items": [{ "source", "remote_id", "content_type", "meta", "created_at" }], "pagination": {...} }`，按收藏时间倒序。

### DELETE /api/me/content-favorites/:source/:remote_id

取消收藏一个在线资源，返回 `{ "ok": true }`；不存在返回 404。

### POST /api/me/content-favorites/bulk · 批量补传

登录后对账用：body 为 `{ "items": [上面的单条格式] }`（单次最多 200 条），只插入云端缺失的，返回 `{ "added": N }`。

---

## 回复

### POST /api/threads/:id/posts

```json
{ "content": "回复内容" }
{ "content": "这是楼中楼", "reply_to": 12 }
```

- `reply_to` 传父楼层 id 就是**楼中楼**；如果回复的是别人的楼中楼，会挂到同一个父楼层下（固定两层结构）
- 不传 `reply_to` 是普通楼层，楼层号照常递增
- 返回 `{ "post": { "parent_post_id": 12, ... }, "thread_id": 1 }`
- 帖子锁定后只有管理员能回复。限流：每账号 5 分钟 12 条

### POST /api/posts/:id/like · 点赞 / 取消点赞

不传 body 就是切换，返回 `{ "liked": true, "likes": 3 }`。

### GET /api/me/likes?page=1&per_page=20 · 我赞过的

```json
{
  "likes": [
    { "post_id": 9, "thread_id": 4, "floor": 2,
      "thread_title": "…", "board": { "slug": "guide", "name": "教程与分享" },
      "snippet": "被点赞楼层的摘要", "liked_at": 1793428700, "post_created_at": 1793428600,
      "author": { "id": 2, "username": "红石工程师", "display_name": "红石工程师", "avatar": "" } }
  ],
  "pagination": { "page": 1, "per_page": 20, "total": 1, "pages": 1 }
}
```

### PATCH /api/posts/:id · 改回复

`{ "content": "新内容" }`，作者本人或管理员，会累加 `edit_count`（前端显示“已编辑”）。

### DELETE /api/posts/:id · 删回复（软删除）

楼层保留占位，不会跳号。删顶层楼层时，它下面的楼中楼一起不再展示。

---

## 搜索

### GET /api/search?q=关键词&board=help&page=1&per_page=20

```json
{
  "query": "Java",
  "results": [ { "id": 1, "title": "…", "board": {…}, "snippet": "…命中片段…" } ],
  "pagination": { "page": 1, "per_page": 20, "total": 1, "pages": 1 }
}
```

匹配标题与正文，`q` 最长 60 字符，支持中文两字检索；`board` 可选，用于限定板块。限流：每 IP 每分钟 40 次。

---

## 管理（都需要管理员）

### GET /api/admin/overview

站点统计、全部板块、最近 10 个用户 / 主题 / 回复。

### GET /api/admin/visits?days=30

访问数据：浏览量（PV）、访客数（UV）、日活、月活。

- 只统计真实打开的 HTML 页面，`/api/*` 接口、`/uploads`、`/assets` 静态资源、管理后台、人机验证页（`/verify.html`）和常见爬虫都不计入。
- 访客按「IP + 浏览器标识」的哈希去重，库里不存原始 IP；同一台设备换浏览器算两个人。
- 明细保留 `VISIT_RETENTION_DAYS`（默认 400）天，`days` 最多取 365。

```json
{
  "range_days": 30,
  "retention_days": 400,
  "summary": {
    "today":     { "pv": 128, "uv": 26, "users": 8, "new_visitors": 4 },
    "yesterday": { "pv": 96,  "uv": 21, "users": 7 },
    "week":      { "pv": 720, "uv": 88, "users": 19 },
    "month":     { "pv": 3100, "uv": 210, "users": 43 },
    "total":     { "pv": 9800, "uv": 460, "last_seen_at": 1793451200 },
    "peak":      { "day": "2026-10-20", "pv": 231 },
    "online": 5
  },
  "series": [{ "day": "2026-10-03", "pv": 42, "uv": 11 }],
  "hours": [{ "hour": 0, "pv": 3, "uv": 2 }],
  "pages": [{ "path": "/thread.html", "label": "帖子页", "pv": 1200, "uv": 160 }]
}
```

`summary.today.uv` 即日活（DAU），`summary.month.uv` 是近 30 天去重访客（月活 MAU）。
`series` 一定包含请求范围里的每一天（没有访问的补 0），`hours` 固定 24 条。

### GET /api/admin/users?q=&page=1&per_page=30

用户列表（含邮箱与状态）。

### PATCH /api/admin/users/:id

```json
{ "role": "admin" }                          // 设为管理员（"user" 降回成员）
{ "role": "moderator" }                      // 设为次级管理员（"user" 降回成员）
{ "status": "muted",                          // 禁言：勾选禁止内容 + 理由 + 时长
  "mute_scope": "thread,reply",               // 禁止内容：thread 发帖 / reply 回复 / dm 私信，全选等于 "all"
  "mute_reason": "连续发广告",                 // 理由，最多 100 字，会显示给被禁言的人
  "mute_hours": 24 }                          // 时长：>0 从现在起算小时数，0 表示永久（手动解除）
{ "status": "banned" }                       // 封禁，同时踢下线（后台界面已不提供，接口仍保留）
{ "status": "active" }                       // 恢复正常 / 解除禁言（禁言信息一并清空）
```

不能修改自己的角色，也不能禁言自己。次级管理员可以做这里的所有事，唯独不能改任何人的 `role`（改角色仅限管理员）。

禁言到期后，用户下次被管理后台读到时自动恢复成 `active`；到期前也可以随时用 `status: "active"` 提前解除。

角色取值：`user`（成员）/ `moderator`（次级管理员）/ `admin`（管理员）。

### POST /api/admin/users/:id/notify · 给用户发系统通知（管理员）

```json
{ "title": "来自管理团队的消息", "body": "你反馈的问题已在 beta8 修复。" }
```

`title` 最多 60 字、可选（默认「来自管理团队的消息」）；`body` 必填，最多 500 字。内容以 `system` 类型系统通知进入对方的通知中心（启动器账号页通知页签 / 网页通知页），每条独立展示。限流：每管理员每小时 60 次。

### 官方客服

官方客服账号在论坛第一次启动时自动创建（用户名默认 `blockbox_support`，可用 `SUPPORT_USERNAME` 改），并自动成为所有玩家的好友。玩家在聊天页给它发私信，未登录的访客在启动器或论坛聊天页也能直接给它发消息（见上方「官方客服（免登录）」）。管理员通过下面的接口在后台查看和回复。

### GET /api/admin/support/overview · 客服会话列表

```json
{
  "support": { "id": 1, "username": "blockbox_support", "display_name": "方块盒子官方客服", "official": true },
  "conversations": [
    {
      "user": { "id": 7, "username": "小白玩家", "display_name": "小白玩家", "avatar": "", "online": false, "official": false, "status": "active" },
      "unread": 2,
      "last_message": { "id": 14, "body": "启动报错了", "kind": "text", "created_at": 1793426500, "mine": false }
    }
  ],
  "guests": [
    {
      "guest": { "id": 3, "username": "guest_3", "display_name": "未登录访客 #3", "avatar": "", "online": true, "last_seen_at": 1793426500 },
      "unread": 1,
      "last_message": { "id": 21, "body": "登录不了怎么办？", "kind": "text", "created_at": 1793426510, "mine": false }
    }
  ],
  "unread_total": 3
}
```

`conversations` 只列和客服有过私信往来的玩家，`guests` 只列发过消息的未登录访客；两份都按最后一条消息倒序，`unread_total` 两边一起算。`last_message.mine` 表示最后一条是不是客服自己发的。

### GET /api/admin/support/guests/:guestId · 打开一段未登录访客会话

可选 `before_id`（取更早的消息）与 `limit`（默认 60，最大 100）。返回 `guest`（未登录访客卡片，含 `display_name` / `online` / `last_seen_at`）、`messages`（按时间升序，`mine` 是客服视角）、`has_more`。

**调用即把访客发来的未读消息标记已读。**

### POST /api/admin/support/guests/:guestId · 以客服身份回复未登录访客

请求 `{ "body": "…" }`，内容 1–1000 字。回复写进免登录会话，访客下一轮轮询即收到。返回 `{ "message": { "id": 22, "body": "…", "mine": true, "created_at": … } }`。

### GET /api/admin/support/conversations/:userId · 打开一位玩家的会话

可选 `before_id`（取更早的消息）与 `limit`（默认 60，最大 100）。返回 `user`、`messages`（按时间升序）、`has_more`。

**调用即把这位玩家发给客服的未读消息标记已读。**

### POST /api/admin/support/conversations/:userId · 以客服身份回复

```json
{ "body": "请把启动日志发给我们看看。" }
```

内容 1–1000 字。回复直接写进私信表，发送者就是官方客服账号；玩家聊天页最长约 4 秒后轮询到。返回 `{ "message": { "id": 15, "body": "…", "mine": true, "created_at": … } }`（`mine` 是客服视角）。

### GET /api/admin/reports?status=open

审核队列。`status` 取 `open`（默认）/ `resolved` / `ignored`。
楼层举报（`reports`）和资源帖评论举报（`comment_reports`）合并成同一份列表，
按时间倒序，用 `kind` 区分：`"post"` 是楼层，`"comment"` 是评论。

```json
{
  "status": "open",
  "reports": [
    {
      "kind": "post", "id": 3, "post_id": 9, "comment_id": null, "thread_id": 4, "floor": 2,
      "category": "spam", "reason": "广告", "status": "open", "created_at": 1793428700,
      "thread_title": "…", "post_deleted": false, "thread_deleted": false,
      "excerpt": "被举报楼层的正文摘要",
      "author": { "id": 2, "username": "红石工程师" },
      "reporter": { "id": 3, "username": "整合包爱好者" }
    },
    {
      "kind": "comment", "id": 1, "post_id": null, "comment_id": 2, "thread_id": 9, "floor": null,
      "category": "", "reason": "刷屏", "status": "open", "created_at": 1794668124,
      "thread_title": "中世纪小镇投影", "post_deleted": false, "thread_deleted": false,
      "excerpt": "被举报评论的正文摘要",
      "author": { "id": 2, "username": "红石工程师" },
      "reporter": { "id": 5, "username": "…" }
    }
  ],
  "counts": { "open": 2, "resolved": 0 }
}
```

### PATCH /api/admin/reports/:id · 处理举报

```json
{ "status": "resolved", "delete_post": true }   // 删掉被举报楼层并标记已处理
{ "status": "ignored" }                          // 只是忽略
{ "status": "open" }                             // 重新打开
{ "kind": "comment", "status": "resolved", "delete_post": true }   // 处理评论举报
```

`delete_post` 会软删除该楼层、减掉主题回复数、重算板块计数，并清掉指向它的通知；
处理评论举报时传 `kind: "comment"`，`delete_post` 会把那条评论软删除。
`id` 在两套表里各自独立，**必须带 `kind` 才能定位评论举报**。

标记为 `resolved` / `ignored` 时自动给举报人发一条系统通知回告处理结果（删帖 / 已处理 / 已忽略对应不同文案）；重新打开不通知。举报人已注销时不发。

### GET /api/admin/banned-words · 违禁词列表

```json
{
  "words": [
    {
      "id": 3, "word": "代练广告", "reason": "宣传代练 / 卖号",
      "ban_hours": 24, "enabled": true,
      "hits": 5, "last_hit_at": 1793428700,
      "created_by": "红石工程师", "created_at": 1793420000
    }
  ],
  "limit": 200,
  "max_hours": 8760
}
```

`ban_hours` 是命中后自动禁言的时长，`0` 表示永久（需要管理员手动解除）。

### POST /api/admin/banned-words · 新增违禁词

```json
{ "word": "代练广告", "reason": "宣传代练 / 卖号", "hours": 24 }
```

违禁词 1–30 字且不能重复，原因最多 100 字（会显示给被禁言的人），`hours` 取 0–8760。返回 `{ "word": { … } }`。

### PATCH /api/admin/banned-words/:id · 改词 / 改理由 / 改时长 / 停用启用

`word`、`reason`、`hours`、`enabled` 任选其一，例如 `{ "enabled": false }` 表示暂时不生效。

### DELETE /api/admin/banned-words/:id · 删除违禁词

只删规则，不会解除已经因为这条规则被禁言的账号。

### 违禁词是怎么生效的

发主题（`POST /api/threads`，标题与正文一起查）、改标题、回复、改回复时都会比对生效中的违禁词（不分大小写，忽略零宽字符）。命中后：

- 内容不写入库，接口返回 `403`，`code` 为 `banned_word`，`error` 里带违禁词与违禁原因，客户端直接展示即可；
- 普通玩家按该规则的 `ban_hours` 自动禁言：`status` 变 `muted`、`mute_scope` 为 `all`、`mute_reason` 就是违禁原因、`mute_by` 为「自动审核（违禁词）」，到期由后台自动恢复（`ban_hours` 为 0 时不会自动恢复）；命中计数累加到 `hits`，并给本人发一条系统通知；
- 管理员 / 次级管理员照样拦内容，但不会被自动禁言；
- 已经在禁言或封禁中的账号只拦内容，不重复处罚，也不会缩短原来的处罚；
- 修改标题 / 修改回复时如果内容没变（只改标签之类），不会重新比对。

违禁词只查公开的帖子内容，私信和群聊不拦。

### PATCH /api/admin/threads/:id

```json
{ "pinned": true }        // 置顶 / 取消
{ "locked": true }        // 锁定 / 解锁
{ "board": "chat" }       // 换板块
```

### POST /api/admin/boards · 新增板块

```json
{ "slug": "modpack", "name": "整合包", "description": "整合包相关", "icon": "📦", "sort_order": 70 }
```

`slug` 只能是小写字母 / 数字 / 短横线，2–31 位且唯一。

### PATCH /api/admin/boards/:id

`name`、`description`、`icon`、`sort_order` 任选。

### DELETE /api/admin/boards/:id

板块里还有主题时会被拒绝。

### POST /api/admin/rescan

按实际数据重算板块与用户计数（数据看着不对时用）。

### GET /api/admin/tags · 标签管理列表

```json
{
  "tags": [ { "tag": "优化", "count": 3, "featured": true, "sort_order": 0 } ],
  "featured": ["优化"]
}
```

### POST /api/admin/tags/feature · 推荐 / 取消推荐

```json
{ "tag": "优化", "featured": true, "sort_order": 10 }
```

推荐标签会出现在首页标签云的前面；`sort_order` 小的排前面。

### POST /api/admin/tags/merge · 合并标签

```json
{ "from": ["优化", "优化设置"], "to": "优化" }
```

把 `from` 里的标签全部换成 `to`（帖子不会丢），返回 `{ "ok": true, "into": "优化", "threads": 5 }`。
如果这些标签之前是推荐状态，会一起迁移到新标签上。

### POST /api/admin/tags/delete · 删除标签

```json
{ "tag": "优化" }
```

从所有帖子上移除该标签，并取消推荐，返回 `{ "ok": true, "tag": "优化", "removed": 3 }`。

---

## 站内公告（公开）

### GET /api/app/important-announcement

管理后台「启动重要公告」里当前生效的那一条。官网与论坛每个页面打开时都会来取它弹窗显示，
启动器也可以用同一个接口拿到同样的内容。

```json
{
  "important": {
    "id": "n7",
    "title": "维护通知：今晚 22:00 停机升级",
    "content": "## 维护时间\n- 今晚 **22:00 – 23:30** 停机升级",
    "date": "2026-11-08",
    "link": "https://mcblockbox.top/download.html"
  }
}
```

没发布过（或已下线 / 已删除）时返回 `{ "important": null }`。

- 匿名可读，不需要登录，也不走人机验证（和 `/api/app/releases` 一样）。
- `content` 是后台填写的 Markdown 原文，换行原样保留；`link` 只在后台填了地址时出现，只可能是 `http(s)://` 完整地址或 `/` 开头的站内路径。
- 同一时间最多一条生效：后台发布新公告会自动把旧的下线，重新上线旧公告则会顶替当前那条。

---

## 问卷调研（管理后台 + 方块盒子启动器）

管理后台「问卷」页签发起，启动器在窗口右下角弹窗填答。题型：`single` 单选、`multiple` 多选、
`text` 单行文本、`textarea` 多行文本、`rating` 1–5 星评分。答案里的选项存的是选项下标，发布后不能改题目。
同一时间只有一份 `active`（进行中）问卷；登录用户按 `user_id`、未登录按启动器本机的 `client_id` 去重，
两份都交过只看其中任意一份。接口都在 `/api/app/` 下，免登录、免人机验证。

### GET /api/app/surveys/active?client_id=…

取当前进行中的问卷。`client_id` 是启动器生成并缓存的 UUID；不登录也能取。已经交过卷时 `survey` 为 `null`。

```json
{
  "survey": {
    "id": 7,
    "title": "方块盒子体验调研",
    "description": "两分钟说说你的使用感受",
    "questions": [
      { "id": "q1", "type": "single", "title": "主要玩哪个版本？", "description": "", "required": true,
        "options": ["Java 版", "基岩版", "两个都玩"], "max_length": 0, "max": 0 },
      { "id": "q2", "type": "textarea", "title": "其它建议", "description": "", "required": false,
        "options": [], "max_length": 2000, "max": 0 },
      { "id": "q3", "type": "rating", "title": "整体满意度", "description": "", "required": true,
        "options": [], "max_length": 0, "max": 5 }
    ],
    "updated_at": 1790000000,
    "published_at": 1790000000
  },
  "submitted": false
}
```

没有进行中的问卷、或当前客户端已交卷时返回 `{ "survey": null, "submitted": false|true }`。

### POST /api/app/surveys/:id/responses

`Content-Type: application/json`。请求体：

```json
{ "client_id": "启动器本机 UUID",
  "answers": [
    { "id": "q1", "value": 0 },
    { "id": "q2", "value": "希望启动更快" },
    { "id": "q3", "value": 4 }
  ] }
```

`value` 的类型：单选为选项下标整数；多选为下标数组；评分为 1–5 的整数；文本为题面字符串。
必答题没有回答、下标越界、评分超出范围、同账号 / 同客户端重复提交时返回 4xx，`error` 可直接展示给用户。
成功返回 `{ "ok": true, "message": "问卷已提交，感谢你的反馈" }`。

### 管理端

| 接口 | 用途 |
| --- | --- |
| `GET /api/admin/surveys` | 问卷列表，带 `question_count` / `response_count` / `active_id` |
| `POST /api/admin/surveys` | 新建，`{ title, description, questions, status: "draft"|"active" }`；直接发 `active` 会自动结束当前进行中的问卷 |
| `PATCH /api/admin/surveys/:id` | 改草稿的 `title` / `description` / `questions`；或 `{ status: "active"|"closed"|"draft" }` 发布 / 结束 / 退回编辑 |
| `DELETE /api/admin/surveys/:id` | 删除问卷和它的答卷 |
| `GET /api/admin/surveys/:id/responses` | 汇总 `total`、每题的 `summary` 和最近 500 条明细 `responses` |

汇总格式：单选题 / 多选题的 `options` 每项是 `{ label, count, percent }`；评分题的 `average` 是平均分、
`options` 是 1–5 星各档人数；文本题的 `answers` 是最近 500 条文字回答（最多显示前 100 条）。
草稿允许改题目；已经发布过的问卷不能再改，只能结束或重新发布（已经提交过的人不会重复收到）。

---

## 启动器诊断（公开，匿名）

启动器的崩溃上报和匿名使用统计。两者都挂在 `/api/app/` 下：免登录、免人机验证，
服务端只认客户端随机生成的 `install_id`（UUID），不关联论坛账号。崩溃报告需要用户
明确同意才会上传；匿名统计在客户端默认关闭。上传前客户端会用日志脱敏规则隐藏
用户名、用户目录、邮箱、IP、令牌。

### POST /api/app/crash-reports

请求体（JSON，正文上限 256 KB，服务端会截断超长字段）：

| 字段 | 说明 |
| --- | --- |
| `report_id` | 客户端生成的报告号；同一设备重复提交按它去重 |
| `install_id` | 匿名设备标识 |
| `app_version` / `platform` / `os` / `os_version` / `arch` / `locale` | 版本与系统信息 |
| `reason` | `unhandled_exception` / `std::terminate` / `qFatal` / `SIGSEGV` / `unexpected_exit` |
| `signal` / `exception_code` / `fault_module` / `thread` | 崩溃现场 |
| `phase` / `page` | 崩溃时阶段与页面标识（不含实例名） |
| `uptime_seconds` / `crash_time` | 已运行时长 / 崩溃时间戳 |
| `stack` / `log_tail` / `context` | 调用栈、最后一段运行日志、附加信息（已脱敏） |

返回：`{ ok, duplicate, id }`。同一设备的同一 `report_id` 重复提交时 `duplicate=true`，不会重复入库。

### POST /api/app/telemetry

一批事件 + 本次会话的设备信息。单次最多 120 条事件，服务端按 IP 和设备各限流
240 次/小时。

```json
{
  "install_id": "…",
  "session_id": "…",
  "app_version": "beta10",
  "platform": "win64",
  "os": "Windows",
  "os_version": "10.0.22631",
  "arch": "x86_64",
  "locale": "zh_CN",
  "events": [
    { "name": "app_start", "ts": 1795764000, "props": { "form_factor": "desktop" } },
    { "name": "page_view", "ts": 1795764010, "props": { "page": "home" } },
    { "name": "app_exit", "ts": 1795764125, "props": { "duration_seconds": 125 } }
  ]
}
```

返回：`{ ok, accepted }`。服务端把同一 `install_id` 的启动次数、会话时长累计到
`app_installations`，明细事件写入 `app_telemetry_events`；页面访问的 `props.page`
会单独存进 `target`，方便按页面聚合。

### 管理端

- `GET /api/admin/crash-reports?status=new|investigating|fixed|ignored|all&page=1`
- `GET /api/admin/crash-reports/:id`（完整调用栈 / 日志）
- `PATCH /api/admin/crash-reports/:id`，body `{ status, note }`
- `GET /api/admin/diagnostics/summary?days=7|30|90`（活跃设备、启动次数、平均会话、
  版本 / 平台分布、热门页面、事件排行、崩溃统计与 14 天趋势）

## 健康检查

### GET /api/health

```json
{ "ok": true, "service": "blockbox-forum", "version": "0.1.0", "time": 1793426400 }
```

不需要登录，适合给监控 / 反向代理探活。

---

## 完整调用示例（Node.js 22 自带 fetch）

```js
const base = 'http://127.0.0.1:3210';
let cookie = '';

async function call(method, path, body) {
  const res = await fetch(base + path, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const setCookie = res.headers.get('set-cookie');
  if (setCookie) cookie = setCookie.split(';')[0];
  return res.json();
}

await call('POST', '/api/auth/login', { username: 'admin', password: 'admin123' });
const { id } = await call('POST', '/api/threads', {
  board: 'feedback',
  title: '来自启动器的反馈',
  content: '这里是正文',
});
console.log('新主题 id：', id);
```
