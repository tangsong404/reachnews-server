# 手机端 API 变更说明：日报正文、频道标题、可见性

- 变更日期：2026-11-23
- 适用对象：手机端 / 第三方客户端开发者
- 覆盖范围：本次上生产的三批改动（`preset-subscriptions` 之后的全部 API 变化）
- 权威契约：仓库根目录 [API.md](../../../API.md)；本文档只描述**轮次差异**与迁移方式

> **⚠️ 本文第二部分（频道 title / description / displayTitle）已作废。**
> 那三个字段在随后的 `brief-title-summary` 里被回退了——标题与描述属于**每一期日报**，不属于频道。
> 频道 DTO 现在**不含** `title` / `description` / `displayTitle`，客户端请用 `name`。
> 最新差异见 [日报正文、标题与摘要](./api-changes-brief-body-title-summary.md)。
- 关联文档：[订阅模型变更说明](./api-changes-preset-subscriptions.md)（上一批，已上线）

---

## 摘要：三件事

**1. 日报多了「正文」`body`。**
以前一期日报就是一组「连接器 → 条目 → 一句话摘要」。现在模型会把素材重组、取舍、写成连贯成稿，
在合适处挂原文链接，放在 `body` 里。`sections` 原样保留（它仍是全量条目，服务旧客户端与后台核对）。

**2. ~~频道多了「标题」`title` 和「说明」`description`~~（此条已作废，见下方说明）。**
与 `prompt`（给模型的指令）分开。`displayTitle` 是回退后的展示标题——标题为空时它等于 `name`，
**客户端应优先读 `displayTitle` 而不是自己判断回退**。

**3. 没有破坏性变更。** 全部是新增字段，既有字段名与形状不变。旧客户端不改也能跑，
只是看不到正文和标题。

---

## 一、日报对象（brief DTO）

### 新形状

```json
{
  "id": "brf_7c8a2c98-…",
  "channelId": "chn_1c1b3bc2-…",
  "title": "一期日报",

  "body": {
    "paragraphs": [
      {
        "segments": [
          { "type": "text", "text": "第一段 " },
          { "type": "link", "text": "原文", "url": "https://e.test/a", "itemId": "itm_28692013-…" }
        ]
      }
    ]
  },

  "sections": [
    {
      "title": "HN 首页",
      "connectorId": "b5abd909-…",
      "items": [{ "title": "素材", "summary": "摘要", "itemIds": ["itm_28692013-…"] }]
    }
  ],
  "memorySummary": "记忆摘要",
  "createdAt": "2026-11-23T04:06:18.181Z"
}
```

### `body` 与 `sections` 的关系（最容易搞错的地方）

| | `body` | `sections` |
|---|---|---|
| 是什么 | 模型写的**精写成稿**：段落 + 行内链接 | 本期采集到的**全部条目**，按连接器分组 |
| 给谁读 | 手机端用户 | 后台核对、旧客户端 |
| 可否取舍 | **可以**，模型决定写什么 | **不可以**，必须完整 |
| 可能为空 | 是（见下） | 否 |

**它们不是同一份内容的不同格式。** 正文里可能只提到 20 条素材中的 5 条——那 5 条之外的
不代表没采到，只是模型判断不值得写进正文。因此：

- 渲染正文 → 读 `body`
- 展示「本期采集了什么」→ 读 `sections`
- **不要**把 `sections` 当作正文字幕或脚注，也不要用它反推正文应该写什么

### `body` 的三个状态

| 值 | 含义 | 客户端应该怎么做 |
|---|---|---|
| `{ paragraphs: [...] }` | 有正文 | 渲染段落与行内链接 |
| `null` | 没有正文（升级前产出的日报，或模型未产出） | **降级到 `sections` 渲染**，或显示「本期无可读正文」 |
| 字段缺失 | 更老的客户端版本可能收不到该字段 | 同上，按 `null` 处理 |

**重要**：`body: null` 不是错误，是正常状态。务必有降级路径，否则老日报会显示空白。

### segment 的两种类型

```json
{ "type": "text", "text": "纯文字" }
{ "type": "link", "text": "链接文字", "url": "https://…", "itemId": "itm_…" }
```

- `type` 只会有 `text` 和 `link` 两种。
- `link` **一定带 `url`**，且**一定是本期真实采集到的素材 URL**。服务端会丢弃对不上素材的引用
  （降级为纯文字），所以客户端可以放心渲染成可点链接。
- `itemId` 可能缺失（当同一 URL 对应多条素材时指第一条），不要依赖它做业务逻辑，
  用它只是为了点进原文。

