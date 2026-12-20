# IM Chat 接口文档

> v1.5（P0.5）变更：邮件通道（admin/settings 新增 mail.* 全部配置；admin/mail/test 测试发信、
> admin/mail/logs 发送日志、admin/chatserver/test 连通测试）；邮箱验证接入账号流程——
> 注册（auth/register 返回 verify_required + auth/register/verify 激活 + auth/register/resend 重发，
> 未激活账号按 register.unverified_policy 门控登录/发消息）、改密（account/password/email-code +
> account/password 带 email_code）、找回密码邮件重置转正（recover/password/request + confirm，
> recover/status.email_reset；Beta 直接改密式在 email_reset=1 时关闭）；离线消息邮件提醒
> （mail.offline.*，聚合窗口 + 脱敏摘要 + shutdown 异步发送）；安装向导两步（install.php 新增
> init_site，test_db 支持 prefix）；实时推送 token 接口返回 backend/ws_url（chatserver 后端）。
> 存量部署升级见文末「升级迁移」。
>
> v1.4（P0）变更：删除好友（DELETE friends/{id}，后台开关 friends.allow_delete）；自助修改密码
> （POST account/password，成功后 pwd_version+1 使全端旧会话失效）；消息撤回/删除（messages/recall、
> messages/delete、group_messages/recall、group_messages/delete，撤回窗口 msg.recall_window 可配，
> 超时删除仅删自己侧）；消息增量同步（GET messages / group_messages 新增 since 参数，返回 updated
> 状态变化与 sync_time 服务器时钟游标）；消息附件（POST upload/message 上传、GET files/download?id=
> 下载/预览/缩略图（全鉴权），消息带 msg_type/attachment_id 与附件元数据）；自助注册（GET
> auth/register/mode、POST auth/register，三模式 + 邀请码）；找回密码（GET recover/status、POST
> recover/password，Beta 默认关闭）；实时推送（GET realtime/token 一次性令牌 + tools/ws_server.php
> 长连接）；管理端新增 admin/invite_codes（邀请码管理）与 admin/logs（操作日志），admin/settings
> 扩展 P0 全部配置项（范围校验 + 开启找回需 confirm=1）。存量部署升级见文末「升级迁移」。
>
> v1.3 变更：URL 伪静态（页面 /login /friends /admin /chat/{id}，接口 /api/{资源路径}，系统设置可开关，
> 两种形式服务端始终可用）；红点角标（badges）；好友/群会话设置（置顶/免打扰/拉黑）；
> 个人资料与用户/群明信片（users/profile、users/postcard、groups/postcard，用户可自设简介）；
> 群设置新增群简介；管理员消息审核（admin/messages 列表与软删/恢复）。
> 存量部署升级见文末「升级迁移」。此外本次为架构回退：前端恢复 v1.2 界面（旧版 Material You 风格），
> 新功能全部叠加在旧版 UI 上实现。
>
> v1.2 变更：新增群聊（groups / group_messages / 群设置 / 群成员管理）、系统设置（站点名称 / Logo / 浏览器图标）、
> 图片上传接口（upload/branding）、会话列表合并群聊（type 字段）、消息增加 sender_avatar（气泡头像）；
> 管理后台新增群聊管理与系统设置接口。存量部署升级见文末「升级迁移」。
>
> v1.1 变更：用户ID（userid，登录名，全局唯一不可重复）与用户名（username，公开展示名，可重复）分离。
> 登录凭据 = userid 或邮箱；展示名不参与登录；管理后台新增编辑用户接口（PUT admin/users/{id}）。

- 统一入口（两种形式服务端 始终同时可用，系统设置 `rewrite_enabled` 只决定前端生成哪一种）：
  - 伪静态：`/api/{资源路径}`（如 `/api/auth/login`，需 Apache mod_rewrite + `.htaccess`，
    PHP 内置服务器用 router.php 模拟）
  - 参数式：`api.php?route=<资源路径>`（如 `api.php?route=auth/login`，始终可用）
- 页面路由同样两种形式：伪静态 `/login` `/friends` `/admin` `/chat/{id}`；参数式 `index.php?page=...` `?chat=...`
- 请求体：JSON（POST/PUT/DELETE）；查询参数跟在 URL 后；文件上传用 `multipart/form-data`（upload/branding）
- 认证：Cookie Session（登录后浏览器自动携带；前端 `fetch` 使用 `credentials: 'same-origin'`）
- 响应结构：

```json
{"code": 0, "message": "ok", "data": { ... }}
```

- `code = 0` 表示成功；非 0 为业务码（见文末错误码表），HTTP 状态码同步反映结果类别。

