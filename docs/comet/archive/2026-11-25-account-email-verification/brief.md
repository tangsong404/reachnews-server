# 目标

两组需求合并交付：

**A. 前端要的账号接口**（`reachnews-client/docs/backend-api-account-requests.md`）

| 端 | 现状 |
|---|---|
| `PATCH /api/v1/me` 改昵称 | 不存在，客户端保存按钮置灰 |
| `POST /api/v1/me/password` 改密码 | 不存在 |
| `DELETE /api/v1/me/avatar` 删头像 | 不存在（只能覆盖，回不到 `avatarUrl: null`） |

**B. 邮箱验证与图形验证码**

1. 注册时校验邮箱真实性：先过图形验证码（hCaptcha），再发邮箱验证码，注册时必须带正确的验证码。
2. 通用 SMTP 配置，管理页可填写并测试发信；密钥加密存储。
3. hCaptcha 密钥同样在管理页填写。
4. 顺带支持「忘记密码」：邮箱验证码校验通过后直接设新密码。

# 范围

## 目录结构

### 新建

- `src/mail.mjs` — SMTP 配置的读写与发信。基于 nodemailer；配置缺失时明确报「未配置」而不是静默失败。含 `sendTestMail`。
- `src/verification.mjs` — 邮箱验证码的签发、校验、消费与限频。用途区分 `register` / `reset-password`，避免注册码被拿去改密码。
- `src/captcha.mjs` — hCaptcha 服务端校验（调 siteverify），未配置时按「不要求」处理。
- `test/mail.test.mjs`、`test/verification.test.mjs` — 对应单测。
- `docs/comet/changes/account-email-verification/specs/account/spec.md` — 本次能力规格。

### 修改

- `src/db.mjs` — 新增 `email_verifications` 表（邮箱、用途、码哈希、过期、尝试次数、已消费）。
- `src/register.mjs` — 注册流程接入验证码校验与 hCaptcha；未配置 SMTP 时降级跳过邮箱验证。
- `src/domain.mjs` — 新增改昵称、改密码、删除头像所需的数据操作；改密码只踢其他设备。
- `src/server.mjs` — 新增 8 个端点：`PATCH /me`、`POST /me/password`、`DELETE /me/avatar`、`POST /auth/email-code`、`POST /auth/reset-password`、`POST /admin/mail`（保存配置）、`POST /admin/mail/test`、`POST /admin/captcha`（保存 key）。
- `src/admin/pages.mjs` — 设置页新增「邮件」与「人机验证」两张卡片：SMTP 表单 + 测试发信 + hCaptcha 密钥。
- `docs/comet/specs/account/spec.md` — 能力规格。

### 明确不建

- 不做邮件模板系统（正文就一段纯文本 + 验证码）。
- 不做发送队列/重试队列：发信失败当场报错给调用方，不落库重试。
- 不做「换绑邮箱」——前端文档明确说该项已取消。
- 不做客户端页面（重置密码页、验证码输入页由客户端实现）。

# 非目标

- 不改变现有注册的其余语义：邀请码仍严格一次性、失败不消耗、字段校验与错误码不变。
- 不改变 admin 的既有行为与档位模型。
- 不做邮件的 DKIM 签名配置（由 SMTP 服务商负责）。

# 关键决定

## 事实调查

| 事实 | 结论 |
|---|---|
| 现有依赖 | 仅 4 个；已新增 `nodemailer@10.6.1`（用户选定） |
| 现有 `/me` | 只有 `GET /me` 与 `POST /me/avatar` |
| 邮件/验证码 | 项目中完全没有 |
| 密钥存储 | 已有 AES-256-GCM 方案（`connector-credentials.mjs` 的 `app_settings_secret`），复用 |
| 设置页 | 已有并发与运行配置卡片，可并列新增 |

## 已确认的用户决定

