<?php
declare(strict_types=1);

/**
 * 会话认证：基于 PHP Session（Cookie 属性 HttpOnly + SameSite=Lax）。
 * 约定：
 *  - 登录成功后 session 保存 uid，session_regenerate_id 防会话固定；
 *  - 每次请求实时查库取用户，封禁 / 角色变更立即生效；
 *  - 封禁用户：登录被拒绝；已持有的会话在接口层统一拒绝（403 + 40310），页面层重定向回登录页。
 */
final class Auth
{
    private static bool $booted = false;

    public static function boot(): void
    {
        if (self::$booted) {
            return;
        }
        self::$booted = true;
        if (session_status() === PHP_SESSION_ACTIVE) {
            return;
        }
        session_name('PHPCHATSESSID');
        session_set_cookie_params([
            'lifetime' => 0,
            'path'     => '/',
            'domain'   => '',
            'secure'   => false,    // 本地 HTTP 部署；若部署在 HTTPS 下建议改为 true
            'httponly' => true,     // 防 XSS 窃取 Cookie
            'samesite' => 'Lax',    // 缓解跨站 CSRF
        ]);
        session_start();
    }

    /** 写入登录态（会话同时记录密码版本号：改密/重置后旧会话立即失效，v1.4） */
    public static function login(array $user): void
    {
        session_regenerate_id(true);
        $_SESSION['uid'] = (int)$user['id'];
        $_SESSION['pwd_version'] = (int)($user['pwd_version'] ?? 0);
    }

    public static function logout(): void
    {
        $_SESSION = [];
        if (ini_get('session.use_cookies')) {
            $p = session_get_cookie_params();
            setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], (bool)$p['secure'], (bool)$p['httponly']);
        }
        session_destroy();
    }

    public static function id(): ?int
    {
        return isset($_SESSION['uid']) ? (int)$_SESSION['uid'] : null;
    }

    /**
     * 会话中的密码版本号与账号当前版本号是否一致。
     * v1.4：修改密码 / 找回重置 / 管理员重置都会使 pwd_version +1，
     * 持有旧版本号的会话立即视为失效（强制重新登录，全端生效）。
     */
    private static function pwdVersionStale(array $user): bool
    {
        if (!array_key_exists('pwd_version', $_SESSION)) {
            return false;   // v1.3 存量会话无该键：不误杀，登录态持续到自然过期
        }
        return (int)$_SESSION['pwd_version'] !== (int)($user['pwd_version'] ?? 0);
    }

    /**
     * 当前登录用户（实时读库）。
     * 未登录 / 用户已删除 / 已被封禁 / 密码版本号过期（改密后旧会话）→ null。
     */
    public static function user(): ?array
    {
        $uid = self::id();
        if ($uid === null) {
            return null;
        }
        $u = UserRepository::findById($uid);
        if ($u === null || (int)$u['is_banned'] === 1 || self::pwdVersionStale($u)) {
            return null;
        }
        return $u;
    }

    /** API 专用：要求已登录，且实时校验 is_banned 与密码版本号（被封禁/改密立即失效） */
    public static function requireUser(): array
    {
        $uid = self::id();
        if ($uid === null) {
            throw AppException::unauthorized();
        }
        $u = UserRepository::findById($uid);
        if ($u === null) {
            throw AppException::unauthorized('账号不存在或已被删除');
        }
        if ((int)$u['is_banned'] === 1) {
            throw AppException::banned();   // 接口层统一封禁校验
        }
        if (self::pwdVersionStale($u)) {
            // 密码已变更：销毁旧会话并要求重新登录
            self::logout();
            throw AppException::unauthorized('密码已修改，请重新登录');
        }
        // v1.5：节流更新活跃时间（离线消息邮件聚合窗口判断用）
        UserRepository::touchLastSeen((int)$u['id']);
        return $u;
    }

    /** API 专用：要求管理员角色 */
    public static function requireAdmin(): array
    {
        $u = self::requireUser();
        if ($u['role'] !== 'admin') {
            throw AppException::forbidden('需要管理员权限');
        }
        return $u;
    }
}