## 状态码约定

| HTTP | 含义 |
| --- | --- |
| 200 | 成功 |
| 400 | 参数不合法（含校验失败） |
| 401 | 未登录 / 登录已过期 / 用户名或密码错误 |
| 403 | 无权限（非管理员访问管理接口）/ 账号被封禁 / 对方被封禁 |
| 404 | 资源不存在（接口、用户、请求） |
| 409 | 冲突（重复用户名/邮箱、已是好友、重复邀请、非好友） |
| 500 | 服务器内部错误 |
| 503 | 系统尚未安装 |

---

## 1. 认证

### 1.1 登录

- **路径**：`POST api.php?route=auth/login`
- **参数**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| login | string | 是 | 用户ID（userid，登录名）或邮箱（任一匹配；展示名 username 不参与登录） |
| password | string | 是 | 密码明文（HTTPS 部署时建议加密传输） |

- **返回**：`data.user` = 用户公开信息（id / userid / username / email / role / is_banned / avatar / created_at）
- **状态码**：200 成功；400 参数缺失；401/40110 用户ID或密码错误；403/40310 账号被封禁
- **示例**：

```bash
curl -X POST 'http://localhost:8080/api.php?route=auth/login' \
  -H 'Content-Type: application/json' \
  -d '{"login":"admin","password":"admin123"}'
```

### 1.2 当前用户

- **路径**：`GET api.php?route=auth/me`
- **返回**：`data.user`
- **状态码**：200；401/40100 未登录；403/40310 已封禁（前端据此跳登录页并提示）

### 1.3 退出登录

- **路径**：`POST api.php?route=auth/logout`
- **返回**：`data = null`，message “已退出登录”

---

## 2. 用户搜索（添加好友入口）

### 2.1 按用户ID / 用户名 / 邮箱搜索

- **路径**：`GET api.php?route=users/search&q=<关键字>`
- **参数**：`q` 必填，1-64 字符；匹配 userid / username / email 任一（LIKE 模糊）；排除自己与封禁用户；最多 20 条
- **返回**：`data.list[]`，每项含 `id / userid / username / email / avatar / relation`；`relation` 取值：

| 值 | 含义 |
| --- | --- |
| none | 无关系，可发送邀请 |
| pending_out | 我已向对方发出邀请（含 request_id） |
| pending_in | 对方已邀请我（含 request_id，可直接接受） |
| friends | 已是好友 |

---

## 3. 好友系统

### 3.1 我的好友列表

- **路径**：`GET api.php?route=friends`
- **返回**：`data.list[]`：`id / userid / username / email / avatar / is_banned / befriend_at`

### 3.2 收到的邀请（新朋友）

- **路径**：`GET api.php?route=friends/requests/incoming`
- **返回**：`data.list[]`：`id（请求ID）/ user_id / userid / username / email / avatar / created_at`（仅 pending）

### 3.3 我发出的邀请

- **路径**：`GET api.php?route=friends/requests/outgoing`
- **返回**：同 3.2，`user_id` 为目标用户

### 3.4 发送好友邀请

- **路径**：`POST api.php?route=friends/requests`
- **参数**：`user_id`（int，目标用户）
- **返回**：`data.status` = `pending`（已发送）或 `accepted`（对方已先邀请我，自动互认成为好友）；`data.request_id`
- **状态码**：400 不能添加自己；404/40410 用户不存在；403/40320 对方被封禁；409/40910 已是好友；409/40920 已有待处理邀请

### 3.5 接受邀请

- **路径**：`POST api.php?route=friends/requests/{request_id}/accept`
- **权限**：仅请求接收方
- **返回**：`data.friend`（新好友的公开信息）
- **状态码**：404/40400 请求不存在或已被处理

### 3.6 拒绝邀请

- **路径**：`POST api.php?route=friends/requests/{request_id}/reject`
- **权限**：仅请求接收方
- **状态码**：404/40400 请求不存在或已被处理；被拒绝后对方可重新发起（复用同一条请求记录置回 pending）

---

## 4. 会话与消息

### 4.1 会话列表

- **路径**：`GET api.php?route=conversations`
- **返回**：`data.list[]`（单聊 + 群聊混排，按最后消息时间倒序）：

| 字段 | 单聊（type=friend） | 群聊（type=group） |
| --- | --- | --- |
| id | 好友用户ID | 群ID |
| type | `friend` | `group` |
| username | 好友展示名 | 群名称 |
| userid | 好友登录ID | 空串 |
| avatar | 好友头像（空 = 默认头像） | 群头像（空 = 默认群图标） |
| member_count | 无 | 群成员数 |
| last_content / last_time / unread | 同左 | 同左 |

