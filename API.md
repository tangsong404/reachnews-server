# 手机端契约

依据 **2026-11-21 实测**：在工作区内以临时数据库启动 `src/server.mjs`，灌入 fixture 后逐端点发真实请求。
状态码与字段形状来自实际响应。凡与设计不一致或未实现处，在「已知缺口」单列，不做美化。

- 后端 `reachapi.niuma.art` → `127.0.0.1:5100`
- 管理员页 `reachnews.niuma.art` → `127.0.0.1:5101`

## 约定

- 时间戳：**UTC ISO 8601 带 `Z`**，毫秒精度，如 `2026-11-21T01:35:34.264Z`。
  采集时间表里的 `HH:MM` 才按 `Asia/Shanghai` 解释（时区可由 `GET /api/v1/settings` 读到）。
- 分页：`?cursor=<offset>&limit=<n>`；`limit` 缺失/`0`/非数字 → 20，负数 → 1，>100 → 100。
  响应 `{ items: [...], nextCursor: string | null }`。`cursor` 是整数偏移，不是 opaque token。
- 错误：非 2xx 一律 `{ "error": { "code": "...", "message": "..." } }`。
- 请求体不是合法 JSON → `400 invalid_input`（不是 500）。

## 鉴权（与上一版完全不同）

手机端**不再使用管理员预签发的长期 Token**。改为用户凭自己的账号密码登录换取会话凭证：

```
POST /api/v1/login   { "username", "password" }
  → 200 { token, expiresAt, user: { id, name } }
  → 401 { error: { code: "unauthorized", message: "Invalid username or password" } }
  → 429 { error: { code: "too_many_attempts" }, retryAfterSeconds }  + Retry-After 头
```

- 之后所有 `/api/v1/*` 请求带 `Authorization: Bearer <token>`。
- 凭证有效期 **7 天**（`expiresAt` 明确给出）。
- 登录失败**不区分**「用户不存在」与「密码错误」，防账号枚举。
- 同一用户名 **5 分钟内失败 5 次**触发限流，`retryAfterSeconds` 是窗口剩余秒数，客户端应按它退避。
- 会话分 `mobile` 与 `admin` 两种 scope：**手机端 token 不能调 `/admin/*`，后台 Cookie 也不能调手机端 API**。
  实测：登出后原 token 立即 401。

```
POST /api/v1/logout  → 200 { ok: true }   无有效会话 → 401
```

无凭证时任何受保护端点返回：
`401 { error: { code: "unauthorized", message: "Bearer session required; POST /api/v1/login to get one" } }`

## 端点

### 频道

| 方法 | 路径 | 实测 |
|---|---|---|
| GET | `/api/v1/channels` | `200`，游标分页，含 preset 与 follow |
| POST | `/api/v1/channels` | `201`；缺 name/prompt → `400` |
| GET | `/api/v1/channels/:id` | `200` / `404` |
| PATCH | `/api/v1/channels/:id` | `200` / `400` / `404` / `409` |
| DELETE | `/api/v1/channels/:id` | `200 { id, deleted: true }` / `404` / `409` |

频道对象：

```json
{
  "id": "chn_381b52c9-…",
  "name": "AI",
  "prompt": "…",
  "tone": "…",
  "schedule": { "mon": ["08:00"] },
  "enabled": true,
  "connectorIds": ["b5abd909-…"],
  "connectors": [
    { "id": "b5abd909-…", "name": "HN 首页", "kind": "hn", "removed": false }
  ],
  "lastBriefAt": "2026-11-21T01:35:34.264Z",
  "kind": "channel",
  "createdAt": "…",
  "updatedAt": "…"
}
```

- `kind` ∈ `channel` / `follow` / `preset`。
- `schedule` 键 `mon`…`sun`，值 `"HH:MM"` 数组；未配置的星期不出现。
- `connectors` 是 `connectorIds` 的**展开**（名字与类型），省掉客户端二次查询。
  连接器已从代码移除时 `removed: true`、`name`/`kind` 为 `null`（或用原名），客户端应显示为「已失效」。
- `GET /api/v1/channels` **同时返回 preset**（`kind: "preset"`）。客户端需按 kind 过滤，不要假设列表里全是可运行频道。

创建（`POST`）请求体：`{ name, prompt, tone?, schedule?, connectorIds?, enabled? }`。
`schedule` 格式错误 → `400 invalid_input`；`connectorIds` 含未知或已停用 id → `400 invalid_connector`。

修改（`PATCH`）可改 `name` / `prompt` / `tone` / `enabled` / `schedule` / `connectorIds`，只处理出现的字段。

三个 `409` 必须分别处理：

