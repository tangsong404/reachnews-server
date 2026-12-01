# 日报连接器图标 API 增量 · 2026-12-01

状态：**2026-12-01 15:57（Asia/Shanghai）已部署生产**，固定发布 `5812a1ba8121c5fa9fd2b0b0ccb8717f308e8315`，目录 `/opt/reach-news/releases/5812a1b`；未修改客户端源码。

## 新字段

日报对象新增 `connectors` 数组，与频道对象的旧 `connectors` 无关；此处专用于**本期日报实际素材来源展示**：

```json
{
  "id": "brf_...",
  "channelId": "chn_...",
  "title": "本期标题",
  "connectors": [
    {
      "id": "skl_...",
      "name": "rednote-research",
      "iconUrl": "/api/v1/collector-skills/skl_.../icon.svg?v=内容哈希",
      "deleted": false
    }
  ]
}
```

- `id`：稳定连接器 Skill ID。按该篇日报 sections 引用的同一 run 素材反查去重，不使用频道当前 collectorSkillIds，频道换源不会改掉旧日报来源。
- `name`：优先采集时素材中记录的连接器名；旧素材没有快照则回退保留的技能/旧连接器名。
- `iconUrl`：可为null。相对URL按API域名解析；已有SVG端点无需Bearer，带CSP sandbox/nosniff及ETag。客户端用图片/SVG渲染，不把SVG拼进HTML。
- `deleted`：连接器是否已删除。删除后仍可显示历史名称与图标，不应仅因deleted=true隐藏历史图标。
- 多来源显示多个对象；无引用素材或来源ID为空时为`[]`，不根据频道当前配置猜来源。若素材中有非空历史ID但身份已被旧版本物理删除，保留该ID、以ID作名称回退、iconUrl=null且deleted=true。
- 旧内置适配器/已被旧版本物理删除且无法恢复图标的来源，iconUrl为null；本次软删除无法重建之前已物理删除的数据。

覆盖端点：

- `GET /api/v1/briefs`
- `GET /api/v1/channels/:id/briefs`
- `GET /api/v1/briefs/:id`
- `GET /api/v1/cursor` 的 `briefs[]` 摘要也携带connectors
- `GET /admin/api/briefs`

现有body/sections/itemIds/分页和权限保持不变；不返回脚本、审批、变量名、密文或凭据。调用者仍只能读有权限的日报。图标端点延续现有公开静态资源边界，不因此开放日报正文或连接器包。

## 删除行为

采集连接器删除改为软删除：保留ID、名称、采集时角色、图标、历史源码与日报引用，停止采集并撤销执行审批/凭据授权；普通列表、选择器和Agent技能索引不再列出，不可重新启用或执行旧cap。删除后历史图标URL继续可读。软删除会在下一权限/工具/素材提交边界拒绝继续，不会立即杀死已启动的Shell，也不能收回已注入的凭证；如需即时停止执行，应使用运行记录中的「终止运行」。

同名已删除连接器当前不可直接重新导入覆盖（skill_name_archived），应使用新名称导入，以免新包复活旧身份或替换旧图标。其他非采集技能仍沿原物理删除行为。已软删连接器不能再修改/清除图标；显式删除图标与删除连接器不是同一操作，活动连接器清除图标仍会使iconUrl=null。

## 本轮验证

全量445/445通过，0失败/取消/跳过；随后补空来源ID回归，日报来源单元与HTTP专项6/6通过。软删除生命周期/凭据/图标定向79/79，独立只读审查未发现明确阻塞。固定release以dsh身份专项15/15通过。删除/历史图标生命周期测试仅用临时数据库，没有软删生产连接器或访问真实凭据/模型。

## 生产发布核对

停服一致性备份 `/var/backups/reach-news/brief-connectors-2026-12-01T07-57-34Z`（root0700、数据库/state0600），原901613d保留。三个服务绝对ExecStart均切换为5812a1b，身份dsh:dsh，WorkingDirectory/DB/模型/主密钥不变。

发布前无活跃运行。users6、原会话10、channels3、runs50、briefs8、items299、skills3、files42、图标1、审批/集中变量/授权各1摘要与备份一致；仅新增skills.deleted_at空列，频道updated_at排除启动检查刷新。没有删除/改写任何真实连接器或历史日报，没有修改凭证。

通过短期mobile维护会话核验公网真实日报：详情、全量列表、频道列表、cursor均200，connectors一致、实际1个来源/1个图标GET200且安全头正常；无Bearer401。临时维护会话用后删除、原会话数恢复。三个服务active/running/NRestarts0，成功切换后error日志无新增。已本地提交部署，未git push。

图标仅保证删除后保留引用，不提供历次图标版本存档：活动连接器换图后旧URL会取新内容并更新ETag，与现有端点行为一致。客户端应正常刷新，不能把?v当永久不可变对象仓库。
