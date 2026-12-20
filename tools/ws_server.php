<?php
/**
 * IM Chat · 实时推送服务（v1.4 P0 技术专项）
 *
 * 独立常驻进程：纯 PHP + sockets 扩展实现 RFC 6455 WebSocket 服务端，无外部依赖。
 * 用法：php tools/ws_server.php          （监听 config.php realtime.port，默认 8081）
 *      php tools/ws_server.php --port=8082
 *
 * 设计：
 *  - 鉴权：前端先以登录态调 GET /api realtime/token 换取一次性令牌（realtime_tokens 表，
 *    5 分钟有效、用后即删），WS 连接后首帧 {"type":"auth","token":"..."} 完成绑定；
 *  - 推送：按连接用户轮询数据库（约 0.7s/次，规模小足够"秒达"）——
 *      新消息（单聊/群聊，含附件元数据，与 REST 下发结构一致）→ {type:'message'}
 *      状态变化（撤回/审核删除，updated_at 游标）        → {type:'update'}
 *      未读角标（变化才推）                              → {type:'unread'}
 *  - 兜底：3 秒轮询 REST 始终保留作断线补偿；页面隐藏暂停逻辑不变；
 *  - 心跳：服务端每 30s ping，两分钟无 pong 断开；单帧上限 64KB；最大连接数 500；
 *  - 可靠性：DB 断连自动重连；SIGTERM/SIGINT 优雅退出；消息 id 全局有序，
 *    断线重连后由 REST after_id 补偿拉全，推送不保证送达（前端按 id 去重，不重不漏）。
 */
declare(strict_types=1);

error_reporting(E_ALL);
ini_set('display_errors', '0');
ini_set('log_errors', '1');
date_default_timezone_set('Asia/Shanghai');

foreach (['SIGTERM', 'SIGINT'] as $sig) {
    if (defined($sig)) {
        pcntl_signal(constant($sig), function () {
            fwrite(STDERR, "[ws] signal received, exiting\n");
            @fclose(STDOUT);
            exit(0);
        });
    }
}

require __DIR__ . '/../src/bootstrap.php';

// ---------- 启动参数 ----------
$port = (int)(Config::get('realtime.port', 8081) ?: 8081);
foreach (argvArgs() as $arg) {
    if (preg_match('/^--port=(\d+)$/', $arg, $m)) {
        $port = (int)$m[1];
    }
}
$host = '0.0.0.0';

const MAX_CLIENTS   = 500;
const MAX_FRAME     = 65536;        // 单帧上限（客户端上行很小：仅 auth/ping）
const POLL_EVERY    = 0.7;          // 每连接 DB 轮询间隔（秒）
const PING_EVERY    = 30;           // 服务端 ping 间隔
const PONG_TIMEOUT  = 120;          // 无 pong 断开阈值
const AUTH_TIMEOUT  = 10;           // 连接后未完成鉴权的超时

logLine("[ws] starting on {$host}:{$port} (pid " . getmypid() . ")");

const MSG_SELECT =
    'm.id, m.sender_id, m.receiver_id, m.content, m.msg_type, m.attachment_id, m.is_read, m.is_recalled, m.recalled_at, m.created_at,'
    . ' u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar,'
    . ' a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, (a.thumb_name IS NOT NULL) AS att_has_thumb';

const GMSG_SELECT =
    'm.id, m.group_id, m.sender_id, m.content, m.msg_type, m.attachment_id, m.is_recalled, m.created_at,'
    . ' u.userid AS sender_userid, u.username AS sender_name, u.avatar AS sender_avatar,'
    . ' a.orig_name AS att_name, a.ext AS att_ext, a.mime AS att_mime, a.size AS att_size, a.is_image AS att_is_image, (a.thumb_name IS NOT NULL) AS att_has_thumb';

// ---------- 监听 socket ----------
$server = socket_create(AF_INET, SOCK_STREAM, SOL_TCP);
if ($server === false) {
    fail('socket_create failed: ' . socket_strerror(socket_last_error()));
}
if (!socket_set_option($server, SOL_SOCKET, SO_REUSEADDR, 1)) {
    fail('socket_set_option failed');
}
if (!socket_bind($server, $host, $port)) {
    fail("socket_bind {$host}:{$port} failed: " . socket_strerror(socket_last_error()));
}
if (!socket_listen($server, 64)) {
    fail('socket_listen failed');
}
socket_set_nonblock($server);

