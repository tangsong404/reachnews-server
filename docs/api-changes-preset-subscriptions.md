# 手机端 API 变更说明：从「预设模板」到「频道公开 + 订阅」

- 变更日期：2026-11-21
- 适用对象：手机端 / 第三方客户端开发者
- 对应 change：`preset-subscriptions`（Native，验收 141/141 通过，**尚未归档**）
- 权威契约：仓库根目录 [API.md](../../../API.md)（本文档只描述**差异**与迁移方式）

---

## 一句话概括

**订阅不再是「复制一份模板」，而是「订阅别人的频道」。**

以前：管理员维护「预设模板」，用户 `instantiate` 复制一份完全属于自己的频道，
于是 10 个用户看同一个主题就有 10 份配置、10 次运行、10 份日报。

现在：管理员把频道**公开**，服务端**只产出一份日报**，所有订阅者读同一份。
订阅者相对该频道只是订阅者——除了一个自己的颜色，其余都由服务端与创建者决定。
想要完全属于自己的一份，用 **fork**（同时自动取消原订阅）。

`kind: "preset"` 与「实例化」这套概念**整体下线**。

---

## 一、破坏性变更（必须改）

| # | 变更 | 影响 | 处理方式 |
|---|---|---|---|
| 1 | `GET /api/v1/presets` 下线 | 返回 `404 presets_removed` | 改用 `GET /api/v1/channels?discover=1` 拉可订阅列表 |
| 2 | `POST /api/v1/presets/:id/instantiate` 下线 | 返回 `404 presets_removed` | 「复制一份」改用 `POST /api/v1/channels/:id/fork` |
| 3 | `kind` 不再有 `preset` | 枚举值从三个降为两个 | 去掉按 `preset` 分支的代码；遇到未知 kind 按 `channel` 降级处理 |
| 4 | `GET /api/v1/channels` 的语义变了 | 从「我创建的」变成「我创建的 + 我订阅的」 | 按新字段 `owner` 区分；不再假设列表项都能编辑 |
| 5 | 频道 DTO 新增 `published` / `owner` / `subscribed` / `subscriptionColor` / `subscriptionId` | 只增不减，字段形状向后兼容 | 建议立即使用 `owner` 判断可写性 |

> 第 3、4 条是**语义级破坏**：代码能跑通，但 UI 会错。
> 典型症状：把订阅来的频道渲染成「我的频道」并给出编辑按钮，用户点了会拿到 403。

---

## 二、频道对象（channel DTO）

新增 5 个字段，原有字段一个都没删：

```json
{
  "id": "chn_381b52c9-…",
  "name": "安全频道",
  "prompt": "…",
  "tone": "…",
  "schedule": { "mon": ["08:00"] },
  "enabled": true,

  "published": true,
  "kind": "channel",
  "connectorIds": ["b5abd909-…"],
  "connectors": [{ "id": "b5abd909-…", "name": "HN 首页", "kind": "hn", "removed": false }],
  "lastBriefAt": "2026-11-21T01:35:34.264Z",
  "createdAt": "…",
  "updatedAt": "…",

  "owner": "subscriber",
  "subscribed": true,
  "subscriptionColor": "#00aaff",
  "subscriptionId": "sub_b89d4c33-…"
}
```

| 字段 | 类型 | 含义 |
|---|---|---|
| `published` | boolean | 是否已公开。**只有管理员能改**，客户端无写接口 |
| `owner` | `"creator"` \| `"subscriber"` | 当前用户相对该频道的身份 |
| `subscribed` | boolean | 是否有订阅关系。自己创建的频道恒为 `false` |
| `subscriptionColor` | string \| null | 订阅者自选颜色；未订阅为 `null`。**可能是空字符串**（订阅时未给颜色） |
| `subscriptionId` | string \| null | 订阅记录 id |

**可写性判定（唯一正确写法）**：

```js
const canEdit = channel.owner === "creator";      // 能 PATCH / 触发运行 / 删除
const canSubscribe = channel.published && channel.owner !== "creator" && !channel.subscribed;
const canUnsubscribe = channel.subscribed;
```

不要用 `channel.kind` 判断——`kind` 现在只区分「用户频道」与「跟踪」，与订阅无关。

---

## 三、新增端点

### 1. 发现可订阅频道

```http
GET /api/v1/channels?discover=1
Authorization: Bearer <token>
```

