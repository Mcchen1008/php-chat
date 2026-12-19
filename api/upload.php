<?php
/**
 * API 模块：上传（用户头像 / 群头像 / 站点图标）
 *
 * POST /api/upload   multipart/form-data: file + dir(avatars|groups|site)
 * 返回 {url: "/uploads/avatars/xxxx.png"}
 */

if (!defined('APP_BOOT')) exit;

if (($_SERVER['REQUEST_METHOD'] ?? 'GET') !== 'POST') {
    json_err('不支持的请求方式', 405);
}

$me = require_login();

$dir = in_enum(input_str('dir'), ['avatars', 'groups', 'site'], 'avatars');
if (!isset($_FILES['file'])) json_err('没有收到文件');
$f = $_FILES['file'];
if ($f['error'] !== UPLOAD_ERR_OK) json_err('文件上传失败（错误码 ' . $f['error'] . '）');
if ($f['size'] > 2 * 1024 * 1024) json_err('文件不能超过 2MB');

$ext = strtolower(pathinfo($f['name'], PATHINFO_EXTENSION));
// svg 存在脚本注入风险，不允许上传
if (!in_array($ext, ['png', 'jpg', 'jpeg', 'gif', 'webp'], true)) {
    json_err('仅支持 png / jpg / jpeg / gif / webp 图片');
}
// 简单校验文件头，防止改后缀伪装
$head = (string)@file_get_contents($f['tmp_name'], false, null, 0, 12);
$ok = (str_contains($head, 'PNG')) || (str_starts_with($head, "\xFF\xD8")) ||
      (str_starts_with($head, 'GIF8')) || (str_starts_with($head, 'RIFF'));
if (!$ok) json_err('文件内容不是有效的图片');

$root = dirname(__DIR__);
$targetDir = $root . '/uploads/' . $dir;
if (!is_dir($targetDir)) mkdir($targetDir, 0775, true);
$name = date('YmdHis') . '_' . bin2hex(random_bytes(4)) . '.' . $ext;
if (!move_uploaded_file($f['tmp_name'], $targetDir . '/' . $name)) {
    json_err('保存文件失败，请检查 uploads 目录权限', 500);
}
json_ok(['url' => '/uploads/' . $dir . '/' . $name]);