/** @var array<int, array> clients  以 spl_object_id(socket) 为键：{sock, buf, uid, handshaked, authed, lastRecv, lastPoll, lastCheck, cursor, gcursor, lastBadge} */
$clients = [];

// ---------- 主循环 ----------
while (true) {
    pcntl_signal_dispatch();
    usleep(120000);   // 120ms tick

    $read = [$server];
    foreach ($clients as $c) {
        $read[] = $c['sock'];
    }
    $write = $except = null;
    if (@socket_select($read, $write, $except, 0, 200000) === false) {
        continue;
    }

    // 新连接
    if (in_array($server, $read, true)) {
        while (($new = @socket_accept($server)) !== false) {
            if (count($clients) >= MAX_CLIENTS) {
                socket_close($new);
                continue;
            }
            socket_set_nonblock($new);
            $cid = spl_object_id($new);
            $clients[$cid] = [
                'sock' => $new, 'buf' => '', 'handshaked' => false,
                'uid' => 0, 'authed' => false,
                'lastRecv' => microtime(true), 'lastPoll' => 0.0,
                'lastCheck' => null, 'cursor' => null, 'gcursor' => null,
                'lastBadge' => '',
            ];
        }
    }

    // 读数据
    foreach ($clients as $cid => $c) {
        if (!in_array($c['sock'], $read, true)) {
            continue;
        }
        $data = @socket_read($c['sock'], 65535);
        if ($data === false || $data === '') {
            // EAGAIN 视为无数据
            $err = socket_last_error($c['sock']);
            socket_clear_error($c['sock']);
            if ($err !== SOCKET_EAGAIN && $err !== SOCKET_EWOULDBLOCK) {
                dropClient($cid, $clients, 'read error ' . $err);
            }
            continue;
        }
        $clients[$cid]['lastRecv'] = microtime(true);
        $clients[$cid]['buf'] .= $data;
        if (strlen($clients[$cid]['buf']) > 131072) {
            dropClient($cid, $clients, 'buffer overflow');
            continue;
        }
        if (!$clients[$cid]['handshaked']) {
            if (!tryHandshake($cid, $clients)) {
                continue;
            }
        }
        // 解析帧（HTTP 升级完成后 buf 内为 WS 帧）
        while (isset($clients[$cid])) {
            $frame = readFrame($clients[$cid]['buf']);
            if ($frame === null) {
                break;   // 数据不足，等待下一轮
            }
            if ($frame === false) {
                dropClient($cid, $clients, 'frame too large / protocol error');
                break;
            }
            handleFrame($cid, $frame, $clients);
        }
    }

    // 心跳 & 鉴权超时 & 数据轮询
    $now = microtime(true);
    foreach ($clients as $cid => $c) {
        if (!$c['handshaked'] && ($now - $c['lastRecv']) > AUTH_TIMEOUT) {
            dropClient($cid, $clients, 'handshake timeout');
            continue;
        }
        if ($c['handshaked'] && !$c['authed'] && ($now - $c['lastRecv']) > AUTH_TIMEOUT) {
            dropClient($cid, $clients, 'auth timeout');
            continue;
        }
        if (!$c['authed']) {
            continue;
        }
        if ($now - $c['lastRecv'] > PONG_TIMEOUT) {
            dropClient($cid, $clients, 'pong timeout');
            continue;
        }
        if ($now - $c['lastRecv'] > PING_EVERY && $now - $c['lastRecv'] < PONG_TIMEOUT) {
            sendFrame($c['sock'], pack('CC', 0x89, 0x00), 'ping');
        }
        if ($now - $c['lastPoll'] >= POLL_EVERY) {
            $clients[$cid]['lastPoll'] = $now;
            pollUser($cid, $clients);
        }
    }
}

/* ================= 基础工具 ================= */

function argvArgs(): array
{
    global $argv;
    return array_slice(is_array($argv) ? $argv : [], 1);
}

function fail(string $msg): void
{
    logLine('[ws] FATAL ' . $msg);
    exit(1);
}

function logLine(string $msg): void
{
    fwrite(STDERR, $msg . "\n");
}

