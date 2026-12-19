<?php
/**
 * 前端控制器：API 分发 + SPA 页面外壳
 *
 * 伪静态（开启时）：
 *   /api/{module}/{action}  → api/{module}.php
 *   其余路径                → 渲染 SPA 外壳，由前端路由渲染视图
 * 伪静态（关闭时）：
 *   /index.php?api={module}/{action}
 *   /index.php?p={path}
 * 两种形式始终同时可用，「系统设置 → 开启伪静态」只决定前端生成哪一种链接
 */

declare(strict_types=1);
define('APP_BOOT', 1);

require __DIR__ . '/includes/bootstrap.php';

$reqPath = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/';

/* ---------------- API 分发 ---------------- */
$apiRoute = null;
if (isset($_GET['api'])) {
    $apiRoute = trim((string)$_GET['api'], '/');
} elseif (preg_match('#^/api/([A-Za-z0-9_/]+)$#', $reqPath, $m)) {
    $apiRoute = trim($m[1], '/');
}

if ($apiRoute !== null && $apiRoute !== '') {
    $segments = explode('/', $apiRoute);
    $module = preg_replace('/[^a-z_]/', '', strtolower($segments[0] ?? ''));
    $ACT = preg_replace('/[^a-z_]/', '', strtolower($segments[1] ?? ''));
    $file = __DIR__ . '/api/' . $module . '.php';
    $allowed = ['auth', 'users', 'friends', 'messages', 'groups', 'admin', 'upload', 'site'];
    if ($module === '' || !in_array($module, $allowed, true) || !is_file($file)) {
        json_err('接口不存在', 404);
    }
    try {
        require $file;
    } catch (PDOException $ex) {
        json_err('数据库操作失败', 500);
    }
    json_err('接口未返回数据', 500);
}

/* ---------------- 页面外壳 ---------------- */
// 当前路由路径（伪静态开启用路径，关闭用 ?p=），注入给前端路由
if (isset($_GET['p'])) {
    $routePath = '/' . trim((string)$_GET['p'], '/');
} else {
    $routePath = $reqPath === '' ? '/' : $reqPath;
}

$siteName  = get_setting('site_name', 'PHP Chat');
$siteIcon  = get_setting('site_icon', '');
$icon      = $siteIcon !== '' ? $siteIcon : '/assets/img/logo.svg';
$rewriteOn = get_setting('rewrite_enabled', '1') === '1';
?><!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover">
<title><?= e($siteName) ?></title>
<link rel="icon" href="<?= e($icon) ?>">
<link rel="stylesheet" href="/assets/css/app.css">
</head>
<body>
<div id="app"><div class="boot-loading">加载中…</div></div>
<div id="modal-root"></div>
<div id="toast-root"></div>
<script>
window.SITE = {
  name: <?= json_encode($siteName, JSON_UNESCAPED_UNICODE) ?>,
  icon: <?= json_encode($icon, JSON_UNESCAPED_UNICODE) ?>,
  rewrite: <?= $rewriteOn ? 'true' : 'false' ?>,
  path: <?= json_encode($routePath, JSON_UNESCAPED_UNICODE) ?>
};
</script>
<script src="/assets/js/core.js"></script>
<script src="/assets/js/views.js"></script>
<script src="/assets/js/views2.js"></script>
</body>
</html>
