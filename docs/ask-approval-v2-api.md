# Ask approval v2：前端交付契约

> **2026-12-03 18:07 已按用户授权部署 production `82d3977`，当前支持protocolVersion 2。** 部署记录见 [发布验证](<ask-approval-v2-deployment-2026-12-03.md>)。本文为实际接口契约；合成fixture是规范样例，不是生产模型验收证据。客户端仍需按capabilities识别协议，不能fallback旧v1直接apply。

## 1. 正式 Schema 与使用方式

- [完整 JSON Schema](<ask-approval-v2.schema.json>) 使用 **JSON Schema Draft 2020-12**，没有外部 `$ref` 或新库依赖。根节点验证 [合成 fixture 集](<fixtures/ask-approval-v2.json>)；客户端可直接引用 `#/$defs/Snapshot`、`MessageRequest`、`MessageReceipt`、`DecisionRequest`、`DecisionReceipt`、`MinimalReceipt`、`Execution`、`Proposal`、`Message`、`Event`、`ErrorResponse`。嵌套实体均完整定义，不是示例省略体。
- `DecisionReceipt.proposal/execution/decisionMessage` 是**完整 DTO**，不是 `{id,status}` 简写。`MinimalReceipt` 则是独立、更小的安全类型；不可用完整 Proposal decoder 强行解码，也不可用它覆盖原完整私有实体后继续读。
- 所有 nullable 字段在 schema 中明确包含 `null`；非必填属性表示可能省略，不能与 `null` 混为一谈。实体 ID 为不透明 string；event ID、seq、cursor、version 为整数。时间是 ISO 8601 date-time。
- schema 只描述 JSON 结构，不能替代 HTTP header/body 配对校验、空白字符校验、授权、状态转换、baseline、配额和事务幂等校验。

实现来源：[store](<../src/ask-store.mjs>)、[actions](<../src/ask-actions.mjs>)、[HTTP](<../src/ask-http.mjs>)、[runtime](<../src/ask-runtime.mjs>)、[agent config](<../src/agent-config.mjs>)。原始需求是客户端 [backend handoff](</var/lib/dsh/reachnews-client/.worktrees/brief-heading-track/docs/ask-approval-backend-handoff.md>)；该客户端工作区保持只读，未修改。

## 2. 协议与权限

完整 snapshot 明确包含：

```json
{"protocolVersion":2,"capabilities":{"approvalContinuation":true,"askPromptEditable":true}}
```

新 UI 仅在确认 v2 capability 后启用授权续跑。不得把旧 HTTP 200 的直接 Proposal 当成 v2 202 receipt；不得回退共享历史、伪造本地助手结果或自动发送普通“同意”续跑。

除最小 receipt 专用接口外，每次读取/决定/停止/下载都校验 **Bearer 主体 × 本人私人 conversation × 当前可见 brief**。跨主体/会话/请求、软删或失权统一可能返回 404；旧 legacy card 没有 toolCallId，v2 decision 返回404，不能 v2 approve；不能根据 ID 猜测归属。普通聊天“同意”只是一条新消息，不能授权。客户端不得提交 userId、toolCallId、executionId 或变更后的 payload 作为决定权限。

授权有效期 15 分钟，以服务端为准；waiting 不占 running slot、模型连接或活跃 worker，离页/SSE 断开不取消它。当前同一会话的后续普通消息可持久排队，但不能越过未决授权；其他会话可以运行。恢复沿用原 execution 与 checkpoint、原 toolCallId，不重放已完成工具。checkpoint、workerToken、baseline、模型 transcript/思维链、凭据和宿主 artifact path 均不对客户端开放。

## 3. HTTP 端点与请求/响应

路径中的 `:conversationId/:proposalId/:executionId/:briefId/:artifactId` 均是不透明 ID。普通 JSON 响应 `Cache-Control: no-store`。

