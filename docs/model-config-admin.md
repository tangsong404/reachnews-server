# 模型配置改由后台填写（2026-12-14）

## 变更

模型地址、模型名称、协议和 API Key 现在在**后台「模型」页**填写，不再要求写进 systemd 环境变量。

- 非密钥字段存 `admin_settings`：`modelBaseUrl`、`modelName`、`modelProtocol`。
- API Key 存 `app_settings_secret` 的 `modelApiKey`，AES-256-GCM 加密；页面只显示“已配置”，不回显、不写入审计。
- 保存后**下一次运行**生效；正在进行的模型调用不受影响。
- 后台配置存在时优先使用；后台为空时才回退 `LLM_BASE_URL` / `LLM_API_KEY` / `LLM_MODEL` / `LLM_PROTOCOL`，避免升级瞬间不可用。页面明确显示当前来源。
- 留空 API Key 表示“不修改”。只有地址/模型/协议或 Key 真的变化时才写库；完全相同的保存显示“没有变化”，不写审计。
- 无法用当前 `REACH_CREDENTIAL_KEY` 解密旧 Key 时失败关闭，不会静默覆盖或回退到环境变量。
- 清除后台配置后回退环境变量；清除需要管理员会话。

## 运行时

`src/agent.mjs` 的 `makeModelRuntime(db)` 每轮运行解析一次配置，并把 Key 封闭在该轮的 `streamFn` 内，避免并发运行互相覆盖。频道 agent、采集 agent、写作 agent、写作回退和 Ask 全部走同一入口。`src/model-config.mjs` 负责校验、加密、读取与回退。

## 校验

- 公网地址必须 HTTPS；本机回环允许 HTTP；地址不得含账号密码。
- 模型名 1–200 字符；协议仅 `openai-compatible` / `anthropic`。
- 写入在 SAVEPOINT 内完成，密钥加密失败不会留下半套配置。

## 测试

`test/model-config.test.mjs` 覆盖加密存储、页面不含 Key、后台优先于环境、留空保留 Key、无变化不重写、清除回退、错误主密钥失败关闭及非法输入。
`test/model-config-http.test.mjs` 覆盖真实管理员会话保存/清除、页面不回显 Key、审计不含 Key、未登录拒绝。

## 运维

生产首次部署后，请在后台「模型」页填写有效 API Key 并保存；保存前仍会使用环境变量里的旧 Key。填好后可移除环境变量中的模型密钥，或保留为空以便应急回退。
