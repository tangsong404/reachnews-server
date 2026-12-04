# Ask Agent v3：API / 前端交付契约

> **2026-12-04 20:05 已按用户授权部署 `23acfbd`，生产支持protocolVersion 3。** 发布与验证记录见 [用户级Ask v3部署](<ask-agent-v3-deployment-2026-12-04.md>)。本文为实际后端契约，客户端仍需按capabilities接入，不能把后端上线等同于前端页面已完成。此次上线未触发真实模型请求。

## 1. 范围与实体

每个已鉴权用户唯一一个长期 Agent（数据库 `user_id UNIQUE`），不按日报创建 Agent。Agent 身份与个人说明持续存在；`activeConversationId` 指向可替换的当前上下文。通用上下文 `kind="agent", briefId=null`；日报只是发送消息时可选的 `sourceBriefId`。旧日报绑定 `kind="brief"` 会话作为历史保留，显式 conversation ID 可读，不自动导入、合并或重放旧历史；原 `/briefs/:briefId/ask` 入口本轮转入用户主 Agent，日报只是附带来源，不再新建 per-brief 会话。

实现核对来源：[Agent HTTP](<../src/ask-agent-http.mjs>)、[Agent store](<../src/ask-agent-store.mjs>)、[状态及分段](<../src/ask-agent-events.mjs>)、[上下文存档](<../src/ask-context-snapshots.mjs>)、[文件完整性](<../src/ask-context-snapshot-files.mjs>)、[runtime](<../src/ask-runtime.mjs>)、[基础 store](<../src/ask-store.mjs>)、[兼容 HTTP](<../src/ask-http.mjs>)、[提示词配置](<../src/agent-config.mjs>)。

[合成 fixture](<fixtures/ask-agent-v3.json>) 是固定虚构 ID / 时间 / 内容的独立案例，不是生产观察、真实模型回复或一次完整运行的录屏。[独立 compact Schema](<ask-agent-v3.schema.json>) 为 Draft 2020-12，根验证 fixture bundle；`$defs` 可分别解码各请求及完整 DTO。审批嵌套类型沿用并内嵌既有 v2 定义，**不需要联网解析外部 `$ref`**，不改写旧文档。

## 2. HTTP 端点（Bearer 主体为唯一 owner）

JSON 响应为 `application/json; charset=utf-8`，`Cache-Control: no-store`。不得传 userId / agentId 冒充另一主体。下面的 conversation / snapshot / execution / proposal 均是不透明 ID。

| 方法 / 路径 | query / body | 成功响应（Schema 定义） |
|---|---|---|
| `GET /api/v1/ask` | `limit`，默认100 | 200 `AgentBootstrap` |
| `GET /api/v1/ask/agent` | 无 | 200 `Agent` |
| `PATCH /api/v1/ask/agent` | `PersonalPromptRequest` | 200 `Agent` |
| `POST /api/v1/ask/messages` | `MessageRequest` | **202** `AgentMessageReceipt`；只是持久接收，不表示模型已完成 |
| `GET /api/v1/ask/state` | 无 | 200 `AgentState` |
| `GET /api/v1/ask/events` | `after,limit`；Accept 决定 JSON / SSE | 200 JSON `AgentEventPage` 或 `AgentStatusEvent` SSE |
| `GET /api/v1/ask/snapshots` | **`after:string`**, `limit` 默认50，严格1…100 | 200 `SnapshotList` |
| `GET /api/v1/ask/snapshots/:snapshotId` | 无 | 200 `SnapshotDetail`（已验证的只读材料，不是执行权限） |
| `POST /api/v1/ask/snapshots` | `SaveRequest` | **201** `SaveReceipt`；SAVE，不清空 |
| `POST /api/v1/ask/clear` | `ContextRequest` | 200 `ClearReceipt`；CLEAR，不自动存档 |
| `POST /api/v1/ask/archive` | `SaveRequest` | **201** `SaveReceipt`；ARCHIVE=存档+清空 |
| `POST /api/v1/ask/snapshots/:snapshotId/restore` | `ContextRequest` | 200 `RestoreReceipt` |
| `GET /api/v1/ask/conversations/:conversationId` | 六类分页参数，见§7 | 200 `ContextSnapshot`，另带当前 Agent `state` |
| `GET /api/v1/ask/conversations/:conversationId/events` | 同上；SSE 使用 `after` | JSON 同上一行；SSE 是 **conversation Event**，不是 AgentStatusEvent |
| `POST /api/v1/ask/conversations/:conversationId/executions/:executionId/cancel` | 不使用 body | 200 **完整 Execution**，非 envelope；显式停止入口 |
| `POST /api/v1/ask/conversations/:conversationId/proposals/:proposalId/decision` | `DecisionRequest` | 202 `DecisionReceipt`，沿用 v2 持久审批续跑 |
| `GET /api/v1/ask/conversations/:conversationId/proposals/:proposalId/receipt` | 无 | 200 actor-owned `MinimalReceipt`；失权后只核对最小结果 |
| `GET /api/v1/ask/conversations/:conversationId/files/:artifactId` | 无 | 安全附件文本下载，非 JSON；不返回宿主 path |

