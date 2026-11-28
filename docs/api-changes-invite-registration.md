# API 变更说明 · 邀请码注册与用户分级

面向客户端前端。**2026-11-25 实测**：以临时数据库启动 `src/server.mjs`，逐端点发真实请求，下面的状态码与字段都来自实际响应。

- 后端 `reachapi.niuma.art`
- 本文只讲**这次变更**；完整契约见 [API.md](./API.md)

## 一句话总结

新增**公开注册端点**（需邀请码），用户被分为 `free` / `pro` 两档并影响频道数量与配图能力；登录改为**邮箱或昵称都能用**；新增**用户信息**与**头像**端点。**所有既有端点保持兼容**，但登录与注册的响应急需读一遍——里面新增了客户端要用的字段。

---

## 一、需要前端立刻改的地方

### 1. 登录响应新增字段（破坏性：字段变多，形状兼容）

`POST /api/v1/login` 的请求体**没变**，但 `username` 现在可以填**邮箱或昵称**。响应多了一个 `capabilities`，`user` 里也多了字段：

```json
{
  "token": "22B1pkG4vHAjz_Ha-4Pf1_tRVJm8V6UDg-Gl7sugmVI",
  "expiresAt": "2026-12-02T03:13:11.433Z",
  "user": {
    "id": "usr_6029d0d2-2fda-432d-9fa3-8efe0d4eb813",
    "name": "前端",
    "email": "fe@example.com",
    "tier": "pro",
    "avatarUrl": null
  },
  "capabilities": {
    "tier": "pro",
    "ask": true,
    "briefImages": true,
    "channelLimit": 10
  }
}
```

- `user.email` / `user.tier` / `user.avatarUrl` —— 新增。`avatarUrl` 为 `null` 表示没设置头像。
- `capabilities` —— **新增，客户端必须据此渲染入口**（见第三节）。
- 登录失败仍然是 `401`，且**不区分**「用户不存在」与「密码错误」，这条没变。

### 2. 注册是全新端点

见第二节。如果前端已有"注册"入口占位，现在可以接上。

### 3. Ask 按钮的显示条件变了

以前所有用户都有 Ask。现在**当时所有档位都允许 Ask**，但仍请用 `capabilities.ask` 判断，不要硬编码 `true`——将来某档位若被关闭，你无需发版。

```js
if (me.capabilities.ask) showAskButton();
```

---

## 二、新增端点

### 2.1 注册（公开，不需要 Bearer）

```
POST /api/v1/register
Content-Type: application/json

{
  "nickname": "前端",
  "email": "fe@example.com",
  "password": "password-123",
  "passwordConfirm": "password-123",
  "inviteCode": "KYYPVTJB27NUCQE2"
}
```

**成功 `201`** —— 响应形状与登录**完全一致**，客户端拿到 `token` 即可直接进入，**不需要再调一次登录**：

```json
{
  "token": "Tgw-51C2_FixmUUaeiUIRAPJG8erR9okkVEcloRn9Js",
  "expiresAt": "2026-12-02T03:13:10.923Z",
  "user": {
    "id": "usr_6029d0d2-2fda-432d-9fa3-8efe0d4eb813",
    "name": "前端",
    "email": "fe@example.com",
    "tier": "pro",
    "avatarUrl": null
  },
  "capabilities": { "tier": "pro", "ask": true, "briefImages": true, "channelLimit": 10 }
}
```

`tier` 由**邀请码绑定**决定，用户不能自选。

**失败响应**（都是 `{ error: { code, message } }`）：

