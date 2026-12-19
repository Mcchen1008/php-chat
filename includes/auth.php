<?php
/**
 * 认证辅助：当前用户、登录态校验、封禁处理
 */

/** 取当前登录用户（含封禁踢出逻辑），未登录返回 null */
function current_user(): ?array {
    global $PDO;
    if (session_status() !== PHP_SESSION_ACTIVE) return null;
    $uid = $_SESSION['uid'] ?? 0;
    if (!$uid) return null;
    $st = $PDO->prepare('SELECT id, userid, username, email, role, is_banned, avatar, bio, created_at FROM users WHERE id = ?');
    $st->execute([$uid]);
    $u = $st->fetch(PDO::FETCH_ASSOC);
    if (!$u) { unset($_SESSION['uid']); return null; }
    // 账号被封禁：立即销毁会话（前端轮询到 403/banned 后退出到登录页）
    if ((int)$u['is_banned'] === 1) {
        session_destroy();
        return ['banned' => true];
    }
    return $u;
}

/** API 用：要求已登录，否则 401；被封禁则 403 banned */
function require_login(): array {
    $u = current_user();
    if ($u === null) json_err('未登录或会话已过期', 401, ['code' => 'unauth']);
    if (isset($u['banned'])) json_err('账号已被封禁，如有疑问请联系管理员', 403, ['code' => 'banned']);
    return $u;
}

/** API 用：要求管理员 */
function require_admin(): array {
    $u = require_login();
    if ($u['role'] !== 'admin') json_err('需要管理员权限', 403, ['code' => 'forbidden']);
    return $u;
}

/** 页面用：未登录跳转登录页；被封禁跳转带提示的登录页 */
function require_login_page(): array {
    $u = current_user();
    $banned = isset($_GET['banned']);
    if ($u === null || isset($u['banned'])) {
        header('Location: ' . page_url('login') . ($banned ? '?banned=1' : ''));
        exit;
    }
    return $u;
}
