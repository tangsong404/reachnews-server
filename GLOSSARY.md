# Reach News

一个多频道日报服务：频道按自己的时间表采集信息、生成日报并送达用户手机；用户可就某一期日报与它对话。

## Language

### 配置

**Channel（频道）**：
一个命名配置单元，由一段提示词决定它的方向，并携带口吻、采集时间表，以及启用的一组连接器。
它还有给人看的 `title` 与 `description`——与 `prompt` 是不同字段：prompt 给模型，标题与描述给人。
_Avoid_：主题、订阅、feed、把标题当成提示词

**采集时间表（Schedule）**：
Channel 的触发规则：按周一到周日各自可配的 `HH:MM` 列表触发；每次触发产生一期 Brief。
时刻按当前生效时区解释（默认 `Asia/Shanghai`，可由管理员修改），不是每个频道自带时区。

界面上按**闹钟模型**输入：一条提醒 = 一个时间 + 一组重复星期（如「08:00 · 周一至周五」），
而不是每天一个输入框。这只是输入方式，落库仍是 `{ day: ["HH:MM"] }`。
_Avoid_：推送时间、cron 表达式、把时间表理解成七个独立字段

**Publication（公开）**：
Channel 的一种状态（`published`），表示它对其他用户可见且可被订阅。只有管理员能切换。
公开频道由服务端按**创建者**的时间表统一调度，只产出一期 Brief。
_Avoid_：发布频道、官方频道、模板

**Subscription（订阅）**：
用户与 Channel 之间的关系（`channel_subscriptions`），**不是一种 Channel 类型**。
订阅者相对于该频道只是订阅者：除自己的 `color` 外，提示词、口吻、时间表、连接器与推送时间都由创建者与管理员决定。
一份 Brief 服务全部订阅者；取消订阅后该频道立即不可见，但频道与已发布 Brief 不删除。
_Avoid_：预设、模板实例、副本频道、独立预设表

**Fork**：
订阅者把订阅的 Channel 复制成完全属于自己的 Channel（复制配置，原频道不变），
同时自动取消原订阅——fork 即接管，此后两边互不影响。
_Avoid_：实例化、克隆、订阅转自建

**Tone（口吻）**：
影响一期日报写作风格的提示词，是 Channel 配置的一部分。
_Avoid_：风格、persona、语气

**Follow（跟踪）**：
用户为持续关注某件事而建立的 Channel；可由某期日报派生，也可手动新建，语义上与其他 Channel 等同。
_Avoid_：订阅、watch、追踪、关注

**Connector（连接器）**：
一个采集源（如 HN、GitHub、RSS 源），本质是一份凭证加一份用法说明；Channel 启用它只表示"允许 agent 从这个源取信息"。
连接器的种类与实例由代码声明（`src/connector-catalog.mjs`），管理员只能启用或禁用，不能新建、删除或改定义。
连接器本身没有并发上限，采到多少、是否超时，由使用它的 agent 自行判断。
_Avoid_：数据源、插件、source、采集任务

**Run（一次运行）**：
Channel 按采集时间表触发的一次完整流程，从排队到产出一期 Brief 或记为 Missed；有整体时限，超时即停止后续步骤。
_Avoid_：任务、job、执行

**Run 状态**：
`queued / collecting / writing / published / failed / missed / cancelled`；Channel 处于非空闲状态时不可编辑。
_Avoid_：进度、阶段

**可作答运行（Answerable Run）**：
采集阶段结束时手里确实有素材的 Run；它必须产出一期 Brief，而没有素材的 Run 直接记为 Missed。
_Avoid_：有内容的运行

**生成容量（Generation Capacity）**：
同时运行的 agent 实例数上限，分两级：采集子 agent 上限，以及包含采集、生成、Ask 在内的 agent 总上限。
采集不加额外限制，但采集子 agent 本身计入这两级上限。
_Avoid_：采集并发、连接数、worker 数、LLM 并发

### 产出与对话

**Item（素材）**：
连接器采集回来的一条原始内容；本机只保存其原始内容的文件地址，Brief 通过地址引用它，永久保留以便审计与追问。
_Avoid_：文档、文章、记录、raw、正文

**Brief（日报）**：
某个 Channel 在一次运行中产出的一份日报，也就是用户读到的那一份东西；生成完成即对其可见，没有单独的推送时刻。
它由两部分组成，不要混为一谈：

- **Body（正文）**：给人读的精写成稿。模型把同源信息重组、取舍、分段，在合适的位置挂原文链接；
  长度由 Channel 的提示词决定。可以舍弃不值得写的素材。
- **Sections（全量条目）**：本期采集到的每一条，按来源连接器分组，供管理员核对与旧客户端读取；
  不受正文取舍影响，必须完整。

_Avoid_：晨报、早报、newsletter、issue、文章、把正文等同于条目清单

**来源分组（Connector Group）**：
Brief 正文的一节，标题是该期实际用到的连接器名称，组内列出该连接器本期采集到的全部条目，每条带一句话摘要与 `itemIds`。
_Avoid_：子分类、栏目、section

**续跑（Resume）**：
一次运行在 writing 阶段崩掉后，不重新采集、直接用已有素材继续写作；同一运行只续跑一次。
_Avoid_：重试、retry、补救

**Missed（错过）**：
到点未能启动、或采集结束时手里没有任何素材的一次运行；不自动补跑，只留记录。
_Avoid_：失败、超时、skipped

**Failed（失败）**：
已开始、但被错误或整体时限终止的一次运行；素材保留，可续跑，也可由用户显式重新生成。
_Avoid_：错误、异常

**Session（会话）**：
与某一期 Brief 绑定的对话与记忆。一次运行在编排阶段用一份独立的运行记忆；运行结束后把它压成摘要归档，
Ask 时据此开启该期 Brief 的长期会话，新的一期对应新的会话。
_Avoid_：thread、对话历史

**运行记忆（Run Memory）**：
一次运行期间 Channel Agent 的上下文；采集原文不在其中，只有编排判断。运行结束后被压缩归档，供后续 Ask 使用。
_Avoid_：transcript、上下文、state

**Ask**：
用户就某一期 Brief 与该期的 agent 对话，用于追问细节，或让 agent 通过连接器补充内容。

**待确认变更（Pending Change）**：
agent 在 Ask 中提出、但尚未生效的频道配置修改（口吻、Follow、采集时间表、连接器开关）；用户确认后才落库。
_Avoid_：建议、草稿、diff

### Agent

**Channel Agent（频道 agent）**：
一期 Brief 的编排者，负责派出采集与生成，并在 Ask 中代表这一期作答。

**Collector（采集子 agent）**：
由 Channel Agent 派发、带着某个连接器的凭证去取回素材的子 agent，拥有独立上下文；它是并发上限计数的对象之一。
_Avoid_：抓取器、爬虫、fetcher

**Writer（生成子 agent）**：
把采集到的素材按 Channel 的提示词与口吻写成一期 Brief 的子任务，拥有独立上下文。
_Avoid_：写手、生成器

**Agent 轨迹（Agent Trace）**：
一次运行中某个 agent 的完整执行记录：它的步骤、步骤里的工具调用（工具名、入参、结果、耗时、成败），以及它派生的子 agent。
轨迹在执行时真实落库，不由事后推断；未发生的步骤不会出现。
_Avoid_：日志、流水、transcript

**步骤（Step）**：
Agent 轨迹中的一段可辨识动作：一次模型推理轮次，或一次工具调用。
_Avoid_：阶段、stage
