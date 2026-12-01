# 同一运行重复派发写作修复 · 2026-12-01

**2026-12-01 15:11（Asia/Shanghai）已部署生产**，代码 `901613d4389c9773ca86e9156dc849f7f02403f8`，固定发布 `/opt/reach-news/releases/901613d`；三服务保持dsh:dsh、原WorkingDirectory/数据库/模型配置，旧6e15509保留回滚。

## 已核实的生产原因

最近一次运行run_5b9db729-55f6-45c6-abfa-248a92b3f627实际成功派发两次Writer：14:44:27–14:47:02、14:47:20–14:49:32（Asia/Shanghai）。第一稿12段成功，第二稿13段也成功，最后只发布1篇日报、素材11条。不是UI重复记录，也不是第一次写作失败自动重试。

主Agent只收到标题/摘要/段数，误以为没有拿到完整成稿而再次派发；后端虽已保存第一稿，却没有复用保护，第二次重新执行并覆盖第一稿。额外用时约132秒。

## 修复契约

- 同一次run的默认dispatch_writer复用成功完整稿；即便instructions不同，只读取/再要正文也不重新执行。
- 进行中的写作Promise先保存，并发调用等待同一Promise，不启动第二个Writer。执行期间收到的rewrite也仅复用当前执行，不排队启动后续改稿；等待完成后才能明确发起下一次修订。
- 反馈包含完整body、bodyStored=true、readyToPublish=true、nextAction=publish_brief、reused与revision，明确告知成稿已保存，publish_brief自动使用它。
- 真正要改稿必须显式rewrite=true且有具体revisionReason，并已有成功稿；默认不重写，发布后不可重新改稿。
- 改稿失败保留原稿，不当作新稿成功；在未明确复核原稿前阻止发布。再次默认dispatch_writer可明确复核旧稿并返回reused=true。取消后不得复用缓存继续发布。
- 成功/复用的工具调用各自留记录，但只有真正执行才创建Writer子轨迹。工具记录注明复用，避免把多次调用误认为多次模型写作。

## 验收

原Writer取消、父级流中断后复用、真实采集等回归保留。新增默认同批/后续重复、不同instructions复用、显式修订、缺/空原因、无稿修订、发布后修订拒绝、修订失败复核/拒绝发布等Pi真实工具回归16/16通过；另有Promise并发与失败缓存单测。

测试使用隔离临时数据库、本地mock模型和真实脚本，不再请求生产新闻或生成测试日报。全量434/434通过（随后仅新增首次失败可再试的单测，单元3/3通过），固定release专项19/19通过，0失败/取消/跳过；独立只读审查未发现明确阻塞。

## 发布结果

停服一致性备份 `/var/backups/reach-news/writer-reuse-2026-12-01T07-11-55Z`（root0700，DB/state0600），保存原三个服务drop-in。切换前无活跃运行，未取消或重跑任何用户任务。

部署前后users6、原会话10、channels3、runs50、briefs8、items299、skills3、files42、图标1、审批/集中变量/授权各1摘要一致；原成功日报未改写，密码/密文/主密钥未改动。三服务active/running、NRestarts0，成功切换后error日志无条目；公网health/运行列表200、取消与CSRF约束正常，临时维护会话已删除。

本次没有再发起新闻采集或真实付费Writer请求，复用次数和Writer请求数量来自隔离真实Pi工具链回归。缓存是同一次运行的内存缓存，不宣称跨进程重启exactly-once。主体代码本地提交并部署，未git push。
