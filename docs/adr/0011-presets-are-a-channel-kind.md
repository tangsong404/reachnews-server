# 预设是频道的第三种类型，不再是独立的表

预设（管理员维护的频道模板）与用户频道的字段完全重合：名称、提示词、口吻、时间表、连接器，
唯一差别是「归谁所有」。因此 `presets` 表被取消，预设降级为 `channels.kind` 的一个取值。

现在的 `kind` 有三个值：`channel`（用户自建）、`follow`（用户跟踪）、`preset`（管理员模板）。
预设挂在有密码的管理员账号名下，以满足 `user_id NOT NULL` 约束，而不是为预设开一个空归属的特例。

这么做的好处是模板与实例走同一套读写路径：`createChannel` 一套函数、`channel()` 一个 DTO、
校验与软删除都复用。代价是**所有面向用户的频道列表都会混进预设**，
客户端必须按 `kind` 过滤——这个代价是已知且可接受的，但每个新端点都要记得过滤。

预设的行为约束由路由层强制，而不是靠 kind 的语义暗示：
`PATCH /channels/:id` 与 `POST /channels/:id/run` 对 `kind='preset'` 返回 `409 preset_read_only`，
预设不参与调度、不产出日报。实例化（`POST /presets/:id/instantiate`）复制字段并把 `kind` 改成 `channel`，
此后两边各改各的，互不影响。
