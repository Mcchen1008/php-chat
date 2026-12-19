<?php
declare(strict_types=1);

/**
 * 安装状态辅助：install.lock 是“已安装”的唯一标志。
 */
final class Install
{
    public static function lockFile(): string
    {
        return Config::baseDir() . '/install.lock';
    }

    public static function isInstalled(): bool
    {
        return is_file(self::lockFile());
    }

    /** 安装完成后生成 install.lock；再次访问安装向导/站点时据此提示已安装 */
    public static function writeLock(): void
    {
        $info = [
            'installed_at'  => date('Y-m-d H:i:s'),
            'php_version'   => PHP_VERSION,
            'mysql_version' => (string)Db::pdo()->query('SELECT VERSION()')->fetchColumn(),
        ];
        file_put_contents(
            self::lockFile(),
            json_encode($info, JSON_UNESCAPED_UNICODE | JSON_PRETTY_PRINT)
        );
    }

    public static function readLock(): array
    {
        $raw = (string)@file_get_contents(self::lockFile());
        $info = json_decode($raw, true);
        return is_array($info) ? $info : [];
    }
}
