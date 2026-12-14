# 按连接器分流采集出口（X / GitHub）

2026-12-14 增加。目标：只让被网络阻挡或需要干净出口的连接器走专用代理，其他连接器保持直连。

## 结构

- 服务器本机运行 mihomo（Clash Meta 内核），仅监听 `127.0.0.1:17890`（mixed：HTTP CONNECT + SOCKS5），systemd 单元 `reach-egress-mihomo.service`，以 `reachvpn` 用户运行，配置在 `/etc/reach-egress/mihomo.yaml`（root:reachvpn 0640）。
- 当前为 29 个节点（VLESS Reality / Hysteria2，全部 443），由 `auto` url-test 组自动选择可用节点。
- 旧 sing-box 配置与服务保留但已停止/禁用，仅作回退。
- 采集侧仍经过原有沙箱代理；宿主代理在 `src/collector-egress.mjs` 中按连接器选择是否转发到上游。

## 分流规则

| 连接器 | 环境变量 | 允许域名 |
|---|---|---|
| x-research | `X_RESEARCH_EGRESS_PROXY` | x.com、twitter.com、api.x.com、api.twitter.com、abs.twimg.com、pbs.twimg.com、video.twimg.com |
| github-research | `GITHUB_RESEARCH_EGRESS_PROXY` | api.github.com、github.com、raw.githubusercontent.com、codeload.github.com、objects.githubusercontent.com |

- 未设置环境变量时该连接器直连；设置后只走上游且只允许白名单域名，代理不可用即失败，**不回退直连**。
- 其他连接器即使配置存在也不受影响。
- 白名单按域名后缀匹配（`x.com` 允许 `api.x.com`，不允许 `evilx.com`）。
- 上游地址可带 `user:pass`，宿主转成 `Proxy-Authorization`；凭据不进入沙箱、不写入连接器包。

## 运维

```sh
systemctl status reach-egress-mihomo.service
journalctl -u reach-egress-mihomo.service -n 50
# 校验出口
curl --socks5-hostname 127.0.0.1:17890 -I https://x.com/
```

节点更新：服务商重新生成配置后，替换 `/etc/reach-egress/mihomo.yaml` 并重启 `reach-egress-mihomo`。节点密码只保存在该 root:reachvpn 0640 文件，不入库、不进仓库。旧订阅 token 已从服务器删除。

## 验证

- 真实请求：`x.com` 与 `api.github.com` 经代理均 200；X 与 GitHub 采集脚本经沙箱+上游各取回 1 条真实内容（2026-12-14 晚复核）。
- 单元测试：`test/collector-egress-routes.test.mjs` 覆盖未配置直连、其他连接器不受影响、后缀白名单、CONNECT 只转发一次、非白名单目标在建立隧道前拒绝。
- 回归：`test/collector-sandbox-regression.test.mjs` 继续覆盖直连出口的流量预算与测试目标豁免。

## 注意

- 这是代理出口，不是整机 VPN；不影响主机其他流量。
- 节点可用性依赖服务商；若全部节点失效，X/GitHub 连接器会失败并报告网络错误，不会悄悄改走直连。
- 仅用于该部署的采集；不要把 17890 暴露到公网。
