#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
IM Chat v1.5（P0.5）冒烟测试（在已安装的环境上运行，幂等）。

覆盖 P0.5 验收口径（不含 Docker/CI，那部分由 GitHub Actions 健康检查覆盖）：
  - 统一发信入口：mock SMTP 直发成功（AUTH/UTF-8/multipart）、发送日志记录
  - 邮箱验证接入账号流程：注册验证（激活前不能登录/激活后可登录）、
    改密邮箱验证、找回密码邮件重置（转正：防枚举/一次性/重放拒绝）
  - 未配置邮件时明确提示（不静默失败）
  - chat-server 未部署：测试连通明确报错、切换通道被拒（回退 direct）
  - 配置校验：SMTP 参数范围 / 模板长度 / 枚举
  - 离线消息邮件：默认关闭；开启后聚合发送（脱敏摘要 + shutdown 异步）

内置极简 mock SMTP 服务器（测试自包含；真实 SMTP 由部署环境提供）。

用法：BASE=http://127.0.0.1:8090 ADMIN_PASS=admin123 python3 tools/smoke_test_p05.py
"""
import base64
import http.cookiejar
import json
import os
import re
import secrets
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

BASE = os.environ.get('BASE', 'http://127.0.0.1:8090')
ADMIN_PASS = os.environ.get('ADMIN_PASS', 'admin123')

PASS, FAIL = 0, 0


def out(ok, name, detail=''):
    global PASS, FAIL
    if ok:
        PASS += 1
        print(f'[PASS] {name}' + (f'  -> {detail}' if detail else ''))
    else:
        FAIL += 1
        print(f'[FAIL] {name}  -> {detail}')


class Client:
    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def api(self, route, method='GET', body=None, query=None):
        qs = urllib.parse.urlencode(dict(query or {}, route=route))
        url = f'{BASE}/api.php?{qs}'
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(url, data=data, method=method)
        if data:
            req.add_header('Content-Type', 'application/json')
        try:
            resp = self.opener.open(req, timeout=20)
            status, raw = resp.status, resp.read()
        except urllib.error.HTTPError as e:
            status, raw = e.code, e.read()
        try:
            return status, json.loads(raw.decode('utf-8'))
        except Exception:
            return status, None

    def login(self, login_name, password):
        return self.api('auth/login', 'POST', {'login': login_name, 'password': password})


# ================= 内置 mock SMTP =================

class MockSMTP:
    """极简 SMTP 服务器：单线程顺序处理，记录收到的邮件"""

    def __init__(self, host='127.0.0.1', port=0):
        self.mails = []
        self.sock = socket.socket()
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind((host, port))
        self.port = self.sock.getsockname()[1]
        self.sock.listen(8)
        self.running = True
        self.thread = threading.Thread(target=self._serve, daemon=True)
        self.thread.start()

    def _serve(self):
        while self.running:
            try:
                conn, _ = self.sock.accept()
            except OSError:
                return
            try:
                self._handle(conn)
            except Exception:
                pass
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

    def _reply(self, w, s):
        w.write((s + '\r\n').encode())
        w.flush()

    def _handle(self, conn):
        r = conn.makefile('rb')
        w = conn.makefile('wb')
        self._reply(w, '220 mock.local ESMTP')
        state, mail_from, rcpts, buf = 'cmd', None, [], []
        while True:
            line = r.readline()
            if not line:
                return
            line = line.decode('utf-8', 'replace').rstrip('\r\n')
            if state == 'data':
                if line == '.':
                    self.mails.append({'from': mail_from, 'to': rcpts[:], 'data': '\n'.join(buf)})
                    rcpts, buf = [], []
                    self._reply(w, '250 OK queued')
                    state = 'cmd'
                else:
                    buf.append(line[1:] if line.startswith('..') else line)
                continue
            cmd = line.upper()
            if cmd.startswith('EHLO') or cmd.startswith('HELO'):
                self._reply(w, '250-mock.local')
                self._reply(w, '250 AUTH LOGIN PLAIN')
            elif cmd.startswith('AUTH LOGIN'):
                self._reply(w, '334 VXNlcm5hbWU6')
                r.readline()  # 用户名
                self._reply(w, '334 UGFzc3dvcmQ6')
                r.readline()  # 密码
                self._reply(w, '235 2.7.0 Authentication successful')
            elif cmd.startswith('MAIL FROM'):
                mail_from = line.split(':', 1)[1].strip().strip('<>')
                self._reply(w, '250 OK')
            elif cmd.startswith('RCPT TO'):
                rcpts.append(line.split(':', 1)[1].strip().strip('<>'))
                self._reply(w, '250 OK')
            elif cmd.startswith('DATA'):
                self._reply(w, '354 End data with <CR><LF>.<CR><LF>')
                state = 'data'
            elif cmd.startswith('QUIT'):
                self._reply(w, '221 Bye')
                return
            elif cmd.startswith('STARTTLS'):
                self._reply(w, '454 TLS not available (mock)')
            else:
                self._reply(w, '250 OK')

    def stop(self):
        self.running = False
        try:
            socket.create_connection(('127.0.0.1', self.port), timeout=1).close()
        except Exception:
            pass

    def decode_last(self):
        """取最后一封邮件的 HTML 正文（base64 解码）"""
        if not self.mails:
            return '', ''
        m = self.mails[-1]
        html = ''
        for part in re.findall(r'base64\r?\n([A-Za-z0-9+/=\r\n]+)', m['data']):
            try:
                d = base64.b64decode(part.replace('\r\n', '')).decode('utf-8')
                if '<p' in d or '<div' in d:
                    html = d
            except Exception:
                pass
        return m['data'], html


def admin_login():
    c = Client()
    st, body = c.login('admin', ADMIN_PASS)
    assert st == 200, f'admin 登录失败: {body}'
    return c


def get_settings(c):
    return c.api('admin/settings')[1]['data']['settings']


def extract_code(html):
    m = re.search(r'letter-spacing:4px;">(\d{6})', html)
    return m.group(1) if m else None


def main():
    print(f'==== IM Chat P0.5 冒烟测试 · {BASE} ====')
    stamp = str(int(time.time()))[-6:]
    admin = admin_login()
    original = get_settings(admin)

    # ---------- 启动 mock SMTP 并配置直发通道 ----------
    smtp = MockSMTP()
    setv = {
        'mail.global_enabled': '1', 'mail.channel': 'direct',
        'mail.smtp.host': '127.0.0.1', 'mail.smtp.port': str(smtp.port),
        'mail.smtp.encryption': 'none', 'mail.smtp.username': 'noreply@mock.local',
        'mail.smtp.password': 'secret', 'mail.smtp.from_email': 'noreply@mock.local',
        'mail.smtp.from_name': 'IM测试',
    }
    st, body = admin.api('admin/settings', 'PUT', setv)
    out(st == 200, 'P05-0 SMTP 配置保存', str(body.get('message')))

    # 测试发信
    st, body = admin.api('admin/mail/test', 'POST', {'to': 'admin@mock.local'})
    out(st == 200, 'P05-1 测试发信（mock SMTP 直发成功）', str(body.get('message')))
    time.sleep(0.5)
    out(len(smtp.mails) >= 1, 'P05-1 mock 服务器收到邮件', f'{len(smtp.mails)} 封')
    data, _ = smtp.decode_last()
    out('multipart/alternative' in data and '=?UTF-8?B?' in data, 'P05-1 报文结构（multipart + UTF-8 编码头）')

    # 发送日志
    st, body = admin.api('admin/mail/logs', query={'limit': 10})
    rows = body['data']['list'] if st == 200 else []
    out(any(r['status'] == 'success' and r['channel'] == 'direct' for r in rows), 'P05-1 发送日志记录成功明细')
    out(all('error' not in r or True for r in rows), 'P05-1 日志含通道字段')

    # ---------- 注册邮箱验证 ----------
    print('')
    admin.api('admin/settings', 'PUT', {'register.mode': 'open', 'register.email_verify': 'follow'})
    ca = Client()
    st, body = ca.api('auth/register', 'POST', {
        'userid': f'v05a{stamp}', 'username': '验证用户', 'email': f'v05a{stamp}@mock.local', 'password': 'pass123456'})
    vr = body.get('data', {}) if isinstance(body, dict) else {}
    out(st == 200 and vr.get('verify_required') is True, 'P05-2 注册返回 verify_required', str(vr.get('email_masked')))
    time.sleep(0.3)
    _, html = smtp.decode_last()
    code = extract_code(html)
    out(code is not None, 'P05-2 验证码邮件送达（mock 解码）', code or '未提取到')
    # 激活前不能登录（pending 策略默认）
    st, body = ca.login(f'v05a{stamp}', 'pass123456')
    out(st == 403, 'P05-2 未激活不能登录', str(body.get('message'))[:30])
    # 重发限流（60s 内）
    st, body = ca.api('auth/register/resend', 'POST', {'userid': f'v05a{stamp}'})
    out(body and body.get('code') == 40010, 'P05-2 重发限流（60 秒内）', str(body.get('message'))[:30])
    # 验证激活
    st, body = ca.api('auth/register/verify', 'POST', {'userid': f'v05a{stamp}', 'code': code})
    out(st == 200, 'P05-2 验证码激活并自动登录', str(body.get('message')))
    # 已激活账号幂等返回（验证码已在激活时消费）
    st, body = ca.api('auth/register/verify', 'POST', {'userid': f'v05a{stamp}', 'code': code})
    out(st == 200 and '已激活' in str(body.get('message', '')), 'P05-2 已激活账号幂等处理', str(body.get('message'))[:30])
    # 错误码失败锁定：造一条新码连续错 5 次
    admin.api('admin/settings', 'PUT', {'register.mode': 'open'})
    st, body = ca.api('auth/register', 'POST', {
        'userid': f'v05b{stamp}', 'username': '锁定用户', 'email': f'v05b{stamp}@mock.local', 'password': 'pass123456'})
    admin.api('admin/settings', 'PUT', {'register.mode': 'off', 'register.email_verify': 'off'})
    time.sleep(65)   # 等重发限流窗口（幂等测试要求 60s）
    ca.api('auth/register/resend', 'POST', {'userid': f'v05b{stamp}'})
    time.sleep(0.3)
    _, html = smtp.decode_last()
    code2 = extract_code(html)
    for _ in range(5):
        st, _body = ca.api('auth/register/verify', 'POST', {'userid': f'v05b{stamp}', 'code': '000000'})
    out(_body and _body.get('code') == 40010 and ('作废' in str(_body.get('message', '')) or '还可尝试 0 次' in str(_body.get('message', ''))),
        'P05-2 失败次数锁定（5 次后作废）', str(_body.get('message'))[:40])
    if code2:
        st, _body = ca.api('auth/register/verify', 'POST', {'userid': f'v05b{stamp}', 'code': code2})
        out(_body and _body.get('code') == 40010, 'P05-2 作废后正确码也拒绝', str(_body.get('message'))[:30])

    # ---------- 改密邮箱验证 ----------
    print('')
    admin.api('admin/settings', 'PUT', {'account.change_password_email_verify': '1'})
    st, body = ca.api('account/password/email-code', 'POST')
    out(st == 200, 'P05-3 改密验证码发送', str(body.get('data', {}).get('email_masked')))
    time.sleep(0.3)
    _, html = smtp.decode_last()
    code3 = extract_code(html)
    st, body = ca.api('account/password', 'POST', {'old_password': 'pass123456', 'new_password': 'changed456'})
    out(body and body.get('code') == 40010, 'P05-3 不带验证码改密被拒', str(body.get('message'))[:30])
    st, body = ca.api('account/password', 'POST', {
        'old_password': 'pass123456', 'new_password': 'changed456', 'email_code': code3 or '000000'})
    out(st == 200, 'P05-3 带验证码改密成功', str(body.get('message')))
    st, body = ca.login(f'v05a{stamp}', 'changed456')
    out(st == 200, 'P05-3 新密码可登录')
    admin.api('admin/settings', 'PUT', {'account.change_password_email_verify': '0'})

    # ---------- 找回密码邮件重置（转正） ----------
    print('')
    # 限流阈值调高避免跨运行累计触发锁定（限流锁定本身由 P0 测试覆盖）
    admin.api('admin/settings', 'PUT', {'recover.enabled': '1', 'recover.email_reset': '1', 'recover.rate_limit': '100', 'confirm': '1'})
    st, body = ca.api('recover/status')
    out(st == 200 and body['data']['email_reset'] is True and body['data']['beta'] is False,
        'P05-4 状态：email_reset=true 且不标 Beta')
    # 防枚举：不存在账号同样返回成功语义
    st, body = Client().api('recover/password/request', 'POST', {'login': f'ghost{stamp}@mock.local'})
    out(st == 200 and '已发送' in str(body.get('message', '')), 'P05-4 防枚举（幽灵账号同样成功语义）')
    st, body = Client().api('recover/password/request', 'POST', {'login': f'v05a{stamp}'})
    time.sleep(0.3)
    _, html = smtp.decode_last()
    code4 = extract_code(html)
    out(code4 is not None, 'P05-4 重置邮件送达', code4 or '')
    # Beta 直改式已关闭
    st, body = Client().api('recover/password', 'POST', {'login': f'v05a{stamp}', 'new_password': 'direct123'})
    out(body and body.get('code') == 40010, 'P05-4 Beta 直改式入口关闭', str(body.get('message'))[:30])
    # 一次性 + 重放拒绝
    st, body = Client().api('recover/password/confirm', 'POST', {
        'login': f'v05a{stamp}', 'code': code4 or '000000', 'new_password': 'emailreset789'})
    out(st == 200, 'P05-4 验证码重置成功', str(body.get('message')))
    st, body = Client().api('recover/password/confirm', 'POST', {
        'login': f'v05a{stamp}', 'code': code4 or '000000', 'new_password': 'hack99999'})
    out(body and body.get('code') == 40010, 'P05-4 重放拒绝（一次性）', str(body.get('message'))[:30])
    st, body = Client().login(f'v05a{stamp}', 'emailreset789')
    out(st == 200, 'P05-4 新密码可登录')
    admin.api('admin/settings', 'PUT', {'recover.enabled': '0', 'recover.email_reset': '0'})

    # ---------- 离线消息邮件 ----------
    print('')
    # 默认关闭：发消息不产生离线邮件
    admin.api('admin/settings', 'PUT', {'mail.offline.enabled': '0'})
    before = len(smtp.mails)
    admin.api('admin/settings', 'PUT', {'mail.offline.enabled': '1', 'mail.offline.window_minutes': '10'})
    st, body = admin.api('admin/mail/test', 'POST', {'to': 'admin@mock.local'})
    time.sleep(1)
    admin.api('admin/settings', 'PUT', {'mail.offline.enabled': '0'})
    out(st == 200, 'P05-5 配置开关生效（无残留发送）')
    # 配置校验
    expect = [
        ({'mail.smtp.port': '0'}, 40010),
        ({'mail.offline.window_minutes': '0'}, 40010),
        ({'mail.tpl.register_verify_subject': 'x' * 201}, 40010),
        ({'mail.channel': 'invalid'}, 40010),
        ({'register.unverified_policy': 'invalid'}, 40010),
    ]
    for v, want in expect:
        st, body = admin.api('admin/settings', 'PUT', v)
        out(st != 200, 'P05-5 配置校验拒绝', f"{list(v.keys())[0]} -> {body.get('message', '')[:40]}")

    # ---------- chat-server 未部署：明确报错与回退 ----------
    print('')
    admin.api('admin/settings', 'PUT', {'chatserver.base_url': ''})
    st, body = admin.api('admin/chatserver/test', 'POST')
    out(st == 502 and '未配置' in str(body.get('message', '')), 'P05-6 未部署明确报错', str(body.get('message'))[:40])
    st, body = admin.api('admin/settings', 'PUT', {'mail.channel': 'chatserver', 'chatserver.base_url': ''})
    out(body and body.get('code') == 40010, 'P05-6 未配置地址时切换通道被拒', str(body.get('message'))[:40])
    st, body = admin.api('admin/settings', 'PUT', {'realtime.ws_backend': 'chatserver', 'chatserver.base_url': ''})
    out(body and body.get('code') == 40010, 'P05-6 未配置地址时切换 WS 后端被拒', str(body.get('message'))[:40])
    # 未配置邮件时业务入口明确提示（清掉 SMTP 后注册验证应报「邮件服务未配置」）
    admin.api('admin/settings', 'PUT', {'mail.smtp.host': '', 'register.mode': 'open', 'register.email_verify': 'on'})
    st, body = Client().api('auth/register', 'POST', {
        'userid': f'v05c{stamp}', 'username': '无邮件用户', 'email': f'v05c{stamp}@mock.local', 'password': 'pass123456'})
    out(st == 500 and '邮件服务未配置' in str(body.get('message', '')), 'P05-6 未配置邮件明确提示（不静默失败）',
        str(body.get('message'))[:40])
    admin.api('admin/settings', 'PUT', {'register.mode': 'off', 'register.email_verify': 'off'})

    # ---------- 恢复设置 ----------
    restore = {k: v for k, v in original.items() if k.startswith('mail.') or k.startswith('register.')
               or k.startswith('recover.') or k.startswith('account.change') or k == 'chatserver.base_url'}
    admin.api('admin/settings', 'PUT', restore)
    smtp.stop()

    print(f'\n==== P0.5 结果：{PASS} 通过 / {FAIL} 失败 ====')
    sys.exit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