兼容 `GET/POST /api/v1/briefs/:briefId/ask` **转入同一用户主 Agent**：GET 校验路径 brief 的当前 ACL，再返回当前 Agent context snapshot + state，并带 `items=messages.map(m => ({...m,message:m.text}))`；POST 将路径 brief 固定为 sourceBriefId，202返回 `BriefMessageReceipt`（agent/conversation/execution/message/reused，**不带 state**）。不新建 per-brief 会话，不自动混入旧历史。历史 `kind="brief"` v2 conversation 仅允许显式ID读取（snapshot / events / artifact / 最小receipt），以及**显式cancel例外**；HTTP decision 返回 **409 `legacy_context_read_only`**，不接受新审批决定，不经兼容brief URL为旧上下文新建会话或普通消息。低层legacy helpers / 测试仍保留旧业务及worker兼容规则，不等于HTTP开放新排旧execution。审批七操作及保留 DTO 基础见 [v2 API](<ask-approval-v2-api.md>)，入口行为以本文本轮源码为准。

### 2.1 参数及幂等

- 发消息：`{"message":"请比较这些资料","requestId":"msg-demo-001","sourceBriefId":null}`。message 非空白、≤20000字符；requestId 非空白、≤128字符；sourceBriefId 可省略 / null / 非空白 ID。提供来源时校验当前可见性；来源冻结于本 execution，不从后续消息猜来源。累计依赖来源一旦撤权会限制整个上下文。
- 消息和上下文操作可用 `Idempotency-Key` 补 `requestId`；新 Agent HTTP 中 body/header 同时为真值且不等时 409 `request_id_conflict`。推荐始终用非空且完全相同的值。个人说明 PATCH 不使用该幂等协议。
- 上下文操作必填 `requestId,expectedConversationId`；SAVE / ARCHIVE 另可带 `name`（默认空串，≤240字符，无控制/格式字符）。HTTP 路由固定 action，客户端不要自传 `action`。CLEAR / RESTORE 不接受 name/action 或其他额外字段。
- 同 Agent 消息 requestId 在 CLEAR / RESTORE 后仍绑定原 execution。相同 message+source 的重试只返回原 receipt，`reused:true`，不入新队列；不同内容 / 来源返回409。旧 receipt.conversation 可以不是当前 agent.activeConversationId，不能据其把 UI 切回旧上下文。用户 queued execution 总数上限20，满429 `queue_full`。
- 存档操作幂等键绑定 operation、snapshotId、expectedConversationId、name。重放返回已持久结果，不重新切换上下文；返回的 agent/state 是读取时当前值，snapshot metadata 重新校验来源。不能以一个新 key 重发结果未知的操作：先读取 Agent / 当前上下文 / 原 receipt 核对。
- 每次首次 SAVE / CLEAR / ARCHIVE / RESTORE 都检查 active pointer 和 busy。当前存在 `queued|running|waiting_approval`（还防御旧 `waiting`）时 **409 `context_busy`**。不隐式停止，不自动同意/拒绝，不清理待执行任务。用户如需停止，应明确调用 cancel 并等终态后，以原期望上下文重试。
- JSON body 上限100000 bytes；超限413 `too_large`；非法 JSON / 非 object / array 为400 `invalid_input`。不支持的方法返回405。

## 3. SAVE / CLEAR / ARCHIVE / RESTORE 的精确语义

