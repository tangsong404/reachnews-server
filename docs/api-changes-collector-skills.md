# 本次 API 变更：内置连接器改为采集 Skill

接口变更日期：2026-11-27；**2026-11-28 已部署生产，发布版本19065c4**（含登录热修复）。独立验收101/101通过，合并版回归339/339通过。这是频道采集配置的破坏性变更，非账号/邮箱接口变更。

## 1. 新增目录端点

```http
GET /api/v1/collector-skills
Authorization: Bearer <token>
```

响应：

```json
{
  "items": [{
    "id": "skl_…",
    "name": "user-collector",
    "description": "用户上传的采集方法",
    "version": "完整包内容的 sha256",
    "available": true,
    "reason": null,
    "message": "可用"
  }],
  "nextCursor": null
}
```

支持既有 cursor/limit 分页。只列启用、collector角色、版本批准有效的 Skill。不含脚本、正文、凭据键/值或磁盘路径。没有 Skill 时正常返回空 items，不能假定有默认来源。

## 2. 频道写字段改为 collectorSkillIds

适用于 POST/PATCH `/api/v1/channels`，以及 Follow 的来源选择；fork 默认继承父频道的新 Skill 绑定。

```json
{
  "name": "技术观察",
  "prompt": "关注工程实践",
  "collectorSkillIds": ["skl_…"],
  "enabled": true,
  "schedule": {"mon":["08:00"]}
}
```

- `collectorSkillIds` 是 Skill 稳定 ID 数组，不是名字或旧 connector UUID。
- 启用频道至少有一个可用 Skill。服务端去重，并逐个校验资格。
- `enabled:false` 可以保存空绑定草稿；没有真实来源时先保持暂停。
- 更新有效绑定**不会自动恢复原暂停频道**，前端需由用户明确提交 `enabled:true`。
- 不要把 GET 频道对象原样回传：`connectorIds` / `connectors` 是历史只读字段。

错误形状仍为 `{error:{code,message}}`：

| 状态 | code | 含义 |
|---|---|---|
| 400 | `collector_migration_required` | 提交了旧 connectorIds，请改用 collectorSkillIds |
| 400 | `collector_skill_required` | 启用/运行时没有采集 Skill |
| 400 | `invalid_collector_skill` | ID 不存在、停用、角色不符或当前版本未批准 |
| 409 | `busy` | 活跃运行期间仍不能编辑/重复入队 |

## 3. 频道 DTO 新字段

```json
{
  "collectorSkillIds": ["skl_…"],
  "collectorSkills": [{"id":"skl_…","name":"user-collector","description":"…","version":"…","available":true,"reason":null,"message":"可用"}],
  "collectionStatus": {"available":true,"pausedReason":null},
  "connectorIds": [],
  "connectors": []
}
```

`collectorSkills` 展开选择，即使技能失效/被删也返回不可用标记，而不是把配置静默丢掉。`collectionStatus.available` 是采集配置可用性，不等于频道 enabled；频道可以有可用 Skill 但仍手动暂停。

常见 pausedReason：`collector_skill_required`、`invalid_collector_skill`。客户端应显示“需绑定已批准采集 Skill”或相应中文 message，不使用它判断历史日报是否可读。

## 4. 旧端点退场

- `GET /api/v1/connectors` 保留分页形状，但固定返回 `{items:[],nextCursor:null}`。
- 旧管理员 connector mutation API 返回 `410 collectors_removed`。
- 旧后台连接器页面重定向到技能页，来源由上传 Skill 管理。
- 不会把旧 connectorId 自动映射为 Skill，不生成迁移 Skill 包。

## 5. 切换与历史

首次部署切换会暂停尚未绑定 Skill 的旧频道，保留名称、提示词、时间表、订阅和旧 connector 引用。用户上传并获批 Skill、绑定后再手动启用。

已发布日报、body、sections、itemIds、原始素材文件不变。新素材 metadata 增加：

```json
{"collectorSkill":{"id":"skl_…","name":"user-collector","version":"内容哈希"}}
```

sections 仍保留可读数组/条目/itemIds 与既有 connectorId 来源键；新来源键可以是 Skill ID。历史来源名不因 Skill 后续变更而改变。

## 6. 前端最小改动

1. 用 `/collector-skills` 替代 `/connectors` 获取可选来源。
2. 新建/编辑提交 `collectorSkillIds`，不再提交 `connectorIds`。
3. 展示 Skill 名称和不可用/暂停原因。
4. 没有可用 Skill 时允许保存停用草稿，不展示“已能定时产出”的成功状态。
5. 日报与原文阅读、订阅、账号、邮箱接口沿用既有契约。