function dropClient(int $cid, array &$clients, string $reason = ''): void
{
    if (!isset($clients[$cid])) {
        return;
    }
    @socket_close($clients[$cid]['sock']);
    if (isset($clients[$cid]['uid']) && $clients[$cid]['uid']) {
        logLine("[ws] user {$clients[$cid]['uid']} disconnected" . ($reason ? " ({$reason})" : ''));
    }
    unset($clients[$cid]);
}

/** 按 WebSocket 帧格式解析 buf 头部一帧；数据不足返回 null；协议非法返回 false */
function readFrame(string &$buf): array|null|false
{
    $len = strlen($buf);
    if ($len < 2) {
        return null;
    }
    $b0 = ord($buf[0]);
    $b1 = ord($buf[1]);
    $fin = ($b0 & 0x80) !== 0;
    $opcode = $b0 & 0x0F;
    $masked = ($b1 & 0x80) !== 0;
    $payloadLen = $b1 & 0x7F;
    $offset = 2;
    if ($payloadLen === 126) {
        if ($len < 4) {
            return null;
        }
        $payloadLen = unpack('n', substr($buf, 2, 2))[1];
        $offset = 4;
    } elseif ($payloadLen === 127) {
        if ($len < 10) {
            return null;
        }
        $payloadLen = unpack('J', substr($buf, 2, 8))[1];
        $offset = 10;
    }
    if ($payloadLen > MAX_FRAME) {
        return false;
    }
    if ($masked) {
        if ($len < $offset + 4) {
            return null;
        }
        $maskKey = substr($buf, $offset, 4);
        $offset += 4;
    } else {
        $maskKey = '';
    }
    if ($len < $offset + $payloadLen) {
        return null;
    }
    $payload = substr($buf, $offset, $payloadLen);
    $buf = substr($buf, $offset + $payloadLen);
    if ($masked && $maskKey !== '') {
        $unmasked = '';
        for ($i = 0; $i < $payloadLen; $i++) {
            $unmasked .= $payload[$i] ^ $maskKey[$i % 4];
        }
        $payload = $unmasked;
    }
    return ['fin' => $fin, 'opcode' => $opcode, 'payload' => $payload];
}

/** 服务端 → 客户端帧（不掩码） */
function sendFrame($sock, string $payload, string $tag = 'frame'): bool
{
    $len = strlen($payload);
    $head = chr(0x81);
    if ($len < 126) {
        $head .= chr($len);
    } elseif ($len < 65536) {
        $head .= chr(126) . pack('n', $len);
    } else {
        $head .= chr(127) . pack('J', $len);
    }
    $out = $head . $payload;
    $n = @socket_write($sock, $out, strlen($out));
    if ($n === false || $n < strlen($out)) {
        logLine("[ws] write failed ({$tag})");
        return false;
    }
    return true;
}

/** 向指定 socket 发送 JSON 事件（$sock 为 null 时静默丢弃） */
function sendJson($sock, array $data): bool
{
    if ($sock === null) {
        return false;
    }
    return sendFrame($sock, json_encode($data, JSON_UNESCAPED_UNICODE), $data['type'] ?? 'json');
}

/* ================= 握手 / 帧处理 ================= */

/** 处理 HTTP Upgrade 握手（buf 中累积到 \r\n\r\n 才处理） */
function tryHandshake(int $cid, array &$clients): bool
{
    $c = $clients[$cid];
    $pos = strpos($c['buf'], "\r\n\r\n");
    if ($pos === false) {
        return false;
    }
    $raw = substr($c['buf'], 0, $pos);
    $clients[$cid]['buf'] = substr($c['buf'], $pos + 4);

    $headers = [];
    foreach (explode("\r\n", $raw) as $line) {
        if (str_contains($line, ':')) {
            [$k, $v] = explode(':', $line, 2);
            $headers[strtolower(trim($k))] = trim($v);
        }
    }
    $key = $headers['sec-websocket-key'] ?? '';
    $upgrade = strtolower($headers['upgrade'] ?? '');
    if ($upgrade !== 'websocket' || $key === '') {
        @socket_write($c['sock'], "HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\n\r\nbad request");
        dropClient($cid, $clients, 'bad handshake');
        return false;
    }
    $accept = base64_encode(sha1($key . '258EAFA5-E914-47DA-95CA-C5AB0DC85B11', true));
    $resp = "HTTP/1.1 101 Switching Protocols\r\n"
          . "Upgrade: websocket\r\n"
          . "Connection: Upgrade\r\n"
          . "Sec-WebSocket-Accept: {$accept}\r\n\r\n";
    @socket_write($c['sock'], $resp);
    $clients[$cid]['handshaked'] = true;
    logLine('[ws] handshake ok, waiting auth');
    return true;
}

