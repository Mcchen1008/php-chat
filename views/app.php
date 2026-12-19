<?php
/**
 * 主界面（聊天）外壳。
 * 嵌入方式：index.php 默认页（?page=app 或 index.php?chat={用户ID}）。
 * boot.chat 用于深链：进入后自动打开指定好友的会话。
 */
/** @var string $siteName */
/** @var int $chatId */
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title><?= htmlspecialchars($siteName) ?> · 聊天</title>
<link rel="icon" href="assets/img/favicon.svg">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="assets/css/app.css">
</head>
<body>
<div id="app"></div>
<script>
  // 页面引导数据：page/chat/site，业务数据全部走接口
  window.__BOOT__ = <?= json_encode([
      'page' => 'app',
      'chat' => (int)$chatId,
      'site' => $siteName,
  ], JSON_UNESCAPED_UNICODE) ?>;
</script>
<script src="assets/js/core.js"></script>
<script src="assets/js/app.js"></script>
</body>
</html>
