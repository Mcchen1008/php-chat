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
    /** 消息公共字段（JOIN 发送者登录ID/展示名/头像，气泡头像展示用） */
    private const FIELDS =
        'm.id, m.sender_id, m.receiver_id, m.content, m.is_read, m.status, m.client_msg_id, m.created_at, u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar';

    /**
     * 写入消息（返回完整消息行）。
     * client_msg_id 命中唯一键时通过 ON DUPLICATE KEY 返回已有行 —— 幂等重发安全。
     * 落库成功后调用发布器（第一阶段为 NullPublisher 空操作，接入 MQ 后自动生效）。
     */
    public static function create(int $senderId, int $receiverId, string $content, ?string $clientMsgId = null): array
    {
        $pdo = Db::pdo();
        $stmt = $pdo->prepare(
            'INSERT INTO messages (sender_id, receiver_id, content, client_msg_id)
             VALUES (?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE id = LAST_INSERT_ID(id), content = content'
        );
        $stmt->execute([$senderId, $receiverId, $content, $clientMsgId]);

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
             WHERE m.id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 首次加载：某会话最近 N 条（升序返回） */
    public static function recent(int $meId, int $peerId, int $limit = 50): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . '
             FROM messages m JOIN users u ON u.id = m.sender_id
             WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
             ORDER BY m.id DESC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $peerId, $peerId, $meId]);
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
             WHERE ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?))
               AND m.id > ?
             ORDER BY m.id ASC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $peerId, $peerId, $meId, $afterId]);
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
     * 会话列表：好友 + 最后一条消息内容/时间 + 未读数。
     * 关联子查询依赖 idx_msg_pair 索引，第一阶段规模下足够高效。
     * 注意：EMULATE_PREPARES=false 时同一命名占位符不能复用，这里用位置占位符（:me 出现 6 次）。
     */
    public static function conversations(int $meId): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT u.id, u.userid, u.username, u.avatar,
                (SELECT m.content FROM messages m
                  WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id)
                  ORDER BY m.id DESC LIMIT 1) AS last_content,
                (SELECT m.created_at FROM messages m
                  WHERE (m.sender_id = u.id AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = u.id)
                  ORDER BY m.id DESC LIMIT 1) AS last_time,
                (SELECT COUNT(*) FROM messages m
                  WHERE m.sender_id = u.id AND m.receiver_id = ? AND m.is_read = 0) AS unread
             FROM friendships f
             JOIN users u ON u.id = f.friend_id
             WHERE f.user_id = ? AND u.is_banned = 0
             ORDER BY last_time DESC, u.username ASC'
        );
        $stmt->execute([$meId, $meId, $meId, $meId, $meId, $meId]);
        return $stmt->fetchAll();
    }
}
