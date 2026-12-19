<?php
/**
 * 通用辅助函数：JSON 输出、站点设置读写、URL 生成
 */

/** 输出 JSON 并结束 */
function json_out($data, int $code = 200): void {
    http_response_code($code);
    header('Content-Type: application/json; charset=utf-8');
    echo json_encode($data, JSON_UNESCAPED_UNICODE);
    exit;
}

/** 成功响应 */
function json_ok(array $data = []): void {
    json_out(['ok' => 1] + $data);
}

/** 失败响应 */
function json_err(string $msg, int $code = 400, array $extra = []): void {
    json_out(['ok' => 0, 'msg' => $msg] + $extra, $code);
}

/** 读单个设置项 */
function get_setting(string $key, string $default = ''): string {
    global $SETTINGS;
    return isset($SETTINGS[$key]) ? (string)$SETTINGS[$key] : $default;
}

/** 读全部设置 */
function get_all_settings(): array {
    global $SETTINGS;
    return $SETTINGS;
}

/** 批量写设置（键值数组） */
function save_settings(array $kv): void {
    global $PDO, $SETTINGS;
    $st = $PDO->prepare('INSERT INTO settings (skey, svalue) VALUES (?, ?) ON DUPLICATE KEY UPDATE svalue = VALUES(svalue)');
    foreach ($kv as $k => $v) {
        $st->execute([(string)$k, (string)$v]);
        $SETTINGS[$k] = (string)$v;
    }
}

/** 站点设置默认值 */
function default_settings(): array {
    return [
        'site_name'       => 'PHP Chat',
        'site_icon'       => '',
        'rewrite_enabled' => '1',
    ];
}

/** 页面 URL：伪静态开启 → /path；关闭 → /index.php?p=path */
function page_url(string $path): string {
    return get_setting('rewrite_enabled') === '1' ? '/' . ltrim($path, '/') : '/index.php?p=' . $path;
}

/** API URL：伪静态开启 → /api/xxx；关闭 → /index.php?api=xxx */
function api_url(string $path): string {
    return get_setting('rewrite_enabled') === '1' ? '/api/' . ltrim($path, '/') : '/index.php?api=' . $path;
}

/** HTML 转义（用于 PHP 渲染的少量片段） */
function e(?string $s): string {
    return htmlspecialchars((string)$s, ENT_QUOTES, 'UTF-8');
}

/** 将字段值限定为白名单之一 */
function in_enum(string $v, array $allowed, string $fallback): string {
    return in_array($v, $allowed, true) ? $v : $fallback;
}

/** 读取 JSON 请求体（POST/PUT） */
function body(): array {
    static $b = null;
    if ($b === null) {
        $raw = file_get_contents('php://input');
        $b = json_decode($raw ?: '[]', true);
        if (!is_array($b)) $b = [];
    }
    return $b;
}

/** JSON 体 / 表单 / GET 三来源取值 */
function input(string $key, $default = null) {
    $b = body();
    if (array_key_exists($key, $b)) return $b[$key];
    if (isset($_POST[$key])) return $_POST[$key];
    if (isset($_GET[$key])) return $_GET[$key];
    return $default;
}

/** 取一个 trim 后的字符串输入 */
function input_str(string $key, string $default = ''): string {
    $v = input($key, $default);
    return is_scalar($v) ? trim((string)$v) : $default;
}

/** 取一个整数输入 */
function input_int(string $key, int $default = 0): int {
    $v = input($key, $default);
    return is_numeric($v) ? (int)$v : $default;
}
