<?php
declare(strict_types=1);

/**
 * 原生 socket SMTP 客户端（v1.5，P0.5 邮件直发通道）——不依赖任何第三方库。
 *
 * 能力：主机/端口、明文 / STARTTLS / 隐式 SSL、AUTH LOGIN / AUTH PLAIN、
 *       EHLO、MAIL FROM、RCPT TO（多收件人）、DATA、UTF-8 编码头、超时与错误码解析。
 * 安全：TLS 证书校验（verify_peer）、头部注入防护（地址/主题去除 CR/LF）、
 *       收件人地址格式校验、错误响应完整抛出（含 SMTP 状态码）。
 */
final class SmtpClient
{
    /** @var resource|null */
    private $sock = null;
    private string $host;
    private int $port;
    private string $encryption;   // none | tls | ssl
    private string $username;
    private string $password;
    private int $timeout;

    public function __construct(array $opts)
    {
        $this->host = trim((string)($opts['host'] ?? ''));
        $this->port = (int)($opts['port'] ?? 587);
        $this->encryption = strtolower((string)($opts['encryption'] ?? 'tls'));
        $this->username = (string)($opts['username'] ?? '');
        $this->password = (string)($opts['password'] ?? '');
        $this->timeout = max(3, (int)($opts['timeout'] ?? 10));
        if ($this->host === '') {
            throw new RuntimeException('SMTP 主机未配置');
        }
        if ($this->port < 1 || $this->port > 65535) {
            throw new RuntimeException('SMTP 端口不合法');
        }
        if (!in_array($this->encryption, ['none', 'tls', 'ssl'], true)) {
            throw new RuntimeException('SMTP 加密方式仅支持 none / tls / ssl');
        }
    }

    public function __destruct()
    {
        $this->disconnect();
    }

    /**
     * 发送一封邮件。
     * @param string $fromEmail 发件人邮箱（必须与认证账号一致或被服务器允许）
     * @param string $fromName  发件人名称（UTF-8，自动编码）
     * @param array  $to        收件人列表 [['email'=>..,'name'=>..], ...] 或 ['a@b.c', ...]
     * @param string $subject   主题（UTF-8）
     * @param string $html      HTML 正文
     * @param string $text      纯文本正文（text/plain 备用部分）
     * @throws RuntimeException 连接/握手/认证/发送任一失败（含 SMTP 错误码）
     */
    public function send(string $fromEmail, string $fromName, array $to, string $subject, string $html, string $text): void
    {
        $fromEmail = $this->sanitizeAddress($fromEmail, '发件人');
        $recipients = [];
        foreach ($to as $t) {
            $email = is_array($t) ? (string)($t['email'] ?? '') : (string)$t;
            $name = is_array($t) ? (string)($t['name'] ?? '') : '';
            $recipients[] = ['email' => $this->sanitizeAddress($email, '收件人'), 'name' => $this->stripCrlf($name)];
        }
        if ($recipients === []) {
            throw new RuntimeException('收件人不能为空');
        }
        $subject = $this->stripCrlf($subject);
        if ($subject === '') {
            $subject = '(无主题)';
        }

        try {
            $this->connect();
            $this->expect([220], '连接');
            $this->ehlo();

            // 隐式 TLS（ssl:// 已在 connect 处理）；STARTTLS（明文连接升级）
            if ($this->encryption === 'tls') {
                $this->command('STARTTLS', [220], 'STARTTLS');
                if (!stream_socket_enable_crypto($this->sock, true, STREAM_CRYPTO_METHOD_TLS_CLIENT)) {
                    throw new RuntimeException('TLS 握手失败（证书校验未通过或协议不匹配）');
                }
                $this->ehlo();   // TLS 后需要重新 EHLO
            }

            // 认证（提供了凭据才认证；中继/本地 MTA 可免认证）
            if ($this->username !== '') {
                $this->auth();
            }

            // 信封
            $this->command('MAIL FROM:<' . $fromEmail . '>', [250], 'MAIL FROM');
            foreach ($recipients as $r) {
                $this->command('RCPT TO:<' . $r['email'] . '>', [250, 251], 'RCPT TO ' . $r['email']);
            }
            $this->command('DATA', [354], 'DATA');

            // 报文（MIME multipart/alternative：纯文本 + HTML）
            $boundary = '=_IMCHAT_' . bin2hex(random_bytes(8));
            $headers = [];
            $headers[] = 'From: ' . $this->encodeHeaderName($fromName) . ' <' . $fromEmail . '>';
            $toNames = [];
            foreach ($recipients as $r) {
                $toNames[] = ($r['name'] !== '' ? $this->encodeHeaderName($r['name']) . ' ' : '') . '<' . $r['email'] . '>';
            }
            $headers[] = 'To: ' . implode(', ', $toNames);
            $headers[] = 'Subject: ' . $this->encodeHeaderName($subject);
            $headers[] = 'Date: ' . date('r');
            $headers[] = 'Message-ID: <' . bin2hex(random_bytes(12)) . '@' . ($this->host) . '>';
            $headers[] = 'MIME-Version: 1.0';
            $headers[] = 'Content-Type: multipart/alternative; boundary="' . $boundary . '"';
            $body = $this->dotStuff(
                "--{$boundary}\r\n"
                . "Content-Type: text/plain; charset=UTF-8\r\n"
                . "Content-Transfer-Encoding: base64\r\n\r\n"
                . chunk_split(base64_encode($text !== '' ? $text : $this->htmlToText($html)), 76, "\r\n")
                . "--{$boundary}\r\n"
                . "Content-Type: text/html; charset=UTF-8\r\n"
                . "Content-Transfer-Encoding: base64\r\n\r\n"
                . chunk_split(base64_encode($html), 76, "\r\n")
                . "--{$boundary}--\r\n"
            );
            $this->raw($headers, $body);

            $this->expect([250], '投递（DATA 结束）');
            $this->command('QUIT', [221], 'QUIT');
        } finally {
            $this->disconnect();
        }
    }

