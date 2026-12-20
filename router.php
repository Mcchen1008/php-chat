<?php
/**
 * PHP 内置开发服务器路由（php -S 127.0.0.1:8090 router.php）
 * 存在的真实文件（静态资源/上传文件）直接返回，其余交给 index.php 模拟伪静态
 *
 * v1.4 安全边界：
 *   - /uploads/data/** 为用户上传内容，一律不直出：禁止裸目录访问与未登录下载，
 *     必须走鉴权接口（GET /api/files/download?id=…，见 api.php）；
 *   - config.php / install.lock 不作为静态文件直出（config.php 含数据库凭据）。
 */
$uri = urldecode(parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/');

// 用户上传数据目录：一律拒绝直接访问（下载/预览全部走鉴权接口）
if (str_starts_with($uri, '/uploads/data/')
    || str_starts_with($uri, '/uploads/data')) {
    http_response_code(403);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Forbidden：用户上传内容请通过鉴权接口访问');
}

// 敏感文件不直出
if (preg_match('#^/(config\.php|install\.lock|config\.example\.php)$#', $uri)) {
    http_response_code(404);
    header('Content-Type: text/plain; charset=utf-8');
    exit('Not Found');
}

$file = __DIR__ . $uri;
if ($uri !== '/' && is_file($file)) {
    return false;
}
require __DIR__ . '/index.php';
