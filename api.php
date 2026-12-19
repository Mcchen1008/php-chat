<?php
/**
 * IM Chat 统一 API 入口（RESTful 风格，JSON 交互）。
 *
 * 路由格式：api.php?route=<资源路径>，例如：
 *   POST api.php?route=auth/login          登录
 *   GET  api.php?route=messages&peer_id=2  拉取消息
 *   POST api.php?route=admin/users/3/ban   封禁用户
 * 完整接口文档见 docs/API.md。
 *
 * 统一流程：安装检查 → 会话校验 → is_banned / 角色校验 → 业务处理。
 * 响应结构：{"code": 业务码, "message": "描述", "data": {...}}，code=0 表示成功。
 */
declare(strict_types=1);

require __DIR__ . '/src/bootstrap.php';

// ---------- 1. 安装检查 ----------
if (!Install::isInstalled()) {
    Response::fail(503, 50300, '系统尚未安装，请先访问 install.php 完成安装');
}

// ---------- 2. 会话与请求解析 ----------
Auth::boot();

$method = $_SERVER['REQUEST_METHOD'];
$route  = trim((string)($_GET['route'] ?? ''), '/');

// 解析请求体（POST/PUT/DELETE）：JSON 为主；multipart/form-data（文件上传）走 $_POST/$_FILES
$in = [];
$contentType = (string)($_SERVER['CONTENT_TYPE'] ?? '');
$isMultipart = str_contains($contentType, 'multipart/form-data');
if (in_array($method, ['POST', 'PUT', 'DELETE'], true)) {
    if ($isMultipart) {
        $in = $_POST;   // 文件上传：字段在 $_POST，文件在 $_FILES
    } else {
        $raw = file_get_contents('php://input');
        if (is_string($raw) && $raw !== '') {
            $decoded = json_decode($raw, true);
            if (!is_array($decoded)) {
                Response::fail(400, 40000, '请求体必须是合法的 JSON');
            }
            $in = $decoded;
        }
    }
}

/** 从查询串取整型参数 */
function q(string $key, ?int $default = null): ?int
{
    if (!isset($_GET[$key]) || $_GET[$key] === '') {
        return $default;
    }
    $v = filter_var($_GET[$key], FILTER_VALIDATE_INT);
    return $v === false ? $default : $v;
}

