#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
IM Chat v1.4 P0 特性冒烟测试（在已安装的环境上运行，幂等）。

覆盖 P0 全部 7 项：
  1. 删除好友（双向解除 / 会话保留 / 后台开关）
  2. 自助修改密码（旧密码校验 / 强制重登 / 全端旧会话失效）
  3. 消息撤回（窗口内撤回 / 权限 / 未读同步 / since 增量 / 超时删除仅自己侧）
  4. 自助注册（三模式 / 邀请码次数与有效期）
  5. 图片与文件消息（白名单 / 危险扩展禁传 / 伪装图片拒绝 / 全鉴权下载 /
     .js 可传不可执行 / 缩略图 / 上传目录禁直出）
  6. 找回密码（默认关闭 / confirm 风险确认 / 重置+强制重登 / 限流 / 日志）
  7. 实时到达（token 签发 / WS 鉴权 / 新消息秒达推送 / 撤回事件 / 角标）

用法：BASE=http://127.0.0.1:8090 ADMIN_PASS=admin123 python3 tools/smoke_test_p0.py
依赖环境：已完成安装（install.lock 存在），管理员账号存在，
         实时推送服务在运行（php tools/ws_server.php）——WS 部分失败不影响其他断言。
"""
import base64
import http.cookiejar
import json
import os
import secrets
import socket
import struct
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get('BASE', 'http://127.0.0.1:8090')
ADMIN_PASS = os.environ.get('ADMIN_PASS', 'admin123')
WS_HOST = os.environ.get('WS_HOST', '127.0.0.1')

PASS, FAIL = 0, 0


def out(ok, name, detail=''):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f'[PASS] {name}' + (f'  -> {detail}' if detail else ''))
    else:
        FAIL += 1
        print(f'[FAIL] {name}  -> {detail}')


def expect(name, fn, want_status=None, want_code=None, contains=None):
    """断言辅助：捕获 HTTPError"""
    try:
        resp = fn()
        status, body = 200, resp
    except urllib.error.HTTPError as e:
        status = e.code
        try:
            body = json.loads(e.read().decode('utf-8'))
        except Exception:
            body = {}
    ok = True
    detail = f'status={status}'
    if want_status is not None and status != want_status:
        ok, detail = False, f'status={status} 期望 {want_status}'
    if want_code is not None and isinstance(body, dict) and body.get('code') != want_code:
        ok, detail = False, f"code={body.get('code')} 期望 {want_code} msg={body.get('message')}"
    if contains is not None:
        text = json.dumps(body, ensure_ascii=False)
        if contains not in text:
            ok, detail = False, f'未包含「{contains}」'
    out(ok, name, detail)
    return body


class Client:
    """带 Cookie 会话的 HTTP 客户端（模拟一个浏览器）"""

    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def req(self, path, method='GET', body=None):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(BASE + path, data=data, method=method)
        if data:
            r.add_header('Content-Type', 'application/json')
        try:
            resp = self.opener.open(r, timeout=15)
            status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        try:
            return status, json.loads(raw.decode('utf-8'))
        except Exception:
            return status, None

    def api(self, route, method='GET', body=None, query=None):
        qs = urllib.parse.urlencode(dict(query or {}, route=route))
        return self.req('/api.php?' + qs, method=method, body=body)

    def login(self, login_name, password):
        return self.api('auth/login', 'POST', {'login': login_name, 'password': password})

    def upload(self, route, filename, content, fields=None, content_type='application/octet-stream'):
        """multipart 上传"""
        boundary = '----SmokeP0' + secrets.token_hex(4)
        parts = []
        for k, v in (fields or {}).items():
            parts.append(f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode())
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f'Content-Type: {content_type}\r\n\r\n'.encode() + content + b'\r\n'
        )
        parts.append(f'--{boundary}--\r\n'.encode())
        r = urllib.request.Request(
            BASE + '/api.php?route=' + urllib.parse.quote(route),
            data=b''.join(parts), method='POST'
        )
        r.add_header('Content-Type', f'multipart/form-data; boundary={boundary}')
        try:
            resp = self.opener.open(r, timeout=20)
            status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        try:
            return status, json.loads(raw.decode('utf-8'))
        except Exception:
            return status, None


def admin_login():
    c = Client()
    st, body = c.login('admin', ADMIN_PASS)
    assert st == 200, f'admin 登录失败: {body}'
    return c


def get_settings(c):
    return c.api('admin/settings')[1]['data']['settings']


def set_settings(c, values, confirm=False):
    if confirm:
        values = {**values, 'confirm': '1'}
    st, body = c.api('admin/settings', 'PUT', values)
    assert st == 200, f'设置保存失败: {body}'


# ================= WebSocket 极简客户端（RFC6455） =================

class WSClient:
    def __init__(self, host, port):
        self.sock = socket.create_connection((host, port), timeout=10)
        key = base64.b64encode(secrets.token_bytes(16)).decode()
        self.sock.sendall((
            f"GET /ws HTTP/1.1\r\nHost: {host}:{port}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
        ).encode())
        buf = b''
        while b'\r\n\r\n' not in buf:
            buf += self.sock.recv(4096)
        assert b'101' in buf.split(b'\r\n\r\n')[0], 'WS 握手失败'
        self.buf = buf.split(b'\r\n\r\n', 1)[1]

    def send_text(self, text):
        payload = text.encode()
        mask = secrets.token_bytes(4)
        frame = bytearray([0x81])
        n = len(payload)
        if n < 126:
            frame.append(0x80 | n)
        elif n < 65536:
            frame.append(0x80 | 126)
            frame += struct.pack('!H', n)
        else:
            frame.append(0x80 | 127)
            frame += struct.pack('!Q', n)
        frame += mask
        frame += bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
        self.sock.sendall(bytes(frame))

    def recv_event(self, timeout=5.0):
        end = time.time() + timeout
        while time.time() < end:
            b = self.buf
            if len(b) >= 2:
                opcode = b[0] & 0x0F
                plen = b[1] & 0x7F
                off = 2
                ok_len = True
                if plen == 126:
                    if len(b) < 4:
                        ok_len = False
                    else:
                        plen = struct.unpack('!H', b[2:4])[0]
                        off = 4
                elif plen == 127:
                    if len(b) < 10:
                        ok_len = False
                    else:
                        plen = struct.unpack('!Q', b[2:10])[0]
                        off = 10
                if ok_len and len(b) >= off + plen:
                    payload = b[off:off + plen]
                    self.buf = b[off + plen:]
                    if opcode == 0x1:
                        try:
                            return json.loads(payload.decode())
                        except Exception:
                            return {}
                    if opcode == 0x9:   # ping → pong
                        self.sock.sendall(bytes([0x8A, 0x80]) + secrets.token_bytes(4))
                        continue
                    if opcode == 0xA:
                        continue
                    if opcode == 0x8:
                        return None
            self.sock.settimeout(max(0.05, end - time.time()))
            try:
                chunk = self.sock.recv(4096)
                if not chunk:
                    return None
                self.buf += chunk
            except socket.timeout:
                continue
            except OSError:
                return None
        return {}

    def close(self):
        try:
            self.sock.close()
        except Exception:
            pass


# ================= 主流程 =================

def main():
    print(f'==== IM Chat P0 冒烟测试 · {BASE} ====')
    stamp = str(int(time.time()))[-6:]
    admin = admin_login()
    original_settings = get_settings(admin)

    # ---------- 造测试数据：两个用户 + 好友关系 ----------
    ua, ub = f'p0a{stamp}', f'p0b{stamp}'
    pw_a, pw_b = 'p0pass-a1', 'p0pass-b2'
    expect('P0-准备：创建用户 A', lambda: admin.api('admin/users', 'POST', {
        'userid': ua, 'username': 'P0甲', 'email': f'{ua}@t.local', 'password': pw_a}),
        want_code=0, contains='"userid":"p0a' if False else ua)
    admin.api('admin/users', 'POST', {'userid': ub, 'username': 'P0乙', 'email': f'{ub}@t.local', 'password': pw_b})

    ca, cb = Client(), Client()
    ca.login(ua, pw_a)
    cb.login(ub, pw_b)
    uid_b = ca.api('users/search', query={'q': ub})[1]['data']['list'][0]['id']
    uid_a = cb.api('users/search', query={'q': ua})[1]['data']['list'][0]['id']
    rid = ca.api('friends/requests', 'POST', {'user_id': uid_b})[1]['data']['request_id']
    cb.api(f'friends/requests/{rid}/accept', 'POST')

    # ---------- 1. 删除好友 ----------
    print('\n---- P0-1 删除好友 ----')
    m0 = ca.api('messages', 'POST', {'peer_id': uid_b, 'content': '删除前消息'})[1]['data']['message']['id']
    expect('P0-1 双方删除好友', lambda: ca.api(f'friends/{uid_b}', 'DELETE'), want_code=0, contains='已删除好友')
    out(len(ca.api('friends')[1]['data']['list']) == 0, 'P0-1 发起方好友列表已移除')
    out(len(cb.api('friends')[1]['data']['list']) == 0, 'P0-1 对方好友列表同步移除')
    st, _ = ca.api('messages', 'POST', {'peer_id': uid_b, 'content': 'x'})
    out(st != 200, 'P0-1 删除好友后不能发消息')
    mrow = admin.api('admin/messages', query={'scope': 'private', 'q': '删除前消息'})[1]['data']['list']
    out(any(r['id'] == m0 for r in mrow), 'P0-1 聊天记录保留（管理员审核可见）')

    # 重新成为好友供后续测试
    rid2 = ca.api('friends/requests', 'POST', {'user_id': uid_b})[1]['data']['request_id']
    cb.api(f'friends/requests/{rid2}/accept', 'POST')

    # ---------- 2. 自助修改密码 ----------
    print('\n---- P0-2 自助修改密码 ----')
    expect('P0-2 错误旧密码拒绝', lambda: ca.api('account/password', 'POST', {'old_password': 'wrong', 'new_password': pw_a + 'new'}),
           want_code=40010)
    expect('P0-2 成功修改密码', lambda: ca.api('account/password', 'POST', {'old_password': pw_a, 'new_password': pw_a + 'new'}),
           want_code=0)
    st, _ = ca.api('auth/me')
    out(st == 401, 'P0-2 改密后当前会话失效')
    expect('P0-2 旧密码不能登录', lambda: ca.login(ua, pw_a), want_code=40110)
    expect('P0-2 新密码可登录', lambda: ca.login(ua, pw_a + 'new'), want_code=0)
    pw_a = pw_a + 'new'

    # ---------- 3. 消息撤回 / 超时删除 ----------
    print('\n---- P0-3 消息撤回 ----')
    set_settings(admin, {'msg.recall_window': '120', 'msg.allow_delete_overtime': '1'})
    m1 = ca.api('messages', 'POST', {'peer_id': uid_b, 'content': '窗口内撤回我'})[1]['data']['message']['id']
    expect('P0-3 非发送者不能撤回', lambda: cb.api('messages/recall', 'POST', {'message_id': m1}), want_code=40300)
    expect('P0-3 发送者撤回成功', lambda: ca.api('messages/recall', 'POST', {'message_id': m1}), want_code=0)
    row = [x for x in cb.api('messages', query={'peer_id': uid_a, 'after_id': m1 - 1})[1]['data']['messages'] if x['id'] == m1]
    out(row and row[0]['is_recalled'] == 1, 'P0-3 撤回后 is_recalled=1')
    unread_before = cb.api('badges')[1]['data']['unread']
    m2 = ca.api('messages', 'POST', {'peer_id': uid_b, 'content': '未读撤回扣减'})[1]['data']['message']['id']
    mid_unread = cb.api('badges')[1]['data']['unread']
    out(mid_unread == unread_before + 1, 'P0-3 未读数计入新消息', f'{mid_unread} vs {unread_before}')
    ca.api('messages/recall', 'POST', {'message_id': m2})
    out(cb.api('badges')[1]['data']['unread'] == unread_before, 'P0-3 撤回后未读数同步扣减')
    upd = cb.api('messages', query={'peer_id': uid_a, 'after_id': m2, 'since': '2020-01-01 00:00:00.000'})[1]['data']['updated']
    out(any(int(x['id']) == m2 and x['is_recalled'] == 1 for x in upd), 'P0-3 since 增量同步撤回事件')

    # 超时删除（窗口临时置 0）
    set_settings(admin, {'msg.recall_window': '0'})
    m3 = ca.api('messages', 'POST', {'peer_id': uid_b, 'content': '超时删除我'})[1]['data']['message']['id']
    expect('P0-3 窗口外不能撤回', lambda: ca.api('messages/recall', 'POST', {'message_id': m3}), want_code=40010)
    expect('P0-3 超时可删除（自己侧）', lambda: ca.api('messages/delete', 'POST', {'message_id': m3}), want_code=0)
    out(len(ca.api('messages', query={'peer_id': uid_b, 'after_id': m3 - 1})[1]['data']['messages']) == 0,
        'P0-3 删除后自己不可见')
    out(len(cb.api('messages', query={'peer_id': uid_a, 'after_id': m3 - 1})[1]['data']['messages']) == 1,
        'P0-3 删除不影响对方')
    set_settings(admin, {'msg.recall_window': '120'})

    # ---------- 4. 自助注册 + 邀请码 ----------
    print('\n---- P0-4 自助注册 ----')
    set_settings(admin, {'register.mode': 'off'})
    anon = Client()
    expect('P0-4 关闭模式拒绝注册', lambda: anon.api('auth/register', 'POST', {
        'userid': f'p0r{stamp}', 'username': 'P0新', 'email': f'p0r{stamp}@t.local', 'password': 'p0reg123'}),
        want_code=40300)
    expect('P0-4 开启需要风险确认', lambda: admin.api('admin/settings', 'PUT', {'register.mode': 'invite'}), want_code=0)
    inv = admin.api('admin/invite_codes', 'POST', {'max_uses': 2, 'valid_days': 7})[1]['data']['invite']
    out(inv['status'] == 'active', 'P0-4 邀请码生成', inv['code'])
    expect('P0-4 邀请模式无码拒绝', lambda: anon.api('auth/register', 'POST', {
        'userid': f'p0r{stamp}', 'username': 'P0新', 'email': f'p0r{stamp}@t.local', 'password': 'p0reg123'}),
        want_code=40010)
    st, body = anon.api('auth/register', 'POST', {
        'userid': f'p0r{stamp}', 'username': 'P0新', 'email': f'p0r{stamp}@t.local',
        'password': 'p0reg123', 'invite_code': inv['code']})
    out(st == 200, 'P0-4 邀请码注册成功并自动登录', str(body.get('message')))
    st, body = Client().api('auth/register', 'POST', {
        'userid': f'p0s{stamp}', 'username': 'P0新二', 'email': f'p0s{stamp}@t.local',
        'password': 'p0reg123', 'invite_code': inv['code']})
    out(st == 200, 'P0-4 同码第二次使用成功')
    expect('P0-4 次数用完拒绝', lambda: Client().api('auth/register', 'POST', {
        'userid': f'p0t{stamp}', 'username': 'P0新三', 'email': f'p0t{stamp}@t.local',
        'password': 'p0reg123', 'invite_code': inv['code']}), want_code=40010)
    inv_rows = admin.api('admin/invite_codes')[1]['data']['list']
    out(any(r['id'] == inv['id'] and r['status'] == 'exhausted' for r in inv_rows), 'P0-4 邀请码标记已用完')
    set_settings(admin, {'register.mode': 'open'})
    expect('P0-4 开放模式免码注册', lambda: Client().api('auth/register', 'POST', {
        'userid': f'p0u{stamp}', 'username': 'P0新四', 'email': f'p0u{stamp}@t.local', 'password': 'p0reg123'}),
        want_code=0)
    set_settings(admin, {'register.mode': 'off'})

    # ---------- 5. 图片与文件消息 ----------
    print('\n---- P0-5 图片与文件消息 ----')
    png = bytes.fromhex('89504e470d0a1a0a0000000d494844520000001000000008020000009a68f75a'
                        '0000000c49444154789c63f8ffff3f0300050201ff3c7f8ecd0000000049454e44ae426082')
    st, body = ca.upload('upload/message', 'test.png', png, content_type='image/png')
    att_id = body['data']['attachment']['id'] if st == 200 else 0
    out(st == 200 and att_id > 0, 'P0-5 PNG 上传成功')
    out(body and body['data']['attachment']['is_image'] == 1, 'P0-5 图片标记正确')
    st, body = ca.api('messages', 'POST', {'peer_id': uid_b, 'attachment_id': att_id})
    out(st == 200 and body['data']['message']['msg_type'] == 'image', 'P0-5 图片消息发送', str(body.get('data', {}).get('message', {}).get('content')))
    # 全鉴权下载
    st, body = cb.api('files/download', query={'id': att_id, 'mode': 'inline'})
    out(st == 200, 'P0-5 接收方可下载（需登录）')
    st, body = Client().api('files/download', query={'id': att_id})
    out(st == 401, 'P0-5 未登录下载被拒')
    # .js 可传 + 预览强制纯文本
    st, body = ca.upload('upload/message', 'evil.js', b'alert(1); <script>x</script>')
    js_id = body['data']['attachment']['id'] if st == 200 else 0
    out(st == 200 and js_id > 0, 'P0-5 .js 可上传（默认允许）')
    url = BASE + '/api.php?' + urllib.parse.urlencode({'route': 'files/download', 'id': js_id, 'mode': 'inline'})
    req = urllib.request.Request(url)
    ca.opener.addheaders = []
    resp = ca.opener.open(req, timeout=10)
    ct = resp.headers.get('Content-Type', '')
    csp = resp.headers.get('Content-Security-Policy', '')
    out('text/plain' in ct, 'P0-5 .js 预览强制 text/plain（不执行）', ct)
    out('sandbox' in csp, 'P0-5 预览响应带 CSP sandbox')
    # 危险扩展禁传
    expect('P0-5 .php 禁传', lambda: ca.upload('upload/message', 'shell.php', b'<?php evil();'), want_code=40010)
    expect('P0-5 .phtml 禁传', lambda: ca.upload('upload/message', 'shell.phtml', b'<?php evil();'), want_code=40010)
    # 伪装图片拒绝
    expect('P0-5 伪装 PNG（文本改名）拒绝', lambda: ca.upload('upload/message', 'fake.png', b'this is not an image'),
           want_code=40010)
    # 上传目录禁直出
    import urllib.request as _u
    try:
        _u.urlopen(BASE + '/uploads/data/', timeout=10)
        out(False, 'P0-5 上传目录禁直出')
    except urllib.error.HTTPError as e:
        out(e.code == 403, 'P0-5 上传目录禁直出', f'HTTP {e.code}')
    except Exception as e:
        out(False, 'P0-5 上传目录禁直出', str(e))

    # ---------- 6. 找回密码 ----------
    print('\n---- P0-6 找回密码 ----')
    set_settings(admin, {'recover.enabled': '0'})
    expect('P0-6 关闭时接口拒绝', lambda: Client().api('recover/password', 'POST', {
        'login': ua, 'new_password': 'p0rec-xyz'}), want_code=40300)
    expect('P0-6 开启需要风险确认', lambda: admin.api('admin/settings', 'PUT', {'recover.enabled': '1'}), want_code=40010)
    set_settings(admin, {'recover.enabled': '1', 'recover.rate_limit': '3', 'recover.notify_user': '1'}, confirm=True)
    st, body = Client().api('recover/status')
    out(body['data']['enabled'] is True and body['data']['beta'] is True, 'P0-6 状态探测（enabled + Beta 标记）')
    expect('P0-6 直接改密式找回', lambda: Client().api('recover/password', 'POST', {
        'login': ua, 'new_password': 'p0rec-xyz'}), want_code=0)
    expect('P0-6 重置后旧密码失效', lambda: ca.login(ua, pw_a), want_code=40110)
    expect('P0-6 新密码可登录', lambda: ca.login(ua, 'p0rec-xyz'), want_code=0)
    # 通知
    st, body = ca.api('auth/me')
    out('reset_notice' in body['data'], 'P0-6 站内通知下发', str(body['data'].get('reset_notice')))
    ca.api('account/reset-notice/ack', 'POST')
    out('reset_notice' not in ca.api('auth/me')[1]['data'], 'P0-6 通知已读后消失')
    # 限流（阈值 3，已用 1）
    for _ in range(2):
        Client().api('recover/password', 'POST', {'login': f'ghost{stamp}', 'new_password': 'p0rec-xyz'})
    expect('P0-6 超阈值限流锁定', lambda: Client().api('recover/password', 'POST', {
        'login': ua, 'new_password': 'p0rec-xyz'}), want_code=40300, contains='频繁')
    logs = admin.api('admin/logs', query={'action': 'recover.reset'})[1]['data']['list']
    out(any(r['target'] == ua for r in logs), 'P0-6 重置操作日志（谁在何时重置了谁的密码）')
    set_settings(admin, {'recover.enabled': '0'})

    # ---------- 7. 实时到达 ----------
    print('\n---- P0-7 实时到达 ----')
    try:
        st, body = cb.api('realtime/token')
        tok = body['data']['token']
        port = body['data']['port']
        out(st == 200 and tok, 'P0-7 连接令牌签发')
        ws = WSClient(WS_HOST, port)
        ws.send_text(json.dumps({'type': 'auth', 'token': tok}))
        ev = ws.recv_event(timeout=3)
        out(ev and ev.get('type') == 'auth_ok', 'P0-7 WS 鉴权成功')
        m5 = ca.api('messages', 'POST', {'peer_id': uid_b, 'content': f'WS推送{stamp}'})[1]['data']['message']['id']
        pushed = False
        t0 = time.time()
        deadline = time.time() + 5
        while time.time() < deadline:
            ev = ws.recv_event(timeout=deadline - time.time())
            if ev and ev.get('type') == 'message' and ev.get('scope') == 'private' and ev['message']['id'] == m5:
                pushed = True
                break
        out(pushed, 'P0-7 新消息实时推送（秒达）', f'延迟 {time.time() - t0:.2f}s' if pushed else '未收到')
        ca.api('messages/recall', 'POST', {'message_id': m5})
        recall_ev = False
        deadline = time.time() + 5
        while time.time() < deadline:
            ev = ws.recv_event(timeout=deadline - time.time())
            if ev and ev.get('type') == 'update' and ev.get('scope') == 'private':
                if any(int(i['id']) == m5 and int(i['is_recalled']) == 1 for i in ev['items']):
                    recall_ev = True
                    break
        out(recall_ev, 'P0-7 撤回状态实时推送')
        ws.close()
    except Exception as e:
        out(False, 'P0-7 实时推送（WS 服务未运行时跳过）', str(e))

    # ---------- 8. 配置校验 / 公开子集 / 操作日志 ----------
    print('\n---- P0-8 配置统一要求 ----')
    expect('P0-8 撤回窗口不能为负', lambda: admin.api('admin/settings', 'PUT', {'msg.recall_window': '-1'}), want_code=40010)
    expect('P0-8 上传上限范围校验', lambda: admin.api('admin/settings', 'PUT', {'upload.max_size_mb': '500'}), want_code=40010)
    st, body = Client().api('settings/public')
    pub = body['data']['settings']
    out('register.mode' in pub and 'recover.enabled' in pub and 'realtime.enabled' in pub, 'P0-8 公开配置子集下发')
    logs = admin.api('admin/logs', query={'action': 'settings.update'})[1]['data']['list']
    out(len(logs) > 0, 'P0-8 配置变更记录操作日志')

    # ---------- 恢复设置 ----------
    restore = {k: v for k, v in original_settings.items() if k in (
        'register.mode', 'msg.recall_window', 'msg.allow_delete_overtime',
        'upload.max_size_mb', 'upload.allow_js', 'recover.enabled', 'recover.rate_limit', 'recover.notify_user')}
    admin.api('admin/settings', 'PUT', restore)

    print(f'\n==== P0 结果：{PASS} 通过 / {FAIL} 失败 ====')
    sys.exit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
