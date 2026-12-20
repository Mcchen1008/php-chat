<?php
declare(strict_types=1);

/**
 * 统一发信入口（v1.5，P0.5）——业务只调本类，不感知具体通道。
 *
 * 职责：全局开关 → 通道选择（direct PHP 原生 SMTP / chatserver Rust 代发）→
 *       限流 → 模板渲染 → 发送 → 失败回退 → 发送日志。
 *
 * 通道说明：
 *  - direct：原生 socket SMTP（src/Mail/SmtpClient.php，零第三方依赖）；
 *  - chatserver：POST {chatserver.base_url}/internal/mail/send 由 Rust 代发，
 *    带幂等键防重复；失败且 direct 已配置时自动回退 direct。
 *
 * 安全与边界：
 *  - SMTP 未配置 → send() 抛异常并由调用方给出「邮件服务未配置」提示，不静默失败；
 *  - 模板来自 settings（后台可编辑/启停），变量 {{var}} 替换，变量值统一 HTML 转义；
 *  - 限流：同一收件邮箱每小时发信数上限（mail.rate_limit），超限记 skipped 日志；
 *  - 日志：mail_logs 记录通道/模板/收件人/结果/失败原因（mail.log_enabled 控制）。
 */
final class MailManager
{
    /** @var array<string,bool> chat-server 健康检查短缓存（进程内，60s） */
    private static array $chatserverHealthCache = [];

    /* ================= 业务模板发送 ================= */

    /**
     * 按模板发送（模板键 + 变量）。模板未启用时不发送（记 skipped）。
     * 模板可用变量由调用方传入；渲染时统一追加 site_name / site_url。
     * @return array{sent: bool, reason?: string}
     */
    public static function sendTemplate(string $templateKey, string $toEmail, array $vars = [], array $opts = []): array
    {
        $tpl = self::template($templateKey);
        if (!$tpl['enabled']) {
            return self::logAndReturn($opts['channel'] ?? null, $templateKey, $toEmail, '', 'skipped', '模板已停用');
        }
        $vars['site_name'] = SettingRepository::get('site_name');
        $vars['site_url'] = SettingRepository::get('site.url');
        $subject = self::render($tpl['subject'], $vars);
        $body = self::render($tpl['body'], $vars);
        $textAlt = trim(strip_tags(preg_replace('/<br\s*\/?>/i', "\n", $body) ?? $body));
        return self::send($toEmail, $subject, $body, $textAlt, $templateKey, $opts);
    }

    /* ================= 底层发送 ================= */

