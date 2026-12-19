<?php
declare(strict_types=1);

/**
 * 配置加载器：读取项目根目录的 config.php（由安装向导生成，格式见 config.example.php）。
 */
final class Config
{
    private static ?array $data = null;

    public static function load(): array
    {
        if (self::$data === null) {
            $file = self::baseDir() . '/config.php';
            if (!is_file($file)) {
                throw new RuntimeException('config.php 不存在，请先访问 install.php 完成安装');
            }
            self::$data = require $file;
        }
        return self::$data;
    }

    /** 点号取值：Config::get('db.host') */
    public static function get(string $key, mixed $default = null): mixed
    {
        $node = self::load();
        foreach (explode('.', $key) as $part) {
            if (!is_array($node) || !array_key_exists($part, $node)) {
                return $default;
            }
            $node = $node[$part];
        }
        return $node;
    }

    public static function baseDir(): string
    {
        return dirname(__DIR__);
    }

    /** 是否已安装（install.lock 存在） */
    public static function isInstalled(): bool
    {
        return is_file(self::baseDir() . '/install.lock');
    }
}
