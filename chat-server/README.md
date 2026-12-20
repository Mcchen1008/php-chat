# chat-server

IM Chat 的长期副服务（Rust 独立 Cargo 工程）。定位：PHP 的能力扩展进程——P0.5 落地
**WebSocket 实时推送、邮件代发、健康检查**；后续功能（离线通知、任务调度、文件处理、
搜索索引、安全风控等）都往这里加。

## 设计约定

- **PHP 后台是唯一配置源**：本服务不维护站点配置，只直读 PHP 站点库（settings 表）；
  PHP 后台保存配置后经内部接口通知重载，本服务只读、绝不反向写。
- **PHP 不强制依赖本服务**：不部署时 PHP 单机完全可用（发信走 PHP 直发、WS 降级轮询）；
  想用则在后台填入本服务地址并测试连通；**不想用可直接删除 chat-server/ 目录**。
- 通信：内部 HTTP/JSON（后续可扩展 gRPC / 消息队列）；接口鉴权 `X-Internal-Key`。

## 编译与运行

```bash
# 编译（需要 Rust 1.85+）
cd chat-server
cargo build --release
# 产物：target/release/chat-server

# 运行（环境变量注入，全部有默认值）
export CHATSERVER_WS_BIND=0.0.0.1:8081     # 对外 WS（Nginx /ws/ 反代或直连）
export CHATSERVER_API_BIND=127.0.0.1:8082  # 内部 API（健康检查/邮件代发，仅本机或内网）
export CHATSERVER_INTERNAL_KEY=            # 内部接口鉴权 key（留空=不校验，仅限内网）
export CHATSERVER_DB_HOST=127.0.0.1        # PHP 站点数据库（直读，只读）
export CHATSERVER_DB_PORT=3306
export CHATSERVER_DB_NAME=php_chat
export CHATSERVER_DB_USER=phpchat
export CHATSERVER_DB_PASS=...
export CHATSERVER_DB_PREFIX=               # 表前缀（与安装向导一致）
export CHATSERVER_POLL_MS=700              # 每连接推送轮询间隔

# 邮件代发的 SMTP 参数（PHP 通道切换到 chatserver 时使用）
export CHATSERVER_SMTP_HOST=smtp.example.com
export CHATSERVER_SMTP_PORT=587
export CHATSERVER_SMTP_ENCRYPTION=tls      # none | tls(STARTTLS) | ssl(465)
export CHATSERVER_SMTP_USERNAME=...
export CHATSERVER_SMTP_PASSWORD=...
export CHATSERVER_SMTP_FROM_EMAIL=noreply@example.com
export CHATSERVER_SMTP_TLS_SKIP_VERIFY=    # 内网自签调试才设 1（默认校验证书）

./target/release/chat-server
```

## 内部接口

| 接口 | 说明 |
| --- | --- |
| `GET /health` | 健康检查：`{status:"ok", version, uptime_s, ws_clients}`（PHP 后台「测试连通」用） |
| `POST /internal/mail/send` | 邮件代发：`{message_id(幂等键), to, subject, html, text?, from_name?}`；失败返回 `{ok:false, error}`，PHP 统一发信入口负责日志与重试 |
| `POST /internal/config/reload` | PHP 配置保存后通知重载站点设置（只读，无反向写） |

## WebSocket

- 连接：`/ws?token=<一次性令牌>`（令牌由 PHP 登录态经 `GET /api realtime/token` 换取，
  5 分钟有效、用后即删；握手前校验，无效返回 401）。
- 推送事件与 PHP 内置推送服务（`tools/ws_server.php`）完全同构：
  `message`（新消息）/ `update`（撤回与删除）/ `unread`（角标变化），
  前端无需区分后端。

## 与 PHP 的关系

- 部署选择（后台「功能配置」）：
  - 发信通道 `mail.channel`：`direct`（PHP 原生 SMTP）或 `chatserver`（本服务代发，
    需地址连通）；本服务失败且 direct 已配置时自动回退。
  - WS 后端 `realtime.ws_backend`：`builtin`（PHP 内置）或 `chatserver`（本服务）。
- 本服务不可用：PHP 自动回退 direct 发信，WS 降级为轮询，主流程不受影响。