| 端点 | 结果 | 完整 schema 定义 |
|---|---|---|
| `GET /api/v1/briefs/:briefId/ask` | 200 snapshot；另有 `items` 历史兼容别名 | `Snapshot`（`items[]` 为完整 Message 另加 `message=text`） |
| `POST /api/v1/briefs/:briefId/ask` | 202 接收消息/执行，不等于模型已完成 | `MessageRequest` → `MessageReceipt` |
| `GET /api/v1/ask/conversations/:conversationId` | 200 snapshot | `Snapshot` |
| `GET /api/v1/ask/conversations/:conversationId/events` | 普通 Accept 返回 200 snapshot；SSE 见下文 | `Snapshot` / `Event` |
| `POST /api/v1/ask/conversations/:conversationId/proposals/:proposalId/decision` | **202** 持久决定/排队或终态 receipt | `DecisionRequest` → `DecisionReceipt` |
| `GET /api/v1/ask/conversations/:conversationId/proposals/:proposalId/receipt` | 200 主体专属最小 receipt，可在 brief 失权后读取 | `MinimalReceipt` |
| `POST /api/v1/ask/conversations/:conversationId/executions/:executionId/cancel` | 200 完整 Execution（不是 envelope） | JSON body 不使用；响应 `Execution` |
| `GET /api/v1/ask/conversations/:conversationId/files/:artifactId` | 200 安全附件文本下载，非 JSON；仍校验当前权限 | snapshot `Artifact` / event `ArtifactPresentation` |

### 3.1 消息与决定请求

消息：`{"message":"…","requestId":"message-example-001"}`，message 非空白、最长 20000 字符，requestId 非空白、最长 128；可用 `Idempotency-Key` 补 requestId。同 key 不同 message 返回 409 `request_id_conflict`。最多 20 条该用户 queued execution，满返回 429 `queue_full`。消息接口当前使用 `input.requestId || header`，**没有**决定接口的 header/body 不同值冲突检查；客户端仍应统一两者。

决定：

```http
POST /api/v1/ask/conversations/aconv_example_001/proposals/aprop_example_001/decision
Content-Type: application/json
Idempotency-Key: decision-example-001

{"decision":"approve","requestId":"decision-example-001","expectedVersion":1}
```

`decision` 只有 `approve|reject`；`expectedVersion` 是正安全整数，**必须**传；requestId 必须由 body 或 header 提供，非空白、≤128 字符且无控制字符。body/header 同时出现必须完全相同，否则 409 `request_id_conflict`。客户端保存一次点击的 requestId 和 expectedVersion，超时先核对 snapshot/receipt，不生成新 key 猜测执行结果。

- 同 actor+conversation+requestId 且 proposal/decision/expectedVersion 全相同：返回原持久 receipt，`reused:true`，不重复排队、不重复用户决定消息。
- 同 key 任何绑定不同：409 `request_id_conflict`。pending 首次决定版本不匹配：409 `proposal_version_conflict`。
- **第一个有效决定胜出**：另一设备用新 key 点击相反决定，也返回赢家原 receipt，`reused:true`，不是重新授权；客户端展示 receipt 的真实 decision，而非自己点下的选项。
- receipt 是决定当时的冻结副本；即使业务后来成功，重试仍可能返回 `execution.status=queued`、`actionStatus=queued`。用当前 snapshot/events 或最小 receipt 核对最新动作结果，不用旧 receipt 回退新状态。
- 过期/停止/失效但当前仍可访问：可能仍为 202，`decisionMessage:null`、`execution` 可 null，附 `code`，例如 `proposal_expired|execution_stopped|proposal_stale|channel_quota_exceeded|proposal_not_pending`；不得仅凭 202 显示同意成功。
- 对已失权会话的决定仍然 404；专用 receipt 不是绕过此约束的决定入口。绑定不符可能 404 `approval_scope_mismatch`；缺少持久赢家 receipt 409 `approval_receipt_missing`。
- 400 包括 `invalid_decision|invalid_request_id|invalid_expected_version|invalid_input`；HTTP JSON 大小上限 100000 bytes，超限 413 `too_large`。错误统一为 `{"error":{"code":"…","message":"…"}}`。不要按通用 error 文案判断业务状态。

停止 pending waiting 会使 proposal invalidated + actionStatus skipped，result.reason=execution_stopped；停止已决定 queued 会保留原 approved/rejected 与 decision，但将 actionStatus/result 改为 skipped，持久化 appliedAt，阻止 apply。已成功动作的 result 不被停止覆盖。

HTTP 只持久化决定并排队；原动作仅由当前有效租约 worker 重验权限、绑定参数、版本、来源审批、时区、配额、busy、取消及过期后执行。同意不是业务成功；停止不会回滚已提交动作。未知外部结果不自动重放；当前实现仅允许本地数据库动作。

