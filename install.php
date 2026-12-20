<?php
/**
 * IM Chat 安装向导（一次性安装入口）。
 *
 * 流程（前端 assets/js/install.js 分步渲染，与主站同一套 Material You 写法）：
 *   1. 欢迎/环境检查（PHP 版本、PDO MySQL 扩展、目录可写）
 *   2. 配置数据库（主机/端口/库名/用户名/密码，测试连接成功才能继续，可自动建库）
 *   3. 自动建表（users / friend_requests / friendships / messages / settings / groups /
 *      group_members / group_messages 共 8 张）+ 写入 config.php
 *   4. 设置管理员（用户ID/用户名/邮箱/密码）
 *   5. 完成 → 生成 install.lock；此后再次访问本页只显示“已安装”
 *
 * 会话：步骤状态保存在 $_SESSION['install']（数据库凭据仅在安装期间使用，完成后销毁）。
 */
declare(strict_types=1);

require __DIR__ . '/src/bootstrap.php';
Auth::boot();   // 安装向导也需要 session（保存步骤状态）

$lockFile   = Config::baseDir() . '/install.lock';
$installed  = is_file($lockFile);

// ============================================================
// JSON 动作接口（供 install.js 调用）
// ============================================================
$action = (string)($_REQUEST['action'] ?? '');
if ($action !== '') {
    // 解析 JSON 请求体（install.js 通过 fetch 提交）
    $in = [];
    if ($_SERVER['REQUEST_METHOD'] === 'POST') {
        $raw = file_get_contents('php://input');
        if (is_string($raw) && $raw !== '') {
            $decoded = json_decode($raw, true);
            if (!is_array($decoded)) {
                Response::fail(400, 40000, '请求体必须是合法的 JSON');
            }
            $in = $decoded;
        }
    }

    // 已安装后除 status 外全部拒绝（防止覆盖配置）
    if ($installed && $action !== 'status') {
        Response::fail(403, 40300, '系统已安装，如需重装请删除 install.lock 与 config.php');
    }

    try {
        switch ($action) {

            // ---------- 环境检查 ----------
            case 'check_env': {
                $pdoOk = extension_loaded('pdo_mysql');
                $writable = is_writable(__DIR__);
                $env = [
                    ['name' => 'PHP 版本', 'value' => PHP_VERSION,
                     'ok'   => PHP_VERSION_ID >= 80100,
                     'warn' => PHP_VERSION_ID < 80400,
                     'desc' => PHP_VERSION_ID >= 80400 ? '满足推荐版本 8.4' : (PHP_VERSION_ID >= 80100 ? '可用，但推荐 PHP 8.4' : '需要 PHP 8.1 及以上')],
                    ['name' => 'PDO MySQL 扩展', 'value' => $pdoOk ? '已加载' : '未加载',
                     'ok'   => $pdoOk, 'desc' => $pdoOk ? '数据库驱动正常' : '请安装 php-mysql 扩展'],
                    ['name' => 'Session 支持', 'value' => '正常', 'ok' => true, 'desc' => '登录态与安装步骤依赖'],
                    ['name' => '目录可写', 'value' => $writable ? '可写' : '不可写',
                     'ok'   => $writable, 'desc' => $writable ? 'config.php / install.lock 可生成' : '请授予站点目录写权限'],
                ];
                $allOk = $pdoOk && $writable && PHP_VERSION_ID >= 80100;
                Response::ok(['env' => $env, 'all_ok' => $allOk]);
            }

            // ---------- 测试数据库连接（第 1 步：仅绑定，不建表不初始化） ----------
            case 'test_db': {
                $host     = trim((string)($in['host'] ?? '127.0.0.1'));
                $port     = filter_var($in['port'] ?? 3306, FILTER_VALIDATE_INT);
                $database = trim((string)($in['database'] ?? ''));
                $username = trim((string)($in['username'] ?? ''));
                $password = (string)($in['password'] ?? '');
                $prefix   = strtolower(trim((string)($in['prefix'] ?? '')));
                $createDb = !empty($in['create_db']);

                if ($host === '' || mb_strlen($host) > 120) {
                    throw AppException::validation('主机地址不合法');
                }
                if ($port === false || $port < 1 || $port > 65535) {
                    throw AppException::validation('端口不合法（1 - 65535）');
                }
                if (!preg_match('/^[A-Za-z0-9_]{1,64}$/', $database)) {
                    throw AppException::validation('数据库名仅支持字母、数字、下划线（最长 64）');
                }
                if ($username === '' || mb_strlen($username) > 64) {
                    throw AppException::validation('用户名不合法');
                }
                // 表前缀（v1.5，可选）：小写字母/数字/下划线，1-16 位；留空 = 不使用
                if ($prefix !== '' && !preg_match('/^[a-z][a-z0-9_]{0,15}$/', $prefix)) {
                    throw AppException::validation('表前缀仅支持小写字母开头，字母/数字/下划线（1 - 16 位）');
                }

                $steps = [];
                try {
                    // 1) 连接 MySQL 服务器
                    $pdo = new PDO(
                        "mysql:host={$host};port={$port};charset=utf8mb4",
                        $username,
                        $password,
                        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 5]
                    );
                    $steps[] = ['name' => '连接 MySQL 服务器', 'ok' => true];

                    // 2) 数据库是否存在（不存在且勾选自动创建时建库）
                    $stmt = $pdo->prepare(
                        'SELECT SCHEMA_NAME FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = ?'
                    );
                    $stmt->execute([$database]);
                    $dbExists = (bool)$stmt->fetchColumn();

                    if (!$dbExists && $createDb) {
                        // 数据库名已通过正则白名单校验，这里安全
                        $pdo->exec("CREATE DATABASE IF NOT EXISTS `{$database}`"
                            . ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
                        $steps[] = ['name' => "创建数据库 {$database}", 'ok' => true];
                        $dbExists = true;
                    }
                    if (!$dbExists) {
                        Response::fail(400, 40010, "数据库 {$database} 不存在，可勾选“自动创建数据库”后重试", ['steps' => $steps]);
                    }

                    // 3) 选择数据库并验证写权限（建临时表，立即删除）
                    $pdo2 = new PDO(
                        "mysql:host={$host};port={$port};dbname={$database};charset=utf8mb4",
                        $username,
                        $password,
                        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 5]
                    );
                    $pdo2->exec('CREATE TABLE IF NOT EXISTS __install_test__ (id INT)');
                    $pdo2->exec('DROP TABLE __install_test__');
                    $steps[] = ['name' => '数据库写权限验证', 'ok' => true];

                    $mysqlVersion = (string)$pdo2->query('SELECT VERSION()')->fetchColumn();

                    // 凭据存入安装会话，供第 2 步使用，完成后销毁
                    $_SESSION['install'] = ['db' => [
                        'host' => $host, 'port' => $port, 'database' => $database,
                        'username' => $username, 'password' => $password, 'prefix' => $prefix,
                    ]];
                    Response::ok(['steps' => $steps, 'mysql_version' => $mysqlVersion], '连接成功，可进入第 2 步');
                } catch (PDOException $e) {
                    Response::fail(400, 40010, '数据库连接失败：' . $e->getMessage(), ['steps' => $steps]);
                }
            }

            // ---------- 第 2 步：建表 + 写入配置（migrate，保留供 API 调用） ----------
            case 'migrate': {
                if (empty($_SESSION['install']['db'])) {
                    throw AppException::validation('请先完成数据库连接测试');
                }
                $db = $_SESSION['install']['db'];
                $steps = [];
                try {
                    self_install_migrate($db, $steps);
                    $_SESSION['install']['migrate_done'] = true;
                    Response::ok(['steps' => $steps], '建表完成');
                } catch (PDOException $e) {
                    $_SESSION['install']['migrate_done'] = false;
                    Response::fail(500, 50010, '安装中断：' . $e->getMessage() . '（可修正后重试，建表语句可重复执行）', ['steps' => $steps]);
                }
            }

            // ---------- 第 2 步：初始化站点（建表 + 配置 + 管理员 + 站点信息，一次完成） ----------
            case 'init_site': {
                if (empty($_SESSION['install']['db'])) {
                    throw AppException::validation('请先完成第 1 步数据库绑定');
                }
                $db = $_SESSION['install']['db'];
                $userid   = Validator::userid($in, 'userid', '管理员用户ID');
                $username = Validator::username($in, 'username', '管理员用户名');
                $email    = Validator::email($in);
                $password = Validator::password($in);
                $siteName = trim((string)($in['site_name'] ?? ''));
                if ($siteName === '' || mb_strlen($siteName) > 30) {
                    throw AppException::validation('站点名称需在 1 - 30 字符之间');
                }

                $steps = [];
                try {
                    // 1) 建表（CREATE IF NOT EXISTS，失败可重试；半初始化状态下重复执行安全）
                    self_install_migrate($db, $steps);

                    // 2) 建库连接走 config.php（migrate 已写入），校验唯一性后创建管理员
                    $u = Db::pdo()->prepare('SELECT 1 FROM users WHERE userid = ? OR email = ? LIMIT 1');
                    $u->execute([$userid, $email]);
                    if ($u->fetch()) {
                        throw AppException::conflict('管理员用户ID或邮箱已存在（半初始化状态可直接重试本步）');
                    }
                    UserRepository::create($userid, $username, $email, password_hash($password, PASSWORD_DEFAULT), 'admin');
                    $steps[] = ['name' => '创建管理员账号', 'ok' => true];

                    // 3) 站点基础信息（站名写入系统设置）
                    SettingRepository::save(['site_name' => $siteName]);
                    $steps[] = ['name' => '写入站点信息', 'ok' => true];

                    // 4) 完成 → install.lock（此后访问一律提示已安装）
                    Install::writeLock();
                    unset($_SESSION['install']);   // 销毁安装会话中的数据库凭据
                    Response::ok(['steps' => $steps], '安装完成');
                } catch (PDOException $e) {
                    Response::fail(500, 50010, '初始化中断：' . $e->getMessage() . '（可修正后重新执行本步，重复执行安全）', ['steps' => $steps]);
                }
            }

            // ---------- 创建管理员（保留接口：两步式走 init_site 一次完成） ----------
            case 'create_admin': {
                if (empty($_SESSION['install']['migrate_done'])) {
                    throw AppException::validation('请先完成建表步骤');
                }
                $userid   = Validator::userid($in, 'userid', '管理员用户ID');
                $username = Validator::username($in, 'username', '用户名');
                $email    = Validator::email($in);
                $password = Validator::password($in);

                if (UserRepository::useridExists($userid)) {
                    throw AppException::conflict('用户ID已存在（登录ID不可重复）');
                }
                if (UserRepository::emailExists($email)) {
                    throw AppException::conflict('邮箱已被使用');
                }

                $user = UserRepository::create(
                    $userid,
                    $username,
                    $email,
                    password_hash($password, PASSWORD_DEFAULT),   // 只存哈希，永不存明文
                    'admin'
                );

                // 完成 → 生成 install.lock（此后再次访问提示已安装）
                Install::writeLock();

                // 销毁安装会话中的数据库凭据
                unset($_SESSION['install']);

                Response::ok(['user' => UserRepository::toPublic($user)], '管理员创建成功');
            }

            default:
                Response::fail(404, 40400, '未知操作：' . $action);
    }
    } catch (AppException $e) {
        Response::fail($e->httpStatus, $e->bizCode, $e->getMessage());
    } catch (Throwable $e) {
        error_log('[install] ' . get_class($e) . ': ' . $e->getMessage());
        Response::fail(500, 50000, '服务器内部错误，请稍后重试');
    }
}