返回全部**已公开**频道（含自己创建的），每条带 `subscribed` / `subscriptionColor`。

```json
{
  "items": [ { "id": "chn_…", "name": "安全频道", "published": true, "owner": "subscriber", "subscribed": false, "subscriptionColor": null, "...": "…" } ],
  "nextCursor": null
}
```

- 未公开频道对非创建者**完全不可见**（详情也是 404），不会出现在这里。
- `discover` 的值必须是 `1` 或 `true`；其他值等同于普通列表。

### 2. 订阅

```http
POST /api/v1/channels/:id/subscribe
Content-Type: application/json

{ "color": "#00aaff" }     // 可选，≤32 字符的任意字符串
```

| 情况 | 状态码 | `error.code` |
|---|---|---|
| 新建订阅 | `201` | — |
| 已订阅过（幂等） | `200` | — |
| 频道不存在 | `404` | `not_found` |
| 频道未公开 | `403` | `not_published` |
| 订阅自己的频道 | `409` | `own_channel` |

成功响应：

```json
{ "id": "sub_…", "channelId": "chn_…", "color": "#00aaff", "createdAt": "…", "subscribed": true }
```

- **重复订阅幂等**：返回 `200` 与同一条记录，不会造出第二条。客户端可以放心重试。

### 3. 只改颜色

```http
PATCH /api/v1/channels/:id/subscribe
Content-Type: application/json

{ "color": "#123456" }
```

- 订阅项**唯一**可写字段就是 `color`。传 `prompt` / `tone` / `schedule` / `connectorIds` 会被**静默忽略**，不会报错，也不会改到频道。
- `color` 缺失、非字符串或超过 32 字符 → `400 invalid_input`。
- 未订阅该频道 → `404 not_found`。
- 成功时返回**完整的 channel DTO**（不是订阅对象），便于直接刷新列表项。

### 4. 取消订阅

```http
DELETE /api/v1/channels/:id/subscribe
```

- 成功 `200 { "channelId": "chn_…", "subscribed": false }`
- 没订阅过 → `404 not_found`
- 取消后该频道**立即**从列表、详情、日报、`/cursor` 全部读取路径消失。
  **频道本身与其已发布日报不会被删除**，创建者仍可读。

### 5. fork（复制成自己的频道）

```http
POST /api/v1/channels/:id/fork
Content-Type: application/json

{ "name": "我的安全频道" }   // 可选，不传则沿用原名
```

| 情况 | 状态码 |
|---|---|
| 成功 | `201`，返回**新频道**的 DTO（`owner: "creator"`、`published: false`、`subscribed: false`） |
| 频道不存在 | `404` |
| 频道未公开且不是自己的 | `403 not_published` |

- 复制 `name` / `prompt` / `tone` / `schedule` / `connectorIds`；**原频道不变**。
- fork **自动取消原订阅**（fork 即视为接管，避免同一内容在列表里出现两次）。
- 新频道是**私有**的，不会自动公开——公开只有管理员能做。

---

## 四、既有端点行为变化

### `GET /api/v1/channels`

| | 旧 | 新 |
|---|---|---|
| 返回范围 | `user_id = 我` | 我创建的 **+ 我订阅的** |
| 排序 | `created_at DESC` | 不变 |

要「只看我的」：客户端自行按 `owner === "creator"` 过滤（服务端不提供单独参数）。

### 日报读取（`/briefs`、`/channels/:id/briefs`、`/briefs/:id`、`/cursor`）

- 可见范围从「自己频道的」扩展为「自己频道 **+** 已订阅频道的」。
- **`sections` 结构完全不变**：`{ title, items: [{ title, summary, itemIds }] }`，section 多一个 `connectorId`。
- 订阅者读到的是**创建者那一份**日报：同一期内容，`channelId` 指向原频道，不是副本。
- 订阅后能读该频道**全部历史**（含订阅之前发布的期数）；取消订阅后立即全部读不到。

### 触发运行 `POST /api/v1/channels/:id/run`

- 订阅者调用 → `403 subscriber_read_only`。
- 公开频道由服务端按**创建者**的时间表统一调度；订阅人数**不增加**运行次数。

### `PATCH` / `DELETE /api/v1/channels/:id`

- 订阅者对该频道调用 `PATCH` → `403 subscriber_read_only`（提示先 fork）。
- 订阅者调用 `DELETE` → `404`（不是自己的频道，按不存在处理，不泄露它的存在）。
- 自己的频道行为不变。