## 4. 完整实体字段与枚举

以下清单与 [Schema](<ask-approval-v2.schema.json>) 配套；字段没有标“可省略”即为 DTO 必填。

### Conversation / Message / Execution

- `Conversation`：`id,userId,briefId,createdAt,updatedAt`。
- `Message`：`id,conversationId,executionId:null|string,seq,role:user|assistant|system,text,status:completed,createdAt,kind:text|approval_decision,proposalId:null|string,decision:null|approve|reject`。`approval_decision` 由可信决定接口创建，role=user，绑定 proposal 与 execution，text 为“同意”或“拒绝”。普通 user/assistant 文本 kind=text、proposalId/decision=null。没有 token streaming 或客户端合成审批消息。
- `Execution`：`id,conversationId,messageId,requestId,status,cancelRequestedAt:null|date-time,leaseUntil:null|date-time,error:null|string,createdAt,updatedAt,waitingRequestId:null|string,resumeReason:null|approval_decision|approval_expired|approval_invalidated`。status=`queued|running|waiting_approval|completed|failed|cancelled`。`waitingRequestId` 在决定、动作完成乃至终态仍可保留，**不能**据它非空推测还在等待。无公开 worker/checkpoint 字段；`leaseUntil` 仍是当前公开 DTO 的可空字段，但不是操作凭证。

### Proposal / 固定动作 / 真实结果

Proposal 完整字段：`id,conversationId,executionId,toolCallId:null|string,operation,payload,preview:null|Preview,summary:null|string,target:null|Target,effects:string[],warnings:{code,message}[],version,status,decision:null|approve|reject,actionStatus,result:null|ActionResult|LegacyProposalResult,expiresAt,createdAt,decidedAt:null|date-time,appliedAt:null|date-time`。

- `status=pending|approved|rejected|expired|invalidated`；`actionStatus=not_started|queued|running|succeeded|failed|skipped`。批准后 status 仍可能 approved 而 actionStatus failed/skipped。拒绝也先 queued，恢复 worker 后 skipped。
- 新请求 version=1；决定后通常=2；动作结果落库通常=3。失效/过期也递增，不能把示例版本数字当硬编码状态。`appliedAt` 表示终局工具结果已持久化，**skipped/failed 也可非空**，不是“业务成功时间”。
- `Target={id:null|string,name:string,kind:channel|follow}`。创建前 target.id=null。summary/effects/warnings 由服务端从固定参数生成，不接收模型自填摘要掩盖风险。warnings 是稳定 code+安全 message；当前含 `operation_notice_N`、`history_retained`、`brief_access_will_end`，客户端对新 code 应保留服务端安全文案。
- `payload` 是固定、已规范化参数；客户端不用它发业务 API，不提供可编辑批准。修改目标/参数必须新请求重新授权。仅七 operation：

| operation | 固定 payload 字段 |
|---|---|
| `channel.create` | name 必填；prompt,tone,schedule,collectorSkillIds,enabled 可选；规范化 enabled 默认 false |
| `channel.edit` | channelId 必填，另至少一个 name,prompt,tone,schedule,collectorSkillIds,enabled |
| `channel.delete` / `channel.unsubscribe` / `follow.cancel` | 只有 channelId |
| `channel.subscribe` | channelId；color 可选 |
| `follow.create` | name、collectorSkillIds（非空）必填；prompt,tone,schedule,enabled,eventKey 可选；来源限当前 brief |

name≤160、prompt≤20000、tone≤2000、color≤64、eventKey≤200、ID≤128；collectorSkillIds≤20 并去重排序。schedule 只含 mon…sun，值是每天≤24个去重排序的 `HH:mm`。enabled=true 时必须本次明确包含非空来源与非空时间表；模型不能传 published/userId/decision 等越权字段。

`Preview` 完整结构：`operation,target,before:null|ChannelConfig|SubscriptionConfig,after:ChannelConfig|SubscriptionConfig,changes:[{field,before,after}],sources:[{id,name:null|string}],enabled:null|boolean,schedule:null|Schedule,timeZone,quota:{ownedCount,limit:null|integer,afterCount},warnings:string[]`。ChannelConfig=`name,prompt,tone,schedule,collectorSkillIds,enabled,kind,published,deleted`；SubscriptionConfig=`subscribed,color:null|string`。这是仍保留的兼容安全 preview，不是原始 baseline；**无需恢复整页 JSON/diff UI**。

