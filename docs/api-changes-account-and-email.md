# API 变更说明 · 账号自助修改与邮箱验证

面向客户端前端（iOS `reachnews-client`）。**2026-11-25 实测**：以临时数据库启动 `src/server.mjs`，逐端点发真实请求，下面所有状态码、字段与 `message` 文本都来自实际响应。

- 后端 `reachapi.niuma.art`
- 本文只讲**本次变更**；注册与分级部分见 [api-changes-invite-registration.md](./api-changes-invite-registration.md)

---

## 一、总览

这次交付两组：

**A. 你们文档里要的三个接口** —— 全部实现，可直接接

| 端点 | 状态 |
|---|---|
| `PATCH /api/v1/me` 改昵称 | ✅ 已实现 |
| `POST /api/v1/me/password` 改密码 | ✅ 已实现 |
| `DELETE /api/v1/me/avatar` 删头像 | ✅ 已实现 |

**B. 新增的邮箱验证与图形验证码** —— 会**改变注册的请求体**

| 端点 | 说明 |
|---|---|
| `POST /api/v1/auth/email-code` | 发送邮箱验证码（新） |
| `POST /api/v1/auth/reset-password` | 用验证码重置密码（新） |
| `GET /api/v1/auth/captcha` | 读取 hCaptcha 的 site key 与开关状态（新） |

> ⚠️ **重要前提**：邮箱验证与 hCaptcha 是否**强制**取决于管理端是否配好了 SMTP 与 hCaptcha 密钥。当前生产**尚未配置**，所以注册行为与之前一致。一旦管理员配好，注册就必须带 `emailCode` 与 `captchaToken`。**请按"可能要求"来实现**：先请求验证码，再带上注册。

---

## 二、改昵称

```
PATCH /api/v1/me
Authorization: Bearer <token>
Content-Type: application/json

{ "name": "新昵称" }
```

**成功 `200`** —— 返回与 `GET /api/v1/me` **完全一致**的对象（同一个 `publicProfile`，键集合实测相同），可直接拿它刷新头部，不用再打一次 GET：

```json
{
  "id": "usr_93d17adc-d63f-42aa-aaca-c5fcca8e518b",
  "name": "新昵称",
  "email": "fe@example.com",
  "tier": "ultra",
  "avatarUrl": null,
  "createdAt": "2026-11-25T08:48:58.119Z",
  "channelCount": 0,
  "capabilities": { "tier": "ultra", "ask": true, "briefImages": true, "channelLimit": 10 }
}
```

**失败**（`message` 都是已实测的中文，可直接展示）：

| 状态 | code | message | 触发条件 |
|---|---|---|---|
| 400 | `nickname_required` | 昵称不能为空 | `name` 为空或全空白 |
| 400 | `nickname_too_long` | 昵称最多 40 个字符 | 超过 40 字 |
| 409 | `nickname_taken` | 该昵称已被使用 | 与他人重复 |
| 401 | `unauthorized` | — | token 无效或过期 |

**行为确认（你们关心的两点）**：

- ✅ 昵称是登录标识之一。改名后**新昵称可立即登录**；**旧昵称立即释放**，可被他人注册。
- ✅ 不允许改成重复昵称，返回 409，避免登录标识歧义。
- 改成与当前相同的名字**不算错误**，返回 200。
- 改昵称**不影响密码与会话**，已登录设备不会掉线。

---

## 三、改密码

```
POST /api/v1/me/password
Authorization: Bearer <token>
Content-Type: application/json

{
  "currentPassword": "旧密码",
  "newPassword": "新密码",
  "newPasswordConfirm": "新密码",
  "emailCode": "123456"        // 必填，先调 /auth/email-code 获取（purpose=change-password）
}
```

> ⚠️ **该接口现在必须带邮箱验证码**（2026-11-26 起）。
> 只有当前密码已经不够——否则任何拿到已登录设备的人都能改掉密码，把机主锁在外面。
>
> 流程：
> 1. `POST /api/v1/auth/email-code`，`purpose: "change-password"`（**不需要** `captchaToken`），发到当前账号绑定的邮箱
> 2. 用户填验证码 → `POST /api/v1/me/password` 带上 `emailCode`
>
> **当前密码错时验证码不会被消耗**：改对后可以用同一个码继续，不必重发、不必等 60 秒。

**成功 `200`**：

```json
{ "ok": true }
```

**失败**：

