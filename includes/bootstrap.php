<?php
/**
 * 引导文件：加载配置、连接数据库、启动会话、载入设置与认证
 * 页面与 API 统一从这里开始
 */

declare(strict_types=1);

if (!defined('APP_BOOT')) {
    define('APP_BOOT', 1);
}

$ROOT = dirname(__DIR__);

// 辅助函数先行加载（未安装时 API 需要返回 JSON）
require $ROOT . '/includes/helpers.php';

// 未安装 → 跳转安装向导
if (!file_exists($ROOT . '/config.php')) {
    // API 请求返回 JSON，页面请求重定向
    $p = $_SERVER['REQUEST_URI'] ?? '';
    if (str_contains($p, '/api/') || isset($_GET['api'])) {
        json_err('系统尚未安装，请先访问 install.php', 503, ['code' => 'not_installed']);
    }
    header('Location: install.php');
    exit;
}

$config = require $ROOT . '/config.php';

// 连接数据库（PDO 预处理防注入）
try {
    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s',
        $config['db']['host'], (int)$config['db']['port'], $config['db']['name'], $config['db']['charset'] ?? 'utf8mb4');
    $PDO = new PDO($dsn, $config['db']['user'], $config['db']['pass'], [
        PDO::ATTR_ERRMODE            => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES   => false,
    ]);
} catch (Throwable $ex) {
    http_response_code(500);
    exit('数据库连接失败：请检查 config.php 配置，或重新运行 install.php');
}

require $ROOT . '/includes/auth.php';

session_name('PHPCHATSESS');
$ssp = @session_save_path();
if ($ssp && !is_dir($ssp)) {
    session_save_path(sys_get_temp_dir()); // 默认目录不可写时改用系统临时目录
}
session_start();

// 载入站点设置
$SETTINGS = default_settings();
try {
    foreach ($PDO->query('SELECT skey, svalue FROM settings') as $row) {
        $SETTINGS[$row['skey']] = (string)$row['svalue'];
    }
} catch (Throwable $ex) {
    // 表不存在时使用默认值（例如安装中断）
}
