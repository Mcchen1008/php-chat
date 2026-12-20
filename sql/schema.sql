-- =============================================================
-- IM Chat 建表脚本（安装向导会自动执行，也可手动导入）
-- 引擎 InnoDB，字符集 utf8mb4；时间字段统一按会话时区 +08:00 写入
-- 扩展点说明见 docs/QUEUE-EXTENSION.md
-- v1.4（P0）：新增 改密版本号/密码重置通知（users）、消息类型/附件/撤回/单侧删除
--           （messages / group_messages）、附件表、群消息单侧删除表、邀请码表、
--           实时推送令牌表、找回限流表、操作日志表
-- v1.5（P0.5）：users 新增 email_verified / last_seen_at；新增 邮件发送日志表、
--           邮箱验证码表（注册验证 / 改密验证 / 邮件找回密码）
-- 存量升级：v1.4 → v1.5 见 sql/migrate-v1.5-p05.sql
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
  pwd_version   INT UNSIGNED     NOT NULL DEFAULT 0 COMMENT '密码版本号（v1.4）：修改/重置密码时 +1，所有旧会话凭此立即失效（强制重新登录）',
  last_reset_at DATETIME         NULL DEFAULT NULL COMMENT '最近一次密码被重置的时间（v1.4，找回/管理员重置时写入，站内通知用）',
  reset_notice_seen TINYINT(1)   NOT NULL DEFAULT 1 COMMENT '密码重置通知是否已读（v1.4）：0 待提示 / 1 无需提示',
  email_verified TINYINT(1)      NOT NULL DEFAULT 1 COMMENT '邮箱已验证（v1.5）：注册邮箱验证开启时新用户为 0，验证通过置 1；未验证账号按后台策略限制登录或发言',
  last_seen_at  DATETIME         NULL DEFAULT NULL COMMENT '最近活跃时间（v1.5，离线消息邮件提醒的时间窗口判断用）',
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
-- v1.4：msg_type 消息类型（text/image/file）、attachment_id 附件外键、is_recalled/recalled_at
--       撤回（撤回仅改标记，内容保留供管理员审核）、sender_deleted/receiver_deleted
--       「仅删自己侧」（互不影响对方）、updated_at 行变更时间（轮询/长连接增量同步依据）
CREATE TABLE IF NOT EXISTS messages (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '消息ID（自增，增量拉取游标：?after_id=N）',
  sender_id     INT UNSIGNED    NOT NULL COMMENT '发送者用户ID',
  receiver_id   INT UNSIGNED    NOT NULL COMMENT '接收者用户ID',
  content       TEXT            NOT NULL COMMENT '消息内容（纯文本，前端统一转义渲染；附件消息存占位文本如 [图片]）',
  msg_type      VARCHAR(20)     NOT NULL DEFAULT 'text' COMMENT '消息类型（v1.4）：text 文本 / image 图片 / file 文件',
  attachment_id BIGINT UNSIGNED NULL DEFAULT NULL COMMENT '附件ID（v1.4，attachments 表；仅 image/file 类型）',
  is_read       TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '已读状态：0 未读 / 1 已读（已读回执扩展点）',
  is_deleted    TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '审核软删除：0 正常 / 1 已删除（管理员消息审核，删除后聊天侧不再展示，v1.3）',
  is_recalled   TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否撤回（v1.4）：0 否 / 1 已撤回（双方显示占位提示，未读数/红点同步排除）',
  recalled_at   DATETIME(3)     NULL DEFAULT NULL COMMENT '撤回时间（v1.4）',
  sender_deleted   TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '发送者已删除（v1.4，仅删自己侧，不影响接收者）',
  receiver_deleted TINYINT(1)   NOT NULL DEFAULT 0 COMMENT '接收者已删除（v1.4，仅删自己侧，不影响发送者）',
  status        TINYINT         NOT NULL DEFAULT 0 COMMENT '投递状态（扩展点）：0 正常 / 1 待推送 / 2 已推送，供消息队列 outbox 使用',
  client_msg_id VARCHAR(64)     DEFAULT NULL COMMENT '客户端幂等ID（扩展点：断线重发、MQ 生产端去重）',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '发送时间（毫秒精度）',
  updated_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '行变更时间（v1.4，增量同步/推送依据）',
  PRIMARY KEY (id),
  KEY idx_msg_pair (sender_id, receiver_id, id) COMMENT '会话消息按 id 范围查询',
  KEY idx_msg_pair_rev (receiver_id, sender_id, id) COMMENT '反向会话范围查询（v1.4）',
  KEY idx_msg_receiver_read (receiver_id, is_read) COMMENT '未读数统计',
  KEY idx_msg_updated (updated_at) COMMENT '行变更增量同步（v1.4）',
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
-- v1.4：msg_type / attachment_id / is_recalled / recalled_at / updated_at 与单聊对齐；
--       「仅删自己侧」由 group_message_deletes 表按 (message_id, user_id) 记录
CREATE TABLE IF NOT EXISTS group_messages (
  id            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '群消息ID（自增，增量拉取游标：?after_id=N）',
  group_id      BIGINT UNSIGNED NOT NULL COMMENT '群ID',
  sender_id     INT UNSIGNED    NOT NULL COMMENT '发送者用户ID',
  content       TEXT            NOT NULL COMMENT '消息内容（纯文本，前端统一转义渲染；附件消息存占位文本）',
  msg_type      VARCHAR(20)     NOT NULL DEFAULT 'text' COMMENT '消息类型（v1.4）：text / image / file',
  attachment_id BIGINT UNSIGNED NULL DEFAULT NULL COMMENT '附件ID（v1.4，attachments 表）',
  is_deleted    TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '审核软删除：0 正常 / 1 已删除（管理员消息审核，v1.3）',
  is_recalled   TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否撤回（v1.4）：0 否 / 1 已撤回',
  recalled_at   DATETIME(3)     NULL DEFAULT NULL COMMENT '撤回时间（v1.4）',
  status        TINYINT         NOT NULL DEFAULT 0 COMMENT '投递状态（扩展点）：0 正常 / 1 待推送 / 2 已推送',
  client_msg_id VARCHAR(64)     DEFAULT NULL COMMENT '客户端幂等ID（扩展点：断线重发、MQ 生产端去重）',
  created_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) COMMENT '发送时间（毫秒精度）',
  updated_at    DATETIME(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3) COMMENT '行变更时间（v1.4，增量同步/推送依据）',
  PRIMARY KEY (id),
  KEY idx_gmsg_group (group_id, id) COMMENT '群消息按 id 范围查询',
  KEY idx_gmsg_updated (updated_at) COMMENT '行变更增量同步（v1.4）',
  UNIQUE KEY uk_gmsg_client (client_msg_id) COMMENT '幂等去重',
  CONSTRAINT fk_gmsg_group  FOREIGN KEY (group_id)  REFERENCES `groups` (id) ON DELETE CASCADE,
  CONSTRAINT fk_gmsg_sender FOREIGN KEY (sender_id) REFERENCES users (id)    ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群消息表';

-- =============================================================
-- v1.4（P0）新增表
-- =============================================================

-- 附件表（用户上传的图片/文件；物理文件存 uploads/data/{user_id}/{年-月}/ 随机名）
CREATE TABLE IF NOT EXISTS attachments (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '附件ID（消息引用）',
  user_id    INT UNSIGNED    NOT NULL COMMENT '上传者用户ID',
  disk_path  VARCHAR(255)    NOT NULL COMMENT '相对 uploads/data/ 的存储路径（含随机文件名，如 3/2026-12/ab12….jpg）',
  orig_name  VARCHAR(255)    NOT NULL COMMENT '原始文件名（展示用）',
  ext        VARCHAR(16)     NOT NULL COMMENT '扩展名（小写，白名单校验后存储）',
  mime       VARCHAR(100)    NOT NULL COMMENT 'MIME 类型（服务端探测，不信任客户端）',
  size       INT UNSIGNED    NOT NULL COMMENT '文件字节数',
  is_image   TINYINT(1)      NOT NULL DEFAULT 0 COMMENT '是否图片：0 否 / 1 是（图片生成缩略图）',
  thumb_name VARCHAR(128)    NULL DEFAULT NULL COMMENT '缩略图文件名（同目录下；NULL 表示未生成，展示原图）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '上传时间',
  PRIMARY KEY (id),
  KEY idx_att_user (user_id),
  CONSTRAINT fk_att_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='消息附件表（v1.4）';

-- 群消息「仅删自己侧」记录（单聊用 messages.sender_deleted/receiver_deleted 列，群聊成员多需单独表）
CREATE TABLE IF NOT EXISTS group_message_deletes (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  message_id BIGINT UNSIGNED NOT NULL COMMENT '群消息ID',
  user_id    INT UNSIGNED    NOT NULL COMMENT '执行删除的成员用户ID（仅影响该成员自己的视图）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '删除时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_gmd_pair (message_id, user_id) COMMENT '同一成员对同一消息仅一条',
  CONSTRAINT fk_gmd_msg  FOREIGN KEY (message_id) REFERENCES group_messages (id) ON DELETE CASCADE,
  CONSTRAINT fk_gmd_user FOREIGN KEY (user_id)    REFERENCES users (id)         ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='群消息单侧删除记录（v1.4）';

-- 注册邀请码（register.mode=invite 时使用：一码有次数限制与有效期限制，可多次使用）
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

-- 实时推送连接令牌（前端先经登录态换取一次性 token，再用于 WebSocket 握手鉴权）
CREATE TABLE IF NOT EXISTS realtime_tokens (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  token      CHAR(64)        NOT NULL COMMENT '一次性连接令牌（64 位十六进制随机数）',
  user_id    INT UNSIGNED    NOT NULL COMMENT '用户ID',
  expires_at DATETIME(3)     NOT NULL COMMENT '过期时间（签发后 5 分钟内有效，用后即删）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '签发时间',
  PRIMARY KEY (id),
  UNIQUE KEY uk_rt_token (token),
  KEY idx_rt_expires (expires_at),
  CONSTRAINT fk_rt_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='实时推送连接令牌（v1.4）';

-- 找回密码尝试记录（限流依据：同一 IP/账号在时间窗口内的尝试次数）
CREATE TABLE IF NOT EXISTS recover_attempts (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  ip         VARCHAR(45)     NOT NULL COMMENT '尝试来源 IP（IPv4/IPv6）',
  login      VARCHAR(120)    NOT NULL COMMENT '尝试的账号（userid 或邮箱）',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '尝试时间',
  PRIMARY KEY (id),
  KEY idx_ra_ip (ip, created_at),
  KEY idx_ra_login (login, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='找回密码尝试记录（v1.4，限流用）';

-- 操作日志（配置变更 / 密码重置等管理动作审计）
CREATE TABLE IF NOT EXISTS op_logs (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '日志ID',
  actor_id   INT UNSIGNED    NULL DEFAULT NULL COMMENT '操作人用户ID（NULL 表示系统/未登录）',
  actor_name VARCHAR(50)     NOT NULL DEFAULT '' COMMENT '操作人名称（冗余，防用户删除后无法追溯）',
  action     VARCHAR(50)     NOT NULL COMMENT '动作标识：settings.update / admin.reset_password / account.change_password / recover.reset 等',
  target     VARCHAR(120)    NOT NULL DEFAULT '' COMMENT '操作目标（设置键列表 / 账号 userid）',
  detail     TEXT            NULL COMMENT '详情（如 msg.recall_window: 120→60）',
  ip         VARCHAR(45)     NOT NULL DEFAULT '' COMMENT '操作来源 IP',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '操作时间',
  PRIMARY KEY (id),
  KEY idx_op_action (action, id),
  KEY idx_op_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='操作日志表（v1.4）';

-- =============================================================
-- v1.5（P0.5）新增表：邮件通道 / 邮箱验证
-- =============================================================

-- 邮件发送日志（通道、收件人、模板、时间、成功/失败、失败原因，管理后台可查）
CREATE TABLE IF NOT EXISTS mail_logs (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '日志ID',
  channel    VARCHAR(20)     NOT NULL DEFAULT 'direct' COMMENT '发送通道：direct（PHP 原生 SMTP）/ chatserver（Rust 代发）',
  template   VARCHAR(50)     NOT NULL DEFAULT '' COMMENT '邮件模板键（register_verify / password_reset / custom 等）',
  to_email   VARCHAR(120)    NOT NULL COMMENT '收件人邮箱',
  subject    VARCHAR(255)    NOT NULL DEFAULT '' COMMENT '邮件主题',
  status     VARCHAR(10)     NOT NULL DEFAULT 'failed' COMMENT '发送结果：success / failed / skipped（限流或未配置跳过）',
  error      VARCHAR(500)    NULL DEFAULT NULL COMMENT '失败原因',
  ip         VARCHAR(45)     NOT NULL DEFAULT '' COMMENT '触发来源 IP',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '发送时间',
  PRIMARY KEY (id),
  KEY idx_ml_to (to_email, created_at),
  KEY idx_ml_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='邮件发送日志表（v1.5）';

-- 邮箱验证码 / 令牌（一次性，带过期与失败次数锁定；注册验证 / 改密验证 / 邮件找回密码）
CREATE TABLE IF NOT EXISTS email_verifications (
  id         BIGINT UNSIGNED NOT NULL AUTO_INCREMENT COMMENT '记录ID',
  purpose    VARCHAR(30)     NOT NULL COMMENT '用途：register 注册验证 / password_change 改密验证 / password_reset 找回密码',
  user_id    INT UNSIGNED    NULL DEFAULT NULL COMMENT '关联用户ID（注册场景在用户创建后回填）',
  email      VARCHAR(120)    NOT NULL COMMENT '收件邮箱',
  code_hash  CHAR(64)        NOT NULL COMMENT '验证码/令牌哈希（sha256，不存明文，防库泄露枚举）',
  attempts   TINYINT UNSIGNED NOT NULL DEFAULT 0 COMMENT '已失败尝试次数（达到后台阈值即作废，防暴力枚举）',
  expires_at DATETIME        NOT NULL COMMENT '过期时间（后台可配）',
  used_at    DATETIME        NULL DEFAULT NULL COMMENT '使用时间（非空即已消费，一次性）',
  ip         VARCHAR(45)     NOT NULL DEFAULT '' COMMENT '签发来源 IP',
  created_at DATETIME        NOT NULL DEFAULT CURRENT_TIMESTAMP COMMENT '签发时间',
  PRIMARY KEY (id),
  KEY idx_ev_email (email, purpose, created_at),
  KEY idx_ev_user (user_id, purpose),
  CONSTRAINT fk_ev_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci COMMENT='邮箱验证码表（v1.5，一次性令牌）';
