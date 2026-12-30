# 模型自定义请求头上线（2026-12-30）

部署版本 `0651995fbd6d8759ba4a1cdd2ebc274edd4dd207`，固定 release `/opt/reach-news/releases/0651995`，由上一版 `3b66cba` 切换（14:43 CST）；旧 release 保留用于回滚。master 已推送。

## 变更

- 后台「模型」页新增「自定义请求头」多行文本框，每行一个 `Header-Name: value`，支持一个或多个；留空保存不修改已有请求头，填写新内容会整体替换，提供「清除自定义请求头」按钮（`POST /admin/model/headers/clear`）。
- 请求头值按名称逐条 AES-256-GCM 加密存入 `app_settings_secret` 的 `modelHeader:<名称>`；页面与审计只显示请求头名称，不回显值，无变化不重写，无法解密时失败关闭。
- 校验合法 HTTP header 名称、长度、数量（最多 30 个），拒绝重复名称、空值、CR/LF/NUL 以及 `Host` / `Content-Length` / `Connection` / `Transfer-Encoding` 等传输控制头。
- `makeModelRuntime` 通过 `options.headers` 将自定义请求头注入 pi-ai 的 `streamSimple` / `streamAnthropic`；`chatOnce` 手动 `fetch` 也会合并自定义请求头（同名默认头按 HTTP 大小写不敏感语义覆盖）。频道、采集、写作、写作回退与 Ask 全部生效。
- 环境变量回退模式不读取自定义请求头；后台「模型」页当前配置值未修改。

## 验证

- 主工作区以 `dsh` 用户运行全量测试 **663/663 通过**。
- 固定 release 专项 **13/13 通过**：模型配置解析/加密/页面回显/清除，HTTP 后台保存/清除/审计，以及自定义请求头实际到达 pi-ai agent 与 `chatOnce` 请求。
- 生产切换前 active runs=0、active ask executions=0；停服后通过 `VACUUM INTO` 备份；切换前后 **54 张业务表逐行摘要一致**，`PRAGMA integrity_check` 为 `ok`，`PRAGMA foreign_key_check` 无异常。
- 三服务 `active`、`NRestarts=0`，切换日志无 error；本地 `5100/5101 /health` 通过，公网 `https://reachapi.niuma.art/health` 正常，`https://reachnews.niuma.art/admin/login` 返回 200。
- 生产既有模型配置（`modelBaseUrl` / `modelName` / `modelProtocol` / `modelApiKey`）保持原值，未新增 `modelHeader:` 行；未触发真实模型调用、采集或 Ask 运行。

备份：`/var/backups/reach-news/model-headers-2026-12-30T06-43-26Z`（root 0700；`database.sqlite` / `state.json` 0600；旧 `login-hotfix.conf` 保留）。

## 后续操作

管理员可打开 <https://reachnews.niuma.art/admin/providers>，在「模型」页的「自定义请求头」填写，每行一个 `Header-Name: value`，保存后下一次运行生效。当前生产尚未配置自定义请求头；留空保存不会清除已有请求头，要清空请使用「清除自定义请求头」按钮。
