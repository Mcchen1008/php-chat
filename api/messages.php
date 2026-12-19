<?php
/**
 * API 模块：消息（发送 / 历史增量拉取 / 会话列表 / 已读 / 同步轮询）
 *
 * GET  /api/messages/list?scope=private|group&peer_id=&after=   历史与增量拉取（after 为上次最大消息 id，消息队列扩展点）
 * POST /api/messages/send        {scope, peer_id, content}
 * POST /api/messages/read        {scope, peer_id}             标记已读
 * GET  /api/messages/conversations            会话列表（置顶排序、未读数）
 * GET  /api/messages/sync?scope=&peer_id=&after=&ver=        轮询同步：新消息 + 小红点角标
 *
 * 拉黑语义：拉黑后对方无法再发来新消息（发送端被拒绝），历史消息保留可见
 */

if (!defined('APP_BOOT')) exit;

/** 格式化一条消息（附发送者信息与方向） */
function msg_format(array $row, int $meId): array {
    return [
        'id'           => (int)$row['id'],
        'scope'        => $row['scope'],
        'sender_id'    => (int)$row['sender_id'],
        'sender_name'  => $row['sender_name'],
        'sender_avatar'=> $row['sender_avatar'],
        'receiver_id'  => $row['receiver_id'] !== null ? (int)$row['receiver_id'] : null,
        'group_id'     => $row['group_id'] !== null ? (int)$row['group_id'] : null,
        'content'      => $row['content'],
        'mine'         => (int)$row['sender_id'] === $meId,
        'created_at'   => $row['created_at'],
    ];
}

const MSG_SELECT = 'SELECT m.id, m.scope, m.sender_id, m.receiver_id, m.group_id, m.content, m.created_at,
                           u.username AS sender_name, u.avatar AS sender_avatar
                    FROM messages m JOIN users u ON u.id = m.sender_id';

