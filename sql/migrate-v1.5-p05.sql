-- =============================================================
-- IM Chat v1.5（P0.5）升级脚本（从 v1.4 升级时执行；全新安装无需本文件）
-- 内容：邮箱验证（users 字段）、邮件发送日志表、邮箱验证码表
-- 用法：mysql -u<user> -p php_chat < sql/migrate-v1.5-p05.sql
-- 注意：本脚本按「从 v1.4 库执行一次」编写，重复执行 ALTER 语句会报列已存在（可忽略）。
--       邮件 / chat-server 全部配置项存于 settings 表，未写入的键走代码内安全默认值
--       （SMTP 未配置不启用业务、离线邮件默认关闭、chat-server 未部署不启用）。
-- =============================================================

-- 用户表：邮箱验证状态 + 最近活跃时间（离线邮件聚合窗口判断）
ALTER TABLE users
  ADD COLUMN email_verified TINYINT(1)  NOT NULL DEFAULT 1 COMMENT '邮箱已验证（v1.5）：注册邮箱验证开启时新用户为 0' AFTER last_reset_at,
  ADD COLUMN last_seen_at   DATETIME    NULL DEFAULT NULL COMMENT '最近活跃时间（v1.5，离线消息邮件判断用）' AFTER email_verified;

-- 邮件发送日志表（通道 / 收件人 / 模板 / 成功失败 / 失败原因）
CREATE TABLE IF NOT EXISTS mail_logs (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '日志ID',
  channel    VARCHAR(20)     NOT NULL DEFAULT 'direct' COMMENT '发送通道：direct / chatserver',
  template   VARCHAR(50)     NOT NULL DEFAULT '' COMMENT '邮件模板键',
  to_email   VARCHAR(120)    NOT NULL COMMENT '收件人邮箱',
  subject    VARCHAR(255)    NOT NULL DEFAULT '' COMMENT '邮件主题',
  status     VARCHAR(10)     NOT NULL DEFAULT 'failed' COMMENT 'success / failed / skipped',
  error      VARCHAR(500)    NULL DEFAULT NULL COMMENT '失败原因',
  ip         VARCHAR(45)     NOT NULL DEFAULT '' COMMENT '触发来源 IP',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '发送时间',
  PRIMARY KEY (id),
  KEY idx_ml_to (to_email, created_at),
  KEY idx_ml_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='邮件发送日志表（v1.5）';

-- 邮箱验证码 / 令牌表（一次性、过期、失败锁定；注册验证 / 改密验证 / 邮件找回密码）
CREATE TABLE IF NOT EXISTS email_verifications (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  purpose    VARCHAR(30)     NOT NULL COMMENT '用途：register / password_change / password_reset',
  user_id    INT UNSIGNED    NULL DEFAULT NULL COMMENT '关联用户ID',
  email      VARCHAR(120)    NOT NULL COMMENT '收件邮箱',
  code_hash  CHAR(64)        NOT NULL COMMENT '验证码/令牌哈希（sha256，不存明文）',
  attempts   TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '已失败尝试次数（达阈值作废）',
  expires_at DATETIME        NOT NULL COMMENT '过期时间',
  used_at    DATETIME        NULL DEFAULT NULL COMMENT '使用时间（非空即已消费）',
  ip         VARCHAR(45)     NOT NULL DEFAULT '' COMMENT '签发来源 IP',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '签发时间',
  PRIMARY KEY (id),
  KEY idx_ev_email (email, purpose, created_at),
  KEY idx_ev_user (user_id, purpose),
  CONSTRAINT fk_ev_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='邮箱验证码表（v1.5，一次性令牌）';
