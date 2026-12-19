-- =============================================================
-- IM Chat v1.3 升级脚本（从 v1.2 升级时执行；全新安装无需本文件）
-- 内容：明信片简介 / 会话置顶·免打扰·拉黑 / 消息审核软删除
-- 用法：mysql -u<user> -p php_chat < sql/migrate-v1.3-features.sql
-- =============================================================

-- 用户表：简介（明信片页展示，用户可自行修改）
ALTER TABLE users
  ADD COLUMN bio VARCHAR(300) NOT NULL DEFAULT '' COMMENT '简介（明信片页展示，v1.3）' AFTER avatar;

-- 好友关系表：会话设置（置顶 / 免打扰 / 拉黑）
ALTER TABLE friendships
  ADD COLUMN is_pinned      TINYINT(1) NOT NULL DEFAULT 0 COMMENT '会话置顶（v1.3）' AFTER friend_id,
  ADD COLUMN is_muted       TINYINT(1) NOT NULL DEFAULT 0 COMMENT '免打扰（v1.3）' AFTER is_pinned,
  ADD COLUMN is_blacklisted TINYINT(1) NOT NULL DEFAULT 0 COMMENT '拉黑（v1.3）' AFTER is_muted;

-- 群成员表：群会话设置（置顶 / 免打扰 / 拉黑屏蔽）
ALTER TABLE group_members
  ADD COLUMN is_pinned  TINYINT(1) NOT NULL DEFAULT 0 COMMENT '会话置顶（v1.3）' AFTER role,
  ADD COLUMN is_muted   TINYINT(1) NOT NULL DEFAULT 0 COMMENT '免打扰（v1.3）' AFTER is_pinned,
  ADD COLUMN is_blocked TINYINT(1) NOT NULL DEFAULT 0 COMMENT '拉黑屏蔽群消息（v1.3）' AFTER is_muted;

-- 单聊消息表：审核软删除标记
ALTER TABLE messages
  ADD COLUMN is_deleted TINYINT(1) NOT NULL DEFAULT 0 COMMENT '审核软删除（v1.3）' AFTER is_read;

-- 群消息表：审核软删除标记
ALTER TABLE group_messages
  ADD COLUMN is_deleted TINYINT(1) NOT NULL DEFAULT 0 COMMENT '审核软删除（v1.3）' AFTER content;

-- 系统设置：伪静态开关（默认开启；两种 URL 形式服务端始终同时可用）
INSERT INTO settings (name, value) VALUES ('rewrite_enabled', '1')
  ON DUPLICATE KEY UPDATE value = VALUES(value);