| 触发 | code | message 示例 |
|---|---|---|
| 频道有 `queued`/`collecting`/`writing` 的运行 | `busy` | `Channel is not idle` |
| 改的是预设模板 | `preset_read_only` | `预设是模板，不能直接修改；请实例化后再改` |
| 删除时有活跃运行 | `busy` | `Channel has 1 active run(s); wait or cancel first` |

删除是**软删除**：频道从列表消失，历史日报与素材保留。

### 预设模板

| 方法 | 路径 | 实测 |
|---|---|---|
| GET | `/api/v1/presets` | `200`，不分页（`nextCursor: null`） |
| POST | `/api/v1/presets/:id/instantiate` | `201` 返回新建频道 / `404` |

预设是模板，**不能直接修改、不参与运行**（都返回 `409 preset_read_only`）。实例化会复制
`name`/`prompt`/`tone`/`schedule`/`connectorIds`，新对象 `kind` 变为 `channel`。

预设项形状：`{ id, name, prompt, tone, schedule, connectorIds }`（无 `createdAt`、无展开的 `connectors`）。

### 连接器

| 方法 | 路径 | 实测 |
|---|---|---|
| GET | `/api/v1/connectors` | `200` |

```json
{ "items": [ { "id": "b5abd909-…", "name": "HN 首页", "kind": "hn" } ], "nextCursor": null }
```

只暴露 `id`/`name`/`kind`，**永不返回 config**（可能含 headers 等凭证）。
已停用或已从代码移除的连接器不出现在此列表。不分页。

### 日报

| 方法 | 路径 | 实测 |
|---|---|---|
| GET | `/api/v1/briefs` | `200`，**跨频道**全量，游标分页 |
| GET | `/api/v1/channels/:id/briefs` | `200` / `404` |
| GET | `/api/v1/briefs/:id` | `200` / `404` |
| GET | `/api/v1/briefs/:id/items/:itemId` | `200` / `404` |

`GET /api/v1/briefs` 比单频道版本**多两个字段**：`channelName`、`channelKind`。

```json
{
  "id": "brf_467e276f-…",
  "channelId": "chn_381b52c9-…",
  "title": "b1",
  "sections": [
    {
      "title": "rss",
      "connectorId": "rss",
      "items": [ { "title": "i1", "summary": "s", "itemIds": ["itm_28be61c7-…"] } ]
    }
  ],
  "memorySummary": "mem",
  "createdAt": "2026-11-21T01:35:34.264Z"
}
```

- `sections` 现在**按来源连接器分组**，`section.connectorId` 是该组的连接器；`title` 是连接器名。
  模型不再自造二级分类，也不再精选条目——组内列出本期从该连接器采到的全部条目。
- 条目仍带 `itemIds` 引用，可点开原文。

素材原文：

```json
{ "id": "itm_28be61c7-…", "title": "i1", "url": "https://e.test/1", "publishedAt": null, "metadata": {}, "content": "raw" }
```

`content` 是原始文件内容（RSS 为原始 XML 片段，GitHub 为原始 JSON 字符串）。

### Ask

| 方法 | 路径 | 实测 |
|---|---|---|
| POST | `/api/v1/briefs/:id/ask` | `201` / `400` / `404` |
| GET | `/api/v1/briefs/:id/ask` | `200` / `404`，游标分页 |

```json
{
  "message": "这条哪来的",
  "answer": "已基于「b1」的归档摘要记录问题：…当前可用摘要：mem",
  "citedItemIds": ["itm_28be61c7-…"],
  "deterministic": true
}
```

- `citedItemIds` 汇总本期 sections 里所有 `itemIds` 去重，客户端据此渲染引用卡。
- **`deterministic: true` 是诚实的标记**：当前 `answer` 是字符串拼接，**没有调用 LLM**。
  看到这个字段为 `true`，客户端不应把它呈现为「agent 的智能回复」。
- 历史响应字段已统一为 **camelCase**（`createdAt`），与其余端点一致。

### 运行

| 方法 | 路径 | 实测 |
|---|---|---|
| POST | `/api/v1/channels/:id/run` | `202 { runId, state: "queued" }` / `404` / `409` |
| GET | `/api/v1/channels/:id/runs` | `200` / `404`，游标分页 |
| GET | `/api/v1/runs/:id` | `200` / `404` |
| POST | `/api/v1/runs/:id/retry` | `202` / `400` |
| POST | `/api/v1/runs/:id/resume` | `202` / `400` |
| POST | `/api/v1/briefs/:id/regenerate` | `202 { sourceBriefId, runId, state }` |

```json
{
  "id": "run_a288a8f4-…",
  "state": "published",
  "trigger": "manual",
  "startedAt": "2026-11-21T01:35:34.249Z",
  "finishedAt": "2026-11-21T01:35:34.264Z",
  "missedReason": null,
  "createdAt": "2026-11-21T01:35:34.244Z"
}
```

