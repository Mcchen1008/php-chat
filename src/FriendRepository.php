<?php
declare(strict_types=1);

/**
 * 好友系统数据访问：好友请求表 friend_requests + 好友关系表 friendships。
 *
 * 设计说明：
 *  - friend_requests 记录请求流转（pending / accepted / rejected），保留审计轨迹；
 *  - friendships 采用「双向两行」方案：A 与 B 成为好友时插入 (A,B)、(B,A) 两行，
 *    “我的好友”只需 WHERE user_id = me，且天然支持防重（唯一键）；
 *  - 反向请求自动互认：A 邀请 B 时若 B 已先邀请 A，直接互相成为好友；
 *  - 被拒绝的请求复用原行重新置为 pending（唯一键约束决定同方向只有一条记录）。
 */
final class FriendRepository
{
    // ================= 好友关系 =================

    /** 我的好友列表 */
    public static function friendsOf(int $userId): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT u.id, u.userid, u.username, u.email, u.avatar, u.is_banned, f.created_at AS befriend_at
             FROM friendships f
             JOIN users u ON u.id = f.friend_id
             WHERE f.user_id = ?
             ORDER BY u.username ASC'
        );
        $stmt->execute([$userId]);
        return $stmt->fetchAll();
    }

    public static function friendIds(int $userId): array
    {
        $stmt = Db::pdo()->prepare('SELECT friend_id FROM friendships WHERE user_id = ?');
        $stmt->execute([$userId]);
        return array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
    }

    public static function areFriends(int $a, int $b): bool
    {
        $stmt = Db::pdo()->prepare(
            'SELECT 1 FROM friendships WHERE user_id = ? AND friend_id = ? LIMIT 1'
        );
        $stmt->execute([$a, $b]);
        return (bool)$stmt->fetch();
    }

    /** 我与对方之间是否存在任一方向的拉黑（接口层拒收消息依据，v1.3） */
    public static function blacklistedBetween(int $a, int $b): bool
    {
        $stmt = Db::pdo()->prepare(
            'SELECT 1 FROM friendships
             WHERE (user_id = ? AND friend_id = ? AND is_blacklisted = 1)
                OR (user_id = ? AND friend_id = ? AND is_blacklisted = 1)
             LIMIT 1'
        );
        $stmt->execute([$a, $b, $b, $a]);
        return (bool)$stmt->fetch();
    }

    /** 待处理好友邀请数（通讯录红点 / 全局角标用，v1.3） */
    public static function pendingRequestsCount(int $userId): int
    {
        $stmt = Db::pdo()->prepare(
            "SELECT COUNT(*) FROM friend_requests WHERE to_user_id = ? AND status = 'pending'"
        );
        $stmt->execute([$userId]);
        return (int)$stmt->fetchColumn();
    }

    /** 两人之间是否存在指定方向的待处理邀请（明信片加好友按钮状态用，v1.3） */
    public static function hasPendingRequestBetween(int $fromId, int $toId): bool
    {
        $stmt = Db::pdo()->prepare(
            "SELECT 1 FROM friend_requests
             WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' LIMIT 1"
        );
        $stmt->execute([$fromId, $toId]);
        return (bool)$stmt->fetch();
    }

    /** 更新好友会话设置（置顶/免打扰/拉黑；局部更新，仅影响本方一行，v1.3） */
    public static function updateSettings(int $meId, int $friendId, array $fields): void
    {
        $allowed = ['is_pinned', 'is_muted', 'is_blacklisted'];
        $sets = [];
        $params = [];
        foreach ($allowed as $key) {
            if (array_key_exists($key, $fields)) {
                $sets[] = "$key = ?";
                $params[] = ((int)$fields[$key] === 1) ? 1 : 0;
            }
        }
        if ($sets === []) {
            throw AppException::validation('没有需要修改的设置');
        }
        $params[] = $meId;
        $params[] = $friendId;
        $stmt = Db::pdo()->prepare(
            'UPDATE friendships SET ' . implode(', ', $sets) . ' WHERE user_id = ? AND friend_id = ?'
        );
        $stmt->execute($params);
        if ($stmt->rowCount() === 0 && !self::areFriends($meId, $friendId)) {
            throw AppException::notFound('你们还不是好友');
        }
    }

    /** 读取好友会话设置（本方视角） */
    public static function friendSettings(int $meId, int $friendId): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT is_pinned, is_muted, is_blacklisted FROM friendships WHERE user_id = ? AND friend_id = ? LIMIT 1'
        );
        $stmt->execute([$meId, $friendId]);
        $row = $stmt->fetch();
        return $row === false
            ? ['is_pinned' => 0, 'is_muted' => 0, 'is_blacklisted' => 0]
            : ['is_pinned' => (int)$row['is_pinned'], 'is_muted' => (int)$row['is_muted'], 'is_blacklisted' => (int)$row['is_blacklisted']];
    }

    // ================= 好友请求 =================

    public static function getRequestById(int $id): ?array
    {
        $stmt = Db::pdo()->prepare('SELECT * FROM friend_requests WHERE id = ? LIMIT 1');
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 新朋友：别人发给我的待处理邀请 */
    public static function incomingRequests(int $userId): array
    {
        $stmt = Db::pdo()->prepare(
            "SELECT r.id, r.from_user_id AS user_id, u.userid, u.username, u.email, u.avatar, r.created_at
             FROM friend_requests r
             JOIN users u ON u.id = r.from_user_id
             WHERE r.to_user_id = ? AND r.status = 'pending'
             ORDER BY r.id DESC"
        );
        $stmt->execute([$userId]);
        return $stmt->fetchAll();
    }

    /** 我发出的待处理邀请 */
    public static function outgoingRequests(int $userId): array
    {
        $stmt = Db::pdo()->prepare(
            "SELECT r.id, r.to_user_id AS user_id, u.userid, u.username, u.email, u.avatar, r.created_at
             FROM friend_requests r
             JOIN users u ON u.id = r.to_user_id
             WHERE r.from_user_id = ? AND r.status = 'pending'
             ORDER BY r.id DESC"
        );
        $stmt->execute([$userId]);
        return $stmt->fetchAll();
    }

    /**
     * 发送好友邀请。
     * @return array{status: string, request_id: int}  status: pending | accepted（反向自动互认）
     */
    public static function sendRequest(int $fromId, int $toId): array
    {
        if ($fromId === $toId) {
            throw AppException::validation('不能添加自己为好友');
        }
        $toUser = UserRepository::findById($toId);
        if ($toUser === null) {
            throw AppException::userNotFound();
        }
        if ((int)$toUser['is_banned'] === 1) {
            throw AppException::peerBanned();   // 封禁用户不能被邀请
        }
        if (self::areFriends($fromId, $toId)) {
            throw AppException::alreadyFriends();
        }

        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            // 1) 对方已先邀请我 → 自动互认，直接成为好友
            $stmt = $pdo->prepare(
                "SELECT id FROM friend_requests
                 WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' FOR UPDATE"
            );
            $stmt->execute([$toId, $fromId]);
            $reverse = $stmt->fetchColumn();
            if ($reverse !== false) {
                $pdo->prepare("UPDATE friend_requests SET status = 'accepted' WHERE id = ?")
                    ->execute([$reverse]);
                self::insertFriendship($fromId, $toId);
                $pdo->commit();
                return ['status' => 'accepted', 'request_id' => (int)$reverse];
            }

            // 2) 我已发送过待处理请求 → 拒绝重复发送
            $stmt = $pdo->prepare(
                "SELECT id FROM friend_requests
                 WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' FOR UPDATE"
            );
            $stmt->execute([$fromId, $toId]);
            $mine = $stmt->fetchColumn();
            if ($mine !== false) {
                throw AppException::requestExists();
            }

            // 3) 曾被拒绝 → 复用该行重新置为 pending（同一方向唯一）
            $stmt = $pdo->prepare(
                "SELECT id FROM friend_requests
                 WHERE from_user_id = ? AND to_user_id = ? AND status = 'rejected' FOR UPDATE"
            );
            $stmt->execute([$fromId, $toId]);
            $rejected = $stmt->fetchColumn();
            if ($rejected !== false) {
                $pdo->prepare("UPDATE friend_requests SET status = 'pending', created_at = NOW() WHERE id = ?")
                    ->execute([$rejected]);
                $pdo->commit();
                return ['status' => 'pending', 'request_id' => (int)$rejected];
            }

            // 4) 全新请求；同方向存在历史记录（如删除好友后遗留的 accepted 行）→ 复用该行重新置为 pending（v1.4 修复：删除好友后可重新添加）
            try {
                $pdo->prepare('INSERT INTO friend_requests (from_user_id, to_user_id, status) VALUES (?, ?, ?)')
                    ->execute([$fromId, $toId, 'pending']);
                $reqId = (int)$pdo->lastInsertId();
                $pdo->commit();
                return ['status' => 'pending', 'request_id' => $reqId];
            } catch (PDOException $e) {
                if ((int)($e->errorInfo[1] ?? 0) === 1062) {
                    // 唯一键冲突：同方向已有历史行（accepted/rejected），复用并重新置为 pending
                    $pdo->prepare(
                        "UPDATE friend_requests SET status = 'pending', created_at = NOW() WHERE from_user_id = ? AND to_user_id = ?"
                    )->execute([$fromId, $toId]);
                    $stmt = $pdo->prepare('SELECT id FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? LIMIT 1');
                    $stmt->execute([$fromId, $toId]);
                    $reqId = (int)$stmt->fetchColumn();
                    $pdo->commit();
                    return ['status' => 'pending', 'request_id' => $reqId];
                }
                throw $e;
            }
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /** 接受好友请求（仅接收方可操作） */
    public static function acceptRequest(int $meId, int $requestId): array
    {
        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            $stmt = $pdo->prepare(
                "SELECT * FROM friend_requests
                 WHERE id = ? AND to_user_id = ? AND status = 'pending' FOR UPDATE"
            );
            $stmt->execute([$requestId, $meId]);
            $req = $stmt->fetch();
            if ($req === false) {
                throw AppException::notFound('请求不存在或已被处理');
            }

            $pdo->prepare("UPDATE friend_requests SET status = 'accepted' WHERE id = ?")
                ->execute([$requestId]);
            self::insertFriendship((int)$req['from_user_id'], (int)$req['to_user_id']);
            $pdo->commit();

            $friend = UserRepository::findById((int)$req['from_user_id']);
            return UserRepository::toPublic($friend);
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }
    }

    /** 拒绝好友请求（仅接收方可操作） */
    public static function rejectRequest(int $meId, int $requestId): void
    {
        $stmt = Db::pdo()->prepare(
            "UPDATE friend_requests SET status = 'rejected'
             WHERE id = ? AND to_user_id = ? AND status = 'pending'"
        );
        $stmt->execute([$requestId, $meId]);
        if ($stmt->rowCount() === 0) {
            throw AppException::notFound('请求不存在或已被处理');
        }
    }

    /** 插入双向好友关系（INSERT IGNORE 保证幂等） */
    private static function insertFriendship(int $a, int $b): void
    {
        $stmt = Db::pdo()->prepare(
            'INSERT IGNORE INTO friendships (user_id, friend_id) VALUES (?, ?), (?, ?)'
        );
        $stmt->execute([$a, $b, $b, $a]);
    }

    /**
     * 删除好友（v1.4）：双向解除好友关系，双方好友列表同步移除。
     *  - 与拉黑互相独立：删除就是删除，不影响/不依赖任何一方的拉黑状态；
     *  - 单聊会话消息保留（不清历史，除非用户手动逐条删除）；
     *  - 好友请求历史保留（重新添加时复用同一行，见 sendRequest）。
     * @return int 删除的关系行数（正常应为 2）
     */
    public static function deleteFriend(int $meId, int $friendId): int
    {
        if ($meId === $friendId) {
            throw AppException::validation('不能删除自己');
        }
        if (!self::areFriends($meId, $friendId)) {
            throw AppException::notFound('你们还不是好友');
        }
        $stmt = Db::pdo()->prepare(
            'DELETE FROM friendships
             WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)'
        );
        $stmt->execute([$meId, $friendId, $friendId, $meId]);
        return $stmt->rowCount();
    }

    // ================= 用户搜索（邀请好友入口） =================

    /**
     * 按用户ID/用户名/邮箱搜索可邀请的用户（排除自己与封禁用户），
     * 并标注与当前用户的关系：none / pending_out（我已发出）/ pending_in（对方邀请了我）/ friends。
     */
    public static function searchUsers(int $meId, string $q, int $limit = 20): array
    {
        $q = str_replace(['%', '_'], '', $q);   // 去掉 LIKE 通配符
        $like = '%' . $q . '%';

        $stmt = Db::pdo()->prepare(
            'SELECT id, userid, username, email, avatar
             FROM users
             WHERE id <> ? AND is_banned = 0 AND (userid LIKE ? OR username LIKE ? OR email LIKE ?)
             ORDER BY username ASC
             LIMIT ' . max(1, (int)$limit)
        );
        $stmt->execute([$meId, $like, $like, $like]);
        $users = $stmt->fetchAll();
        if ($users === []) {
            return [];
        }

        // 批量取关系状态，避免 N+1 查询
        $friendIds = array_flip(self::friendIds($meId));

        $outgoing = [];   // to_user_id => request_id
        $stmt = Db::pdo()->prepare(
            "SELECT id, to_user_id FROM friend_requests WHERE from_user_id = ? AND status = 'pending'"
        );
        $stmt->execute([$meId]);
        foreach ($stmt->fetchAll() as $r) {
            $outgoing[(int)$r['to_user_id']] = (int)$r['id'];
        }

        $incoming = [];   // from_user_id => request_id
        $stmt = Db::pdo()->prepare(
            "SELECT id, from_user_id FROM friend_requests WHERE to_user_id = ? AND status = 'pending'"
        );
        $stmt->execute([$meId]);
        foreach ($stmt->fetchAll() as $r) {
            $incoming[(int)$r['from_user_id']] = (int)$r['id'];
        }

        foreach ($users as &$u) {
            $uid = (int)$u['id'];
            if (isset($friendIds[$uid])) {
                $u['relation'] = 'friends';
            } elseif (isset($incoming[$uid])) {
                $u['relation'] = 'pending_in';
                $u['request_id'] = $incoming[$uid];
            } elseif (isset($outgoing[$uid])) {
                $u['relation'] = 'pending_out';
                $u['request_id'] = $outgoing[$uid];
            } else {
                $u['relation'] = 'none';
            }
            $u['id'] = $uid;
        }
        return $users;
    }
}
