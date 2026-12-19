# PHP Chat 项目结构与部署说明

PHP 8.4 + MySQL（PDO 预处理）实现的聊天站：安装向导、用户系统、好友系统、单聊、群聊、管理后台（用户管理 / 消息审核 / 系统设置）、明信片页面。前端为无框架 SPA（Material You 风格，明暗主题），每 2 秒轮询异步同步新消息与小红点。

## 目录结构

```
php-chat/
├── install.php            # 安装向导（4 步：欢迎检测→数据库→建表写配置→管理员→install.lock）
├── index.php              # 前端控制器：API 分发 + SPA 页面外壳（伪静态 / ?p= 双兼容）
├── router.php             # PHP 内置服务器路由（php -S 127.0.0.1:8090 router.php）
├── .htaccess              # Apache 伪静态规则
├── config.php             # 由安装向导生成（不入库，模板见 config.example.php）
├── install.lock           # 安装完成标记（不入库，删除后可重装）
├── includes/
│   ├── bootstrap.php      # 配置加载 / PDO 连接 / Session / 设置载入 / 封禁拦截
│   ├── helpers.php        # JSON 输出、设置读写、URL 生成（page_url / api_url）
│   └── auth.php           # current_user / require_login / require_admin（含封禁踢出）
├── api/                   # 接口模块，每个文件一个业务域（详见 docs/API.md）
│   ├── auth.php  users.php  friends.php  messages.php
│   ├── groups.php  admin.php  upload.php
├── sql/
│   └── schema.sql         # 全部建表 SQL（users/friend_requests/friends/groups/group_members/messages/settings）
├── assets/
│   ├── css/app.css        # Material You 主题（CSS 变量、明暗、响应式）
│   ├── css/install.css    # 安装向导样式
│   ├── js/core.js         # SPA 核心：路由、api()、同步轮询、小红点、主题、弹窗、封禁踢出
│   ├── js/views.js        # 登录注册 / 消息列表 / 聊天窗口（@提及面板、统一设置弹窗）
│   └── js/views2.js       # 通讯录 / 新朋友 / 添加好友 / 明信片 / 我的 / 管理后台三页
│   └── img/logo.svg       # 默认站点图标
├── docs/
│   ├── API.md             # 接口文档
│   └── STRUCTURE.md       # 本文件
└── uploads/               # 头像 / 群头像 / 站点图标上传目录（不入库）
```

## 数据表设计要点

- `users.userid` 登录名（唯一，3-30 位字母数字下划线短横线）；`users.username` 公开展示名（可重复）。
- `friends.user_id → friend_id` 双向各一行；`is_pinned / is_muted / is_blocked` 是 user 对 friend 的会话设置。拉黑后发送接口直接拒绝对方的新消息。
- `groups` + `group_members`（role: owner/admin/member；`last_read_id` 用于群未读计数）。
- `messages.scope` 区分单聊/群聊；自增 `id` + `after` 增量参数 = 消息队列扩展点；`is_deleted` 审核软删除。
- `settings` 键值表：`site_name` / `site_icon` / `rewrite_enabled`。
- `friend_requests.status`：pending / accepted / rejected；被拒绝后允许再次申请。

## 部署

### 要求
- PHP ≥ 8.0（推荐 8.4），扩展：pdo_mysql、session、mbstring（可选）
- MySQL 5.7+ / MariaDB 10.4+
- Web 根目录指向项目根

### Nginx 伪静态（Apache 已附 .htaccess，无需配置）

```nginx
location / {
    if (!-e $request_filename) {
        rewrite ^ /index.php last;
    }
}
```

### 安装流程
1. 浏览器访问 `install.php` → 环境检测（PHP 版本 / PDO / 目录可写）
2. 填写数据库信息（可勾选「数据库不存在时自动创建」）→ 测试连接
3. 自动执行 `sql/schema.sql` 建表 + 生成 `config.php`
4. 设置管理员账号与网站名称 → 生成 `install.lock`，完成
5. 用管理员账号登录后，右上侧栏「管理后台 → 系统设置」可随时修改网站名称、上传网站图标、切换伪静态开关

