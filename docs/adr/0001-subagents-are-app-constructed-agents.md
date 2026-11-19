# 子 agent 是应用层构造的 Agent 实例，不是 pi SDK 的原语

pi SDK（`@mariozechner/pi-agent-core` 0.73.1）只提供单个 `Agent` 循环，没有 subagent、planner 或 task 原语。
"Channel Agent 派采集子 agent"必须由应用层 `new Agent()` 实现：工具的 `execute()` 里构造并 `await` 一个独立
`Agent` 实例，实测无重入限制，子 agent 的事件不冒泡到父 agent，所以进度与用量由应用自己汇总上报。

采用该路线而非把采集/生成写成普通函数，是因为子 agent 需要独立上下文窗口与独立的工具集
（采集子 agent 只见一个连接器的工具，生成子 agent 不见采集工具），否则编排者的上下文会被原始素材撑爆。