- 说明：好友被封禁时单聊不出现；`unread` 单聊按 is_read 统计、群聊按成员 `last_read_id` 游标统计（发送者自己的消息自动计为已读）

### 4.2 拉取消息

- **路径**：`GET api.php?route=messages&peer_id={好友ID}[&after_id={id}][&limit={n}]`
- **参数**：

| 参数 | 说明 |
| --- | --- |
| peer_id | 必填，对方用户 ID，必须是好友 |
| after_id | 可选，增量拉取：只返回 id > after_id 的消息（刷新按钮/推送兜底用） |
| limit | 可选，默认 50，最大 200 |

- **返回**：`data.messages[]`（升序）：`id / sender_id / receiver_id / content / is_read / status / client_msg_id / created_at / sender_name / sender_avatar`；`data.latest_id`（游标，下次增量拉取直接使用）
- **状态码**：409/40930 非好友
- **示例**：

```bash
# 首次加载最近 50 条
GET api.php?route=messages&peer_id=2
# 增量拉取 id=100 之后的新消息
GET api.php?route=messages&peer_id=2&after_id=100
```

### 4.3 发送消息

- **路径**：`POST api.php?route=messages`
- **参数**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| peer_id | int | 是 | 接收者（必须为好友） |
| content | string | 是 | 1-2000 字符 |
| client_msg_id | string | 否 | 客户端幂等 ID（≤64 字符）；断线重发/未来 MQ 生产端去重：重复提交返回同一条消息 |

- **返回**：`data.message`：落库后的完整消息行（前端立即追加渲染，不依赖刷新）
- **状态码**：400/40010 内容长度不合法；404/40410 用户不存在；403/40320 对方被封禁；409/40930 非好友

### 4.4 标记已读

- **路径**：`POST api.php?route=messages/read`
- **参数**：`peer_id`（int）
- **返回**：`data.updated`（置为已读的条数）；已读状态存储于 `messages.is_read`（扩展点）

---

## 4A. 群聊（v1.2）

### 4A.1 我的群列表

- **路径**：`GET api.php?route=groups`
- **返回**：`data.list[]`：`id（群ID）/ name / avatar / owner_id / last_content / last_time / unread / member_count`（会话列表已合并此数据，一般无需单独调用）

### 4A.2 创建群聊

- **路径**：`POST api.php?route=groups`
- **参数**：`name`（1-64 字符）、`member_ids[]`（可选，初始成员用户ID数组；创建者自动成为群主）
- **返回**：`data.group`（群信息）；成员需存在且未封禁，不存在/封禁者自动忽略，重复自动去重
- **状态码**：400/40010 群名不合法

### 4A.3 群详情（信息 + 成员 + 我的角色）

- **路径**：`GET api.php?route=groups/{id}`
- **权限**：仅群成员
- **返回**：`data.group`（含 owner_name）、`data.members[]`（id / userid / username / avatar / role / joined_at）、`data.role`（owner / member）
- **状态码**：404 群不存在或已解散；403/40300 非成员

### 4A.4 修改群设置（群主）

- **路径**：`PUT api.php?route=groups/{id}`
- **权限**：仅群主
- **参数**（至少一项）：`name`（1-64 字符）、`avatar`（图片 URL；空串 = 恢复默认群图标）
- **状态码**：403/40300 非群主；400/40010 空编辑体 / 校验失败

### 4A.5 解散群聊（群主）

- **路径**：`DELETE api.php?route=groups/{id}`
- **权限**：仅群主；CASCADE 同时删除成员与群消息

### 4A.6 添加群成员（群主）

- **路径**：`POST api.php?route=groups/{id}/members`
- **参数**：`user_ids[]`（用户ID数组，非空）
- **返回**：`data.added`（实际新增数）、`data.members[]`（最新成员列表）；已在群内的自动跳过
- **状态码**：403/40300 非群主；400/40010 未选择用户 / 所选用户不存在或被封禁

### 4A.7 移除群成员（群主）

- **路径**：`DELETE api.php?route=groups/{id}/members/{userId}`
- **权限**：仅群主；不能移除自己（群主用解散）
- **返回**：`data.members[]`（最新成员列表）

### 4A.8 退出群聊（普通成员）

- **路径**：`POST api.php?route=groups/{id}/leave`
- **限制**：群主不能退出（400/40010，需先解散）

### 4A.9 群消息

