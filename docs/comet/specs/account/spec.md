# 账号能力规格

本规格描述账号自助修改、邮箱验证、图形验证码与找回密码在归档后应具备的完整行为。

## Requirement: update-nickname 修改昵称

登录用户可修改自己的昵称。昵称是登录标识之一，因此必须唯一。

- 端点：`PATCH /api/v1/me`，需要 Bearer，只处理 `name` 字段。
- 成功返回 200，响应体与 `GET /api/v1/me` **完全一致**（同一形状、同一字段集），客户端可用它直接刷新界面。
- 校验规则与注册一致，错误码沿用同一套：
  - 空或全空白 → 400 `nickname_required`
  - 超过 40 字 → 400 `nickname_too_long`
  - 与他人重复 → 409 `nickname_taken`
- 改名成功后：新昵称可用于登录；旧昵称立即释放，可被他人注册。
- 不处理邮箱——改邮箱是独立语义，本次不做。

### Scenario: 改昵称成功
- **WHEN** 已登录用户提交一个未被占用的新昵称
- **THEN** 返回 200，响应对象与 `GET /api/v1/me` 形状完全一致，且 `name` 已是新值

### Scenario: 昵称冲突
- **WHEN** 提交的昵称已被其他用户占用
- **THEN** 返回 409 `nickname_taken`，昵称保持不变

### Scenario: 旧昵称被释放
- **WHEN** 用户把昵称从 A 改为 B
- **THEN** 该用户可用 B 登录；另一个用户随后可以注册并使用 A

### Scenario: 改昵称不动密码
- **WHEN** 改昵称成功
- **THEN** 密码不变，现有会话不受影响

验收：A1

## Requirement: change-password 修改密码

登录用户可修改自己的密码，需要提供当前密码。

- 端点：`POST /api/v1/me/password`，需要 Bearer。
- 请求：`{ currentPassword, newPassword, newPasswordConfirm }`。
- 成功返回 200 `{ ok: true }`。
- 错误码：
  - 新密码为空 → 400 `password_required`
  - 新密码不足 8 位 → 400 `password_too_short`
  - 未填确认 → 400 `password_confirm_required`
  - 两次不一致 → 400 `password_mismatch`
  - 新密码与当前相同 → 400 `password_same_as_current`
  - **当前密码错误 → 401**（与 token 无效同状态码，但不泄露更多信息）
- 当前密码错误时密码**绝不能**变更。
- 成功后：**当前会话的 token 继续有效**，其他设备的所有会话全部失效。

### Scenario: 改密码成功
- **WHEN** 提交正确的当前密码与合法的新密码
- **THEN** 返回 200；随后新密码可登录，旧密码不可登录

### Scenario: 当前密码错误
- **WHEN** 当前密码不正确
- **THEN** 返回 401，密码未变更，原密码仍可登录

### Scenario: 新密码与旧密码相同
- **WHEN** 新密码与当前密码一致
- **THEN** 返回 400 `password_same_as_current`

### Scenario: 只踢其他设备
- **WHEN** 用户在 A 设备改密码成功，同时 B 设备持有旧会话
- **THEN** A 的 token 仍可用，B 的 token 立即失效

验收：A2

## Requirement: delete-avatar 删除头像

用户可把自己的头像删掉，回到「没有头像」的状态。

- 端点：`DELETE /api/v1/me/avatar`，需要 Bearer，仅本人。
- 成功返回 200 `{ avatarUrl: null }`。
- 随后 `GET /api/v1/me` 的 `avatarUrl` 为 `null`；头像读取端点返回 404。
- 磁盘上的旧文件应被清理，不残留垃圾。
- 本来就没有头像时，重复调用视为成功（幂等），不报错。

### Scenario: 删除头像
- **WHEN** 用户调用删除头像
- **THEN** 返回 `{ avatarUrl: null }`，`/me` 中头像为空，读取端点返回 404

### Scenario: 重复删除
- **WHEN** 没有头像的用户调用删除
- **THEN** 返回 200，不报错

验收：A3

## Requirement: smtp-config 邮件发送配置

系统支持一套通用 SMTP 配置，由管理员在后台填写。

- 字段：主机、端口、加密方式（`none` / `starttls` / `tls`）、用户名、密码、发件人地址、发件人显示名。
- 密码属于密钥，**加密存储**，页面只回显掩码，永不回显原文。
- 提供「发送测试邮件」：真实建连发信，把成功或失败原因如实返回。
- 配置不完整时，发信函数必须明确报「未配置」，不得静默成功。
- 未配置 SMTP 时，注册流程降级为不要求邮箱验证码（见 `registration-email-verification`）。

### Scenario: 保存配置
- **WHEN** 管理员填写完整的 SMTP 配置并保存
- **THEN** 配置生效，密码加密存储，页面只显示掩码

### Scenario: 测试发信
- **WHEN** 管理员点击发送测试邮件
- **THEN** 系统真实发信，成功与失败都有明确、可读的反馈

### Scenario: 未配置时发信
- **WHEN** SMTP 未配置却调用发信
- **THEN** 明确返回「未配置」类错误，不伪装成发送成功

验收：A4

## Requirement: captcha-verification 图形验证码（hCaptcha）

注册与找回密码前需要通过图形验证码，防止被脚本批量调用。

- 使用 hCaptcha；客户端提交 token，**服务端**调用 siteverify 校验。
- 管理页可填写 site key 与 secret；secret 加密存储、只回显掩码。
- hCaptcha **未配置时降级为不要求**，配置后必须通过。
- 校验失败返回明确的错误码，与「未配置」可区分。

