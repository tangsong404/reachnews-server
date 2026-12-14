# 「去 AI 味」技能替换为 qu-ai-wei（2026-12-14）

按用户要求，将原 writer 技能 `lieflat-less-ai-tone` 替换为 [LifelongLazyLearner/qu-ai-wei](https://github.com/LifelongLazyLearner/qu-ai-wei)。

## 来源

- 上游提交：`19e0600d21d4e9182248256a3b280b21a3df96e4`（Release v0.10.0）。
- 只取技能本体：`SKILL.md`、6 个 `references/*.md`、`LICENSE`（MIT）；未取测试、演示 GIF、发布脚本。
- 文件逐个按上游 sha256 校验后写入。

## 替换方式

保留原技能 ID `skl_1fb9fa97-22b5-4c76-b7e1-bde2c059936b`，将名称改为 `qu-ai-wei`，更新正文、描述、附件，保持 `agents=writer`、`enabled=1`。没有新增重复技能，也没有改动其他技能或频道绑定。

- 正文 3650 字符，7 个附件；原 Python 检测脚本随旧技能一并退出使用。
- 写入在一个 `BEGIN IMMEDIATE` 事务内完成，发布前暂存完整目录；失败可回滚。
- 替换前确认无 queued/collecting/writing 运行。
- 审计：`skill.package.replace`，记录来源仓库与提交、新版本哈希、附件数，不含凭据。

## 验证

- 技能表：`qu-ai-wei` / writer / enabled；旧名称无残留。
- 附件列表与磁盘内容逐项等于数据库；后台技能详情页 200，显示新名称与新附件，不显示旧名称。
- 备份：`/var/backups/reach-news/qu-ai-wei-2026-12-14T05-06-20Z`（数据库 + 旧技能目录 tar，root 0600）。
- 旧磁盘目录 `data/skills/lieflat-less-ai-tone` 暂时保留用于回滚，不再被技能表引用。

## 使用

写作者在成稿阶段会看到 `qu-ai-wei` 技能；用户要求「去 AI 味 / 改得自然 / humanize 中文」时由 writer 按技能规则处理。该技能只改表达、保留事实与作者判断，并带敏感信息门检，不会读取连接器凭据或执行脚本。

## 回滚

按备份恢复数据库与旧目录即可回到 `lieflat-less-ai-tone`；不要只改名称而保留新正文，避免出现名称与内容不一致。
