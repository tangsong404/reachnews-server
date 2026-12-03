# Ask 后端 API 与前端接入 · 2026-12-03

> **版本提示：本文记录生产3ae16e0的v1契约。** 新版持久审批闭环及后台Ask提示词编辑已于18:07部署82d3977，前端现在应按 [审批v2契约](<ask-approval-v2-api.md>) 与对应Schema／fixture联调。v1“decision返回200并直接apply”不能被当作v2授权暂停／恢复能力；客户端必须检查protocolVersion/capabilities，不静默fallback。

状态：**2026-12-03 08:13 已部署生产，固定发布3ae16e0**，发布与验证记录见 [Ask部署记录](<ask-deployment-2026-12-03.md>)。配套产品形态见 [Ask UI 设计](<ask-ui-design.md>) v1.1；本文是后端实际实现契约，不代表前端已接入。

## 1. 已实现范围

- 每当前用户 × 每篇具体日报，唯一私人持久会话；新一期／重新生成的新Brief有独立会话。
- 消息先持久接收，后台按会话FIFO执行；离开页面／断开SSE不取消工作，后发消息排队，不强制等待回答才能发送。
- 消息、执行、活动、提案、文件、事件分开读取；SSE同步的是持久事件，不是字级token流。
- 本篇日报／同run实际引用素材只读、私人工作区文本读写与附件快照。
- `web_search`明确返回`search_not_configured`；无连接器读取／执行工具，不读取、解密或注入来源账号凭据。
- 频道创建／编辑／软删除、订阅／取消订阅、事件跟踪／取消跟踪全部先提案，只有用户HTTP确认才能执行。
- 停止、幂等、全局Ask执行上限、租约恢复、当前权限重验；失去日报访问后不返回私人会话或工具结果。

### 不声称已实现

没有客户端UI、推送通知、语音、文件上传、浏览器或Shell控制；没有通用联网搜索服务，也不借其他来源替代。执行中的新消息按FIFO排队，**不在同一模型请求中实时steering**；明确停止走取消接口。已按后续授权部署后端；本轮上线未使用真实付费模型验收。

## 2. 私人数据与旧历史

旧`sessions/asks`没有作者，属于历史共享数据。新路由不读、不迁移、不返回它们，亦不把旧历史灌进新模型上下文。原数据保留供后续审计，不能按当前频道owner猜测作者。

新表为`ask_conversations/messages/executions/events/activities/proposals/artifacts/transcripts/follow_links`。原发布run/items/briefs不因Ask新增私人问题或附件。对话工作区按conversation稳定哈希隔离，结束执行不删除文件。

所有接口使用**当前用户mobile Bearer**；不接受客户端传userId覆盖主体。admin Cookie不能代替mobile Bearer。每次读取／工具／确认／最终回复重新校验live用户、live日报和当前频道归属／订阅／公开关系；软删单期日报同样撤销访问。

## 3. 获取／建立会话快照

```http
GET /api/v1/briefs/:briefId/ask
Authorization: Bearer ...
```

首次合法访问惰性建立当前用户私人会话，不创建模型任务。返回200：

```json
{
  "conversation": {"id":"aconv_...","userId":"usr_当前用户","briefId":"brf_...","createdAt":"...","updatedAt":"..."},
  "messages": [],
  "executions": [],
  "activities": [],
  "proposals": [],
  "artifacts": [],
  "events": [],
  "nextEventId": 0,
  "nextMessageSeq": 0,
  "nextExecutionCursor": 0,
  "nextActivityCursor": 0,
  "nextProposalCursor": 0,
  "nextArtifactCursor": 0,
  "hasMore": {"messages":false,"events":false,"executions":false,"activities":false,"proposals":false,"artifacts":false},
  "items": []
}
```

`items`只是messages兼容别名（含`message:text`），不是旧共享消息分页。新客户端请使用messages及独立游标。

分页query：`after`为event ID；`messageAfter`为消息seq；`executionAfter/activityAfter/proposalAfter/artifactAfter`为对应独立数字游标；`limit`最多100。各数组可独立分页，不能把事件cursor当消息cursor。当前快照按升序返回，首次需要读完hasMore，不应假定首100条就是最近100条。

## 4. 发送消息

```http
POST /api/v1/briefs/:briefId/ask
Content-Type: application/json
Idempotency-Key: 可替代body.requestId

{"message":"这条新闻有什么后续影响？","requestId":"客户端为这条消息生成的稳定UUID"}
```

返回202：