    /**
     * 发送原始邮件（统一入口核心）。失败抛异常前记录失败日志；
     * chatserver 失败且 direct 已配置时自动回退。
     * @param array $opts {from_name?: string, log?: bool, log_ip?: string, skip_rate_limit?: bool}
     * @return array{sent: bool, reason?: string}
     */
    public static function send(string $toEmail, string $subject, string $html, string $text = '', string $templateKey = 'custom', array $opts = []): array
    {
        $toEmail = strtolower(trim($toEmail));
        if (!filter_var($toEmail, FILTER_VALIDATE_EMAIL)) {
            throw AppException::validation('收件邮箱地址不合法');
        }
        $logEnabled = SettingRepository::flag('mail.log_enabled');

        // 全局开关
        if (!SettingRepository::flag('mail.global_enabled')) {
            return self::finish(null, $templateKey, $toEmail, $subject, 'skipped', '邮件功能已由管理员关闭', $logEnabled);
        }
        // 限流（同一收件邮箱每小时上限；系统内部通知可豁免）
        if (empty($opts['skip_rate_limit'])) {
            $limit = max(1, SettingRepository::int('mail.rate_limit'));
            $stmt = Db::pdo()->prepare(
                "SELECT COUNT(*) FROM mail_logs WHERE to_email = ? AND status = 'success' AND created_at > NOW() - INTERVAL 1 HOUR"
            );
            $stmt->execute([$toEmail]);
            if ((int)$stmt->fetchColumn() >= $limit) {
                return self::finish(null, $templateKey, $toEmail, $subject, 'skipped', '发送过于频繁（每小时上限 ' . $limit . ' 封）', $logEnabled);
            }
        }

        $channel = self::channel();
        $fromName = SettingRepository::get('mail.smtp.from_name');
        if ($fromName === '') {
            $fromName = SettingRepository::get('site_name');
        }

        // chat-server 通道：未配置/不健康时回退 direct
        $attempted = [];
        if ($channel === 'chatserver') {
            $attempted[] = 'chatserver';
            try {
                self::sendViaChatserver($toEmail, $subject, $html, $text, $templateKey);
                return self::finish('chatserver', $templateKey, $toEmail, $subject, 'success', null, $logEnabled);
            } catch (Throwable $e) {
                $chatErr = 'chat-server 代发失败：' . $e->getMessage();
                if (!self::directConfigured()) {
                    return self::finish('chatserver', $templateKey, $toEmail, $subject, 'failed', $chatErr, $logEnabled);
                }
                // 回退 direct（记下回退原因并入最终错误链）
                $fallback = self::sendViaDirect($toEmail, $subject, $html, $text, $templateKey, $fromName, $opts);
                return self::finish('direct', $templateKey, $toEmail, $subject,
                    $fallback['sent'] ? 'success' : 'failed',
                    $fallback['sent'] ? null : ($chatErr . '；回退 direct 仍失败：' . $fallback['reason']),
                    $logEnabled);
            }
        }

        // direct 通道
        $attempted[] = 'direct';
        try {
            self::sendViaDirect($toEmail, $subject, $html, $text, $templateKey, $fromName, $opts);
            return self::finish('direct', $templateKey, $toEmail, $subject, 'success', null, $logEnabled);
        } catch (Throwable $e) {
            return self::finish('direct', $templateKey, $toEmail, $subject, 'failed', $e->getMessage(), $logEnabled);
        }
    }

    /** 通道选择（chatserver 未配置时强制 direct） */
    public static function channel(): string
    {
        $ch = SettingRepository::get('mail.channel');
        if ($ch === 'chatserver' && self::chatserverConfigured()) {
            return 'chatserver';
        }
        return 'direct';
    }

    /** PHP 直发是否已配置（SMTP 主机 + 发件人） */
    public static function directConfigured(): bool
    {
        return SettingRepository::get('mail.smtp.host') !== ''
            && SettingRepository::get('mail.smtp.from_email') !== '';
    }

    /** chat-server 是否已配置地址 */
    public static function chatserverConfigured(): bool
    {
        return SettingRepository::get('chatserver.base_url') !== '';
    }

    /** 当前发信是否可用（全局开关 + 所选通道已配置），用于前端给出明确提示 */
    public static function mailReady(): bool
    {
        if (!SettingRepository::flag('mail.global_enabled')) {
            return false;
        }
        if (self::channel() === 'chatserver') {
            return self::chatserverHealthy();
        }
        return self::directConfigured();
    }

    /** 未配置/未就绪时给用户的提示语（前端直接展示，不静默失败） */
    public static function unconfiguredMessage(): string
    {
        if (!SettingRepository::flag('mail.global_enabled')) {
            return '邮件功能已由管理员关闭，请联系管理员';
        }
        if (self::channel() === 'chatserver') {
            return '邮件服务（chat-server）未配置或未就绪，请联系管理员';
        }
        return '邮件服务未配置，请联系管理员';
    }

    /* ================= 通道实现 ================= */

    private static function sendViaDirect(string $toEmail, string $subject, string $html, string $text, string $templateKey, string $fromName, array $opts): array
    {
        if (!self::directConfigured()) {
            throw new RuntimeException('SMTP 未配置（主机或发件人为空）');
        }
        $client = new SmtpClient([
            'host' => SettingRepository::get('mail.smtp.host'),
            'port' => SettingRepository::int('mail.smtp.port') ?: 587,
            'encryption' => SettingRepository::get('mail.smtp.encryption'),
            'username' => SettingRepository::get('mail.smtp.username'),
            'password' => SettingRepository::get('mail.smtp.password'),
            'timeout' => SettingRepository::int('mail.smtp.timeout') ?: 10,
        ]);
        $client->send(
            SettingRepository::get('mail.smtp.from_email'),
            $fromName,
            [['email' => $toEmail, 'name' => (string)($opts['to_name'] ?? '')]],
            $subject,
            $html,
            $text
        );
        return ['sent' => true];
    }