- **拉取**：`GET api.php?route=group_messages&group_id={群ID}[&after_id={id}][&limit={n}]`
- **发送**：`POST api.php?route=group_messages`，参数 `group_id` / `content`（1-2000 字符）/ `client_msg_id`（可选幂等 ID）
- **已读**：`POST api.php?route=group_messages/read`，参数 `group_id`；将成员 `last_read_id` 游标推进到群内最大消息ID
- **返回消息字段**：`id / group_id / sender_id / content / status / client_msg_id / created_at / sender_userid / sender_name / sender_avatar`（群聊气泡显示发送者名字与头像）
- **权限**：仅群成员可读/发/标已读（403/40300）
- **扩展点**：与单聊一致 —— 自增 id 游标、status 投递状态机、client_msg_id 幂等（见 docs/QUEUE-EXTENSION.md）

---

## 5. 管理后台（仅 role=admin）

所有 admin 接口先经过 `Auth::requireAdmin()`：未登录 401、非管理员 403/40300、封禁 403/40310。

### 5.1 用户列表

- **路径**：`GET api.php?route=admin/users[&q=<关键字>]`
- **参数**：`q` 可选，按用户ID/用户名/邮箱模糊搜索
- **返回**：`data.list[]`：`id / userid / username / email / role / is_banned / avatar / created_at`

### 5.2 创建用户

- **路径**：`POST api.php?route=admin/users`
- **参数**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| userid | string | 是 | 用户ID（登录名），3-32 位，仅字母/数字/下划线且以字母或数字开头，全局唯一不可重复 |
| username | string | 是 | 用户名（公开展示名），2-32 位，中文/字母/数字/下划线，可重复 |
| email | string | 是 | 合法邮箱，唯一 |
| password | string | 是 | 6-64 位，服务端 password_hash 后入库 |
| role | string | 否 | `user`（默认）或 `admin` |

- **状态码**：409/40900 用户ID或邮箱已存在；400/40010 校验失败

### 5.3 编辑用户（点击用户修改）

- **路径**：`PUT api.php?route=admin/users/{id}`
- **说明**：局部更新，传哪个字段改哪个；空体返回 400。用于管理后台点击用户行后的编辑对话框
- **参数**（全部可选）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| userid | string | 改登录ID，唯一性校验（排除自身），修改后用新 userid 登录 |
| username | string | 改展示名，可重复 |
| email | string | 改邮箱，唯一性校验（排除自身） |
| password | string | 重置密码（6-64 位）；留空/不传 = 不修改 |
| role | string | `admin` / `user`；不能修改自己的角色（400/40010，防止唯一管理员自锁） |

- **返回**：`data.user`（更新后的用户公开信息）
- **状态码**：404/40410 用户不存在；409/40900 用户ID或邮箱已被占用；400/40010 校验失败/空编辑体

### 5.4 封禁用户

- **路径**：`POST api.php?route=admin/users/{id}/ban`
- **限制**：不能封禁自己（400/40010）
- **效果**：立即生效——存量会话在下次请求被拒（403/40310），无法登录、发言、加好友、发邀请
- **返回**：`data.user`（更新后的用户）

### 5.5 解封用户

- **路径**：`POST api.php?route=admin/users/{id}/unban`

### 5.6 用户统计

- **路径**：`GET api.php?route=admin/stats`
- **返回**：`data.stats` = `{ total, active, banned, admins }`

### 5.7 系统设置（v1.2）

- **读取**：`GET api.php?route=admin/settings` → `data.settings` = `{ site_name, site_logo, site_icon }`
- **保存**：`PUT api.php?route=admin/settings`
- **参数**（至少一项）：

| 字段 | 类型 | 说明 |
| --- | --- | --- |
| site_name | string | 站点名称，1-30 字符；展示在登录页、侧栏与浏览器标题 |
| site_logo | string | Logo 图片 URL（upload/branding 返回）；空串 = 只显示文字名称 |
| site_icon | string | 浏览器图标（favicon）URL；空串 = 使用默认图标 |

- **公开读取**：`GET api.php?route=settings/public`（无需登录，登录页也要展示品牌）
- **状态码**：400/40010 站点名称不合法 / 空编辑体

### 5.8 群聊管理（v1.2）

- **列表**：`GET api.php?route=admin/groups[&q=<关键字>]`，返回 `data.list[]`：`id / name / avatar / owner_id / owner_name / owner_userid / member_count / message_count / created_at`
- **解散**：`DELETE api.php?route=admin/groups/{id}`（CASCADE 删除成员与群消息）

### 5.9 图片上传（v1.2）

