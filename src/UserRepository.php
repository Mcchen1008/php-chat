<?php
declare(strict_types=1);

/**
 * 用户表（users）数据访问。全部使用 PDO 预处理语句。
 *
 * v1.1 字段约定：
 *   userid   = 用户ID（登录名，全局唯一不可重复，登录凭据之一）
 *   username = 用户名（公开展示名，可重复）
 *   id       = 内部自增主键（消息/好友外键引用）
 */
final class UserRepository
{
    /** SELECT 公共字段（v1.4：含 pwd_version 等；v1.5：含 email_verified/last_seen_at） */
    private const FIELDS =
        'id, userid, username, email, password_hash, role, is_banned, avatar, bio, created_at, pwd_version, last_reset_at, reset_notice_seen, email_verified, last_seen_at';

    public static function findById(int $id): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . ' FROM users WHERE id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 登录查找：用户ID（userid）或邮箱任一匹配（userid 唯一键为 ci 排序规则，大小写不敏感） */
    public static function findByLogin(string $login): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT ' . self::FIELDS . ' FROM users WHERE userid = ? OR email = ? LIMIT 1'
        );
        $stmt->execute([$login, $login]);
        return $stmt->fetch() ?: null;
    }

    /** 用户ID（登录名）是否已存在；excludeId 用于编辑时排除自身 */
    public static function useridExists(string $userid, int $excludeId = 0): bool
    {
        $stmt = Db::pdo()->prepare(
            'SELECT 1 FROM users WHERE userid = ? AND id <> ? LIMIT 1'
        );
        $stmt->execute([$userid, $excludeId]);
        return (bool)$stmt->fetch();
    }

    public static function emailExists(string $email, int $excludeId = 0): bool
    {
        $stmt = Db::pdo()->prepare(
            'SELECT 1 FROM users WHERE email = ? AND id <> ? LIMIT 1'
        );
        $stmt->execute([$email, $excludeId]);
        return (bool)$stmt->fetch();
    }

    /** 创建用户（密码需先 password_hash；v1.5：emailVerified 支持注册邮箱验证的未激活状态） */
    public static function create(string $userid, string $username, string $email, string $passwordHash, string $role = 'user', int $emailVerified = 1): array
    {
        $stmt = Db::pdo()->prepare(
            'INSERT INTO users (userid, username, email, password_hash, role, email_verified) VALUES (?, ?, ?, ?, ?, ?)'
        );
        $stmt->execute([$userid, $username, $email, $passwordHash, $role, $emailVerified]);
        $u = self::findById((int)Db::pdo()->lastInsertId());
        if ($u === null) {
            throw AppException::server('用户创建失败');
        }
        return $u;
    }

    /** 标记邮箱已验证（注册激活，v1.5） */
    public static function setEmailVerified(int $id, int $flag): void
    {
        Db::pdo()->prepare('UPDATE users SET email_verified = ? WHERE id = ?')->execute([$flag, $id]);
    }

    /** 节流更新最近活跃时间（60 秒内不重复写，供离线邮件聚合窗口判断，v1.5） */
    public static function touchLastSeen(int $id): void
    {
        try {
            Db::pdo()->prepare(
                'UPDATE users SET last_seen_at = NOW() WHERE id = ? AND (last_seen_at IS NULL OR last_seen_at < NOW() - INTERVAL 60 SECOND)'
            )->execute([$id]);
        } catch (Throwable $e) { /* 非关键路径，失败忽略 */ }
    }

    /**
     * 编辑用户（管理员后台）：按传入字段局部更新，未传的字段不动。
     * $fields 允许的键：userid / username / email / password_hash / role。
     * 唯一性校验（userid/email）由调用方完成，这里只负责落库。
     */
    public static function update(int $id, array $fields): array
    {
        $allowed = ['userid', 'username', 'email', 'password_hash', 'role'];
        $sets = [];
        $params = [];
        foreach ($allowed as $col) {
            if (!array_key_exists($col, $fields)) {
                continue;
            }
            $sets[] = "{$col} = ?";
            $params[] = $fields[$col];
        }
        if ($sets === []) {
            throw AppException::validation('没有需要修改的字段');
        }
        $params[] = $id;
        $stmt = Db::pdo()->prepare('UPDATE users SET ' . implode(', ', $sets) . ' WHERE id = ?');
        $stmt->execute($params);

        $u = self::findById($id);
        if ($u === null) {
            throw AppException::userNotFound();
        }
        return $u;
    }

    /** 用户列表（管理员用），支持用户ID/用户名/邮箱关键字搜索 */
    public static function listUsers(string $q = '', int $limit = 200): array
    {
        $sql = 'SELECT id, userid, username, email, role, is_banned, avatar, created_at FROM users';
        $params = [];
        if ($q !== '') {
            $q = str_replace(['%', '_'], '', $q);   // 去掉 LIKE 通配符，避免误匹配
            $sql .= ' WHERE userid LIKE ? OR username LIKE ? OR email LIKE ?';
            $like = '%' . $q . '%';
            $params = [$like, $like, $like];
        }
        // LIMIT 由 (int) 强转后拼接，仅可能是整数，无注入风险
        $sql .= ' ORDER BY id DESC LIMIT ' . max(1, (int)$limit);

        $stmt = Db::pdo()->prepare($sql);
        $stmt->execute($params);
        return $stmt->fetchAll();
    }

    /** 统计（管理员面板卡片） */
    public static function counts(): array
    {
        $row = Db::pdo()->query(
            "SELECT COUNT(*) AS total,
                    COALESCE(SUM(is_banned = 1), 0) AS banned,
                    COALESCE(SUM(is_banned = 0), 0) AS active,
                    COALESCE(SUM(role = 'admin'), 0) AS admins
             FROM users"
        )->fetch();
        return array_map('intval', $row);
    }

    /** 管理员数量（编辑用户降级时，防止把最后一个管理员降级导致后台锁死） */
    public static function adminCount(): int
    {
        return (int)Db::pdo()
            ->query("SELECT COUNT(*) FROM users WHERE role = 'admin'")
            ->fetchColumn();
    }

    public static function setBanned(int $id, int $flag): array
    {
        $stmt = Db::pdo()->prepare('UPDATE users SET is_banned = ? WHERE id = ?');
        $stmt->execute([$flag, $id]);
        $u = self::findById($id);
        if ($u === null) {
            throw AppException::userNotFound();
        }
        return $u;
    }

    /**
     * 更新密码哈希并使旧会话全部失效（v1.4）。
     * pwd_version +1：所有持有旧版本号的会话在下一请求即被判定失效（强制重新登录）。
     * 用于：自助修改密码 / 管理员重置 / 找回密码重置。
     * @param string|null $lastResetAt 非空时记录重置时间（找回/管理员重置，站内通知用）
     */
    public static function updatePassword(int $id, string $passwordHash, ?string $lastResetAt = null): void
    {
        $sql = 'UPDATE users SET password_hash = ?, pwd_version = pwd_version + 1';
        $params = [$passwordHash];
        if ($lastResetAt !== null) {
            $sql .= ', last_reset_at = ?, reset_notice_seen = 0';
            $params[] = $lastResetAt;
        }
        $sql .= ' WHERE id = ?';
        $params[] = $id;
        $stmt = Db::pdo()->prepare($sql);
        $stmt->execute($params);
    }

    /** 仅递增密码版本号（密码哈希由 update() 落库后调用，使旧会话失效，v1.4） */
    public static function bumpPwdVersion(int $id, ?string $lastResetAt = null): void
    {
        $sql = 'UPDATE users SET pwd_version = pwd_version + 1';
        $params = [];
        if ($lastResetAt !== null) {
            $sql .= ', last_reset_at = ?, reset_notice_seen = 0';
            $params[] = $lastResetAt;
        }
        $sql .= ' WHERE id = ?';
        $params[] = $id;
        Db::pdo()->prepare($sql)->execute($params);
    }

    /** 标记「密码被重置」站内通知为已读（v1.4） */
    public static function markResetNoticeSeen(int $id): void
    {
        Db::pdo()->prepare('UPDATE users SET reset_notice_seen = 1 WHERE id = ?')
            ->execute([$id]);
    }

    /**
     * 修改自己的资料（明信片页）：展示名 / 简介。局部更新，传哪个改哪个。
     * email / password / userid 不在此接口范围内（分别由注册流程与管理员后台维护）。
     */
    public static function updateProfile(int $id, array $fields): array
    {
        $allowed = [];
        $params = [];
        if (isset($fields['username'])) {
            $allowed[] = 'username = ?';
            $params[] = $fields['username'];
        }
        if (isset($fields['bio'])) {
            $allowed[] = 'bio = ?';
            $params[] = $fields['bio'];
        }
        if ($allowed === []) {
            throw AppException::validation('没有需要修改的字段');
        }
        $params[] = $id;
        $stmt = Db::pdo()->prepare('UPDATE users SET ' . implode(', ', $allowed) . ' WHERE id = ?');
        $stmt->execute($params);
        $u = self::findById($id);
        if ($u === null) {
            throw AppException::userNotFound();
        }
        return $u;
    }

    /** 输出到 API 的用户公开信息（剔除敏感字段） */
    public static function toPublic(array $u): array
    {
        return [
            'id'         => (int)$u['id'],
            'userid'     => $u['userid'],      // 登录ID（唯一）
            'username'   => $u['username'],    // 展示名（可重复）
            'email'      => $u['email'],
            'role'       => $u['role'],
            'is_banned'  => (int)$u['is_banned'],
            'avatar'     => $u['avatar'],
            'bio'        => (string)($u['bio'] ?? ''),   // 简介（明信片页展示，v1.3）
            'created_at' => $u['created_at'],
        ];
    }
}