| 操作 | 存档 | 当前上下文 / 文件 | Agent / 个人说明 |
|---|---|---|---|
| SAVE | 冻结不可变 snapshot | **继续原 conversation**；后续消息/文件不改变已保存版本 | 同身份 / 同说明 / 同 generation |
| CLEAR | **不保存** | 创建全新空 conversation / 独立文件空间，切 active pointer | 同身份 / 同说明；contextGeneration +1 |
| ARCHIVE | 先冻结当前 snapshot | 同事务创建并切到新空 conversation | 同身份 / 同说明；generation +1 |
| RESTORE | 非空当前上下文先存 `Before restore` 安全副本 | 从选定 snapshot **复制到新 conversation / 独立文件空间**；不 merge，不原地回退 | 同身份 / 当前说明不被存档覆盖；generation +1 |

RESTORE 的空当前上下文无需冗余安全副本，此时 `safetySnapshotId:null`；非空时是新存档 ID。空与否包括消息、文件/目录、工具证据、历史回执、只读 transcript 或来源链，非仅文字数量。原上下文不删除；CLEAR 不是数据库擦除 / 撤销已成功业务动作。

存档固定来源依赖集，而非追随保存后源会话新增资料。元数据/内容/文件 manifest 有完整性校验；复制失败不激活半成品。文件检查拒绝 symlink、hardlink、特殊文件及竞态变化；树最多300条目、单文件2 MiB、总文件20 MiB，存档文本内容另限20 MiB。完整性或文件校验失败409，不回退可变原文件。

还原消息获得 **新的 message IDs / seq**、`executionId:null,kind:"text",proposalId:null,decision:null,segmentSeq:null,isFinal:null`；创建时间是还原时间。原审批只作只读历史文本/审计材料，不恢复 pending/queued 授权，不重放旧工具，不复制执行租约。已存文件复制后可以在新上下文继续工作；新文件更新不会改原 snapshot。

## 4. 返回 DTO（必填 nullable 不等于省略）

精确机器结构见 [Schema](<ask-agent-v3.schema.json>)。下列字段无特别说明均必填。ISO `createdAt/updatedAt` 为服务端真实落库时间；fixture 使用固定合成时间。**AgentState 没有 timestamp / updatedAt，不要编造。**