- **路径**：`POST api.php?route=upload/branding`（`multipart/form-data`）
- **字段**：`file`（图片文件，≤2MB）、`type`（`logo` / `icon` / `group`）
- **权限**：logo / icon 需管理员；group 放开给登录用户（是否群主由 PUT groups/{id} 校验）
- **校验**：扩展名白名单（jpg / jpeg / png / gif / webp / svg / ico）+ `getimagesize` 内容校验（svg 除外）
- **返回**：`data.url`（相对路径，如 `uploads/branding/logo-20260101120000-ab12cd34.png`），保存至站点 `uploads/branding/` 目录
- **状态码**：400 文件缺失/超限/格式不支持/内容非图片

---

## 5A. v1.3 新增接口

### 5A.1 红点角标（异步同步）

- **路径**：`GET /api/badges`
- **返回**：`data.unread`（未读消息总数，排除免打扰/拉黑会话）+ `data.requests`（待处理好友邀请数）
- **用途**：消息/通讯录入口红点；前端 3 秒轮询一并拉取增量消息（`messages?after_id=N`），实现新消息自动到达

### 5A.2 好友会话设置（置顶 / 免打扰 / 拉黑）

- **路径**：`POST /api/friends/settings`
- **参数**：`friend_id`（必填）+ 任意组合 `is_pinned` / `is_muted` / `is_blocked`（0 或 1，传哪个改哪个；
  `is_blocked` 即好友表的 `is_blacklisted`，服务端自动归一）
- **返回**：`data` 为当前设置 `{is_pinned, is_muted, is_blacklisted, is_blocked}`
- **效果**：置顶会话排列表最前；免打扰未读红点变灰色圆点且不计入全局角标；拉黑后双方接口层拒收新消息、会话从列表隐藏

### 5A.3 群会话设置（置顶 / 免打扰 / 拉黑屏蔽）

- **读取**：`GET /api/groups/member_settings?group_id={id}`
- **更新**：`POST /api/groups/member_settings`，参数 `group_id` + 任意组合 `is_pinned` / `is_muted` / `is_blocked`
- **效果**：仅影响本人在该群的成员行；`is_blocked` 屏蔽该群消息并从列表隐藏

### 5A.4 个人资料（明信片简介）

- **路径**：`PUT /api/users/profile`
- **参数**：`username`（展示名，1-50 字）与/或 `bio`（简介，≤300 字，明信片页展示，用户可自行修改）
- **返回**：`data.user`（更新后的完整公开资料）

### 5A.5 用户明信片

- **路径**：`GET /api/users/postcard?id={用户ID}`
- **返回**：`data.user`（id / userid / username / avatar / bio / created_at）+ 关系字段
  `is_self` / `is_friend` / `request_outgoing`（我发给TA的待处理邀请）/ `request_incoming`（TA发给我的待处理邀请）/
  `request_incoming_id`（接受邀请按钮用）
- **前端**：明信片页含头像、名称、简介；下方按钮按关系显示「加好友 / 接受邀请 / 已发送 / 发消息 / 编辑简介（本人）」

### 5A.6 群明信片

- **路径**：`GET /api/groups/postcard?id={群ID}`
- **返回**：`data.group`（含 `description` 群简介 / `owner_name` / `member_count` / `is_member` / `is_owner`）
- **说明**：群简介由群主在群设置（PUT groups/{id} 新增 `description` 字段，≤300 字）维护

### 5A.7 管理员 · 消息审核

- **列表**：`GET /api/admin/messages?scope=all|private|group&q=<关键字>&before_id=<游标>&limit=<1-200>`
  - 单聊 + 群聊合并倒序；`q` 匹配内容/发送者/接收者/群名；返回 `data.list[]`：
    `id / scope / sender_name / sender_userid / receiver_name（单聊）/ group_name（群聊）/ content / is_deleted / created_at`
- **删除**：`POST /api/admin/messages/delete`，参数 `{scope: private|group, id}`（软删除：聊天侧立即不再下发）
- **恢复**：`POST /api/admin/messages/restore`，参数同上

### 5A.8 系统设置新增伪静态开关

- `GET/PUT /api/admin/settings` 新增键 `rewrite_enabled`（`'1'` 开 / `'0'` 关）
- 开关只决定前端生成路径样式（`/login`）还是参数样式（`index.php?page=login`）；两种形式服务端始终可用，保存后刷新页面生效

---

## 5B. v1.4（P0）新增接口

### 5B.1 删除好友（双向解除）

`DELETE friends/{id}` —— 双向解除好友关系，双方好友列表同步移除；单聊会话消息保留。
后台 `friends.allow_delete` 关闭时返回 403。

