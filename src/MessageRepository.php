<?php
declare(strict_types=1);

/**
 * 单聊消息数据访问（messages 表）。
 *
 * 扩展点设计（详见 docs/QUEUE-EXTENSION.md）：
 *  - id：BIGINT 自增，作为增量拉取游标（GET messages&after_id=N）；
 *  - created_at：毫秒精度 DATETIME(3)，配合 id 提供稳定排序；
 *  - status：投递状态机（0 正常 / 1 待推送 / 2 已推送），供消息队列 outbox 使用；
 *  - client_msg_id：唯一索引，幂等去重（断线重发、MQ 生产端）；
 *  - is_read：已读状态（第一阶段用于未读数统计与已读回执扩展）。
 */
final class MessageRepository
{
    /** 消息公共字段（JOIN 发送者信息与附件元数据，气泡头像/附件卡片展示用；v1.4 含撤回/类型/附件） */
    private const FIELDS =
        'm.id, m.sender_id, m.receiver_id, m.content, m.msg_type, m.attachment_id, m.is_read, m.is_recalled, m.recalled_at, m.status, m.client_msg_id, m.created_at,'
        . ' u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar,'
        . ' a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, (a.thumb_name IS NOT NULL) AS att_has_thumb';

    /**
     * 「仅删自己侧」可见性条件（v1.4）：消息对自己可见 = 自己未单侧删除。
     * 发送者视角看 sender_deleted，接收者视角看 receiver_deleted；撤回/审核删除不在此列
     * （撤回显示占位提示，由前端渲染；审核删除单独过滤）。
     */
    private const VISIBLE_TO_ME = '(m.sender_id <> ? OR m.sender_deleted = 0) AND (m.receiver_id <> ? OR m.receiver_deleted = 0)';

    /**
     * 写入消息（返回完整消息行）。
     * client_msg_id 命中唯一键时通过 ON DUPLICATE KEY 返回已有行 —— 幂等重发安全。
     * 落库成功后调用发布器（第一阶段为 NullPublisher 空操作，接入 MQ 后自动生效）。
     * v1.4：支持 msg_type（text/image/file）与 attachment_id（附件消息）。
     */
    public static function create(
        int $senderId,
        int $receiverId,
        string $content,
        ?string $clientMsgId = null,
        string $msgType = 'text',
        ?int $attachmentId = null
    ): array {
        $pdo = Db::pdo();
        $stmt = $pdo->prepare(
            'INSERT INTO messages (sender_id, receiver_id, content, msg_type, attachment_id, client_msg_id)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), content = content'
        );
        $stmt->execute([$senderId, $receiverId, $content, $msgType, $attachmentId, $clientMsgId]);

        $row = self::getById((int)$pdo->lastInsertId());
        if ($row === null) {
            throw AppException::server('消息写入失败');
        }
        // MQ 扩展点：选型确定后由 PublisherFactory 按 queue.driver 装配真实发布器
        PublisherFactory::create()->publish($row);
        return $row;
    }

