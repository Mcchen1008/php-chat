<?php
/**
 * PHP 内置开发服务器路由（php -S 127.0.0.1:8090 router.php）
 * 存在的真实文件（静态资源/上传文件）直接返回，其余交给 index.php 模拟伪静态
 */
$uri = urldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/');
$file = __DIR__ . $uri;
if ($uri !== '/' && is_file($file)) {
    return false;
}
require __DIR__ . '/index.php';
