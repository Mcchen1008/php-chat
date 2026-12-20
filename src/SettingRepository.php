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
        'site.url',
        'friends.allow_delete',
        'account.allow_change_password', 'account.change_password_email_verify', 'account.change_password_valid_minutes',
        'register.mode', 'register.invite_uses', 'register.invite_days',
        'register.email_verify', 'register.verify_method', 'register.verify_valid_minutes', 'register.unverified_policy',
        'msg.recall_window', 'msg.allow_delete_overtime',
        'upload.enabled', 'upload.max_size_mb', 'upload.ext_whitelist', 'upload.allow_js',
        'recover.enabled', 'recover.force_logout', 'recover.log_enabled', 'recover.rate_limit', 'recover.notify_user',
        'recover.email_reset', 'recover.token_valid_minutes',
        'realtime.enabled', 'realtime.poll_interval', 'realtime.ws_backend',
        'mail.global_enabled', 'mail.channel',
        'mail.smtp.host', 'mail.smtp.port', 'mail.smtp.encryption', 'mail.smtp.username', 'mail.smtp.password',
        'mail.smtp.from_email', 'mail.smtp.from_name', 'mail.smtp.timeout',
        'mail.log_enabled', 'mail.rate_limit',
        'mail.offline.enabled', 'mail.offline.window_minutes', 'mail.offline.min_interval_minutes',
        'chatserver.base_url', 'chatserver.internal_key', 'chatserver.ws_url',
        'mail.tpl.register_verify_enabled', 'mail.tpl.register_verify_subject', 'mail.tpl.register_verify_body',
        'mail.tpl.password_change_verify_enabled', 'mail.tpl.password_change_verify_subject', 'mail.tpl.password_change_verify_body',
        'mail.tpl.password_reset_enabled', 'mail.tpl.password_reset_subject', 'mail.tpl.password_reset_body',
        'mail.tpl.password_reset_notify_enabled', 'mail.tpl.password_reset_notify_subject', 'mail.tpl.password_reset_notify_body',
        'mail.tpl.register_welcome_enabled', 'mail.tpl.register_welcome_subject', 'mail.tpl.register_welcome_body',
        'mail.tpl.offline_message_enabled', 'mail.tpl.offline_message_subject', 'mail.tpl.offline_message_body',
        'mail.tpl.login_alert_enabled', 'mail.tpl.login_alert_subject', 'mail.tpl.login_alert_body',
        'verify.fail_lock',
    ];

    /** settings/public 公开下发的子集（前端渲染与交互需要；其余键不下发） */
    public const PUBLIC_KEYS = [
        'site_name', 'site_logo', 'site_icon', 'rewrite_enabled',
        'friends.allow_delete',
        'account.allow_change_password', 'account.change_password_email_verify',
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
        'site.url' => '',
        'friends.allow_delete' => '1',
        'account.allow_change_password' => '1',
        'account.change_password_email_verify' => '0',
        'account.change_password_valid_minutes' => '15',
        'register.mode' => 'off',
        'register.invite_uses' => '10',
        'register.invite_days' => '7',
        'register.email_verify' => 'follow',   // off | on | follow（follow=开放注册时强制验证，邀请码注册不强制）
        'register.verify_method' => 'code',    // code（6 位验证码）| link（邮件链接，需配置站点地址）
        'register.verify_valid_minutes' => '15',
        'register.unverified_policy' => 'pending',   // pending 未激活（不能登录）| restrict 限制发消息（可登录）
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
        'recover.email_reset' => '0',          // 邮件重置（开启后走正式邮件流程，替代 Beta 直接改密）
        'recover.token_valid_minutes' => '30',
        'realtime.enabled' => '1',
        'realtime.poll_interval' => '3',
        'realtime.ws_backend' => 'builtin',    // builtin（PHP 内置 tools/ws_server.php）| chatserver
        'mail.global_enabled' => '1',          // 全局发信总闸（SMTP 未配置时业务仍不可用）
        'mail.channel' => 'direct',            // direct（PHP 原生 socket SMTP）| chatserver（Rust 代发）
        'mail.smtp.host' => '',
        'mail.smtp.port' => '587',
        'mail.smtp.encryption' => 'tls',       // none（明文）| tls（STARTTLS）| ssl（隐式 TLS）
        'mail.smtp.username' => '',
        'mail.smtp.password' => '',
        'mail.smtp.from_email' => '',
        'mail.smtp.from_name' => '',           // 空 = 使用站点名称
        'mail.smtp.timeout' => '10',
        'mail.log_enabled' => '1',
        'mail.rate_limit' => '10',             // 同一收件邮箱每小时最大发信数
        'mail.offline.enabled' => '0',         // 离线消息邮件提醒（默认关闭）
        'mail.offline.window_minutes' => '10',
        'mail.offline.min_interval_minutes' => '30',
        'chatserver.base_url' => '',           // chat-server 内部接口地址（如 http://127.0.0.1:8082）
        'chatserver.internal_key' => '',       // 内部接口鉴权 key（空 = 不校验）
        'chatserver.ws_url' => '',             // 对外 WS 地址（空 = 同域 /ws 路径，即 Nginx 反代形态）
        'mail.tpl.register_verify_enabled' => '1',
        'mail.tpl.register_verify_subject' => '【{{site_name}}】注册验证码：{{code}}',
        'mail.tpl.register_verify_body' => '<p>你好 {{username}}，</p><p>你正在 {{site_name}} 注册账号，验证码为：</p><p style="font-size:22px;font-weight:bold;letter-spacing:4px;">{{code}}</p>{{raw_link_block}}<p>有效期 {{minutes}} 分钟，请勿泄露给他人。如非本人操作请忽略本邮件。</p>',
        'mail.tpl.password_change_verify_enabled' => '1',
        'mail.tpl.password_change_verify_subject' => '【{{site_name}}】修改密码验证码：{{code}}',
        'mail.tpl.password_change_verify_body' => '<p>你好 {{username}}，</p><p>你正在 {{site_name}} 修改登录密码，验证码为：</p><p style="font-size:22px;font-weight:bold;letter-spacing:4px;">{{code}}</p><p>有效期 {{minutes}} 分钟。如非本人操作，请立即登录并检查账号安全。</p>',
        'mail.tpl.password_reset_enabled' => '1',
        'mail.tpl.password_reset_subject' => '【{{site_name}}】找回密码',
        'mail.tpl.password_reset_body' => '<p>你好，</p><p>我们收到了你重置 {{site_name}} 账号（{{login}}）密码的请求。重置验证码：</p><p style="font-size:22px;font-weight:bold;letter-spacing:4px;">{{code}}</p>{{raw_link_block}}<p>有效期 {{minutes}} 分钟，验证码一次性使用。如非本人操作请忽略本邮件。</p>',
        'mail.tpl.password_reset_notify_enabled' => '1',
        'mail.tpl.password_reset_notify_subject' => '【{{site_name}}】你的密码已被重置',
        'mail.tpl.password_reset_notify_body' => '<p>你好 {{username}}，</p><p>你的 {{site_name}} 账号密码已于 {{time}} 被重置。如非本人操作，请立即联系管理员。</p>',
        'mail.tpl.register_welcome_enabled' => '1',
        'mail.tpl.register_welcome_subject' => '欢迎加入 {{site_name}}',
        'mail.tpl.register_welcome_body' => '<p>你好 {{username}}，</p><p>欢迎加入 {{site_name}}！你的账号已创建成功，即刻开始与好友聊天吧。</p>',
        'mail.tpl.offline_message_enabled' => '0',   // 离线消息邮件提醒（默认关闭）
        'mail.tpl.offline_message_subject' => '【{{site_name}}】你有 {{count}} 条新消息',
        'mail.tpl.offline_message_body' => '<p>你好 {{username}}，</p><p>你不在线期间收到了 <b>{{count}}</b> 条新消息{{summary}}。</p><p>登录 {{site_name}} 即可查看。</p>',
        'mail.tpl.login_alert_enabled' => '0',       // 登录异常通知（默认关闭，P1 接触发）
        'mail.tpl.login_alert_subject' => '【{{site_name}}】账号登录提醒',
        'mail.tpl.login_alert_body' => '<p>你好 {{username}}，</p><p>你的账号于 {{time}} 有一次新的登录（IP {{ip}}）。如非本人操作，请立即修改密码。</p>',
        'verify.fail_lock' => '5',             // 验证码最大失败尝试次数（超过作废需重发）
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