| 状态 | code | message | 触发条件 |
|---|---|---|---|
| 400 | `password_required` | 新密码不能为空 | 新密码为空 |
| 400 | `password_too_short` | 密码至少 8 位 | 不足 8 位 |
| 400 | `password_confirm_required` | 请再次输入新密码 | 没填确认 |
| 400 | `password_mismatch` | 两次输入的密码不一致 | 两次不一致 |
| 400 | `password_same_as_current` | 新密码不能与当前密码相同 | 新密码与旧密码一样 |
| 400 | `email_code_required` | 请先获取邮箱验证码 | 没带 `emailCode` |
| 400 | `code_mismatch` / `code_expired` / `code_not_found` | — | 邮箱验证码有问题 |
| 400 | `email_required` | 该账号没有绑定邮箱，无法通过邮箱验证修改密码 | 账号无邮箱（历史后台账号） |
| 401 | `unauthorized` | 当前密码不正确 | **当前密码错**，或 token 无效 |

**你们问的关键行为 —— 答案是 A**：

> **A：其他设备的旧 token 全部失效，当前 token 保留 → 客户端留在原地。**

已实测确认：改密码成功后，**发起请求的那个 token 仍然可用**（随即 `GET /me` 返回 200），其他设备的会话被清除。所以**成功后不要踢用户回登录页**，你们现有的 A 方案实现是对的。

两点补充：

- 当前密码错误时**密码绝不变化**，原密码仍可登录。
- 旧密码在成功后立即失效。

---

## 四、删除头像

```
DELETE /api/v1/me/avatar
Authorization: Bearer <token>
```

**成功 `200`**：

```json
{ "avatarUrl": null }
```

- 随后 `GET /api/v1/me` 的 `avatarUrl` 为 `null`；`GET /api/v1/users/:id/avatar` 返回 **404**。
- **幂等**：本来就没有头像时调用也返回 200，不报错。
- 服务端会顺带删掉磁盘上的旧文件。

> 你们文档 3.2 节说"只能覆盖，无法回到 `avatarUrl: null`" —— 现在可以了，直接调这个端点。

---

## 五、读取人机验证配置（新增）

客户端**必须先调这个**再渲染 hCaptcha 组件——否则不知道该用哪个 site key。

```
GET /api/v1/auth/captcha
（不需要 Bearer）
```

**响应 `200`**：

```json
{ "enabled": true, "siteKey": "10000000-ffff-ffff-ffff-000000000001" }
```

| 字段 | 说明 |
|---|---|
| `enabled` | 服务端是否已开启人机验证（site key 与 secret **都**配好才算） |
| `siteKey` | 用哪个 site key 渲染组件；`enabled: false` 时为 `null` |

**三种实际状态（已实测）**：

```json
{ "enabled": false, "siteKey": null }
// 管理员未配置

{ "enabled": false, "siteKey": null }
// 只填了 site key、没填 secret（半配置，仍不启用）

{ "enabled": true,  "siteKey": "10000000-ffff-ffff-ffff-000000000001" }
```

> `siteKey` 是公开信息（网页里本来就是明文），可以放心下发。
> **secret 永远不会出现在任何响应里**——它只在服务端调用 siteverify 时使用。

**客户端实现建议**：

```swift
// 进入注册/找回密码页时取一次
let config = try await api.get("/api/v1/auth/captcha")
if config.enabled {
    renderHCaptcha(siteKey: config.siteKey)   // 用户完成后拿到 token
} else {
    hideCaptcha()                              // 不渲染，也不需要 captchaToken
}
```

---

## 六、发送邮箱验证码（新增）

```
POST /api/v1/auth/email-code
Content-Type: application/json
（不需要 Bearer）

{
  "email": "fe@example.com",
  "purpose": "register",          // register / reset-password / change-password
  // 不再需要 captchaToken
}
```

> ✅ **2026-11-26 起该接口不再要求图形验证码**（用户明确要求）。
> 防刷改由「同邮箱 60 秒间隔 + 每小时 5 次」承担。
> 注册流程本身仍要求 `captchaToken`，所以注册并没有变松。

**成功 `200`**：

```json
{ "message": "如果该邮箱可以接收验证码，我们已经发送" }
```

> 这个措辞是刻意的：**无论邮箱是否已注册，响应完全一致**，防止被用来探测账号存在性。所以**不要**据此判断"邮箱是否已注册"。

**失败**：

| 状态 | code | message | 触发条件 |
|---|---|---|---|
| 400 | `invalid_purpose` | purpose 只能是 register、reset-password 或 change-password | purpose 取值不对 |
| 400 | `email_required` | 邮箱不能为空 | 没填邮箱 |
| 429 | `code_too_frequent` | 请等待 N 秒后再获取验证码 | 同邮箱 60 秒内重发 |
| 429 | `code_hourly_limit` | 同一邮箱每小时最多获取 5 次验证码，请稍后再试 | 每小时第 6 次 |
| 502 | `mail_send_failed` | 验证码发送失败：… | SMTP 连不上 |
| 503 | `mail_not_configured` | 邮件服务尚未配置，暂时无法发送验证码；请联系管理员 | 管理员还没配 SMTP |

