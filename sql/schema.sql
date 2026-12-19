-- =============================================================
-- IM Chat 建表脚本（安装向导会自动执行，也可手动导入）
-- 引擎 InnoDB，字符集 utf8mb4；时间字段统一按会话时区 +08:00 写入
-- 扩展点说明见 docs/QUEUE-EXTENSION.md
-- =============================================================

-- 用户表
-- v1.1 起「登录ID」与「展示名」分离：
--   userid   = 用户ID（登录名，全局唯一不可重复，登录凭据之一）
--   username = 用户名（公开展示名，可重复，聊天与列表中展示）
CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED     NOT NULL AUTO_INCREMENT COMMENT '内部主键（自增，消息/好友外键引用，可作为拉取游标）',
  userid        VARCHAR(32)      NOT NULL COMMENT '用户ID（登录名，唯一不可重复，仅字母/数字/下划线）',
  username      VARCHAR(50)      NOT NULL COMMENT '用户名（公开展示名，可重复）',
  email         VARCHAR(120)     NOT NULL COMMENT '邮箱（登录凭据之一，唯一）',
  password_hash VARCHAR(255)     NOT NULL COMMENT '密码哈希（password_hash 生成，password_verify 校验）',
  role          ENUM('admin','user') NOT NULL DEFAULT 'user' COMMENT '角色：admin 管理员 / user 普通用户',
  is_banned     TINYINT(1)       NOT NULL DEFAULT 0 COMMENT '是否封禁：0 正常 / 1 封禁（登录、发言、好友操作均在接口层校验）',
  avatar        VARCHAR(255)     NOT NULL DEFAULT '' COMMENT '头像URL（第一阶段预留，空串表示统一默认头像）',
  bio           VARCHAR(300)     NOT NULL DEFAULT '' COMMENT '简介（明信片页展示；用户可在自己的明信片页修改，v1.3）',
  created_at    DATETIME         NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '注册时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_users_userid (userid),
  UNIQUE KEY uk_users_email (email),
  KEY idx_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='用户表';