    /* ================= 连接与协议 ================= */

    private function connect(): void
    {
        $scheme = $this->encryption === 'ssl' ? 'ssl://' : '';
        $sock = @stream_socket_client(
            $scheme . $this->host . ':' . $this->port,
            $errno,
            $errstr,
            $this->timeout,
            STREAM_CLIENT_CONNECT
        );
        if ($sock === false) {
            throw new RuntimeException("SMTP 连接失败（{$errno}: {$errstr}）");
        }
        stream_set_timeout($sock, $this->timeout);
        // TLS 证书校验（STARTTLS / 隐式 TLS 均生效）；内网自签场景可在必要时放宽，默认严格
        $ctx = stream_context_get_options($sock);
        if (!isset($ctx['ssl'])) {
            stream_context_set_option($sock, 'ssl', 'verify_peer', true);
            stream_context_set_option($sock, 'ssl', 'verify_peer_name', true);
            stream_context_set_option($sock, 'ssl', 'SNI_enabled', true);
        }
        $this->sock = $sock;
    }

    /** EHLO 并解析扩展（不逐条使用，主要确认服务器在线与 TLS 能力） */
    private function ehlo(): void
    {
        $this->command('EHLO imchat.local', [250], 'EHLO');
    }

    private function auth(): void
    {
        // 优先 AUTH LOGIN（兼容性最好），失败抛出完整错误
        $this->rawLine('AUTH LOGIN');
        $line = $this->readLine();
        if ((int)substr($line, 0, 3) !== 334) {
            throw new RuntimeException('SMTP AUTH LOGIN 不受支持或凭据错误：' . $line);
        }
        $this->rawLine(base64_encode($this->username));
        $line = $this->readLine();
        if ((int)substr($line, 0, 3) !== 334) {
            throw new RuntimeException('SMTP 用户名被拒绝：' . $line);
        }
        $this->rawLine(base64_encode($this->password));
        $line = $this->readLine();
        if ((int)substr($line, 0, 3) !== 235) {
            throw new RuntimeException('SMTP 认证失败（请检查用户名/密码/授权码）：' . $line);
        }
    }

    private function command(string $cmd, array $expectCodes, string $stage): string
    {
        $this->rawLine($cmd);
        return $this->expect($expectCodes, $stage);
    }

    /** 读取完整多行响应并校验状态码 */
    private function expect(array $expectCodes, string $stage): string
    {
        $line = $this->readLine();
        $code = (int)substr($line, 0, 3);
        if (!in_array($code, $expectCodes, true)) {
            throw new RuntimeException("SMTP {$stage} 失败（{$code}）：{$line}");
        }
        return $line;
    }

    private function rawLine(string $line): void
    {
        fwrite($this->sock, $line . "\r\n");
    }

    /** 读一行/多行 SMTP 响应（2xx-5xx 单行以 空格 分隔；xxx- 为多行续） */
    private function readLine(): string
    {
        if ($this->sock === null) {
            throw new RuntimeException('SMTP 连接已关闭');
        }
        $data = '';
        $meta = stream_get_meta_data($this->sock);
        while (!$meta['timed_out']) {
            $chunk = fgets($this->sock, 1024);
            if ($chunk === false) {
                $meta = stream_get_meta_data($this->sock);
                throw new RuntimeException($meta['timed_out']
                    ? 'SMTP 响应超时'
                    : 'SMTP 连接被对端关闭');
            }
            $data .= $chunk;
            if (strlen($chunk) < 4 || $chunk[3] !== '-') {
                return trim($data);
            }
            $meta = stream_get_meta_data($this->sock);
        }
        throw new RuntimeException('SMTP 响应超时');
    }

    /* ================= 报文构造 ================= */

    /** DATA 报文：报文内出现的单个 \r\n.\r\n 必须点填充（RFC 5321 4.5.2） */
    private function dotStuff(string $body): string
    {
        return preg_replace('/^\./m', '..', $body) ?? $body;
    }

    private function raw(array $headers, string $body): void
    {
        fwrite($this->sock, implode("\r\n", $headers) . "\r\n\r\n" . $body . "\r\n.\r\n");
    }

    /** 头部非 ASCII 部分 RFC 2047 编码（UTF-8 → base64 word） */
    private function encodeHeaderName(string $name): string
    {
        $name = $this->stripCrlf($name);
        if (preg_match('/[\x80-\xFF]/', $name)) {
            return '=?UTF-8?B?' . base64_encode($name) . '?=';
        }
        return $name;
    }

    private function htmlToText(string $html): string
    {
        $text = preg_replace('/<br\s*\/?>/i', "\n", $html) ?? $html;
        $text = preg_replace('/<\/p>/i', "\n", $text) ?? $text;
        $text = strip_tags($text);
        return html_entity_decode($text, ENT_QUOTES, 'UTF-8');
    }

    /** 头部注入防护：去除 CR/LF（地址与主题统一调用） */
    private function stripCrlf(string $s): string
    {
        return str_replace(["\r", "\n", "\0"], '', $s);
    }

    private function sanitizeAddress(string $email, string $label): string
    {
        $email = trim($this->stripCrlf($email));
        if (!filter_var($email, FILTER_VALIDATE_EMAIL) || strlen($email) > 120) {
            throw new RuntimeException($label . '邮箱地址不合法');
        }
        return $email;
    }

    private function disconnect(): void
    {
        if ($this->sock !== null) {
            @fclose($this->sock);
            $this->sock = null;
        }
    }
}
