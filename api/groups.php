<?php
/**
 * API 模块：群聊（建群 / 详情成员 / 群设置 / 成员管理 / 申请加入）
 *
 * GET  /api/groups/list                    我加入的群
 * POST /api/groups/create                  {name, description, avatar}
 * GET  /api/groups/get?id=                 群详情 + 成员列表（需在群内）
 * GET  /api/groups/postcard?id=            群明信片（公开）
 * POST /api/groups/settings                {id, name, description, avatar}  群主/群管理员
 * POST /api/groups/member_settings         {id, is_pinned, is_muted}        本人
 * POST /api/groups/add_member              {id, user_id}                    群主/群管理员
 * POST /api/groups/remove_member           {id, user_id}                    群主/群管理员
 * POST /api/groups/role                    {id, user_id, role}              仅群主
 * POST /api/groups/leave                   {id}
 * POST /api/groups/join                    {id}                             明信片申请加入
 */

if (!defined('APP_BOOT')) exit;

/** 系统提示消息（前端以居中灰条渲染） */
function group_sysmsg(PDO $PDO, int $groupId, int $actorId, string $text): void {
    $st = $PDO->prepare('INSERT INTO messages (scope, sender_id, group_id, content) VALUES ("group", ?, ?, ?)');
    $st->execute([$actorId, $groupId, 'sys:' . $text]);
}

function my_group_role(PDO $PDO, int $groupId, int $userId): ?string {
    $st = $PDO->prepare('SELECT role FROM group_members WHERE group_id = ? AND user_id = ?');
    $st->execute([$groupId, $userId]);
    $r = $st->fetch();
    return $r ? $r['role'] : null;
}

