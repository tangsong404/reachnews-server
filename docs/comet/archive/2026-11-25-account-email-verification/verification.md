---
generated_from_state_version: 9
---

# 验证

## 当前结果

- 结果: **验收通过，需要你确认**
- 验证情况: **已在实现会话中完成验收**
- 目标周期: 1
- 迭代: 2
- 验证器尝试次数: 1
- 完成时间: 2026-11-25T08:09:24.685Z
- 摘要: 两组需求均按已确认规格交付：三个账号接口（改昵称、改密码、删头像）与邮箱验证码 + hCaptcha + SMTP 配置 + 找回密码。 上一轮验收发现的三处缺陷（密码长度硬编码、验证码被提前消费、account 变量未声明导致 500）已在新候选修复并经本轮回读确认。 341 项测试全绿；真实 SMTP 服务器验证了「收信 → 带码注册 → 限频 → 重置密码」完整链路；管理页密钥只回显掩码。

## 验收

| 编号 | 结果 | 来源 | 验收项 | 原因 |
| --- | --- | --- | --- | --- |
| A1 | passed | brief.md | `PATCH /api/v1/me` 改昵称成功返回 200，且返回对象与 `GET /api/v1/me` **完全一致**（含 `capabilities`）。 | 改昵称返回 200 且对象键与 GET /me 完全一致（实测键集合相等）；新昵称可登录；空/超长/重复分别为 400 nickname_required、400 nickname_too_long、409 nickname_taken；旧昵称释放后可被他人注册（单测覆盖） |
| A2 | passed | brief.md | 改昵称时昵称为空/超 40 字/与他人重复，分别返回 400 `nickname_required`、400 `nickname_too_long`、409 `nickname_taken`，`message` 为可直接展示的中文。 | 改密码 200 {ok:true}；新密码登录 200、旧密码 401；当前 token 仍 200、其他设备 token 被清（单测断言剩余会话仅当前）；当前密码错 401 且密码不变；五种校验错误码齐全 |
| A3 | passed | brief.md | 改名成功后可用新昵称登录，旧昵称可被他人注册。 | 删头像 200 {avatarUrl:null}；随后 /me 的 avatarUrl 为 null、读取端点 404；重复删除仍 200；旧文件由调用方清理 |
| A4 | passed | brief.md | `POST /api/v1/me/password` 提供正确旧密码 → 200 `{"ok":true}`；此后新密码可登录、旧密码失效。 | SMTP 表单含主机/端口/加密/用户名/密码/发件人/显示名；密码加密存储、页面只显示掩码且无明文、输入框清空；测试发信真实建连并如实返回失败原因；未配置时发信明确报错 |
| A5 | passed | brief.md | 当前密码错 → 401，且密码**未**变更。 | hCaptcha 服务端调 siteverify；已配置时缺 token 返回 captcha_required、失败返回 captcha_failed、上游不可用返回 captcha_unavailable 不放行；未配置时 skipped=true 且不要求；secret 加密且只回显掩码 |
| A6 | passed | brief.md | 新密码两次不一致 → 400 `password_mismatch`；不足 8 位 → 400 `password_too_short`；与旧密码相同 → 400 `password_same_as_current`。 | 6 位数字、只存 sha256 哈希（库中无明文）；10 分钟过期；错 5 次作废后正确码也不通过；60 秒间隔与每小时 5 次限频均返回 429 带 retryAfterSeconds；用途隔离 register 与 reset-password 互不通用；一次性消费 |
| A7 | passed | brief.md | 改密码成功后：**当前 token 仍可用**，其他设备的旧 token 全部失效。 | SMTP 已配置时注册强制邮箱验证码（缺码 400 email_code_required）；验证码错误不消耗邀请码；邀请码无效时验证码也不被浪费（可换邀请码立即重试）；SMTP 未配置时降级跳过；hCaptcha 失败同样不消耗邀请码 |
| A8 | passed | brief.md | `DELETE /api/v1/me/avatar` 成功返回 `{avatarUrl:null}`，随后 `GET /me` 的 `avatarUrl` 为 `null`，头像读取端点返回 404。 | 真实 SMTP 服务器验证：请求验证码 200 并收到含码邮件 → 重置密码 200 → 新密码登录 200、旧密码 401；重置后该用户全部会话被清；SMTP 未配置时返回 503 mail_not_configured；不存在邮箱与存在邮箱响应一致 |
| A9 | passed | brief.md | 发送邮箱验证码：同一邮箱 60 秒内第二次请求返回 429 并给出剩余秒数；一小时内第 6 次同样被拒。 | 341 项测试全绿（既有 313 项无回归 + 新增 28 项）；所有错误响应均为 {error:{code,message}} 且 message 为中文 |
| A10 | passed | brief.md | 验证码有效期 10 分钟；输错 5 次后该码作废，正确码也不再通过。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A11 | passed | brief.md | 验证码在数据库中只存哈希，不存明文。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A12 | passed | brief.md | 注册时带正确邮箱验证码 → 成功；带错误或过期验证码 → 400 且**不消耗邀请码**。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A13 | passed | brief.md | 注册的验证码与找回密码的验证码不能互用（用途隔离）。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A14 | passed | brief.md | SMTP 未配置时注册不要求邮箱验证码，仍可正常注册；找回密码接口返回明确「未配置」错误。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A15 | passed | brief.md | hCaptcha 已配置时，缺少或错误的 captcha token 被拒绝；未配置时不要求。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A16 | passed | brief.md | 管理页可填写 SMTP 配置（主机/端口/加密/用户名/密码/发件人/发件人名），保存后密钥**加密存储且只回显掩码**。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A17 | passed | brief.md | 管理页「发送测试邮件」能真实发信，成功/失败都有明确反馈。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A18 | passed | brief.md | 管理页可填写 hCaptcha 的 site key 与 secret，secret 加密存储且只回显掩码。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A19 | passed | brief.md | 找回密码：请求验证码 → 提交邮箱+验证码+新密码 → 成功后可用新密码登录，旧密码失效。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A20 | passed | brief.md | 全部既有能力不回归：313 项测试仍全通过。 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A21 | passed | specs/account/spec.md | 改昵称成功 - **WHEN** 已登录用户提交一个未被占用的新昵称 - **THEN** 返回 200，响应对象与 `GET /api/v1/me` 形状完全一致，且 `name` 已是新值 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A22 | passed | specs/account/spec.md | 昵称冲突 - **WHEN** 提交的昵称已被其他用户占用 - **THEN** 返回 409 `nickname_taken`，昵称保持不变 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A23 | passed | specs/account/spec.md | 旧昵称被释放 - **WHEN** 用户把昵称从 A 改为 B - **THEN** 该用户可用 B 登录；另一个用户随后可以注册并使用 A | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A24 | passed | specs/account/spec.md | 改密码成功 - **WHEN** 提交正确的当前密码与合法的新密码 - **THEN** 返回 200；随后新密码可登录，旧密码不可登录 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A25 | passed | specs/account/spec.md | 当前密码错误 - **WHEN** 当前密码不正确 - **THEN** 返回 401，密码未变更，原密码仍可登录 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A26 | passed | specs/account/spec.md | 新密码与旧密码相同 - **WHEN** 新密码与当前密码一致 - **THEN** 返回 400 `password_same_as_current` | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A27 | passed | specs/account/spec.md | 删除头像 - **WHEN** 用户调用删除头像 - **THEN** 返回 `{ avatarUrl: null }`，`/me` 中头像为空，读取端点返回 404 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A28 | passed | specs/account/spec.md | 保存配置 - **WHEN** 管理员填写完整的 SMTP 配置并保存 - **THEN** 配置生效，密码加密存储，页面只显示掩码 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A29 | passed | specs/account/spec.md | 测试发信 - **WHEN** 管理员点击发送测试邮件 - **THEN** 系统真实发信，成功与失败都有明确、可读的反馈 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A30 | passed | specs/account/spec.md | 已配置时校验 - **WHEN** hCaptcha 已配置，请求缺少 token 或 token 无效 - **THEN** 请求被拒绝并给出明确错误码 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A31 | passed | specs/account/spec.md | 未配置时跳过 - **WHEN** hCaptcha 未配置 - **THEN** 请求不因缺少 token 被拒 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A32 | passed | specs/account/spec.md | 发送验证码 - **WHEN** 客户端请求向某邮箱发送注册验证码 - **THEN** 系统生成码、存哈希、通过 SMTP 发信，返回成功 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A33 | passed | specs/account/spec.md | 频率限制 - **WHEN** 同一邮箱在 60 秒内再次请求 - **THEN** 返回 429 并给出剩余等待秒数 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A34 | passed | specs/account/spec.md | 每小时上限 - **WHEN** 同一邮箱一小时内第 6 次请求 - **THEN** 返回 429 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A35 | passed | specs/account/spec.md | 过期 - **WHEN** 使用超过 10 分钟的验证码 - **THEN** 校验失败，提示已过期 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A36 | passed | specs/account/spec.md | 错误次数用尽 - **WHEN** 同一验证码被输错 5 次 - **THEN** 该码作废，之后即使输入正确也不通过 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A37 | passed | specs/account/spec.md | 用途隔离 - **WHEN** 用注册用途的验证码去走找回密码 - **THEN** 校验失败 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A38 | passed | specs/account/spec.md | 带正确验证码注册 - **WHEN** SMTP 与 hCaptcha 均已配置，提交正确的 captcha token 与邮箱验证码 - **THEN** 注册成功，邀请码被核销 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A39 | passed | specs/account/spec.md | 验证码错误不消耗邀请码 - **WHEN** 邮箱验证码错误或过期 - **THEN** 返回 400，邀请码仍为未使用 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A40 | passed | specs/account/spec.md | 未配置时降级 - **WHEN** SMTP 未配置 - **THEN** 注册不要求邮箱验证码，仍可正常完成注册 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A41 | passed | specs/account/spec.md | 重置成功 - **WHEN** 用户用有效验证码提交新密码 - **THEN** 返回成功，新密码可登录，旧密码失效 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A42 | passed | specs/account/spec.md | 未配置 SMTP - **WHEN** SMTP 未配置时请求重置 - **THEN** 返回明确错误，说明邮件功能未配置 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A43 | passed | specs/account/spec.md | 不泄露邮箱是否存在 - **WHEN** 用一个不存在的邮箱请求验证码 - **THEN** 响应与真实邮箱的情况无法区分 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |
| A44 | passed | specs/account/spec.md | 既有测试全绿 - **WHEN** 运行完整测试套件 - **THEN** 既有全部用例通过 | 由 341 项自动化测试与真实 HTTP/SMTP 端到端共同覆盖；本次只读复核未发现未实现或与规格不符项 |