### Scenario: 已配置时校验
- **WHEN** hCaptcha 已配置，请求缺少 token 或 token 无效
- **THEN** 请求被拒绝并给出明确错误码

### Scenario: 未配置时跳过
- **WHEN** hCaptcha 未配置
- **THEN** 请求不因缺少 token 被拒

### Scenario: secret 不回显
- **WHEN** 管理员保存 hCaptcha secret 后重新打开设置页
- **THEN** 页面只显示已配置与掩码，不回显原文

验收：A5

## Requirement: email-verification-code 邮箱验证码

系统可向指定邮箱发送一次性验证码，用于注册与找回密码。

- 码为 6 位数字，用密码学安全随机数生成。
- **数据库中只存哈希**，不存明文。
- 有效期 10 分钟。
- 最多允许输错 5 次，超过即作废（需重新发送）。
- 校验成功即标记已消费，不可重复使用。
- 用途隔离：注册码不能用于找回密码，反之亦然。
- 限频：同一邮箱 60 秒内只能请求一次；每小时最多 5 次。被拒时返回 429 并给出剩余秒数。

### Scenario: 发送验证码
- **WHEN** 客户端请求向某邮箱发送注册验证码
- **THEN** 系统生成码、存哈希、通过 SMTP 发信，返回成功

### Scenario: 频率限制
- **WHEN** 同一邮箱在 60 秒内再次请求
- **THEN** 返回 429 并给出剩余等待秒数

### Scenario: 每小时上限
- **WHEN** 同一邮箱一小时内第 6 次请求
- **THEN** 返回 429

### Scenario: 过期
- **WHEN** 使用超过 10 分钟的验证码
- **THEN** 校验失败，提示已过期

### Scenario: 错误次数用尽
- **WHEN** 同一验证码被输错 5 次
- **THEN** 该码作废，之后即使输入正确也不通过

### Scenario: 用途隔离
- **WHEN** 用注册用途的验证码去走找回密码
- **THEN** 校验失败

### Scenario: 不存明文
- **WHEN** 检查数据库中的验证码记录
- **THEN** 找不到明文码值，只有哈希

验收：A6

## Requirement: registration-email-verification 注册时的邮箱验证

注册流程在原有字段之外，增加图形验证码与邮箱验证码校验。

- 顺序：图形验证码 → 邮箱验证码 → 其余既有校验（邀请码、密码、昵称/邮箱唯一性）。
- SMTP 已配置时，注册**必须**带正确的邮箱验证码；未配置时**跳过**该项。
- hCaptcha 已配置时，注册**必须**带有效的 captcha token；未配置时跳过。
- 验证码校验失败时**不得消耗邀请码**——这与既有「任何校验失败都不消耗邀请码」的语义一致。
- 验证码校验通过但后续失败（如昵称冲突），该验证码是否消耗由实现决定，但邀请码必须保留。

### Scenario: 带正确验证码注册
- **WHEN** SMTP 与 hCaptcha 均已配置，提交正确的 captcha token 与邮箱验证码
- **THEN** 注册成功，邀请码被核销

### Scenario: 验证码错误不消耗邀请码
- **WHEN** 邮箱验证码错误或过期
- **THEN** 返回 400，邀请码仍为未使用

### Scenario: 未配置时降级
- **WHEN** SMTP 未配置
- **THEN** 注册不要求邮箱验证码，仍可正常完成注册

### Scenario: hCaptcha 失败
- **WHEN** hCaptcha 已配置但 token 无效
- **THEN** 返回 400 且不消耗邀请码

验收：A7

## Requirement: password-reset 忘记密码

用户可通过邮箱验证码重置密码，无需登录。

- 第一步：请求验证码（复用邮箱验证码机制，用途为 `reset-password`）。
- 第二步：提交邮箱 + 验证码 + 新密码，校验通过后**直接设置新密码**。
- SMTP 未配置时该功能不可用，返回明确的「未配置」错误。
- 重置成功后，该用户的所有会话应失效（旧密码已作废）。
- 邮箱不存在时的响应不得泄露账号是否存在——统一返回「如果该邮箱已注册，验证码已发送」这类措辞。

### Scenario: 重置成功
- **WHEN** 用户用有效验证码提交新密码
- **THEN** 返回成功，新密码可登录，旧密码失效

### Scenario: 未配置 SMTP
- **WHEN** SMTP 未配置时请求重置
- **THEN** 返回明确错误，说明邮件功能未配置

### Scenario: 不泄露邮箱是否存在
- **WHEN** 用一个不存在的邮箱请求验证码
- **THEN** 响应与真实邮箱的情况无法区分

### Scenario: 重置后踢掉旧会话
- **WHEN** 重置密码成功
- **THEN** 该用户此前的所有会话失效

验收：A8

## Requirement: account-api-compatibility 既有能力不回归

本次新增不改变既有接口行为。

- 注册的既有字段与错误码不变，邀请码语义不变。
- `GET /api/v1/me` 字段不变；`POST /api/v1/me/avatar` 与 `GET /api/v1/users/:id/avatar` 行为不变。
- 所有错误响应仍是 `{ error: { code, message } }`，`message` 为可直接展示的中文。

### Scenario: 既有测试全绿
- **WHEN** 运行完整测试套件
- **THEN** 既有全部用例通过

### Scenario: 错误形状不变
- **WHEN** 任意新增端点返回错误
- **THEN** 响应形如 `{ error: { code, message } }`

验收：A9
