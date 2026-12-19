<?php
declare(strict_types=1);

/**
 * 群聊（groups / group_members）数据访问。全部使用 PDO 预处理语句。
 *
 * 设计要点：
 *  - groups.id 自增（增量拉取与深链的稳定标识）；
 *  - 成员唯一（group_id, user_id），群主角色 owner，其余 member；
 *  - 未读数：group_members.last_read_id 游标（unread = 群内 id > last_read_id 的消息数），
 *    相比逐行已读表写入量更小，且天然支持增量同步；
 *  - 解散群组：物理删除，FK ON DELETE CASCADE 自动清理成员与消息。
 */
final class GroupRepository
{
    /** 群信息公共字段（联群主用户ID） */
    private const G_FIELDS =
        'g.id, g.name, g.avatar, g.description, g.owner_id, g.created_at, u.username AS owner_name';

    /**
     * 创建群聊：写入群记录 + 群主 + 初始成员。
     * memberIds 中的群主与重复项自动去重；不存在的用户在此前由调用方校验。
     */
    public static function create(int $ownerId, string $name, array $memberIds): array
    {
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare('INSERT INTO `groups` (name, owner_id) VALUES (?, ?)');
            $stmt->execute([$name, $ownerId]);
            $groupId = (int)$pdo->lastInsertId();

            // 群主 + 成员去重合并，全部以 member 行写入（owner 身份由 groups.owner_id 表达）
            $ids = array_unique(array_merge([$ownerId], array_map('intval', $memberIds)));
            $ins = $pdo->prepare(
                'INSERT IGNORE INTO group_members (group_id, user_id, role) VALUES (?, ?, "member")'
            );
            foreach ($ids as $uid) {
                $ins->execute([$groupId, $uid]);
            }
            $pdo->commit();
        } catch (Throwable $e) {
            $pdo->rollBack();
            throw $e;
        }
        $group = self::findById($groupId);
        if ($group === null) {
            throw AppException::server('群聊创建失败');
        }
        return $group;
    }

    public static function findById(int $id): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::G_FIELDS . '
             FROM `groups` g JOIN users u ON u.id = g.owner_id
             WHERE g.id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 群成员列表（联 users 表取展示名/登录ID/头像） */
    public static function membersOf(int $groupId): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT u.id, u.userid, u.username, u.avatar, m.role, m.created_at AS joined_at
             FROM group_members m JOIN users u ON u.id = m.user_id
             WHERE m.group_id = ? AND u.is_banned = 0
             ORDER BY FIELD(m.role, "owner", "member"), m.created_at ASC, u.id ASC'
        );
        $stmt->execute([$groupId]);
        return $stmt->fetchAll();
    }

    /** 成员数量 */
    public static function memberCount(int $groupId): int
    {
        $stmt = Db::pdo()->prepare('SELECT COUNT(*) FROM group_members WHERE group_id = ?');
        $stmt->execute([$groupId]);
        return (int)$stmt->fetchColumn();
    }

    /** 是否群成员（含群主） */
    public static function isMember(int $groupId, int $userId): bool
    {
        $stmt = Db::pdo()->prepare(
            'SELECT 1 FROM group_members WHERE group_id = ? AND user_id = ? LIMIT 1'
        );
        $stmt->execute([$groupId, $userId]);
        return (bool)$stmt->fetch();
    }

    /** 群内角色：owner / member / null（不在群内或群不存在）。群主身份由 groups.owner_id 表达 */
    public static function roleOf(int $groupId, int $userId): ?string
    {
        $stmt = Db::pdo()->prepare(
            'SELECT CASE WHEN g.owner_id = ? THEN "owner" ELSE m.role END AS role
             FROM `groups` g
             LEFT JOIN group_members m ON m.group_id = g.id AND m.user_id = ?
             WHERE g.id = ? LIMIT 1'
        );
        $stmt->execute([$userId, $userId, $groupId]);
        $role = $stmt->fetchColumn();
        return ($role === false || $role === null) ? null : (string)$role;
    }

    /** 我的群列表：含最后一条消息、未读数、成员数（会话列表合并用） */
    public static function conversations(int $userId): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT g.id, g.name, g.avatar, g.owner_id,
                (SELECT gm.content FROM group_messages gm WHERE gm.group_id = g.id ORDER BY gm.id DESC LIMIT 1) AS last_content,
                (SELECT gm.created_at FROM group_messages gm WHERE gm.group_id = g.id ORDER BY gm.id DESC LIMIT 1) AS last_time,
                (SELECT COUNT(*) FROM group_messages gm WHERE gm.group_id = g.id AND gm.id > me.last_read_id) AS unread,
                (SELECT COUNT(*) FROM group_members gm2 WHERE gm2.group_id = g.id) AS member_count
             FROM group_members me
             JOIN `groups` g ON g.id = me.group_id
             WHERE me.user_id = ?
             ORDER BY last_time DESC, g.id ASC'
        );
        $stmt->execute([$userId]);
        return $stmt->fetchAll();
    }

    /** 修改群名称（群设置） */
    public static function rename(int $groupId, string $name): void
    {
        $stmt = Db::pdo()->prepare('UPDATE `groups` SET name = ? WHERE id = ?');
        $stmt->execute([$name, $groupId]);
    }

    /** 修改群头像（群设置；空串恢复默认群图标） */
    public static function setAvatar(int $groupId, string $avatarUrl): void
    {
        $stmt = Db::pdo()->prepare('UPDATE `groups` SET avatar = ? WHERE id = ?');
        $stmt->execute([$avatarUrl, $groupId]);
    }

    /** 添加成员（INSERT IGNORE 天然幂等：已在群内的用户自动跳过） */
    public static function addMembers(int $groupId, array $userIds): int
    {
        $stmt = Db::pdo()->prepare(
            'INSERT IGNORE INTO group_members (group_id, user_id, role) VALUES (?, ?, "member")'
        );
        $n = 0;
        foreach (array_unique(array_map('intval', $userIds)) as $uid) {
            if ($uid > 0) {
                $stmt->execute([$groupId, $uid]);
                $n += $stmt->rowCount();
            }
        }
        return $n;
    }

    /** 移除成员（仅 member；群主需走解散或转让，此处直接拒绝群主行） */
    public static function removeMember(int $groupId, int $userId): bool
    {
        $stmt = Db::pdo()->prepare(
            'DELETE FROM group_members WHERE group_id = ? AND user_id = ? AND role = "member"'
        );
        $stmt->execute([$groupId, $userId]);
        return $stmt->rowCount() > 0;
    }

    /** 退出群聊（仅 member；群主不可退出，需先解散） */
    public static function leave(int $groupId, int $userId): bool
    {
        return self::removeMember($groupId, $userId);
    }

    /** 解散群组：CASCADE 自动清理成员与消息 */
    public static function dissolve(int $groupId): void
    {
        $stmt = Db::pdo()->prepare('DELETE FROM `groups` WHERE id = ?');
        $stmt->execute([$groupId]);
    }

    /** 群消息已读：推进成员的 last_read_id 游标到群内最大消息ID */
    public static function markRead(int $groupId, int $userId): void
    {
        $stmt = Db::pdo()->prepare(
            'UPDATE group_members me
             SET me.last_read_id = (SELECT COALESCE(MAX(gm.id), 0) FROM group_messages gm WHERE gm.group_id = ?)
             WHERE me.group_id = ? AND me.user_id = ?'
        );
        $stmt->execute([$groupId, $groupId, $userId]);
    }

    /** 批量校验用户存在且未封禁，返回存在的用户ID列表 */
    public static function filterValidUserIds(array $userIds): array
    {
        $ids = array_values(array_unique(array_filter(array_map('intval', $userIds), fn($v) => $v > 0)));
        if ($ids === []) {
            return [];
        }
        $ph = implode(',', array_fill(0, count($ids), '?'));
        $stmt = Db::pdo()->prepare(
            "SELECT id FROM users WHERE id IN ($ph) AND is_banned = 0"
        );
        $stmt->execute($ids);
        return array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
    }

    /* ================= 管理后台 ================= */

    /** 全部群列表（管理后台）：群主名 + 成员数 + 消息数 */
    public static function listAll(string $q = '', int $limit = 200): array
    {
        $sql = 'SELECT g.id, g.name, g.avatar, g.owner_id, g.created_at, u.username AS owner_name, u.userid AS owner_userid,
                   (SELECT COUNT(*) FROM group_members m WHERE m.group_id = g.id) AS member_count,
                   (SELECT COUNT(*) FROM group_messages gm WHERE gm.group_id = g.id) AS message_count
                FROM `groups` g JOIN users u ON u.id = g.owner_id';
        $params = [];
        if ($q !== '') {
            $q = str_replace(['%', '_'], '', $q);
            $sql .= ' WHERE g.name LIKE ? OR u.username LIKE ? OR u.userid LIKE ?';
            $like = '%' . $q . '%';
            $params = [$like, $like, $like];
        }
        $sql .= ' ORDER BY g.id DESC LIMIT ' . max(1, (int)$limit);
        $stmt = Db::pdo()->prepare($sql);
        $stmt->execute($params);
        return $stmt->fetchAll();
    }

    public static function countAll(): int
    {
        return (int)Db::pdo()->query('SELECT COUNT(*) FROM `groups`')->fetchColumn();
    }
}
