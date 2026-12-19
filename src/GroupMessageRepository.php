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
    /** 消息公共字段（JOIN 发送者登录ID/展示名/头像，气泡头像展示用） */
    private const FIELDS =
        'm.id, m.group_id, m.sender_id, m.content, m.status, m.client_msg_id, m.created_at,'
        . ' u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar';

    /**
     * 写入群消息（client_msg_id 命中唯一键时返回已有行 —— 幂等重发安全）。
     * 落库后调用发布器（第一阶段 NullPublisher 空操作，接入 MQ 后自动生效）。
     */
    public static function create(int $groupId, int $senderId, string $content, ?string $clientMsgId = null): array
    {
        $pdo = Db::pdo();
        $stmt = $pdo->prepare(
            'INSERT INTO group_messages (group_id, sender_id, content, client_msg_id)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), content = content'
        );
        $stmt->execute([$groupId, $senderId, $content, $clientMsgId]);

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
             WHERE m.id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 首次加载：某群最近 N 条（升序返回） */
    public static function recent(int $groupId, int $limit = 50): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM group_messages m JOIN users u ON u.id = m.sender_id
             WHERE m.group_id = ?
             ORDER BY m.id DESC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$groupId]);
        return array_reverse($stmt->fetchAll());
    }

    /** 增量拉取：after_id 之后的新消息（升序） */
    public static function afterId(int $groupId, int $afterId, int $limit = 200): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM group_messages m JOIN users u ON u.id = m.sender_id
             WHERE m.group_id = ? AND m.id > ?
             ORDER BY m.id ASC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$groupId, $afterId]);
        return $stmt->fetchAll();
    }
}