**v2 `Proposal.result` 实际就是持久工具结果 envelope**：

```json
{"decision":"approve","status":"succeeded","result":{"channelId":"channel_example_created_001"}}
```

`decision:null|approve|reject`、`status:succeeded|failed|skipped`、`result:null|ActionOutput` 必填；`reason:string`、`accessLost:boolean` 可省略。拒绝为 `reason:user_denied`；过期为 `proposal_expired`；其他常见 `execution_stopped|proposal_stale|channel_quota_exceeded|access_revoked`。没有独立 `decisionStatus` 字段。

ActionOutput **不是任意业务实体**：create/edit/delete → `{channelId}`；follow.create 新建 → `{channelId,sourceBriefId}`，复用 → `{channelId,reused:true}`；follow.cancel → `{channelId,enabled:false}`；subscribe/unsubscribe → `{channelId,subscribed:boolean}`。source access loss 另外在外层标 `accessLost:true`。旧 retained proposal 可有裸 ActionOutput、`{code}` 或 `{rejected:true}`，toolCallId/summary 为空；它们不是 v2 授权，不自动恢复/执行，不能当新版 approved=succeeded。

### Activity / Artifact

- `Activity`：`id,conversationId,executionId,toolName,title,status,args,result,createdAt,finishedAt:null|date-time`。status=`running|waiting_approval|completed|failed|cancelled`；args/result 是安全 JSON object，当前 runtime args 通常 `{}`，result 为工具名/状态或安全 code，不含原始工具参数或模型 transcript。
- snapshot `Artifact`：`id,conversationId,executionId,name,mime,bytes,createdAt`，不含内部 path。`artifact.created` 的 `ArtifactPresentation` 只有 `id,name,mime,bytes`，不是 snapshot Artifact 的完整替代。

## 5. 最小 receipt：只允许 actor-owned 核对，不恢复私有读权限

专用 GET receipt 在普通 brief 访问校验之前，仅校验 **当前未删除用户身份 + conversation 属于本人 + proposal 属于该 conversation**；其他用户即使是 source owner 也 404。它从小字段投影读取，不重新读取 brief/history/baseline。

`MinimalReceipt` 全部字段：`id,conversationId,executionId,status,decision:null|approve|reject,actionStatus,version,appliedAt:null|date-time,result:null|MinimalResult`。

`MinimalResult` 全部字段：`decision:null|approve|reject,status:succeeded|failed|skipped,reason:null|string,result:null|{channelId?:string,subscribed?:boolean},accessLost:boolean`。与完整 ActionResult 不同，这里的 reason 与 accessLost 会显式补 null/false；内层只允许 channelId/subscribed，可为空 object，不含 sourceBriefId/reused/enabled。

不得包含 payload、preview、summary、target、effects、warnings、toolCallId、brief 标题/正文、历史、文件内容或凭据。receipt 可在当前仍有权时读取，但不能提供新权限。当前源撤订/删除成功后：事务保存此安全结果并将 execution completed、清 lease；runtime **立即退出，不再读取私有上下文或调用模型**，也不补一条伪模型助手消息。UI 以安全 receipt 展示真实成功+失权，清除/关闭该私有详情，不重试动作。普通 snapshot/events/files/decision 此时仍 404。

## 6. Snapshot 与 SSE：旧 rowid cursor 不是状态同步游标

Snapshot 包含全部顶层字段：`protocolVersion,capabilities,conversation,messages,events,executions,activities,proposals,artifacts,nextEventId,nextMessageSeq,nextExecutionCursor,nextActivityCursor,nextProposalCursor,nextArtifactCursor,hasMore`；brief GET 另带 `items`。`hasMore` 包含六个列表的布尔值。默认每个列表≤100，limit 1…100；每个列表独立分页，不能用 event after 替代 message seq。

| 请求参数 → 下一游标 | 语义 |
|---|---|
| after → nextEventId | 持久 event.id |
| messageAfter → nextMessageSeq | message.seq，仅新增消息 |
| executionAfter → nextExecutionCursor | execution rowid，仅新增行 |
| activityAfter → nextActivityCursor | activity rowid，仅新增行 |
| proposalAfter → nextProposalCursor | proposal rowid，仅新增行 |
| artifactAfter → nextArtifactCursor | artifact rowid，仅新增行 |

