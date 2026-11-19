# 手机端契约

状态：草稿，只含手机端需要的端点；一经确认只增不改。后端 `reachapi.niuma.art`，管理员页 `reachnews.niuma.art`。

## 约定

- 全部 `GET`/`POST`，JSON；时间一律 RFC 3339 带时区（`2026-11-19T07:00:00+08:00`）。
- 鉴权：`Authorization: Bearer <token>`，token 由管理员创建用户时签发，明文只显示一次。
- 列表一律游标分页：`?cursor=<opaque>&limit=20`，响应 `{ items: [...], nextCursor: string | null }`。
- 错误：HTTP 状态码 + `{ error: { code, message } }`。

## 端点

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/channels` | 我的频道列表（含 Follow），带 `enabled`、`connectorIds`、`lastBriefAt` |
| GET | `/api/v1/channels/:id` | 频道详情：提示词、口吻、采集时间表、连接器 |
| GET | `/api/v1/channels/:id/briefs` | 该频道的 Brief 列表，倒序，游标分页 |
| GET | `/api/v1/briefs/:id` | Brief 详情：结构化的分节与条目，每条带 `itemIds` 引用 |
| GET | `/api/v1/briefs/:id/items/:itemId` | 某条素材的原文（按需拉取，不进列表） |
| POST | `/api/v1/briefs/:id/ask` | 发起一次 Ask；请求 `{ message }`，响应为对话轮次 |
| GET | `/api/v1/briefs/:id/ask` | 该期 Brief 的对话历史，游标分页 |
| POST | `/api/v1/channels/:id/run` | 立即生成一期；响应 `{ runId, state }`，同步/异步见下 |
| GET | `/api/v1/runs/:id` | 单次运行状态，用于轮询 |
| GET | `/api/v1/channels/:id/runs` | 运行历史（含 `missed` / `failed`），游标分页 |
| POST | `/api/v1/follows` | 新建 Follow；`{ sourceBriefId? , prompt, tone?, connectorIds? }` |
| PATCH | `/api/v1/channels/:id` | 改频道（含启停、连接器开关）；非空闲时返回 409 |
| GET | `/api/v1/cursor` | 轮询入口：`?since=<rfc3339>` 返回该时间之后新增/变更的 Brief 与频道摘要 |

## 未决

- `POST /channels/:id/run` 是同步返回还是仅返回 runId 由客户端轮询：倾向后者，与 `/runs/:id` 统一。
- `GET /cursor` 是否需要 SSE 变体：Q18 已定只做普通 HTTP，暂不加。
