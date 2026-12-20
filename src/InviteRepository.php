<?php
declare(strict_types=1);

/**
 * 注册邀请码（invite_codes 表）数据访问。
 *
 * 规则（v1.4 P0）：
 *  - register.mode = 'invite' 时注册必须携带有效邀请码；
 *  - 一码有次数限制（max_uses）与有效期限制（expires_at），可多次使用；
 *  - 用完（used_count >= max_uses）或过期（expires_at <= now）即失效；
 *  - 消费在事务中锁定行校验，注册失败不扣次数。
 */
final class InviteRepository
{
    /** 生成邀请码（IMCH-XXXX-XXXX，去除易混淆字符） */
    public static function generateCode(): string
    {
        $alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
        $seg = function () use ($alphabet) {
            $s = '';
            for ($i = 0; $i < 4; $i++) {
                $s .= $alphabet[random_int(0, strlen($alphabet) - 1)];
            }
            return $s;
        };
        return 'IMCH-' . $seg() . '-' . $seg();
    }

    /** 创建邀请码 */
    public static function create(int $maxUses, int $validDays, ?int $createdBy): array
    {
        $pdo = Db::pdo();
        for ($i = 0; $i < 5; $i++) {
            $code = self::generateCode();
            try {
                $stmt = $pdo->prepare(
                    'INSERT INTO invite_codes (code, max_uses, expires_at, created_by)
                     VALUES (?, ?, DATE_ADD(NOW(), INTERVAL ? DAY), ?)'
                );
                $stmt->execute([$code, $maxUses, $validDays, $createdBy]);
                $id = (int)$pdo->lastInsertId();
                return self::getById($id) ?? [];
            } catch (PDOException $e) {
                // 码冲突（唯一键）重试，其余抛出
                if ((int)($e->errorInfo[1] ?? 0) !== 1062) {
                    throw $e;
                }
            }
        }
        throw AppException::server('邀请码生成失败，请重试');
    }

    public static function getById(int $id): ?array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT c.*, u.username AS creator_name
             FROM invite_codes c LEFT JOIN users u ON u.id = c.created_by
             WHERE c.id = ? LIMIT 1'
        );
        $stmt->execute([$id]);
        return $stmt->fetch() ?: null;
    }

    /** 按码查询（注册校验用） */
    public static function findByCode(string $code): ?array
    {
        $stmt = Db::pdo()->prepare('SELECT * FROM invite_codes WHERE code = ? LIMIT 1');
        $stmt->execute([$code]);
        return $stmt->fetch() ?: null;
    }

    /** 邀请码状态：active 可用 / exhausted 已用完 / expired 已过期 */
    public static function statusOf(array $row): string
    {
        if (strtotime((string)$row['expires_at']) <= time()) {
            return 'expired';
        }
        if ((int)$row['used_count'] >= (int)$row['max_uses']) {
            return 'exhausted';
        }
        return 'active';
    }

    /** 全部邀请码（管理后台列表，倒序） */
    public static function list(int $limit = 200): array
    {
        $stmt = Db::pdo()->prepare(
            'SELECT c.id, c.code, c.max_uses, c.used_count, c.expires_at, c.created_by,
                    c.created_at, u.username AS creator_name
             FROM invite_codes c LEFT JOIN users u ON u.id = c.created_by
             ORDER BY c.id DESC LIMIT ' . max(1, min(200, $limit))
        );
        $stmt->execute();
        $rows = $stmt->fetchAll();
        foreach ($rows as &$r) {
            $r['status'] = self::statusOf($r);
        }
        unset($r);
        return $rows;
    }

    /** 删除邀请码（返回是否存在） */
    public static function delete(int $id): bool
    {
        $stmt = Db::pdo()->prepare('DELETE FROM invite_codes WHERE id = ?');
        $stmt->execute([$id]);
        return $stmt->rowCount() > 0;
    }

    /**
     * 在事务中校验并消费一次邀请码（供注册流程调用）。
     * 校验：存在 → 未过期 → 未用完；满足则 used_count+1。
     * 调用方需在同一事务内完成用户创建，失败时回滚（不扣次数）。
     * @return array{code: string} 成功返回码信息；失败抛业务异常
     */
    public static function consumeInTransaction(PDO $pdo, string $code): array
    {
        $stmt = $pdo->prepare('SELECT * FROM invite_codes WHERE code = ? FOR UPDATE');
        $stmt->execute([$code]);
        $row = $stmt->fetch();
        if ($row === false) {
            throw AppException::validation('邀请码不存在');
        }
        if (strtotime((string)$row['expires_at']) <= time()) {
            throw AppException::validation('邀请码已过期');
        }
        if ((int)$row['used_count'] >= (int)$row['max_uses']) {
            throw AppException::validation('邀请码使用次数已达上限');
        }
        $pdo->prepare('UPDATE invite_codes SET used_count = used_count + 1 WHERE id = ?')
            ->execute([(int)$row['id']]);
        return ['code' => (string)$row['code']];
    }

    /** 清理已过期邀请码（签发新码时顺带执行，保持列表干净） */
    public static function pruneExpired(): void
    {
        Db::pdo()->prepare('DELETE FROM invite_codes WHERE expires_at <= NOW()')->execute();
    }
}