switch ($ACT) {
    case 'list': {
        $me = require_login();
        $st = $PDO->prepare(
            'SELECT g.id, g.name, g.avatar, g.description, gm.role, gm.is_muted,
                    (SELECT COUNT(*) FROM group_members x WHERE x.group_id = g.id) AS member_count
             FROM group_members gm JOIN groups g ON g.id = gm.group_id
             WHERE gm.user_id = ? ORDER BY g.id DESC');
        $st->execute([$me['id']]);
        $items = [];
        foreach ($st->fetchAll() as $r) {
            $items[] = [
                'id' => (int)$r['id'], 'name' => $r['name'], 'avatar' => $r['avatar'],
                'description' => $r['description'], 'role' => $r['role'],
                'is_muted' => (int)$r['is_muted'], 'member_count' => (int)$r['member_count'],
            ];
        }
        json_ok(['items' => $items]);
    }

    case 'create': {
        $me = require_login();
        $name = mb_substr(input_str('name'), 0, 80);
        $desc = mb_substr(input_str('description'), 0, 300);
        $avatar = mb_substr(input_str('avatar'), 0, 255);
        if ($name === '') json_err('群名称不能为空');
        $PDO->beginTransaction();
        try {
            $st = $PDO->prepare('INSERT INTO groups (name, owner_id, avatar, description) VALUES (?, ?, ?, ?)');
            $st->execute([$name, $me['id'], $avatar, $desc]);
            $gid = (int)$PDO->lastInsertId();
            $st = $PDO->prepare('INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, "owner")');
            $st->execute([$gid, $me['id']]);
            $PDO->commit();
        } catch (Throwable $ex) {
            $PDO->rollBack();
            json_err('创建失败，请重试', 500);
        }
        json_ok(['id' => $gid]);
    }

    case 'get': {
        $me = require_login();
        $gid = input_int('id');
        $role = my_group_role($PDO, $gid, (int)$me['id']);
        if ($role === null) json_err('你不在该群聊中', 403);
        $st = $PDO->prepare('SELECT id, name, avatar, description, owner_id, created_at FROM groups WHERE id = ?');
        $st->execute([$gid]);
        $g = $st->fetch();
        if (!$g) json_err('群聊不存在', 404);
        $st = $PDO->prepare(
            'SELECT u.id, u.userid, u.username, u.avatar, gm.role, gm.joined_at
             FROM group_members gm JOIN users u ON u.id = gm.user_id
             WHERE gm.group_id = ? ORDER BY FIELD(gm.role, "owner","admin","member"), u.username');
        $st->execute([$gid]);
        $members = [];
        foreach ($st->fetchAll() as $r) {
            $members[] = [
                'id' => (int)$r['id'], 'userid' => $r['userid'], 'username' => $r['username'],
                'avatar' => $r['avatar'], 'role' => $r['role'], 'joined_at' => $r['joined_at'],
            ];
        }
        json_ok(['group' => [
            'id' => (int)$g['id'], 'name' => $g['name'], 'avatar' => $g['avatar'],
            'description' => $g['description'], 'owner_id' => (int)$g['owner_id'],
            'created_at' => $g['created_at'], 'my_role' => $role,
        ], 'members' => $members]);
    }

    case 'postcard': {
        require_login();
        $gid = input_int('id');
        $st = $PDO->prepare(
            'SELECT g.id, g.name, g.avatar, g.description, g.created_at, u.username AS owner_name,
                    (SELECT COUNT(*) FROM group_members gm WHERE gm.group_id = g.id) AS member_count
             FROM groups g JOIN users u ON u.id = g.owner_id WHERE g.id = ?');
        $st->execute([$gid]);
        $g = $st->fetch();
        if (!$g) json_err('群聊不存在', 404);
        $meId = (int)current_user()['id'];
        $st = $PDO->prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
        $st->execute([$gid, $meId]);
        json_ok(['group' => [
            'id' => (int)$g['id'], 'name' => $g['name'], 'avatar' => $g['avatar'],
            'description' => $g['description'], 'created_at' => $g['created_at'],
            'owner_name' => $g['owner_name'], 'member_count' => (int)$g['member_count'],
            'is_member' => (bool)$st->fetch(),
        ]]);
    }

    case 'settings': {
        $me = require_login();
        $gid = input_int('id');
        $role = my_group_role($PDO, $gid, (int)$me['id']);
        if (!in_array($role, ['owner', 'admin'], true)) json_err('需要群主或群管理员权限', 403);
        $st = $PDO->prepare('SELECT name, avatar, description FROM groups WHERE id = ?');
        $st->execute([$gid]);
        $g = $st->fetch();
        if (!$g) json_err('群聊不存在', 404);

        $name = mb_substr(input_str('name', $g['name']), 0, 80);
        $desc = mb_substr(input_str('description', $g['description']), 0, 300);
        $avatar = mb_substr(input_str('avatar', $g['avatar']), 0, 255);
        if ($name === '') json_err('群名称不能为空');
        $st = $PDO->prepare('UPDATE groups SET name = ?, description = ?, avatar = ? WHERE id = ?');
        $st->execute([$name, $desc, $avatar, $gid]);
        json_ok();
    }

    case 'member_settings': {
        $me = require_login();
        $gid = input_int('id');
        $st = $PDO->prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
        $st->execute([$gid, $me['id']]);
        if (!$st->fetch()) json_err('你不在该群聊中', 403);
        $fields = []; $params = [];
        foreach (['is_pinned', 'is_muted'] as $f) {
            $v = input($f);
            if ($v !== null) { $fields[] = "$f = ?"; $params[] = ((int)$v === 1) ? 1 : 0; }
        }
        if (!$fields) json_err('没有要更新的设置');
        $params[] = $gid; $params[] = $me['id'];
        $st = $PDO->prepare('UPDATE group_members SET ' . implode(', ', $fields) . ' WHERE group_id = ? AND user_id = ?');
        $st->execute($params);
        json_ok();
    }

    case 'add_member': {
        $me = require_login();
        $gid = input_int('id');
        $uid = input_int('user_id');
        $role = my_group_role($PDO, $gid, (int)$me['id']);
        if (!in_array($role, ['owner', 'admin'], true)) json_err('需要群主或群管理员权限', 403);
        $st = $PDO->prepare('SELECT username FROM users WHERE id = ?');
        $st->execute([$uid]);
        $u = $st->fetch();
        if (!$u) json_err('用户不存在', 404);
        $st = $PDO->prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
        $st->execute([$gid, $uid]);
        if ($st->fetch()) json_err('对方已在群内');
        $st = $PDO->prepare('INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, "member")');
        $st->execute([$gid, $uid]);
        group_sysmsg($PDO, $gid, $uid, $u['username'] . ' 加入了群聊');
        json_ok();
    }

    case 'remove_member': {
        $me = require_login();
        $gid = input_int('id');
        $uid = input_int('user_id');
        $role = my_group_role($PDO, $gid, (int)$me['id']);
        if (!in_array($role, ['owner', 'admin'], true)) json_err('需要群主或群管理员权限', 403);
        $st = $PDO->prepare('SELECT owner_id FROM groups WHERE id = ?');
        $st->execute([$gid]);
        $g = $st->fetch();
        if (!$g) json_err('群聊不存在', 404);
        if ((int)$g['owner_id'] === $uid) json_err('不能移除群主');
        if ($uid === (int)$me['id']) json_err('不能移除自己，请使用退出群聊');
        $st = $PDO->prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?');
        $st->execute([$gid, $uid]);
        json_ok();
    }

    case 'role': {
        $me = require_login();
        $gid = input_int('id');
        $uid = input_int('user_id');
        $newRole = in_enum(input_str('role'), ['admin', 'member'], 'member');
        $role = my_group_role($PDO, $gid, (int)$me['id']);
        if ($role !== 'owner') json_err('仅群主可以设置成员身份', 403);
        $st = $PDO->prepare('SELECT owner_id FROM groups WHERE id = ?');
        $st->execute([$gid]);
        $g = $st->fetch();
        if (!$g || (int)$g['owner_id'] === $uid) json_err('不能修改群主身份');
        $st = $PDO->prepare('UPDATE group_members SET role = ? WHERE group_id = ? AND user_id = ?');
        $st->execute([$newRole, $gid, $uid]);
        json_ok();
    }

    case 'leave': {
        $me = require_login();
        $gid = input_int('id');
        $st = $PDO->prepare('SELECT owner_id FROM groups WHERE id = ?');
        $st->execute([$gid]);
        $g = $st->fetch();
        if (!$g) json_err('群聊不存在', 404);
        if ((int)$g['owner_id'] === (int)$me['id']) json_err('群主不能退出群聊');
        $st = $PDO->prepare('DELETE FROM group_members WHERE group_id = ? AND user_id = ?');
        $st->execute([$gid, $me['id']]);
        group_sysmsg($PDO, $gid, (int)$me['id'], $me['username'] . ' 退出了群聊');
        json_ok();
    }

    case 'join': {
        $me = require_login();
        $gid = input_int('id');
        $st = $PDO->prepare('SELECT id, name FROM groups WHERE id = ?');
        $st->execute([$gid]);
        $g = $st->fetch();
        if (!$g) json_err('群聊不存在', 404);
        $st = $PDO->prepare('SELECT id FROM group_members WHERE group_id = ? AND user_id = ?');
        $st->execute([$gid, $me['id']]);
        if ($st->fetch()) json_err('你已是该群成员');
        $st = $PDO->prepare('INSERT INTO group_members (group_id, user_id, role) VALUES (?, ?, "member")');
        $st->execute([$gid, $me['id']]);
        group_sysmsg($PDO, $gid, (int)$me['id'], $me['username'] . ' 加入了群聊');
        json_ok();
    }

    default:
        json_err('未知动作', 404);
}