| 状态 | code | 触发条件 | 建议提示 |
|---|---|---|---|
| 400 | `invite_not_found` | 邀请码不存在 | 邀请码无效，请检查 |
| 400 | `invite_used` | 邀请码已被用过（**严格一次性**） | 该邀请码已被使用 |
| 400 | `invite_revoked` | 邀请码被管理员作废 | 该邀请码已失效 |
| 400 | `nickname_required` | 昵称为空 | 请填写昵称 |
| 400 | `nickname_too_long` | 昵称超 40 字 | 昵称最多 40 个字符 |
| 400 | `email_required` | 邮箱为空 | 请填写邮箱 |
| 400 | `email_invalid` | 邮箱格式不对 | 邮箱格式不正确 |
| 400 | `password_required` | 密码为空 | 请填写密码 |
| 400 | `password_too_short` | 密码不足 8 位 | 密码至少 8 位 |
| 400 | `password_confirm_required` | 没填第二次密码 | 请再次输入密码 |
| 400 | `password_mismatch` | 两次密码不一致 | 两次输入的密码不一致 |
| 409 | `nickname_taken` | 昵称已被占用 | 该昵称已被使用 |
| 409 | `email_taken` | 邮箱已被占用 | 该邮箱已被使用 |

**两个重要行为，建议前端知晓：**

- **校验失败不会消耗邀请码**。用户密码打错可以重试，邀请码仍有效。
- **邮箱不验证**：不发送验证邮件，也不需要填写验证码。注册成功即可登录。

### 2.2 当前用户信息

```
GET /api/v1/me
Authorization: Bearer <token>
```

```json
{
  "id": "usr_6029d0d2-2fda-432d-9fa3-8efe0d4eb813",
  "name": "前端",
  "email": "fe@example.com",
  "tier": "pro",
  "avatarUrl": null,
  "createdAt": "2026-11-25T03:13:10.477Z",
  "channelCount": 0,
  "capabilities": { "tier": "pro", "ask": true, "briefImages": true, "channelLimit": 10 }
}
```

- `channelCount` 是**自己拥有**的频道数（不含订阅的），可与 `capabilities.channelLimit` 一起做"还能建几个"的提示。
- 响应**绝不含**任何密码哈希或 token 哈希。

### 2.3 上传头像（仅本人）

```
POST /api/v1/me/avatar
Authorization: Bearer <token>
Content-Type: multipart/form-data
字段名：avatar
```

```json
{ "avatarUrl": "/api/v1/users/usr_.../avatar" }
```

限制与错误：

| 状态 | code | 条件 |
|---|---|---|
| 400 | `avatar_empty` | 文件为空 |
| 400 | `avatar_too_large` | 超过 **2MB** |
| 400 | `avatar_unsupported_type` | 不是 **PNG / JPEG / GIF / WebP** |
| 400 | `invalid_input` | 字段缺失或 multipart 解析失败 |

- 类型判定看**文件内容**而不是扩展名或 Content-Type，所以改后缀名骗不过去。
- 换头像会自动删掉旧文件。
- **注册页不提供头像上传**——这是刻意的，注册流程只收昵称/邮箱/密码/邀请码。

### 2.4 读取头像（公开，不需要 Bearer）

```
GET /api/v1/users/:id/avatar
```

- 成功：`200`，`Content-Type: image/png|image/jpeg|image/gif|image/webp`，响应体是图片字节。
- 没设置头像：`404 { error: { code: "avatar_not_found", ... } }`（**是 404，不是 500**，请按"没有头像"处理并显示默认头像）。
- 可以直接当 `<img src>` 用，不需要带 Authorization：

