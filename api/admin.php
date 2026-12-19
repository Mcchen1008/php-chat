<?php
/**
 * API 模块：管理员（用户管理 / 消息审核 / 系统设置）
 *
 * GET  /api/admin/users?q=            用户列表（搜索）
 * POST /api/admin/user_save           编辑用户 {id, username, email, password?, role, is_banned}
 * GET  /api/admin/messages?scope=&q=&page=   消息审核列表
 * POST /api/admin/message_delete      {id}   软删除消息
 * GET  /api/admin/settings            读取系统设置
 * POST /api/admin/settings            保存 {site_name, site_icon, rewrite_enabled}
 */

if (!defined('APP_BOOT')) exit;

switch ($ACT) {
    case 'users': {
        require_admin();
        $q = input_str('q');
        if ($q !== '') {
            $like = '%' . $q . '%';
            $st = $PDO->prepare('SELECT id, userid, username, email, role, is_banned, avatar, bio, created_at
                                 FROM users WHERE userid LIKE ? OR username LIKE ? OR email LIKE ?
                                 ORDER BY id ASC LIMIT 200');
            $st->execute([$like, $like, $like]);
        } else {
            $st = $PDO->query('SELECT id, userid, username, email, role, is_banned, avatar, bio, created_at
                               FROM users ORDER BY id ASC LIMIT 200');
        }
        $items = [];
        foreach ($st->fetchAll() as $r) {
            $items[] = [
                'id' => (int)$r['id'], 'userid' => $r['userid'], 'username' => $r['username'],
                'email' => $r['email'], 'role' => $r['role'], 'is_banned' => (int)$r['is_banned'],
                'avatar' => $r['avatar'], 'bio' => $r['bio'], 'created_at' => $r['created_at'],
            ];
        }
        json_ok(['items' => $items]);
    }

    case 'user_save': {
        $me = require_admin();
        $id = input_int('id');
        $username = input_str('username');
        $email = input_str('email');
        $password = (string)input('password', '');
        $role = in_enum(input_str('role'), ['admin', 'user'], 'user');
        $isBanned = ((int)input('is_banned', 0) === 1) ? 1 : 0;

        $st = $PDO->prepare('SELECT id, role FROM users WHERE id = ?');
        $st->execute([$id]);
        $u = $st->fetch();
        if (!$u) json_err('用户不存在', 404);
        if ((int)$u['id'] === (int)$me['id'] && ($isBanned === 1 || $role !== 'admin')) {
            json_err('不能封禁或降级自己的管理员账号');
        }
        if ($username === '' || mb_strlen($username) > 50) json_err('展示名不能为空且不超过 50 字');
        if (!filter_var($email, FILTER_VALIDATE_EMAIL)) json_err('邮箱格式不正确');
        $st = $PDO->prepare('SELECT id FROM users WHERE email = ? AND id <> ?');
        $st->execute([$email, $id]);
        if ($st->fetch()) json_err('邮箱已被其他账号使用');
        if ($password !== '' && strlen($password) < 6) json_err('新密码至少 6 位（留空表示不修改）');

        if ($password !== '') {
            $st = $PDO->prepare('UPDATE users SET username = ?, email = ?, role = ?, is_banned = ?, password_hash = ? WHERE id = ?');
            $st->execute([$username, $email, $role, $isBanned, password_hash($password, PASSWORD_DEFAULT), $id]);
        } else {
            $st = $PDO->prepare('UPDATE users SET username = ?, email = ?, role = ?, is_banned = ? WHERE id = ?');
            $st->execute([$username, $email, $role, $isBanned, $id]);
        }
        json_ok();
    }

    case 'messages': {
        require_admin();
        $scope = in_enum(input_str('scope'), ['private', 'group', 'all'], 'all');
        $q = input_str('q');
        $page = max(1, input_int('page', 1));
        $size = 20;
        $offset = ($page - 1) * $size;

        $where = [];
        $params = [];
        if ($scope !== 'all') { $where[] = 'm.scope = ?'; $params[] = $scope; }
        if ($q !== '') {
            $like = '%' . $q . '%';
            $where[] = '(m.content LIKE ? OR su.username LIKE ? OR su.userid LIKE ? OR ru.username LIKE ? OR gu.name LIKE ?)';
            array_push($params, $like, $like, $like, $like, $like);
        }
        $whereSql = $where ? ('WHERE ' . implode(' AND ', $where)) : '';

        $st = $PDO->prepare(
            'SELECT COUNT(*) FROM messages m
             JOIN users su ON su.id = m.sender_id
             LEFT JOIN users ru ON ru.id = m.receiver_id
             LEFT JOIN groups gu ON gu.id = m.group_id ' . $whereSql);
        $st->execute($params);
        $total = (int)$st->fetchColumn();

        $st = $PDO->prepare(
            'SELECT m.id, m.scope, m.content, m.is_deleted, m.is_read, m.created_at,
                    su.username AS sender_name, su.userid AS sender_userid,
                    ru.username AS receiver_name, gu.name AS group_name
             FROM messages m
             JOIN users su ON su.id = m.sender_id
             LEFT JOIN users ru ON ru.id = m.receiver_id
             LEFT JOIN groups gu ON gu.id = m.group_id ' .
            $whereSql . ' ORDER BY m.id DESC LIMIT ' . $size . ' OFFSET ' . $offset);
        $st->execute($params);
        $items = [];
        foreach ($st->fetchAll() as $r) {
            $content = $r['content'];
            $isSys = str_starts_with($content, 'sys:');
            if ($isSys) $content = '[系统] ' . substr($content, 4);
            $items[] = [
                'id' => (int)$r['id'], 'scope' => $r['scope'], 'content' => $content,
                'is_deleted' => (int)$r['is_deleted'], 'is_read' => (int)$r['is_read'],
                'created_at' => $r['created_at'],
                'sender_name' => $r['sender_name'], 'sender_userid' => $r['sender_userid'],
                'target' => $r['scope'] === 'group'
                    ? ('群聊 · ' . ($r['group_name'] ?? '未知群'))
                    : ('发给 ' . ($r['receiver_name'] ?? '未知用户')),
            ];
        }
        json_ok(['items' => $items, 'total' => $total, 'page' => $page, 'pages' => (int)ceil($total / $size)]);
    }

    case 'message_delete': {
        require_admin();
        $id = input_int('id');
        $st = $PDO->prepare('UPDATE messages SET is_deleted = 1 WHERE id = ?');
        $st->execute([$id]);
        json_ok();
    }

    case 'message_restore': {
        require_admin();
        $id = input_int('id');
        $st = $PDO->prepare('UPDATE messages SET is_deleted = 0 WHERE id = ?');
        $st->execute([$id]);
        json_ok();
    }

    case 'settings': {
        require_admin();
        if (($_SERVER['REQUEST_METHOD'] ?? 'GET') === 'POST') {
            $siteName = mb_substr(input_str('site_name'), 0, 60);
            $siteIcon = mb_substr(input_str('site_icon'), 0, 255);
            $rewrite = ((int)input('rewrite_enabled', 1) === 1) ? '1' : '0';
            if ($siteName === '') json_err('网站名称不能为空');
            save_settings([
                'site_name' => $siteName,
                'site_icon' => $siteIcon,
                'rewrite_enabled' => $rewrite,
            ]);
        }
        json_ok(['settings' => get_all_settings()]);
    }

    default:
        json_err('未知动作', 404);
}