// ============================================================
// 安装工具函数
// ============================================================

/**
 * 第 2 步共用：建表 + 写入 config.php（CREATE IF NOT EXISTS 幂等，失败可重试）。
 * 表前缀通过 Db::rewriteSql 统一重写（真实表带前缀、外键引用同步）。
 */
function self_install_migrate(array $db, array &$steps): void
{
    // 1) 连接服务器并确保数据库存在（第 1 步可能未勾选自动创建）
    $pdo = new PDO(
        "mysql:host={$db['host']};port={$db['port']};charset=utf8mb4",
        $db['username'],
        $db['password'],
        [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_TIMEOUT => 5]
    );
    $pdo->exec("CREATE DATABASE IF NOT EXISTS `{$db['database']}`"
        . ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci');
    $pdo->exec("USE `{$db['database']}`");
    $steps[] = ['name' => '连接数据库', 'ok' => true];

    // 2) 执行建表 SQL（schema.sql 全部表；带表前缀时按词边界重写表名与外键引用）
    $sqlFile = (string)file_get_contents(__DIR__ . '/sql/schema.sql');
    $clean = preg_replace('/^\s*--.*$/m', '', $sqlFile) ?? '';
    $statements = array_filter(
        array_map('trim', explode(';', $clean)),
        fn($s) => $s !== ''
    );
    $prefix = (string)($db['prefix'] ?? '');
    foreach ($statements as $stmt) {
        $pdo->exec(Db::rewriteSql($stmt, $prefix));
    }
    $steps[] = ['name' => '创建数据表（' . (count(Db::TABLES) - 1) . ' 张业务表' . ($prefix !== '' ? "，前缀 {$prefix}_" : '') . '）', 'ok' => true];

    // 3) 校验全部业务表都已存在（按前缀）
    $rows = $pdo->query('SHOW TABLES')->fetchAll(PDO::FETCH_COLUMN);
    $expected = array_map(fn($t) => $prefix . $t, array_diff(Db::TABLES, ['__install_test__']));
    $missing = array_diff($expected, $rows);
    if ($missing !== []) {
        throw AppException::server('建表后仍缺少数据表：' . implode(', ', $missing));
    }

    // 4) 写入 config.php（凭据由 var_export 生成，字符串自动转义）
    $config = [
        'db' => [
            'host'     => $db['host'],
            'port'     => (int)$db['port'],
            'database' => $db['database'],
            'username' => $db['username'],
            'password' => $db['password'],
            'charset'  => 'utf8mb4',
            'prefix'   => $prefix,
        ],
        'app' => [
            'name'     => 'IM Chat',
            'timezone' => 'Asia/Shanghai',
            'debug'    => false,
        ],
        'queue' => [
            'driver' => 'null',   // 消息队列扩展点，接入方式见 docs/QUEUE-EXTENSION.md
        ],
        'realtime' => [
            'port' => 8081,       // 内置 WS 服务端口（tools/ws_server.php）
        ],
    ];
    $code = "<?php\n"
        . '// 本文件由 install.php 自动生成于 ' . date('Y-m-d H:i:s') . "\n"
        . "// 手动修改后如遇异常可对照 config.example.php；请勿将本文件提交到版本库。\n"
        . 'return ' . var_export($config, true) . ";\n";
    if (@file_put_contents(__DIR__ . '/config.php', $code, LOCK_EX) === false) {
        throw AppException::server('无法写入 config.php，请检查站点目录写权限');
    }
    $steps[] = ['name' => '写入配置文件 config.php', 'ok' => true];
}

// ============================================================
// 页面外壳（渲染全部由 assets/js/install.js 完成）
// ============================================================
$siteName = 'IM Chat';
$boot = $installed
    ? ['installed' => true, 'lock' => Install::readLock()]
    : ['installed' => false];
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>安装向导 · <?= htmlspecialchars($siteName) ?></title>
<link rel="icon" href="/assets/img/favicon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/css/app.css">
</head>
<body class="auth-body">
<div id="app"></div>
<script>
  window.__BOOT__ = <?= json_encode($boot, JSON_UNESCAPED_UNICODE) ?>;
</script>
<script src="/assets/js/core.js"></script>
<script src="/assets/js/install.js"></script>
</body>
</html>
