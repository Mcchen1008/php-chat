# 文件结构说明

## 目录树

```
php-chat/
├── index.php                  # 页面统一入口（伪静态 /xxx/xxx 路由 + /api/ 分发 + ?page= 参数兼容，见下文「页面路由」）
├── router.php                 # PHP 内置服务器的伪静态路由（静态文件直出，其余交 index.php）
├── .htaccess                  # Apache 伪静态规则（非静态请求统一交 index.php）
├── api.php                    # API 统一入口（RESTful：api.php?route=资源路径；/api/xxx 由 index.php 归一转发）
├── install.php                # 安装向导（四步安装 + install.lock 锁定）
├── config.example.php         # 配置文件示例（config.php 由安装向导生成，不入库）
├── config.php                 # 【安装后生成】数据库与应用配置
├── install.lock               # 【安装后生成】安装完成标志，存在即视为已安装
├── uploads/                   # 【运行时生成】品牌与群头像上传目录（uploads/branding/）
├── sql/
│   ├── schema.sql             # 建表 SQL（users / friend_requests / friendships / messages /
│   │                          #   settings / groups / group_members / group_messages 共 8 张）
│   ├── migrate-v1.1-userid.sql    # v1.0 → v1.1 升级 SQL（userid 与 username 分离，手动导入用）
│   ├── migrate-v1.2-groups-settings.sql # v1.1 → v1.2 升级 SQL（系统设置 + 群聊四张表）
│   └── migrate-v1.3-features.sql  # v1.2 → v1.3 升级 SQL（bio / 会话设置开关 / 消息软删除 / rewrite_enabled）
├── src/                       # 后端核心类（全部被 src/bootstrap.php 加载）
│   ├── bootstrap.php          # 全局引导：环境设置 + 类加载（所有入口第一步 include）
│   ├── Config.php             # 配置加载（点号取值，isInstalled() 检查 install.lock）
│   ├── Db.php                 # PDO 单例（真预处理，会话时区 +08:00）
│   ├── Response.php           # 统一 JSON 响应（code/message/data）
│   ├── AppException.php       # 业务异常（携带 HTTP 状态码 + 业务码）
│   ├── Validator.php          # 参数校验（用户名/邮箱/密码/消息内容等）
│   ├── Auth.php               # 会话认证（登录/登出/requireUser/requireAdmin）
│   ├── Install.php            # 安装状态辅助（install.lock 读写）
│   ├── UserRepository.php     # 用户表数据访问（含 updateProfile 明信片简介）
│   ├── FriendRepository.php   # 好友请求 + 好友关系数据访问（含会话设置、拉黑、红点计数）
│   ├── MessageRepository.php  # 单聊消息数据访问（会话列表置顶/免打扰、增量拉取、审核列表/软删除）
│   ├── SettingRepository.php  # 系统设置数据访问（site_name / site_logo / site_icon / rewrite_enabled）
│   ├── GroupRepository.php    # 群聊 + 群成员数据访问（未读游标、成员管理、群会话设置、群明信片）
│   ├── GroupMessageRepository.php # 群消息数据访问（与单聊同套扩展点）
│   └── Messaging/             # 消息队列扩展点（第一阶段为空实现）
│       ├── MessagePublisherInterface.php
│       ├── NullPublisher.php
│       └── PublisherFactory.php
├── views/                     # 页面 HTML 外壳（PHP 只输出骨架与 boot 数据，不混写业务模板）
│   ├── login.php              # 登录页外壳
│   ├── app.php                # 聊天主界面外壳
│   ├── friends.php            # 通讯录外壳
│   └── admin.php              # 管理后台外壳
├── assets/
│   ├── css/app.css            # Material You 全量样式（demo 原版 + 主题扩展 + v1.2/v1.3 扩展段）
│   ├── js/core.js             # 核心：接口地址集中定义（REWRITE 双模式 URL）/ 请求封装 / multipart 上传 / 主题 / 图标
│   ├── js/widgets.js          # v1.3 共享组件：明信片（Postcard，用户/群通用，含编辑简介与加好友）/ 红点角标工具
│   ├── js/login.js            # 登录页逻辑
│   ├── js/app.js              # 聊天页逻辑（PC + 移动端；单聊/群聊；气泡头像左右布局；@ 提及面板；轮询实时同步；统一设置弹窗；红点）
│   ├── js/friends.js          # 通讯录逻辑（新朋友 / 添加好友 / 我的好友 / 邀请与角标轮询）
│   ├── js/admin.js            # 管理后台逻辑（用户 / 群聊管理 / 系统设置含伪静态开关 / 消息审核；PC + 移动端）
│   ├── js/install.js          # 安装向导逻辑
│   └── img/
│       ├── avatar-default.svg # 统一默认头像（第一阶段所有用户共用）
│       └── favicon.svg
├── docs/
│   ├── API.md                 # 接口文档
│   ├── STRUCTURE.md           # 本文件
│   └── QUEUE-EXTENSION.md     # 消息队列扩展点说明
├── tools/
│   ├── smoke_test.py          # API 冒烟测试（自检，全新环境运行，含 v1.2 群聊/设置用例）
│   ├── smoke_test_v13.py      # v1.3 新特性冒烟测试（41 项断言，已安装环境运行，幂等）
│   └── migrate_v1_1.php       # v1.0 → v1.1 自动迁移（幂等，CLI 执行）
└── README.md
```