-- 好友请求表
CREATE TABLE IF NOT EXISTS friend_requests (
  id           INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '请求ID',
  from_user_id INT UNSIGNED NOT NULL COMMENT '发起方用户ID',
  to_user_id   INT UNSIGNED NOT NULL COMMENT '接收方用户ID',
  status       ENUM('pending','accepted','rejected') NOT NULL DEFAULT 'pending' COMMENT '状态：待处理/已接受/已拒绝',
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '发起时间',
  updated_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '状态更新时间（扩展点：审计与增量同步）',
  PRIMARY KEY (id),
  UNIQUE KEY uk_request_pair (from_user_id, to_user_id) COMMENT '同一方向仅一条请求记录，重新邀请时复用此行',
  KEY idx_request_to (to_user_id, status) COMMENT '查询“别人发给我的邀请”',
  KEY idx_request_from (from_user_id, status) COMMENT '查询“我发出的邀请”',
  CONSTRAINT fk_request_from FOREIGN KEY (from_user_id) REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_request_to   FOREIGN KEY (to_user_id)   REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='好友请求表';

-- 好友关系表（双向两行：A 与 B 成为好友时插入 (A,B) 与 (B,A) 两行）
-- v1.3 新增会话设置：is_pinned 置顶 / is_muted 免打扰 / is_blacklisted 拉黑（均为 user 对 friend 的本地设置）
CREATE TABLE IF NOT EXISTS friendships (
  id             INT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '关系ID',
  user_id        INT UNSIGNED NOT NULL COMMENT '归属用户ID',
  friend_id      INT UNSIGNED NOT NULL COMMENT '好友用户ID',
  is_pinned      TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '会话置顶：0 否 / 1 置顶（会话列表排序靠前）',
  is_muted       TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '免打扰：0 否 / 1 开启（不计入未读红点，角标变灰色圆点）',
  is_blacklisted TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '拉黑：0 否 / 1 拉黑（会话从列表隐藏，双方接口层拒收新消息）',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '成为好友的时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_friendship_pair (user_id, friend_id) COMMENT '防重复添加',
  KEY idx_friendship_friend (friend_id) COMMENT '支持反向校验“是否好友”',
  CONSTRAINT fk_friendship_user   FOREIGN KEY (user_id)   REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_friendship_friend FOREIGN KEY (friend_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='好友关系表';

-- 单聊消息表
CREATE TABLE IF NOT EXISTS messages (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '消息ID（自增，增量拉取游标：?after_id=N）',
  sender_id     INT UNSIGNED    NOT NULL COMMENT '发送者用户ID',
  receiver_id   INT UNSIGNED    NOT NULL COMMENT '接收者用户ID',
  content       TEXT            NOT NULL COMMENT '消息内容（纯文本，前端统一转义渲染）',
  is_read       TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '已读状态：0 未读 / 1 已读（已读回执扩展点）',
  is_deleted    TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '审核软删除：0 正常 / 1 已删除（管理员消息审核，删除后聊天侧不再展示，v1.3）',
  status        TINYINT         NOT NULL DEFAULT 0 COMMENT '投递状态（扩展点）：0 正常 / 1 待推送 / 2 已推送，供消息队列 outbox 使用',
  client_msg_id VARCHAR(64)     DEFAULT NULL COMMENT '客户端幂等ID（扩展点：断线重发、MQ 生产端去重）',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '发送时间（毫秒精度）',
  PRIMARY KEY (id),
  KEY idx_msg_pair (sender_id, receiver_id, id) COMMENT '会话消息按 id 范围查询',
  KEY idx_msg_receiver_read (receiver_id, is_read) COMMENT '未读数统计',
  UNIQUE KEY uk_msg_client (client_msg_id) COMMENT '幂等去重',
  CONSTRAINT fk_msg_sender   FOREIGN KEY (sender_id)   REFERENCES users (id) ON DELETE CASCADE,
  CONSTRAINT fk_msg_receiver FOREIGN KEY (receiver_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='单聊消息表';

-- =============================================================
-- v1.2 新增：系统设置 / 群聊
-- =============================================================

-- 系统设置表（键值对：站点名称、Logo、浏览器图标、伪静态开关等，管理员后台维护）
CREATE TABLE IF NOT EXISTS settings (
  name       VARCHAR(50)  NOT NULL COMMENT '设置键（site_name / site_logo / site_icon / rewrite_enabled）',
  value      TEXT         NOT NULL COMMENT '设置值（文本或资源 URL）',
  updated_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP COMMENT '更新时间',
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='系统设置表';

-- 群聊表
CREATE TABLE IF NOT EXISTS `groups` (
  id          BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '群ID（自增，增量拉取游标之一）',
  name        VARCHAR(64)     NOT NULL COMMENT '群名称',
  avatar      VARCHAR(255)    NOT NULL DEFAULT '' COMMENT '群头像URL（空串表示默认群图标）',
  description VARCHAR(255)    NOT NULL DEFAULT '' COMMENT '群简介（预留）',
  owner_id    INT UNSIGNED    NOT NULL COMMENT '群主用户ID',
  status      TINYINT         NOT NULL DEFAULT 0 COMMENT '状态（扩展点）：0 正常 / 1 已解散',
  created_at  DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (id),
  KEY idx_groups_owner (owner_id),
  CONSTRAINT fk_groups_owner FOREIGN KEY (owner_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群聊表';

-- 群成员表（last_read_id 为群消息未读数游标：unread = 群内 id > last_read_id 的消息数）
-- v1.3 新增群会话设置：is_pinned 置顶 / is_muted 免打扰 / is_blocked 拉黑（屏蔽群消息，均为成员对群的本地设置）
CREATE TABLE IF NOT EXISTS group_members (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '成员记录ID',
  group_id     BIGINT UNSIGNED NOT NULL COMMENT '群ID',
  user_id      INT UNSIGNED    NOT NULL COMMENT '成员用户ID',
  role         ENUM('owner','member') NOT NULL DEFAULT 'member' COMMENT '群内角色：群主 / 成员',
  is_pinned    TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '会话置顶：0 否 / 1 置顶',
  is_muted     TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '免打扰：0 否 / 1 开启',
  is_blocked   TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '拉黑（屏蔽该群消息）：0 否 / 1 屏蔽',
  last_read_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '已读游标（该成员已读到的最大群消息ID）',
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '入群时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_group_member (group_id, user_id) COMMENT '同一用户在群内仅一行',
  KEY idx_member_user (user_id),
  CONSTRAINT fk_gm_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_gm_user  FOREIGN KEY (user_id)  REFERENCES users (id)    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群成员表';

-- 群消息表（扩展点设计与单聊 messages 一致：自增 id 游标 + status 投递状态机 + client_msg_id 幂等）
CREATE TABLE IF NOT EXISTS group_messages (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '群消息ID（自增，增量拉取游标：?after_id=N）',
  group_id      BIGINT UNSIGNED NOT NULL COMMENT '群ID',
  sender_id     INT UNSIGNED    NOT NULL COMMENT '发送者用户ID',
  content       TEXT            NOT NULL COMMENT '消息内容（纯文本，前端统一转义渲染）',
  is_deleted    TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '审核软删除：0 正常 / 1 已删除（管理员消息审核，v1.3）',
  status        TINYINT         NOT NULL DEFAULT 0 COMMENT '投递状态（扩展点）：0 正常 / 1 待推送 / 2 已推送',
  client_msg_id VARCHAR(64)     DEFAULT NULL COMMENT '客户端幂等ID（扩展点：断线重发、MQ 生产端去重）',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '发送时间（毫秒精度）',
  PRIMARY KEY (id),
  KEY idx_gmsg_group (group_id, id) COMMENT '群消息按 id 范围查询',
  UNIQUE KEY uk_gmsg_client (client_msg_id) COMMENT '幂等去重',
  CONSTRAINT fk_gmsg_group  FOREIGN KEY (group_id)  REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_gmsg_sender FOREIGN KEY (sender_id) REFERENCES users (id)    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群消息表';
