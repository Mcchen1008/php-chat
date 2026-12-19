-- ============================================================
-- PHP Chat 建表 SQL（UTF8MB4 / InnoDB）
-- 由 install.php 自动执行，也可手动导入
-- ============================================================

-- 用户表：userid 为登录名（唯一），username 为公开展示名（可重复）
CREATE TABLE IF NOT EXISTS users (
  id            INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  userid        VARCHAR(50)  NOT NULL UNIQUE COMMENT '登录名，不可重复',
  username      VARCHAR(50)  NOT NULL COMMENT '公开展示名，可重复',
  email         VARCHAR(120) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role          ENUM('admin','user') NOT NULL DEFAULT 'user',
  is_banned     TINYINT(1)   NOT NULL DEFAULT 0,
  avatar        VARCHAR(255) NOT NULL DEFAULT '' COMMENT '头像URL，空则前端用首字母色块',
  bio           VARCHAR(300) NOT NULL DEFAULT '' COMMENT '明信片简介',
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 好友邀请表
CREATE TABLE IF NOT EXISTS friend_requests (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  from_user_id INT UNSIGNED NOT NULL,
  to_user_id   INT UNSIGNED NOT NULL,
  message      VARCHAR(200) NOT NULL DEFAULT '',
  status       ENUM('pending','accepted','rejected') NOT NULL DEFAULT 'pending',
  created_at   DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_to (to_user_id, status),
  INDEX idx_from (from_user_id, status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 好友关系表（双向各一行；is_pinned/is_muted/is_blocked 为 user 对 friend 的会话设置）
CREATE TABLE IF NOT EXISTS friends (
  id         INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  user_id    INT UNSIGNED NOT NULL,
  friend_id  INT UNSIGNED NOT NULL,
  is_pinned  TINYINT(1)   NOT NULL DEFAULT 0,
  is_muted   TINYINT(1)   NOT NULL DEFAULT 0,
  is_blocked TINYINT(1)   NOT NULL DEFAULT 0,
  created_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_pair (user_id, friend_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 群聊表
CREATE TABLE IF NOT EXISTS groups (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name        VARCHAR(80)  NOT NULL,
  owner_id    INT UNSIGNED NOT NULL,
  avatar      VARCHAR(255) NOT NULL DEFAULT '',
  description VARCHAR(300) NOT NULL DEFAULT '' COMMENT '群明信片简介',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 群成员表（role: owner/admin/member；last_read_id 用于群未读计数，是消息队列增量拉取的扩展点）
CREATE TABLE IF NOT EXISTS group_members (
  id           INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  group_id     INT UNSIGNED NOT NULL,
  user_id      INT UNSIGNED NOT NULL,
  role         ENUM('owner','admin','member') NOT NULL DEFAULT 'member',
  is_pinned    TINYINT(1)   NOT NULL DEFAULT 0,
  is_muted     TINYINT(1)   NOT NULL DEFAULT 0,
  last_read_id INT UNSIGNED NOT NULL DEFAULT 0,
  joined_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uk_gu (group_id, user_id),
  INDEX idx_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 消息表（scope 区分单聊/群聊；自增 id + after 增量参数为消息队列/推送扩展预留）
CREATE TABLE IF NOT EXISTS messages (
  id          INT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  scope       ENUM('private','group') NOT NULL,
  sender_id   INT UNSIGNED NOT NULL,
  receiver_id INT UNSIGNED NULL COMMENT '单聊：接收者',
  group_id    INT UNSIGNED NULL COMMENT '群聊：群ID',
  content     TEXT         NOT NULL,
  is_read     TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '单聊已读状态',
  is_deleted  TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '消息审核软删除',
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_priv (receiver_id, sender_id, id),
  INDEX idx_grp (group_id, id),
  INDEX idx_sender (sender_id, id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 站点设置表（键值对：site_name / site_icon / rewrite_enabled ...）
CREATE TABLE IF NOT EXISTS settings (
  skey   VARCHAR(60) NOT NULL PRIMARY KEY,
  svalue TEXT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
