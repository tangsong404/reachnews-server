# 运行终止、目录读写与素材闭环修复 · 2026-12-01

状态：开发验证中，正式部署结果在本轮发布后补齐。此前 `837da65` 只验证了登录状态，并没有证明完整新闻采集发布成功。

## 真实问题

- 生产实际登录/搜索/读取笔记成功，但CLI仅输出stdout，采集Agent没有专用写文件工具；Shell白名单又拒绝tee/printf/命令文本，因此`submit_items`找不到文件。目录本身可写不代表模型工具提供了写入能力。
- 原CLI search返回feeds且不保证有正文；不能只把feeds重命名items冒充已读正文。note返回正文位于note.desc，需显式转换为title/url/content及真实来源时间。
- 自动失败重试创建新run时计数归零，形成无限失败链。
- 后台没有终止按钮，跨API/管理员/调度服务也没有持久取消请求协议。

## 新工具契约

采集任务的`/work`允许读写，`/skill`及运行时仍只读。只支持批准的.sh模型入口，不开放任意命令文本。

- `read_file({path:"notes/plan.txt",offset:0,limit:40000})`：工作目录规范相对路径，按UTF-8字节分页读取，工具输出脱敏。
- `write_file({path:"notes/plan.txt",content:"...",overwrite:false})`：创建中间文件/计划，可建子目录；默认不覆盖，显式overwrite仅替换普通文件。写前脱敏；每文件2MiB、总20MiB、目录/文件共300项，原子写暂存也计配额。
- 不接受绝对路径、..、控制字符、符号链接父目录/末级或宿主路径。fd锚定+O_NOFOLLOW、原子发布保证不能借路径绕过沙箱。
- `shell({command:"sh",args:["scripts/query.sh","-command","note",...],outputFile:"note-1.json"})`：宿主将批准脚本真实成功stdout JSON直接保存，不能用模型文本伪造。失败或截断JSON不落盘，文件独占创建，先脱敏。
- `submit_items({path:"note-1.json",format:"rednote-note"})`：只接受真实note成功且desc非空，链接必须是实际小红书HTTPS explore来源。status/search/comment不能作为正文。也继续支持默认items数组格式。
- 同一采集可连续提交多个不同文件，规范化路径去重避免`./`别名重复。提交只接受成功脚本生成或stdout捕获的内容指纹；模型write_file写的中间数据不能作为原始新闻正文提交。

## 正式终止运行

运行记录列表及详情，对queued/collecting/writing显示「终止运行」，带确认框；已结束不提供终止，已发请求显示「正在终止…」，取消历史可筛选。

管理员POST需当前admin会话、独立会话绑定CSRF。queued直接cancelled；活动任务先持久化cancel_requested_at/by/reason，本实例立即abort，其它进程每50ms感知并abort。等待模型请求与Shell进程清理后，才最终标cancelled。保留已有素材/事件/轨迹，禁止后续写作、提交与发布，不自动重试取消。

请求与发布通过同一SQLite写锁序列化：若发布已先完成，终止返回“已结束”；若取消先赢，publishBrief不得产生半成品日报。原40+5分钟stale恢复也识别取消请求，丢失worker不永久占busy；未过期不抢正常跨进程worker。

自动失败最多3次自动重试加初次，后续run继承计数；timer回调重验取消、终态、频道停用/删除及busy，不复活取消任务。

## 写作合同与验收边界

原Writer兜底提示只要求title/summary/body，engine却要求模型返回sections，协议不一致。兜底现在内联启用writer技能主正文（总40k预算、不含附件）、解析实际正文，sections由宿主根据真实items派生，不要求模型重复条目列表；无正文/解析失败不得发布。

真实限定量隔离采集已取得1条真实正文入库，但8分钟验收预算最后不足给Writer、且隔离库漏复制生产writer配置，因此该次没有日报；不能把它写成完整发布成功。后续写作验证只复用已有正文，不重复搜索或请求站点。后续写作独立验收已完成：复制生产两项writer技能与提示词、使用保留的1条真实正文，在新隔离库中返回published，日报正文及sections存在；原证据库不改、无新站点/采集请求。该结果是分段真实闭环证据，不声称最初8分钟单次运行已完成。

新增取消HTTP7项、取消核心含跨进程/失联恢复9项、目录读写9项及真实Pi双正文stdout→写作→发布集成回归均通过；全量与上线结果待最终收集。