---

## 五、错误码速查（本次新增）

| code | 状态 | 触发 | 建议文案 |
|---|---|---|---|
| `presets_removed` | 404 | 调了已下线的 presets 端点 | 「旧接口已停用」 |
| `not_published` | 403 | 订阅/fork 一个未公开频道 | 「该频道尚未公开」 |
| `own_channel` | 409 | 订阅自己的频道 | 「这是你自己的频道」 |
| `subscriber_read_only` | 403 | 订阅者改频道 / 触发运行 | 「订阅频道只读，可 fork 后修改」 |
| `invalid_input` | 400 | 颜色缺失/非字符串/超长 | 「颜色最多 32 个字符」 |

---

## 六、客户端迁移清单

- [ ] 删除所有 `/api/v1/presets` 调用，改接 `?discover=1`
- [ ] 删除 `instantiate` 调用，改接 `POST /channels/:id/fork`
- [ ] 去掉对 `kind === "preset"` 的分支判断
- [ ] 频道列表不再假设「每一项都是我的」→ 用 `owner` 分「我的 / 订阅的」两段或加角标
- [ ] 订阅项的编辑入口改为「改颜色 / fork / 取消订阅」三选一
- [ ] 订阅频道上禁用「编辑」「立即运行」「删除」按钮（服务端会拒绝，但不要先让用户点了才报错）
- [ ] 渲染 `subscriptionColor`（注意可能是空字符串）
- [ ] 处理 4 个新错误码

**推荐的列表页结构**：

```
我的频道        → owner === "creator"
订阅的频道      → owner === "subscriber" && subscribed    （显示颜色点、只读）
发现更多        → discover=1 里 subscribed === false 的项 （显示「订阅」按钮）
```

---

## 七、完整调用示例

```bash
# 1. 登录
TOKEN=$(curl -s -X POST https://reachapi.niuma.art/api/v1/login \
  -H 'content-type: application/json' \
  -d '{"username":"reader","password":"…"}' | jq -r .token)

# 2. 发现可订阅频道
curl -s https://reachapi.niuma.art/api/v1/channels?discover=1 \
  -H "Authorization: Bearer $TOKEN" | jq '.items[] | {id,name,published,subscribed}'

# 3. 订阅（带颜色）
curl -s -X POST https://reachapi.niuma.art/api/v1/channels/chn_xxx/subscribe \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"color":"#00aaff"}'

# 4. 我的列表现在包含它（owner=subscriber）
curl -s https://reachapi.niuma.art/api/v1/channels \
  -H "Authorization: Bearer $TOKEN" | jq '.items[] | select(.owner=="subscriber")'

# 5. 读订阅频道的最新日报（与创建者读到的是同一份）
curl -s "https://reachapi.niuma.art/api/v1/channels/chn_xxx/briefs?limit=1" \
  -H "Authorization: Bearer $TOKEN" | jq '.items[0] | {id,title,createdAt}'

# 6. 只改颜色（其他字段会被忽略）
curl -s -X PATCH https://reachapi.niuma.art/api/v1/channels/chn_xxx/subscribe \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"color":"#ff8800"}'

# 7. fork 成自己的一份（自动取消原订阅）
curl -s -X POST https://reachapi.niuma.art/api/v1/channels/chn_xxx/fork \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{}'

# 8. 取消订阅（频道与历史日报不删除）
curl -s -X DELETE https://reachapi.niuma.art/api/v1/channels/chn_xxx/subscribe \
  -H "Authorization: Bearer $TOKEN"
```

---

## 八、当前边界（重要）

1. **普通用户不能公开自己的频道。** `published` 只有管理员能切换，`POST /api/v1/channels` 传入
   `published: true` 会被忽略。这是本期明确的范围外项——未来可能开放「用户公开自己的频道」，
   届时客户端无需改动（`published` 字段与订阅端点已经就位）。
2. **颜色只校验长度**（≤32 字符），不校验色值格式。服务端不维护主题色枚举，具体怎么解释由客户端决定。
3. **订阅是关系，不是频道对象。** 它不会出现在 `/channels` 的 items 里当作独立条目；
   订阅频道的 `id` 就是原频道的 `id`。
4. **取消公开 ≠ 取消订阅。** 管理员取消公开后订阅者立即看不到内容，但订阅记录保留；
   重新公开后关系自动恢复，用户不需要重新订阅。
