# PHP Chat API 接口文档

所有接口返回 JSON，UTF-8 编码。登录态基于 PHP Session（Cookie `PHPCHATSESS`）。

- 伪静态开启时：`/api/{module}/{action}`
- 伪静态关闭时：`/index.php?api={module}/{action}`（两种形式始终同时可用）

## 统一响应格式

```json
// 成功
{ "ok": 1, ...业务数据 }
// 失败
{ "ok": 0, "msg": "错误描述", "code": "可选错误码" }
```

状态码：`200` 成功；`400` 参数/业务错误；`401` 未登录；`403` 无权限或**账号被封禁**（`code: "banned"`，前端收到后立即退出登录）；`404` 资源不存在；`500` 服务器错误。

---

## auth — 认证

| 动作 | 方法 | 参数 | 返回 |
| --- | --- | --- | --- |
| `/api/auth/register` | POST | `userid`(3-30位唯一登录名) `username`(展示名可重复) `email` `password`(≥6位) | `id` |
| `/api/auth/login` | POST | `account`(userid 或邮箱) `password` | `user`{id,userid,username,email,role,avatar,bio}；被封禁返回 403 `code:"banned"` |
| `/api/auth/logout` | POST | - | - |
| `/api/auth/me` | GET | - | `user`（未登录为 `null`） |

## users — 用户

| 动作 | 方法 | 参数 | 返回 |
| --- | --- | --- | --- |
| `/api/users/search` | GET | `q` 按 userid/username/email 模糊搜索 | `items[]`{...,is_friend,pending_sent} |
| `/api/users/get` | GET | `id` | `user` 基础信息 |
| `/api/users/postcard` | GET | `id` | `user` 明信片数据（含 is_self/is_friend/pending_sent） |
| `/api/users/profile` | POST | `username` `bio`(≤300字) `avatar` | 修改自己的明信片资料 |

## friends — 好友

| 动作 | 方法 | 参数 | 返回 |
| --- | --- | --- | --- |
| `/api/friends/list` | GET | - | `items[]` 含 `is_pinned/is_muted/is_blocked` |
| `/api/friends/requests` | GET | - | `received[]` 收到的待处理邀请 + `sent[]` 我发出的邀请及状态 |
| `/api/friends/request` | POST | `to_user_id` `message`(可选验证消息) | `request_id` |
| `/api/friends/accept` | POST | `id` 邀请ID | 双向写入好友关系 |
| `/api/friends/reject` | POST | `id` | - |
| `/api/friends/settings` | POST | `friend_id` + 可选 `is_pinned/is_muted/is_blocked`(0/1) | 更新会话设置；**拉黑后对方无法再发来新消息** |
| `/api/friends/remove` | POST | `friend_id` | 删除好友（双向） |

## messages — 消息（单聊 + 群聊统一）

| 动作 | 方法 | 参数 | 返回 |
| --- | --- | --- | --- |
| `/api/messages/list` | GET | `scope`(private/group) `peer_id` `after`(上次最大消息id，增量拉取) | `items[]`{id,scope,sender_id,sender_name,sender_avatar,receiver_id,group_id,content,mine,created_at} |
| `/api/messages/send` | POST | `scope` `peer_id` `content`(≤2000字) | `message` 完整消息；拉黑/非好友/非群成员时拒绝 |
| `/api/messages/read` | POST | `scope` `peer_id` | 标记已读（群聊推进 `last_read_id`），返回 `badges` |
| `/api/messages/conversations` | GET | - | `items[]` 会话列表（置顶优先）：`{type,id,name,avatar,userid,is_pinned,is_muted,is_blocked,unread,last{content,created_at,mine,sender_name}}` + `badges` + `ver` |
| `/api/messages/sync` | GET | 可选 `scope` `peer_id` `after` | **前端每 2 秒轮询**：`badges{unread_total,unread_all,requests}` + `ver`（会话指纹，变化时前端刷新会话列表）+ 打开会话时的增量 `messages[]` |