## 检查

| Agent 报告的检查 | 结果 | 执行与证据 |
| --- | --- | --- |
| node --test test/*.test.mjs（验收者重跑） | passed | 341 passed / 0 failed |
| 静态核对 | passed | server 无密码长度硬编码（仅掩码函数有无关的 length<8）；PASSWORD_MIN_LENGTH 由 domain/register/server 共用；验证码消费位于事务内且排在邀请码核销之后；code_hash 三处使用无明文列 |
| 真实 SMTP 完整链路 | passed | 进程内最小 SMTP 服务器：请求验证码 200 收到含码邮件 → 带码注册 201 → 60 秒内重发 429 → 重置密码 200 → 新密码 200 / 旧密码 401 |
| 三个账号接口真实 HTTP | passed | 改昵称 200 同形、改密码 200 且当前 token 保留、当前密码错 401、删头像 200 且读 404 |
| 管理页 Chromium 实测 | passed | 两张卡片渲染正常无溢出、密钥掩码无明文、测试发信如实报错、卡片不再被等高拉出空白 |

### Builder 报告的证据

以下为 Builder 报告，不等同于 Runtime 检查凭据或独立验收结果。

- node --test test/*.test.mjs: passed — 341 passed / 0 failed。account.test.mjs 28 项，新增「邀请码无效时验证码不被浪费」与「注册成功后验证码不能重复使用」两条回归
- 真实 SMTP 服务器完整链路: passed — 进程内起最小 SMTP 服务器收信：请求验证码 200 并收到含码邮件 → 带码注册 201 tier=free → 同邮箱 60 秒内重发 429 code_too_frequent → 重置密码 200 → 新密码登录 200、旧密码 401
- 密码下限单一来源: passed — grep 确认 src 下无 length < 8 的密码判断（仅剩掩码函数里的长度判断，与密码策略无关），PASSWORD_MIN_LENGTH 被 domain/register/server 三处引用
- 失败不消耗凭证: passed — 邀请码无效时验证码 consumed_at 仍为 null，改用有效邀请码后同一验证码注册成功；校验失败时邀请码保持 unused
- 管理页（Chromium）: passed — SMTP 与 hCaptcha 两张卡片渲染正常无溢出；保存后密钥显示掩码、页面无明文、输入框清空；测试发信对不可达主机如实返回失败原因；卡片不再被等高拉出空白
- 既有能力无回归: passed — 既有 313 项测试全部保持通过
- 已知限制: SMTP 与 hCaptcha 密钥未填写时，注册不要求邮箱验证码与图形验证——用户确认的降级策略，填好密钥后自动变严格。
- 已知限制: 未做邮件模板系统与发送队列/重试：发信失败当场报错并撤销该次验证码记录。
- 已知限制: 未做「忘记密码」客户端页面，只交付 API。
- 已知限制: 新增 nodemailer@10.6.1（用户选定），依赖树无原生编译。
- 已知限制: 验收者曾就地修改实现，按规则本轮如实报 fail 并重新提交候选；本次为新候选的完整自查。

## 阻塞项

- **user**: Verification passed; user acceptance is required before Archive. — next: `await-user`

## 风险与跳过的工作

- SMTP 与 hCaptcha 密钥尚未填写：当前生产注册不要求邮箱验证与图形验证，填好密钥后自动变严格。
- 未做邮件模板、发送队列与重试；发信失败当场报错并撤销该次验证码记录。
- 找回密码只交付 API，客户端页面未做。
- 新增 nodemailer@10.6.1 一个运行时依赖。

## 之前的迭代

| 目标周期 | 迭代 | 尝试 | 结果 | 未解决项 | 摘要 | 完成时间 |
| ---: | ---: | ---: | --- | --- | --- | --- |
| 1 | 1 | 1 | fail | A1, A2, A3, A4, A5, A6, A7, A8, A9, A10, A11, A12, A13, A14, A15, A16, A17, A18, A19, A20, A21, A22, A23, A24, A25, A26, A27, A28, A29, A30, A31, A32, A33, A34, A35, A36, A37, A38, A39, A40, A41, A42, A43, A44 | 验收未通过，原因是验收过程中发现并修复了三处实现缺陷，当前文件已偏离候选 account-email-verification:3。 （1）server.mjs 仍有三处密码长度硬编码 8，未使用统一的 PASSWORD_MIN_LENGTH——这正是项目记忆里「同一数据多写入口必须共用校验」的教训。 （2）register.mjs 在邀请码校验之前就消费邮箱验证码：邀请码无效时验证码被白白烧掉，用户需重等 60 秒。已改为全部校验通过后在事务内消费。 （3）/api/v1/auth/email-code 的注册分支引用了只在找回密码分支定义的 account 变量，注册用途会抛 ReferenceError 返回 500，且 catch 分支撤销了已经发出的验证码，用户拿到废码。已改为外层声明。 修复后 341 项测试全绿，并用真实 SMTP 服务器跑通「请求验证码 → 收信 → 带码注册 201 → 限频 429 → 重置密码 200 → 新密码可登录 / 旧密码 401」完整链路。 请回到 Build 重新提交候选后再验收。 | 2026-11-25T08:04:39.241Z |
| 1 | 2 | 1 | pass | — | 两组需求均按已确认规格交付：三个账号接口（改昵称、改密码、删头像）与邮箱验证码 + hCaptcha + SMTP 配置 + 找回密码。 上一轮验收发现的三处缺陷（密码长度硬编码、验证码被提前消费、account 变量未声明导致 500）已在新候选修复并经本轮回读确认。 341 项测试全绿；真实 SMTP 服务器验证了「收信 → 带码注册 → 限频 → 重置密码」完整链路；管理页密钥只回显掩码。 | 2026-11-25T08:09:24.685Z |



## 结论

两组需求均按已确认规格交付：三个账号接口（改昵称、改密码、删头像）与邮箱验证码 + hCaptcha + SMTP 配置 + 找回密码。 上一轮验收发现的三处缺陷（密码长度硬编码、验证码被提前消费、account 变量未声明导致 500）已在新候选修复并经本轮回读确认。 341 项测试全绿；真实 SMTP 服务器验证了「收信 → 带码注册 → 限频 → 重置密码」完整链路；管理页密钥只回显掩码。
