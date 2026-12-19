<?php
/**
 * API 模块：好友（列表 / 邀请 / 接受拒绝 / 会话设置 / 删除）
 *
 * GET  /api/friends/list             我的好友列表（含置顶/免打扰/拉黑标记）
 * GET  /api/friends/requests         收到的邀请 + 我发出的邀请
 * POST /api/friends/request          发送好友邀请 {to_user_id, message}
 * POST /api/friends/accept {id}      接受邀请
 * POST /api/friends/reject {id}      拒绝邀请
 * POST /api/friends/settings         更新会话设置 {friend_id, is_pinned, is_muted, is_blocked}
 * POST /api/friends/remove           删除好友 {friend_id}
 */

if (!defined('APP_BOOT')) exit;

switch ($ACT) {
    case 'list': {
        $me = require_login();
        $st = $PDO->prepare(
            'SELECT u.id, u.userid, u.username, u.avatar, u.bio,
                    f.is_pinned, f.is_muted, f.is_blocked
             FROM friends f JOIN users u ON u.id = f.friend_id
             WHERE f.user_id = ?
             ORDER BY u.username');
        $st->execute([$me['id']]);
        $items = [];
        foreach ($st->fetchAll() as $r) {
            $items[] = [
                'id' => (int)$r['id'], 'userid' => $r['userid'], 'username' => $r['username'],
                'avatar' => $r['avatar'], 'bio' => $r['bio'],
                'is_pinned' => (int)$r['is_pinned'], 'is_muted' => (int)$r['is_muted'], 'is_blocked' => (int)$r['is_blocked'],
            ];
        }
        json_ok(['items' => $items]);
    }

    case 'requests': {
        $me = require_login();
        $st = $PDO->prepare(
            'SELECT r.id, r.from_user_id, r.message, r.created_at,
                    u.userid, u.username, u.avatar, u.bio
             FROM friend_requests r JOIN users u ON u.id = r.from_user_id
             WHERE r.to_user_id = ? AND r.status = "pending"
             ORDER BY r.id DESC');
        $st->execute([$me['id']]);
        $received = [];
        foreach ($st->fetchAll() as $r) {
            $received[] = [
                'id' => (int)$r['id'], 'from_user_id' => (int)$r['from_user_id'], 'message' => $r['message'],
                'created_at' => $r['created_at'], 'userid' => $r['userid'], 'username' => $r['username'],
                'avatar' => $r['avatar'], 'bio' => $r['bio'],
            ];
        }
        $st = $PDO->prepare(
            'SELECT r.id, r.to_user_id, r.status, r.created_at, u.userid, u.username, u.avatar
             FROM friend_requests r JOIN users u ON u.id = r.to_user_id
             WHERE r.from_user_id = ? AND r.status IN ("pending","accepted","rejected")
             ORDER BY r.id DESC LIMIT 50');
        $st->execute([$me['id']]);
        $sent = [];
        foreach ($st->fetchAll() as $r) {
            $sent[] = [
                'id' => (int)$r['id'], 'to_user_id' => (int)$r['to_user_id'], 'status' => $r['status'],
                'created_at' => $r['created_at'], 'userid' => $r['userid'],
                'username' => $r['username'], 'avatar' => $r['avatar'],
            ];
        }
        json_ok(['received' => $received, 'sent' => $sent]);
    }

    case 'request': {
        $me = require_login();
        $to = input_int('to_user_id');
        $msg = mb_substr(input_str('message'), 0, 200);
        if ($to === (int)$me['id']) json_err('不能添加自己为好友');
        $st = $PDO->prepare('SELECT id, username FROM users WHERE id = ?');
        $st->execute([$to]);
        $u = $st->fetch();
        if (!$u) json_err('用户不存在', 404);

        $st = $PDO->prepare('SELECT id FROM friends WHERE user_id = ? AND friend_id = ?');
        $st->execute([$me['id'], $to]);
        if ($st->fetch()) json_err('你们已经是好友了');

        $st = $PDO->prepare('SELECT id FROM friend_requests WHERE from_user_id = ? AND to_user_id = ? AND status = "pending"');
        $st->execute([$me['id'], $to]);
        if ($st->fetch()) json_err('已发送过邀请，等待对方处理');

        // 若对方曾拒绝，允许再次申请（新行）
        $st = $PDO->prepare('INSERT INTO friend_requests (from_user_id, to_user_id, message) VALUES (?, ?, ?)');
        $st->execute([$me['id'], $to, $msg]);
        json_ok(['request_id' => (int)$PDO->lastInsertId()]);
    }

    case 'accept': {
        $me = require_login();
        $id = input_int('id');
        $st = $PDO->prepare('SELECT * FROM friend_requests WHERE id = ? AND to_user_id = ? AND status = "pending"');
        $st->execute([$id, $me['id']]);
        $r = $st->fetch();
        if (!$r) json_err('邀请不存在或已处理', 404);

        $PDO->beginTransaction();
        try {
            $PDO->prepare('UPDATE friend_requests SET status = "accepted" WHERE id = ?')->execute([$id]);
            $ins = $PDO->prepare('INSERT IGNORE INTO friends (user_id, friend_id) VALUES (?, ?)');
            $ins->execute([$me['id'], $r['from_user_id']]);
            $ins->execute([$r['from_user_id'], $me['id']]);
            $PDO->commit();
        } catch (Throwable $ex) {
            $PDO->rollBack();
            json_err('处理失败，请重试', 500);
        }
        json_ok(['friend' => ['id' => (int)$r['from_user_id']]]);
    }

    case 'reject': {
        $me = require_login();
        $id = input_int('id');
        $st = $PDO->prepare('UPDATE friend_requests SET status = "rejected" WHERE id = ? AND to_user_id = ? AND status = "pending"');
        $st->execute([$id, $me['id']]);
        json_ok();
    }

    case 'settings': {
        $me = require_login();
        $friendId = input_int('friend_id');
        $st = $PDO->prepare('SELECT id FROM friends WHERE user_id = ? AND friend_id = ?');
        $st->execute([$me['id'], $friendId]);
        if (!$st->fetch()) json_err('你们不是好友', 404);

        $fields = [];
        $params = [];
        foreach (['is_pinned', 'is_muted', 'is_blocked'] as $f) {
            $v = input($f);
            if ($v !== null) { $fields[] = "$f = ?"; $params[] = ((int)$v === 1) ? 1 : 0; }
        }
        if (!$fields) json_err('没有要更新的设置');
        $params[] = $me['id']; $params[] = $friendId;
        $st = $PDO->prepare('UPDATE friends SET ' . implode(', ', $fields) . ' WHERE user_id = ? AND friend_id = ?');
        $st->execute($params);
        json_ok();
    }

    case 'remove': {
        $me = require_login();
        $friendId = input_int('friend_id');
        $st = $PDO->prepare('DELETE FROM friends WHERE (user_id = ? AND friend_id = ?) OR (user_id = ? AND friend_id = ?)');
        $st->execute([$me['id'], $friendId, $friendId, $me['id']]);
        json_ok();
    }

    default:
        json_err('未知动作', 404);
}
