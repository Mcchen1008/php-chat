<?php
declare(strict_types=1);

/**
 * 用户表（users）数据访问。全部使用 PDO 预处理语句。
 */
final class UserRepository
{
    public static function findById(int $id): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT id, username, email, password_hash, role, is_banned, avatar, created_at
             FROM users WHERE id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 登录查找：用户名或邮箱任一匹配 */
    public static function findByLogin(string $login): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT id, username, email, password_hash, role, is_banned, avatar, created_at
             FROM users WHERE username = ? OR email = ? LIMIT 1'
        );
        $stmt->execute([$login, $login]);
        return $stmt->fetch() ?: null;
    }

    public static function usernameExists(string $username): bool
    {
        $stmt = Db::pdo()->prepare('SELECT 1 FROM users WHERE username = ? LIMIT 1');
        $stmt->execute([$username]);
        return (bool)$stmt->fetch();
    }

    public static function emailExists(string $email): bool
    {
        $stmt = Db::pdo()->prepare('SELECT 1 FROM users WHERE email = ? LIMIT 1');
        $stmt->execute([$email]);
        return (bool)$stmt->fetch();
    }

    /** 创建用户（密码需先 password_hash） */
    public static function create(string $username, string $email, string $passwordHash, string $role = 'user'): array
    {
        $stmt = Db::pdo()->prepare(
            'INSERT INTO users (username, email, password_hash, role) VALUES (?, ?, ?, ?)'
        );
        $stmt->execute([$username, $email, $passwordHash, $role]);
        $u = self::findById((int)Db::pdo()->lastInsertId());
        if ($u === null) {
            throw AppException::server('用户创建失败');
        }
        return $u;
    }

    /** 用户列表（管理员用），支持用户名/邮箱关键字搜索 */
    public static function listUsers(string $q = '', int $limit = 200): array
    {
        $sql = 'SELECT id, username, email, role, is_banned, avatar, created_at FROM users';
        $params = [];
        if ($q !== '') {
            $q = str_replace(['%', '_'], '', $q);   // 去掉 LIKE 通配符，避免误匹配
            $sql .= ' WHERE username LIKE ? OR email LIKE ?';
            $like = '%' . $q . '%';
            $params = [$like, $like];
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

    /** 输出到 API 的用户公开信息（剔除敏感字段） */
    public static function toPublic(array $u): array
    {
        return [
            'id'         => (int)$u['id'],
            'username'   => $u['username'],
            'email'      => $u['email'],
            'role'       => $u['role'],
            'is_banned'  => (int)$u['is_banned'],
            'avatar'     => $u['avatar'],
            'created_at' => $u['created_at'],
        ];
    }
}