    public static function getById(int $id): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM messages m JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             WHERE m.id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 首次加载：某会话最近 N 条（升序返回）；审核软删除与自己单侧删除的消息不下发 */
    public static function recent(int $meId, int $peerId, int $limit = 50): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM messages m JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             WHERE ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?))
               AND m.is_deleted = 0
               AND ' . self::VISIBLE_TO_ME . '
             ORDER BY m.id DESC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $peerId, $peerId, $meId, $meId, $meId]);
        return array_reverse($stmt->fetchAll());
    }

    /**
     * 增量拉取：after_id 之后的新消息（升序）。
     * 手动刷新与未来的推送兜底（拉取补偿）共用同一接口。
     */
    public static function afterId(int $meId, int $peerId, int $afterId, int $limit = 200): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM messages m JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             WHERE ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?))
               AND m.id > ? AND m.is_deleted = 0
               AND ' . self::VISIBLE_TO_ME . '
             ORDER BY m.id ASC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $peerId, $peerId, $meId, $afterId, $meId, $meId]);
        return $stmt->fetchAll();
    }

    /**
     * 增量同步（v1.4）：updated_at 晚于 since 的已存在消息（撤回 / 审核删除等状态变化）。
     * 客户端按 id 合并渲染：is_recalled → 占位提示；is_deleted=1 → 移除气泡。
     * since 前移 1 秒防边界丢失（客户端按 id 去重，重复下发无副作用）。
     */
    public static function updatedSince(int $meId, int $peerId, string $since, int $limit = 200): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT m.id, m.sender_id, m.receiver_id, m.is_recalled, m.is_deleted, m.updated_at
             FROM messages m
             WHERE ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?))
               AND m.updated_at > ? - INTERVAL 1 SECOND
             ORDER BY m.id ASC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $peerId, $peerId, $meId, $since]);
        return $stmt->fetchAll();
    }

    /** 标记“我收到的对方消息”为已读，返回受影响行数 */
    public static function markRead(int $meId, int $peerId): int
    {
        $stmt = Db::pdo()->prepare(
            'UPDATE messages SET is_read = 1
             WHERE sender_id = ? AND receiver_id = ? AND is_read = 0'
        );
        $stmt->execute([$peerId, $meId]);
        return $stmt->rowCount();
    }

    /**
     * 会话列表：好友 + 最后一条消息内容/时间 + 未读数 + 会话设置（置顶/免打扰/拉黑，v1.3）。
     * 拉黑（is_blacklisted=1）的好友会话仍返回（带 is_blocked 标记，前端置底灰显），
     * 否则用户将没有任何入口可以解除拉黑；置顶会话排在最前。
     * v1.4：最后一条消息排除「自己单侧删除」的消息；已撤回消息预览显示占位文本。
     * 关联子查询依赖 idx_msg_pair 索引，第一阶段规模下足够高效。
     * 注意：EMULATE_PREPARES=false 时同一命名占位符不能复用，这里用位置占位符。
     */
    public static function conversations(int $meId): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT u.id, u.userid, u.username, u.avatar,
                f.is_pinned, f.is_muted, f.is_blacklisted,
                (SELECT CASE WHEN m.is_recalled = 1 THEN \'撤回了一条消息\' ELSE m.content END
                  FROM messages m
                  WHERE ((m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id))
                    AND m.is_deleted = 0
                    AND (m.sender_id <> ? OR m.sender_deleted = 0)
                    AND (m.receiver_id <> ? OR m.receiver_deleted = 0)
                  ORDER BY m.id DESC LIMIT 1) AS last_content,
                (SELECT m.created_at FROM messages m
                  WHERE ((m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id))
                    AND m.is_deleted = 0
                    AND (m.sender_id <> ? OR m.sender_deleted = 0)
                    AND (m.receiver_id <> ? OR m.receiver_deleted = 0)
                  ORDER BY m.id DESC LIMIT 1) AS last_time,
                (SELECT COUNT(*) FROM messages m
                  WHERE m.sender_id = u.id AND m.receiver_id = ? AND m.is_read = 0
                    AND m.is_deleted = 0 AND m.is_recalled = 0
                    AND m.receiver_deleted = 0) AS unread
             FROM friendships f
             JOIN users u ON u.id = f.friend_id
             WHERE f.user_id = ? AND u.is_banned = 0
             ORDER BY f.is_pinned DESC, last_time DESC, u.username ASC'
        );
        $stmt->execute([$meId, $meId, $meId, $meId, $meId, $meId, $meId, $meId, $meId, $meId]);
        return $stmt->fetchAll();
    }

    /* ================= v1.3：红点 / 审核 ================= */

    /** 未读消息总数（排除免打扰会话；供全局小红点角标；v1.4 排除已撤回与自己单侧删除） */
    public static function badgeUnread(int $meId): int
    {
        $stmt = Db::pdo()->prepare(
            'SELECT COUNT(*) FROM messages m
             JOIN users su ON su.id = m.sender_id AND su.is_banned = 0
             JOIN friendships f ON f.user_id = ? AND f.friend_id = m.sender_id
                  AND f.is_muted = 0 AND f.is_blacklisted = 0
             WHERE m.receiver_id = ? AND m.is_read = 0 AND m.is_deleted = 0
               AND m.is_recalled = 0 AND m.receiver_deleted = 0'
        );
        $stmt->execute([$meId, $meId]);
        return (int)$stmt->fetchColumn();
    }

    /** 审核软删除 / 恢复单聊消息 */
    public static function setDeleted(int $id, int $flag): bool
    {
        $stmt = Db::pdo()->prepare('UPDATE messages SET is_deleted = ? WHERE id = ?');
        $stmt->execute([$flag, $id]);
        return $stmt->rowCount() > 0;
    }

    /* ================= v1.4：撤回 / 单侧删除 ================= */

    /**
     * 撤回消息：标记 is_recalled=1（内容保留，管理员审核列表仍可见原文）。
     * 时间窗口与身份校验由调用方（api.php）完成；updated_at 自动更新，增量同步可见。
     */
    public static function recall(int $id): void
    {
        Db::pdo()->prepare('UPDATE messages SET is_recalled = 1, recalled_at = NOW(3) WHERE id = ?')
            ->execute([$id]);
    }

    /**
     * 仅删自己侧（v1.4）：发送者删 sender_deleted，接收者删 receiver_deleted；
     * 不影响对方看到的消息。返回是否命中该角色（既非发送者也非接收者返回 false）。
     */
    public static function deleteOwnSide(int $meId, int $id): bool
    {
        $msg = self::getById($id);
        if ($msg === null) {
            return false;
        }
        $col = null;
        if ((int)$msg['sender_id'] === $meId) {
            $col = 'sender_deleted';
        } elseif ((int)$msg['receiver_id'] === $meId) {
            $col = 'receiver_deleted';
        } else {
            return false;
        }
        Db::pdo()->prepare("UPDATE messages SET {$col} = 1 WHERE id = ?")->execute([$id]);
        return true;
    }

    /**
     * 管理后台消息审核列表（单聊）：联发送者/接收者信息，支持关键字与游标分页。
     * q 匹配内容、发送者/接收者 userid/username。
     */
    public static function adminList(string $q = '', int $beforeId = 0, int $limit = 50): array
    {
        $sql = 'SELECT m.id, m.sender_id, m.receiver_id, m.content, m.is_read, m.is_deleted, m.created_at,
                       su.userid AS sender_userid, su.username AS sender_name, su.avatar AS sender_avatar,
                       ru.userid AS receiver_userid, ru.username AS receiver_name
                FROM messages m
                JOIN users su ON su.id = m.sender_id
                JOIN users ru ON ru.id = m.receiver_id';
        $params = [];
        $where = [];
        if ($q !== '') {
            $q = str_replace(['%', '_'], '', $q);
            $where[] = '(m.content LIKE ? OR su.userid LIKE ? OR su.username LIKE ? OR ru.userid LIKE ? OR ru.username LIKE ?)';
            $like = '%' . $q . '%';
            array_push($params, $like, $like, $like, $like, $like);
        }
        if ($beforeId > 0) {
            $where[] = 'm.id < ?';
            $params[] = $beforeId;
        }
        if ($where !== []) {
            $sql .= ' WHERE ' . implode(' AND ', $where);
        }
        $sql .= ' ORDER BY m.id DESC LIMIT ' . max(1, min(200, $limit));
        $stmt = Db::pdo()->prepare($sql);
        $stmt->execute($params);
        return $stmt->fetchAll();
    }
}