```html
<img src={`https://reachapi.niuma.art${user.avatarUrl}`} />
```

---

## 三、用户档位

| tier | 自建频道上限 | Ask | 日报配图 | 说明 |
|---|---|---|---|---|
| `admin` | 不限 | ✅ | ✅ | 后台账号，客户端一般不会遇到 |
| `free` | **1** | ✅ | ❌ | 可订阅、可用 Ask，自建 1 条 |
| `pro` | **10** | ✅ | ✅ | 可订阅、可用 Ask，自建 10 条 |

> 2026-11-28 更正：付费档统一为 `pro`；原付费用户与邀请码自动迁移，权益不变。当前档位只有 admin/free/pro。

### `capabilities` 是唯一判断依据

```json
{
  "tier": "free",
  "ask": true,          // 能否使用 Ask
  "briefImages": false, // 能否使用日报配图（本版本还没实现配图功能，先按此渲染占位/隐藏）
  "channelLimit": 1     // 自建频道上限；null 表示不限
}
```

规则：

- **不要**在前端硬编码档位与数值的对应关系，一律读 `capabilities`。
- `channelLimit` 为 `null` 时表示不限。
- 档位变化后**无需重新登录**：下次调 `/api/v1/me` 就是新值。如果用户在别处被改档，你的本地缓存要允许刷新。

### 创建频道时的配额

`POST /api/v1/channels` 在超出上限时返回 **`403`**：

```json
{
  "error": {
    "code": "channel_quota_exceeded",
    "message": "免费档位最多拥有 1 个频道，当前已有 1 个；升级档位或删除不再使用的频道后可继续创建"
  }
}
```

前端处理建议：捕获 `channel_quota_exceeded` → 弹"已达上限"并引导删除旧频道或联系管理员升级，**不要**当成网络错误。

**注意**：**订阅别人的频道不占配额**。`free` 用户订阅 10 个频道后，仍能建自己那 1 个。删除自己的频道会立刻释放配额。

---

## 四、登录标识的变化

`POST /api/v1/login` 的 `username` 字段现在**同时接受邮箱与昵称**：

```json
{ "username": "fe@example.com", "password": "password-123" }   // ✅ 邮箱
{ "username": "前端",            "password": "password-123" }   // ✅ 昵称
```

- 两者都唯一，不会有一个标识对应两个账号的情况。
- 邮箱大小写不敏感（`Fe@Example.com` 与 `fe@example.com` 视为同一账号）。
- 后台管理页面仍只用昵称登录，与客户端无关。

---

## 五、需要前端配合的两处文案

1. **注册表单**：字段依次为 昵称、邮箱、密码、确认密码、邀请码。邮箱旁可标注"暂不需要验证"。
2. **头像**：不在注册流程里。建议放在"我的/设置"页，用 `POST /api/v1/me/avatar` 上传，用 `user.avatarUrl` 展示；为 `null` 时显示默认头像。

---

## 六、兼容性说明

| 项 | 变化 | 前端是否需要改 |
|---|---|---|
| `POST /api/v1/login` | 响应新增 `user.email/tier/avatarUrl` 与 `capabilities`；`username` 可用邮箱 | 建议改（用上新字段） |
| 其他既有端点 | **无变化** | 否 |
| 频道对象 | **无变化**（未新增字段） | 否 |
| 错误响应形状 | 无变化，仍是 `{ error: { code, message } }` | 否 |

---

## 七、已知限制（如实列出）

- **邮箱不验证**：任何拿到邀请码的人可以用任意邮箱注册，系统不会拦截。若需防冒用，后续要加验证邮件。
- **日报配图只有能力位**：`capabilities.briefImages` 已按档位返回，但**本版本没有任何配图生成功能**。前端可按它预留位置或直接隐藏。
- **头像存服务端本地**，未做 CDN 与缩放；建议前端自行限制展示尺寸。
- **邀请码永久有效**：泄漏后只能由管理员手工作废。

---

## 附：错误码速查

| code | 状态 | 含义 |
|---|---|---|
| `invite_not_found` | 400 | 邀请码不存在 |
| `invite_used` | 400 | 邀请码已被使用 |
| `invite_revoked` | 400 | 邀请码已作废 |
| `nickname_required` / `nickname_too_long` / `nickname_taken` | 400 / 400 / 409 | 昵称问题 |
| `email_required` / `email_invalid` / `email_taken` | 400 / 400 / 409 | 邮箱问题 |
| `password_required` / `password_too_short` / `password_confirm_required` / `password_mismatch` | 400 | 密码问题 |
| `channel_quota_exceeded` | 403 | 自建频道数超档位上限 |
| `avatar_empty` / `avatar_too_large` / `avatar_unsupported_type` | 400 | 头像上传问题 |
| `avatar_not_found` | 404 | 该用户没有头像 |
