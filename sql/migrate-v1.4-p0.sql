-- =============================================================
-- IM Chat v1.4（P0）升级脚本（从 v1.3 升级时执行；全新安装无需本文件）
-- 内容：改密版本号 / 密码重置通知 / 消息类型与附件 / 撤回与单侧删除 /
--       附件表 / 群消息单侧删除表 / 邀请码表 / 实时令牌表 / 找回限流表 / 操作日志表
-- 用法：mysql -u<user> -p php_chat < sql/migrate-v1.4-p0.sql
-- 注意：本脚本按「从 v1.3 库执行一次」编写，重复执行 ALTER 语句会报列已存在（可忽略）。
--       所有 P0 配置项存于 settings 表，未写入的键走代码内安全默认值（注册/找回默认关闭）。
-- =============================================================

-- 用户表：密码版本号（改密/重置后旧会话立即失效）与重置通知
ALTER TABLE users
  ADD COLUMN pwd_version       INT UNSIGNED NOT NULL DEFAULT 0 COMMENT '密码版本号（v1.4）：修改/重置密码时 +1，旧会话凭此立即失效' AFTER bio,
  ADD COLUMN last_reset_at     DATETIME     NULL DEFAULT NULL COMMENT '最近一次密码被重置时间（v1.4，站内通知用）' AFTER pwd_version,
  ADD COLUMN reset_notice_seen TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '密码重置通知已读（v1.4）：0 待提示 / 1 无需提示' AFTER last_reset_at;

-- 单聊消息表：消息类型 / 附件 / 撤回 / 单侧删除 / 行变更时间
ALTER TABLE messages
  ADD COLUMN msg_type        VARCHAR(20)  NOT NULL DEFAULT 'text' COMMENT '消息类型（v1.4）：text/image/file' AFTER content,
  ADD COLUMN attachment_id   BIGINT UNSIGNED NULL DEFAULT NULL COMMENT '附件ID（v1.4，attachments 表）' AFTER msg_type,
  ADD COLUMN is_recalled     TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否撤回（v1.4）' AFTER is_deleted,
  ADD COLUMN recalled_at     DATETIME(3)  NULL DEFAULT NULL COMMENT '撤回时间（v1.4）' AFTER is_recalled,
  ADD COLUMN sender_deleted  TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '发送者已删除（v1.4，仅删自己侧）' AFTER recalled_at,
  ADD COLUMN receiver_deleted TINYINT(1)  NOT NULL DEFAULT 0 COMMENT '接收者已删除（v1.4，仅删自己侧）' AFTER sender_deleted,
  ADD COLUMN updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '行变更时间（v1.4，增量同步依据）' AFTER created_at,
  ADD KEY idx_msg_pair_rev (receiver_id, sender_id, id),
  ADD KEY idx_msg_updated (updated_at);

-- 群消息表：与单聊对齐（仅删自己侧由 group_message_deletes 表记录）
ALTER TABLE group_messages
  ADD COLUMN msg_type        VARCHAR(20)  NOT NULL DEFAULT 'text' COMMENT '消息类型（v1.4）：text/image/file' AFTER content,
  ADD COLUMN attachment_id   BIGINT UNSIGNED NULL DEFAULT NULL COMMENT '附件ID（v1.4，attachments 表）' AFTER msg_type,
  ADD COLUMN is_recalled     TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '是否撤回（v1.4）' AFTER is_deleted,
  ADD COLUMN recalled_at     DATETIME(3)  NULL DEFAULT NULL COMMENT '撤回时间（v1.4）' AFTER is_recalled,
  ADD COLUMN updated_at      DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '行变更时间（v1.4）' AFTER created_at,
  ADD KEY idx_gmsg_updated (updated_at);