/** 我的未读角标统计（排除免打扰；拉黑会话不收新消息故自然为 0） */
function badge_counts(PDO $PDO, int $meId): array {
    // 单聊未读
    $st = $PDO->prepare(
        'SELECT COUNT(*) FROM messages m
         JOIN friends f ON f.user_id = ? AND f.friend_id = m.sender_id
         WHERE m.scope = "private" AND m.receiver_id = ? AND m.is_read = 0 AND m.is_deleted = 0');
    $st->execute([$meId, $meId]);
    $priv = (int)$st->fetchColumn();
    // 排除免打扰的单聊
    $st = $PDO->prepare(
        'SELECT COUNT(*) FROM messages m
         JOIN friends f ON f.user_id = ? AND f.friend_id = m.sender_id AND f.is_muted = 0
         WHERE m.scope = "private" AND m.receiver_id = ? AND m.is_read = 0 AND m.is_deleted = 0');
    $st->execute([$meId, $meId]);
    $privNotMuted = (int)$st->fetchColumn();

    // 群聊未读（按 last_read_id）
    $st = $PDO->prepare(
        'SELECT COUNT(*) FROM messages m
         JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = ?
         WHERE m.scope = "group" AND m.id > gm.last_read_id AND m.sender_id <> ? AND m.is_deleted = 0');
    $st->execute([$meId, $meId]);
    $grp = (int)$st->fetchColumn();
    $st = $PDO->prepare(
        'SELECT COUNT(*) FROM messages m
         JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = ? AND gm.is_muted = 0
         WHERE m.scope = "group" AND m.id > gm.last_read_id AND m.sender_id <> ? AND m.is_deleted = 0');
    $st->execute([$meId, $meId]);
    $grpNotMuted = (int)$st->fetchColumn();

    // 好友邀请
    $st = $PDO->prepare('SELECT COUNT(*) FROM friend_requests WHERE to_user_id = ? AND status = "pending"');
    $st->execute([$meId]);
    $req = (int)$st->fetchColumn();

    return ['unread_total' => $privNotMuted + $grpNotMuted, 'unread_all' => $priv + $grp, 'requests' => $req];
}

/** 会话列表（单聊 + 群聊） */
function build_conversations(PDO $PDO, int $meId): array {
    $list = [];

    // 单聊会话
    $st = $PDO->prepare(
        'SELECT u.id AS peer_id, u.userid, u.username, u.avatar, f.is_pinned, f.is_muted, f.is_blocked
         FROM friends f JOIN users u ON u.id = f.friend_id
         WHERE f.user_id = ?');
    $st->execute([$meId]);
    foreach ($st->fetchAll() as $r) {
        $pid = (int)$r['peer_id'];
        $q = $PDO->prepare(
            'SELECT content, created_at, sender_id FROM messages
             WHERE scope = "private" AND is_deleted = 0 AND
                   ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
             ORDER BY id DESC LIMIT 1');
        $q->execute([$meId, $pid, $pid, $meId]);
        $last = $q->fetch();
        $q = $PDO->prepare(
            'SELECT COUNT(*) FROM messages WHERE scope = "private" AND receiver_id = ? AND sender_id = ? AND is_read = 0 AND is_deleted = 0');
        $q->execute([$meId, $pid]);
        $unread = (int)$q->fetchColumn();
        $list[] = [
            'type' => 'private', 'id' => $pid, 'name' => $r['username'], 'avatar' => $r['avatar'],
            'userid' => $r['userid'],
            'is_pinned' => (int)$r['is_pinned'], 'is_muted' => (int)$r['is_muted'], 'is_blocked' => (int)$r['is_blocked'],
            'unread' => $unread,
            'last' => $last ? ['content' => $last['content'], 'created_at' => $last['created_at'],
                               'mine' => (int)$last['sender_id'] === $meId] : null,
        ];
    }

    // 群聊会话
    $st = $PDO->prepare(
        'SELECT g.id AS gid, g.name, g.avatar, gm.is_pinned, gm.is_muted, gm.last_read_id
         FROM group_members gm JOIN groups g ON g.id = gm.group_id
         WHERE gm.user_id = ?');
    $st->execute([$meId]);
    foreach ($st->fetchAll() as $r) {
        $gid = (int)$r['gid'];
        $q = $PDO->prepare(
            'SELECT m.content, m.created_at, m.sender_id, u.username AS sname
             FROM messages m JOIN users u ON u.id = m.sender_id
             WHERE m.scope = "group" AND m.group_id = ? AND m.is_deleted = 0 ORDER BY m.id DESC LIMIT 1');
        $q->execute([$gid]);
        $last = $q->fetch();
        $q = $PDO->prepare(
            'SELECT COUNT(*) FROM messages WHERE scope = "group" AND group_id = ? AND id > ? AND sender_id <> ? AND is_deleted = 0');
        $q->execute([$gid, (int)$r['last_read_id'], $meId]);
        $unread = (int)$q->fetchColumn();
        $list[] = [
            'type' => 'group', 'id' => $gid, 'name' => $r['name'], 'avatar' => $r['avatar'],
            'is_pinned' => (int)$r['is_pinned'], 'is_muted' => (int)$r['is_muted'], 'is_blocked' => 0,
            'unread' => $unread,
            'last' => $last ? ['content' => $last['content'], 'created_at' => $last['created_at'],
                               'mine' => (int)$last['sender_id'] === $meId, 'sender_name' => $last['sname']] : null,
        ];
    }

    // 置顶优先，再按最后消息时间倒序
    usort($list, function ($a, $b) {
        if ($a['is_pinned'] !== $b['is_pinned']) return $b['is_pinned'] - $a['is_pinned'];
        $ta = $a['last']['created_at'] ?? ''; $tb = $b['last']['created_at'] ?? '';
        return strcmp($tb, $ta);
    });
    return $list;
}

/** 会话状态指纹（变化时前端刷新会话列表） */
function conv_version(PDO $PDO, int $meId): string {
    $m = (int)$PDO->query('SELECT COALESCE(MAX(id),0) FROM messages')->fetchColumn();
    $st = $PDO->prepare(
        'SELECT (SELECT COUNT(*) FROM friends WHERE user_id = :me) +
                (SELECT COUNT(*) FROM group_members WHERE user_id = :me2)');
    $st->execute([':me' => $meId, ':me2' => $meId]);
    $c = (int)$st->fetchColumn();
    return md5($m . '|' . $c);
}

switch ($ACT) {
    case 'send': {
        $me = require_login();
        $scope = in_enum(input_str('scope'), ['private', 'group'], 'private');
        $peerId = input_int('peer_id');
        $content = mb_substr(trim(input_str('content')), 0, 2000);
        if ($content === '') json_err('消息内容不能为空');

        if ($scope === 'private') {
            $st = $PDO->prepare('SELECT is_blocked FROM friends WHERE user_id = ? AND friend_id = ?');
            $st->execute([$me['id'], $peerId]);
            $mine = $st->fetch();
            $st = $PDO->prepare('SELECT is_blocked FROM friends WHERE user_id = ? AND friend_id = ?');
            $st->execute([$peerId, $me['id']]);
            $theirs = $st->fetch();
            if (!$mine || !$theirs) json_err('只能给好友发送消息');
            if ((int)$theirs['is_blocked'] === 1) json_err('消息未发出：对方已将你拉黑');
            if ((int)$mine['is_blocked'] === 1) json_err('消息未发出：你已将对方拉黑，请先在设置中解除');
            $ins = $PDO->prepare('INSERT INTO messages (scope, sender_id, receiver_id, content) VALUES ("private", ?, ?, ?)');
            $ins->execute([$me['id'], $peerId, $content]);
        } else {
            $st = $PDO->prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
            $st->execute([$peerId, $me['id']]);
            if (!$st->fetch()) json_err('你不在该群聊中', 403);
            $ins = $PDO->prepare('INSERT INTO messages (scope, sender_id, group_id, content) VALUES ("group", ?, ?, ?)');
            $ins->execute([$me['id'], $peerId, $content]);
        }

        $mid = (int)$PDO->lastInsertId();
        $st = $PDO->prepare(MSG_SELECT . ' WHERE m.id = ?');
        $st->execute([$mid]);
        json_ok(['message' => msg_format($st->fetch(), (int)$me['id'])]);
    }

    case 'list': {
        $me = require_login();
        $scope = in_enum(input_str('scope'), ['private', 'group'], 'private');
        $peerId = input_int('peer_id');
        $after = max(0, input_int('after', 0));
        if ($scope === 'private') {
            $sql = MSG_SELECT . ' WHERE m.scope = "private" AND m.is_deleted = 0 AND
                     ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)) AND m.id > ?
                     ORDER BY m.id ASC LIMIT 200';
            $st = $PDO->prepare($sql);
            $st->execute([$me['id'], $peerId, $peerId, $me['id'], $after]);
        } else {
            $st = $PDO->prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
            $st->execute([$peerId, $me['id']]);
            if (!$st->fetch()) json_err('你不在该群聊中', 403);
            $st = $PDO->prepare(MSG_SELECT . ' WHERE m.scope = "group" AND m.group_id = ? AND m.is_deleted = 0 AND m.id > ? ORDER BY m.id ASC LIMIT 200');
            $st->execute([$peerId, $after]);
        }
        $items = [];
        foreach ($st->fetchAll() as $r) $items[] = msg_format($r, (int)$me['id']);
        json_ok(['items' => $items]);
    }

    case 'read': {
        $me = require_login();
        $scope = in_enum(input_str('scope'), ['private', 'group'], 'private');
        $peerId = input_int('peer_id');
        if ($scope === 'private') {
            $st = $PDO->prepare('UPDATE messages SET is_read = 1 WHERE scope = "private" AND receiver_id = ? AND sender_id = ? AND is_read = 0');
            $st->execute([$me['id'], $peerId]);
        } else {
            $st = $PDO->prepare('SELECT COALESCE(MAX(id),0) FROM messages WHERE scope = "group" AND group_id = ?');
            $st->execute([$peerId]);
            $maxId = (int)$st->fetchColumn();
            $st = $PDO->prepare('UPDATE group_members SET last_read_id = GREATEST(last_read_id, ?) WHERE group_id = ? AND user_id = ?');
            $st->execute([$maxId, $peerId, $me['id']]);
        }
        json_ok(['badges' => badge_counts($PDO, (int)$me['id'])]);
    }

    case 'conversations': {
        $me = require_login();
        json_ok([
            'items' => build_conversations($PDO, (int)$me['id']),
            'badges' => badge_counts($PDO, (int)$me['id']),
            'ver' => conv_version($PDO, (int)$me['id']),
        ]);
    }

    case 'sync': {
        $me = require_login();
        $resp = [
            'badges' => badge_counts($PDO, (int)$me['id']),
            'ver' => conv_version($PDO, (int)$me['id']),
        ];
        // 若打开了会话，增量返回新消息
        $scope = input_str('scope');
        if (in_array($scope, ['private', 'group'], true)) {
            $peerId = input_int('peer_id');
            $after = max(0, input_int('after', 0));
            if ($scope === 'private') {
                $st = $PDO->prepare(MSG_SELECT . ' WHERE m.scope = "private" AND m.is_deleted = 0 AND
                     ((m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)) AND m.id > ?
                     ORDER BY m.id ASC LIMIT 50');
                $st->execute([$me['id'], $peerId, $peerId, $me['id'], $after]);
            } else {
                $st = $PDO->prepare(MSG_SELECT . ' WHERE m.scope = "group" AND m.group_id = ? AND m.is_deleted = 0 AND m.id > ? ORDER BY m.id ASC LIMIT 50');
                $st->execute([$peerId, $after]);
            }
            $items = [];
            foreach ($st->fetchAll() as $r) $items[] = msg_format($r, (int)$me['id']);
            $resp['messages'] = $items;
        }
        json_ok($resp);
    }

    default:
        json_err('未知动作', 404);
}
