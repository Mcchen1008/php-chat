<?php
declare(strict_types=1);

/**
 * 群消息（group_messages 表）数据访问。
 *
 * 扩展点设计与单聊 messages 完全一致（详见 docs/QUEUE-EXTENSION.md）：
 *  - id：BIGINT 自增，作为增量拉取游标（GET group_messages&after_id=N）；
 *  - created_at：毫秒精度 DATETIME(3)；
 *  - status：投递状态机（0 正常 / 1 待推送 / 2 已推送），供消息队列 outbox 使用；
 *  - client_msg_id：唯一索引，幂等去重；
 *  - 已读：group_members.last_read_id 游标（每人一个整数，不做逐行已读）。
 */
final class GroupMessageRepository
{
    /** 消息公共字段（JOIN 发送者信息；v1.4 含撤回/类型/附件） */
    private const FIELDS =
        'm.id, m.group_id, m.sender_id, m.content, m.msg_type, m.attachment_id, m.is_recalled, m.recalled_at, m.status, m.client_msg_id, m.created_at,'
        . ' a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, (a.thumb_name IS NOT NULL) AS att_has_thumb,'
        . ' u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar';

    /**
     * 写入群消息（client_msg_id 命中唯一键时返回已有行 —— 幂等重发安全）。
     * 落库后调用发布器（第一阶段 NullPublisher 空操作，接入 MQ 后自动生效）。
     * v1.4：支持 msg_type（text/image/file）与 attachment_id。
     */
    public static function create(
        int $groupId,
        int $senderId,
        string $content,
        ?string $clientMsgId = null,
        string $msgType = 'text',
        ?int $attachmentId = null
    ): array {
        $pdo = Db::pdo();
        $stmt = $pdo->prepare(
            'INSERT INTO group_messages (group_id, sender_id, content, msg_type, attachment_id, client_msg_id)
             VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), content = content'
        );
        $stmt->execute([$groupId, $senderId, $content, $msgType, $attachmentId, $clientMsgId]);

        $row = self::getById((int)$pdo->lastInsertId());
        if ($row === null) {
            throw AppException::server('消息写入失败');
        }
        // 发送者自己的消息直接视为已读（推进其 last_read_id 游标，未读数只统计他人消息）
        $adv = $pdo->prepare(
            'UPDATE group_members SET last_read_id = GREATEST(last_read_id, ?)
             WHERE group_id = ? AND user_id = ?'
        );
        $adv->execute([(int)$row['id'], $groupId, $senderId]);
        PublisherFactory::create()->publish($row);
        return $row;
    }

    public static function getById(int $id): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM group_messages m JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             WHERE m.id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 首次加载：某群最近 N 条（升序返回；v1.4 排除「我单侧删除」的消息） */
    public static function recent(int $groupId, int $meId, int $limit = 50): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM group_messages m JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             LEFT JOIN group_message_deletes d ON d.message_id = m.id AND d.user_id = ?
             WHERE m.group_id = ? AND m.is_deleted = 0 AND d.id IS NULL
             ORDER BY m.id DESC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $groupId]);
        return array_reverse($stmt->fetchAll());
    }

    /** 增量拉取：after_id 之后的新消息（升序；v1.4 排除「我单侧删除」的消息） */
    public static function afterId(int $groupId, int $meId, int $afterId, int $limit = 200): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM group_messages m JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             LEFT JOIN group_message_deletes d ON d.message_id = m.id AND d.user_id = ?
             WHERE m.group_id = ? AND m.id > ? AND m.is_deleted = 0 AND d.id IS NULL
             ORDER BY m.id ASC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $groupId, $afterId]);
        return $stmt->fetchAll();
    }

    /**
     * 增量同步（v1.4）：updated_at 晚于 since 的已存在群消息（撤回 / 审核删除等状态变化）。
     * 客户端按 id 合并渲染。
     */
    public static function updatedSince(int $groupId, string $since, int $limit = 200): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT m.id, m.group_id, m.sender_id, m.is_recalled, m.is_deleted, m.updated_at
             FROM group_messages m
             WHERE m.group_id = ? AND m.updated_at > ? - INTERVAL 1 SECOND
             ORDER BY m.id ASC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$groupId, $since]);
        return $stmt->fetchAll();
    }

    /* ================= v1.4：撤回 / 单侧删除 ================= */

    /** 撤回群消息：标记 is_recalled=1（窗口/身份校验由调用方完成） */
    public static function recall(int $id): void
    {
        Db::pdo()->prepare('UPDATE group_messages SET is_recalled = 1, recalled_at = NOW(3) WHERE id = ?')
            ->execute([$id]);
    }

    /** 仅删自己侧：写入 group_message_deletes（幂等 INSERT IGNORE） */
    public static function deleteOwnSide(int $meId, int $id): void
    {
        Db::pdo()->prepare('INSERT IGNORE INTO group_message_deletes (message_id, user_id) VALUES (?, ?)')
            ->execute([$id, $meId]);
    }

    /** 我是否已删除该群消息（自己的视角） */
    public static function isDeletedBy(int $meId, int $id): bool
    {
        $stmt = Db::pdo()->prepare('SELECT 1 FROM group_message_deletes WHERE message_id = ? AND user_id = ? LIMIT 1');
        $stmt->execute([$id, $meId]);
        return (bool)$stmt->fetch();
    }

    /* ================= v1.3：审核 ================= */

    /** 审核软删除 / 恢复群消息 */
    public static function setDeleted(int $id, int $flag): bool
    {
        $stmt = Db::pdo()->prepare('UPDATE group_messages SET is_deleted = ? WHERE id = ?');
        $stmt->execute([$flag, $id]);
        return $stmt->rowCount() > 0;
    }

    /** 管理后台消息审核列表（群聊）：联群名与发送者信息，支持关键字与游标分页 */
    public static function adminList(string $q = '', int $beforeId = 0, int $limit = 50): array
    {
        $sql = 'SELECT m.id, m.group_id, m.sender_id, m.content, m.is_deleted, m.created_at,
                       su.userid AS sender_userid, su.username AS sender_name, su.avatar AS sender_avatar,
                       g.name AS group_name
                FROM group_messages m
                JOIN users su ON su.id = m.sender_id
                JOIN `groups` g ON g.id = m.group_id';
        $params = [];
        $where = [];
        if ($q !== '') {
            $q = str_replace(['%', '_'], '', $q);
            $where[] = '(m.content LIKE ? OR su.userid LIKE ? OR su.username LIKE ? OR g.name LIKE ?)';
            $like = '%' . $q . '%';
            array_push($params, $like, $like, $like, $like);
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