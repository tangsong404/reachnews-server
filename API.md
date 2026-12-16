# 手机端契约

账号与历史接口依据 **2026-11-21 实测**；采集 Skill 迁移依据 **2026-11-27 临时库测试（未部署）**：在工作区内以临时数据库启动 `src/server.mjs`，灌入 fixture 后逐端点发真实请求。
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
- 采集配置错误：`400 collector_skill_required`（缺少可用 Skill）、`400 invalid_collector_skill`（未知/停用/未批准），旧 `connectorIds` 写入返回 `400 collector_migration_required`。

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
| GET | `/api/v1/channels` | `200`，游标分页；默认「自己的 + 已订阅的」，`?discover=1` 列全部已公开 |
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
  "collectorSkillIds": ["skl_…"],
  "collectorSkills": [{"id":"skl_…","name":"user-collector","description":"用户提供的采集能力","version":"内容哈希","available":true,"reason":null,"message":"可用"}],
  "collectionStatus": {"available":true,"pausedReason":null},
  "connectorIds": [],
  "connectors": [

  ],
  "lastBriefAt": "2026-11-21T01:35:34.264Z",
  "kind": "channel",
  "published": true,
  "owner": "creator",
  "subscribed": false,
  "subscriptionColor": null,
  "subscriptionId": null,
  "createdAt": "…",
  "updatedAt": "…"
}
```

- `kind` ∈ `channel` / `follow`（**已无 `preset`**：订阅是关系，不是类型）。
- `published`：是否公开。只有管理员能切换；普通用户没有公开入口。
- `owner` ∈ `creator` / `subscriber`：当前用户相对该频道是创建者还是订阅者。
- `subscribed` / `subscriptionColor` / `subscriptionId`：订阅关系的现状；未订阅时为 `false` / `null` / `null`。
  订阅时未给颜色则 `subscriptionColor` 为**空字符串**（不是 `null`），客户端需按「空 = 未设置」处理。
- `schedule` 键 `mon`…`sun`，值 `"HH:MM"` 数组；未配置的星期不出现。
- `collectorSkills` 是选定 Skill 的安全信息；`connectorIds` / `connectors` 仅保留旧频道的历史引用，不能写入。
  连接器已从代码移除时 `removed: true`、`name`/`kind` 为 `null`（或用原名），客户端应显示为「已失效」。
- `GET /api/v1/channels` 默认返回**自己创建的 + 已订阅的**频道。
- `GET /api/v1/channels?discover=1` 返回**全部已公开频道**（含自己创建的），供客户端展示「可订阅」列表；
  每条带 `subscribed` 与 `subscriptionColor`。未公开频道对非创建者完全不可见（详情也 404）。

创建（`POST`）请求体：`{ name, prompt, tone?, schedule?, collectorSkillIds, enabled? }`。
启用时至少一个可用 Skill；`enabled:false` 可保存空绑定草稿。时间表格式错误仍为 `400 invalid_input`。

修改（`PATCH`）可改 `name` / `prompt` / `tone` / `enabled` / `schedule` / `collectorSkillIds`，只处理出现的字段。

三个 `409` 必须分别处理：

| 触发 | code | message 示例 |
|---|---|---|
| 频道有 `queued`/`collecting`/`writing` 的运行 | `busy` | `Channel is not idle` |
| 订阅者改别人的频道 | `subscriber_read_only` | `订阅者不能修改频道；请先 fork 成自己的频道` |
| 删除时有活跃运行 | `busy` | `Channel has 1 active run(s); wait or cancel first` |

删除是**软删除**：频道从列表消失，历史日报与素材保留。

### 订阅

订阅是「用户 × 频道」上的一条关系，不是一个频道对象，也不是一种 `kind`。
公开频道由服务端按创建者的时间表统一调度，**产出一期日报**，全部订阅者读同一份。

| 方法 | 路径 | 实测 |
|---|---|---|
| POST | `/api/v1/channels/:id/subscribe` | `201` 新建 / `200` 已订阅（幂等） |
| PATCH | `/api/v1/channels/:id/subscribe` | `200` 只改颜色 / `400` / `404` |
| DELETE | `/api/v1/channels/:id/subscribe` | `200` / `404` |
| POST | `/api/v1/channels/:id/fork` | `201` 返回自己的新频道 / `403` / `404` |

订阅体只有 `color` 一个字段（客户端自定义字符串，≤ 32 字符，服务端不维护色值枚举）。
订阅响应：`{ id, channelId, color, createdAt, subscribed: true }`。

四条 `409`/`403`/`404` 要分别处理：

| 触发 | 状态 | code |
|---|---|---|
| 频道不存在 | `404` | `not_found` |
| 频道未公开（且不是自己的） | `403` | `not_published` |
| 订阅自己的频道 | `409` | `own_channel` |
| 订阅者去改频道 / 触发运行 | `403` | `subscriber_read_only` |

- 订阅者只能改 `color`；提交 `prompt` / `tone` / `schedule` / `connectorIds` 会被忽略。
- 订阅者能读到该频道**全部**已发布日报（含订阅之前的历史）。
- 取消订阅后，该频道立即从列表、详情、日报与 `/cursor` 消失；频道与已发布日报**不删除**。
- 管理员取消公开时同样立即对订阅者隐藏，但订阅记录保留——重新公开即自动恢复。
- **fork** 复制 `name`/`prompt`/`tone`/`schedule`/`collectorSkillIds` 生成自己的私有频道，
  原频道不变，同时**自动取消原订阅**。
- `GET /api/v1/presets` 与 `POST /api/v1/presets/:id/instantiate` 已下线，返回
  `404 presets_removed`。

### 采集 Skill 目录

`GET /api/v1/collector-skills`（Bearer）返回 `{items:[{id,name,description,version,available,reason,message}],nextCursor}`，只列已启用、collector 角色且版本已批准的 Skill，支持普通游标分页。不会返回脚本、许可键、凭据或磁盘路径。

`GET /api/v1/connectors`（Bearer）返回当前用户视角的连接器目录：`{items:[{id,name,kind:"skill",description,iconUrl,version,keys:[{key,configured}],connected}],nextCursor}`。`keys` 只说明每个凭据键是否已由当前用户连接，不返回值、掩码或密文；连接器包正文、脚本与批准键列表仍不返回。

### 用户连接器凭据（2026-12-16）

连接器账号由每个用户自己连接，服务端按 `(user_id, skill_id, key)` 加密保存；采集运行只使用频道所属用户的凭据，管理员不再统一预置。管理员旧「环境变量」入口已下线且其值不再注入采集。

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/connectors/:id/credentials` | `200 {id,name,keys:[{key,configured}]}`；只返回当前用户状态 |
| POST / PUT | `/api/v1/connectors/:id/credentials` | 请求 `{key,value}`；`200 {key,configured:true}`；写入前校验连接器已启用、版本已批准且该键获许可 |
| DELETE | `/api/v1/connectors/:id/credentials/:key` | 也可用 `?key=` 或 JSON `{key}`；`200 {key,configured:false,changed}`；只删除当前用户自己的凭据 |

