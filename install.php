<?php
/**
 * PHP Chat 安装向导（四步）
 *  1. 欢迎 + 环境检测
 *  2. MySQL 数据库配置（测试连接、可自动建库）
 *  3. 自动建表 + 生成 config.php
 *  4. 设置管理员账号 → 生成 install.lock，完成安装
 *
 * 已安装（存在 install.lock）时本页面拒绝再次运行，防止覆盖配置
 */

declare(strict_types=1);
error_reporting(E_ALL);
ini_set('display_errors', '1');
if (session_save_path() && !is_dir(session_save_path())) {
    session_save_path(sys_get_temp_dir()); // 默认目录不可写时改用系统临时目录
}
session_start();

$ROOT = __DIR__;
$LOCK = $ROOT . '/install.lock';
$step = max(1, (int)($_GET['step'] ?? 1));
$errors = [];
$notice = '';

// 已安装：展示锁定页（但允许展示第 5 步完成页）
if (file_exists($LOCK) && $step !== 5) {
    ?>
    <!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>已安装</title><link rel="stylesheet" href="/assets/css/install.css"></head>
    <body class="inst-body"><div class="inst-card">
      <div class="inst-logo">✅</div>
      <h1>系统已完成安装</h1>
      <p class="muted">检测到 install.lock，安装向导已锁定。如需重新安装，请先删除项目根目录下的 install.lock 文件。</p>
      <a class="btn btn-primary" href="index.php">进入首页</a>
    </div></body></html>
    <?php
    exit;
}

