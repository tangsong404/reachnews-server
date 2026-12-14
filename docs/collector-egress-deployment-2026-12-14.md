# X / GitHub 专用出口上线（2026-12-14）

部署版本 `2616be02ab32f613ff05216913c087f5a2ff378f`，固定 release `/opt/reach-news/releases/2616be0`，由 `d0fcc2e` 切换。

## 结果

- 只让 `x-research` 与 `github-research` 经本机 sing-box（`127.0.0.1:17890`）出网；其他连接器保持直连。
- 节点来自用户提供的订阅（32 个 trojan，忽略其中指向 127.0.0.1 的广告 ss 节点）。sing-box 1.14.9，官方 GitHub release 下载并校验 sha256。
- 出口域名白名单：X 7 个域名、GitHub 5 个域名；代理不可用时连接器失败，不回退直连。
- 真实请求验证：`x.com` 经代理 200；X 采集脚本经沙箱+代理取回 1 条真实推文；GitHub README 经代理取回 1 条。
- 直连未受影响：小红书同一时段仍直接取回 1 条；小黑盒直连也已到达来源（本次查询因来源返回空标题触发 `invalid_output`，与 Cookie/网络无关）。

## 结构与安全

- `reach-egress-vpn.service`：`reachvpn` 用户、仅监听 `127.0.0.1:17890`、`ProtectSystem=strict`、`ProtectHome=yes`、`NoNewPrivileges=yes`，配置 `/etc/reach-egress/sing-box.json`（root:reachvpn 0640）。
- 订阅 URL 与节点密码只保存在 root 目录（`/root/reach-egress`，0600），未写入仓库、数据库或日志。
- 宿主代理仅在白名单命中时转发到上游；沙箱仍只看到本地 HTTP 代理，不接触节点凭据。
- 环境配置追加在 `/etc/reach-news/env`：`X_RESEARCH_EGRESS_PROXY`、`GITHUB_RESEARCH_EGRESS_PROXY`，权限保持 600 root:root；修改前备份到 `/root/reach-egress/env.backup-*`。

## 验证与数据

- 全量 651/651；固定 release 专项 38/38（出口分流、沙箱回归、采集 agent、模型配置）。
- 生产切换前后 53 张表逐行摘要一致，integrity/foreign_key_check 正常；未触发采集运行、未写素材、未改频道配置。
- 三服务 active、NRestarts 0；出口服务 active、NRestarts 0；切换后 error 日志无新增。
- 备份：`/var/backups/reach-news/egress-routing-2026-12-14T01-56-17Z`。

## 维护

订阅或节点变化时：更新订阅 → 运行 `/root/reach-egress/build-config.py` → `systemctl restart reach-egress-vpn`。节点全部失效时 X/GitHub 采集会明确报网络错误，不会绕过代理。

注意：模型网关 Key 仍需管理员在后台「模型」页填写；在当前环境 Key 返回 401 之前，即使出口修好，采集运行仍会在模型调用阶段失败。