```json
{
  "conversation": {"id":"aconv_...","briefId":"brf_...","userId":"usr_..."},
  "message": {"id":"amsg_...","conversationId":"aconv_...","executionId":"aexec_...","seq":1,"role":"user","text":"...","status":"completed","createdAt":"..."},
  "execution": {"id":"aexec_...","conversationId":"aconv_...","messageId":"amsg_...","requestId":"...","status":"queued","cancelRequestedAt":null,"createdAt":"...","updatedAt":"..."},
  "reused": false
}
```

- 接收消息不等于回答已完成，无`answer`或`deterministic:true`假回声。
- message非空，最多20000字符；requestId非空，最多128字符。
- 同会话同requestId+同message返回原实体`reused:true`，不重复调用模型；同key换message返回409 `request_id_conflict`。
- 当前每用户最多20条排队任务，超出429 `queue_full`。
- 当前每会话最多1个running，全库Ask最多2个running（跨服务进程由DB保证）。Ask上限与原采集run并发闸门暂分开，不宣称二者已有统一全局配额。

## 5. 观察执行与恢复事件

```http
GET /api/v1/ask/conversations/:conversationId
GET /api/v1/ask/conversations/:conversationId/events?after=123
```

JSON返回同结构快照（无items别名）。消息按seq幂等合并；其他实体按ID更新，不用DOM位置去重。

实时观察：

```http
GET /api/v1/ask/conversations/:conversationId/events?after=123
Accept: text/event-stream
Authorization: Bearer ...
```

也接受`Last-Event-ID`；query.after优先。示例：

```text
id: 124
event: activity.started
data: {"id":124,"conversationId":"aconv_...","executionId":"aexec_...","type":"activity.started","payload":{"id":"act_...","title":"读取引用资料","toolName":"read_item","status":"running"},"createdAt":"..."}
```

主要事件：`execution.queued/running/completed/failed/cancel_requested/cancelled`、`message.created`、`activity.started/finished`、`proposal.proposed/approved/rejected/expired/invalidated`、`artifact.created`。

- `message.created`携带完整的成功助手消息，失败／停止不保存半截回答或工具前计划为最终答案。
- 执行completed不一定业务变更完成，提案仍可pending；看proposal状态，而不是模型说“已完成”。
- SSE每约500ms补取持久事件，心跳及约25秒主动结束属于正常重连；客户端从最后事件ID继续，不要重发消息。
- 权限丢失后发`access.revoked`并结束，客户端遮蔽内容并退出可读态。
- SSE结束／切后台不取消执行；前端重连后补取snapshot校正状态。

## 6. 取消执行

```http
POST /api/v1/ask/conversations/:conversationId/executions/:executionId/cancel
```

queued直接cancelled；running先持久化cancelRequestedAt，后台中止模型后收尾。终态幂等。前端显示“正在停止”直到状态cancelled，不通过关闭SSE伪造停止。

停止／失败会使该执行尚未确认的业务提案失效；取消请求已提交后也不能再批准其旧提案。此前已成功确认并提交的操作不会自动撤销，需要新提案逆向处理。

worker租约过期标failed/interrupted，不自动重放未知结果的工作；旧worker不能再写回复。后续排队消息可继续处理。当前单轮默认5分钟、最多40次工具调用、恢复最近30条以内且总约60k字符的消息上下文，另含本篇摘要／正文基线；暂不承诺无限历史都进入模型。

## 7. 工具（模型可见）

| 工具 | 行为 |
|---|---|
| get_brief | 本篇日报、正文、实际引用条目索引 |
| read_item(itemId) | 仅本篇引用且同run原文，最多展示40000字符并标truncated |
| read_file(path,offset?,limit?) | 私人会话文本文件、UTF8字节分页 |
| write_file(path,content,overwrite?) | 私人工作区创建／修改，不改共享证据 |
| list_files | 当前会话工作文件，不暴露内部附件快照目录 |
| present_file(path,name?) | 注册独立不可由模型改写的文本附件快照 |
| web_search(query?) | `{available:false,code:"search_not_configured"}` |
| list_channels | 当前用户自有及可订阅公开频道的安全选择信息 |
| propose_action(operation,payload) | 只生成确认卡，绝不直接执行业务修改 |

**没有**连接器列表／包读取／脚本执行、Shell、submit_items、publish_brief或approve工具。频道配置里的collectorSkillIds仅用于用户确认后的调度，不向Ask注入对应来源账号。

文件仅规范相对路径，禁止../绝对路径/符号链接；复用原安全fd读写，2MiB单文件、20MiB总量、300文件／目录项。内部.artifacts保留区不可由模型读取／写入／展示，附件下载只按注册ID。文件可保存用户及模型文本，**用户不要在聊天或文件里粘贴密码／Cookie／密钥**；本版不解密生产密钥，也不声称能识别并删除用户自行输入的所有秘密。

