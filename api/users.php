<?php
/**
 * API 模块：用户（搜索 / 资料 / 明信片）
 *
 * GET  /api/users/search?q=     按登录名/展示名/邮箱搜索（加好友用）
 * GET  /api/users/get?id=       用户基础信息（聊天头部用）
 * GET  /api/users/postcard?id=  用户明信片（含是否好友/是否已发邀请/是否本人）
 * POST /api/users/profile       修改自己的资料 {username, bio, avatar}
 */

if (!defined('APP_BOOT')) exit;

function user_public_row(array $u): array {
    return [
        'id'       => (int)$u['id'],
        'userid'   => $u['userid'],
        'username' => $u['username'],
        'avatar'   => $u['avatar'],
        'bio'      => $u['bio'],
    ];
}

switch ($ACT) {
    case 'search': {
        $me = require_login();
        $q = trim((string)(input_str('q')));
        if ($q === '') json_err('请输入搜索关键词');
        $like = '%' . $q . '%';
        $st = $PDO->prepare(
            'SELECT u.id, u.userid, u.username, u.avatar, u.bio,
                    (f1.id IS NOT NULL) AS is_friend,
                    (fr.id IS NOT NULL) AS pending_sent
             FROM users u
             LEFT JOIN friends f1 ON f1.user_id = ? AND f1.friend_id = u.id
             LEFT JOIN friend_requests fr ON fr.from_user_id = ? AND fr.to_user_id = u.id AND fr.status = "pending"
             WHERE u.id <> ? AND (u.userid LIKE ? OR u.username LIKE ? OR u.email LIKE ?)
             LIMIT 20');
        $st->execute([$me['id'], $me['id'], $me['id'], $like, $like, $like]);
        $items = [];
        foreach ($st->fetchAll() as $r) {
            $items[] = [
                'id' => (int)$r['id'], 'userid' => $r['userid'], 'username' => $r['username'],
                'avatar' => $r['avatar'], 'bio' => $r['bio'],
                'is_friend' => (int)$r['is_friend'] === 1, 'pending_sent' => (int)$r['pending_sent'] === 1,
            ];
        }
        json_ok(['items' => $items]);
    }

    case 'get': {
        require_login();
        $id = input_int('id');
        $st = $PDO->prepare('SELECT id, userid, username, avatar, bio FROM users WHERE id = ?');
        $st->execute([$id]);
        $u = $st->fetch();
        if (!$u) json_err('用户不存在', 404);
        json_ok(['user' => user_public_row($u)]);
    }

    case 'postcard': {
        $me = require_login();
        $id = input_int('id');
        $st = $PDO->prepare('SELECT id, userid, username, avatar, bio, created_at FROM users WHERE id = ?');
        $st->execute([$id]);
        $u = $st->fetch();
        if (!$u) json_err('用户不存在', 404);

        $isFriend = false; $pending = false;
        if ((int)$u['id'] !== (int)$me['id']) {
            $st = $PDO->prepare('SELECT id FROM friends WHERE user_id = ? AND friend_id = ?');
            $st->execute([$me['id'], $u['id']]);
            $isFriend = (bool)$st->fetch();
            $st = $PDO->prepare('SELECT id FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = "pending"');
            $st->execute([$me['id'], $u['id']]);
            $pending = (bool)$st->fetch();
        }
        json_ok(['user' => [
            'id' => (int)$u['id'], 'userid' => $u['userid'], 'username' => $u['username'],
            'avatar' => $u['avatar'], 'bio' => $u['bio'], 'created_at' => $u['created_at'],
            'is_self' => (int)$u['id'] === (int)$me['id'],
            'is_friend' => $isFriend, 'pending_sent' => $pending,
        ]]);
    }

    case 'profile': {
        $me = require_login();
        $username = input_str('username', $me['username']);
        $bio      = input_str('bio');
        $avatar   = input_str('avatar', $me['avatar']);
        if ($username === '' || mb_strlen($username) > 50) json_err('展示名不能为空且不超过 50 字');
        if (mb_strlen($bio) > 300) json_err('简介不能超过 300 字');
        if (mb_strlen($avatar) > 255) json_err('头像地址过长');
        $st = $PDO->prepare('UPDATE users SET username = ?, bio = ?, avatar = ? WHERE id = ?');
        $st->execute([$username, $bio, $avatar, $me['id']]);
        json_ok();
    }

    default:
        json_err('未知动作', 404);
}
