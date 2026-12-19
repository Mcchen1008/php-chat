# 文件结构说明

## 目录树

```
php-chat/
├── index.php                  # 页面统一入口（路由分发，见下文「页面路由」）
├── api.php                    # API 统一入口（RESTful：api.php?route=资源路径）
├── install.php                # 安装向导（四步安装 + install.lock 锁定）
├── config.example.php         # 配置文件示例（config.php 由安装向导生成，不入库）
├── config.php                 # 【安装后生成】数据库与应用配置
├── install.lock               # 【安装后生成】安装完成标志，存在即视为已安装
├── sql/
│   ├── schema.sql             # 建表 SQL（users / friend_requests / friendships / messages）
│   └── migrate-v1.1-userid.sql # v1.0 → v1.1 升级 SQL（userid 与 username 分离，手动导入用）
├── src/                       # 后端核心类（全部被 src/bootstrap.php 加载）
│   ├── bootstrap.php          # 全局引导：环境设置 + 类加载（所有入口第一步 include）
│   ├── Config.php             # 配置加载（点号取值，isInstalled() 检查 install.lock）
│   ├── Db.php                 # PDO 单例（真预处理，会话时区 +08:00）
│   ├── Response.php           # 统一 JSON 响应（code/message/data）
│   ├── AppException.php       # 业务异常（携带 HTTP 状态码 + 业务码）
│   ├── Validator.php          # 参数校验（用户名/邮箱/密码/消息内容等）
│   ├── Auth.php               # 会话认证（登录/登出/requireUser/requireAdmin）
│   ├── Install.php            # 安装状态辅助（install.lock 读写）
│   ├── UserRepository.php     # 用户表数据访问
│   ├── FriendRepository.php   # 好友请求 + 好友关系数据访问
│   ├── MessageRepository.php  # 消息数据访问（含会话列表、增量拉取）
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
│   ├── css/app.css            # Material You 全量样式（demo 原版 + 明暗主题扩展）
│   ├── js/core.js             # 核心：接口地址集中定义 / 请求封装 / 主题 / 图标 / 工具
│   ├── js/login.js            # 登录页逻辑
│   ├── js/app.js              # 聊天页逻辑（PC + 移动端）
│   ├── js/friends.js          # 通讯录逻辑（新朋友独立页面 / 添加好友 / 我的好友）
│   ├── js/admin.js            # 管理后台逻辑（创建 / 点击编辑 / 封禁 / 解封）
│   ├── js/install.js          # 安装向导逻辑
│   └── img/
│       ├── avatar-default.svg # 统一默认头像（第一阶段所有用户共用）
│       └── favicon.svg
├── docs/
│   ├── API.md                 # 接口文档
│   ├── STRUCTURE.md           # 本文件
│   └── QUEUE-EXTENSION.md     # 消息队列扩展点说明
├── tools/
│   ├── smoke_test.py          # API 冒烟测试（自检，全新环境运行）
│   └── migrate_v1_1.php       # v1.0 → v1.1 自动迁移（幂等，CLI 执行）
└── README.md
```

## 页面路由（index.php 如何分发）

`index.php` 是页面唯一入口，按 `page` 参数分发到 `views/` 下的外壳文件：

| 请求 | 分发结果 | 访问控制（index.php 服务端执行） |
| --- | --- | --- |
| 未安装访问任意页 | 302 → `install.php` | — |
| `index.php?page=login` | `views/login.php` | 已登录则 302 回主界面 |
| `index.php` 或 `?page=app` | `views/app.php` | 未登录 302 → 登录页；封禁则销毁会话并带提示跳登录 |
| `index.php?chat={好友ID}` | `views/app.php`（boot.chat 深链，自动打开该会话） | 同上 |
| `index.php?page=friends` | `views/friends.php` | 需登录 |
| `index.php?page=admin` | `views/admin.php` | 需登录且 `role=admin`，否则 302 回主界面 |
| 其他 `?page=xxx` | 兜底为主界面 | 同上 |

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

`api.php` 单入口 + `route` 参数（RESTful 语义的路径式路由）：

- 简单资源直接匹配：`auth/login`、`friends`、`messages`
- 带参数的资源用正则匹配：`friends/requests/{id}/accept`、`admin/users/{id}/ban`
- 过滤/分页用查询串：`messages?peer_id=2&after_id=100&limit=50`

新增接口：在 `api.php` 路由分发区按相同模式添加分支；数据访问写入对应 Repository；文档同步更新 `docs/API.md`。

## 数据表设计要点

| 表 | 说明 |
| --- | --- |
| users | id（内部自增主键）、userid（用户ID=登录名，唯一不可重复）、username（展示名，可重复）、email（唯一）、password_hash、role(admin/user)、is_banned(0/1)、avatar（预留，空串=默认头像）、created_at |
| friend_requests | id、from_user_id、to_user_id、status(pending/accepted/rejected)、created_at、updated_at；(from,to) 唯一 —— 同方向仅一条记录，被拒绝后重新邀请复用该行 |
| friendships | user_id、friend_id、created_at；双向两行方案（A-B 好友存 (A,B) 与 (B,A)），"我的好友"单条件可查，唯一键防重 |
| messages | 自增 id（增量拉取游标）、sender_id、receiver_id、content、is_read（已读预留）、status（MQ 投递状态预留）、client_msg_id（幂等键预留）、created_at DATETIME(3) |

详细扩展点见 `docs/QUEUE-EXTENSION.md`。
