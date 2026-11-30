# 本次 API 增量：公开频道创建者信息

日期：2026-11-30。**已部署生产，固定发布版本 bdcf9e3。** 独立“环境变量”编辑区的未部署改动已按用户要求取消；原已上线连接器凭据能力不变。

## 新字段 creator

频道 DTO 新增只读字段 `creator: {id,name,avatarUrl} | null`。

```json
{
  "id": "chn_…",
  "name": "公开频道",
  "published": true,
  "owner": "subscriber",
  "creator": {
    "id": "usr_…",
    "name": "创建者昵称",
    "avatarUrl": "/api/v1/users/usr_…/avatar"
  }
}
```

适用：

- GET `/api/v1/channels?discover=1` 发现列表
- GET `/api/v1/channels` 自有/订阅频道列表
- GET `/api/v1/channels/:id` 可见频道详情
- 所有通过统一频道DTO返回的创建/修改/fork等响应
- GET `/api/v1/cursor` 的 `channels[]` 同步摘要
- 管理端频道DTO同样带此字段

## 范围与隐私

- **仅 `published:true` 的频道**返回创建者资料；非公开频道即使是本人查看，也统一 `creator:null`。
- 创建者账号已删除或记录不存在时返回 `null`，不借此恢复/暴露已删除账号身份。
- 无头像时 `avatarUrl:null`。头像地址相对API origin，读取失败时客户端用默认头像。
- 只返回 `id`、`name`、`avatarUrl`；不返回邮箱、档位、密码哈希、token、头像磁盘路径或其他个人资料。
- 昵称与头像是查询时的当前资料，不是创建时快照。改名/换头像不改变归属。
- `owner` 保持既有“当前查看者与频道的关系”含义，不改为对象，也不与 `creator` 混用。
- 仅公开信息展示，不放宽接口鉴权、私人频道可见性、订阅或写权限；公开频道详情仍受现有可见规则约束。

## 前端接入

可在公开频道卡片/详情展示“创建者昵称 + 头像”；`creator:null`时隐藏该区域。不要将creator对象原样回传到POST/PATCH请求。

同步摘要仅在频道updated_at超过since时返回该频道；创建者改名/换头像不保证单独产生频道增量事件，需要重新获取列表/详情刷新资料。取消公开后新响应不再透露创建者，客户端应替换旧对象并隐藏旧署名；服务端不能撤回此前已被查看者保存的公开资料。
