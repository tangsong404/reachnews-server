# 仅 Shell 采集入口发布 · 2026-12-01

已于 2026-12-01 12:46（Asia/Shanghai）部署代码 `8f5340422da06205e57ef165c2187f955cbb9a4c`，固定发布 `/opt/reach-news/releases/8f53404`。三个服务的 login-hotfix.conf 绝对 ExecStart 均已切换；保持 dsh:dsh、原 WorkingDirectory/DB/模型/主密钥不变，旧发布 3990a2c 保留可回滚。

## 范围

- 采集审批、模型工具和沙箱统一只支持包内已批准的 `scripts/**/*.sh` 入口，工具命令为 `sh`；不再挂载 Python/Node/Go 运行时。
- Shell/curl 与有限文本工具保留；受控网络、凭据注入/脱敏、资源/超时/取消限制不放松。
- 修复代理桥后台启动与立即 curl 的竞态；有界等待监听就绪，失败关闭。
- 旧语言审批失败关闭，不自动转换或批准脚本、不恢复暂停频道；已有专用和集中凭据不迁移、不覆盖。

## 发布前后证据

- 开发全量 378/378，0失败/取消/跳过；真实沙箱专项22/22通过，临时沙箱公开 HTTPS 请求200、证书校验0。
- 固定release、dsh身份、临时数据库专项61/61通过（含真实Shell隔离、Pi工具链、凭据脱敏、HTTP与审批页）。
- 发布前无queued/collecting/writing任务；有1个采集角色Skill、0条审批，未让已有生效审批突然失效。
- 停服一致性备份 `/var/backups/reach-news/shell-only-2026-12-01T04-46-39Z`，root:root0700；database.sqlite/state.json0600，保存原三个服务drop-in。没有读取或输出凭证明文。
- users6、原admin_sessions10、channels2、runs8、briefs7、items288、skills3、skill_files27、icons1，以及专用凭据/审批/集中变量/授权的摘要与备份一致（频道updated_at排除启动检查刷新）。集中变量1条、授权0条，密文摘要不变。
- 三服务active/running，NRestarts0；成功切换后error级日志无条目；公网health200、连接器与环境变量管理员页200，匿名连接器访问302，无CSRF环境写入403。
- 实际检查生产唯一采集连接器详情，有1个脚本审批选项且为.sh，无其他语言选项。没有代用户批准该入口；仍需管理员审查批准并按需授权变量。
- 管理员页验收使用两分钟有效临时维护会话，用完已删除，原会话数量恢复；未创建测试用户/连接器/变量，未改密码或主密钥。
- 代码已本地提交并部署，未执行git push。

使用契约见 [采集执行说明](<collector-skill-execution.md>) 与 [环境变量说明](<environment-variables.md>)。

## 回滚

恢复备份的三个drop-in或将绝对ExecStart切回3990a2c，daemon-reload后重启并验收；不要回退覆盖上线后数据库新写入。回滚旧代码也会恢复旧入口协议，应明确评估授权兼容和风险。依赖仍链接主工作区node_modules，不是完全独立依赖制品。
