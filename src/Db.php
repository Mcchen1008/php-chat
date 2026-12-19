<?php
declare(strict_types=1);

/**
 * PDO 连接管理（单例）。
 * 全部业务查询使用 PDO 预处理语句（EMULATE_PREPARES=false，数据库侧真预处理），防 SQL 注入。
 */
final class Db
{
    private static ?PDO $pdo = null;

    public static function pdo(): PDO
    {
        if (self::$pdo === null) {
            $c = Config::get('db');
            $dsn = sprintf(
                'mysql:host=%s;port=%d;dbname=%s;charset=%s',
                $c['host'],
                (int)$c['port'],
                $c['database'],
                $c['charset'] ?? 'utf8mb4'
            );
            self::$pdo = new PDO($dsn, $c['username'], $c['password'], [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => false,
            ]);
            // 统一东八区，保证 created_at 与 PHP 端时间一致
            self::$pdo->exec("SET time_zone = '+08:00'");
        }
        return self::$pdo;
    }
}