## 页面路由（index.php 如何分发）

`index.php` 是页面唯一入口，同时支持 伪静态路径 与 `page` 参数 两种形式（系统设置 `rewrite_enabled` 只决定前端生成哪一种，服务端两种始终可用）：

| 请求（伪静态） | 请求（参数式） | 分发结果 | 访问控制（index.php 服务端执行） |
| --- | --- | --- | --- |
| 未安装访问任意页 | 同左 | 302 → `install.php` | — |
| `/login` | `index.php?page=login` | `views/login.php` | 已登录则 302 回主界面 |
| `/` 或 `/chat` | `index.php` 或 `?page=app` | `views/app.php` | 未登录 302 → 登录页；封禁则销毁会话并带提示跳登录 |
| `/chat/{好友ID}` | `index.php?chat={好友ID}` | `views/app.php`（boot.chat 深链，自动打开该会话） | 同上 |
| `/chat/group-{群ID}` | `index.php?chat=group-{群ID}` | `views/app.php`（深链打开群聊） | 同上 |
| `/friends` | `index.php?page=friends` | `views/friends.php` | 需登录 |
| `/admin` | `index.php?page=admin` | `views/admin.php` | 需登录且 `role=admin`，否则 302 回主界面 |
| 其他路径 | 其他 `?page=xxx` | 兜底为主界面 | 同上 |
| `/api/{资源路径}` | `api.php?route={资源路径}` | api.php 同构分发（伪静态请求由 index.php 设置 `$_GET['route']` 后转发） | 由 api.php 校验 |

伪静态由 `.htaccess`（Apache）或 `router.php`（PHP 内置服务器）把非静态请求交给 index.php 实现；未部署 rewrite 时用参数式 URL 即可，功能完全一致。

## 如何嵌入 / 新增一个页面

页面采用「PHP 外壳 + JS 渲染」模式，与传统 PHP 模板混写完全隔离。新增页面只需三步：

1. **新建外壳** `views/mypage.php`（参照 `views/friends.php`）：

```php
<?php /** @var string $siteName index.php 注入 */ ?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title><?= htmlspecialchars($siteName) ?> · 页面名</title>
  <link rel="stylesheet" href="assets/css/app.css">
  <!-- 字体与其他 head 资源同 demo -->
</head>
<body>
<div id="app"></div>
<script>
  // 仅注入路由信息；业务数据一律走接口
  window.__BOOT__ = <?= json_encode(['page' => 'mypage', 'site' => $siteName], JSON_UNESCAPED_UNICODE) ?>;
</script>
<script src="assets/js/core.js"></script>
<script src="assets/js/mypage.js"></script>
</body>
</html>
```