function handleFrame(int $cid, array $frame, array &$clients): void
{
    if (!isset($clients[$cid])) {
        return;
    }
    switch ($frame['opcode']) {
        case 0x8:   // close
            sendFrame($clients[$cid]['sock'], pack('n', 1000), 'close-ack');
            dropClient($cid, $clients, 'client close');
            return;
        case 0x9:   // ping → pong
            sendFrame($clients[$cid]['sock'], chr(0x8A) . chr(strlen($frame['payload'])) . $frame['payload'], 'pong');
            return;
        case 0xA:   // pong
            return;
        case 0x1:   // text
            handleText($cid, $frame['payload'], $clients);
            return;
        default:
            // 二进制/分片等不支持的帧：忽略
    }
}

function handleText(int $cid, string $payload, array &$clients): void
{
    $msg = json_decode($payload, true);
    if (!is_array($msg)) {
        return;
    }
    $type = (string)($msg['type'] ?? '');
    if ($type === 'auth') {
        doAuth($cid, (string)($msg['token'] ?? ''), $clients);
        return;
    }
    // 已鉴权后的心跳包（前端主动 ping）
    if ($type === 'ping' && $clients[$cid]['authed']) {
        sendJson($clients[$cid]['sock'], ['type' => 'pong', 't' => time()]);
    }
}

/** 首帧鉴权：校验一次性令牌，绑定用户，初始化游标 */
function doAuth(int $cid, string $token, array &$clients): void
{
    $token = trim($token);
    if ($token === '' || !isset($clients[$cid])) {
        sendJson(isset($clients[$cid]) ? $clients[$cid]['sock'] : null, ['type' => 'auth_fail', 'message' => '缺少令牌']);
        dropClient($cid, $clients, 'auth missing token');
        return;
    }
    try {
        $pdo = db();
        $stmt = $pdo->prepare('SELECT id, user_id FROM realtime_tokens WHERE token = ? AND expires_at > NOW(3) LIMIT 1');
        $stmt->execute([$token]);
        $row = $stmt->fetch();
        if ($row === false) {
            sendJson($clients[$cid]['sock'], ['type' => 'auth_fail', 'message' => '令牌无效或已过期']);
            dropClient($cid, $clients, 'auth invalid token');
            return;
        }
        // 用后即删（一次性）
        $pdo->prepare('DELETE FROM realtime_tokens WHERE id = ?')->execute([(int)$row['id']]);

        $uid = (int)$row['user_id'];
        $clients[$cid]['uid'] = $uid;
        $clients[$cid]['authed'] = true;
        // 初始化游标：私聊 = 全局最大消息ID；群 = 各群最大ID；状态检查 = 服务器当前时间
        $clients[$cid]['cursor'] = (int)$pdo->query('SELECT COALESCE(MAX(id), 0) FROM messages')->fetchColumn();
        $clients[$cid]['lastCheck'] = (string)$pdo->query("SELECT DATE_FORMAT(NOW(3), '%Y-%m-%d %H:%i:%s.%f')")->fetchColumn();
        $clients[$cid]['gcursor'] = (int)$pdo->query('SELECT COALESCE(MAX(id), 0) FROM group_messages')->fetchColumn();
        sendJson($clients[$cid]['sock'], ['type' => 'auth_ok', 'user_id' => $uid]);
        logLine("[ws] user {$uid} authenticated");
        // 立即推送一次，降低首帧延迟
        $clients[$cid]['lastPoll'] = 0.0;
    } catch (Throwable $e) {
        logLine('[ws] auth error: ' . $e->getMessage());
        sendJson(isset($clients[$cid]) ? $clients[$cid]['sock'] : null, ['type' => 'auth_fail', 'message' => '鉴权异常']);
        dropClient($cid, $clients, 'auth error');
    }
}

/* ================= 数据库 ================= */