- `Agent`：`id,userId,activeConversationId,userPrompt,promptVersion,contextGeneration,createdAt,updatedAt,contextStatus`；contextStatus=`available|restricted`。不含 raw context 或内部 prompt 副本。
- `AgentBootstrap`：`protocolVersion:3,capabilities,agent,state,context`。根 capabilities 六项均 true：`persistentAgent,contextSnapshots,messageSegments,approvalContinuation,askPromptEditable,personalPrompt`。context 是完整 `ContextData` 或 null（restricted）。根仅消费 `limit`，**不传递** after/messageAfter 等；完整分页请请求 conversation 路由。
- `Conversation`：`id,userId,briefId:null|string,kind:agent|brief,createdAt,updatedAt`。通用 Agent briefId=null。
- `Message`：`id,conversationId,executionId:null|string,seq,role:user|assistant|system,text,status:completed,createdAt,kind:text|approval_decision,proposalId:null|string,decision:null|approve|reject,segmentSeq:null|integer,isFinal:null|0|1`。**wire 是数字0/1，不是 boolean**。消息标识字段实际叫 `id`；下文 `messageId` 是其身份概念及 Execution.messageId 引用，不存在另一个 Message.messageId 字段。
- `Execution`：`id,conversationId,messageId,requestId,status,cancelRequestedAt:null|date-time,leaseUntil:null|date-time,error:null|string,createdAt,updatedAt,contextGeneration:null|integer,sourceBriefId:null|string,personalPromptVersion:integer,waitingRequestId:null|string,resumeReason:null|approval_decision|approval_expired|approval_invalidated`。status=`queued|running|waiting_approval|completed|failed|cancelled`。不返回 workerToken / checkpointJson / personalPrompt。
- `AgentMessageReceipt`：`agent,conversation,execution,message,reused,state`。202 后 runtime 可以立即开工，execution 是接收时冻结值，state 是随后读取的当前值，二者不保证同一瞬间。
- `SnapshotMetadata`：`id,name,createdAt,available:boolean,status:available|restricted,fileCount,bytes,readOnly:true`。
- `SnapshotList`：`items:SnapshotMetadata[],hasMore:boolean,nextCursor:null|string`。**按 snapshot ID 字典序**（非创建时间），query `after` 是原样 string，返回有下一页时为最后一个 item.id，否则 null。不要 Number(after)，也不要拿 nextEventId/seq 来分页。
- `SaveReceipt`：`snapshot,conversation,agent,reused,state`。SAVE conversation 为原上下文，ARCHIVE 为新上下文。
- `ClearReceipt`：`conversation,agent,reused,state`；没有 snapshot 字段。
- `RestoreReceipt`：`snapshot,conversation,safetySnapshotId:null|string,agent,reused,state`。
- `ContextData`：`protocolVersion:3,capabilities,conversation,messages,events,executions,activities,proposals,artifacts,nextEventId,nextMessageSeq,nextExecutionCursor,nextActivityCursor,nextProposalCursor,nextArtifactCursor,hasMore`。此层 capabilities 只有 approvalContinuation / askPromptEditable / persistentAgent / contextSnapshots / messageSegments 五项，**没有 personalPrompt**。conversation 路由的 `ContextSnapshot` 再增加 `state`；根 bootstrap.context 不加 state。
- `Activity / Proposal / DecisionReceipt / MinimalReceipt / Artifact` 的全部嵌套结构保留 [v2 API](<ask-approval-v2-api.md#4-完整实体字段与枚举>)，本 Schema 内完整嵌入；新还原 Artifact.executionId 允许 null。审批决定、业务执行结果、只读存档回执三者不可混淆。

### 4.1 SnapshotDetail 不是运行时 raw context

完整返回 `SnapshotMetadata` 全部字段，再加：

- `files`：manifest 数组；目录为 `{path,type:"directory"}`；文件为 `{path,type:"file",bytes,sha256}`。path 是已校验的**工作区内相对路径**，不是宿主绝对路径；不提供 snapshot root / workspace root。
- `version:1,messages,activities,auditReceipts,transcript,origins,eventHighWater,readOnly:true,artifacts`。
- `messages[]` 只保留 `id,seq,role,text,status,kind,createdAt`，不是完整 live Message；没有 execution / segment / proposal binding。
- `activities[]` 只保留已完成安全工具的 `toolName,title,status,args,result,createdAt,finishedAt`；不是运行中的 Activity 实体。
- `auditReceipts[]`：`id,operation,summary:null|string,status,decision:null|approve|reject,actionStatus,result,createdAt,decidedAt:null|date-time,appliedAt:null|date-time,readOnly:true`，不带可执行 grant / payload / baseline。
- `transcript[]`：`{role:user|assistant|toolResult,content:[{type:"text",text}]}`；仅文本材料，去除 toolCall、provider、usage、timestamp、thinking/reasoning、checkpoint 等原始运行字段。它可能含可见工具文本结果，不是可恢复工具调用协议，也不是模型私有思维。UI 通常以 messages 展示，不把 transcript 再渲染一遍制造重复气泡。
- `origins[]`：`{snapshotId,eventHighWater}`；eventHighWater 仅为存档来源审计，不是当前 SSE 续传 cursor。
- `artifacts[]`：`id,path,name,mime,bytes,createdAt`；path 同样只为相对内部材料路径，不允许构造宿主下载地址。live download 必须用新上下文返回的 artifact ID。

## 5. 气泡：显式消息身份，不按段落猜

前端以 `Message.id`（messageId）去重，以 conversation.seq 排列，并以 `executionId + segmentSeq` 关联同轮多气泡。不能按换行、Markdown 段落、时间间隔、动画或 token 数猜新消息；不能把一次轮询得到的全部文字拼成一个气泡。

当前 runtime 只在 **完整 assistant message_end** 有公开 text + 普通 toolCall、且不包含 `propose_action` 时发布前置段：`segmentSeq=1…N,isFinal=0`；不发 text delta，不发 thinking，不是 token 流。纯工具消息没有文字气泡，错误/aborted assistant 不发布该段。包含审批调用的 assistant preamble **不发**，避免与服务端生成的审批摘要重复；后续授权续跑仍是原 execution。

最终 stop 的完整公开文本由 `finishAskExecution` 与 execution 终态原子提交一次：下一 segmentSeq、`isFinal=1`；回放同一 message.created 不创建新气泡。租约/owner/generation/cancel 校验失败不发布；同 execution 重复 finish 不追加第二个 final。中途已发布段不等于执行成功，失败/取消时按真实 execution/state 显示，不能补造 final。

底层可信 emitter 的 modelMessageId 仅用于持久去重（不对 HTTP caller 开放）；不能宣称所有 assistant 消息均完整复刻某外部 bot 的拆泡策略。旧消息、user、审批决定、还原历史的 segmentSeq/isFinal 可为 null，不能要求它们假装是 v3 live assistant 段。

## 6. Agent 专用状态：poll / SSE，与对话事件分离

`AgentState` 完整字段：`agentId,conversationId:null|string,epoch,revision,phase,queueCount,activeExecutionId:null|string,waitingRequestId:null|string,runningActivity:null|{id,toolName,title,status:"running"}`；仅 phase=error 时可额外有 `lastError:access_revoked|execution_failed|interrupted`。phase 枚举：

`idle|queued|running|tool_running|waiting_approval|cancelling|restricted|error`。

- phase 来自数据库中当前 active context / generation 的执行与工具，不用 elapsed-time 或模型文本推测。queuedCount 不含已请求取消的 queued；waitingRequestId 非空不能单独认定仍在等待。
- `epoch="<agent.id>:<contextGeneration>"`，切上下文时改变；`revision` 是 Agent 持久单调版本，**跨 epoch 不重置为1**。同一可见状态读取不递增；新的状态指纹才递增。客户端只按当前 Agent 版本应用更新，旧 epoch 事件不能覆盖新上下文。
- poll `GET /state` 返回当前 state；`GET /events?after=0&limit=100` 返回 `{status,events,nextEventId,hasMore}`。这里的 `status` 实际也是完整 AgentState，不是 string。
- Agent 状态事件：`{id:integer,type:"agent.status",payload:AgentState,createdAt}`，**没有 conversationId/executionId envelope 字段**。仅当前 epoch replay；restricted 时只返回当前 restricted revision，不回放私有历史状态。
- `Accept: text/event-stream` 使用同一路径和 Agent 独立 cursor。`after` query 优先于 `Last-Event-ID`；非法非负安全整数回退0。JSON limit 无效时回默认100，正值封顶100；SSE 固定每轮100。约500ms检查、约25秒断开重连；Agent SSE 只有 connected 注释，不承诺 conversation SSE 的7.5秒 heartbeat。
- 每条 SSE 为 `id: <AgentEvent.id>`, `event: agent.status`, `data: <完整 AgentStatusEvent JSON>`。断线/离页不 cancel execution。Agent SSE 出错关闭，不承诺 conversation 的 access.revoked framing；客户端重连并轮询确认。
- 这个 cursor 属于 **ask_agent_events**。conversation SSE 的 cursor 属于 **ask_events**，消息 cursor 为 **messages.seq**；三个空间必须分别保存，值即便碰巧相等也不互换。状态事件是 UI 工作状态，不是消息内容来源。

## 7. 对话分页、审批与权限

conversation snapshot 接受 `after,messageAfter,executionAfter,activityAfter,proposalAfter,artifactAfter,limit`，全部为数字语义；limit 默认100、最多100。各列表分别用 `nextEventId,nextMessageSeq,nextExecutionCursor,nextActivityCursor,nextProposalCursor,nextArtifactCursor`，hasMore 同名六个 bool。executions / activities / proposals 的 rowid cursor **只覆盖新增行，不捕获原行 UPDATE**。重连时从0分页建全基线，再按持久 conversation Event 有序 patch，或重读完整基线；别只追 rowid 漏掉 waiting→queued→completed。message.created payload 是 `{message:完整Message}`。新增 `context.activated` payload 为 `{conversationId,previousConversationId}`，executionId=null，在新上下文落库。

审批沿用原 v2 路由、原 proposal / execution / toolCallId：expectedVersion 必须传正安全整数；approve/reject 只通过可信 decision 接口；普通聊天“同意”不是授权。202 只表示持久决定/receipt，不是业务成功；实际结果看 actionStatus / tool-result envelope。最小 receipt 是只读安全核对，不授予私有上下文读权或重放权限。完整审批字段及错误见 [v2 API](<ask-approval-v2-api.md>)。

### 来源撤权

- owner Agent/profile 仍可200并返回 `contextStatus:"restricted"`；根 `GET /ask` 200、`context:null`，state.phase=restricted、state.conversationId=null。不要把 agent.activeConversationId 当成内容仍可读的证明。
- 受限 Agent context 的普通 GET / events / files / message 读写失败 **403 `source_access_revoked`**；跨主体等为404。旧 brief 入口的404策略仍保留，不把 v2一律404套在v3 source依赖上。
- snapshot 列表仍可200，失权条目 available=false/status=restricted；读取详细内容或 RESTORE 被撤权 snapshot 为403。撤权当前上下文不能 SAVE / ARCHIVE / RESTORE，因为它们需要读当前材料；RESTORE 不能绕过当前 ctx 失权去备份私有数据。
- **CLEAR 仍可用**：只切到新空 ctx，不读旧私有内容；依然要求 expectedConversationId 且非 busy，不隐式取消。清空后 Agent/个人说明保留，旧受限存档不因 CLEAR 恢复权限。

## 8. 个人说明与系统护栏

`PATCH /api/v1/ask/agent` 只接受 `{"prompt":"偏好简洁回答","expectedVersion":1}`；prompt 是string≤20000，允许空串清除；expectedVersion正安全整数。仅 owner 能编辑自己的 Agent。成功 promptVersion+1；并发旧版本409 `prompt_version_conflict`，客户端重新GET并让用户核对，不静默覆盖。额外属性 / 非法类型400 `invalid_personal_prompt`。

当前模型上下文有明确预算，并非无限全历史：普通聊天读取最近29条历史后加本条、累计60000字符；另投递最近3个completed execution的只读toolResult证据，序列化后最多20000字符；还原材料序列化后最多20000字符；本轮日报材料最多50000字符。预算是当前runtime实现值，不是新的HTTP分页或客户端可调参数。证据只读，不恢复旧toolCall，不承诺每个历史字节都进入模型。

未附sourceBriefId时仍可聊天、使用私人文件工具并管理允许的频道；`get_brief` 返回 `{available:false,code:"source_brief_required",message:"此消息未附带日报资料"}`，read_item不能访问任意资料。`web_search` 当前返回 unavailable / search_not_configured，不伪造联网结果。`redact` 当前只是string/JSON格式统一，并非通用秘密识别器；Ask不读取/解密连接器凭据，不宣称能从任意模型文字自动mask秘密。

个人说明在 **enqueue 时冻结到 execution**，包括版本；排队中编辑不会改旧 execution，审批恢复也沿用冻结值。Agent-level 说明不写进 snapshot，不因 CLEAR / ARCHIVE / RESTORE 丢失或被旧值覆盖。它是低优先级用户数据，不是系统授权。

管理员 `role=ask` 业务 prompt 则每次执行领取/恢复读取当前配置，独立追加固定 `ASK_RUNTIME_GUARD`，与个人说明不同；固定 guard 不作为可编辑配置返回。personalPrompt / askPromptEditable capability 都不扩大普通用户后台权限，不授予模型修改自身说明、清空/还原上下文、Shell、任意 Skill 或真实联网搜索权限。

## 9. 错误与客户端联调检查

错误 envelope 恒为 `{"error":{"code":"…","message":"…"}}`，按 code而非中文通用message分支。关键错误：400 `invalid_message|invalid_request_id|invalid_source_brief_id|invalid_personal_prompt|invalid_snapshot_input|invalid_snapshot_action|invalid_snapshot_name|invalid_snapshot_cursor|expected_conversation_required|invalid_input`；403 `source_access_revoked`；404 `not_found`；409 `request_id_conflict|prompt_version_conflict|context_changed|context_busy|snapshot_integrity_failed|snapshot_files_invalid|snapshot_transaction_active|ask_context_inactive|legacy_context_read_only`；413 `too_large|snapshot_context_too_large`；429 `queue_full`。某些schema/内部结构损坏另为500，不猜默认归属/上下文。

fixture 共 **10 cases / 31 HTTP steps**，覆盖 SAVE后继续、独立CLEAR、ARCHIVE、RESTORE先存非空当前、busy queued/running/waiting拒绝、source restricted仍读profile/清空、state revision序列+同execution双气泡、个人说明版本冲突与旧execution冻结版本、string snapshot分页，以及brief兼容入口汇入主Agent。案例相互独立；只有同一case内的steps共享其合成状态设定。HTTP request的body/query与response均完整列出，不用 `{id,status}` 代替完整DTO。

本轮文档校验仅使用已安装工具，不安装依赖。两个JSON均通过 `JSON.parse`；**71 definitions / 153处本地 `$ref`** 全闭合，schema仅80行（每个definition紧凑一行）。**31个完整response、15个请求body、6个query和9个结构负例**通过校验；负例含boolean isFinal、伪造state.timestamp、私有prompt泄漏、numeric snapshot cursor及缺必填nullable。环境预装 Python `jsonschema 2.6.0`，实际执行的是 **Draft4 validator + const / if 条件扩展**，date-time启用FormatChecker；各definition另作Draft4公共结构meta-check，仅为该检查移除Draft2020合法的空required数组。**未运行原生Draft2020-12 metaschema引擎**，不夸大兼容覆盖为正式原生2020认证。Schema不替代鉴权、busy/generation、事务幂等及外部文件完整性执行测试。`git diff --check`通过。后端最终全量回归 **606/606通过，0失败／取消／跳过**（以dsh身份执行；临时数据库与本地可控模型桩）。新版Agent HTTP/runtime专项10/10、兼容HTTP与审批恢复组合38/38通过，涵盖跨用户隔离、同一Agent跨日报、存档文件哈希/FD/并发、还原后的assistant真实历史角色、提示词冻结与私有字段不出回执、分段气泡及独立状态游标、来源撤权和只读旧上下文。源码语法与git diff --check通过。独立只读安全审查发现的旧入口仍建日报Agent、无来源后续撤订缺失失权警告均已修复并有回归；额外修复了snapshot cursor类型及还原assistant上下文遗漏。以上仍不是生产迁移或真实付费模型验收证据。

### 部署兼容检查（本次部署已核对无旧在途任务）

候选版本部署前必须只读盘点生产旧 `kind="brief"` 会话中的 `queued|running|waiting_approval` 执行，并取得明确处置决定，不能仅因HTTP已拒绝新decision就假定已有队列不会被兼容worker领取。不得擅自重放旧工作、迁移grant、把旧pending授权复制到主Agent，或把来源历史自动混入新上下文；结果未知时先核对原execution / 持久receipt。开发阶段仅本地实现；随后用户授权部署，已验证生产副本及正式迁移原44表数据保全、无在途任务且未清理或重放旧授权。固定release专项52/52通过，线上Agent/状态/存档列表/兼容入口核验通过，未发送消息或触发真实模型；合成fixture仍不当作生产模型证据，详见部署记录。

## 10. 外部概念来源与许可边界

参考 ProkBot 固定版本的公开说明 / streams / reply-notifier / model-session 中可实际核对的消息通知、会话管理和状态分离概念；原版核心气泡 codepatch 公开部分不完整，**不声称完整复刻或拿未公开实现作证据**。仅概念学习，不复制其非商业许可代码到本项目，不据此宣称可商用复用。核验固定版本为 [jiji262/ProkBot @ 71c6e455a7e791eb7e02905f25ff6286111c8ebb](<https://github.com/jiji262/ProkBot/tree/71c6e455a7e791eb7e02905f25ff6286111c8ebb>)，可验证范围分别为：

- [README](<https://github.com/jiji262/ProkBot/blob/71c6e455a7e791eb7e02905f25ff6286111c8ebb/README.md#L102-L117>)：公开的是适配 / patch，原 Host/Harness 的任务与上下文管理仍被保留；不能从适配层推出原版核心气泡实现完整公开。
- [reply-notifier](<https://github.com/jiji262/ProkBot/blob/71c6e455a7e791eb7e02905f25ff6286111c8ebb/host/runtime/reply-notifier.mjs#L18-L35>)：snapshotEpoch/snapshotSeq 拒绝过时更新，lastMessageId 去重完整回复通知；这是状态 / 通知概念来源，不是本项目HTTP字段原样搬用。
- [desktop streams](<https://github.com/jiji262/ProkBot/blob/71c6e455a7e791eb7e02905f25ff6286111c8ebb/mac/clients/desktop/streams.mjs#L23-L55>)：先 await consume(frame)，成功后推进 Last-Event-ID 并重连；可借鉴可靠消费顺序，不能混用不同事件流的 cursor。
- [model-session](<https://github.com/jiji262/ProkBot/blob/71c6e455a7e791eb7e02905f25ff6286111c8ebb/host/runtime/model-session.mjs#L284-L359>)：typed text-delta / tool-call / finish 与 response message身份；它是provider流适配，本项目只发布完整公开assistant段，**没有**对外开放其 reasoning 或 token delta。
- [Noncommercial License 1.0](<https://github.com/jiji262/ProkBot/blob/71c6e455a7e791eb7e02905f25ff6286111c8ebb/LICENSE>) 明确限制商用；本轮只阅读研究概念，不复制其代码、补丁、运行程序或原版核心实现。

以上正文与本地固定版本缓存逐项实读核对；当前后端行为的权威仍为本仓库上列源码，而非外部类比。