## 8. 确认业务操作

模型参数：

```json
{"operation":"channel.create","payload":{"name":"AI研究跟踪","prompt":"关注…","enabled":false}}
```

operation固定七种：

| operation | payload |
|---|---|
| channel.create | name必填，prompt/tone/schedule/collectorSkillIds/enabled可选，默认private+disabled |
| channel.edit | channelId必填及明确变更字段；只自己的live频道 |
| channel.delete | channelId；软删自己的空闲频道，历史保留 |
| channel.subscribe | channelId、可选color；公开且非自己频道 |
| channel.unsubscribe | channelId；仅取消自己的关系，不删频道 |
| follow.create | name、collectorSkillIds必填，prompt/tone/schedule/enabled/eventKey可选；来源限本篇实际来源，建自己private follow |
| follow.cancel | channelId；只暂停自己的follow，历史保留 |

启用必须明确非空来源与时间表，如`{"mon":["08:00"]}`；不能让模型设置userId、published、tier、legacy connectorIds。取消跟踪并非删除订阅，操作类型不能混用。

提案返回`id/operation/payload/status/expiresAt`及`preview`：

```json
{
  "id":"aprop_...",
  "status":"pending",
  "operation":"channel.edit",
  "preview": {
    "target":{"id":"chn_...","name":"原频道名","kind":"channel"},
    "before":{"name":"原频道名"},
    "after":{"name":"新频道名"},
    "changes":[{"field":"name","before":"原频道名","after":"新频道名"}],
    "sources":[],
    "enabled":false,
    "schedule":{},
    "timeZone":"Asia/Shanghai",
    "quota":{"ownedCount":1,"limit":10,"afterCount":1},
    "warnings":[]
  }
}
```

字段以实际提案为准，订阅提案不暴露他人的prompt/config。新对象target.id为null，批准后result才有channelId。preview是**提案时的固定快照**，读取不偷偷重算成新参数。

用户确认／拒绝（非模型工具）：

```http
POST /api/v1/ask/conversations/:conversationId/proposals/:proposalId/decision

{"decision":"approve"}
```

`reject`拒绝。返回200及当前提案。状态pending/approved/rejected/expired/invalidated，结果在result。15分钟过期；确认时重新校验用户、日报可见性、目标归属、配置版本、来源审批版本、时区、配额及busy；旧卡无部分业务写入。重复确认返回原结果、不重复建频道。

注意：取消当前日报所属频道订阅／删除自有源频道等会失去原日报和对话访问权。本次确认可以返回成功，随后GET为404，这是权限生效而非结果丢失；preview须提醒用户。

## 9. 下载文件

```http
GET /api/v1/ask/conversations/:conversationId/files/:artifactId
```

仅当前用户、仍能访问日报时可读。返回attachment、nosniff、CSP sandbox/no-store，当前版本统一按UTF8 text/plain下载（HTML也不内联执行）。原文件修改不改变已注册快照。不暴露宿主路径或未注册工作区文件。

## 10. 错误与兼容

- 401：无有效mobile Bearer。
- 404 not_found：日报／会话／实体不可访问，包括跨用户ID和软删内容，不区分可供枚举的私有细节。
- 400 invalid_message/invalid_request_id/invalid_input：输入不合法。
- 409 request_id_conflict：重复幂等键换内容。
- 429 queue_full：用户排队上限。
- Ask执行失败在持久execution状态中显示，不返回模板假答案。

旧POST201 `{answer,deterministic:true,citedItemIds:全素材}` 占位契约已被新202异步契约替代。前端需要更新，不得继续把POST结果当最终回答。可见性与旧共享历史隔离属于必须修复的安全边界，不保留会泄漏历史的fallback。

## 11. 部署与验收说明

开发阶段只用临时库；随后已按用户授权完成生产备份、建表与固定发布3ae16e0。线上快照/事件与错误路径通过，旧共享历史保留，未触发真实模型或来源凭据调用。前端仍需联动升级，不能沿用旧POST201占位协议，详见部署记录。

测试采用临时SQLite、真实本地HTTP/OpenAI SSE桩与多进程队列竞争。已通过一轮全量519/519、0失败/取消/跳过；随后补停止后提案失效及上下文预算，Ask存储/业务确认/文件工具/HTTP专项51/51通过，独立安全复核的附件可篡改、取消后文件写竞态、陈旧计划当最终回复三项均已修复并回归；最终交付全量再次519/519通过，0失败/取消/跳过，源码语法与git diff --check通过。联调建议先验证两个用户同日报不串消息／文件、确认卡diff及重复点击、断线补取和停止后不写入，再接真实模型。