```json
{"code": 0, "message": "已删除好友（双方好友列表已同步移除，聊天记录保留）", "data": {"removed": 2}}
```

### 5B.2 自助修改密码（强制重登）

`POST account/password` —— `{old_password, new_password}`。校验旧密码后更新；
后台 `account.allow_change_password` 关闭时返回 403。成功后 pwd_version+1、当前会话销毁，
其他设备旧会话在下一请求返回 401（「密码已修改，请重新登录」）。

### 5B.3 消息撤回 / 删除（单聊与群聊同构）

| 接口 | 说明 |
| --- | --- |
| `POST messages/recall` | `{message_id}`；仅发送者本人、窗口内（`msg.recall_window` 秒，默认 120）。撤回后双方显示占位提示，未读数/红点排除，管理员审核可见原文 |
| `POST messages/delete` | `{message_id}`；超时后的「删除」——仅删自己侧（sender_deleted/receiver_deleted），对方不受影响；`msg.allow_delete_overtime` 可关闭 |
| `POST group_messages/recall` / `group_messages/delete` | 群消息同构；删除写入 group_message_deletes 按成员记录 |

### 5B.4 消息增量同步（轮询可感知撤回）

`GET messages?peer_id=&after_id=&since=`（群聊 `group_messages?group_id=...` 同构）
—— 新增 `since`（上次返回的 `sync_time`），响应新增：

```json
{"messages": [...], "latest_id": 1, "updated": [{"id": 8, "is_recalled": 1, "is_deleted": 0}], "sync_time": "2026-01-01 10:00:00.123"}
```

客户端按 id 合并 `updated`：is_recalled=1 → 占位渲染；is_deleted=1 → 移除气泡。

### 5B.5 消息附件（图片与文件）

| 接口 | 说明 |
| --- | --- |
| `POST upload/message` | multipart `file=…`；校验：上传开关/大小上限/扩展名白名单（.js 独立开关）/危险扩展硬编码禁传（.php/.phtml/.phar…）/MIME 探测/图片二次校验；返回附件元数据 |
| `GET files/download?id=&mode=download\|inline\|thumb` | 全鉴权（上传者/管理员/私聊双方/群成员）；文本类强制 `text/plain` + `CSP sandbox`（.js 可预览不执行）；图片按真实类型内联；thumb 返回缩略图 |
| `POST messages` / `POST group_messages` | 新增可选 `attachment_id`（须为本人上传）；带附件时 content 可空（默认占位 [图片]/[文件 名]），消息带 `msg_type`（text/image/file）与附件元数据（att_name/att_size/att_has_thumb 等） |

### 5B.6 自助注册（三模式 + 邀请码）

| 接口 | 说明 |
| --- | --- |
| `GET auth/register/mode` | 公开；`{mode: off\|invite\|open, invite_required}` |
| `POST auth/register` | `{userid, username, email, password, invite_code?}`；off 拒绝；invite 校验邀请码（存在/未过期/未用完，事务内消费，注册失败不扣次数）；成功自动登录 |

管理端：`GET/POST admin/invite_codes`（列表含 active/exhausted/expired 状态；生成 `{max_uses, valid_days}` 范围校验）、`DELETE admin/invite_codes/{id}`。

### 5B.7 找回密码（Beta，默认关闭）

| 接口 | 说明 |
| --- | --- |
| `GET recover/status` | 公开；`{enabled, beta: true}`；关闭时登录页隐藏入口 |
| `POST recover/password` | `{login, new_password}`；开启后输入用户名/邮箱直接改密（Beta 简化流程）；保险：同一 IP/账号 15 分钟内尝试次数达阈值（recover.rate_limit）锁定、记录 recover_attempts、重置写操作日志、pwd_version+1 强制全端重登、可选站内通知（auth/me 返回 reset_notice，`POST account/reset-notice/ack` 已读） |

### 5B.8 实时推送（长连接）

`GET realtime/token` —— 登录态换取一次性 WS 令牌（5 分钟有效、用后即删），返回 `{token, port}`。
连接 `ws://host:port/`，首帧发送 `{"type":"auth","token":"..."}`；服务端推送事件：

```json
{"type": "message", "scope": "private|group", "message": {}}
{"type": "update",  "scope": "private|group", "items": [{"id": 1, "is_recalled": 1, "is_deleted": 0}]}
{"type": "unread",  "unread": 3, "requests": 1}
```

服务进程：`php tools/ws_server.php`（config.php `realtime.port`，默认 8081）。3 秒轮询始终保留作断线补偿。

### 5B.9 功能配置与管理