    /** chat-server 代发（内部 HTTP/JSON，幂等键防重复） */
    private static function sendViaChatserver(string $toEmail, string $subject, string $html, string $text, string $templateKey): void
    {
        $base = rtrim(SettingRepository::get('chatserver.base_url'), '/');
        if ($base === '') {
            throw new RuntimeException('chat-server 地址未配置');
        }
        $payload = json_encode([
            'message_id' => bin2hex(random_bytes(16)),   // 幂等键：同一 key 重试不重发
            'template'   => $templateKey,
            'to'         => $toEmail,
            'subject'    => $subject,
            'html'       => $html,
            'text'       => $text,
            'from_name'  => SettingRepository::get('mail.smtp.from_name') ?: SettingRepository::get('site_name'),
        ], JSON_UNESCAPED_UNICODE);
        [$status, $body] = self::httpPost($base . '/internal/mail/send', $payload, 15);
        if ($status !== 200) {
            $msg = '';
            $decoded = json_decode((string)$body, true);
            if (is_array($decoded)) {
                $msg = (string)($decoded['error'] ?? json_encode($decoded, JSON_UNESCAPED_UNICODE));
            } else {
                $msg = substr((string)$body, 0, 200);
            }
            throw new RuntimeException("HTTP {$status} {$msg}");
        }
    }

    /**
     * chat-server 健康检查（结果短缓存 60s）。
     * @return array{ok: bool, error?: string, version?: string, ws_clients?: int}
     */
    public static function chatserverHealthy(bool $force = false): array
    {
        $base = rtrim(SettingRepository::get('chatserver.base_url'), '/');
        if ($base === '') {
            return ['ok' => false, 'error' => 'chat-server 地址未配置'];
        }
        $cacheKey = md5($base . SettingRepository::get('chatserver.internal_key'));
        if (!$force && isset(self::$chatserverHealthCache[$cacheKey])
            && self::$chatserverHealthCache[$cacheKey] === true) {
            return ['ok' => true];
        }
        try {
            [$status, $body] = self::httpGet($base . '/health', 5);
            if ($status !== 200) {
                return ['ok' => false, 'error' => "HTTP {$status}"];
            }
            $data = json_decode((string)$body, true);
            if (!is_array($data) || ($data['status'] ?? '') !== 'ok') {
                return ['ok' => false, 'error' => '健康检查返回异常'];
            }
            self::$chatserverHealthCache[$cacheKey] = true;
            return ['ok' => true, 'version' => (string)($data['version'] ?? ''), 'ws_clients' => (int)($data['ws_clients'] ?? 0)];
        } catch (Throwable $e) {
            unset(self::$chatserverHealthCache[$cacheKey]);
            return ['ok' => false, 'error' => $e->getMessage()];
        }
    }

    /** 通知 chat-server 重载配置（PHP 后台保存后调用，失败静默不影响保存） */
    public static function notifyChatserverReload(): void
    {
        if (!self::chatserverConfigured()) {
            return;
        }
        try {
            self::httpPost(rtrim(SettingRepository::get('chatserver.base_url'), '/') . '/internal/config/reload', '{}', 3);
        } catch (Throwable $e) {
            error_log('[mail] chatserver reload notify failed: ' . $e->getMessage());
        }
    }

    /* ================= 模板 ================= */

    /**
     * 读取模板（settings 合并代码内默认值）。
     * @return array{enabled: bool, subject: string, body: string}
     */
    public static function template(string $key): array
    {
        return [
            'enabled' => SettingRepository::flag("mail.tpl.{$key}_enabled"),
            'subject' => SettingRepository::get("mail.tpl.{$key}_subject"),
            'body' => SettingRepository::get("mail.tpl.{$key}_body"),
        ];
    }

