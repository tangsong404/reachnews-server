# 模型配置改由后台填写（2026-12-14）

## 变更

模型地址、模型名称、协议和 API Key 现在在**后台「模型」页**填写，不再要求写进 systemd 环境变量。

- 非密钥字段存 `admin_settings`：`modelBaseUrl`、`modelName`、`modelProtocol`。
- API Key 存 `app_settings_secret` 的 `modelApiKey`，AES-256-GCM 加密；页面只显示“已配置”，不回显、不写入审计。
- 自定义请求头在「模型」页的“自定义请求头”文本框填写，每行一个 `Header-Name: value`，可添加多个。请求头值按名称逐条加密存 `app_settings_secret` 的 `modelHeader:<名称>`；页面与审计只显示请求头名称，不回显值。
- 保存后**下一次运行**生效；正在进行的模型调用不受影响。
- 后台配置存在时优先使用；后台为空时才回退 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` / `LLM_PROTOCOL`，避免升级瞬间不可用。页面明确显示当前来源。环境变量回退模式没有自定义请求头。
- 留空 API Key 或“自定义请求头”表示“不修改”。填写新的请求头内容会整体替换现有自定义请求头；页面提供“清除自定义请求头”按钮（`POST /admin/model/headers/clear`）只清除请求头并保留 Key/地址/模型。只有地址/模型/协议、Key 或请求头真的变化时才写库；完全相同的保存显示“没有变化”，不写审计。
- 无法用当前 `REACH_CREDENTIAL_KEY` 解密旧 Key 或旧请求头时失败关闭，不会静默覆盖或回退到环境变量。
- 清除后台配置后回退环境变量（同时清除模型 Key 与自定义请求头）；清除需要管理员会话。

## 运行时

`src/agent.mjs` 的 `makeModelRuntime(db)` 每轮运行解析一次配置，并把 Key 与自定义请求头封闭在该轮的 `streamFn` 内，避免并发运行互相覆盖。频道 agent、采集 agent、写作 agent、写作回退和 Ask 全部走同一入口；pi-ai 的 `streamSimple` / `streamAnthropic` 通过 `options.headers` 注入，写作回退的 `chatOnce` 手动 `fetch` 也会合并自定义请求头（同名默认头按 HTTP 大小写不敏感语义被覆盖）。`src/model-config.mjs` 负责校验、加密、读取与回退。

## 校验

- 公网地址必须 HTTPS；本机回环允许 HTTP；地址不得含账号密码。
- 模型名 1–200 字符；协议仅 `openai-compatible` / `anthropic`。
- 自定义请求头最多 30 个；名称必须是合法 HTTP token（最长 120），值不能为空、最长 8192 且不能包含 CR/LF/NUL；同名（忽略大小写）会被拒绝。`Host`、`Content-Length`、`Connection`、`Transfer-Encoding` 等传输控制头不允许设置；其余如 `X-Tenant`、`X-Api-Version` 等可用。
- 写入在 SAVEPOINT 内完成，密钥或请求头加密失败不会留下半套配置。

## 测试

`test/model-config.test.mjs` 覆盖加密存储、页面不含 Key/请求头值、请求头解析与多条保存、留空保留、整体替换、单独清除请求头、清除全部、后台优先于环境、无变化不重写、错误主密钥/损坏密文失败关闭及非法输入。
`test/model-config-http.test.mjs` 覆盖真实管理员会话保存/清除、自定义请求头页面只显示名称、清除请求头路由、审计不含 Key 或请求头值、未登录拒绝及非法请求头报错。
`test/model-headers-runtime.test.mjs` 覆盖自定义请求头实际到达 pi-ai agent 请求及 `chatOnce` 写作回退请求。

## 运维

生产首次部署后，请在后台「模型」页填写有效 API Key 并保存；保存前仍会使用环境变量里的旧 Key。填好后可移除环境变量中的模型密钥，或保留为空以便应急回退。