- 错误：`400 invalid_credential`（空值、控制字符或超过 16384 字符）、`400 credential_not_permitted`（未许可键）、`403 collector_unavailable / skill_approval_required`、`404 skill_not_found`、`401 unauthorized`。
- 值永不回显，审计只记录键名；不同用户之间互不可见、互不影响。客户端解绑后，该用户正在进行的运行在下一次 Shell 前会停止使用旧凭据。
- 旧内置采集器已退出执行；旧连接器页重定向到技能页；管理员旧 mutation API 返回 `410 collectors_removed`。

旧频道无 Skill 时切换暂停，保留原时间表与历史。绑定后须显式启用，服务端不会猜测映射或自动恢复。`collectionStatus.pausedReason` 表示迁移/许可问题，不代表历史日报失效。

### 日报

2026-12-01 日报连接器图标增量（已部署5812a1b）：日报新增 `connectors:[{id,name,iconUrl,deleted}]`，按本期实际素材来源去重；连接器软删除保留历史图标。列表、详情及 cursor 摘要一致，完整字段/删除边界见 [API增量说明](<docs/api-changes-brief-connectors.md>)。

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
  "summary": "本期主线是 OpenSSL 的修复，Synology 的公告值得一并处理。",
  "body": {
    "paragraphs": [
      { "segments": [
        { "type": "text", "text": "过去 24 小时最值得动手的是 " },
        { "type": "link", "text": "OpenSSL 的修复", "url": "https://e.test/openssl", "itemId": "itm_28be61c7-…" },
        { "type": "text", "text": "，影响 EVP_EncodeBlock。" }
      ] }
    ]
  },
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

