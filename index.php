<?php
/**
 * 页面统一入口（路由分发）。
 *
 * 页面路由（页面只输出 HTML 外壳，数据全部由 JS 调 API 渲染）：
 *   index.php                → 主界面（聊天）
 *   index.php?page=login     → 登录页
 *   index.php?page=friends   → 通讯录（好友系统：新朋友 / 邀请好友）
 *   index.php?page=admin     → 管理后台（仅管理员）
 *   index.php?chat={用户ID}  → 直接打开与某好友的会话
 *
 * 访问规则：
 *   未安装   → 跳转 install.php
 *   未登录   → 跳转登录页
 *   已封禁   → 注销会话，带提示回到登录页
 *   非管理员 → 不可访问 admin 页
 */
declare(strict_types=1);

require __DIR__ . '/src/bootstrap.php';

Auth::boot();

// ---------- 安装检查：未安装一律进入安装向导 ----------
if (!Install::isInstalled()) {
    header('Location: install.php');
    exit;
}

// ---------- 解析页面路由 ----------
$page = strtolower((string)($_GET['page'] ?? 'app'));
if (!in_array($page, ['login', 'app', 'friends', 'admin'], true)) {
    $page = 'app';
}

$chatId = 0;
if (isset($_GET['chat'])) {
    // index.php?chat={用户ID}：主界面 + 直接打开指定会话
    $chatId = max(0, filter_var($_GET['chat'], FILTER_VALIDATE_INT) ?: 0);
    $page = 'app';
}

$siteName = 'IM Chat';
try {
    $siteName = (string)Config::get('app.name', 'IM Chat');
} catch (Throwable $e) {
    // 配置异常不影响跳转逻辑
}

// ---------- 登录态与访问控制 ----------
$user = Auth::user();   // 未登录 / 已删除 / 已封禁 → null

if ($page === 'login') {
    if ($user !== null) {
        header('Location: index.php');   // 已登录无需再登录
        exit;
    }
    $banned = isset($_GET['banned']) && $_GET['banned'] === '1';
    require __DIR__ . '/views/login.php';
    exit;
}

if ($user === null) {
    // 区分“未登录”与“已登录但被封禁”，后者带提示
    $wasLoggedIn = Auth::id() !== null;
    if ($wasLoggedIn) {
        Auth::logout();   // 封禁后立即销毁会话
    }
    header('Location: index.php?page=login' . ($wasLoggedIn ? '&banned=1' : ''));
    exit;
}

if ($page === 'admin' && $user['role'] !== 'admin') {
    header('Location: index.php?page=app');   // 管理员页面仅 admin 可访问
    exit;
}

// ---------- 输出页面外壳 ----------
$boot = [
    'page' => $page,
    'chat' => $chatId,
    'site' => $siteName,
];
require __DIR__ . '/views/' . $page . '.php';