**execution/proposal/activity 在原行 UPDATE 不会移动 rowid。只追 rowid 增量会漏掉批准、waiting→queued、动作成功、停止/过期。** 不存在新的 updatedAt sync cursor。可选策略：

1. **全量 snapshot 重置**：从所有实体 cursor=0 开始，各自循环到 hasMore=false，构建完整缓存后按 ID/seq 重置；处理中缓冲/重放较新 event。单页≤100，不能把一页当全量。
2. **snapshot + 持久 events 状态 patch**：先从0建基线，随后按 event.id 去重、有序应用。包含完整实体的事件按ID更新；简短 patch 只改它明确给出的字段，不用缺字段清空其他字段；必要时从0重读实体页。较旧冻结 decision receipt 不得覆盖新结果。

SSE 请求 Accept=`text/event-stream`；after query 优先于 `Last-Event-ID`，非法非负安全整数回退0。每条持久事件：

```text
id: 42
event: execution.running
data: {"id":42,"conversationId":"aconv_example_001","executionId":"aexec_example_001","type":"execution.running","createdAt":"2026-12-03T01:00:00.000Z","payload":{"executionId":"aexec_example_001","status":"running"}}
```

上面仅说明 framing；可解码完整 JSON 请使用 [fixture](<fixtures/ask-approval-v2.json>)。服务端约500ms轮询，心跳注释约7.5秒，约25秒主动断开，客户端持最后持久ID重连。失权发送 **非持久** `event: access.revoked`、`data: {"code":"not_found"}` 后断开；没有 event.id，也不是 Event envelope，不能当新持久游标。source access loss 后不要假设最后成功事件仍可通过 SSE 抽取；用专用最小 receipt 核对。

### 完整 Event envelope 与逐类 payload

