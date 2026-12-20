<?php
/**
 * 自动初始化脚本（v1.5，P0.5 Docker / CI 场景）。
 *
 * 用途：容器首次启动时由 entrypoint 调用；环境变量注入数据库与管理员信息，
 * 自动完成「建表 + 写 config.php + 创建管理员 + install.lock」。
 * 已安装（install.lock 存在）则直接退出，不重复初始化——已有数据卷不重复初始化。
 *
 * 环境变量（全部必填项缺失时退出，报错到 stderr）：
 *   IMCHAT_DB_HOST / IMCHAT_DB_PORT / IMCHAT_DB_NAME / IMCHAT_DB_USER / IMCHAT_DB_PASS
 *   IMCHAT_DB_PREFIX          可选，表前缀
 *   IMCHAT_ADMIN_USERID / IMCHAT_ADMIN_USERNAME / IMCHAT_ADMIN_EMAIL / IMCHAT_ADMIN_PASSWORD
 *   IMCHAT_SITE_NAME          可选，站点名称（默认 IM Chat）
 *   IMCHAT_REALTIME_WS_PORT   可选，内置 WS 端口（默认 8081）
 */
declare(strict_types=1);

error_reporting(E_ALL);
ini_set('display_errors', '1');
date_default_timezone_set('Asia/Shanghai');

require __DIR__ . '/../src/bootstrap.php';

$lockFile = Config::baseDir() . '/install.lock';
if (is_file($lockFile)) {
    echo "[auto-install] already installed, skip\n";
    exit(0);
}

$env = fn(string $k, string $default = '') => trim((string)(getenv($k) ?: $default));

$host = $env('IMCHAT_DB_HOST');
$port = (int)($env('IMCHAT_DB_PORT', '3306') ?: 3306);
$database = $env('IMCHAT_DB_NAME');
$username = $env('IMCHAT_DB_USER');
$password = $env('IMCHAT_DB_PASS');
$prefix = strtolower($env('IMCHAT_DB_PREFIX'));
$adminUserid = $env('IMCHAT_ADMIN_USERID');
$adminUsername = $env('IMCHAT_ADMIN_USERNAME', '管理员');
$adminEmail = $env('IMCHAT_ADMIN_EMAIL');
$adminPassword = $env('IMCHAT_ADMIN_PASSWORD');
$siteName = $env('IMCHAT_SITE_NAME', 'IM Chat');

foreach ([
    ['IMCHAT_DB_HOST', $host], ['IMCHAT_DB_NAME', $database], ['IMCHAT_DB_USER', $username],
    ['IMCHAT_ADMIN_USERID', $adminUserid], ['IMCHAT_ADMIN_EMAIL', $adminEmail], ['IMCHAT_ADMIN_PASSWORD', $adminPassword],
] as [$k, $v]) {
    if ($v === '') {
        fwrite(STDERR, "[auto-install] missing env {$k}\n");
        exit(1);
    }
}
if ($prefix !== '' && !preg_match('/^[a-z][a-z0-9_]{0,15}$/', $prefix)) {
    fwrite(STDERR, "[auto-install] invalid IMCHAT_DB_PREFIX: {$prefix}\n");
    exit(1);
}

try {
    // 1) 连接并确保数据库存在
    $pdo = new PDO(
        "mysql:host={$host};port={$port};charset=utf8mb4",
        $username,
        $password,
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 10]
    );
    $pdo->exec("CREATE DATABASE IF NOT EXISTS `{$database}` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
    $pdo->exec("USE `{$database}`");
    echo "[auto-install] database {$database} ready\n";

    // 2) 建表（带前缀；CREATE IF NOT EXISTS 幂等，重复执行安全）
    $sqlFile = (string)file_get_contents(__DIR__ . '/../sql/schema.sql');
    $clean = preg_replace('/^\s*--.*$/m', '', $sqlFile) ?? '';
    foreach (array_filter(array_map('trim', explode(';', $clean)), fn($s) => $s !== '') as $stmt) {
        $pdo->exec(Db::rewriteSql($stmt, $prefix));
    }
    echo "[auto-install] tables created" . ($prefix !== '' ? " (prefix {$prefix}_)" : "") . "\n";

    // 3) 管理员（已存在则跳过——半初始化重跑安全）
    $stmt = $pdo->prepare("SELECT COUNT(*) FROM " . ($prefix !== '' ? "`{$prefix}users`" : '`users`') . " WHERE userid = ?");
    $stmt->execute([$adminUserid]);
    if ((int)$stmt->fetchColumn() === 0) {
        $pdo->prepare("INSERT INTO " . ($prefix !== '' ? "`{$prefix}users`" : '`users`')
            . " (userid, username, email, password_hash, role) VALUES (?, ?, ?, ?, 'admin')")
            ->execute([$adminUserid, $adminUsername, $adminEmail, password_hash($adminPassword, PASSWORD_DEFAULT)]);
        echo "[auto-install] admin created: {$adminUserid}\n";
    } else {
        echo "[auto-install] admin exists, skip\n";
    }

    // 4) 写 config.php（凭据由 var_export 转义）
    $config = [
        'db' => [
            'host' => $host, 'port' => $port, 'database' => $database,
            'username' => $username, 'password' => $password,
            'charset' => 'utf8mb4', 'prefix' => $prefix,
        ],
        'app' => ['name' => 'IM Chat', 'timezone' => 'Asia/Shanghai', 'debug' => false],
        'queue' => ['driver' => 'null'],
        'realtime' => ['port' => (int)($env('IMCHAT_REALTIME_WS_PORT', '8081') ?: 8081)],
    ];
    $code = "<?php\nreturn " . var_export($config, true) . ";\n";
    if (@file_put_contents(__DIR__ . '/../config.php', $code, LOCK_EX) === false) {
        fwrite(STDERR, "[auto-install] cannot write config.php\n");
        exit(1);
    }

    // 5) 站点名 + install.lock
    try {
        Db::pdo();   // 触发连接（PrefixedPDO 带前缀）
        SettingRepository::save(['site_name' => $siteName]);
    } catch (Throwable $e) {
        fwrite(STDERR, "[auto-install] site settings failed: " . $e->getMessage() . "\n");
    }
    file_put_contents($lockFile, json_encode([
        'installed_at' => date('Y-m-d H:i:s'),
        'php_version' => PHP_VERSION,
        'mysql_version' => '(docker)',
        'auto' => true,
    ], JSON_PRETTY_PRINT));
    echo "[auto-install] done\n";
    exit(0);
} catch (Throwable $e) {
    fwrite(STDERR, "[auto-install] failed: " . $e->getMessage() . "\n");
    exit(1);
}