> **消息队列扩展点**：消息表自增 `id` + `after` 增量参数即增量拉取协议；接入 MQ/推送时只需把 `sync` 的轮询替换为长连接推送，数据结构无需变化。群聊未读基于 `group_members.last_read_id`。`is_deleted` 支持审核软删除。

> **系统消息约定**：`content` 以 `sys:` 开头为系统提示（如「xx 加入了群聊」），前端渲染为居中灰条，审核页显示为 `[系统]`。

## groups — 群聊

| 动作 | 方法 | 参数 | 返回 |
| --- | --- | --- | --- |
| `/api/groups/list` | GET | - | 我加入的群 `items[]`{id,name,avatar,description,role,member_count} |
| `/api/groups/create` | POST | `name` `description` `avatar` | `id`（创建者为群主） |
| `/api/groups/get` | GET | `id` | `group`{...,my_role} + `members[]`{id,userid,username,avatar,role}（需在群内） |
| `/api/groups/postcard` | GET | `id` | 群明信片（公开）：name/avatar/description/owner_name/member_count/is_member |
| `/api/groups/settings` | POST | `id` `name` `description` `avatar` | 群主/群管理员修改群设置 |
| `/api/groups/member_settings` | POST | `id` `is_pinned` `is_muted` | 本人会话设置 |
| `/api/groups/add_member` | POST | `id` `user_id` | 群主/群管理员邀请（自动发系统消息） |
| `/api/groups/remove_member` | POST | `id` `user_id` | 群主/群管理员移出（不能移除群主） |
| `/api/groups/role` | POST | `id` `user_id` `role`(admin/member) | 仅群主可设置成员身份 |
| `/api/groups/leave` | POST | `id` | 退出群聊（群主不可退出） |
| `/api/groups/join` | POST | `id` | 明信片页申请加入（直接进群 + 系统消息） |

## admin — 管理员（需 role=admin）

| 动作 | 方法 | 参数 | 返回 |
| --- | --- | --- | --- |
| `/api/admin/users` | GET | `q`(可选搜索) | `items[]` 全部用户 |
| `/api/admin/user_save` | POST | `id` `username` `email` `password`(留空不改) `role`(admin/user) `is_banned`(0/1) | 编辑用户；**封禁即时生效**（用户下次请求即被踢出）；不可封禁/降级自己 |
| `/api/admin/messages` | GET | `scope`(all/private/group) `q` `page` | 消息审核分页列表 `items[]`{...,sender_name,target,is_deleted} + `total/pages` |
| `/api/admin/message_delete` | POST | `id` | 软删除（用户端不再展示） |
| `/api/admin/message_restore` | POST | `id` | 恢复 |
| `/api/admin/settings` | GET/POST | POST: `site_name` `site_icon` `rewrite_enabled`(0/1) | 读取/保存系统设置 |

## upload — 上传

| 动作 | 方法 | 参数 | 返回 |
| --- | --- | --- | --- |
| `/api/upload` | POST (multipart) | `file`(≤2MB) `dir`(avatars/groups/site) | `url`（如 `/uploads/avatars/xxx.png`）；仅 png/jpg/jpeg/gif/webp，校验文件头，拒绝 SVG |

## settings — 站点设置（公开）

`GET /api/site` 返回 `{site_name, site_icon, rewrite_enabled}`。同时页面渲染时已通过 `window.SITE` 注入，前端据 `rewrite` 生成 `/path` 或 `?p=path` 链接。

---

## 小红点角标逻辑

- **消息（💬）**：所有单聊未读（`is_read=0`）+ 群聊未读（`id > last_read_id`）之和；免打扰会话计入 `unread_all` 但不计入 `unread_total`。
- **通讯录（👥）**：待处理的收到好友邀请数。
- 每 2 秒由 `/api/messages/sync` 刷新；`ver` 会话指纹变化时自动重拉会话列表。
