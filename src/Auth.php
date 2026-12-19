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

    /** 写入登录态 */
    public static function login(array $user): void
    {
        session_regenerate_id(true);
        $_SESSION['uid'] = (int)$user['id'];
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
     * 当前登录用户（实时读库）。
     * 未登录 / 用户已删除 / 已被封禁 → null。
     */
    public static function user(): ?array
    {
        $uid = self::id();
        if ($uid === null) {
            return null;
        }
        $u = UserRepository::findById($uid);
        if ($u === null || (int)$u['is_banned'] === 1) {
            return null;
        }
        return $u;
    }

    /** API 专用：要求已登录，且实时校验 is_banned（被封禁立即失效） */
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
