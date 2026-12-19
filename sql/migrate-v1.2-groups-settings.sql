-- =============================================================
-- IM Chat v1.2 迁移脚本：系统设置 + 群聊
-- 适用：从 v1.1 升级（v1.1 及之前版本已建好 users / friend_requests / friendships / messages）
-- 用法：mariadb -u<用户> -p<密码> <库名> < sql/migrate-v1.2-groups-settings.sql
-- 全新安装无需执行本文件（install.php 会直接执行完整 schema.sql）
-- =============================================================

-- 系统设置表（站点名称、Logo、浏览器图标等）
CREATE TABLE IF NOT EXISTS settings (
  name       VARCHAR(50)  NOT NULL COMMENT '设置键（site_name / site_logo / site_icon）',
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

-- 群成员表
CREATE TABLE IF NOT EXISTS group_members (
  id           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '成员记录ID',
  group_id     BIGINT UNSIGNED NOT NULL COMMENT '群ID',
  user_id      INT UNSIGNED    NOT NULL COMMENT '成员用户ID',
  role         ENUM('owner','member') NOT NULL DEFAULT 'member' COMMENT '群内角色：群主 / 成员',
  last_read_id BIGINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '已读游标（该成员已读到的最大群消息ID）',
  created_at   DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '入群时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_group_member (group_id, user_id) COMMENT '同一用户在群内仅一行',
  KEY idx_member_user (user_id),
  CONSTRAINT fk_gm_group FOREIGN KEY (group_id) REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_gm_user  FOREIGN KEY (user_id)  REFERENCES users (id)    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群成员表';

-- 群消息表
CREATE TABLE IF NOT EXISTS group_messages (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '群消息ID（自增，增量拉取游标：?after_id=N）',
  group_id      BIGINT UNSIGNED NOT NULL COMMENT '群ID',
  sender_id     INT UNSIGNED    NOT NULL COMMENT '发送者用户ID',
  content       TEXT            NOT NULL COMMENT '消息内容（纯文本，前端统一转义渲染）',
  status        TINYINT         NOT NULL DEFAULT 0 COMMENT '投递状态（扩展点）：0 正常 / 1 待推送 / 2 已推送',
  client_msg_id VARCHAR(64)     DEFAULT NULL COMMENT '客户端幂等ID（扩展点：断线重发、MQ 生产端去重）',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '发送时间（毫秒精度）',
  PRIMARY KEY (id),
  KEY idx_gmsg_group (group_id, id) COMMENT '群消息按 id 范围查询',
  UNIQUE KEY uk_gmsg_client (client_msg_id) COMMENT '幂等去重',
  CONSTRAINT fk_gmsg_group  FOREIGN KEY (group_id)  REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_gmsg_sender FOREIGN KEY (sender_id) REFERENCES users (id)    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群消息表';