    /** 变量替换（{{var}}；变量值统一 HTML 转义，模板主体由管理员编辑视为可信）。
     *  raw_ 前缀变量（{{raw_link_block}}）不转义——仅用于邮件正文内拼接链接等受控 HTML，
     *  取值优先 vars['raw_x']（约定不转义来源），退化 vars['x']。 */
    public static function render(string $tpl, array $vars): string
    {
        $rendered = preg_replace_callback('/\{\{(raw_)?([a-z_]+)\}\}/i', function ($m) use ($vars) {
            $raw = $m[1] !== '';
            $key = strtolower($m[2]);
            if ($raw) {
                if (array_key_exists('raw_' . $key, $vars)) {
                    return (string)$vars['raw_' . $key];   // 受控 HTML，不转义
                }
                if (array_key_exists($key, $vars)) {
                    return (string)$vars[$key];
                }
                return $m[0];
            }
            if (!array_key_exists($key, $vars)) {
                return $m[0];   // 未知变量原样保留（便于排查模板配置错误）
            }
            return htmlspecialchars((string)$vars[$key], ENT_QUOTES, 'UTF-8');
        }, $tpl) ?? $tpl;
        return $rendered;
    }

    /* ================= HTTP（原生 stream context，无 curl 依赖） ================= */

    private static function internalHeaders(): array
    {
        $key = SettingRepository::get('chatserver.internal_key');
        $h = ['Content-Type: application/json'];
        if ($key !== '') {
            $h[] = 'X-Internal-Key: ' . $key;
        }
        return $h;
    }

    /** @return array{0:int,1:string} [http_status, body] */
    private static function httpPost(string $url, string $payload, int $timeout): array
    {
        $ctx = stream_context_create(['http' => [
            'method' => 'POST',
            'header' => implode("\r\n", self::internalHeaders()),
            'content' => $payload,
            'timeout' => $timeout,
            'ignore_errors' => true,
        ]]);
        $body = @file_get_contents($url, false, $ctx);
        if ($body === false && !isset($http_response_header)) {
            throw new RuntimeException('无法连接 chat-server（' . $url . '）');
        }
        $status = 0;
        foreach ($http_response_header ?? [] as $line) {
            if (preg_match('#^HTTP/\S+\s+(\d+)#', $line, $m)) {
                $status = (int)$m[1];
            }
        }
        return [$status, (string)$body];
    }

    /** @return array{0:int,1:string} */
    private static function httpGet(string $url, int $timeout): array
    {
        $ctx = stream_context_create(['http' => [
            'method' => 'GET',
            'header' => implode("\r\n", self::internalHeaders()),
            'timeout' => $timeout,
            'ignore_errors' => true,
        ]]);
        $body = @file_get_contents($url, false, $ctx);
        if ($body === false && !isset($http_response_header)) {
            throw new RuntimeException('无法连接 chat-server（' . $url . '）');
        }
        $status = 0;
        foreach ($http_response_header ?? [] as $line) {
            if (preg_match('#^HTTP/\S+\s+(\d+)#', $line, $m)) {
                $status = (int)$m[1];
            }
        }
        return [$status, (string)$body];
    }

    /* ================= 日志 ================= */

    private static function finish(?string $channel, string $template, string $to, string $subject, string $status, ?string $error, bool $logEnabled): array
    {
        if ($logEnabled) {
            try {
                $stmt = Db::pdo()->prepare(
                    'INSERT INTO mail_logs (channel, template, to_email, subject, status, error, ip) VALUES (?, ?, ?, ?, ?, ?, ?)'
                );
                $stmt->execute([
                    $channel ?? self::channel(),
                    $template,
                    $to,
                    mb_substr($subject, 0, 255),
                    $status,
                    $error !== null ? mb_substr($error, 0, 500) : null,
                    substr((string)($_SERVER['REMOTE_ADDR'] ?? ''), 0, 45),
                ]);
            } catch (Throwable $e) {
                error_log('[mail] log write failed: ' . $e->getMessage());
            }
        }
        if ($status === 'failed') {
            throw new RuntimeException($error ?? '邮件发送失败');
        }
        if ($status === 'skipped') {
            return ['sent' => false, 'reason' => $error ?? ''];
        }
        return ['sent' => true];
    }

    /** 模板停用/未发送场景：记录并返回（不抛异常） */
    private static function logAndReturn(?string $channel, string $template, string $to, string $subject, string $status, string $reason): array
    {
        self::finish($channel, $template, $to, $subject, $status, $reason, SettingRepository::flag('mail.log_enabled'));
        return ['sent' => false, 'reason' => $reason];
    }
}
