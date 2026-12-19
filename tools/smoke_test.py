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
    'host': '127.0.0.1', 'port': 3306, 'database': 'imchat',
    'username': 'imchat', 'password': 'imchat_pass', 'create_db': True,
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

    def upload(self, route, filename, content, fields=None):
        """multipart 文件上传（multipart/form-data 手工构造）"""
        boundary = '----SmokeTestBoundary' + os.urandom(8).hex()
        parts = []
        for k, v in (fields or {}).items():
            parts.append(
                f'--{boundary}\r\nContent-Disposition: form-data; name="{k}"\r\n\r\n{v}\r\n'.encode()
            )
        parts.append(
            f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{filename}"\r\n'
            f'Content-Type: application/octet-stream\r\n\r\n'.encode() + content + b'\r\n'
        )
        parts.append(f'--{boundary}--\r\n'.encode())
        payload = b''.join(parts)
        r = urllib.request.Request(
            BASE + '/api.php?route=' + urllib.parse.quote(route),
            data=payload, method='POST'
        )
        r.add_header('Content-Type', f'multipart/form-data; boundary={boundary}')
        resp = self.opener.open(r, timeout=15)
        return json.loads(resp.read().decode('utf-8'))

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

    # ---------- 8. 群聊（v1.2） ----------
    print('\n---- v1.2 群聊 ----')
    body = c_alice.api('groups', 'POST', {'name': '测试群', 'member_ids': [bob_id]})
    group_id = body['data']['group']['id'] if body.get('code') == 0 else None
    out(body.get('code') == 0 and body['data']['group']['owner_id'] == alice_id,
        'alice 创建群聊（自动成为群主）', body.get('message', ''))
    expect('群名过短应 400', lambda: c_alice.api('groups', 'POST', {'name': ''}),
           want_status=400, want_code=40010)
    body = c_alice.api(f'groups/{group_id}')
    members = body['data']['members'] if body.get('code') == 0 else []
    out(body.get('code') == 0 and len(members) == 2 and body['data']['role'] == 'owner',
        '群详情：2 名成员，alice 为群主', str([m['userid'] for m in members]))
    body = c_bob.api(f'groups/{group_id}')
    out(body.get('code') == 0 and body['data']['role'] == 'member', 'bob 查看群详情（成员身份）', '')
    expect('非成员（admin）查看群详情应 403', lambda: c_admin.api(f'groups/{group_id}'),
           want_status=403, want_code=40300)

    body = c_alice.api('group_messages', 'POST', {'group_id': group_id, 'content': '欢迎加入测试群'})
    gmsg1 = body['data']['message']['id'] if body.get('code') == 0 else 0
    out(body.get('code') == 0 and body['data']['message']['sender_avatar'] is not None,
        'alice 发送群消息（带 sender_avatar 字段）', f'msg_id={gmsg1}')
    body = c_bob.api('conversations')
    convs = body['data']['list'] if body.get('code') == 0 else []
    gconv = [c for c in convs if c.get('type') == 'group' and str(c['id']) == str(group_id)]
    out(bool(gconv) and int(gconv[0]['unread']) == 1 and gconv[0]['username'] == '测试群',
        'bob 会话列表含群聊（type=group，未读 1）', str(gconv)[:100])
    body = c_bob.api('group_messages', 'POST', {'group_id': group_id, 'content': '大家好'})
    out(body.get('code') == 0, 'bob 发送群消息', '')
    body = c_alice.api('group_messages', query={'group_id': group_id})
    out(body.get('code') == 0 and len(body['data']['messages']) == 2, 'alice 拉取群消息历史',
        f"count={len(body.get('data', {}).get('messages', []))}")
    body = c_alice.api('group_messages', query={'group_id': group_id, 'after_id': gmsg1})
    out(body.get('code') == 0 and len(body['data']['messages']) == 1, '群消息增量拉取（after_id）', '')
    body = c_bob.api('conversations')
    convs = body['data']['list'] if body.get('code') == 0 else []
    gconv = [c for c in convs if c.get('type') == 'group' and str(c['id']) == str(group_id)]
    out(bool(gconv) and int(gconv[0]['unread']) == 0,
        '发送者自身的群消息自动已读（未读 0）', str(gconv)[:100])
    body = c_bob.api('group_messages/read', 'POST', {'group_id': group_id})
    out(body.get('code') == 0, 'bob 标记群消息已读（last_read_id 游标）', '')
    body = c_bob.api('conversations')
    convs = body['data']['list'] if body.get('code') == 0 else []
    gconv = [c for c in convs if c.get('type') == 'group' and str(c['id']) == str(group_id)]
    out(bool(gconv) and int(gconv[0]['unread']) == 0, '已读后群未读清零', '')
    expect('非成员发群消息应 403（admin 不在群内）',
           lambda: c_admin.api('group_messages', 'POST', {'group_id': group_id, 'content': 'x'}),
           want_status=403, want_code=40300)

    # 群设置（仅群主）
    expect('非群主改名应 403', lambda: c_bob.api(f'groups/{group_id}', 'PUT', {'name': 'bob 的群'}),
           want_status=403, want_code=40300)
    body = c_alice.api(f'groups/{group_id}', 'PUT', {'name': '新群名'})
    out(body.get('code') == 0 and body['data']['group']['name'] == '新群名', '群主修改群名称', '')

    # 群成员管理
    expect('非群主添加成员应 403', lambda: c_bob.api(f'groups/{group_id}/members', 'POST', {'user_ids': [admin_id]}),
           want_status=403, want_code=40300)
    body = c_alice.api(f'groups/{group_id}/members', 'POST', {'user_ids': [admin_id, admin_id]})
    out(body.get('code') == 0 and body['data']['added'] == 1, '群主添加成员（重复自动去重）',
        f"added={body.get('data', {}).get('added')}")
    body = c_admin.api(f'groups/{group_id}/leave', 'POST')
    out(body.get('code') == 0, '成员退出群聊', '')
    expect('群主不能退出（应 400）', lambda: c_alice.api(f'groups/{group_id}/leave', 'POST'),
           want_status=400, want_code=40010)
    body = c_alice.api(f'groups/{group_id}/members/{bob_id}', 'DELETE')
    out(body.get('code') == 0, '群主移除成员 bob', '')
    expect('被移除后 bob 拉群消息应 403', lambda: c_bob.api('group_messages', query={'group_id': group_id}),
           want_status=403, want_code=40300)

    # 群头像（普通群主可上传，上传接口 type=group 对登录用户开放）
    png = bytes.fromhex(
        '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
        '0000000d4944415478da63f8ffff3f030005fe02fea72d49f10000000049454e44ae426082'
    )
    body = c_alice.upload('upload/branding', 'g.png', png, {'type': 'group'})
    gavatar = body['data']['url'] if body.get('code') == 0 else ''
    out(body.get('code') == 0 and gavatar.startswith('uploads/'), '普通用户上传群头像', gavatar)
    body = c_alice.api(f'groups/{group_id}', 'PUT', {'avatar': gavatar})
    out(body.get('code') == 0 and body['data']['group']['avatar'] == gavatar, '群主设置群头像', '')

    # 管理员群聊管理
    body = c_admin.api('admin/groups')
    rows = body['data']['list'] if body.get('code') == 0 else []
    out(body.get('code') == 0 and any(str(r['id']) == str(group_id) for r in rows),
        '管理后台群聊列表包含测试群', str(len(rows)))
    body = c_admin.api(f'admin/groups/{group_id}', 'DELETE')
    out(body.get('code') == 0, '管理员解散群聊', '')
    expect('解散后群消息不可读应 403', lambda: c_alice.api('group_messages', query={'group_id': group_id}),
           want_status=403, want_code=40300)

    # ---------- 9. 系统设置（v1.2） ----------
    print('\n---- v1.2 系统设置 ----')
    body = c_anon.api('settings/public')
    out(body.get('code') == 0 and body['data']['settings']['site_name'] != '',
        '公开读取站点设置（无需登录）', str(body.get('data', {}).get('settings', ''))[:60])
    expect('非管理员读 admin/settings 应 403', lambda: c_alice.api('admin/settings'),
           want_status=403, want_code=40300)
    body = c_admin.api('admin/settings', 'PUT', {'site_name': '我的IM'})
    out(body.get('code') == 0 and body['data']['settings']['site_name'] == '我的IM',
        '管理员修改站点名称', '')
    body = c_admin.upload('upload/branding', 'logo.png', png, {'type': 'logo'})
    logo_url = body['data']['url'] if body.get('code') == 0 else ''
    out(body.get('code') == 0 and logo_url.startswith('uploads/'), '管理员上传站点 Logo', logo_url)
    expect('非图片内容被拦截（getimagesize 校验）',
           lambda: c_admin.upload('upload/branding', 'icon.ico', b'not-an-image', {'type': 'icon'}),
           want_status=400)
    expect('非管理员上传站点 Logo 应被拒绝',
           lambda: c_alice.upload('upload/branding', 'logo.png', png, {'type': 'logo'}),
           want_status=403)
    body = c_admin.api('admin/settings', 'PUT', {'site_logo': logo_url})
    out(body.get('code') == 0 and body['data']['settings']['site_logo'] == logo_url,
        '管理员设置站点 Logo', '')
    expect('空站点名称应 400',
           lambda: c_admin.api('admin/settings', 'PUT', {'site_name': ''}),
           want_status=400)
    body = c_anon.api('settings/public')
    s = body['data']['settings'] if body.get('code') == 0 else {}
    out(s.get('site_name') == '我的IM' and s.get('site_logo') == logo_url,
        '设置保存后公开接口实时生效', str(s)[:80])

    # ---------- 10. 气泡头像数据（v1.2：单聊消息带 sender_avatar） ----------
    print('\n---- v1.2 气泡头像字段 ----')
    body = c_alice.api('messages', query={'peer_id': bob_id})
    msgs = body['data']['messages'] if body.get('code') == 0 else []
    has_avatar = bool(msgs) and all('sender_avatar' in m and 'sender_name' in m for m in msgs)
    out(has_avatar, '单聊消息包含 sender_avatar/sender_name（气泡头像数据）', f"count={len(msgs)}")

    # ---------- 汇总 ----------
    print(f'\n==== 结果：{PASS} 通过 / {FAIL} 失败 ====')
    sys.exit(1 if FAIL else 0)


if __name__ == '__main__':
    main()
