<?php
/**
 * 管理后台外壳。
 * 嵌入方式：index.php?page=admin；index.php 已保证仅 role=admin 用户可达。
 */
/** @var string $siteName */
/** @var array $user 当前登录管理员（index.php 注入） */
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title><?= htmlspecialchars($siteName) ?> · 管理后台</title>
<link rel="icon" href="assets/img/favicon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="assets/css/app.css">
</head>
<body>
<div id="app"></div>
<script>
  window.__BOOT__ = <?= json_encode([
      'page'       => 'admin',
      'site'       => $siteName,
      'me'         => [
          'id'       => (int)$user['id'],
          'userid'   => $user['userid'],
          'username' => $user['username'],
      ],
  ], JSON_UNESCAPED_UNICODE) ?>;
</script>
<script src="assets/js/core.js"></script>
<script src="assets/js/admin.js"></script>
</body>
</html>
