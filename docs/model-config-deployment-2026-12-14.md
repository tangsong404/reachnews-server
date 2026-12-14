# 模型配置改为后台填写并上线（2026-12-14）

部署版本 d0fcc2e5f246464b2ea0ae8929821b0f68a74495，固定 release `/opt/reach-news/releases/d0fcc2e`，由上一版 `aa13804` 切换。

## 变更

- 后台「模型」页新增可编辑表单：基础地址、模型名称、协议、API Key。保存后下一次运行生效。
- API Key 加密存入 `app_settings_secret`（`modelApiKey`），页面与审计都不回显；留空表示不修改。
- 后台配置优先；后台为空时才回退 systemd 环境变量，页面明确显示来源，并可在后台清除回退。
- 频道、采集、写作、写作回退与 Ask 全部改为每轮解析一次后台配置，Key 封闭在该轮 `streamFn`，并发运行不互相覆盖。
- 地址必须 HTTPS（本机回环除外）、不得含账号密码；协议仅 openai-compatible / anthropic。
- 相同配置保存返回“没有变化”且不写审计；错误主密钥失败关闭，不覆盖旧 Key。

## 验证

- 全量 648/648 通过（临时 SQLite、本地 mock，无真实模型）。
- 固定 release 专项 48/48：后台保存/清除、加密与页面不回显、审计不含 Key、环境回退、写作回退、Ask HTTP、admin 页面。
- 生产切换前后 53 张表逐行摘要一致，integrity/foreign_key_check 正常；未写入任何模型配置行，未触发模型或采集。
- 线上 `/admin/providers` 返回 200，表单、密码框、来源标识齐全，页面无 Key；设置页显示模型来源；三服务 active、NRestarts 0、切换后 error 日志无新增。

备份：`/var/backups/reach-news/model-config-2026-12-14T01-30-25Z`（root 0700，数据库/state 0600，旧 drop-in 保留）。

## 后续操作

请管理员打开 <https://reachnews.niuma.art/admin/providers>，填写有效的模型基础地址、模型名称与 API Key 并保存。保存前仍使用环境变量中的旧 Key；保存后如需彻底停止系统注入，再从服务环境移除 `LLM_*`，后台配置不受影响。

当前已知问题：旧环境变量中的网关 Key 返回 401（magpie gateway key disabled），在后台填写新 Key 前采集仍会失败；这不是来源 Cookie 的问题。
