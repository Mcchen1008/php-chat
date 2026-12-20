<?php
/**
 * 通讯录（好友系统）外壳。
 * 嵌入方式：index.php?page=friends；仅登录用户可访问（index.php 已校验）。
 */
/** @var string $siteName */
/** @var array $site 站点品牌设置（index.php 注入） */
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title><?= htmlspecialchars($siteName) ?> · 通讯录</title>
<link rel="icon" href="<?= htmlspecialchars($site['site_icon'] !== '' ? $site['site_icon'] : '/assets/img/favicon.svg') ?>">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/css/app.css">
</head>
<body>
<div id="app"></div>
<script>
  window.__BOOT__ = <?= json_encode([
      'page'      => 'friends',
      'site'      => $siteName,
      'site_logo' => $site['site_logo'],
      'site_icon' => $site['site_icon'],
      'rewrite'   => $rewriteOn,
  ], JSON_UNESCAPED_UNICODE) ?>;
</script>
<script src="/assets/js/core.js"></script>
<script src="/assets/js/widgets.js"></script>
<script src="/assets/js/friends.js"></script>
</body>
</html>