-- 附件表（uploads/data/{user_id}/{年-月}/ 随机文件名；上传/下载/预览全部走鉴权接口）
CREATE TABLE IF NOT EXISTS attachments (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '附件ID（消息引用）',
  user_id    INT UNSIGNED    NOT NULL COMMENT '上传者用户ID',
  disk_path  VARCHAR(255)    NOT NULL COMMENT '相对 uploads/data/ 的存储路径（含随机文件名）',
  orig_name  VARCHAR(255)    NOT NULL COMMENT '原始文件名（展示用）',
  ext        VARCHAR(16)     NOT NULL COMMENT '扩展名（小写，白名单校验后存储）',
  mime       VARCHAR(100)    NOT NULL COMMENT 'MIME 类型（服务端探测）',
  size       INT UNSIGNED    NOT NULL COMMENT '文件字节数',
  is_image   TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否图片（图片生成缩略图）',
  thumb_name VARCHAR(128)    NULL DEFAULT NULL COMMENT '缩略图文件名（同目录；NULL 表示未生成）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '上传时间',
  PRIMARY KEY (id),
  KEY idx_att_user (user_id),
  CONSTRAINT fk_att_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='消息附件表（v1.4）';

-- 群消息「仅删自己侧」记录表
CREATE TABLE IF NOT EXISTS group_message_deletes (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  message_id BIGINT UNSIGNED NOT NULL COMMENT '群消息ID',
  user_id    INT UNSIGNED    NOT NULL COMMENT '执行删除的成员用户ID（仅影响自己的视图）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '删除时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_gmd_pair (message_id, user_id),
  CONSTRAINT fk_gmd_msg  FOREIGN KEY (message_id) REFERENCES group_messages (id) ON DELETE CASCADE,
  CONSTRAINT fk_gmd_user FOREIGN KEY (user_id)    REFERENCES users (id)         ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群消息单侧删除记录（v1.4）';

-- 注册邀请码表（invite 模式：次数限制 + 有效期限制，可多次使用）
CREATE TABLE IF NOT EXISTS invite_codes (
  id         INT UNSIGNED    NOT NULL AUTO_INCREMENT COMMENT '邀请码ID',
  code       VARCHAR(32)     NOT NULL COMMENT '邀请码（IMCH-XXXX-XXXX，唯一）',
  max_uses   INT UNSIGNED    NOT NULL DEFAULT 10 COMMENT '最大使用次数',
  used_count INT UNSIGNED    NOT NULL DEFAULT 0 COMMENT '已使用次数',
  expires_at DATETIME        NOT NULL COMMENT '有效期截止时间',
  created_by INT UNSIGNED    NULL DEFAULT NULL COMMENT '创建管理员用户ID',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '创建时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_invite_code (code),
  CONSTRAINT fk_invite_creator FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='注册邀请码表（v1.4）';

-- 实时推送连接令牌表（登录态换一次性 token，WebSocket 握手鉴权）
CREATE TABLE IF NOT EXISTS realtime_tokens (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  token      CHAR(64)        NOT NULL COMMENT '一次性连接令牌',
  user_id    INT UNSIGNED    NOT NULL COMMENT '用户ID',
  expires_at DATETIME(3)     NOT NULL COMMENT '过期时间（签发后 5 分钟内有效，用后即删）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '签发时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_rt_token (token),
  KEY idx_rt_expires (expires_at),
  CONSTRAINT fk_rt_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='实时推送连接令牌（v1.4）';

-- 找回密码尝试记录表（限流：同一 IP/账号 15 分钟窗口内尝试次数）
CREATE TABLE IF NOT EXISTS recover_attempts (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  ip         VARCHAR(45)     NOT NULL COMMENT '尝试来源 IP',
  login      VARCHAR(120)    NOT NULL COMMENT '尝试的账号（userid 或邮箱）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '尝试时间',
  PRIMARY KEY (id),
  KEY idx_ra_ip (ip, created_at),
  KEY idx_ra_login (login, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='找回密码尝试记录（v1.4，限流用）';

-- 操作日志表（配置变更 / 密码重置审计）
CREATE TABLE IF NOT EXISTS op_logs (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '日志ID',
  actor_id   INT UNSIGNED    NULL DEFAULT NULL COMMENT '操作人用户ID',
  actor_name VARCHAR(50)     NOT NULL DEFAULT '' COMMENT '操作人名称（冗余防删失）',
  action     VARCHAR(50)     NOT NULL COMMENT '动作标识：settings.update / recover.reset 等',
  target     VARCHAR(120)    NOT NULL DEFAULT '' COMMENT '操作目标',
  detail     TEXT            NULL COMMENT '详情',
  ip         VARCHAR(45)     NOT NULL DEFAULT '' COMMENT '来源 IP',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  PRIMARY KEY (id),
  KEY idx_op_action (action, id),
  KEY idx_op_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='操作日志表（v1.4）';