| 编号 | 决定 | 选择 |
|---|---|---|
| Q1 | SMTP 客户端 | **nodemailer**（新增依赖） |
| Q2/Q6 | 图形验证码 | **hCaptcha**，**服务端**调 siteverify 校验 |
| Q3/Q7 | 未配置时 | **降级**：SMTP 未配置不要求邮箱码；hCaptcha 未配置不要求 |
| Q4 | 管理页 | **完整表单 + 测试发信** |
| Q5 | 前端文档三接口 | **合并到本次** |
| Q8/Q10 | 找回密码 | **一并实现**：验证码校验通过后直接设新密码 |
| Q9 | 改密码后会话 | **只踢其他设备，保留当前 token** |
| Q11 | 验证码限频 | **60 秒间隔 + 每邮箱每小时 5 次** |

## 验证码规则

- 6 位数字，`crypto.randomInt` 生成。
- 有效期 **10 分钟**。
- 验证码在库里**只存哈希**（sha256），不存明文。
- 最多失错 **5 次**即作废，需重新发送。
- 发送限频：同一邮箱 **60 秒**内只能发一次；**每小时最多 5 次**。
- 用途隔离：`register` 与 `reset-password` 的码不能互用。
- 校验成功即标记已消费，不能重复使用。

## 降级语义（重要）

| 配置状态 | 注册时 | 找回密码 |
|---|---|---|
| SMTP 已配置 | 必须带正确邮箱验证码 | 可用 |
| SMTP 未配置 | **跳过邮箱验证**，但 hCaptcha 若已配置仍需过 | 不可用，返回明确的「未配置」错误 |
| hCaptcha 已配置 | 必须带有效 captcha token | 同左 |
| hCaptcha 未配置 | 跳过 | 跳过 |

管理页对未配置状态给出醒目提示，避免「以为在验证其实没验证」。

# 验收示例

1. `PATCH /api/v1/me` 改昵称成功返回 200，且返回对象与 `GET /api/v1/me` **完全一致**（含 `capabilities`）。
2. 改昵称时昵称为空/超 40 字/与他人重复，分别返回 400 `nickname_required`、400 `nickname_too_long`、409 `nickname_taken`，`message` 为可直接展示的中文。
3. 改名成功后可用新昵称登录，旧昵称可被他人注册。
4. `POST /api/v1/me/password` 提供正确旧密码 → 200 `{"ok":true}`；此后新密码可登录、旧密码失效。
5. 当前密码错 → 401，且密码**未**变更。
6. 新密码两次不一致 → 400 `password_mismatch`；不足 8 位 → 400 `password_too_short`；与旧密码相同 → 400 `password_same_as_current`。
7. 改密码成功后：**当前 token 仍可用**，其他设备的旧 token 全部失效。
8. `DELETE /api/v1/me/avatar` 成功返回 `{avatarUrl:null}`，随后 `GET /me` 的 `avatarUrl` 为 `null`，头像读取端点返回 404。
9. 发送邮箱验证码：同一邮箱 60 秒内第二次请求返回 429 并给出剩余秒数；一小时内第 6 次同样被拒。
10. 验证码有效期 10 分钟；输错 5 次后该码作废，正确码也不再通过。
11. 验证码在数据库中只存哈希，不存明文。
12. 注册时带正确邮箱验证码 → 成功；带错误或过期验证码 → 400 且**不消耗邀请码**。
13. 注册的验证码与找回密码的验证码不能互用（用途隔离）。
14. SMTP 未配置时注册不要求邮箱验证码，仍可正常注册；找回密码接口返回明确「未配置」错误。
15. hCaptcha 已配置时，缺少或错误的 captcha token 被拒绝；未配置时不要求。
16. 管理页可填写 SMTP 配置（主机/端口/加密/用户名/密码/发件人/发件人名），保存后密钥**加密存储且只回显掩码**。
17. 管理页「发送测试邮件」能真实发信，成功/失败都有明确反馈。
18. 管理页可填写 hCaptcha 的 site key 与 secret，secret 加密存储且只回显掩码。
19. 找回密码：请求验证码 → 提交邮箱+验证码+新密码 → 成功后可用新密码登录，旧密码失效。
20. 全部既有能力不回归：313 项测试仍全通过。
