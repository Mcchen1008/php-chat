-- =============================================================
-- IM Chat v1.0 → v1.1 升级迁移：用户ID（userid）与用户名（username）分离
--
-- 背景：v1.0 的 username 同时承担「登录名」与「展示名」；
--       v1.1 起拆分为两个字段：
--         userid   = 用户ID（登录名，全局唯一不可重复）
--         username = 用户名（公开展示名，可重复）
-- 兼容策略：老用户的 userid 直接取原 username，登录方式不变。
--
-- 用法：mysql -u<用户> -p <库名> < sql/migrate-v1.1-userid.sql
--       或使用自动迁移：php tools/migrate_v1_1.php（推荐，幂等可重复执行）
-- 注意：本文件只应执行一次；tools/migrate_v1_1.php 会自动检测是否已迁移。
-- =============================================================

-- 1) 增加 userid 列（先给空串默认值，便于回填老数据）
ALTER TABLE users
  ADD COLUMN userid VARCHAR(32) NOT NULL DEFAULT '' COMMENT '用户ID（登录名，唯一不可重复，仅字母/数字/下划线）' AFTER id;

-- 2) 老用户登录名沿用原用户名（v1.0 username 全局唯一，回填不会冲突）
UPDATE users SET userid = username WHERE userid = '';

-- 3) 约束调整：username 去唯一键（展示名可重复），userid 加唯一键
ALTER TABLE users
  DROP INDEX uk_users_username,
  ADD UNIQUE KEY uk_users_userid (userid),
  ADD KEY idx_users_username (username),
  MODIFY username VARCHAR(50) NOT NULL COMMENT '用户名（公开展示名，可重复）';
