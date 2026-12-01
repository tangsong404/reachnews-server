# 用户统一输出 Skill 包替换 · 2026-12-01

已于2026-12-01 17:43（Asia/Shanghai）完成生产包替换；后端代码发布仍为5812a1b，本次未修改业务源码或部署新的后端release。

## 输入及明确授权

用户提供skills.zip，SHA256 `efba14d2229fdaac5223cd0dda7baf3cfe40489216eced83aee7241fcbf91090`，包含github-research/public-news/rednote-research。用户明确选择“补回代理并保留原授权范围”：仅小红书tls-client补回HTTP(S)受控代理与DisableHttp3，已有两个连接器按新版本重新批准原query.sh与原凭据键，不增加范围；新增public-news停用/未审批，不绑定频道。

上传有外层skills目录，而现有导入器要求每个Skill为顶层目录。本次仅在审查暂存制品中去掉这层包装，未更改上传原件或平台解析器；PowerShell附件按现有规则跳过，Linux query.sh与Go/模块/JSON/规范附件完整保留。最终审查制品SHA256 `3d0bb6ea3baafaa0a300a0a0bc1f45f12a1365ddb775d520cff6c81a3b97ac6b`。

## 生产结果

| Skill | 附件 | 状态 | 版本 |
|---|---:|---|---|
| github-research | 13 | 保留启用、重新批准原scripts/query.sh与GITHUB_TOKEN | d3fccf82055914673f175cc36d1903c3963dddf135c8bdf0deb1cbc0dce1ade0 |
| rednote-research | 24 | 保留启用、重新批准原scripts/query.sh与XHS_COOKIE；补显式受控代理 | 6ff4ef9b49183bdc86c1b5bf53d07074732070941e8863f6349760274d9626ab |
| public-news | 11 | 新增collector，disabled、未审批、无凭据授权 | bf829e3f140fa98cc786ddab0f2caf8aa5a0b9f1143c145ed830738b439629b4 |

同名ID保持、旧图标不变，历史日报/素材引用保持。两个原集中授权只绑定到明确审查的新hash，没有增加键；凭据密文不变。public-news新增ID为skl_698e3933-b935-4412-86b4-20491dcb6391，不自动进入任何频道。

## 验证与备份

- 预检无活跃queued/collecting/writing。正式停服后再次核对，DB+磁盘暂存原子替换，失败回滚；三个服务已恢复active、NRestarts0、error级日志无新增。
- 无凭据离线运行三包go test ./...与go build ./cmd/query均通过；使用管理员固定Go1.27.4与只读模块缓存，GOPROXY=off/GOTOOLCHAIN=local，不带生产Token/Cookie，不请求真实采集站点。
- 新编译种子合并到root-owned、不可组/其他写的专用缓存；任务内仍复制到私有/tmp，未放宽60秒采集、stdout大小或资源限制。高limit/慢源仍可能受这些上限约束，未宣称任意参数都已真实采集成功。
- 备份 `/var/backups/reach-news/skills-upload-2026-12-01T09-43-03Z`（root0700），含一致性database.sqlite、完整state-before.json和原磁盘包tar，文件0600。state含敏感业务数据，不入Git、不输出。
- 替换事务逐表比对users/admin_sessions/channels/runs/briefs/items/icons/localcredentials/centralvariables与原快照一致；writer技能不动。仅目标Skill包/审批hash/原grant hash与新增public-news及审计有预期变化。
- 上线后逐文件比对磁盘与DB完整一致；两个目标collectorCapability可用且grant hash匹配，public-news明确skill_disabled。实际active0。

本次没有运行真实collect或生成测试日报，没有自动恢复原暂停频道，也没有自动审批public-news。连接器collect现输出统一{ok,items}，平台仍使用通用format=items；旧调试command不是素材提交出口。已停止此前“每个连接器平台单独适配”的扩展方向。
