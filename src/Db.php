<?php
declare(strict_types=1);

/**
 * PDO 连接管理（单例）。
 * 全部业务查询使用 PDO 预处理语句（EMULATE_PREPARES=false，数据库侧真预处理），防 SQL 注入。
 *
 * v1.5（P0.5）：支持表前缀（安装向导第 1 步可配，config.php db.prefix）。
 * 实现方式：PrefixedPDO 在 prepare/query/exec 入口对 SQL 中的表名做统一重写
 * （\busers\b → {prefix}users），业务代码零改动；已知表名单独列出，
 * 不会误伤列名/参数。安装向导执行 schema.sql 时也走同一重写器，
 * 建出的真实表带前缀、外键引用同步重写。
 */
final class Db
{
    private static ?PDO $pdo = null;

    /** 已知表名（重写白名单；与 schema.sql 保持一致） */
    public const TABLES = [
        'users', 'friend_requests', 'friendships', 'messages', 'settings',
        'groups', 'group_members', 'group_messages',
        'attachments', 'group_message_deletes', 'invite_codes',
        'realtime_tokens', 'recover_attempts', 'op_logs',
        'mail_logs', 'email_verifications',
        // 安装器临时表
        '__install_test__',
    ];

    /** 当前表前缀（空 = 不启用） */
    private static string $prefix = '';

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
            self::$prefix = (string)($c['prefix'] ?? '');
            self::$pdo = new PrefixedPDO($dsn, $c['username'], $c['password'], [
                PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
                PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
                PDO::ATTR_EMULATE_PREPARES   => false,
            ], self::$prefix);
            // 统一东八区，保证 created_at 与 PHP 端时间一致
            self::$pdo->exec("SET time_zone = '+08:00'");
        }
        return self::$pdo;
    }

    /**
     * SQL 表名重写（安装向导与非 PDO 连接场景也可直接调用）。
     * @param string $sql 任意 SQL
     * @param string $prefix 表前缀（空 = 原样返回）
     */
    public static function rewriteSql(string $sql, string $prefix): string
    {
        if ($prefix === '') {
            return $sql;
        }
        $tables = implode('|', self::TABLES);
        // 词边界匹配整词表名；反引号在捕获组外，输出统一为 `前缀.表名`
        return (string)preg_replace(
            '/`?\b(' . $tables . ')\b`?/',
            '`' . $prefix . '$1`',
            $sql
        );
    }

    /** 当前表前缀（供安装器校验表名） */
    public static function prefix(): string
    {
        return self::$prefix;
    }
}

/**
 * 带表前缀重写的 PDO（仅重写 SQL 文本，其余行为与 PDO 一致）。
 */
final class PrefixedPDO extends PDO
{
    private string $prefix;

    public function __construct(string $dsn, ?string $username, ?string $password, array $options, string $prefix)
    {
        parent::__construct($dsn, $username, $password, $options);
        $this->prefix = $prefix;
    }

    private function rw(string $sql): string
    {
        return Db::rewriteSql($sql, $this->prefix);
    }

    public function prepare(string $query, array $options = []): PDOStatement|false
    {
        return parent::prepare($this->rw($query), $options);
    }

    public function query(string $query, ?int $fetchMode = null, mixed ...$fetchModeArgs): PDOStatement|false
    {
        $stmt = parent::prepare($this->rw($query));
        if ($stmt === false) {
            return false;
        }
        if ($fetchMode !== null) {
            $stmt->setFetchMode($fetchMode, ...$fetchModeArgs);
        }
        $stmt->execute();
        return $stmt;
    }

    public function exec(string $query): int|false
    {
        return parent::exec($this->rw($query));
    }
}