- `PUT admin/settings` 扩展 P0 配置项：friends.allow_delete、account.allow_change_password、register.mode/register.invite_uses/register.invite_days、msg.recall_window（0-86400s）/msg.allow_delete_overtime、upload.enabled/upload.max_size_mb（1-100）/upload.ext_whitelist/upload.allow_js、recover.enabled（0→1 需 `confirm:"1"` 风险确认）/recover.force_logout/recover.log_enabled/recover.rate_limit/recover.notify_user、realtime.enabled/realtime.poll_interval（1-60s）；变更写操作日志
- `GET admin/logs?action=&before_id=&limit=` 操作日志（settings.update / recover.reset / admin.reset_password / account.change_password / admin.invite.create / admin.invite.delete）

## 5C. v1.5（P0.5）新增接口

### 5C.1 邮件通道（管理端）

| 接口 | 说明 |
| --- | --- |
| `PUT admin/settings`（mail.*） | 全局开关 / 通道 direct\|chatserver / SMTP 五要素（host/port/encryption/username/password/from_email/from_name/timeout）/ 同邮箱每小时限流 / 发送日志开关 / 离线邮件聚合参数；变更记操作日志并通知 chat-server 重载 |
| `POST admin/mail/test` | `{to}` 发送测试邮件（验证通道配置；失败返回完整原因） |
| `GET admin/mail/logs` | 发送日志（通道/模板/收件人/结果/失败原因，倒序分页） |
| `POST admin/chatserver/test` | chat-server 连通性测试（GET {base}/health）；连通才允许启用其通道与 WS 后端 |

### 5C.2 注册邮箱验证（register.email_verify: off\|on\|follow）

| 接口 | 说明 |
| --- | --- |
| `POST auth/register` | 需要验证时返回 `{verify_required: true, email_masked, userid}`，账号以 email_verified=0 创建 |
| `POST auth/register/verify` | `{userid, code}`；验证通过 → 激活 + 自动登录 + 欢迎邮件 |
| `POST auth/register/resend` | 重发验证码（60s 重发限流） |
| 登录/发言门控 | 未验证账号：pending 策略不能登录；restrict 策略可登录但发消息 403 |

### 5C.3 改密邮箱验证（account.change_password_email_verify）

| 接口 | 说明 |
| --- | --- |
| `POST account/password/email-code` | 发送改密验证码到本人邮箱 |
| `POST account/password` | 开启验证时须带 `email_code` |

### 5C.4 找回密码邮件重置（转正，recover.email_reset）

| 接口 | 说明 |
| --- | --- |
| `GET recover/status` | 返回 `{enabled, beta, email_reset}`；email_reset=1 时 beta=false |
| `POST recover/password/request` | `{login}`；防枚举（账号不存在同样返回成功语义）；签发一次性验证码（+站点地址时的链接）并发送 |
| `POST recover/password/confirm` | `{login, code, new_password}`；一次性令牌（用过即废、失败次数锁定、过期）→ 重置 + 强制全端重登 + 通知邮件 |
| `POST recover/password`（Beta 直改式） | email_reset=1 时关闭并提示走邮件流程 |

### 5C.5 实时推送 token（v1.5 扩展）

`GET realtime/token` 响应新增 `{backend: builtin\|chatserver, ws_url}`：chatserver 后端返回对外 WS 地址（chatserver.ws_url 或同域 /ws 反代路径），token 同时支持 URL 查询参数（`/ws?token=...`）。

## 6. 业务码表

| 业务码 | HTTP | 含义 |
| --- | --- | --- |
| 0 | 200 | 成功 |
| 40000 | 400 | 参数不合法 / JSON 解析失败 |
| 40010 | 400 | 字段校验失败（长度/格式） |
| 40100 | 401 | 未登录或登录已过期 |
| 40110 | 401 | 用户ID或密码错误 |
| 40300 | 403 | 无权限（需管理员 / 已安装后访问安装接口） |
| 40310 | 403 | 账号已被封禁 |
| 40320 | 403 | 对方账号已被封禁 |
| 40400 | 404 | 资源不存在（接口 / 请求记录） |
| 40410 | 404 | 目标用户不存在 |
| 40900 | 409 | 冲突（用户ID或邮箱已存在） |
| 40910 | 409 | 已经是好友 |
| 40920 | 409 | 已有待处理的好友邀请 |
| 40930 | 409 | 非好友，禁止消息操作 |
| 50000 | 500 | 服务器内部错误 |
| 50010 | 500 | 安装流程中断（安装向导） |
| 50300 | 503 | 系统尚未安装 |

## 7. 安全说明

