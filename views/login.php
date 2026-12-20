<?php
/**
 * 登录页外壳。
 * 嵌入方式说明：index.php 按 ?page= 分发到本文件；页面只输出 HTML 骨架，
 * 通过 window.__BOOT__ 注入路由数据，业务渲染全部由 assets/js/login.js 调接口完成。
 */
/** @var string $siteName 站点名称（index.php 注入） */
/** @var array $site 站点品牌设置（index.php 注入） */
/** @var bool $banned 是否因封禁被强制登出（index.php 注入） */
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title><?= htmlspecialchars($siteName) ?> · 登录</title>
<link rel="icon" href="<?= htmlspecialchars($site['site_icon'] !== '' ? $site['site_icon'] : '/assets/img/favicon.svg') ?>">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/css/app.css">
</head>
<body class="auth-body">
<div id="app"></div>
<script>
  // 页面引导数据：仅路由信息，业务数据全部走接口
  window.__BOOT__ = <?= json_encode([
      'page'      => 'login',
      'site'      => $siteName,
      'site_logo' => $site['site_logo'],
      'site_icon' => $site['site_icon'],
      'rewrite'   => $rewriteOn,
      'banned'    => (bool)$banned,
  ], JSON_UNESCAPED_UNICODE) ?>;
</script>
<script src="/assets/js/core.js"></script>
<script src="/assets/js/login.js"></script>
</body>
</html>