**`body` 与 `sections` 是两件不同的事，两个都要读：**

| 字段 | 是什么 | 给谁用 |
|---|---|---|
| `body` | 给人读的**精写成稿**：由模型重组、取舍、分段，在合适处挂原文链接 | 客户端正文渲染 |
| `sections` | 本期采集到的**全部条目**，按来源连接器分组 | 兼容旧客户端、管理员核对 |

- `summary`：这一期自己的描述，由模型按本期内容写一到两句；与 `memorySummary`（运行记忆）是两回事。
  未产出时为 `null`，客户端按无摘要处理。
- `title`：由模型生成的当期标题，要求具体反映本期内容，不应用频道名充当。
- `body` 为 `null` 表示这一期没有可读正文（升级前发布，或模型未产出）。此时按 `sections` 渲染。
- `body.paragraphs[]` 是段落，每段含 `segments[]`；segment 的 `type` 为 `text` 或 `link`。
  `link` 一定带 `url`，且**一定指向本期真实素材**——服务端会丢弃对不上素材的引用（降级为纯文字）。
- `body` 里**只有正文引用到的**条目；模型可以舍弃不值得写的素材，未写入的不代表没采到。
- `sections` 与既有契约**完全一致**：按来源连接器分组，组内是本期该连接器采到的全部条目，条目带 `itemIds`。
- 条目仍带 `itemIds` 引用，可点开原文。

素材原文：

```json
{ "id": "itm_28be61c7-…", "title": "i1", "url": "https://e.test/1", "publishedAt": null, "metadata": {}, "content": "raw" }
```

`content` 是原始文件内容（RSS 为原始 XML 片段，GitHub 为原始 JSON 字符串）。

### Ask

> **当前生产23acfbd／protocolVersion 3（12月4日20:05已部署）：** 每用户唯一长期Agent、存档／清空／归档／还原、个人说明、独立Agent状态与同执行多气泡协议见 [Ask Agent v3](<docs/ask-agent-v3-api.md>)。旧日报入口为同一Agent的兼容入口，不额外创建日报Agent；下述v1/v2为历史协议，当前前端以v3及capabilities为准。

> **历史发布82d3977／protocolVersion 2（12月3日18:07）：** 持久授权等待／恢复与Ask提示词后台编辑已上线，正式契约见 [审批闭环接口](<docs/ask-approval-v2-api.md>)。decision必须requestId+expectedVersion，202记录决定并恢复原execution，不再HTTP直接apply。以下旧说明为v1历史，前端以v2契约及capabilities为准。

**2026-12-03已部署3ae16e0：** 私人持久 Ask 已替代旧的共享占位回复，完整接入契约见 [Ask 后端 API](<docs/ask-backend-api.md>)。前端需联动升级，不可沿用旧201即时answer形状。