- 所有 SQL 使用 PDO 预处理语句（`ATTR_EMULATE_PREPARES=false`），用户输入永不拼接
- 密码使用 `password_hash`（bcrypt）存储，`password_verify` 校验
- Session Cookie：`HttpOnly` + `SameSite=Lax`；登录成功 `session_regenerate_id(true)` 防会话固定
- 前端渲染所有后端字符串前经 `esc()` HTML 转义，防存储型 XSS
- 每次请求实时查库校验 `is_banned` 与角色，封禁/降权立即生效

## 8. 升级迁移

### v1.4 → v1.5（P0.5：邮件通道 / 邮箱验证 / 安装向导两步）

- 全新安装：直接执行 `sql/schema.sql`（或 Docker 环境变量自动初始化）
- 已安装 v1.4：手动导入 `sql/migrate-v1.5-p05.sql`，变更内容：
  - `users.email_verified / last_seen_at`
  - 新表：`mail_logs`（发送日志）、`email_verifications`（一次性验证码/令牌）
  - 全部邮件 / chat-server 配置项存于 settings（未写入走代码内安全默认值：
    SMTP 空 = 不启用、离线邮件关、chat-server 未部署不启用、找回邮件重置关）
- chat-server（可选）：`cargo build --release` 编译后以环境变量启动（见 chat-server/ 目录），
  后台填地址测试连通后启用其通道与 WS；不部署则 PHP 单机正常（直发 + 轮询）
- Docker：`docker compose up -d`（自带 MySQL 与自动初始化）

### v1.3 → v1.4（P0：删除好友 / 改密 / 撤回 / 注册 / 附件 / 找回 / 实时）

- 全新安装：直接执行 `sql/schema.sql`（安装向导自动完成，共 14 张表）
- 已安装 v1.3：手动导入 `sql/migrate-v1.4-p0.sql`，变更内容：
  - `users.pwd_version / last_reset_at / reset_notice_seen`（密码版本号与会话失效、重置通知）
  - `messages`：`msg_type / attachment_id / is_recalled / recalled_at / sender_deleted / receiver_deleted / updated_at` 及反向/更新索引；`group_messages` 对齐（单侧删除走新表）
  - 新表：`attachments`（消息附件）、`group_message_deletes`（群消息单侧删除）、`invite_codes`（注册邀请码）、`realtime_tokens`（WS 连接令牌）、`recover_attempts`（找回限流）、`op_logs`（操作日志）
  - 全部 P0 配置项存于 `settings`（未写入走代码内安全默认值：注册/找回默认关闭、上传白名单）
- 实时推送（可选）：`php tools/ws_server.php` 启动长连接服务（config.php `realtime.port`，默认 8081）；不启动时系统退回纯轮询，功能不受影响
- 部署安全：`uploads/data/` 已内置 `.htaccess`（拒绝直出 + 关闭脚本解析）；PHP 内置服务器 router.php 同样拦截直出

### v1.2 → v1.3（伪静态 + 会话设置 + 明信片 + 消息审核）

- 全新安装：直接执行 `sql/schema.sql`（安装向导自动完成）
- 已安装 v1.2：手动导入 `sql/migrate-v1.3-features.sql`，新增：
  - `users.bio`（明信片简介）
  - `friendships.is_pinned / is_muted / is_blacklisted`（好友会话设置）
  - `group_members.is_pinned / is_muted / is_blocked`（群会话设置）
  - `messages.is_deleted` 与 `group_messages.is_deleted`（消息审核软删除）
  - `settings` 预置 `rewrite_enabled='1'`
- 伪静态部署（可选）：Apache 开启 mod_rewrite 且 AllowOverride All 即可使用 `.htaccess`；
  PHP 内置服务器用 `php -S 127.0.0.1:8080 router.php`；不部署伪静态时系统自动回退参数式 URL（功能不受影响）

### v1.1 → v1.2（群聊 + 系统设置）

- 全新安装：直接执行 `sql/schema.sql`（安装向导自动完成，共 8 张表）
- 已安装 v1.1：手动导入 `sql/migrate-v1.2-groups-settings.sql`（幂等，全部 CREATE TABLE IF NOT EXISTS），新增 settings / groups / group_members / group_messages 四张表

### v1.0 → v1.1（userid 与 username 分离）

- 已安装 v1.0：运行 `php tools/migrate_v1_1.php`（幂等，可重复执行），或手动导入 `sql/migrate-v1.1-userid.sql`
- 迁移内容：users 表新增 `userid` 列，老用户 userid 回填为原 username（登录方式不变），username 转为展示名（去唯一键，可重复），userid 加唯一键