// 步骤 2 提交：测试数据库连接（可自动建库），成功后写入 session
if ($step === 2 && ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $db = [
        'host'    => trim($_POST['host'] ?? '127.0.0.1'),
        'port'    => (int)($_POST['port'] ?? 3306),
        'name'    => trim($_POST['name'] ?? 'php_chat'),
        'user'    => trim($_POST['user'] ?? ''),
        'pass'    => (string)($_POST['pass'] ?? ''),
        'charset' => 'utf8mb4',
    ];
    $createDb = isset($_POST['create_db']);
    try {
        $pdo = new PDO("mysql:host={$db['host']};port={$db['port']};charset=utf8mb4", $db['user'], $db['pass'],
            [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        if ($createDb) {
            $safeName = preg_replace('/[^A-Za-z0-9_]/', '', $db['name']);
            if ($safeName === '') throw new RuntimeException('数据库名称无效');
            $db['name'] = $safeName;
            $pdo->exec("CREATE DATABASE IF NOT EXISTS `{$safeName}` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
            $notice = "已创建数据库 {$safeName}";
        }
        $pdo->exec("USE `{$db['name']}`");
        $_SESSION['inst_db'] = $db;
        header('Location: install.php?step=3');
        exit;
    } catch (Throwable $ex) {
        $errors[] = '数据库连接失败：' . $ex->getMessage();
    }
}

// 步骤 3 提交：建表 + 写 config.php
if ($step === 3 && ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    $db = $_SESSION['inst_db'] ?? null;
    if (!$db) { header('Location: install.php?step=2'); exit; }
    try {
        $pdo = new PDO("mysql:host={$db['host']};port={$db['port']};dbname={$db['name']};charset={$db['charset']}",
            $db['user'], $db['pass'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);
        $sql = (string)file_get_contents($ROOT . '/sql/schema.sql');
        $pdo->exec($sql);

        $tpl = <<<PHP
<?php
// 由 install.php 自动生成于 {DATE}
return [
    'db' => [
        'host'    => '{HOST}',
        'port'    => {PORT},
        'name'    => '{NAME}',
        'user'    => '{USER}',
        'pass'    => '{PASS}',
        'charset' => 'utf8mb4',
    ],
];
PHP;
        $code = strtr($tpl, [
            '{DATE}' => date('Y-m-d H:i'),
            '{HOST}' => addcslashes($db['host'], "'\\"),
            '{PORT}' => (string)$db['port'],
            '{NAME}' => addcslashes($db['name'], "'\\"),
            '{USER}' => addcslashes($db['user'], "'\\"),
            '{PASS}' => addcslashes($db['pass'], "'\\"),
        ]);
        if (file_put_contents($ROOT . '/config.php', $code) === false) {
            throw new RuntimeException('无法写入 config.php，请检查目录写权限');
        }
        header('Location: install.php?step=4');
        exit;
    } catch (Throwable $ex) {
        $errors[] = '安装失败：' . $ex->getMessage();
    }
}

// 步骤 4 提交：创建管理员 + 默认设置 + install.lock
if ($step === 4 && ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    try {
        if (!file_exists($ROOT . '/config.php')) throw new RuntimeException('config.php 不存在，请从第 3 步重新安装');
        $config = require $ROOT . '/config.php';
        $c = $config['db'];
        $pdo = new PDO("mysql:host={$c['host']};port={$c['port']};dbname={$c['name']};charset=utf8mb4",
            $c['user'], $c['pass'], [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION]);

        $userid   = trim($_POST['userid'] ?? '');
        $username = trim($_POST['username'] ?? '');
        $email    = trim($_POST['email'] ?? '');
        $pass     = (string)($_POST['password'] ?? '');
        if (!preg_match('/^[A-Za-z0-9_-]{3,30}$/', $userid)) throw new RuntimeException('管理员登录名只能包含字母、数字、下划线、短横线，长度 3-30');
        if ($username === '') throw new RuntimeException('请输入展示名');
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) throw new RuntimeException('邮箱格式不正确');
        if (strlen($pass) < 6) throw new RuntimeException('密码至少 6 位');

        $st = $pdo->prepare('SELECT id FROM users WHERE userid = ? OR email = ?');
        $st->execute([$userid, $email]);
        if ($st->fetch()) throw new RuntimeException('登录名或邮箱已被占用');

        $pdo->beginTransaction();
        $st = $pdo->prepare('INSERT INTO users (userid, username, email, password_hash, role) VALUES (?, ?, ?, ?, "admin")');
        $st->execute([$userid, $username, $email, password_hash($pass, PASSWORD_DEFAULT)]);

        $siteName = trim($_POST['site_name'] ?? '') ?: 'PHP Chat';
        $ins = $pdo->prepare('INSERT INTO settings (skey, svalue) VALUES (?, ?) ON DUPLICATE KEY UPDATE svalue = VALUES(svalue)');
        foreach (['site_name' => $siteName, 'site_icon' => '', 'rewrite_enabled' => '1'] as $k => $v) {
            $ins->execute([$k, $v]);
        }
        $pdo->commit();

        file_put_contents($LOCK, 'installed at ' . date('Y-m-d H:i:s') . PHP_EOL);
        header('Location: install.php?step=5');
        exit;
    } catch (Throwable $ex) {
        $errors[] = $ex->getMessage();
    }
}

// 环境检测
$checks = [
    'PHP 版本 ≥ 8.0（推荐 8.4，当前 ' . PHP_VERSION . '）' => version_compare(PHP_VERSION, '8.0.0', '>='),
    'PDO 扩展'                        => extension_loaded('pdo'),
    'pdo_mysql 扩展'                  => extension_loaded('pdo_mysql'),
    'session 扩展'                    => extension_loaded('session'),
    'config 目录可写（生成 config.php）' => is_writable($ROOT),
    'uploads 目录可写（头像/图标上传）'  => is_writable($ROOT . '/uploads') || @mkdir($ROOT . '/uploads', 0775, true),
];
$allOk = !in_array(false, $checks, true);
$stepTitle = [1 => '欢迎安装', 2 => '配置数据库', 3 => '创建数据表', 4 => '设置管理员', 5 => '安装完成'][$step] ?? '安装';
?><!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>安装向导 · <?= htmlspecialchars($stepTitle) ?></title>
<link rel="stylesheet" href="/assets/css/install.css">
</head>
<body class="inst-body">
<div class="inst-card">
  <div class="inst-logo">💬</div>
  <h1>PHP Chat 安装向导</h1>

  <div class="inst-steps">
    <?php for ($i = 1; $i <= 5; $i++): ?>
      <span class="step-dot<?= $i === $step ? ' on' : ($i < $step ? ' done' : '') ?>"><?= $i ?></span>
    <?php endfor; ?>
    <span class="step-label"><?= htmlspecialchars($stepTitle) ?></span>
  </div>

  <?php foreach ($errors as $er): ?>
    <div class="inst-alert">⚠️ <?= htmlspecialchars($er) ?></div>
  <?php endforeach; ?>
  <?php if ($notice): ?>
    <div class="inst-ok">✅ <?= htmlspecialchars($notice) ?></div>
  <?php endif; ?>

  <?php if ($step === 1): ?>
    <p class="muted">欢迎使用 PHP Chat！本向导将引导你完成数据库配置、数据表创建和管理员账号设置，全程自动完成。</p>
    <ul class="check-list">
      <?php foreach ($checks as $label => $ok): ?>
        <li class="<?= $ok ? 'ok' : 'no' ?>"><?= $ok ? '✅' : '❌' ?> <?= htmlspecialchars($label) ?></li>
      <?php endforeach; ?>
    </ul>
    <div class="inst-actions">
      <a class="btn btn-primary <?= $allOk ? '' : 'disabled' ?>" href="install.php?step=2"><?= $allOk ? '开始安装' : '请先解决上方问题' ?></a>
    </div>

  <?php elseif ($step === 2): ?>
    <p class="muted">填写 MySQL / MariaDB 连接信息。若数据库不存在可勾选自动创建。</p>
    <form method="post" action="install.php?step=2" class="inst-form">
      <label>数据库主机<input name="host" value="127.0.0.1" required></label>
      <label>端口<input name="port" value="3306" required></label>
      <label>数据库名<input name="name" value="php_chat" required></label>
      <label>用户名<input name="user" required autocomplete="off"></label>
      <label>密码<input name="pass" type="password" autocomplete="off"></label>
      <label class="chk"><input type="checkbox" name="create_db" value="1" checked> 数据库不存在时自动创建</label>
      <div class="inst-actions">
        <a class="btn btn-ghost" href="install.php?step=1">上一步</a>
        <button class="btn btn-primary" type="submit">测试连接并继续</button>
      </div>
    </form>

  <?php elseif ($step === 3): ?>
    <p class="muted">将执行 sql/schema.sql 创建全部数据表（users / friend_requests / friends / groups / group_members / messages / settings），并生成 config.php。</p>
    <div class="inst-actions">
      <a class="btn btn-ghost" href="install.php?step=2">上一步</a>
      <form method="post" action="install.php?step=3" style="display:inline">
        <button class="btn btn-primary" type="submit">开始建表并写入配置</button>
      </form>
    </div>

  <?php elseif ($step === 4): ?>
    <p class="muted">创建站点管理员账号，并设置网站名称（之后可在「系统设置」中修改网站名称、图标与伪静态开关）。</p>
    <form method="post" action="install.php?step=4" class="inst-form">
      <label>管理员登录名（userid）<input name="userid" value="admin" required></label>
      <label>展示名（username）<input name="username" value="管理员" required></label>
      <label>邮箱<input name="email" type="email" required></label>
      <label>密码（至少 6 位）<input name="password" type="password" required></label>
      <label>网站名称<input name="site_name" value="PHP Chat"></label>
      <div class="inst-actions">
        <a class="btn btn-ghost" href="install.php?step=3">上一步</a>
        <button class="btn btn-primary" type="submit">完成安装</button>
      </div>
    </form>

  <?php else: ?>
    <p class="muted">🎉 安装完成！已生成 config.php 与 install.lock，数据表创建完毕，管理员账号已就绪。</p>
    <ul class="check-list">
      <li class="ok">✅ 数据表创建完成</li>
      <li class="ok">✅ config.php 已生成</li>
      <li class="ok">✅ install.lock 已生成（防重复安装）</li>
      <li class="ok">✅ 管理员账号已创建</li>
    </ul>
    <div class="inst-actions">
      <a class="btn btn-primary" href="/login">进入登录页</a>
      <a class="btn btn-ghost" href="/">打开首页</a>
    </div>
  <?php endif; ?>
</div>
</body>
</html>