/** 全局 PDO 连接（保存在全局变量中，出错可整体重建，规避 gone away） */
function db(): PDO
{
    global $WS_PDO;
    if ($WS_PDO instanceof PDO) {
        return $WS_PDO;
    }
    $c = Config::get('db');
    $dsn = sprintf('mysql:host=%s;port=%d;dbname=%s;charset=%s', $c['host'], (int)$c['port'], $c['database'], $c['charset'] ?? 'utf8mb4');
    $pdo = new PDO($dsn, $c['username'], $c['password'], [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
        PDO::ATTR_TIMEOUT => 5,
    ]);
    $pdo->exec("SET time_zone = '+08:00'");
    $WS_PDO = $pdo;
    return $pdo;
}

/** 强制断开重连（DB 连接级错误时调用） */
function dbReconnect(): void
{
    global $WS_PDO;
    $WS_PDO = null;
}

/* ================= 用户数据轮询与推送 ================= */

/**
 * 单用户一轮轮询：新消息 → 状态变化 → 未读角标。任何 DB 异常都不中断主循环。
 */
function pollUser(int $cid, array &$clients): void
{
    $c = $clients[$cid];
    $uid = (int)$c['uid'];
    try {
        $pdo = db();

        // ---------- 1. 新单聊消息 ----------
        $cursor = (int)$c['cursor'];
        $stmt = $pdo->prepare(
            'SELECT ' . MSG_SELECT . '
             FROM messages m
             JOIN users u ON u.id = m.sender_id
             LEFT JOIN attachments a ON a.id = m.attachment_id
             WHERE (m.sender_id = ? OR m.receiver_id = ?) AND m.id > ?
               AND m.is_deleted = 0
               AND (m.sender_id <> ? OR m.sender_deleted = 0)
               AND (m.receiver_id <> ? OR m.receiver_deleted = 0)
             ORDER BY m.id ASC LIMIT 100'
        );
        $stmt->execute([$uid, $uid, $cursor, $uid, $uid]);
        $rows = $stmt->fetchAll();
        foreach ($rows as $row) {
            sendJson($clients[$cid]['sock'], ['type' => 'message', 'scope' => 'private', 'message' => $row]);
            $cursor = max($cursor, (int)$row['id']);
        }
        if ($rows !== []) {
            $clients[$cid]['cursor'] = $cursor;
        } else {
            // 无新消息也推进游标（其他会话的新消息不影响本用户）
            $max = (int)$pdo->query('SELECT COALESCE(MAX(id), 0) FROM messages')->fetchColumn();
            if ($max > $cursor) {
                $clients[$cid]['cursor'] = $max;
            }
        }

        // ---------- 2. 新群聊消息 ----------
        // 全局游标方案：auth 时记下 group_messages 全局 MAX(id)，之后凡是
        // 「我所在的群」里 id 大于游标的新消息都推送——天然覆盖连接后新加入的群，
        // 不存在“入群即跳过新消息”的竞态；历史消息不回放，由 REST 首次加载兜底。
        $gcursor = (int)$c['gcursor'];
        $stmt = $pdo->prepare(
            'SELECT gm.group_id FROM group_members gm WHERE gm.user_id = ?'
        );
        $stmt->execute([$uid]);
        $myGroups = array_map('intval', $stmt->fetchAll(PDO::FETCH_COLUMN));
        if ($myGroups !== []) {
            $ph = implode(',', array_fill(0, count($myGroups), '?'));
            $stmt = $pdo->prepare(
                'SELECT ' . GMSG_SELECT . '
                 FROM group_messages m
                 JOIN users u ON u.id = m.sender_id
                 LEFT JOIN attachments a ON a.id = m.attachment_id
                 LEFT JOIN group_message_deletes d ON d.message_id = m.id AND d.user_id = ?
                 WHERE m.group_id IN (' . $ph . ') AND m.id > ? AND m.is_deleted = 0 AND d.id IS NULL
                 ORDER BY m.id ASC LIMIT 100'
            );
            $stmt->execute(array_merge([$uid], $myGroups, [$gcursor]));
            $rows = $stmt->fetchAll();
            foreach ($rows as $row) {
                sendJson($clients[$cid]['sock'], ['type' => 'message', 'scope' => 'group', 'message' => $row]);
                $gcursor = max($gcursor, (int)$row['id']);
            }
            // 无论是否有新消息，都推进到全局最新（其他群的消息不影响本用户）
            $gmax = (int)$pdo->query('SELECT COALESCE(MAX(id), 0) FROM group_messages')->fetchColumn();
            if ($gmax > $gcursor) {
                $gcursor = $gmax;
            }
            $clients[$cid]['gcursor'] = $gcursor;
        }

        // ---------- 3. 状态变化（撤回 / 审核删除） ----------
        $lastCheck = (string)$c['lastCheck'];
        $stmt = $pdo->prepare(
            'SELECT m.id, m.sender_id, m.receiver_id, m.is_recalled, m.is_deleted, m.updated_at
             FROM messages m
             WHERE (m.sender_id = ? OR m.receiver_id = ?) AND m.updated_at > ? - INTERVAL 1 SECOND
             ORDER BY m.id ASC LIMIT 100'
        );
        $stmt->execute([$uid, $uid, $lastCheck]);
        $updates = $stmt->fetchAll();
        $stmt = $pdo->prepare(
            'SELECT m.id, m.group_id, m.sender_id, m.is_recalled, m.is_deleted, m.updated_at
             FROM group_messages m
             JOIN group_members gm ON gm.group_id = m.group_id AND gm.user_id = ?
             WHERE m.updated_at > ? - INTERVAL 1 SECOND
             ORDER BY m.id ASC LIMIT 100'
        );
        $stmt->execute([$uid, $lastCheck]);
        $gupdates = $stmt->fetchAll();
        $nowStr = (string)$pdo->query("SELECT DATE_FORMAT(NOW(3), '%Y-%m-%d %H:%i:%s.%f')")->fetchColumn();
        $clients[$cid]['lastCheck'] = $nowStr;
        if ($updates !== []) {
            sendJson($clients[$cid]['sock'], ['type' => 'update', 'scope' => 'private', 'items' => $updates]);
        }
        if ($gupdates !== []) {
            sendJson($clients[$cid]['sock'], ['type' => 'update', 'scope' => 'group', 'items' => $gupdates]);
        }

        // ---------- 4. 未读角标（变化才推） ----------
        $stmt = $pdo->prepare(
            "SELECT
               (SELECT COUNT(*) FROM messages m
                 JOIN users su ON su.id = m.sender_id AND su.is_banned = 0
                 JOIN friendships f ON f.user_id = ? AND f.friend_id = m.sender_id AND f.is_muted = 0 AND f.is_blacklisted = 0
                 WHERE m.receiver_id = ? AND m.is_read = 0 AND m.is_deleted = 0 AND m.is_recalled = 0 AND m.receiver_deleted = 0)
               +
               (SELECT COUNT(*) FROM group_messages gm
                 JOIN group_members me ON me.group_id = gm.group_id AND me.user_id = ? AND me.is_muted = 0 AND me.is_blocked = 0
                 WHERE gm.id > me.last_read_id AND gm.sender_id <> ? AND gm.is_deleted = 0 AND gm.is_recalled = 0) AS unread"
        );
        $stmt->execute([$uid, $uid, $uid, $uid]);
        $unread = (int)$stmt->fetchColumn();
        $stmt = $pdo->prepare("SELECT COUNT(*) FROM friend_requests WHERE to_user_id = ? AND status = 'pending'");
        $stmt->execute([$uid]);
        $requests = (int)$stmt->fetchColumn();
        $badgeKey = $unread . ':' . $requests;
        if ($badgeKey !== $c['lastBadge']) {
            $clients[$cid]['lastBadge'] = $badgeKey;
            sendJson($clients[$cid]['sock'], ['type' => 'unread', 'unread' => $unread, 'requests' => $requests]);
        }
    } catch (PDOException $e) {
        logLine('[ws] poll db error (user ' . $uid . '): ' . $e->getMessage());
        // 连接级错误：整体重建连接，下一轮恢复
        if (str_contains($e->getMessage(), 'server has gone away')
            || str_contains($e->getMessage(), 'Lost connection')
            || str_contains($e->getMessage(), 'Connection refused')) {
            dbReconnect();
        }
    } catch (Throwable $e) {
        logLine('[ws] poll error (user ' . $uid . '): ' . $e->getMessage());
    }
}
