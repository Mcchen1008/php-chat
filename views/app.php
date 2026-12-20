<?php
/**
 * 主界面（聊天）外壳。
 * 嵌入方式：index.php 默认页（?page=app 或 index.php?chat={用户ID|group-群ID}）。
 * boot.chat 用于深链：进入后自动打开指定会话（纯数字=好友单聊，group-N=群聊）。
 */
/** @var string $siteName */
/** @var array $site 站点品牌设置（site_name / site_logo / site_icon） */
/** @var string $chatParam */
?>
<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title><?= htmlspecialchars($siteName) ?> · 聊天</title>
<link rel="icon" href="<?= htmlspecialchars($site['site_icon'] !== '' ? $site['site_icon'] : '/assets/img/favicon.svg') ?>">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Roboto:wght@400;500;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="/assets/css/app.css">
</head>
<body>
<div id="app"></div>
<script>
  // 页面引导数据：page/chat/site/site_logo/site_icon，业务数据全部走接口
  window.__BOOT__ = <?= json_encode([
      'page'      => 'app',
      'chat'      => $chatParam,
      'site'      => $siteName,
      'site_logo' => $site['site_logo'],
      'site_icon' => $site['site_icon'],
      'rewrite'   => $rewriteOn,
  ], JSON_UNESCAPED_UNICODE) ?>;
</script>
<script src="/assets/js/core.js"></script>
<script src="/assets/js/widgets.js"></script>
<script src="/assets/js/app.js"></script>
</body>
</html>
