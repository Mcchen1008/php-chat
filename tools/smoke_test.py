#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
IM Chat API 冒烟测试（自检工具）。

覆盖：安装向导四步接口 → 登录/会话 → 管理员（创建/编辑/封禁/解封）→
     userid/username 分离（登录ID唯一、展示名可重复）→
     好友（搜索/邀请/接受/拒绝/重复请求）→ 单聊（发送/拉取/增量/已读/非好友拦截/封禁拦截）
     → 安全项（未登录 401、SQL 注入拦截）。

用法：
    python3 tools/smoke_test.py            # 全新环境（无 install.lock）下运行
    BASE=http://127.0.0.1:8080 python3 tools/smoke_test.py

注意：测试会真实执行安装（建库建表、写入 config.php / install.lock）。
     如需重跑，先删除 config.php 与 install.lock 并清空数据库。
"""
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request
import http.cookiejar

BASE = os.environ.get('BASE', 'http://127.0.0.1:8080')
DB = {
    'host': '127.0.0.1', 'port': 3306, 'database': 'phpchat',
    'username': 'phpchat', 'password': 'Phpchat#2026', 'create_db': True,
}
ADMIN = {'userid': 'admin', 'username': '管理员', 'email': 'admin@imchat.local', 'password': 'admin123'}
ALICE = {'userid': 'alice', 'username': '爱丽丝', 'email': 'alice@imchat.local', 'password': 'alice123'}
BOB = {'userid': 'bob', 'username': '小鲍', 'email': 'bob@imchat.local', 'password': 'bob123456'}

PASS, FAIL = 0, 0


def out(ok, name, detail=''):
    global PASS, FAIL
    mark = 'PASS' if ok else 'FAIL'
    if ok:
        PASS += 1
    else:
        FAIL += 1
    print(f'[{mark}] {name}' + (f'  -> {detail}' if detail else ''))


class Client:
    """带 Cookie 会话的 HTTP 客户端（模拟一个浏览器）"""

    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def req(self, path, method='GET', body=None, raw=False):
        data = json.dumps(body).encode() if body is not None else None
        r = urllib.request.Request(BASE + path, data=data, method=method)
        if data:
            r.add_header('Content-Type', 'application/json')
        resp = self.opener.open(r, timeout=15)
        text = resp.read().decode('utf-8')
        return text if raw else json.loads(text)

    def api(self, route, method='GET', body=None, query=None):
        qs = urllib.parse.urlencode(dict(query or {}, route=route))
        return self.req('/api.php?' + qs, method=method, body=body)

    def login(self, login_name, password):
        return self.api('auth/login', 'POST', {'login': login_name, 'password': password})


def expect(name, fn, want_status=None, want_code=None, contains=None):
    """断言辅助：捕获 HTTPError（urllib 把 4xx/5xx 当异常）"""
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
        ok = False
        detail = f"code={body.get('code')} 期望 {want_code} msg={body.get('message')}"
    if contains is not None:
        text = json.dumps(body, ensure_ascii=False)
        if contains not in text:
            ok, detail = False, f'未包含「{contains}」'
    out(ok, name, detail)
    return body


def main():
    print(f'==== IM Chat 冒烟测试 · {BASE} ====')
    c_admin, c_alice, c_bob, c_anon = Client(), Client(), Client(), Client()

    # ---------- 0. 未安装状态 ----------
    try:
        r = urllib.request.Request(BASE + '/api.php?route=auth/me')
        urllib.request.urlopen(r, timeout=10)
        out(False, '未安装时 API 应返回 503')
    except urllib.error.HTTPError as e:
        body = json.loads(e.read().decode())
        out(e.code == 503 and body.get('code') == 50300, '未安装时 API 返回 503/50300',
            f"code={body.get('code')}")
    body = c_admin.req('/install.php?action=check_env')
    out(body.get('code') == 0 and body['data']['all_ok'], '安装向导环境检查',
        str(body.get('data', {}).get('env'))[:80] if body.get('code') != 0 else '')

    # ---------- 1. 安装向导四步 ----------
    body = c_admin.req('/install.php?action=test_db', 'POST', DB)
    out(body.get('code') == 0, '安装步骤2：数据库连接测试', body.get('message', ''))

    body = c_admin.req('/install.php?action=migrate', 'POST')
    steps_ok = body.get('code') == 0 and all(s['ok'] for s in body['data']['steps'])
    out(steps_ok, '安装步骤3：自动建表 + 写入 config.php',
        '; '.join(s['name'] for s in body.get('data', {}).get('steps', [])))

    body = c_admin.req('/install.php?action=create_admin', 'POST', ADMIN)
    out(body.get('code') == 0 and body['data']['user']['role'] == 'admin',
        '安装步骤4：创建管理员 + 生成 install.lock', body.get('message', ''))

    expect('已安装后安装接口被拒绝（install.lock 生效）',
           lambda: c_admin.req('/install.php?action=test_db', 'POST', DB),
           want_status=403, want_code=40300)

    # ---------- 2. 认证 ----------
    expect('未登录访问 me 应 401/40100', lambda: c_anon.api('auth/me'),
           want_status=401, want_code=40100)
    expect('错误密码登录应 401/40110',
           lambda: c_admin.api('auth/login', 'POST', {'login': ADMIN['userid'], 'password': 'wrong'}),
           want_status=401, want_code=40110)
    expect("SQL 注入登录应被拦截（401 而非 200）",
           lambda: c_anon.api('auth/login', 'POST', {"login": "' OR '1'='1", 'password': 'x'}),
           want_status=401, want_code=40110)
    body = c_admin.login(ADMIN['userid'], ADMIN['password'])
    out(body.get('code') == 0 and body['data']['user']['role'] == 'admin', '管理员登录（userid）',
        body.get('message', ''))
    body = c_admin.api('auth/me')
    admin_id = body['data']['user']['id'] if body.get('code') == 0 else 0
    out(body.get('code') == 0 and body['data']['user']['userid'] == 'admin',
        'auth/me 获取当前用户（返回 userid）', f'uid={admin_id}')

    # ---------- 3. 管理员：创建用户（userid 唯一 / username 可重复） ----------
    body = c_admin.api('admin/users', 'POST', ALICE)
    alice_id = body['data']['user']['id'] if body.get('code') == 0 else None
    out(body.get('code') == 0 and body['data']['user']['userid'] == 'alice', '管理员创建用户 alice（登录ID+展示名）', body.get('message', ''))
    body = c_admin.api('admin/users', 'POST', BOB)
    bob_id = body['data']['user']['id'] if body.get('code') == 0 else None
    out(body.get('code') == 0, '管理员创建用户 bob', body.get('message', ''))
    expect('重复用户ID（登录ID）应 409',
           lambda: c_admin.api('admin/users', 'POST', {**ALICE, 'userid': 'bob', 'email': 'dup@imchat.local'}),
           want_status=409, want_code=40900)
    expect('重复邮箱应 409',
           lambda: c_admin.api('admin/users', 'POST', {**ALICE, 'userid': 'alice_dup'}),
           want_status=409, want_code=40900)
    body = c_admin.api('admin/users', 'POST', {**ALICE, 'userid': 'alice2', 'email': 'alice2@imchat.local'})
    out(body.get('code') == 0, '重复展示名（username）允许创建（用户名可重复）', body.get('message', ''))
    expect('非法用户ID格式应 400（含中文）',
           lambda: c_admin.api('admin/users', 'POST', {**ALICE, 'userid': 'bad id!', 'email': 'bad@imchat.local'}),
           want_status=400, want_code=40010)
    expect('alice 登录（userid）',
           lambda: c_alice.login(ALICE['userid'], ALICE['password']),
           want_status=200)
    expect('alice 邮箱登录也应成功',
           lambda: c_alice.api('auth/login', 'POST', {'login': ALICE['email'], 'password': ALICE['password']}),
           want_status=200)
    expect('展示名（username）不参与登录应 401',
           lambda: c_alice.api('auth/login', 'POST', {'login': ALICE['username'], 'password': ALICE['password']}),
           want_status=401, want_code=40110)
    expect('alice 访问 admin 接口应 403/40300',
           lambda: c_alice.api('admin/users'),
           want_status=403, want_code=40300)
    body = c_admin.api('admin/stats')
    out(body.get('code') == 0 and body['data']['stats']['total'] == 4, '管理员统计（admin/alice/bob/alice2）',
        str(body.get('data', {}).get('stats')))

    # ---------- 4. 好友系统 ----------
    body = c_alice.api('users/search', query={'q': 'bob'})
    rows = body['data']['list'] if body.get('code') == 0 else []
    out(body.get('code') == 0 and len(rows) == 1 and rows[0]['relation'] == 'none' and rows[0]['userid'] == 'bob',
        'alice 搜索用户 bob（按登录ID）', str(rows)[:60])
    body = c_alice.api('users/search', query={'q': '小鲍'})
    rows = body['data']['list'] if body.get('code') == 0 else []
    out(body.get('code') == 0 and any(r['userid'] == 'bob' for r in rows),
        'alice 按展示名也能搜到 bob', str(rows)[:60])
    body = c_alice.api('friends/requests', 'POST', {'user_id': bob_id})
    req_id = body['data']['request_id'] if body.get('code') == 0 else None
    out(body.get('code') == 0 and body['data']['status'] == 'pending', 'alice → bob 发送好友邀请',
        body.get('message', ''))
    expect('重复发送邀请应 409/40920', lambda: c_alice.api('friends/requests', 'POST', {'user_id': bob_id}),
           want_status=409, want_code=40920)
    body = c_bob.login(BOB['userid'], BOB['password'])
    out(body.get('code') == 0, 'bob 登录', '')
    body = c_bob.api('friends/requests/incoming')
    incoming = body['data']['list'] if body.get('code') == 0 else []
    out(len(incoming) == 1 and incoming[0]['user_id'] == alice_id, 'bob 查看新朋友（收到的邀请）',
        str(incoming)[:60])
    body = c_bob.api(f'friends/requests/{req_id}/accept', 'POST')
    out(body.get('code') == 0, 'bob 接受邀请', body.get('message', ''))
    body = c_alice.api('friends')
    out(body.get('code') == 0 and any(str(f['id']) == str(bob_id) for f in body['data']['list']),
        'alice 好友列表包含 bob', '')
    body = c_alice.api('users/search', query={'q': 'bob'})
    rel = body['data']['list'][0]['relation'] if body['data']['list'] else '?'
    out(rel == 'friends', '搜索结果关系变为 friends', f'relation={rel}')

    # ---------- 5. 单聊 ----------
    body = c_alice.api('messages', 'POST', {'peer_id': bob_id, 'content': '你好，bob！', 'client_msg_id': 'smoke-001'})
    out(body.get('code') == 0, 'alice 发送消息', body.get('message', ''))
    expect('同一 client_msg_id 重发应幂等返回同一消息',
           lambda: c_alice.api('messages', 'POST', {'peer_id': bob_id, 'content': '你好，bob！', 'client_msg_id': 'smoke-001'}),
           want_status=200)
    body = c_alice.api('messages', 'POST', {'peer_id': bob_id, 'content': '第二条'})
    msg2_id = body['data']['message']['id'] if body.get('code') == 0 else 0
    first_id = msg2_id - 1
    body = c_alice.api('messages', query={'peer_id': bob_id})
    out(body.get('code') == 0 and len(body['data']['messages']) == 2,
        'alice 拉取历史消息', f"count={len(body.get('data', {}).get('messages', []))}")
    body = c_alice.api('messages', query={'peer_id': bob_id, 'after_id': first_id})
    out(body.get('code') == 0 and len(body['data']['messages']) == 1 and body['data']['latest_id'] == msg2_id,
        '增量拉取（after_id 游标）', f"latest={body.get('data', {}).get('latest_id')}")
    body = c_bob.api('conversations')
    convs = body['data']['list'] if body.get('code') == 0 else []
    unread_ok = any(str(c['id']) == str(alice_id) and int(c['unread']) == 2 for c in convs)
    out(unread_ok, 'bob 会话列表显示未读数 2', str(convs)[:80])
    body = c_bob.api('messages/read', 'POST', {'peer_id': alice_id})
    out(body.get('code') == 0 and body['data']['updated'] == 2, 'bob 标记已读（is_read 生效）',
        str(body.get('data', {}).get('updated')))
    body = c_bob.api('conversations')
    convs = body['data']['list'] if body.get('code') == 0 else []
    out(all(int(c['unread']) == 0 for c in convs), '已读后未读清零', '')
    expect('非好友发消息应 409/40930（admin → alice）',
           lambda: c_admin.api('messages', 'POST', {'peer_id': alice_id, 'content': 'hi'}),
           want_status=409, want_code=40930)
    expect('非好友拉消息应 409/40930',
           lambda: c_admin.api('messages', query={'peer_id': alice_id}),
           want_status=409, want_code=40930)
    expect('消息内容为空应 400/40010',
           lambda: c_alice.api('messages', 'POST', {'peer_id': bob_id, 'content': ''}),
           want_status=400, want_code=40010)

    # ---------- 6. 封禁体系 ----------
    body = c_admin.api(f'admin/users/{bob_id}/ban', 'POST')
    out(body.get('code') == 0 and body['data']['user']['is_banned'] == 1, '管理员封禁 bob',
        body.get('message', ''))
    expect('封禁用户的存量会话立即失效（me 403/40310）', lambda: c_bob.api('auth/me'),
           want_status=403, want_code=40310)
    expect('封禁用户不能重新登录', lambda: c_bob.login(BOB['userid'], BOB['password']),
           want_status=403, want_code=40310)
    expect('给封禁用户发消息应 403/40320',
           lambda: c_alice.api('messages', 'POST', {'peer_id': bob_id, 'content': 'x'}),
           want_status=403, want_code=40320)
    body = c_admin.api(f'admin/users/{bob_id}/unban', 'POST')
    out(body.get('code') == 0, '管理员解封 bob', body.get('message', ''))
    body = c_bob.login(BOB['userid'], BOB['password'])
    out(body.get('code') == 0, '解封后可重新登录', '')
    expect('不能封禁自己', lambda: c_admin.api(f'admin/users/{admin_id}/ban', 'POST'),
           want_status=400, want_code=40010)
    body = c_bob.api('auth/logout', 'POST')
    out(body.get('code') == 0, '退出登录', '')
    expect('退出后访问应 401', lambda: c_bob.api('auth/me'), want_status=401, want_code=40100)

    # ---------- 7. 编辑用户（点击用户修改：PUT admin/users/{id}） ----------
    expect('编辑用户改登录ID/展示名/重置密码应 200',
           lambda: c_admin.api(f'admin/users/{bob_id}', 'PUT',
                               {'userid': 'bobby', 'username': '鲍勃老师', 'password': 'newpass66'}),
           want_status=200)
    expect('旧密码登录应 401（密码已重置）',
           lambda: c_bob.api('auth/login', 'POST', {'login': 'bobby', 'password': BOB['password']}),
           want_status=401, want_code=40110)
    expect('新登录ID + 新密码登录应 200',
           lambda: c_bob.api('auth/login', 'POST', {'login': 'bobby', 'password': 'newpass66'}),
           want_status=200)
    expect('改登录ID为已存在的 admin 应 409',
           lambda: c_admin.api(f'admin/users/{bob_id}', 'PUT', {'userid': 'admin'}),
           want_status=409, want_code=40900)
    expect('改展示名为重复的“爱丽丝”应允许（username 可重复）',
           lambda: c_admin.api(f'admin/users/{bob_id}', 'PUT', {'username': '爱丽丝'}),
           want_status=200)
    expect('不能修改自己的角色应 400（防止唯一管理员自锁）',
           lambda: c_admin.api(f'admin/users/{admin_id}', 'PUT', {'role': 'user'}),
           want_status=400, want_code=40010)
    expect('提升 bob 为管理员应 200（编辑角色）',
           lambda: c_admin.api(f'admin/users/{bob_id}', 'PUT', {'role': 'admin'}),
           want_status=200)
    expect('两名管理员时把 bob 降回普通用户应 200',
           lambda: c_admin.api(f'admin/users/{bob_id}', 'PUT', {'role': 'user'}),
           want_status=200)
    expect('空编辑体应 400',
           lambda: c_admin.api(f'admin/users/{bob_id}', 'PUT', {}),
           want_status=400, want_code=40010)
    body = c_admin.api('admin/users', query={'q': 'bobby'})
    rows = body['data']['list'] if body.get('code') == 0 else []
    out(len(rows) == 1 and rows[0]['username'] == '爱丽丝' and rows[0]['userid'] == 'bobby',
        '编辑后按新登录ID可搜到且字段正确', str(rows)[:80])

    # ---------- 汇总 ----------
    print(f'\n==== 结果：{PASS} 通过 / {FAIL} 失败 ====')
    sys.exit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
