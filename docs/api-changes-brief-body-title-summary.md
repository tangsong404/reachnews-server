# 手机端 API 变更说明：日报标题、摘要与正文

- 变更日期：2026-11-23
- 适用对象：手机端 / 第三方客户端开发者
- 覆盖范围：`brief-title-summary` 与 `agent-skills-trace-ui` 两批上线的改动
- 权威契约：仓库根目录 [API.md](../../../API.md)；本文档只描述**轮次差异**与迁移方式

> **这份文档取代** [上一份说明](./api-changes-readable-brief-and-channel-fields.md) 里关于频道标题的部分。
> 那份文档让客户端读 `displayTitle`，这个字段已经不存在了——请以本文为准。

---

## 摘要：三件事

**1. 日报新增 `summary`。** 一到两句概述这一期讲了什么，由 AI 按本期内容写。
与 `memorySummary` 不是一回事：后者是给 Ask 用的运行记忆。

**2. 频道上的 `title` / `description` / `displayTitle` 已移除。**
它们曾被误加到这里，现已回退——标题与描述属于每一期日报，不属于频道。频道用 `name` 展示。

**3. 无破坏性变更。** 全部是新增或"移除一个本不该存在的字段"，既有字段名与形状不变。

---

## 一、日报对象（brief DTO）

```json
{
  "id": "brf_7c8a2c98-…",
  "channelId": "chn_1c1b3bc2-…",

  "title": "把 Lean 证明画成图，把 AI 权限写成位",
  "summary": "本期 HN 首页没有新模型，值得看的是两件偏工程的事……",

  "body": {
    "paragraphs": [
      { "segments": [
        { "type": "text", "text": "正文…" },
        { "type": "link", "text": "原文", "url": "https://e.test/a", "itemId": "itm_…" }
      ] }
    ]
  },

  "sections": [
    { "title": "HN 首页", "connectorId": "b5abd909-…",
      "items": [{ "title": "素材", "summary": "摘要", "itemIds": ["itm_…"] }] }
  ],
  "memorySummary": "运行记忆",
  "createdAt": "2026-11-23T04:06:18.181Z"
}
```

### 三个"标题/描述类"字段的区别

这是最容易混的地方，它们语义完全不同：

| 字段 | 是什么 | 给谁 | 可能为空 |
|---|---|---|---|
| `title` | **这一期的标题**，由 AI 生成，要求具体反映本期内容 | 读者 | 否（缺失时回退频道名） |
| `summary` | **这一期的描述**，一到两句概述主线与最值得注意的点 | 读者 | **是**（`null`） |
| `memorySummary` | **运行记忆**，供 Ask 追问与后续运行参考 | 服务端 | 是 |

- `summary` 为 `null` 表示模型没产出描述——**正常状态**，客户端按无摘要渲染即可。
- **不要把 `memorySummary` 当摘要展示**。它是给机器用的，措辞不是写给读者的。
- `title` 由 AI 生成且被要求「不要用频道名充当」，但代码有兜底：不合格时会回退成频道名。
  因此客户端不要把「标题等于频道名」当成异常。

### `body` 与 `sections`（沿用上一轮，未变）

| | `body` | `sections` |
|---|---|---|
| 是什么 | 精写成稿：段落 + 行内链接 | 本期全部条目，按连接器分组 |
| 可否取舍 | 模型决定写什么 | 必须完整 |
| 可能为空 | 是（`null`） | 否 |

正文可能只提到 20 条素材中的 5 条，其余不代表没采到。

---

## 二、频道对象（channel DTO）

### 已移除的三个字段

| 字段 | 状态 |
|---|---|
| `title` | **已移除** |
| `description` | **已移除** |
| `displayTitle` | **已移除** |

频道现在只有 `name` 作为展示名。如果你的客户端读过 `displayTitle`，改成 `name` 即可：

```js
// ❌ 旧写法（字段已不存在，会得到 undefined）
const label = channel.displayTitle;

// ✅ 现在
const label = channel.name;
```

### 当前频道 DTO

```json
{
  "id": "chn_1c1b3bc2-…",
  "name": "内部名",
  "prompt": "提示词",
  "tone": "",
  "schedule": { "mon": ["08:00"], "tue": ["08:00"] },
  "enabled": true,
  "published": true,
  "kind": "channel",
  "connectorIds": ["b5abd909-…"],
  "connectors": [{ "id": "b5abd909-…", "name": "HN 首页", "kind": "hn", "removed": false }],
  "lastBriefAt": "…",
  "createdAt": "…",
  "updatedAt": "…",

  "owner": "creator",
  "subscribed": false,
  "subscriptionColor": null,
  "subscriptionId": null
}
```

`owner` / `subscribed` / `subscriptionColor` / `subscriptionId` 是订阅模型那一批加的，未变。

---

## 三、后端内部变化（不影响手机端）

以下都只作用于管理员界面与服务端行为，**手机端契约不变**，列出来是为了解释你可能观察到的差异。

**三个 agent 的提示词可配置。** 主 / 采集 / 写作三段提示词由管理员在后台编辑。
影响：同一频道在提示词改动后，产出风格可能变化；这不是接口行为变化。

**写作改为独立子 agent。** 之前正文由主 agent 直接写，现在主 agent 派发写作 agent。
影响：产出结构（`body` / `sections` / `title` / `summary`）**完全不变**；
只是运行耗时分布可能不同，且运行详情里能看到三类 agent。

**技能（SKILL.md）可挂载到 agent。** 管理员可给 agent 加指令技能。
影响：产出内容可能因技能而变；API 形状不变。

**模型输出上限提高（4096 → 16000 token）。** 为了让写作 agent 能输出完整正文。
影响：无。

**运行记录改为折叠时间线。** 仅管理员页面。

**超时运行收尾。** 服务启动时把超过整体时限（40 分钟 + 5 分钟容忍）仍停在
`queued`/`collecting`/`writing` 的运行改为 `failed`。
影响：你可能看到原本"运行中"的 run 变成 `failed`，`missedReason` 里带 `stale-…-timeout`。

---

## 四、客户端迁移清单

必做：

- [ ] 如果读过 `channel.displayTitle`：改成 `channel.name`
- [ ] 如果读过 `channel.title` / `channel.description`：改用 `name`；需要描述就展示日报的 `summary`
- [ ] 日报渲染加 `summary`：非 `null` 时展示在正文之前或列表项里
- [ ] 确认 `summary` 为 `null` 时有降级（不显示描述块即可，不要报错）

检查一下：

- [ ] 不要把 `memorySummary` 当描述展示
- [ ] 不要把「标题等于频道名」当异常（那是兜底路径）
- [ ] `body === null` 时仍降级到 `sections`（上一轮的要求，继续有效）

不用改：

- [ ] `sections` 解析
- [ ] 订阅相关逻辑
- [ ] 鉴权
- [ ] `body` 的渲染方式

---

## 五、字段速查

| 对象 | 字段 | 变化 |
|---|---|---|
| brief | `summary` | **新增**，可 `null` |
| channel | `title` | **移除** |
| channel | `description` | **移除** |
| channel | `displayTitle` | **移除** |

本次**没有**新增错误码。

---

## 六、如果你需要看实际样子

生产上执行一次带正文的生成即可。或参考管理员页 `/admin/briefs/<id>`：
「正文」块上方会显示 `summary`，「本期全部素材」块对应 `sections`。