### 伪静态开关
- **开启**（默认）：前端生成 `/app/chats`、`/api/xxx` 形式 URL，需服务器支持 URL 重写（Apache mod_rewrite + 本项目 .htaccess，或上方 Nginx 规则，或 PHP 内置服务器 + router.php）。
- **关闭**：前端生成 `/index.php?p=app/chats`、`/index.php?api=xxx` 形式，任何环境可用。
- 两种形式服务端始终同时兼容，开关只决定前端生成哪一种；保存设置刷新页面后生效。

### 开发环境快速启动（免 root，本项目沙箱实测用法）

```bash
# MariaDB（数据目录在项目外 .data/）
mariadb-install-db --datadir=.data/mysql
mariadbd --socket=.data/mysql.sock --port=3307 --datadir=.data/mysql &

# PHP 内置服务器（支持伪静态）
php -S 127.0.0.1:8090 router.php
```

## 关键交互说明

- **异步同步**：前端每 2 秒调用 `/api/messages/sync`。返回：全局小红点角标（消息 / 好友邀请）、会话列表指纹 `ver`（变化即刷新列表）、当前打开会话的增量消息（`after` 之后）。收到新消息自动滚动、自动标记已读。
- **聊天气泡头像**：微信式布局——别人的消息头像在左侧、气泡在左；自己的消息头像在右侧、气泡在右（`.msg-row.mine { flex-direction: row-reverse }`）。群聊中他人消息在气泡上方显示发送者名称。
- **@ 提及（群聊）**：输入 `@` 立即弹出成员面板，继续输入即时按展示名/登录名过滤；`↑` `↓` 选择、`Enter` 确认（消息中的 `@名字` 高亮显示）。
- **统一设置按钮**：聊天窗口右上角仅一个 ⚙ 按钮，弹出设置窗口：
  - 群聊：上半部分为群信息与设置（头像上传 / 群名 / 简介，群主与群管理员可编辑）、成员列表（身份标签、移出、设为管理员）、邀请好友入群；下半部分为置顶 / 免打扰开关与退出群聊。
  - 好友：上半部分为好友信息与名片入口；下半部分为置顶 / 免打扰 / 拉黑开关与删除好友。
- **明信片页面**：用户与群聊均有（`/app/postcard/u/{id}`、`/app/postcard/g/{id}`），展示头像、名称、简介；底部为「加好友」（用户）或「加入群聊」（群聊）。自己的明信片可直接编辑头像、展示名与简介。
- **小红点**：底部/侧栏「消息」显示未读总数角标，「通讯录」显示待处理好友邀请角标；消息列表行内亦有单会话未读数（免打扰显示 🔕、置顶显示 📌）。
- **封禁流程**：管理员封禁后，该用户的下一次轮询（≤2 秒）返回 403 `code:"banned"`，前端立即销毁本地状态并跳转登录页；再次登录时表单上方提示「账号已被封禁，如有疑问请联系管理员」。
- **消息审核**：管理员可按单聊/群聊筛选、按内容与发送者搜索，删除为软删除（用户端不再展示），支持恢复。
- **移动端**：≤900px 自动切换为底部导航布局；管理员账号在移动端同样显示「管理」入口，管理后台完整可用。

## 消息队列 / 推送扩展点（第一阶段未接入）

1. 拉取协议：`list / sync` 均基于自增 `id` + `after` 增量参数，切换为 MQ 广播或 WebSocket 推送时数据结构不变。
2. 已读位点：单聊用 `messages.is_read`，群聊用 `group_members.last_read_id`，可直接用于推送侧的会话未读计算。
3. 软删除：`is_deleted` 字段在所有读取路径统一过滤，审核动作对实时通道同样生效（推送前检查即可）。
4. 接入建议：`send` 落库后向队列投递 `{message_id}` 事件，推送服务消费后按会话成员分发给在线连接；`sync` 保留作为降级通道。