// ---------- 3. 路由分发 ----------
try {
    // ==================== 认证 ====================
    if ($route === 'auth/login' && $method === 'POST') {
        $login    = Validator::str($in, 'login', 1, 120, '用户ID或邮箱');
        $password = (string)($in['password'] ?? '');
        if ($password === '') {
            throw AppException::validation('密码不能为空');
        }

        // 登录凭据：userid（登录ID）或邮箱任一匹配；username 为展示名不参与登录
        $user = UserRepository::findByLogin($login);
        if ($user === null || !password_verify($password, $user['password_hash'])) {
            throw AppException::badCredentials();
        }
        if ((int)$user['is_banned'] === 1) {
            throw AppException::banned();           // 封禁用户禁止登录
        }
        Auth::login($user);
        Response::ok(['user' => UserRepository::toPublic($user)], '登录成功');
    }

    if ($route === 'auth/logout' && $method === 'POST') {
        Auth::logout();
        Response::ok(null, '已退出登录');
    }

    if ($route === 'auth/me' && $method === 'GET') {
        $uid = Auth::id();
        if ($uid === null) {
            throw AppException::unauthorized();
        }
        $u = UserRepository::findById($uid);
        if ($u === null) {
            throw AppException::unauthorized('账号不存在或已被删除');
        }
        if ((int)$u['is_banned'] === 1) {
            throw AppException::banned();           // 封禁会话立即失效
        }
        Response::ok(['user' => UserRepository::toPublic($u)]);
    }

    // ==================== 用户搜索（邀请好友） ====================
    if ($route === 'users/search' && $method === 'GET') {
        $me = Auth::requireUser();
        $q = trim((string)($_GET['q'] ?? ''));
        if ($q === '') {
            Response::ok(['list' => []]);
        }
        if (mb_strlen($q) > 64) {
            throw AppException::validation('搜索关键字过长');
        }
        Response::ok(['list' => FriendRepository::searchUsers((int)$me['id'], $q)]);
    }

    // ==================== 好友 ====================
    if ($route === 'friends' && $method === 'GET') {
        $me = Auth::requireUser();
        Response::ok(['list' => FriendRepository::friendsOf((int)$me['id'])]);
    }

    if ($route === 'friends/requests/incoming' && $method === 'GET') {
        $me = Auth::requireUser();
        Response::ok(['list' => FriendRepository::incomingRequests((int)$me['id'])]);
    }

    if ($route === 'friends/requests/outgoing' && $method === 'GET') {
        $me = Auth::requireUser();
        Response::ok(['list' => FriendRepository::outgoingRequests((int)$me['id'])]);
    }

    if ($route === 'friends/requests' && $method === 'POST') {
        $me = Auth::requireUser();
        $toId  = Validator::int($in, 'user_id', '目标用户ID');
        $result = FriendRepository::sendRequest((int)$me['id'], $toId);
        Response::ok(
            $result,
            $result['status'] === 'accepted' ? '对方已邀请过你，已自动成为好友' : '好友邀请已发送'
        );
    }

    if (preg_match('#^friends/requests/(\d+)/accept$#', $route, $m) && $method === 'POST') {
        $me = Auth::requireUser();
        $friend = FriendRepository::acceptRequest((int)$me['id'], (int)$m[1]);
        Response::ok(['friend' => $friend], '已添加好友');
    }

    if (preg_match('#^friends/requests/(\d+)/reject$#', $route, $m) && $method === 'POST') {
        $me = Auth::requireUser();
        FriendRepository::rejectRequest((int)$me['id'], (int)$m[1]);
        Response::ok(null, '已拒绝好友请求');
    }

    // ==================== 会话与消息 ====================
    if ($route === 'conversations' && $method === 'GET') {
        $me   = Auth::requireUser();
        $meId = (int)$me['id'];
        // v1.2：会话列表 = 单聊（好友） + 群聊，统一带 type 字段，前端按 last_time 混排
        $convs = MessageRepository::conversations($meId);
        foreach ($convs as &$c) {
            $c['type'] = 'friend';
        }
        unset($c);
        $groups = GroupRepository::conversations($meId);
        foreach ($groups as &$g) {
            $g['type']     = 'group';
            $g['userid']   = '';                 // 群会话无登录ID，置空保持字段一致
            $g['username'] = $g['name'];         // 前端统一取 username 展示群名
        }
        unset($g);
        $all = array_merge($convs, $groups);
        // 按 last_time 降序（空时间排在末尾）；字符串比较安全（DATETIME 格式固定）
        usort($all, fn($a, $b) => strcmp((string)($b['last_time'] ?? ''), (string)($a['last_time'] ?? '')));
        Response::ok(['list' => $all]);
    }

    if ($route === 'messages' && $method === 'GET') {
        $me    = Auth::requireUser();
        $meId  = (int)$me['id'];
        $peerId = q('peer_id');
        if ($peerId === null || $peerId < 1) {
            throw AppException::param('缺少 peer_id 参数');
        }
        $limit = min(max(q('limit', 50) ?? 50, 1), 200);

        // 成为好友后才能单聊：非好友直接拒绝
        if (!FriendRepository::areFriends($meId, $peerId)) {
            throw AppException::notFriends();
        }

        $afterId = q('after_id');
        if ($afterId !== null && $afterId >= 0) {
            // 增量拉取（刷新按钮 / 未来推送兜底）：只取 after_id 之后的新消息
            $messages = MessageRepository::afterId($meId, $peerId, $afterId, $limit);
            $latest   = $messages !== [] ? (int)end($messages)['id'] : $afterId;
        } else {
            // 首次加载：最近 limit 条
            $messages = MessageRepository::recent($meId, $peerId, $limit);
            $latest   = $messages !== [] ? (int)end($messages)['id'] : 0;
        }
        Response::ok(['messages' => $messages, 'latest_id' => $latest]);
    }

    if ($route === 'messages' && $method === 'POST') {
        $me     = Auth::requireUser();
        $meId   = (int)$me['id'];
        $peerId = Validator::int($in, 'peer_id', '接收者ID');
        $content = Validator::content($in);

        $peer = UserRepository::findById($peerId);
        if ($peer === null) {
            throw AppException::userNotFound();
        }
        if ((int)$peer['is_banned'] === 1) {
            throw AppException::peerBanned();       // 封禁用户收不到消息，直接拒绝
        }
        // 只有好友之间才能发消息（接口层强校验）
        if (!FriendRepository::areFriends($meId, $peerId)) {
            throw AppException::notFriends();
        }

        // client_msg_id：客户端幂等 ID（MQ/重发扩展点），可选
        $clientMsgId = isset($in['client_msg_id']) && $in['client_msg_id'] !== ''
            ? substr((string)$in['client_msg_id'], 0, 64)
            : null;

        $msg = MessageRepository::create($meId, $peerId, $content, $clientMsgId);
        Response::ok(['message' => $msg]);
    }

    if ($route === 'messages/read' && $method === 'POST') {
        $me = Auth::requireUser();
        $peerId = Validator::int($in, 'peer_id', '对方ID');
        $updated = MessageRepository::markRead((int)$me['id'], $peerId);
        Response::ok(['updated' => $updated]);
    }

    // ==================== 管理员 ====================
    if ($route === 'admin/users' && $method === 'GET') {
        Auth::requireAdmin();
        $q = trim((string)($_GET['q'] ?? ''));
        Response::ok(['list' => UserRepository::listUsers($q)]);
    }

    if ($route === 'admin/users' && $method === 'POST') {
        Auth::requireAdmin();
        $userid   = Validator::userid($in, 'userid', '用户ID');
        $username = Validator::username($in, 'username', '用户名');
        $email    = Validator::email($in);
        $password = Validator::password($in);
        $role     = (($in['role'] ?? 'user') === 'admin') ? 'admin' : 'user';

        if (UserRepository::useridExists($userid)) {
            throw AppException::conflict('用户ID已存在（登录ID不可重复）');
        }
        if (UserRepository::emailExists($email)) {
            throw AppException::conflict('邮箱已被使用');
        }
        $user = UserRepository::create(
            $userid,
            $username,
            $email,
            password_hash($password, PASSWORD_DEFAULT),
            $role
        );
        Response::ok(['user' => UserRepository::toPublic($user)], '用户创建成功');
    }

    // 编辑用户（点击用户后修改资料）：局部更新，传哪个字段改哪个
    if (preg_match('#^admin/users/(\d+)$#', $route, $m) && $method === 'PUT') {
        $me = Auth::requireAdmin();
        $id = (int)$m[1];
        if (UserRepository::findById($id) === null) {
            throw AppException::userNotFound();
        }

        $fields = [];

        // 登录ID：修改后可用新 userid 登录，全局唯一
        if (isset($in['userid']) && trim((string)$in['userid']) !== '') {
            $userid = Validator::userid($in, 'userid', '用户ID');
            if (UserRepository::useridExists($userid, $id)) {
                throw AppException::conflict('用户ID已存在（登录ID不可重复）');
            }
            $fields['userid'] = $userid;
        }

        // 展示名：可重复
        if (isset($in['username']) && trim((string)$in['username']) !== '') {
            $fields['username'] = Validator::username($in, 'username', '用户名');
        }

        if (isset($in['email']) && trim((string)$in['email']) !== '') {
            $email = Validator::email($in);
            if (UserRepository::emailExists($email, $id)) {
                throw AppException::conflict('邮箱已被使用');
            }
            $fields['email'] = $email;
        }

        // 密码重置：留空/不传 = 不修改
        if (isset($in['password']) && (string)$in['password'] !== '') {
            $password = Validator::password($in);
            $fields['password_hash'] = password_hash($password, PASSWORD_DEFAULT);
        }

        // 角色：不能修改自己的角色（唯一管理员的自我保护）；
        // adminCount 检查为纵深防御（正常流程下目标非自己时管理员数 ≥2，此分支不会触发）
        if (isset($in['role']) && in_array($in['role'], ['admin', 'user'], true)) {
            if ($id === (int)$me['id'] && $in['role'] !== $me['role']) {
                throw AppException::validation('不能修改自己的角色');
            }
            if ($in['role'] === 'user'
                && UserRepository::findById($id)['role'] === 'admin'
                && UserRepository::adminCount() <= 1) {
                throw AppException::validation('系统至少需要保留一名管理员');
            }
            $fields['role'] = $in['role'];
        }

        if ($fields === []) {
            throw AppException::validation('没有需要修改的字段');
        }

        $u = UserRepository::update($id, $fields);
        Response::ok(['user' => UserRepository::toPublic($u)], '用户信息已更新');
    }

    if (preg_match('#^admin/users/(\d+)/ban$#', $route, $m) && $method === 'POST') {
        $me = Auth::requireAdmin();
        $id = (int)$m[1];
        if ($id === (int)$me['id']) {
            throw AppException::validation('不能封禁自己');
        }
        if (UserRepository::findById($id) === null) {
            throw AppException::userNotFound();
        }
        $u = UserRepository::setBanned($id, 1);
        Response::ok(['user' => UserRepository::toPublic($u)], '已封禁，该账号立即无法登录与发言');
    }

    if (preg_match('#^admin/users/(\d+)/unban$#', $route, $m) && $method === 'POST') {
        Auth::requireAdmin();
        $id = (int)$m[1];
        if (UserRepository::findById($id) === null) {
            throw AppException::userNotFound();
        }
        $u = UserRepository::setBanned($id, 0);
        Response::ok(['user' => UserRepository::toPublic($u)], '已解封');
    }

    if ($route === 'admin/stats' && $method === 'GET') {
        Auth::requireAdmin();
        Response::ok(['stats' => UserRepository::counts()]);
    }

    // ==================== 系统设置（公开读取） ====================
    // 站点名称/Logo/浏览器图标：无需登录（登录页也要展示品牌）
    if ($route === 'settings/public' && $method === 'GET') {
        Response::ok(['settings' => SettingRepository::all()]);
    }

    // ==================== 图片上传（品牌/群头像） ====================
    // multipart/form-data：file=图片文件，type=logo|icon|group（Logo / 浏览器图标 / 群头像）
    if ($route === 'upload/branding' && $method === 'POST') {
        // logo/icon 属于站点品牌，仅管理员；group 头像放开给登录用户，
        // 是否真为群主由后续 PUT groups/{id} 的接口层角色校验把关
        if ((string)($_POST['type'] ?? 'logo') === 'group') {
            Auth::requireUser();
        } else {
            Auth::requireAdmin();
        }
        $type = (string)($_POST['type'] ?? 'logo');
        if (!in_array($type, ['logo', 'icon', 'group'], true)) {
            throw AppException::validation('type 仅支持 logo / icon / group');
        }
        if (!isset($_FILES['file']) || !is_array($_FILES['file'])) {
            throw AppException::validation('缺少上传文件 file');
        }
        $f = $_FILES['file'];
        if (($f['error'] ?? UPLOAD_ERR_NO_FILE) !== UPLOAD_ERR_OK) {
            throw AppException::validation('文件上传失败（错误码 ' . (int)$f['error'] . '）');
        }
        if ((int)$f['size'] > 2 * 1024 * 1024) {
            throw AppException::validation('图片不能超过 2MB');
        }
        $ext = strtolower(pathinfo((string)$f['name'], PATHINFO_EXTENSION));
        // 白名单校验扩展名 + getimagesize 校验真实内容（SVG 纯文本单独放行）
        $allow = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'ico'];
        if (!in_array($ext, $allow, true)) {
            throw AppException::validation('仅支持 jpg / png / gif / webp / svg / ico 图片');
        }
        if ($ext !== 'svg') {
            $info = @getimagesize((string)$f['tmp_name']);
            if ($info === false) {
                throw AppException::validation('文件内容不是有效图片');
            }
        }

        $dir = Config::baseDir() . '/uploads/branding';
        if (!is_dir($dir) && !mkdir($dir, 0775, true)) {
            throw AppException::server('无法创建上传目录，请检查站点目录写权限');
        }
        $name = $type . '-' . date('YmdHis') . '-' . bin2hex(random_bytes(4)) . '.' . $ext;
        if (!move_uploaded_file((string)$f['tmp_name'], $dir . '/' . $name)) {
            throw AppException::server('保存上传文件失败，请检查目录写权限');
        }
        Response::ok(['url' => 'uploads/branding/' . $name], '上传成功');
    }

    // ==================== 群聊 ====================
    if ($route === 'groups' && $method === 'GET') {
        $me = Auth::requireUser();
        Response::ok(['list' => GroupRepository::conversations((int)$me['id'])]);
    }

    // 创建群聊：{name, member_ids[]}；创建者自动成为群主
    if ($route === 'groups' && $method === 'POST') {
        $me = Auth::requireUser();
        $name = Validator::str($in, 'name', 1, 64, '群名称');
        $memberIds = isset($in['member_ids']) && is_array($in['member_ids'])
            ? array_map('intval', $in['member_ids']) : [];
        // 校验成员真实存在且未封禁（群主无需包含在 member_ids，自动加入）
        $memberIds = GroupRepository::filterValidUserIds($memberIds);
        $group = GroupRepository::create((int)$me['id'], $name, $memberIds);
        Response::ok(['group' => $group], '群聊创建成功');
    }

    // 群详情（信息 + 成员列表）：仅群成员可看
    if (preg_match('#^groups/(\d+)$#', $route, $m) && $method === 'GET') {
        $me = Auth::requireUser();
        $groupId = (int)$m[1];
        $group = GroupRepository::findById($groupId);
        if ($group === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        if (!GroupRepository::isMember($groupId, (int)$me['id'])) {
            throw AppException::forbidden('仅群成员可以查看群信息');
        }
        Response::ok([
            'group'   => $group,
            'members' => GroupRepository::membersOf($groupId),
            'role'    => GroupRepository::roleOf($groupId, (int)$me['id']),
        ]);
    }

    // 修改群设置（群名称 / 群头像）：仅群主
    if (preg_match('#^groups/(\d+)$#', $route, $m) && $method === 'PUT') {
        $me = Auth::requireUser();
        $groupId = (int)$m[1];
        if (GroupRepository::findById($groupId) === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        if (GroupRepository::roleOf($groupId, (int)$me['id']) !== 'owner') {
            throw AppException::forbidden('仅群主可以修改群设置');
        }
        $changed = 0;
        if (isset($in['name']) && trim((string)$in['name']) !== '') {
            $name = Validator::str($in, 'name', 1, 64, '群名称');
            GroupRepository::rename($groupId, $name);
            $changed++;
        }
        if (array_key_exists('avatar', $in)) {
            $avatar = trim((string)$in['avatar']);
            if (mb_strlen($avatar) > 255) {
                throw AppException::validation('头像地址过长');
            }
            GroupRepository::setAvatar($groupId, $avatar);   // 空串 = 恢复默认群图标
            $changed++;
        }
        if ($changed === 0) {
            throw AppException::validation('没有需要修改的字段');
        }
        Response::ok(['group' => GroupRepository::findById($groupId)], '群设置已保存');
    }

    // 解散群聊：仅群主（CASCADE 清理成员与消息）
    if (preg_match('#^groups/(\d+)$#', $route, $m) && $method === 'DELETE') {
        $me = Auth::requireUser();
        $groupId = (int)$m[1];
        if (GroupRepository::findById($groupId) === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        if (GroupRepository::roleOf($groupId, (int)$me['id']) !== 'owner') {
            throw AppException::forbidden('仅群主可以解散群聊');
        }
        GroupRepository::dissolve($groupId);
        Response::ok(null, '群聊已解散');
    }

    // 添加群成员：仅群主；用户需存在且未封禁
    if (preg_match('#^groups/(\d+)/members$#', $route, $m) && $method === 'POST') {
        $me = Auth::requireUser();
        $groupId = (int)$m[1];
        if (GroupRepository::findById($groupId) === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        if (GroupRepository::roleOf($groupId, (int)$me['id']) !== 'owner') {
            throw AppException::forbidden('仅群主可以添加成员');
        }
        $ids = isset($in['user_ids']) && is_array($in['user_ids'])
            ? array_map('intval', $in['user_ids']) : [];
        if ($ids === []) {
            throw AppException::validation('请选择要添加的用户');
        }
        $valid = GroupRepository::filterValidUserIds($ids);
        if ($valid === []) {
            throw AppException::validation('所选用户不存在或已被封禁');
        }
        $added = GroupRepository::addMembers($groupId, $valid);
        Response::ok([
            'added'   => $added,
            'members' => GroupRepository::membersOf($groupId),
        ], $added > 0 ? '已添加 ' . $added . ' 名成员' : '所选成员已在群内');
    }

    // 移除群成员：仅群主；群主本人不可被移除
    if (preg_match('#^groups/(\d+)/members/(\d+)$#', $route, $m) && $method === 'DELETE') {
        $me = Auth::requireUser();
        $groupId = (int)$m[1];
        $userId  = (int)$m[2];
        if (GroupRepository::findById($groupId) === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        if (GroupRepository::roleOf($groupId, (int)$me['id']) !== 'owner') {
            throw AppException::forbidden('仅群主可以移除成员');
        }
        if ($userId === (int)$me['id']) {
            throw AppException::validation('不能移除自己（群主可解散群聊）');
        }
        $removed = GroupRepository::removeMember($groupId, $userId);
        Response::ok(
            ['members' => GroupRepository::membersOf($groupId)],
            $removed ? '已移除该成员' : '该用户不在群内'
        );
    }

    // 退出群聊：仅普通成员（群主需先解散）
    if (preg_match('#^groups/(\d+)/leave$#', $route, $m) && $method === 'POST') {
        $me = Auth::requireUser();
        $groupId = (int)$m[1];
        if (GroupRepository::findById($groupId) === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        if (GroupRepository::roleOf($groupId, (int)$me['id']) === 'owner') {
            throw AppException::validation('群主不能退出群聊，如需离开请先解散群聊');
        }
        $left = GroupRepository::leave($groupId, (int)$me['id']);
        Response::ok(null, $left ? '已退出群聊' : '你不在该群内');
    }

    // ==================== 群消息 ====================
    if ($route === 'group_messages' && $method === 'GET') {
        $me      = Auth::requireUser();
        $meId    = (int)$me['id'];
        $groupId = q('group_id');
        if ($groupId === null || $groupId < 1) {
            throw AppException::param('缺少 group_id 参数');
        }
        $limit = min(max(q('limit', 50) ?? 50, 1), 200);
        // 仅群成员可读；群不存在（或已解散）时 FK 保证无成员记录，isMember 一并拦截
        if (!GroupRepository::isMember($groupId, $meId)) {
            throw AppException::forbidden('仅群成员可以查看群消息');
        }
        $afterId = q('after_id');
        if ($afterId !== null && $afterId >= 0) {
            $messages = GroupMessageRepository::afterId($groupId, $afterId, $limit);
            $latest   = $messages !== [] ? (int)end($messages)['id'] : $afterId;
        } else {
            $messages = GroupMessageRepository::recent($groupId, $limit);
            $latest   = $messages !== [] ? (int)end($messages)['id'] : 0;
        }
        Response::ok(['messages' => $messages, 'latest_id' => $latest]);
    }

    if ($route === 'group_messages' && $method === 'POST') {
        $me      = Auth::requireUser();
        $meId    = (int)$me['id'];
        $groupId = Validator::int($in, 'group_id', '群ID');
        $content = Validator::content($in);
        if (!GroupRepository::isMember($groupId, $meId)) {
            throw AppException::forbidden('仅群成员可以在群内发言');
        }
        // client_msg_id：客户端幂等 ID（MQ/重发扩展点），可选
        $clientMsgId = isset($in['client_msg_id']) && $in['client_msg_id'] !== ''
            ? substr((string)$in['client_msg_id'], 0, 64)
            : null;
        $msg = GroupMessageRepository::create($groupId, $meId, $content, $clientMsgId);
        Response::ok(['message' => $msg]);
    }

    if ($route === 'group_messages/read' && $method === 'POST') {
        $me      = Auth::requireUser();
        $groupId = Validator::int($in, 'group_id', '群ID');
        if (!GroupRepository::isMember($groupId, (int)$me['id'])) {
            throw AppException::forbidden('仅群成员可以标记已读');
        }
        GroupRepository::markRead($groupId, (int)$me['id']);
        Response::ok(null, '已标记已读');
    }

    // ==================== 管理员 · 系统设置 ====================
    if ($route === 'admin/settings' && $method === 'GET') {
        Auth::requireAdmin();
        Response::ok(['settings' => SettingRepository::all()]);
    }

    if ($route === 'admin/settings' && $method === 'PUT') {
        Auth::requireAdmin();
        $values = [];
        if (array_key_exists('site_name', $in)) {
            $name = trim((string)$in['site_name']);
            if ($name === '' || mb_strlen($name) > 30) {
                throw AppException::validation('站点名称需在 1 - 30 字符之间');
            }
            $values['site_name'] = $name;
        }
        foreach (['site_logo', 'site_icon'] as $key) {
            if (array_key_exists($key, $in)) {
                $v = trim((string)$in[$key]);
                if (mb_strlen($v) > 255) {
                    throw AppException::validation('图片地址过长');
                }
                $values[$key] = $v;   // 空串 = 恢复默认（文字名称 / 默认图标）
            }
        }
        if ($values === []) {
            throw AppException::validation('没有需要保存的设置');
        }
        SettingRepository::save($values);
        Response::ok(['settings' => SettingRepository::all()], '设置已保存，刷新页面生效');
    }

    // ==================== 管理员 · 群聊管理 ====================
    if ($route === 'admin/groups' && $method === 'GET') {
        Auth::requireAdmin();
        $q = trim((string)($_GET['q'] ?? ''));
        Response::ok(['list' => GroupRepository::listAll($q)]);
    }

    if (preg_match('#^admin/groups/(\d+)$#', $route, $m) && $method === 'DELETE') {
        Auth::requireAdmin();
        $groupId = (int)$m[1];
        if (GroupRepository::findById($groupId) === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        GroupRepository::dissolve($groupId);
        Response::ok(null, '群聊已解散');
    }

    // ==================== 兜底 ====================
    Response::fail(404, 40400, '接口不存在：' . $route);
} catch (AppException $e) {
    Response::fail($e->httpStatus, $e->bizCode, $e->getMessage());
} catch (PDOException $e) {
    error_log('[api] PDOException: ' . $e->getMessage());
    Response::fail(500, 50000, '数据库错误，请稍后重试');
} catch (Throwable $e) {
    error_log('[api] ' . get_class($e) . ': ' . $e->getMessage());
    Response::fail(500, 50000, '服务器内部错误，请稍后重试');
}
