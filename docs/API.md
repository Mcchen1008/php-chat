# IM Chat 接口文档

- 统一入口：`api.php?route=<资源路径>`
- 请求体：JSON（POST/PUT/DELETE）；查询参数跟在 URL 后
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
| login | string | 是 | 用户名或邮箱（任一匹配） |
| password | string | 是 | 密码明文（HTTPS 部署时建议加密传输） |

- **返回**：`data.user` = 用户公开信息（id / username / email / role / is_banned / avatar / created_at）
- **状态码**：200 成功；400 参数缺失；401/40110 用户名或密码错误；403/40310 账号被封禁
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

## 2. 用户搜索（邀请好友入口）

### 2.1 按用户名或邮箱搜索

- **路径**：`GET api.php?route=users/search&q=<关键字>`
- **参数**：`q` 必填，1-64 字符；匹配 username 或 email（LIKE 模糊）；排除自己与封禁用户；最多 20 条
- **返回**：`data.list[]`，每项含 `id / username / email / avatar / relation`；`relation` 取值：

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
- **返回**：`data.list[]`：`id / username / email / avatar / is_banned / befriend_at`

### 3.2 收到的邀请（新朋友）

- **路径**：`GET api.php?route=friends/requests/incoming`
- **返回**：`data.list[]`：`id（请求ID）/ user_id / username / email / avatar / created_at`（仅 pending）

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
- **返回**：`data.list[]`：`id（好友ID）/ username / avatar / last_content / last_time / unread`
- 说明：按最后消息时间倒序；好友被封禁时不出现在列表中

### 4.2 拉取消息

- **路径**：`GET api.php?route=messages&peer_id={好友ID}[&after_id={id}][&limit={n}]`
- **参数**：

| 参数 | 说明 |
| --- | --- |
| peer_id | 必填，对方用户 ID，必须是好友 |
| after_id | 可选，增量拉取：只返回 id > after_id 的消息（刷新按钮/推送兜底用） |
| limit | 可选，默认 50，最大 200 |

- **返回**：`data.messages[]`（升序）：`id / sender_id / receiver_id / content / is_read / status / client_msg_id / created_at / sender_name`；`data.latest_id`（游标，下次增量拉取直接使用）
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

## 5. 管理后台（仅 role=admin）

所有 admin 接口先经过 `Auth::requireAdmin()`：未登录 401、非管理员 403/40300、封禁 403/40310。

### 5.1 用户列表

- **路径**：`GET api.php?route=admin/users[&q=<关键字>]`
- **参数**：`q` 可选，按用户名/邮箱模糊搜索
- **返回**：`data.list[]`：`id / username / email / role / is_banned / avatar / created_at`

### 5.2 创建用户

- **路径**：`POST api.php?route=admin/users`
- **参数**：

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| username | string | 是 | 2-32 位，中文/字母/数字/下划线 |
| email | string | 是 | 合法邮箱，唯一 |
| password | string | 是 | 6-64 位，服务端 password_hash 后入库 |
| role | string | 否 | `user`（默认）或 `admin` |

- **状态码**：409/40900 用户名或邮箱已存在；400/40010 校验失败

### 5.3 封禁用户

- **路径**：`POST api.php?route=admin/users/{id}/ban`
- **限制**：不能封禁自己（400/40010）
- **效果**：立即生效——存量会话在下次请求被拒（403/40310），无法登录、发言、加好友、发邀请
- **返回**：`data.user`（更新后的用户）

### 5.4 解封用户

- **路径**：`POST api.php?route=admin/users/{id}/unban`

### 5.5 用户统计

- **路径**：`GET api.php?route=admin/stats`
- **返回**：`data.stats` = `{ total, active, banned, admins }`

---

## 6. 业务码表

| 业务码 | HTTP | 含义 |
| --- | --- | --- |
| 0 | 200 | 成功 |
| 40000 | 400 | 参数不合法 / JSON 解析失败 |
| 40010 | 400 | 字段校验失败（长度/格式） |
| 40100 | 401 | 未登录或登录已过期 |
| 40110 | 401 | 用户名或密码错误 |
| 40300 | 403 | 无权限（需管理员 / 已安装后访问安装接口） |
| 40310 | 403 | 账号已被封禁 |
| 40320 | 403 | 对方账号已被封禁 |
| 40400 | 404 | 资源不存在（接口 / 请求记录） |
| 40410 | 404 | 目标用户不存在 |
| 40900 | 409 | 冲突（用户名或邮箱已存在） |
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
