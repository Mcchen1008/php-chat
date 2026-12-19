# IM Chat

一个 PHP 8.4 + MySQL 的即时通讯项目：安装向导、用户系统、好友系统、单聊、群聊、系统设置、管理后台，前端 Material You 风格（基于 demo 改造，保留原始布局与写法）。当前版本 **v1.3**。

> v1.3 说明：**界面完整沿用 v1.2 的旧版视觉**（本次架构回退，未重写前端），在其上叠加了伪静态 URL、异步实时同步、红点角标、@ 提及、统一设置按钮、明信片、会话置顶/免打扰/拉黑、消息审核等新功能。

## 功能一览

| 模块 | 说明 |
| --- | --- |
| 安装向导 | 访问 `install.php` 分步安装：欢迎/环境检查 → 数据库配置（测试连接成功才能继续，可自动建库）→ 自动建表（8 张）+ 写入 `config.php` → 创建管理员（登录ID/展示名/邮箱/密码）→ 生成 `install.lock`；再次访问提示“已安装” |
| 用户系统 | 用户ID（userid，登录名，唯一不可重复）与用户名（username，公开展示名，可重复）分离；登录支持 userid 或邮箱任一匹配；`password_hash` / `password_verify` 存储校验；第一阶段不开放注册，普通用户由管理员创建；封禁用户不能登录/发言/加好友/发邀请（接口层实时校验 `is_banned`）；头像统一默认头像（字段已预留） |
| 好友系统 | 「新朋友」独立页面：上半部分处理收到的邀请（接受/拒绝），下半部分查看我发出的邀请；「添加好友」独立页面：按用户ID/用户名/邮箱搜索并发送邀请；反向邀请自动互认；被拒绝后可重新邀请 |
| 单聊 | 仅好友之间可互发消息（接口强校验）；发送后立即追加渲染；按消息 id 去重 |
| 异步同步（v1.3） | 3 秒轮询增量拉取（`after_id` 游标 + badges 角标），新消息自动到达，无需手动刷新；页面隐藏时自动暂停；接入消息队列后保留作断线补偿（见 docs/QUEUE-EXTENSION.md） |
| 红点角标（v1.3） | 消息/通讯录入口显示未读数与待处理邀请数红点；会话列表按会话显示未读数；免打扰会话变灰色圆点且不计入总红点 |
| @ 提及（v1.3） | 群聊输入 `@` 弹出成员面板，继续输入按名字过滤；↑/↓ 导航、回车选中、Esc 关闭、鼠标点选；消息中 @成员名 高亮显示 |
| 统一设置按钮（v1.3） | 聊天区右上角唯一「设置」按钮，弹出会话设置窗：上半为好友/群信息与设置（群主可改名/头像/简介），下半为置顶/免打扰/拉黑开关 |
| 明信片（v1.3） | 用户与群聊均有明信片页：头像、名称、简介；用户可在自己的明信片页编辑简介；明信片下方按关系显示 加好友/接受邀请/发消息/编辑简介；气泡头像、群成员头像点击即可查看 |
| 会话设置（v1.3） | 好友与群聊均支持置顶、免打扰、拉黑：置顶排列表最前；免打扰红点变灰点；拉黑后双方接口层拒收新消息、会话从列表隐藏 |
| 群聊（v1.2） | 发起群聊（从好友中选人）；会话列表单聊/群聊混排；群聊气泡带发送者头像与名字（微信风格）；群设置面板：群主可改名、上传群头像、编辑群简介（明信片展示）、添加/移除成员、解散；普通成员可退出；未读数按成员 last_read_id 游标统计 |
| 气泡头像（v1.2） | 单聊与群聊消息气泡两侧展示头像：自己在右、对方在左侧另一边（微信风格，v1.3 修正方向）；点击头像查看明信片 |
| 系统设置（v1.2） | 管理后台“系统设置”页：修改站点名称（登录页/侧栏/浏览器标题）、上传站点 Logo、上传浏览器图标（favicon）、伪静态开关（v1.3）；保存后全站生效 |
| 伪静态 URL（v1.3） | 页面 `/login` `/friends` `/admin` `/chat/{id}`，接口 `/api/{资源路径}`；系统设置可开关，关闭后回退 `index.php?page=…` / `api.php?route=…` 参数式（两种形式服务端始终同时可用） |
| 消息审核（v1.3） | 管理后台“消息审核”页：全站单聊+群聊消息列表，按类型/关键字过滤，软删除违规消息（聊天侧立即不可见）与恢复 |
| 管理后台 | 仅 `role=admin` 可访问：用户管理（创建 / 点击编辑 / 封禁 / 解封 / 统计）、群聊管理（查看全部群聊 / 解散）、系统设置；PC 与移动端完整适配，管理员在手机上同样可用 |
| 主题 | Material You：大圆角、柔和阴影、CSS 变量（主色/表面色/容器色）；明暗主题切换 + 5 种主题色，全部页面统一视觉语言 |

## 环境要求

