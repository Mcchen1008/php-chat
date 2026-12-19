<?php
declare(strict_types=1);

/**
 * 系统设置（settings 表）数据访问。
 *
 * 键约定：
 *   site_name 站点名称（登录页标题、侧栏标题、<title> 等）
 *   site_logo 站点 Logo 图片 URL（侧栏 / 登录页展示，空串表示仅显示文字）
 *   site_icon 浏览器图标（favicon）URL（空串表示使用默认 assets/img/favicon.svg）
 *   rewrite_enabled 伪静态开关：'1' 前端生成 /xxx/xxx 路径样式；'0' 生成参数样式。
 *     两种形式服务端始终同时可用，开关只决定前端生成哪一种链接（见 index.php 头部注释）。
 *
 * 说明：安装时 settings 表无行，全部走默认值；管理员在后台“系统设置”页保存后落库。
 */
final class SettingRepository
{
    /** 全部允许写入的键白名单（防止任意键注入） */
    public const KEYS = ['site_name', 'site_logo', 'site_icon', 'rewrite_enabled'];

    private const DEFAULTS = [
        'site_name' => 'IM Chat',
        'site_logo' => '',
        'site_icon' => '',
        'rewrite_enabled' => '1',
    ];

    /** 读取全部设置（合并默认值，返回完整键值对） */
    public static function all(): array
    {
        $rows = Db::pdo()->query(
            'SELECT name, value FROM settings WHERE name IN ("site_name", "site_logo", "site_icon", "rewrite_enabled")'
        )->fetchAll();
        $map = self::DEFAULTS;
        foreach ($rows as $r) {
            if (in_array($r['name'], self::KEYS, true)) {
                $map[$r['name']] = (string)$r['value'];
            }
        }
        return $map;
    }

    /** 读取单个设置 */
    public static function get(string $key): string
    {
        if (!in_array($key, self::KEYS, true)) {
            return '';
        }
        $stmt = Db::pdo()->prepare('SELECT value FROM settings WHERE name = ? LIMIT 1');
        $stmt->execute([$key]);
        $v = $stmt->fetchColumn();
        return $v === false ? self::DEFAULTS[$key] : (string)$v;
    }

    /**
     * 批量保存设置（仅白名单键；传入的键值对会覆盖，未传入的键不动）。
     * 值统一 trim 后存储；空值也允许写入（表示恢复默认展示）。
     */
    public static function save(array $values): int
    {
        $stmt = Db::pdo()->prepare(
            'INSERT INTO settings (name, value) VALUES (?, ?)
             ON DUPLICATE KEY UPDATE value = VALUES(value)'
        );
        $n = 0;
        foreach ($values as $key => $value) {
            if (!in_array($key, self::KEYS, true)) {
                continue;
            }
            $stmt->execute([$key, trim((string)$value)]);
            $n++;
        }
        return $n;
    }
}
