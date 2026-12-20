<?php
/**
 * 页面统一入口（路由分发 + 伪静态 API 分发）。
 *
 * 页面路由（页面只输出 HTML 外壳，数据全部由 JS 调 API 渲染）。
 * 伪静态开启（系统设置 rewrite_enabled，默认开启）与关闭两种形式 始终同时可用，
 * 开关只决定前端 JS 生成哪一种链接：
 *
 *   /                         → 主界面（聊天）
 *   /chat                     → 主界面（聊天）
 *   /chat/{id}                → 直接打开与某好友/群的会话（数字=好友，group-N=群）
 *   /login                    → 登录页
 *   /friends                  → 通讯录（好友系统：新朋友 / 添加好友 / 我的好友）
 *   /admin                    → 管理后台（仅管理员）
 *   /api/{资源路径}           → api.php 同款 RESTful 接口（如 /api/auth/login）
 *   /index.php?page=...       → 兼容旧链接（?page= / ?chat= 参数继续可用）
 *   api.php?route=...         → 兼容旧接口地址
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

$reqPath = parse_url($_SERVER['REQUEST_URI'], PHP_URL_PATH) ?: '/';

// ---------- 伪静态 API 分发：/api/{资源路径} → 与 api.php?route= 完全同构 ----------
if (preg_match('#^/api/([A-Za-z0-9_/-]+)$#', $reqPath, $m)) {
    $_GET['route'] = trim($m[1], '/');
    require __DIR__ . '/api.php';
    exit;
}

// ---------- 安装检查：未安装一律进入安装向导 ----------
if (!Install::isInstalled()) {
    header('Location: install.php');
    exit;
}

// ---------- 解析页面路由：优先伪静态路径，兼容 ?page= / ?chat= 参数 ----------
$page = '';
if (isset($_GET['page'])) {
    $page = strtolower((string)$_GET['page']);
} else {
    // 路径 → 页面映射（/、/chat、/chat/{id}、/login、/friends、/admin）
    $path = rtrim($reqPath, '/');
    if ($path === '' || $path === '/index.php') {
        $path = '/';
    }
    if (preg_match('#^/chat/([A-Za-z0-9-]+)$#', $path, $m)) {
        $chatParam = $m[1];
        $page = 'app';
    } elseif ($path === '/chat' || $path === '/') {
        $page = 'app';
    } elseif ($path === '/login') {
        $page = 'login';
    } elseif ($path === '/friends') {
        $page = 'friends';
    } elseif ($path === '/admin') {
        $page = 'admin';
    } else {
        $page = 'app';   // 未知路径回退主界面
    }
}
if (!in_array($page, ['login', 'app', 'friends', 'admin'], true)) {
    $page = 'app';
}

$chatParam = (string)($chatParam ?? '');
if (isset($_GET['chat'])) {
    // ?chat={用户ID} 或 ?chat=group-{群ID}：主界面 + 直接打开指定会话
    $chatParam = trim((string)$_GET['chat']);
    $page = 'app';
}

// ---------- 站点品牌设置（系统设置表：site_name / site_logo / site_icon / rewrite_enabled） ----------
// 数据库异常时回退默认值，不影响页面跳转逻辑
$site = ['site_name' => 'IM Chat', 'site_logo' => '', 'site_icon' => '', 'rewrite_enabled' => '1'];
try {
    if (Install::isInstalled()) {
        $site = SettingRepository::all();
    }
} catch (Throwable $e) {
    // 设置读取失败按默认值展示
}
$siteName = (string)$site['site_name'];
$rewriteOn = ($site['rewrite_enabled'] ?? '1') === '1';

// 深层伪静态路径（如 /chat/{id}）下相对资源路径会解析成 /chat/assets/... 导致白屏，
// 上传的品牌资源（uploads/...）统一规范化为站点根绝对路径；外部 URL（含 scheme://）原样保留
foreach (['site_logo', 'site_icon'] as $_k) {
    $_v = (string)($site[$_k] ?? '');
    if ($_v !== '' && $_v[0] !== '/' && !preg_match('#^[a-z][a-z0-9+.-]*:#i', $_v)) {
        $site[$_k] = '/' . $_v;
    }
}
unset($_k, $_v);

/** 生成页面链接：按 rewrite_enabled 决定伪静态或参数形式（PHP 侧跳转用） */
function page_url(string $page, string $chat = ''): string
{
    global $rewriteOn;
    if (!$rewriteOn) {
        return '/index.php?page=' . $page . ($chat !== '' ? '&chat=' . rawurlencode($chat) : '');
    }
    switch ($page) {
        case 'login':   return '/login';
        case 'friends': return '/friends';
        case 'admin':   return '/admin';
        case 'app':     default: return $chat !== '' ? '/chat/' . rawurlencode($chat) : '/chat';
    }
}

// ---------- 登录态与访问控制 ----------
$user = Auth::user();   // 未登录 / 已删除 / 已封禁 → null

if ($page === 'login') {
    if ($user !== null) {
        header('Location: ' . page_url('app'));   // 已登录无需再登录
        exit;
    }
    $banned = isset($_GET['banned']) && $_GET['banned'] === '1';
    $bootRewrite = $rewriteOn;
    require __DIR__ . '/views/login.php';
    exit;
}

if ($user === null) {
    // 区分“未登录”与“已登录但被封禁”，后者带提示
    $wasLoggedIn = Auth::id() !== null;
    if ($wasLoggedIn) {
        Auth::logout();   // 封禁后立即销毁会话
    }
    $sep = str_contains(page_url('login'), '?') ? '&' : '?';
    header('Location: ' . page_url('login') . ($wasLoggedIn ? $sep . 'banned=1' : ''));
    exit;
}

if ($page === 'admin' && $user['role'] !== 'admin') {
    header('Location: ' . page_url('app'));   // 管理员页面仅 admin 可访问
    exit;
}

// ---------- 输出页面外壳 ----------
$boot = [
    'page' => $page,
    'chat' => $chatParam,
    'site' => $siteName,
    'site_logo' => (string)($site['site_logo'] ?? ''),
    'site_icon' => (string)($site['site_icon'] ?? ''),
    'rewrite' => $rewriteOn,
];
require __DIR__ . '/views/' . $page . '.php';