2. **在 index.php 白名单注册**：把 `mypage` 加入

```php
if (!in_array($page, ['login', 'app', 'friends', 'admin', 'mypage'], true)) {
```

如页面需要额外访问控制（如仅管理员），在 `$user` 校验区仿照 admin 分支添加判断。

3. **新建渲染脚本** `assets/js/mypage.js`：IIFE 内定义 `state` 与 `render()`，数据全部通过 `core.js` 的 `api(API_ROUTES.xxx)` 获取；接口地址统一追加到 `core.js` 顶部的 `API_ROUTES`。

> 前端约定：所有后端数据渲染前必须过 `esc()`；接口地址只在 `core.js` 顶部集中定义；样式复用 `app.css` 既有类（Material You 变量），不引入新框架。

## API 路由约定

`api.php` 单入口 + `route` 参数（RESTful 语义的路径式路由）。伪静态下 `/api/{资源路径}` 由 index.php 归一为 `route` 参数后转发，接口代码只认 `route`：

- 简单资源直接匹配：`auth/login`、`friends`、`messages`、`badges`（v1.3 红点）
- 带参数的资源用正则匹配：`friends/requests/{id}/accept`、`admin/users/{id}/ban`
- 过滤/分页用查询串：`messages?peer_id=2&after_id=100&limit=50`

前端接口地址集中在 `assets/js/core.js` 顶部：`REWRITE`（由页面外壳注入 `__BOOT__.rewrite`）决定生成 `/api/xxx` 还是 `api.php?route=xxx`，两种形式服务端始终同时可用。

新增接口：在 `api.php` 路由分发区按相同模式添加分支；数据访问写入对应 Repository；文档同步更新 `docs/API.md`。

## 数据表设计要点

| 表 | 说明 |
| --- | --- |
| users | id（内部自增主键）、userid（用户ID=登录名，唯一不可重复）、username（展示名，可重复）、email（唯一）、password_hash、role(admin/user)、is_banned(0/1)、avatar（预留，空串=默认头像）、bio（明信片简介，用户可自设）、created_at |
| friend_requests | id、from_user_id、to_user_id、status(pending/accepted/rejected)、created_at、updated_at；(from,to) 唯一 —— 同方向仅一条记录，被拒绝后重新邀请复用该行 |
| friendships | user_id、friend_id、created_at；双向两行方案（A-B 好友存 (A,B) 与 (B,A)），唯一键防重；v1.3 会话设置：is_pinned（置顶）/ is_muted（免打扰）/ is_blacklisted（拉黑） |
| messages | 自增 id（增量拉取游标）、sender_id、receiver_id、content、is_read（已读）、is_deleted（v1.3 消息审核软删除）、status（MQ 投递状态预留）、client_msg_id（幂等键预留）、created_at DATETIME(3) |
| settings | name（主键：site_name / site_logo / site_icon / rewrite_enabled）、value、updated_at；安装后无行时全部走默认值 |
| groups | 自增 id、name、avatar（空串=默认群图标）、description（群简介，明信片展示，v1.3 启用）、owner_id（群主）、status（预留：0 正常 / 1 已解散）、created_at |
| group_members | (group_id, user_id) 唯一；role(owner/member)、last_read_id（群未读游标）、v1.3 会话设置：is_pinned / is_muted / is_blocked（拉黑屏蔽群消息）、joined_at |
| group_messages | 自增 id（增量游标）、group_id、sender_id、content、is_deleted（v1.3 审核软删除）、status（MQ 投递状态预留）、client_msg_id（幂等键预留）、created_at DATETIME(3) |

详细扩展点见 `docs/QUEUE-EXTENSION.md`。
