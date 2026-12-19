<?php
/**
 * API 模块：认证（注册/登录/登出/当前用户）
 * 路由由 index.php 分发，本文件通过 $ACT 选择动作
 *
 * POST /api/auth/register  {userid, username, email, password}
 * POST /api/auth/login     {account, password}   account=userid 或 email
 * POST /api/auth/logout
 * GET  /api/auth/me
 */

if (!defined('APP_BOOT')) exit;

switch ($ACT) {
    case 'register': {
        $userid   = input_str('userid');
        $username = input_str('username');
        $email    = input_str('email');
        $password = (string)input('password', '');

        if (!preg_match('/^[A-Za-z0-9_-]{3,30}$/', $userid)) {
            json_err('登录名（userid）只能包含字母、数字、下划线、短横线，长度 3-30');
        }
        if ($username === '' || mb_strlen($username) > 50) json_err('请输入展示名（1-50 字）');
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) json_err('邮箱格式不正确');
        if (strlen($password) < 6) json_err('密码至少 6 位');

        $st = $PDO->prepare('SELECT id, userid, email FROM users WHERE userid = ? OR email = ?');
        $st->execute([$userid, $email]);
        if ($row = $st->fetch()) {
            json_err(strcasecmp($row['email'], $email) === 0 ? '该邮箱已被注册' : '该登录名已被占用');
        }

        $st = $PDO->prepare('INSERT INTO users (userid, username, email, password_hash, role) VALUES (?, ?, ?, ?, "user")');
        $st->execute([$userid, $username, $email, password_hash($password, PASSWORD_DEFAULT)]);
        json_ok(['id' => (int)$PDO->lastInsertId()]);
    }

    case 'login': {
        $account  = input_str('account');
        $password = (string)input('password', '');
        if ($account === '' || $password === '') json_err('请输入账号和密码');

        $st = $PDO->prepare('SELECT id, password_hash, is_banned FROM users WHERE userid = ? OR email = ? LIMIT 1');
        $st->execute([$account, $account]);
        $u = $st->fetch();
        if (!$u || !password_verify($password, $u['password_hash'])) {
            json_err('账号或密码错误');
        }
        // 被封禁账号：拒绝登录并明确提示
        if ((int)$u['is_banned'] === 1) {
            json_err('账号已被封禁，如有疑问请联系管理员', 403, ['code' => 'banned']);
        }
        session_regenerate_id(true);
        $_SESSION['uid'] = (int)$u['id'];
        $st = $PDO->prepare('SELECT id, userid, username, email, role, avatar, bio FROM users WHERE id = ?');
        $st->execute([$u['id']]);
        json_ok(['user' => $st->fetch()]);
    }

    case 'logout': {
        $_SESSION = [];
        if (ini_get('session.use_cookies')) {
            $p = session_get_cookie_params();
            setcookie(session_name(), '', time() - 42000, $p['path'], $p['domain'], $p['secure'], $p['httponly']);
        }
        session_destroy();
        json_ok();
    }

    case 'me': {
        $u = current_user();
        if ($u === null) json_ok(['user' => null]);
        if (isset($u['banned'])) json_ok(['user' => null, 'banned' => true]);
        unset($u['created_at']);
        json_ok(['user' => $u]);
    }

    default:
        json_err('未知动作', 404);
}
