<?php
declare(strict_types=1);

/**
 * 邮箱验证码 / 令牌仓库（email_verifications 表，v1.5）。
 *
 * 安全设计：
 *  - 验证码/令牌只存 sha256 哈希，不存明文（防库泄露枚举）；
 *  - 一次性：验证通过即置 used_at；
 *  - 过期：后台按用途可配有效期；
 *  - 防暴力：失败尝试次数达到后台阈值（verify.fail_lock）即作废整条记录，需重新发送；
 *  - 重发限流：同一邮箱同一用途 60 秒内只能签发一次（上层也可叠加全局邮件限流）。
 */
final class EmailVerification
{
    public const PURPOSE_REGISTER = 'register';
    public const PURPOSE_PASSWORD_CHANGE = 'password_change';
    public const PURPOSE_PASSWORD_RESET = 'password_reset';

    /**
     * 签发验证码（6 位数字）或令牌（method=link 时 32 位 hex）。
     * @return array{code: string, method: string, minutes: int} code 为明文（仅返回给调用方用于拼邮件）
     */
    public static function issue(string $purpose, string $email, ?int $userId, string $method = 'code'): array
    {
        $email = strtolower(trim($email));
        // 重发限流：同邮箱同用途 60 秒内一次
        $stmt = Db::pdo()->prepare(
            'SELECT COUNT(*) FROM email_verifications WHERE email = ? AND purpose = ? AND created_at > NOW() - INTERVAL 60 SECOND'
        );
        $stmt->execute([$email, $purpose]);
        if ((int)$stmt->fetchColumn() > 0) {
            throw AppException::validation('发送过于频繁，请 1 分钟后再试');
        }

        $minutes = self::validMinutes($purpose);
        $code = $method === 'link'
            ? bin2hex(random_bytes(16))
            : str_pad((string)random_int(0, 999999), 6, '0', STR_PAD_LEFT);

        $stmt = Db::pdo()->prepare(
            'INSERT INTO email_verifications (purpose, user_id, email, code_hash, expires_at, ip)
             VALUES (?, ?, ?, ?, DATE_ADD(NOW(), INTERVAL ? MINUTE), ?)'
        );
        $stmt->execute([
            $purpose,
            $userId,
            $email,
            hash('sha256', $code),
            $minutes,
            substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45),
        ]);
        return ['code' => $code, 'method' => $method, 'minutes' => $minutes];
    }

    /**
     * 校验并消费验证码/令牌（一次性）。失败尝试计数，超限作废。
     * @return int|null 匹配到的 user_id（未关联时 null）
     */
    public static function verify(string $purpose, string $email, string $code): ?int
    {
        $email = strtolower(trim($email));
        $code = trim($code);
        if ($code === '') {
            throw AppException::validation('请输入验证码');
        }
        $hash = hash('sha256', $code);
        $stmt = Db::pdo()->prepare(
            'SELECT * FROM email_verifications
             WHERE email = ? AND purpose = ? AND used_at IS NULL AND expires_at > NOW()
             ORDER BY id DESC LIMIT 1'
        );
        $stmt->execute([$email, $purpose]);
        $row = $stmt->fetch();
        if ($row === false) {
            throw AppException::validation('验证码已过期或不存在，请重新获取');
        }
        $lock = max(1, SettingRepository::int('verify.fail_lock'));
        if ((int)$row['attempts'] >= $lock) {
            throw AppException::validation('尝试次数过多，验证码已作废，请重新获取');
        }
        if (!hash_equals((string)$row['code_hash'], $hash)) {
            Db::pdo()->prepare('UPDATE email_verifications SET attempts = attempts + 1 WHERE id = ?')
                ->execute([(int)$row['id']]);
            $left = max(0, $lock - ((int)$row['attempts'] + 1));
            throw AppException::validation($left > 0 ? "验证码不正确（还可尝试 {$left} 次）" : '尝试次数过多，验证码已作废，请重新获取');
        }
        // 消费（一次性）
        Db::pdo()->prepare('UPDATE email_verifications SET used_at = NOW() WHERE id = ?')->execute([(int)$row['id']]);
        return $row['user_id'] !== null ? (int)$row['user_id'] : null;
    }

    /** 按用途读取有效期分钟数（后台配置，缺省走默认值） */
    public static function validMinutes(string $purpose): int
    {
        $key = match ($purpose) {
            self::PURPOSE_REGISTER => 'register.verify_valid_minutes',
            self::PURPOSE_PASSWORD_CHANGE => 'account.change_password_valid_minutes',
            self::PURPOSE_PASSWORD_RESET => 'recover.token_valid_minutes',
            default => 'register.verify_valid_minutes',
        };
        $v = SettingRepository::int($key);
        return ($v > 0 && $v <= 1440) ? $v : 15;
    }

    /** 清理过期记录（签发时顺带执行） */
    public static function prune(): void
    {
        Db::pdo()->prepare('DELETE FROM email_verifications WHERE expires_at <= NOW() - INTERVAL 1 DAY')->execute();
    }
}