### 渲染建议

- 段落之间按正常正文间距排版，**不要**渲染成列表。
- 正文里没有小标题、没有加粗、没有图片——只有段落与链接。别为它做 Markdown 解析。
- 链接建议 `target=_blank`（Web）或外部浏览器（App）。

---

## 二、频道对象（channel DTO）

### 新增字段

```json
{
  "id": "chn_6dcf6737-…",
  "name": "内部名",

  "title": "对外标题",
  "description": "一句话说明",
  "displayTitle": "对外标题",

  "prompt": "提示词",
  "tone": "",
  "schedule": { "mon": ["08:00"], "tue": ["08:00"] },
  "enabled": true,
  "published": true,
  "kind": "channel",
  "connectorIds": ["b5abd909-…"],
  "connectors": [{ "id": "b5abd909-…", "name": "HN 首页", "kind": "hn", "removed": false }],
  "lastBriefAt": "2026-11-23T04:06:34.515Z",
  "createdAt": "2026-11-23T04:06:34.470Z",
  "updatedAt": "2026-11-23T04:06:34.470Z",

  "owner": "creator",
  "subscribed": false,
  "subscriptionColor": null,
  "subscriptionId": null
}
```

| 字段 | 类型 | 说明 |
|---|---|---|
| `title` | string | 频道标题。**可能为空字符串**（未填写） |
| `description` | string | 一到两句说明。可能为空字符串 |
| `displayTitle` | string | **服务端已处理回退**的展示标题：`title` 为空时等于 `name` |

### 用 `displayTitle`，别自己判断

```js
// ✅ 正确
const label = channel.displayTitle;

// ❌ 不要自己写回退逻辑——回退规则在服务端，客户端重复实现容易不一致
const label = channel.title || channel.name;
```

`title` 与 `prompt` 是**不同字段**：`prompt` 是给模型的指令，`title`/`description` 是给人的展示文本。
不要拿 `prompt` 当描述显示，它是长指令，不是给人看的说明。

---

## 三、没有变化的部分

这些是上一批（订阅模型）上线的，本次**未改动**，列在这里避免混淆：

- 订阅端点：`POST/PATCH/DELETE /api/v1/channels/:id/subscribe`、`POST /api/v1/channels/:id/fork`
- `GET /api/v1/channels?discover=1`
- `owner` / `subscribed` / `subscriptionColor` / `subscriptionId`
- `GET /api/v1/presets` 与 instantiate 已下线（`404 presets_removed`）
- `sections` 形状、`itemIds`、`/cursor`、`/ask`、`/connectors`、`/settings`
- 鉴权（Bearer 会话）与错误码

---

## 四、客户端迁移清单

必做（否则看不到新内容）：

- [ ] 日报渲染优先读 `body`，**必须**有 `body === null` 的降级路径到 `sections`
- [ ] 频道列表与详情用 `displayTitle` 作为标题
- [ ] `description` 非空时展示在频道详情（订阅列表可选）

建议：

- [ ] 正文段落按长文排版（行高与行宽），不要用等宽字体或列表样式
- [ ] `link` 片段渲染为可点链接，跳外部浏览器
- [ ] 频道编辑器中 `title` / `description` 与 `prompt` 分成两组展示（它们语义不同）

不用改：

- [ ] `sections` 的解析（形状未变）
- [ ] 订阅相关逻辑
- [ ] 鉴权

---

## 五、字段速查

| 对象 | 新增 | 语义 |
|---|---|---|
| brief | `body` | 精写正文（段落 + 行内链接），可为 `null` |
| channel | `title` | 频道标题，可为空 |
| channel | `description` | 频道说明，可为空 |
| channel | `displayTitle` | 已回退的展示标题，**优先用它** |

本次**没有**新增错误码，也没有删除或重命名字段。

---

## 六、后台侧的变化（供参考，不影响手机端）

- 管理员日报列表与详情**不再隐藏已删频道的日报**，并标注「频道已删除」。手机端过滤规则不变。
- 管理员频道编辑器改用「闹钟式」时间输入与「胶囊式」连接器选择。二者只改输入方式，
  `schedule` 落库格式仍是 `{ day: ["HH:MM"] }`。
- 服务启动时会把超过整体时限（40 分钟 + 5 分钟容忍）仍停在 `queued/collecting/writing`
  的运行收尾为 `failed`，避免永久占用频道。手机端可能因此看到原本「运行中」的 run 变成 `failed`。