**429 响应带 `retryAfterSeconds`**（同时在 `Retry-After` 头里）：

```json
{
  "error": { "code": "code_too_frequent", "message": "请等待 42 秒后再获取验证码" },
  "retryAfterSeconds": 42
}
```

**客户端建议**：

- 点"发送验证码"后按 `retryAfterSeconds` 做倒计时，别让用户反复点。
- 拿到 503 说明管理员没配好邮件，提示"请联系管理员"即可，不是用户操作错误。

---

## 七、用验证码重置密码（新增）

```
POST /api/v1/auth/reset-password
Content-Type: application/json
（不需要 Bearer）

{
  "email": "fe@example.com",
  "code": "123456",
  "newPassword": "new-password-2",
  "newPasswordConfirm": "new-password-2"
}
```

**成功 `200`**：

```json
{ "ok": true }
```

- 成功后**新密码立即可登录，旧密码失效**。
- **该用户此前所有会话全部失效**（旧密码已作废），客户端若还持有旧 token 需回登录页。

**失败**：

| 状态 | code | message | 触发条件 |
|---|---|---|---|
| 400 | `email_required` | 邮箱不能为空 | 没填邮箱 |
| 400 | `password_required` | 新密码不能为空 | 新密码空 |
| 400 | `password_too_short` | 密码至少 8 位 | 不足 8 位 |
| 400 | `password_confirm_required` | 请再次输入新密码 | 没填确认 |
| 400 | `password_mismatch` | 两次输入的密码不一致 | 两次不一致 |
| 400 | `code_required` | 请填写验证码 | 没填验证码 |
| 400 | `code_not_found` | 请先获取验证码 | 没有有效的验证码记录 |
| 400 | `code_mismatch` | 验证码不正确，还可尝试 N 次 | 码错了 |
| 400 | `code_expired` | 验证码已过期，请重新获取 | 超过 10 分钟 |
| 400 | `code_too_many_attempts` | 验证码错误次数过多，请重新获取 | 错满 5 次 |
| 503 | `mail_not_configured` | 邮件服务尚未配置，暂时无法通过邮箱重置密码 | 管理员没配 SMTP |

**验证码规则（客户端需知道）**：

- 6 位数字，**10 分钟**内有效。
- 同一个码最多输错 **5 次**，超过即作废，必须重新获取。
- 注册的码与重置密码的码**不能互用**。
- 校验成功后立即失效，不能重复使用。

---

## 八、注册请求体的变化

**这一点最重要**：SMTP 配好后，`POST /api/v1/register` 的请求体会多两个字段。

```
POST /api/v1/register
Content-Type: application/json

{
  "nickname": "前端",
  "email": "fe@example.com",
  "password": "password-123",
  "passwordConfirm": "password-123",
  "inviteCode": "KYYPVTJB27NUCQE2",

  "captchaToken": "<hCaptcha token>",   // hCaptcha 已配置时必填
  "emailCode": "123456"                  // SMTP 已配置时必填
}
```

**是否必填的判定表**：

| 管理员配置状态 | 注册时需要 |
|---|---|
| 两个都没配（**当前生产状态**） | 只需原来的字段，行为与现在完全一致 |
| 只配了 hCaptcha | 必须带 `captchaToken` |
| 只配了 SMTP | 必须带 `emailCode` |
| 都配了 | 两者都要 |

**失败新增的错误码**：

| 状态 | code | message |
|---|---|---|
| 400 | `email_code_required` | 请填写邮箱验证码 |
| 400 | `captcha_required` / `captcha_failed` | 同第六节 |

> ✅ **好消息**：验证码错误**不会消耗邀请码**，也不会浪费验证码本身——用户填错验证码或邀请码无效后，可以用同一个验证码重试，不需要重新等 60 秒。这条是专门修过的。

**客户端实现建议**：把注册流程做成两步——

1. 校验昵称/邮箱/密码格式 → 若需要验证码，先调 `/auth/email-code`
2. 用户填验证码 → 调 `/register` 带上 `captchaToken` 与 `emailCode`

---

## 九、邀请码可能的两种模式（新）

管理页新增「注册方式」开关，服务端行为随之变化。**当前生产是「需要邀请码」。**

