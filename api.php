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

// 解析 JSON 请求体（POST/PUT/DELETE）
$in = [];
if (in_array($method, ['POST', 'PUT', 'DELETE'], true)) {
    $raw = file_get_contents('php://input');
    if (is_string($raw) && $raw !== '') {
        $decoded = json_decode($raw, true);
        if (!is_array($decoded)) {
            Response::fail(400, 40000, '请求体必须是合法的 JSON');
        }
        $in = $decoded;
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
        $me = Auth::requireUser();
        Response::ok(['list' => MessageRepository::conversations((int)$me['id'])]);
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
