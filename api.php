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

/**
 * 解析消息内容与附件（v1.4）：
 *  - attachment_id 存在：校验附件属于当前用户（仅上传者可引用自己的附件），消息类型
 *    image/file 由附件属性决定；content 可空，默认占位文本「[图片]」/「[文件 原名]」，
 *    纯文本内容时须通过 1-2000 字校验；
 *  - 无附件：纯文本消息，content 必填 1-2000 字。
 * @return array{0: string, 1: string, 2: ?int} [content, msgType, attachmentId]
 */
function resolveMessageContent(array $in): array
{
    $attId = filter_var($in['attachment_id'] ?? null, FILTER_VALIDATE_INT);
    $hasText = isset($in['content']) && trim((string)$in['content']) !== '';
    if ($attId === false || $attId < 1) {
        if (!$hasText) {
            throw AppException::validation('消息内容不能为空');
        }
        return [Validator::content($in), 'text', null];
    }
    $me = Auth::user();
    $att = Uploader::getAttachment($attId);
    if ($att === null) {
        throw AppException::validation('附件不存在，请重新上传');
    }
    if ($me === null || (int)$att['user_id'] !== (int)$me['id']) {
        throw AppException::validation('只能使用自己上传的附件');
    }
    $msgType = ((int)$att['is_image'] === 1) ? 'image' : 'file';
    if ($hasText) {
        $content = Validator::content($in);
    } else {
        $content = $msgType === 'image' ? '[图片]' : '[文件 ' . (string)$att['orig_name'] . ']';
    }
    return [$content, $msgType, $attId];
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

    // ==================== 自助注册（v1.4） ====================
    // 三模式（settings: register.mode，默认 off 关闭）：off 关闭 / invite 邀请码 / open 开放。
    // 邀请码一码有次数限制与有效期限制，可多次使用，用完或过期失效。
    // 注册成功自动登录；默认好友/默认群为后续扩展，本版不接入。
    if ($route === 'auth/register/mode' && $method === 'GET') {
        // 公开：登录页据此显示/隐藏注册入口
        $mode = SettingRepository::get('register.mode');
        Response::ok(['mode' => $mode, 'invite_required' => $mode === 'invite']);
    }

    if ($route === 'auth/register' && $method === 'POST') {
        $mode = SettingRepository::get('register.mode');
        if ($mode !== 'invite' && $mode !== 'open') {
            throw AppException::forbidden('注册已关闭，请联系管理员创建账号');
        }

        $userid   = Validator::userid($in, 'userid', '用户ID');
        $username = Validator::username($in, 'username', '用户名');
        $email    = Validator::email($in);
        $password = Validator::password($in);

        if (UserRepository::useridExists($userid)) {
            throw AppException::conflict('用户ID已存在（登录ID不可重复）');
        }
        if (UserRepository::emailExists($email)) {
            throw AppException::conflict('邮箱已被使用');
        }

        $pdo = Db::pdo();
        $pdo->beginTransaction();
        try {
            if ($mode === 'invite') {
                $code = trim((string)($in['invite_code'] ?? ''));
                if ($code === '') {
                    throw AppException::validation('请输入邀请码');
                }
                // 事务内锁定校验并消费（次数/有效期），注册失败自动回滚不扣次数
                InviteRepository::consumeInTransaction($pdo, $code);
            }
            $user = UserRepository::create(
                $userid,
                $username,
                $email,
                password_hash($password, PASSWORD_DEFAULT),
                'user'
            );
            $pdo->commit();
        } catch (Throwable $e) {
            if ($pdo->inTransaction()) {
                $pdo->rollBack();
            }
            throw $e;
        }

        Auth::login($user);   // 注册成功自动登录
        Response::ok(['user' => UserRepository::toPublic($user)], '注册成功，已自动登录');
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
        // v1.4：密码版本号过期（改密/重置后旧会话）→ 立即失效并要求重新登录
        if (array_key_exists('pwd_version', $_SESSION)
            && (int)$_SESSION['pwd_version'] !== (int)$u['pwd_version']) {
            Auth::logout();
            throw AppException::unauthorized('密码已修改，请重新登录');
        }
        $data = ['user' => UserRepository::toPublic($u)];
        // v1.4：密码被重置的站内通知（recover.notify_user 开启且未读时下发）
        if (SettingRepository::flag('recover.notify_user')
            && (int)$u['reset_notice_seen'] === 0
            && $u['last_reset_at'] !== null) {
            $data['reset_notice'] = ['at' => (string)$u['last_reset_at']];
        }
        Response::ok($data);
    }

    // ==================== 自助修改密码（v1.4） ====================
    // 流程：验证旧密码 → 设置新密码；成功后当前登录状态不保留（旧会话全部失效），
    // 客户端强制重新登录。后台可配置关闭（settings: account.allow_change_password，默认开启）。
    if ($route === 'account/password' && $method === 'POST') {
        $me = Auth::requireUser();
        if (!SettingRepository::flag('account.allow_change_password')) {
            throw AppException::forbidden('管理员已禁止自助修改密码，如有需要请联系管理员');
        }
        $old = (string)($in['old_password'] ?? '');
        $new = Validator::password($in, 'new_password', '新密码');
        if ($new === $old) {
            throw AppException::validation('新密码不能与旧密码相同');
        }
        if (!password_verify($old, $me['password_hash'])) {
            throw AppException::validation('旧密码不正确');
        }
        UserRepository::updatePassword((int)$me['id'], password_hash($new, PASSWORD_DEFAULT));
        OpLog::write('account.change_password', (string)$me['userid'], '用户自助修改密码，旧会话已失效', (int)$me['id'], (string)$me['username']);
        Auth::logout();   // 不保留当前登录状态：会话销毁，前端跳登录页
        Response::ok(null, '密码已修改，请重新登录');
    }

    // 密码重置站内通知：标记已读（v1.4）
    if ($route === 'account/reset-notice/ack' && $method === 'POST') {
        $me = Auth::requireUser();
        UserRepository::markResetNoticeSeen((int)$me['id']);
        Response::ok(null);
    }

    // ==================== 找回密码（v1.4，Beta，默认关闭） ====================
    // 状态探测（公开）：登录页据此显示/隐藏找回入口。
    // 注意：本流程为 Beta 简化版——开启后输入用户名/邮箱即可直接设置新密码（无邮箱验证），
    // 不建议开启，等邮箱系统接入后替换为「邮件重置 token + 过期 + 一次性」标准流程。
    if ($route === 'recover/status' && $method === 'GET') {
        Response::ok([
            'enabled' => SettingRepository::flag('recover.enabled'),
            'beta'    => true,
        ]);
    }

    // 直接改密式找回（限流 + 日志 + 强制重登 + 可选站内通知）。
    // 关闭时接口直接拒绝（403），前端入口同时隐藏。
    if ($route === 'recover/password' && $method === 'POST') {
        if (!SettingRepository::flag('recover.enabled')) {
            throw AppException::forbidden('找回密码功能未开启，请联系管理员');
        }
        $login = Validator::str($in, 'login', 1, 120, '用户ID或邮箱');
        $new   = Validator::password($in, 'new_password', '新密码');
        $ip    = (string)($_SERVER['REMOTE_ADDR'] ?? '');

        // 限流：同一 IP 或同一账号 15 分钟内尝试次数达到阈值即锁定（阈值后台可配）
        $threshold = max(1, SettingRepository::int('recover.rate_limit'));
        $stmt = Db::pdo()->prepare(
            'SELECT COUNT(*) FROM recover_attempts
             WHERE (ip = ? OR login = ?) AND created_at > NOW() - INTERVAL 15 MINUTE'
        );
        $stmt->execute([$ip, $login]);
        if ((int)$stmt->fetchColumn() >= $threshold) {
            OpLog::write('recover.attempt', mb_substr($login, 0, 120), "尝试过于频繁被拒绝（15 分钟窗口内已达 {$threshold} 次）", null, '');
            throw AppException::forbidden('尝试次数过于频繁，请 15 分钟后再试');
        }

        // 记录尝试（无论成败，供限流与审计）
        Db::pdo()->prepare('INSERT INTO recover_attempts (ip, login) VALUES (?, ?)')
            ->execute([substr($ip, 0, 45), mb_substr($login, 0, 120)]);

        // 查账号：userid 或邮箱任一匹配
        $user = UserRepository::findByLogin($login);
        if ($user === null) {
            throw AppException::validation('账号不存在');
        }
        if ((int)$user['is_banned'] === 1) {
            throw AppException::banned();
        }

        // 直接改密 + 强制重登（pwd_version +1 全端旧会话失效）
        $forceLogout = SettingRepository::flag('recover.force_logout');
        UserRepository::updatePassword((int)$user['id'], password_hash($new, PASSWORD_DEFAULT), date('Y-m-d H:i:s'));

        // 操作日志：谁在什么时候给哪个账号重置了密码（recover.log_enabled 控制）
        if (SettingRepository::flag('recover.log_enabled')) {
            OpLog::write(
                'recover.reset',
                (string)$user['userid'],
                "通过找回流程重置密码（账号 {$user['userid']} / IP {$ip}）"
                . ($forceLogout ? '；已强制该账号重新登录' : ''),
                null,
                ''
            );
        }
        Response::ok(null, '密码已重置，请使用新密码登录');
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

    // ==================== 个人资料 / 明信片（v1.3） ====================
    // 修改自己的展示名与简介（明信片页）。userid/邮箱/密码不在本接口范围。
    if ($route === 'users/profile' && $method === 'PUT') {
        $me   = Auth::requireUser();
        $meId = (int)$me['id'];
        $fields = [];
        if (array_key_exists('username', $in)) {
            $username = trim((string)$in['username']);
            if ($username === '' || mb_strlen($username) > 50) {
                throw AppException::validation('用户名需在 1 - 50 字符之间');
            }
            $fields['username'] = $username;
        }
        if (array_key_exists('bio', $in)) {
            $bio = trim((string)$in['bio']);
            if (mb_strlen($bio) > 300) {
                throw AppException::validation('简介不能超过 300 字');
            }
            $fields['bio'] = $bio;
        }
        if ($fields === []) {
            throw AppException::validation('没有需要修改的字段');
        }
        $user = UserRepository::updateProfile($meId, $fields);
        Response::ok(['user' => UserRepository::toPublic($user)], '资料已保存');
    }

    // 用户明信片：公开信息 + 与我的关系（是否好友 / 邀请状态 / 是否本人）
    if ($route === 'users/postcard' && $method === 'GET') {
        $me   = Auth::requireUser();
        $meId = (int)$me['id'];
        $id   = q('id');
        if ($id === null || $id < 1) {
            throw AppException::param('缺少 id 参数');
        }
        $u = UserRepository::findById($id);
        if ($u === null) {
            throw AppException::userNotFound();
        }
        // TA 发给我、我尚未处理的邀请ID（明信片「接受对方的邀请」按钮用）
        $incomingRequestId = null;
        $stmt = Db::pdo()->prepare(
            "SELECT id FROM friend_requests
             WHERE from_user_id = ? AND to_user_id = ? AND status = 'pending' ORDER BY id DESC LIMIT 1"
        );
        $stmt->execute([(int)$u['id'], $meId]);
        $rid = $stmt->fetchColumn();
        if ($rid !== false) {
            $incomingRequestId = (int)$rid;
        }
        Response::ok([
            'user' => [
                'id'         => (int)$u['id'],
                'userid'     => $u['userid'],
                'username'   => $u['username'],
                'avatar'     => $u['avatar'],
                'bio'        => (string)$u['bio'],
                'created_at' => $u['created_at'],
            ],
            'is_self'    => $meId === (int)$u['id'] ? 1 : 0,
            'is_friend'  => FriendRepository::areFriends($meId, (int)$u['id']) ? 1 : 0,
            // outgoing：我发给TA的待处理邀请；incoming：TA发给我的待处理邀请（含请求ID）
            'request_outgoing'  => FriendRepository::hasPendingRequestBetween($meId, (int)$u['id']) ? 1 : 0,
            'request_incoming'  => $incomingRequestId !== null ? 1 : 0,
            'request_incoming_id' => $incomingRequestId,
        ]);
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

    // ==================== 删除好友（v1.4） ====================
    // 双向解除好友关系，双方好友列表同步移除；单聊会话消息保留（不自动清理）。
    // 与拉黑互相独立。后台可配置关闭（settings: friends.allow_delete，默认开启）。
    if (preg_match('#^friends/(\d+)$#', $route, $m) && $method === 'DELETE') {
        $me      = Auth::requireUser();
        $friendId = (int)$m[1];
        if (!SettingRepository::flag('friends.allow_delete')) {
            throw AppException::forbidden('管理员已禁止删除好友，如有需要请联系管理员');
        }
        $removed = FriendRepository::deleteFriend((int)$me['id'], $friendId);
        Response::ok(['removed' => $removed], '已删除好友（双方好友列表已同步移除，聊天记录保留）');
    }

    // ==================== 会话与消息 ====================
    if ($route === 'conversations' && $method === 'GET') {
        $me   = Auth::requireUser();
        $meId = (int)$me['id'];
        // v1.2：会话列表 = 单聊（好友） + 群聊，统一带 type 字段，前端混排
        // v1.3：带会话设置（置顶/免打扰/拉黑），拉黑会话后端直接不返回，置顶排序最前
        $convs = MessageRepository::conversations($meId);
        foreach ($convs as &$c) {
            $c['type'] = 'friend';
            $c['is_pinned'] = (int)($c['is_pinned'] ?? 0);
            $c['is_muted']  = (int)($c['is_muted'] ?? 0);
            // v1.3.1：拉黑会话仍返回（is_blacklisted 映射为 is_blocked），前端置底灰显，保证有解除入口
            $c['is_blocked'] = (int)($c['is_blacklisted'] ?? 0);
        }
        unset($c);
        $groups = GroupRepository::conversations($meId);
        foreach ($groups as &$g) {
            $g['type']     = 'group';
            $g['userid']   = '';                 // 群会话无登录ID，置空保持字段一致
            $g['username'] = $g['name'];         // 前端统一取 username 展示群名
            $g['is_pinned'] = (int)($g['is_pinned'] ?? 0);
            $g['is_muted']  = (int)($g['is_muted'] ?? 0);
            $g['is_blocked'] = (int)($g['is_blocked'] ?? 0);
        }
        unset($g);
        $all = array_merge($convs, $groups);
        // 排序：置顶最前 → 未拉黑按 last_time 降序 → 已拉黑置底（仍按 last_time 降序）
        usort($all, function ($a, $b) {
            $pinned = ((int)($b['is_pinned'] ?? 0)) <=> ((int)($a['is_pinned'] ?? 0));
            if ($pinned !== 0) {
                return $pinned;
            }
            $blocked = ((int)($a['is_blocked'] ?? 0)) <=> ((int)($b['is_blocked'] ?? 0));
            if ($blocked !== 0) {
                return $blocked;
            }
            return strcmp((string)($b['last_time'] ?? ''), (string)($a['last_time'] ?? ''));
        });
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
        // v1.4：since 增量同步（撤回/审核删除等状态变化）；sync_time 返回服务器时钟，
        // 客户端下次请求原样带回，避免两端时钟不一致
        $since = trim((string)($_GET['since'] ?? ''));
        $updated = $since !== '' ? MessageRepository::updatedSince($meId, $peerId, $since) : [];
        $syncTime = Db::pdo()->query('SELECT DATE_FORMAT(NOW(3), \'%Y-%m-%d %H:%i:%s.%f\')')->fetchColumn();
        $syncTime = substr((string)$syncTime, 0, 23);
        Response::ok(['messages' => $messages, 'latest_id' => $latest, 'updated' => $updated, 'sync_time' => $syncTime]);
    }

    // ==================== 消息撤回 / 删除（v1.4） ====================
    // 撤回：仅发送者本人、时间窗口内（settings: msg.recall_window，默认 120 秒）；
    // 撤回后双方显示「对方撤回了一条消息」占位，未读数/红点同步排除，管理员审核仍可见原文。
    if ($route === 'messages/recall' && $method === 'POST') {
        $me = Auth::requireUser();
        $msgId = Validator::int($in, 'message_id', '消息ID');
        $msg = MessageRepository::getById($msgId);
        if ($msg === null) {
            throw AppException::notFound('消息不存在');
        }
        if ((int)$msg['sender_id'] !== (int)$me['id']) {
            throw AppException::forbidden('只能撤回自己发送的消息');
        }
        if ((int)$msg['is_recalled'] === 1) {
            Response::ok(null, '消息已撤回');   // 幂等
        }
        $window = SettingRepository::int('msg.recall_window');
        $age = time() - strtotime((string)$msg['created_at']);
        if ($window === 0 && $age > 0) {
            throw AppException::validation('已超过可撤回时间');
        }
        if ($age > $window) {
            throw AppException::validation('已超过可撤回时间');
        }
        MessageRepository::recall($msgId);
        Response::ok(null, '消息已撤回');
    }

    // 删除：超过撤回窗口后，菜单项变「删除」——只删自己侧，不影响对方
    // （发送者/接收者各自标记，会话里对方仍可见）。后台 msg.allow_delete_overtime 可关闭。
    if ($route === 'messages/delete' && $method === 'POST') {
        $me = Auth::requireUser();
        $msgId = Validator::int($in, 'message_id', '消息ID');
        if (!SettingRepository::flag('msg.allow_delete_overtime')) {
            throw AppException::forbidden('管理员已禁止删除消息');
        }
        $msg = MessageRepository::getById($msgId);
        if ($msg === null) {
            throw AppException::notFound('消息不存在');
        }
        $ok = MessageRepository::deleteOwnSide((int)$me['id'], $msgId);
        if (!$ok) {
            throw AppException::forbidden('只能删除自己参与会话中的消息');
        }
        Response::ok(null, '已删除（仅自己侧，对方不受影响）');
    }

    if ($route === 'messages' && $method === 'POST') {
        $me     = Auth::requireUser();
        $meId   = (int)$me['id'];
        $peerId = Validator::int($in, 'peer_id', '接收者ID');

        // v1.4：附件消息（attachment_id 可选）。带附件时 content 可空（占位文本由服务端补齐）；
        // 纯文本消息仍走 1-2000 字校验
        [$content, $msgType, $attachmentId] = resolveMessageContent($in);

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
        // v1.3：任一方向拉黑都拒收新消息（拉黑会话已从列表隐藏，此处兜底）
        if (FriendRepository::blacklistedBetween($meId, $peerId)) {
            throw AppException::forbidden('无法发送：会话已被拉黑，请先解除拉黑');
        }

        // client_msg_id：客户端幂等 ID（MQ/重发扩展点），可选
        $clientMsgId = isset($in['client_msg_id']) && $in['client_msg_id'] !== ''
            ? substr((string)$in['client_msg_id'], 0, 64)
            : null;

        $msg = MessageRepository::create($meId, $peerId, $content, $clientMsgId, $msgType, $attachmentId);
        Response::ok(['message' => $msg]);
    }

    if ($route === 'messages/read' && $method === 'POST') {
        $me = Auth::requireUser();
        $peerId = Validator::int($in, 'peer_id', '对方ID');
        $updated = MessageRepository::markRead((int)$me['id'], $peerId);
        Response::ok(['updated' => $updated]);
    }

    // ==================== 全局小红点角标（v1.3） ====================
    // unread：未读消息总数（排除免打扰/拉黑会话）；requests：待处理好友邀请数
    if ($route === 'badges' && $method === 'GET') {
        $me   = Auth::requireUser();
        $meId = (int)$me['id'];
        Response::ok([
            'unread'   => MessageRepository::badgeUnread($meId) + GroupRepository::badgeUnread($meId),
            'requests' => FriendRepository::pendingRequestsCount($meId),
        ]);
    }

    // ==================== 实时推送（v1.4） ====================
    // 以登录态换取一次性 WS 连接令牌（5 分钟有效、用后即删），前端据此建立长连接。
    // realtime.enabled 关闭时拒绝（前端也不建立连接，仅轮询）。
    if ($route === 'realtime/token' && $method === 'GET') {
        $me = Auth::requireUser();
        if (!SettingRepository::flag('realtime.enabled')) {
            throw AppException::forbidden('实时推送已关闭');
        }
        Db::pdo()->prepare('DELETE FROM realtime_tokens WHERE expires_at < NOW(3)')->execute();
        $token = bin2hex(random_bytes(32));
        Db::pdo()->prepare(
            'INSERT INTO realtime_tokens (token, user_id, expires_at) VALUES (?, ?, DATE_ADD(NOW(3), INTERVAL 5 MINUTE))'
        )->execute([$token, (int)$me['id']]);
        Response::ok([
            'token' => $token,
            'port'  => (int)(Config::get('realtime.port', 8081) ?: 8081),
        ]);
    }

    // ==================== 好友会话设置（v1.3：置顶 / 免打扰 / 拉黑） ====================
    // 前端统一使用 is_blocked 表达「拉黑」，这里归一为好友表的 is_blacklisted 字段
    if ($route === 'friends/settings' && $method === 'POST') {
        $me       = Auth::requireUser();
        $friendId = Validator::int($in, 'friend_id', '好友ID');
        if (!FriendRepository::areFriends((int)$me['id'], $friendId)) {
            throw AppException::notFound('你们还不是好友');
        }
        if (array_key_exists('is_blocked', $in) && !array_key_exists('is_blacklisted', $in)) {
            $in['is_blacklisted'] = $in['is_blocked'];
        }
        unset($in['is_blocked']);
        FriendRepository::updateSettings((int)$me['id'], $friendId, $in);
        $cur = FriendRepository::friendSettings((int)$me['id'], $friendId);
        // 返回值同时提供 is_blacklisted / is_blocked 两个键，前端两种叫法都能取到
        $cur['is_blocked'] = $cur['is_blacklisted'];
        Response::ok($cur, '会话设置已保存');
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

        // 密码重置：留空/不传 = 不修改（v1.4：重置后该账号旧会话全部失效 + 操作日志）
        $pwdReset = false;
        if (isset($in['password']) && (string)$in['password'] !== '') {
            $password = Validator::password($in);
            $fields['password_hash'] = password_hash($password, PASSWORD_DEFAULT);
            $pwdReset = true;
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
        if ($pwdReset) {
            // v1.4：管理员重置密码 → pwd_version +1 使该账号所有旧会话失效，并写操作日志
            UserRepository::bumpPwdVersion($id, date('Y-m-d H:i:s'));
            OpLog::write(
                'admin.reset_password',
                (string)($u['userid'] ?? ('#' . $id)),
                '管理员重置密码，该账号旧会话已全部失效',
                (int)$me['id'],
                (string)$me['username']
            );
        }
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
    // 站点品牌与前端交互所需的 P0 配置子集：无需登录（登录页也要展示品牌并判断
    // 注册模式 / 找回入口 / 实时开关等）；其余配置项不下发
    if ($route === 'settings/public' && $method === 'GET') {
        Response::ok(['settings' => SettingRepository::public()]);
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

    // ==================== 消息附件上传（v1.4） ====================
    // multipart/form-data：file=待上传文件。图片与文件消息统一入口。
    // 校验：上传开关 / 大小上限 / 扩展名白名单（.js 受独立开关）/ 危险扩展硬编码禁传 /
    // MIME 服务端探测 / 图片 getimagesize 二次校验。存储：uploads/data/{uid}/{年-月}/随机名。
    // 上传成功返回附件ID，发消息时携带 attachment_id；上传目录禁直出，下载/预览走鉴权接口。
    if ($route === 'upload/message' && $method === 'POST') {
        $me = Auth::requireUser();
        if (!isset($_FILES['file']) || !is_array($_FILES['file'])) {
            throw AppException::validation('缺少上传文件 file');
        }
        $att = Uploader::store($_FILES['file'], (int)$me['id']);
        Response::ok(['attachment' => Uploader::toPublic($att)], '上传成功');
    }

    // ==================== 附件下载 / 预览（v1.4，全部走鉴权） ====================
    // GET files/download?id=&mode=download|inline|thumb
    //  - download：Content-Disposition attachment（默认）；
    //  - inline：图片按真实类型内联展示；文本类（js/txt/md…）强制 text/plain + CSP sandbox
    //    （.js 可预览内容但绝不执行）；
    //  - thumb：图片缩略图（未生成回退原图）。
    // 访问控制：上传者本人 / 管理员 / 私聊双方 / 群成员（Uploader::canAccess）。
    if ($route === 'files/download' && $method === 'GET') {
        $me = Auth::requireUser();
        $attId = q('id');
        if ($attId === null || $attId < 1) {
            throw AppException::param('缺少 id 参数');
        }
        $att = Uploader::getAttachment((int)$attId);
        if ($att === null) {
            throw AppException::notFound('附件不存在');
        }
        if (!Uploader::canAccess($att, $me)) {
            throw AppException::forbidden('无权访问该附件');
        }
        $mode = (string)($_GET['mode'] ?? 'download');
        if (!in_array($mode, ['download', 'inline', 'thumb'], true)) {
            $mode = 'download';
        }

        $ext = (string)$att['ext'];
        $abs = Uploader::absPath($att, $mode === 'thumb');
        if ($abs === null) {
            throw AppException::notFound('附件文件已丢失');
        }

        // 输出头：CSP sandbox + nosniff 防脚本执行/嗅探；图片内联，其余按模式
        header('X-Content-Type-Options: nosniff');
        header("Content-Security-Policy: sandbox; default-src 'none'");
        header('Cache-Control: private, max-age=0, no-cache');
        header('Content-Length: ' . (string)filesize($abs));

        if ($ext === 'svg') {
            // SVG 可含脚本：仅作为附件下载或以 image/svg+xml 内联给 <img>（CSP sandbox 兜底）
            header('Content-Type: image/svg+xml');
            header('Content-Disposition: ' . ($mode === 'download' ? 'attachment' : 'inline') . '; filename="' . rawurlencode((string)$att['orig_name']) . '"');
        } elseif (in_array($ext, Uploader::TEXT_EXTS, true)) {
            // 文本类（含 .js）：强制纯文本输出 + sandbox，浏览器绝不执行
            header('Content-Type: text/plain; charset=utf-8');
            header('Content-Disposition: ' . ($mode === 'download' ? 'attachment' : 'inline') . '; filename="' . rawurlencode((string)$att['orig_name']) . '"');
        } elseif ((int)$att['is_image'] === 1) {
            header('Content-Type: ' . (string)$att['mime']);
            header('Content-Disposition: inline; filename="' . rawurlencode((string)$att['orig_name']) . '"');
        } else {
            header('Content-Type: application/octet-stream');
            header('Content-Disposition: attachment; filename="' . rawurlencode((string)$att['orig_name']) . '"');
        }
        readfile($abs);
        exit;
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

    // 修改群设置（群名称 / 群头像 / 群简介）：仅群主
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
        if (array_key_exists('description', $in)) {
            // v1.3：群简介（群明信片页展示）
            $desc = trim((string)$in['description']);
            if (mb_strlen($desc) > 300) {
                throw AppException::validation('群简介不能超过 300 字');
            }
            GroupRepository::setDescription($groupId, $desc);
            $changed++;
        }
        if ($changed === 0) {
            throw AppException::validation('没有需要修改的字段');
        }
        Response::ok(['group' => GroupRepository::findById($groupId)], '群设置已保存');
    }

    // 群会话设置（v1.3：置顶 / 免打扰 / 拉黑屏蔽；仅影响本人在该群的成员行）
    // GET：读取本人设置；POST：更新（传哪个改哪个）
    if ($route === 'groups/member_settings' && ($method === 'GET' || $method === 'POST')) {
        $me      = Auth::requireUser();
        $groupId = $method === 'GET' ? q('group_id') : Validator::int($in, 'group_id', '群ID');
        if ($groupId === null || $groupId < 1) {
            throw AppException::param('缺少 group_id 参数');
        }
        if (!GroupRepository::isMember($groupId, (int)$me['id'])) {
            throw AppException::forbidden('你不在该群聊中');
        }
        if ($method === 'POST') {
            GroupRepository::setMemberSettings($groupId, (int)$me['id'], $in);
            Response::ok(GroupRepository::memberSettings($groupId, (int)$me['id']), '会话设置已保存');
        }
        Response::ok(GroupRepository::memberSettings($groupId, (int)$me['id']));
    }

    // 群明信片（v1.3）：群信息 + 群主名 + 成员数 + 是否成员/群主
    if ($route === 'groups/postcard' && $method === 'GET') {
        $me      = Auth::requireUser();
        $groupId = q('id');
        if ($groupId === null || $groupId < 1) {
            throw AppException::param('缺少 id 参数');
        }
        $card = GroupRepository::postcard($groupId, (int)$me['id']);
        if ($card === null) {
            throw AppException::notFound('群聊不存在或已解散');
        }
        Response::ok(['group' => $card]);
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
            $messages = GroupMessageRepository::afterId($groupId, $meId, $afterId, $limit);
            $latest   = $messages !== [] ? (int)end($messages)['id'] : $afterId;
        } else {
            $messages = GroupMessageRepository::recent($groupId, $meId, $limit);
            $latest   = $messages !== [] ? (int)end($messages)['id'] : 0;
        }
        // v1.4：since 增量同步（撤回/审核删除等状态变化）
        $since = trim((string)($_GET['since'] ?? ''));
        $updated = $since !== '' ? GroupMessageRepository::updatedSince($groupId, $since) : [];
        $syncTime = substr((string)Db::pdo()->query('SELECT DATE_FORMAT(NOW(3), \'%Y-%m-%d %H:%i:%s.%f\')')->fetchColumn(), 0, 23);
        Response::ok(['messages' => $messages, 'latest_id' => $latest, 'updated' => $updated, 'sync_time' => $syncTime]);
    }

    // ==================== 群消息撤回 / 删除（v1.4） ====================
    if ($route === 'group_messages/recall' && $method === 'POST') {
        $me = Auth::requireUser();
        $msgId = Validator::int($in, 'message_id', '消息ID');
        $msg = GroupMessageRepository::getById($msgId);
        if ($msg === null) {
            throw AppException::notFound('消息不存在');
        }
        if ((int)$msg['sender_id'] !== (int)$me['id']) {
            throw AppException::forbidden('只能撤回自己发送的消息');
        }
        if ((int)$msg['is_recalled'] === 1) {
            Response::ok(null, '消息已撤回');   // 幂等
        }
        $window = SettingRepository::int('msg.recall_window');
        $age = time() - strtotime((string)$msg['created_at']);
        if ($age > $window) {
            throw AppException::validation('已超过可撤回时间');
        }
        GroupMessageRepository::recall($msgId);
        Response::ok(null, '消息已撤回');
    }

    // 群消息删除：仅删自己侧（group_message_deletes 表按成员记录，不影响其他成员）
    if ($route === 'group_messages/delete' && $method === 'POST') {
        $me = Auth::requireUser();
        $msgId = Validator::int($in, 'message_id', '消息ID');
        if (!SettingRepository::flag('msg.allow_delete_overtime')) {
            throw AppException::forbidden('管理员已禁止删除消息');
        }
        $msg = GroupMessageRepository::getById($msgId);
        if ($msg === null) {
            throw AppException::notFound('消息不存在');
        }
        if (!GroupRepository::isMember((int)$msg['group_id'], (int)$me['id'])) {
            throw AppException::forbidden('你不在该群聊中');
        }
        GroupMessageRepository::deleteOwnSide((int)$me['id'], $msgId);
        Response::ok(null, '已删除（仅自己侧，其他成员不受影响）');
    }

    if ($route === 'group_messages' && $method === 'POST') {
        $me      = Auth::requireUser();
        $meId    = (int)$me['id'];
        $groupId = Validator::int($in, 'group_id', '群ID');
        // v1.4：附件消息（attachment_id 可选），纯文本仍走内容校验
        [$content, $msgType, $attachmentId] = resolveMessageContent($in);
        if (!GroupRepository::isMember($groupId, $meId)) {
            throw AppException::forbidden('仅群成员可以在群内发言');
        }
        // v1.3：已拉黑（屏蔽）该群时拦截发言，提示先取消拉黑
        $settings = GroupRepository::memberSettings($groupId, $meId);
        if ((int)$settings['is_blocked'] === 1) {
            throw AppException::forbidden('你已拉黑该群聊，请先在群设置中解除拉黑');
        }
        // client_msg_id：客户端幂等 ID（MQ/重发扩展点），可选
        $clientMsgId = isset($in['client_msg_id']) && $in['client_msg_id'] !== ''
            ? substr((string)$in['client_msg_id'], 0, 64)
            : null;
        $msg = GroupMessageRepository::create($groupId, $meId, $content, $clientMsgId, $msgType, $attachmentId);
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
        $meAdmin = Auth::user();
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
        if (array_key_exists('rewrite_enabled', $in)) {
            // v1.3：伪静态开关（'1' / '0'；两种 URL 形式服务端始终同时可用）
            $values['rewrite_enabled'] = ((string)$in['rewrite_enabled'] === '1') ? '1' : '0';
        }

        // ---------- v1.4 P0 配置项（按模块分组校验；默认值偏安全） ----------
        // 开关类：仅接受 '1'/'0'
        foreach ([
            'friends.allow_delete' => '允许用户删除好友',
            'account.allow_change_password' => '允许用户自助修改密码',
            'msg.allow_delete_overtime' => '超时后允许删除消息',
            'upload.enabled' => '允许上传图片与文件',
            'upload.allow_js' => '允许上传 .js 文件',
            'recover.enabled' => '找回密码（Beta）',
            'recover.force_logout' => '重置后强制重新登录',
            'recover.log_enabled' => '记录密码重置日志',
            'recover.notify_user' => '重置后站内通知用户',
            'realtime.enabled' => '实时推送长连接',
        ] as $key => $label) {
            if (array_key_exists($key, $in)) {
                $values[$key] = ((string)$in[$key] === '1') ? '1' : '0';
            }
        }

        // 整数类：范围校验
        foreach ([
            ['register.invite_uses', 1, 1000, '邀请码可使用次数需在 1 - 1000 之间'],
            ['register.invite_days', 1, 365, '邀请码有效期需在 1 - 365 天之间'],
            ['msg.recall_window', 0, 86400, '撤回时间窗口需在 0 - 86400 秒之间'],
            ['upload.max_size_mb', 1, 100, '单文件大小上限需在 1 - 100 MB 之间'],
            ['recover.rate_limit', 1, 100, '找回尝试限流阈值需在 1 - 100 之间'],
            ['realtime.poll_interval', 1, 60, '轮询间隔需在 1 - 60 秒之间'],
        ] as [$key, $min, $max, $msg]) {
            if (array_key_exists($key, $in)) {
                $v = filter_var($in[$key], FILTER_VALIDATE_INT);
                if ($v === false || $v < $min || $v > $max) {
                    throw AppException::validation($msg);
                }
                $values[$key] = (string)$v;
            }
        }

        // 枚举类：注册模式
        if (array_key_exists('register.mode', $in)) {
            $mode = (string)$in['register.mode'];
            if (!in_array($mode, ['off', 'invite', 'open'], true)) {
                throw AppException::validation('注册模式仅支持 off / invite / open');
            }
            $values['register.mode'] = $mode;
        }

        // 白名单类：上传扩展名（小写、去重、仅字母数字）
        if (array_key_exists('upload.ext_whitelist', $in)) {
            $raw = trim((string)$in['upload.ext_whitelist']);
            $parts = array_values(array_unique(array_filter(array_map(
                fn($p) => strtolower(preg_replace('/[^a-z0-9]/i', '', trim($p))),
                explode(',', $raw)
            ), fn($p) => $p !== '')));
            if ($parts !== [] && count($parts) > 60) {
                throw AppException::validation('扩展名白名单最多 60 项');
            }
            $values['upload.ext_whitelist'] = $parts === [] ? '' : implode(',', $parts);
        }

        // 高风险：开启找回密码必须带 confirm=1（后台弹风险确认框后传入）
        if (($values['recover.enabled'] ?? null) === '1'
            && SettingRepository::get('recover.enabled') !== '1'
            && (string)($in['confirm'] ?? '') !== '1') {
            throw AppException::validation('开启找回密码为高风险操作，请先阅读风险提示并确认');
        }

        if ($values === []) {
            throw AppException::validation('没有需要保存的设置');
        }

        // 配置变更写入操作日志（键: 旧值→新值）
        $before = SettingRepository::all();
        $changes = [];
        foreach ($values as $k => $v) {
            if (($before[$k] ?? '') !== (string)$v) {
                $changes[] = $k . ': ' . ($before[$k] === '' ? '(空)' : $before[$k]) . ' → ' . ($v === '' ? '(空)' : $v);
            }
        }
        SettingRepository::save($values);
        if ($changes !== []) {
            OpLog::write(
                'settings.update',
                mb_substr(implode(',', array_keys($values)), 0, 120),
                implode("\n", $changes),
                (int)$meAdmin['id'],
                (string)$meAdmin['username']
            );
        }
        Response::ok(['settings' => SettingRepository::all()], '设置已保存，刷新页面生效');
    }

    // ==================== 管理员 · 操作日志（v1.4） ====================
    if ($route === 'admin/logs' && $method === 'GET') {
        Auth::requireAdmin();
        $action = trim((string)($_GET['action'] ?? ''));
        $beforeId = q('before_id') ?? 0;
        $limit = min(max(q('limit', 100) ?? 100, 1), 200);
        Response::ok(['list' => OpLog::list($action, (int)$beforeId, $limit)]);
    }

    // ==================== 管理员 · 注册邀请码（v1.4） ====================
    // 邀请码管理：生成（次数 + 有效期天数可配）、列表（含状态）、删除。
    if ($route === 'admin/invite_codes' && $method === 'GET') {
        Auth::requireAdmin();
        Response::ok(['list' => InviteRepository::list()]);
    }

    if ($route === 'admin/invite_codes' && $method === 'POST') {
        $meAdmin = Auth::requireAdmin();
        $maxUses  = filter_var($in['max_uses'] ?? 10, FILTER_VALIDATE_INT);
        $validDays = filter_var($in['valid_days'] ?? 7, FILTER_VALIDATE_INT);
        if ($maxUses === false || $maxUses < 1 || $maxUses > 1000) {
            throw AppException::validation('可使用次数需在 1 - 1000 之间');
        }
        if ($validDays === false || $validDays < 1 || $validDays > 365) {
            throw AppException::validation('有效期需在 1 - 365 天之间');
        }
        InviteRepository::pruneExpired();
        $row = InviteRepository::create($maxUses, $validDays, (int)$meAdmin['id']);
        $row['status'] = InviteRepository::statusOf($row);
        OpLog::write(
            'admin.invite.create',
            (string)$row['code'],
            "生成邀请码：次数上限 {$maxUses}，有效期 {$validDays} 天",
            (int)$meAdmin['id'],
            (string)$meAdmin['username']
        );
        Response::ok(['invite' => $row], '邀请码已生成');
    }

    if (preg_match('#^admin/invite_codes/(\d+)$#', $route, $m) && $method === 'DELETE') {
        $meAdmin = Auth::requireAdmin();
        $id = (int)$m[1];
        $row = InviteRepository::getById($id);
        $ok = InviteRepository::delete($id);
        if ($ok && $row !== null) {
            OpLog::write('admin.invite.delete', (string)$row['code'], '删除邀请码', (int)$meAdmin['id'], (string)$meAdmin['username']);
        }
        Response::ok(null, $ok ? '邀请码已删除' : '邀请码不存在');
    }

    // ==================== 管理员 · 消息审核（v1.3） ====================
    // 全站消息列表（单聊 + 群聊合并，倒序）：scope=all|private|group，q 关键字，before_id 游标分页
    if ($route === 'admin/messages' && $method === 'GET') {
        Auth::requireAdmin();
        $q        = trim((string)($_GET['q'] ?? ''));
        $scope    = strtolower((string)($_GET['scope'] ?? 'all'));
        $beforeId = q('before_id') ?? 0;
        $limit    = min(max(q('limit', 50) ?? 50, 1), 200);
        $items = [];
        if ($scope === 'all' || $scope === 'private') {
            foreach (MessageRepository::adminList($q, $beforeId, $limit) as $row) {
                $row['scope'] = 'private';
                $items[] = $row;
            }
        }
        if ($scope === 'all' || $scope === 'group') {
            foreach (GroupMessageRepository::adminList($q, $beforeId, $limit) as $row) {
                $row['scope'] = 'group';
                $items[] = $row;
            }
        }
        // 合并两源后按 id 倒序截取（游标分页用首行 id）
        usort($items, fn($a, $b) => ((int)$b['id']) <=> ((int)$a['id']));
        $items = array_slice($items, 0, $limit);
        Response::ok(['list' => $items]);
    }

    // 软删除违规消息：{scope: private|group, id}
    if ($route === 'admin/messages/delete' && $method === 'POST') {
        Auth::requireAdmin();
        $scope = strtolower((string)($in['scope'] ?? ''));
        $id    = Validator::int($in, 'id', '消息ID');
        $ok = match ($scope) {
            'private' => MessageRepository::setDeleted($id, 1),
            'group'   => GroupMessageRepository::setDeleted($id, 1),
            default   => throw AppException::validation('scope 必须是 private 或 group'),
        };
        Response::ok(null, $ok ? '消息已删除' : '消息不存在或已删除');
    }

    // 恢复已删除消息：{scope: private|group, id}
    if ($route === 'admin/messages/restore' && $method === 'POST') {
        Auth::requireAdmin();
        $scope = strtolower((string)($in['scope'] ?? ''));
        $id    = Validator::int($in, 'id', '消息ID');
        $ok = match ($scope) {
            'private' => MessageRepository::setDeleted($id, 0),
            'group'   => GroupMessageRepository::setDeleted($id, 0),
            default   => throw AppException::validation('scope 必须是 private 或 group'),
        };
        Response::ok(null, $ok ? '消息已恢复' : '消息不存在或未删除');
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
