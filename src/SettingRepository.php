<?php
declare(strict_types=1);

/**
 * 系统设置（settings 表）数据访问。
 *
 * 键约定（v1.4 P0 起按模块分组，全部为可配置项，默认值偏安全）：
 *   站点品牌：
 *     site_name 站点名称；site_logo 站点 Logo URL；site_icon 浏览器图标 URL；
 *     rewrite_enabled 伪静态开关（'1'/'0'，两种 URL 形式服务端始终同时可用）
 *   好友模块：
 *     friends.allow_delete 是否允许用户删除好友（'1' 默认开启；删除为双向解除，
 *       与拉黑互相独立，单聊会话保留）
 *   账号模块：
 *     account.allow_change_password 是否允许用户自助修改密码（'1' 默认开启；
 *       改密成功后强制重新登录，旧会话失效）
 *   注册模块：
 *     register.mode 注册模式：'off' 关闭（默认）/ 'invite' 邀请码 / 'open' 开放；
 *     register.invite_uses 单个邀请码可使用次数（1-1000）；
 *     register.invite_days 邀请码有效期天数（1-365）
 *   消息模块：
 *     msg.recall_window 消息撤回时间窗口（秒，0-86400，默认 120；窗口内显示「撤回」）；
 *     msg.allow_delete_overtime 超过撤回窗口后是否允许「删除」（仅删自己侧，
 *       默认允许）
 *   上传模块：
 *     upload.enabled 是否允许上传图片/文件（'1' 默认开启）；
 *     upload.max_size_mb 单文件大小上限 MB（1-100，默认 10）；
 *     upload.ext_whitelist 扩展名白名单（逗号分隔，默认含常用图片/文档/压缩包，.js 在列）；
 *     upload.allow_js 是否允许上传 .js（'1' 默认允许；.js 可传但绝不执行，预览走纯文本）。
 *       .php/.phtml/.phar 等危险扩展在服务端硬编码禁传，不受白名单影响
 *   找回密码模块（Beta）：
 *     recover.enabled 找回开关（'0' 默认关闭；不建议开启，邮箱系统接入后再正式启用）；
 *     recover.force_logout 重置后是否强制该账号重新登录（'1' 默认）；
 *     recover.log_enabled 是否记录重置操作日志（'1' 默认）；
 *     recover.rate_limit 同一 IP/账号短时间最大尝试次数（1-100，默认 5，15 分钟窗口）；
 *     recover.notify_user 重置后是否站内通知用户「密码被重置过」（'0' 默认）
 *   实时推送模块：
 *     realtime.enabled 长连接开关（'1' 默认开启；关闭后仅轮询）；
 *     realtime.poll_interval 轮询间隔秒数（1-60，默认 3，作为断线补偿兜底）
 *
 * 说明：安装时 settings 表无行，全部走默认值；管理员在后台保存后落库。
 * 配置变更由 api.php 写入 op_logs 操作日志（键名 旧值→新值）。
 */
final class SettingRepository
{
    /** 全部允许写入的键白名单（防止任意键注入） */
    public const KEYS = [
        'site_name', 'site_logo', 'site_icon', 'rewrite_enabled',
        'friends.allow_delete',
        'account.allow_change_password',
        'register.mode', 'register.invite_uses', 'register.invite_days',
        'msg.recall_window', 'msg.allow_delete_overtime',
        'upload.enabled', 'upload.max_size_mb', 'upload.ext_whitelist', 'upload.allow_js',
        'recover.enabled', 'recover.force_logout', 'recover.log_enabled', 'recover.rate_limit', 'recover.notify_user',
        'realtime.enabled', 'realtime.poll_interval',
    ];

    /** settings/public 公开下发的子集（前端渲染与交互需要；其余键不下发） */
    public const PUBLIC_KEYS = [
        'site_name', 'site_logo', 'site_icon', 'rewrite_enabled',
        'friends.allow_delete',
        'account.allow_change_password',
        'register.mode',
        'recover.enabled',
        'msg.recall_window', 'msg.allow_delete_overtime',
        'upload.enabled', 'upload.max_size_mb', 'upload.ext_whitelist', 'upload.allow_js',
        'realtime.enabled', 'realtime.poll_interval',
    ];

    private const DEFAULTS = [
        'site_name' => 'IM Chat',
        'site_logo' => '',
        'site_icon' => '',
        'rewrite_enabled' => '1',
        'friends.allow_delete' => '1',
        'account.allow_change_password' => '1',
        'register.mode' => 'off',
        'register.invite_uses' => '10',
        'register.invite_days' => '7',
        'msg.recall_window' => '120',
        'msg.allow_delete_overtime' => '1',
        'upload.enabled' => '1',
        'upload.max_size_mb' => '10',
        'upload.ext_whitelist' => 'jpg,jpeg,png,gif,webp,svg,txt,md,csv,json,js,css,pdf,zip,mp3,mp4',
        'upload.allow_js' => '1',
        'recover.enabled' => '0',
        'recover.force_logout' => '1',
        'recover.log_enabled' => '1',
        'recover.rate_limit' => '5',
        'recover.notify_user' => '0',
        'realtime.enabled' => '1',
        'realtime.poll_interval' => '3',
    ];

    /** 读取全部设置（合并默认值，返回完整键值对） */
    public static function all(): array
    {
        $map = self::DEFAULTS;
        $keys = self::KEYS;
        $ph = implode(',', array_fill(0, count($keys), '?'));
        $stmt = Db::pdo()->prepare("SELECT name, value FROM settings WHERE name IN ($ph)");
        $stmt->execute($keys);
        foreach ($stmt->fetchAll() as $r) {
            if (in_array($r['name'], $keys, true)) {
                $map[$r['name']] = (string)$r['value'];
            }
        }
        return $map;
    }

    /** 公开子集（settings/public）：仅下发前端需要的键 */
    public static function public(): array
    {
        $all = self::all();
        return array_intersect_key($all, array_flip(self::PUBLIC_KEYS));
    }

    /** 读取单个设置（字符串） */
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

    /** 读取单个设置为开关（'1'/'0'，缺省时取默认值） */
    public static function flag(string $key): bool
    {
        return self::get($key) === '1';
    }

    /** 读取单个设置为整数（非法/未设置时取默认值） */
    public static function int(string $key): int
    {
        $v = filter_var(self::get($key), FILTER_VALIDATE_INT);
        if ($v === false || $v < 0) {
            $d = filter_var(self::DEFAULTS[$key] ?? '', FILTER_VALIDATE_INT);
            return $d === false ? 0 : (int)$d;
        }
        return (int)$v;
    }

    /**
     * 批量保存设置（仅白名单键；传入的键值对会覆盖，未传入的键不动）。
     * 值统一 trim 后存储；空值也允许写入（表示恢复默认展示）。
     * 校验由调用方（api.php admin/settings）完成。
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