| 方法 | 路径 | 新契约 |
|---|---|---|
| POST | `/api/v1/briefs/:id/ask` | `202`，body `{message,requestId}`；返回会话、消息和后台execution，不含伪answer |
| GET | `/api/v1/briefs/:id/ask` | `200`，当前用户×该日报私人快照；独立分页游标 |
| GET | `/api/v1/ask/conversations/:id/events` | JSON轮询或Bearer SSE，按事件ID恢复，断线不取消 |
| POST | `/api/v1/ask/conversations/:id/executions/:executionId/cancel` | 请求停止当前用户的执行 |
| POST | `/api/v1/ask/conversations/:id/proposals/:proposalId/decision` | `{decision:"approve"|"reject"}`，全部业务写入需用户确认 |
| GET | `/api/v1/ask/conversations/:id/files/:artifactId` | 当前用户且日报仍可见时下载私人文本附件 |

原5812a1b/df08a01的Ask模板占位接口已被替换；客户端须更新为202后台执行协议。新实现不读旧共享sessions/asks，不提供连接器工具，不解密来源凭据；web_search明确未配置。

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
- 订阅者对自己的订阅频道触发运行 → `403 subscriber_read_only`（公开频道由服务端统一调度）。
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

- `{ "sourceBriefId": "brf_…" }` — 从某期日报派生，继承父频道 `prompt`/`tone`/`schedule`/`collectorSkillIds`，
  名称默认 `Follow: <日报标题>`。父日报不存在 → `404`。
- `{ "prompt": "跟踪这个项目" }` — 手动新建，`schedule` 为空 `{}`（**不会自动调度**）。
- 启用 Follow 必须配置 `collectorSkillIds`；缺少绑定返回 `400 collector_skill_required`。
  从 `sourceBriefId` 派生继承父频道的 Skill 绑定；未知、停用或未批准的 Skill 返回 `400 invalid_collector_skill`。
  显式提交旧 `connectorIds` 返回 `400 collector_migration_required`。

## 已知缺口（实测确认）

1. **`Ask` 不接 LLM。** 返回固定拼接文本，响应里带 `deterministic: true` 自曝这一点。
   设计里「让 agent 通过连接器补充内容」「调整口吻需确认」都还没有落地链路。
2. 内置采集器已移除。启用频道要求批准的用户 Skill；没有真实 Skill 时只可保留暂停配置，不再直接抓取旧来源。
3. **未实现的方法返回 `404` 而非 `405`**：实测 `PUT /api/v1/channels` → `404 not_found`。
   客户端无法据此区分「路径写错」与「方法不对」。旧 connector 管理写端点现在返回 410。
4. **`regenerate` 不保证复用素材。** 它创建 `trigger: "regenerate"` 的新运行并重新走整条流程；
   若频道当时无可用采集 Skill，返回明确的配置错误，而不是复用原日报的素材。
   这与「复用同一批素材重写」的设计（Q54=A）不符。
5. **普通用户不能公开自己的频道。** 公开状态只有管理员能切换，本期不开放用户侧入口；
   订阅他人公开频道的能力已经可用。

## 与上一版契约的主要差异

| 上一版 | 现在 |
|---|---|
| 管理员预签发长期 Bearer Token | 用户 `POST /api/v1/login` 换 7 天会话凭证 |
| 无 `/login`、`/logout`、`/connectors`、`/settings`、跨频道 `/briefs` | 全部存在（`/presets` 已按新模型下线） |
| 手机端不能建频道 | `POST`/`DELETE /api/v1/channels` 已可用 |
| `sections` 由模型自造分类 | 按来源连接器分组，带 `connectorId` |
| `/cursor` 与 `/ask` 历史为 snake_case，`enabled` 为整数 | 已统一 camelCase / 布尔 |
| 预设模板 + 实例化（复制一份自己的频道） | 频道公开 + 订阅（共用一份日报）+ fork（复制成自己的） |
