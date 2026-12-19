# IM Chat

一个 PHP 8.4 + MySQL 的单聊（1v1）即时通讯项目：安装向导、用户系统、好友系统、单聊、管理后台，前端 Material You 风格（基于 demo 改造，保留原始布局与写法）。

## 功能一览（第一阶段）

| 模块 | 说明 |
| --- | --- |
| 安装向导 | 访问 `install.php` 分步安装：欢迎/环境检查 → 数据库配置（测试连接成功才能继续，可自动建库）→ 自动建表 + 写入 `config.php` → 创建管理员 → 生成 `install.lock`；再次访问提示“已安装” |
| 用户系统 | 登录支持用户名或邮箱任一匹配；`password_hash` / `password_verify` 存储校验；第一阶段不开放注册，普通用户由管理员创建；封禁用户不能登录/发言/加好友/发邀请（接口层实时校验 `is_banned`）；头像统一默认头像（字段已预留） |
| 好友系统 | 「新朋友」接受或拒绝别人发来的邀请；「邀请好友」按用户名或邮箱搜索并发送邀请；反向邀请自动互认；被拒绝后可重新邀请 |
| 单聊 | 仅好友之间可互发消息（接口强校验）；第一阶段手动刷新（刷新按钮按 `after_id` 增量拉取）；发送后立即追加渲染；按消息 id 去重 |
| 管理后台 | 仅 `role=admin` 可访问：创建用户（用户名/邮箱/初始密码/角色）、封禁、解封、用户列表与统计 |
| 主题 | Material You：大圆角、柔和阴影、CSS 变量（主色/表面色/容器色）；明暗主题切换 + 5 种主题色，全部页面统一视觉语言 |

## 环境要求

- PHP 8.4（最低 8.1），需扩展：`pdo_mysql`、`session`、`mbstring`、`filter`
- MySQL 5.7+ / 8.x（utf8mb4）
- 站点目录可写（安装向导要生成 `config.php` 与 `install.lock`）

## 快速开始

```bash
# 在项目目录启动开发服务器（任选端口）
php -S 127.0.0.1:8080

# 浏览器访问，进入安装向导
http://127.0.0.1:8080/install.php
```

安装完成后访问 `http://127.0.0.1:8080/` 进入登录页，用安装时创建的管理员账号登录。

> 手动安装（跳过向导）：复制 `config.example.php` 为 `config.php` 并填写数据库信息，导入 `sql/schema.sql`，手工创建 `install.lock` 文件即可。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/API.md](docs/API.md) | 接口文档：路径、方法、参数、返回、状态码、业务码表 |
| [docs/STRUCTURE.md](docs/STRUCTURE.md) | 文件结构说明、页面路由、如何嵌入 index.php |
| [docs/QUEUE-EXTENSION.md](docs/QUEUE-EXTENSION.md) | 后续接入消息队列 / 实时推送的扩展点说明与接入步骤 |
| [sql/schema.sql](sql/schema.sql) | 建表 SQL（含注释：索引设计、扩展点字段说明） |
| [tools/smoke_test.py](tools/smoke_test.py) | API 冒烟测试（44 项自检，全新环境运行） |

## 页面路由

| 地址 | 页面 | 访问控制 |
| --- | --- | --- |
| `index.php` | 聊天主界面 | 需登录 |
| `index.php?chat={好友ID}` | 主界面并直接打开某会话 | 需登录 |
| `index.php?page=login` | 登录页 | 公开（已登录自动跳主界面） |
| `index.php?page=friends` | 通讯录（好友） | 需登录 |
| `index.php?page=admin` | 管理后台 | 仅管理员 |
| `install.php` | 安装向导 | 未安装时开放；已安装显示“已安装” |

## 接口约定

- 统一入口：`api.php?route=<资源路径>`（RESTful 风格，JSON 交互）
- 响应结构：`{"code": 0, "message": "ok", "data": {...}}`，`code=0` 成功
- 认证：Cookie Session（HttpOnly + SameSite=Lax）；所有接口实时校验登录态与 `is_banned`

## 技术要点

- 全部查询使用 PDO 预处理语句（`EMULATE_PREPARES=false` 数据库侧真预处理），防 SQL 注入
- 前端所有后端数据渲染前统一 HTML 转义（`esc()`），防 XSS
- 登录 `session_regenerate_id` 防会话固定；密码仅存 bcrypt 哈希
- 消息表预留 MQ 扩展点：自增 id 游标、`status` 投递状态、`client_msg_id` 幂等键、毫秒时间戳（见 `docs/QUEUE-EXTENSION.md`）