- `state` ∈ `queued` `collecting` `writing` `published` `failed` `missed` `cancelled`。
- `trigger` 实测值：`manual` `schedule` `regenerate` `retry` `resume` `failure-retry`。
- 对预设频道触发运行 → `409 preset_read_only`。
- 频道已有活跃运行 → `409 busy`（**实测确认生效**：手工插入 `queued` 运行后，run/PATCH/DELETE 三者都返回 409）。
- `retry` 仅接受 `failed`/`missed`；`resume` 仅接受 `failed` 且未续跑过。
  对 `published` 运行调用两者都返回 `400 bad_request`（不是 409）。

### 轮询

| 方法 | 路径 | 实测 |
|---|---|---|
| GET | `/api/v1/cursor?since=<ISO8601>` | `200` |

```json
{
  "briefs":   [ { "id": "brf_…", "channelId": "chn_…", "title": "b1", "createdAt": "…" } ],
  "channels": [ { "id": "chn_…", "name": "AI", "enabled": true, "updatedAt": "…" } ]
}
```

- 字段已统一为 **camelCase**，`enabled` 是**布尔**（上一版是整数 `1`/`0`）。
- 无 `since` 时回落 `1970-01-01T00:00:00.000Z`，即全量。
- 不是分页端点，没有 `nextCursor`。已删除频道的数据不会出现。

### 设置与健康检查

| 方法 | 路径 | 实测 |
|---|---|---|
| GET | `/api/v1/settings` | `200 { timeZone: "Asia/Shanghai" }` |
| GET | `/health` | `200`，无需鉴权 |

`timeZone` 告诉客户端采集时间表的 `HH:MM` 按哪个时区解释。

### Follow

| 方法 | 路径 | 实测 |
|---|---|---|
| POST | `/api/v1/follows` | `201 { id, kind: "follow" }` / `400` / `404` |

- `{ "sourceBriefId": "brf_…" }` — 从某期日报派生，继承父频道 `prompt`/`tone`/`schedule`/`connectorIds`，
  名称默认 `Follow: <日报标题>`。父日报不存在 → `404`。
- `{ "prompt": "跟踪这个项目" }` — 手动新建，`schedule` 为空 `{}`（**不会自动调度**），`connectorIds` 为空。
- 也接受 `connectorIds`（会校验，未知 id → `400 invalid_connector`）。

## 已知缺口（实测确认）

1. **`Ask` 不接 LLM。** 返回固定拼接文本，响应里带 `deterministic: true` 自曝这一点。
   设计里「让 agent 通过连接器补充内容」「调整口吻需确认」都还没有落地链路。
2. **「至少一个连接器」仍未被强制。** 创建/修改频道都允许 `connectorIds: []`。
   实测：这样的频道 `enabled: true` 可以正常存在，触发运行会**立刻 `missed`（`no-material`）**，
   因为 `run-engine` 的 `!connectors.length` 分支直接跳过采集。
   设计 Q3/Q28 要求的「开启频道至少一个连接器」目前只在运行时退化为 Missed，没有前置校验。
3. **未实现的方法返回 `404` 而非 `405`**：实测 `PUT /api/v1/channels` → `404 not_found`。
   客户端无法据此区分「路径写错」与「方法不对」。管理 API 的 connector 端点倒是正确返回 405。
4. **`regenerate` 不保证复用素材。** 它创建 `trigger: "regenerate"` 的新运行并重新走整条流程；
   若频道当时无可用连接器，实测直接产出 `missed`（`no-material`），而不是复用原日报的素材。
   这与「复用同一批素材重写」的设计（Q54=A）不符。
5. **预设与频道共用同一张表**，因此 `GET /channels` 会混入 `kind: "preset"` 的模板。
   客户端必须自行按 `kind` 过滤，否则会把模板当成用户频道展示。

## 与上一版契约的主要差异

| 上一版 | 现在 |
|---|---|
| 管理员预签发长期 Bearer Token | 用户 `POST /api/v1/login` 换 7 天会话凭证 |
| 无 `/login`、`/logout`、`/presets`、`/connectors`、`/settings`、跨频道 `/briefs` | 全部存在 |
| 手机端不能建频道 | `POST`/`DELETE /api/v1/channels` 已可用 |
| `sections` 由模型自造分类 | 按来源连接器分组，带 `connectorId` |
| `/cursor` 与 `/ask` 历史为 snake_case，`enabled` 为整数 | 已统一 camelCase / 布尔 |
| 无预设概念 | `GET /presets` + `POST /presets/:id/instantiate` |