- PHP 8.4（最低 8.1），需扩展：`pdo_mysql`、`session`、`mbstring`、`filter`
- MySQL 5.7+ / 8.x（utf8mb4）
- 站点目录可写（安装向导要生成 `config.php` 与 `install.lock`）

## 快速开始

```bash
# 在项目目录启动开发服务器（任选端口；带 router.php 支持伪静态 /xxx/xxx）
php -S 127.0.0.1:8080 router.php

# 浏览器访问，进入安装向导
http://127.0.0.1:8080/install.php
```

> Apache 生产部署：开启 mod_rewrite 并允许 `.htaccess` 覆盖（项目已内置），即可获得 `/login` `/chat/{id}` 等伪静态地址；
> 未配置 rewrite 时系统自动回退参数式 URL，功能完全一致（系统设置中的伪静态开关只决定前端生成哪一种链接）。

安装完成后访问 `http://127.0.0.1:8080/` 进入登录页，用安装时创建的管理员账号登录。

> 手动安装（跳过向导）：复制 `config.example.php` 为 `config.php` 并填写数据库信息，导入 `sql/schema.sql`，手工创建 `install.lock` 文件即可。
>
> 存量升级：v1.0 → v1.1 运行 `php tools/migrate_v1_1.php`（幂等）；v1.1 → v1.2 导入 `sql/migrate-v1.2-groups-settings.sql`；v1.2 → v1.3 导入 `sql/migrate-v1.3-features.sql`（均幂等）。

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/API.md](docs/API.md) | 接口文档：路径、方法、参数、返回、状态码、业务码表 |
| [docs/STRUCTURE.md](docs/STRUCTURE.md) | 文件结构说明、页面路由、如何嵌入 index.php |
| [docs/QUEUE-EXTENSION.md](docs/QUEUE-EXTENSION.md) | 后续接入消息队列 / 实时推送的扩展点说明与接入步骤 |
| [sql/schema.sql](sql/schema.sql) | 建表 SQL（含注释：索引设计、扩展点字段说明，共 8 张表） |
| [sql/migrate-v1.1-userid.sql](sql/migrate-v1.1-userid.sql) | v1.0 → v1.1 升级 SQL（userid 与 username 分离） |
| [sql/migrate-v1.2-groups-settings.sql](sql/migrate-v1.2-groups-settings.sql) | v1.1 → v1.2 升级 SQL（系统设置 + 群聊） |
| [sql/migrate-v1.3-features.sql](sql/migrate-v1.3-features.sql) | v1.2 → v1.3 升级 SQL（伪静态 / 会话设置 / 明信片 / 消息审核） |
| [tools/smoke_test_v13.py](tools/smoke_test_v13.py) | v1.3 新特性冒烟测试（41 项断言，已安装环境运行，幂等） |
| [tools/smoke_test.py](tools/smoke_test.py) | API 冒烟测试（自检，全新环境运行，97 项断言） |
| [tools/migrate_v1_1.php](tools/migrate_v1_1.php) | v1.0 → v1.1 自动迁移（幂等，CLI 执行） |

## 页面路由

| 地址（伪静态） | 地址（参数式，始终可用） | 页面 | 访问控制 |
| --- | --- | --- | --- |
| `/chat` | `index.php` | 聊天主界面 | 需登录 |
| `/chat/{好友ID}` | `index.php?chat={好友ID}` | 主界面并直接打开某单聊会话 | 需登录 |
| `/chat/group-{群ID}` | `index.php?chat=group-{群ID}` | 主界面并直接打开某群聊 | 需登录 |
| `/login` | `index.php?page=login` | 登录页 | 公开（已登录自动跳主界面） |
| `/friends` | `index.php?page=friends` | 通讯录（好友） | 需登录 |
| `/admin` | `index.php?page=admin` | 管理后台 | 仅管理员 |
| `install.php` | `install.php` | 安装向导 | 未安装时开放；已安装显示“已安装” |

## 接口约定

- 统一入口：伪静态 `/api/{资源路径}` 或参数式 `api.php?route=<资源路径>`（RESTful 风格，JSON 交互，两种始终可用）
- 响应结构：`{"code": 0, "message": "ok", "data": {...}}`，`code=0` 成功
- 认证：Cookie Session（HttpOnly + SameSite=Lax）；所有接口实时校验登录态与 `is_banned`

## 技术要点

- 全部查询使用 PDO 预处理语句（`EMULATE_PREPARES=false` 数据库侧真预处理），防 SQL 注入
- 前端所有后端数据渲染前统一 HTML 转义（`esc()`），防 XSS
- 登录 `session_regenerate_id` 防会话固定；密码仅存 bcrypt 哈希
- 消息表与群消息表预留同一套 MQ 扩展点：自增 id 游标、`status` 投递状态、`client_msg_id` 幂等键、毫秒时间戳（见 `docs/QUEUE-EXTENSION.md`）
- 群未读数使用 `group_members.last_read_id` 游标方案，发送者自己的消息自动计为已读
- 图片上传：扩展名白名单 + `getimagesize` 内容校验，大小限 2MB，存储于 `uploads/branding/`