持久 envelope 必填：`id:int,conversationId,executionId:null|string,type,createdAt,payload`。具体 payload 已在 [Schema Event](<ask-approval-v2.schema.json#/$defs/Event>) 枚举：

| type | payload 完整结构 / 客户端处理 |
|---|---|
| execution.queued | `{execution:Execution,message:Message}` |
| execution.running | `{executionId,status:"running"}` 简短状态patch |
| execution.waiting_approval | `{execution:Execution}` |
| execution.resumed | `{execution:Execution,resumeReason?:"approval_expired"}`；execution内已有resumeReason |
| execution.cancel_requested | `{executionId,cancelRequestedAt}` |
| execution.completed | 通常 `{executionId,status:"completed",error:null}`；失权路径 `{executionId,status:"completed",accessLost:true}` |
| execution.failed / execution.cancelled | `{executionId,status:"failed"|"cancelled",error:null|string}` |
| approval.requested | `{proposal:Proposal}` |
| approval.decided | `{proposal:Proposal,requestId,decisionMessage:Message}` |
| approval.action_started | `{proposalId,actionStatus:"running"}`；只是patch，不是完整Proposal |
| approval.action_succeeded | `{proposal:Proposal|MinimalReceipt}`；当前源失权时为后者 |
| approval.action_failed / approval.action_skipped | `{proposal:Proposal}` |
| message.created | `{message:Message}`；按message.id/seq去重，决定消息也单独发此事件 |
| activity.started | `{id,title,toolName,status:"running"}` |
| activity.finished | `{id,status:"completed"|"failed",toolName?:string,code?:string}` |
| artifact.created | `{artifact:ArtifactPresentation}` |
| proposal.invalidated | 停止/撤权时 `{proposalId,status:"invalidated",code:"execution_stopped"}`；须按语义使actionStatus=skipped并刷新完整数据 |
| proposal.proposed / proposal.decided / proposal.succeeded / proposal.failed / proposal.skipped | 业务审计兼容事件 `{proposalId,operation,status,channelId?:string,code?:string}`，不含完整proposal；不据它猜测工具成功 |
| proposal.approved / proposal.rejected / proposal.expired | retained legacy审计事件，同上，不是新授权续跑协议 |

事件不是每次 UPDATE 的全行镜像。例如 action_started 事务内不把 proposal.actionStatus 持久改成 running，等待 activity 的 finishedAt 也不一定有独立完整事件；执行终态时间字段未必在简短patch中。UI 可临时显示明确事件状态，但精确 DTO 与重新连接以全量重读为准。不要从所有 type 后缀机械推导所有实体状态。

## 7. 前端展示与配置边界

- 会话内展示 summary + 实际授权内容 effects/warnings，目标长名换行；prompt/tone effects 包含完整新值，清空会标“清空（使用默认）”，必须完整展示、正常换行，不删关键内容或硬截。无需另设“查看变更”整页；不能用正则隐藏服务端已生成的风险或长回复。
- pending 可点同意/拒绝；点击中防连点，但去重以服务端为准。202 queued 显示“已记录/待继续”，actionStatus succeeded 才显示操作成功。拒绝/过期/failed/skipped 分开显示。
- waiting_approval 停止“正在思考”暗示；仅真实 running 恢复工作状态。头像本地动画只是可替换界面占位，非模型运行证据；Reduce Motion/离页暂停应适配。
- Ask 业务提示词已是后台 `role=ask`，支持编辑及空字符串 reset 默认。`askPromptEditable:true` 不表示 mobile 用户有后台权限。固定 `ASK_RUNTIME_GUARD` 不存于可编辑 prompt，后台不返回其为可编辑内容；runtime 每次领取/恢复将它追加，权限、授权与暂停边界仍由后端校验，不能通过 prompt 扩权。

## 8. Fixture、验证与剩余联调风险

后端最终全量回归 **554/554通过，0失败／取消／跳过**；专项真实本地HTTP／OpenAI SSE桩审批与旧Ask回归28/28通过，提示词配置与Skill角色回归44/44通过。覆盖旧CHECK表迁移与FK／rowid／索引／触发器保留、多进程决定与apply竞争、服务重启恢复、批工具暂停、前置文件只写一次、拒绝／过期／停止／撤权、源失权最小receipt及初始／恢复读取后台提示词。测试使用临时数据库和可控模型桩，未访问真实付费模型或修改生产。独立只读审查发现的紧凑审批prompt/tone内容不明确已修复，补长值与清空语义测试通过；此验证不等于部署。

[fixture 集](<fixtures/ask-approval-v2.json>) 使用固定虚构ID、时间、频道名，无凭据，无真实模型输出：waiting、approve queued完整receipt、action success + completed助手消息、reject skip、expire、stop、revoke、source unsubscribe access lost，以及同key重用/冲突、expectedVersion冲突。case 相互独立，不可串接为一条生产事件链。source失权case中的终局events仅描述授权事务内部形状，不承诺失权后能拉取它们。

当前 source 与旧 handoff 建议的重要差异：七操作保持原名；没有额外 approval实体、decisionStatus或新sync cursor；完整结果是工具 envelope；最小receipt使用 `id` 而不是 `proposalId`；warnings现为server code/message；旧preview仍存在但不要求展示；HTTP202并不保证排队（失效也可能回receipt）；失权后没有续跑模型成功消息。

本次本地验证：两个 JSON 文件均 `JSON.parse` 成功；42 个定义、83 处本地引用闭合；13 个 fixture case、59 个事件实例的结构和 date-time 格式检查通过；9 个负例（私有字段泄漏、未知 kind/actionStatus、缺必填 nullable、最小 receipt 越界、协议版本、操作 payload 与事件错形状）均正确拒绝；`git diff --check` 通过。使用预装 Python jsonschema 2.6.0（Draft4）加 `const`/`if` 扩展覆盖本 Schema 使用的断言，并对各定义执行公共结构元校验；旧 Draft4 元校验时仅移除 Draft2020 合法的空 `required:[]`。**未运行原生 Draft2020-12 metaschema 引擎校验**。这些检查不是部署证据。仓库未安装 Ajv；禁止为此安装依赖。可用现代 Draft 2020-12 validator 直接校验 schema 与 fixtures；如环境只有旧版validator，必须明确其版本/扩展覆盖范围，不声称已用原生2020引擎验证。schema对历史低层proposal结果有显式兼容分支；未给旧grant恢复权限。

联调前需确认后端source定稿、snapshot分页重置/事件patch策略、旧终态receipt与最新实体防回退、失权后缓存清理与receipt入口，以及所有错误码/安全字段的实际回归；发布与生产联调另行授权。
