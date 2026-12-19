<?php
declare(strict_types=1);

/**
 * 参数校验工具（API 与安装向导共用）。校验失败抛 AppException(400, 40010)。
 */
final class Validator
{
    /** 取字符串并校验长度（mb 长度） */
    public static function str(array $in, string $key, int $min = 1, int $max = 255, string $label = '参数'): string
    {
        $v = trim((string)($in[$key] ?? ''));
        $len = mb_strlen($v);
        if ($len < $min || $len > $max) {
            throw AppException::validation(sprintf('%s长度需在 %d - %d 字符之间', $label, $min, $max));
        }
        return $v;
    }

    public static function email(array $in, string $key = 'email', string $label = '邮箱'): string
    {
        $v = self::str($in, $key, 5, 120, $label);
        if (!filter_var($v, FILTER_VALIDATE_EMAIL)) {
            throw AppException::validation('邮箱格式不正确');
        }
        return $v;
    }

    /** 用户ID（登录名）：3-32 位，仅字母/数字/下划线，首字符为字母或数字，全局唯一 */
    public static function userid(array $in, string $key = 'userid', string $label = '用户ID'): string
    {
        $v = self::str($in, $key, 3, 32, $label);
        if (!preg_match('/^[A-Za-z0-9][A-Za-z0-9_]*$/', $v)) {
            throw AppException::validation('用户ID仅支持字母、数字和下划线，且以字母或数字开头');
        }
        return $v;
    }

    /** 用户名（公开展示名）：2-32 位，中文/字母/数字/下划线，可重复 */
    public static function username(array $in, string $key = 'username', string $label = '用户名'): string
    {
        $v = self::str($in, $key, 2, 32, $label);
        if (!preg_match('/^[A-Za-z0-9_\x{4e00}-\x{9fa5}]+$/u', $v)) {
            throw AppException::validation('用户名仅支持中文、字母、数字和下划线');
        }
        return $v;
    }

    /** 密码：6-64 位（不做 trim，允许空格） */
    public static function password(array $in, string $key = 'password', string $label = '密码'): string
    {
        $v = (string)($in[$key] ?? '');
        if (strlen($v) < 6 || strlen($v) > 64) {
            throw AppException::validation(sprintf('%s长度需在 %d - %d 位之间', $label, 6, 64));
        }
        return $v;
    }

    /** 正整数 */
    public static function int(array $in, string $key, string $label = 'ID', int $min = 1, int $max = PHP_INT_MAX): int
    {
        $v = filter_var($in[$key] ?? null, FILTER_VALIDATE_INT);
        if ($v === false || $v < $min || $v > $max) {
            throw AppException::validation(sprintf('%s不合法', $label));
        }
        return $v;
    }

    /** 聊天内容：1-2000 字符，统一换行符 */
    public static function content(array $in, string $key = 'content'): string
    {
        $v = (string)($in[$key] ?? '');
        $v = str_replace(["\r\n", "\r"], "\n", $v);
        $len = mb_strlen($v);
        if ($len < 1 || $len > 2000) {
            throw AppException::validation('消息内容需在 1 - 2000 字符之间');
        }
        return $v;
    }
}