| 模式 | 注册时是否必须带 `inviteCode` | 档位 |
|---|---|---|
| **需要邀请码**（当前） | **必须**，否则 `400 invite_not_found` | 由邀请码绑定 |
| 开放注册 | 不必带 | 不带码时为 `free` |

**开放注册下仍可带码，且带码有效**：

- 带有效码 → 拿到**码绑定的档位**（例如 ultra），不是 free
- 带无效码 → 仍然 `400 invite_not_found`，**不会静默降级为 free**

> 第二点很重要：如果开放注册时静默忽略无效码，用户会以为自己用上了某个邀请码，实际拿到 free 且毫无提示。

**客户端建议**：不要硬编码「必须有邀请码」。把 `inviteCode` 做成可选输入框；提交后按返回的 `error.code` 决定是提示「邀请码无效」还是「邀请码必填」。当前模式下不带码会得到 `invite_not_found`，可据此当成「必填」来提示。

---

## 十、用户信息的新增能力位

`GET /api/v1/me`、`PATCH /api/v1/me`、登录与注册的响应里都含 `capabilities`：

```json
{
  "tier": "free",
  "ask": true,           // 能否使用 Ask（当前所有档位都是 true）
  "briefImages": false,  // 能否使用日报配图（free 为 false，ultra/admin 为 true）
  "channelLimit": 1      // 自建频道上限；null 表示不限
}
```

判定规则没变，仍以这个对象为准，**不要在前端硬编码档位与数值的对应关系**。

---

## 十一、兼容性

| 项 | 变化 | 前端是否需要改 |
|---|---|---|
| `PATCH /api/v1/me` | **新增** | 是（你们已有入口，接上即可） |
| `POST /api/v1/me/password` | **新增** | 是 |
| `DELETE /api/v1/me/avatar` | **新增** | 是 |
| `POST /api/v1/auth/email-code` | **新增** | 是（注册流程要用） |
| `POST /api/v1/auth/reset-password` | **新增** | 是（若做找回密码页） |
| `GET /api/v1/auth/captcha` | **新增** | 是（渲染 hCaptcha 前必调） |
| `POST /api/v1/register` | 请求体**可能多两个字段**；`inviteCode` 是否必填取决于管理页「注册方式」 | 是（见第八、九节） |
| 其他既有端点 | **无变化** | 否 |
| 错误响应形状 | 无变化，仍是 `{ error: { code, message } }` | 否 |

---

## 十二、已知限制（如实列出）

- **当前生产未配置 SMTP 与 hCaptcha**：所以邮箱验证码与图形验证**暂时不生效**，`/auth/email-code` 会返回 503。管理员配好后自动生效，客户端无需改代码。
- **邮箱验证码只做格式校验**，不验证邮箱归属之外的东西；邮箱本身在注册时**不验证真实性**（现在通过验证码才验证）。
- **邮件模板是纯文本**，没有品牌图片或 HTML 排版。
- **没有"换绑邮箱"接口**——你们文档说这项已取消，本次也没做。
- **找回密码没有页面**，只提供 API；iOS 端的重置密码界面需要你们实现。
- **已删除账号的昵称与邮箱会被释放**，可被新人注册。因此不要假设「某个昵称对应的历史内容一定属于同一个人」。

---

## 附：错误码速查

| code | 状态 | 含义 |
|---|---|---|
| `nickname_required` / `nickname_too_long` | 400 | 昵称问题 |
| `nickname_taken` | 409 | 昵称被占用 |
| `password_required` / `password_too_short` / `password_confirm_required` / `password_mismatch` / `password_same_as_current` | 400 | 密码问题 |
| `unauthorized` | 401 | token 无效，或当前密码错（改密码端点） |
| `invalid_purpose` | 400 | purpose 只能是 register / reset-password |
| `email_required` / `email_invalid` | 400 | 邮箱问题 |
| `email_code_required` | 400 | 注册时缺验证码 |
| `code_required` / `code_not_found` / `code_mismatch` / `code_expired` / `code_too_many_attempts` | 400 | 验证码问题 |
| `code_too_frequent` / `code_hourly_limit` | 429 | 发送太频繁（带 `retryAfterSeconds`） |
| `captcha_required` / `captcha_failed` / `captcha_unavailable` | 400 | 人机验证问题 |
| `mail_send_failed` | 502 | 邮件发送失败 |
| `mail_not_configured` | 503 | 管理员未配置邮件服务 |
| `avatar_empty` / `avatar_too_large` / `avatar_unsupported_type` | 400 | 头像上传问题 |
| `avatar_not_found` | 404 | 该用户没有头像 |
