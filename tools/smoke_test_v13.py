#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
IM Chat v1.3 新特性冒烟测试（在已安装的环境上运行）。

覆盖：伪静态 /api/xxx 分发 → 红点角标 badges → 好友会话设置（置顶/免打扰/拉黑）
     → 个人资料与明信片（bio / users/profile / users/postcard）
     → 群聊明信片与群简介 → 群会话设置（groups/member_settings）
     → 管理员消息审核（列表 / 软删除 / 恢复 / 聊天侧隐藏验证）
     → 伪静态开关（admin/settings rewrite_enabled）→ 封禁登录提示。

用法：BASE=http://127.0.0.1:8090 ADMIN_PASS=admin123 python3 tools/smoke_test_v13.py
依赖环境：已完成安装（install.lock 存在），管理员账号存在。
"""
import json
import os
import sys
import urllib.error
import urllib.request
import http.cookiejar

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
    """带 Cookie 会话的 HTTP 客户端（模拟一个浏览器）"""

    def __init__(self):
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))

    def req(self, path, method='GET', body=None):
        """返回 (http_status, json_dict)；非 JSON 响应 json_dict=None"""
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


class NoRedirectClient:
    """不跟随重定向的裸请求（验证 302 用）"""

    def __init__(self):
        class _NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args, **kwargs):
                return None
        self.opener = urllib.request.build_opener(_NoRedirect)

    def get(self, path):
        try:
            resp = self.opener.open(urllib.request.Request(BASE + path), timeout=10)
            return resp.status
        except urllib.error.HTTPError as e:
            return e.code
        except Exception:
            return -1


admin = Client()
alice = Client()
bob = Client()
st, r = {}, {}

# ---------- 1. 伪静态 API 分发 + 登录 ----------
st['admin'], r['admin'] = admin.req('/api/auth/login', 'POST', {'login': 'admin', 'password': ADMIN_PASS})
out(st['admin'] == 200 and r['admin']['code'] == 0, '管理员登录（/api/auth/login 伪静态分发）',
    f"http={st['admin']} msg={r['admin'].get('message')}")

st['t'], r['t'] = admin.req('/api/auth/me')
out(st['t'] == 200 and r['t']['code'] == 0, '会话有效 /api/auth/me', f"user={r['t']['data']['user']['userid']}")

# 旧参数形式同样可用
st['t'], r['t'] = admin.req('/api.php?route=auth/me')
out(st['t'] == 200 and r['t']['code'] == 0, '旧参数形式 api.php?route=auth/me 兼容', f"http={st['t']}")

# ---------- 2. 创建两个普通用户 ----------
for who in (alice, bob):
    pass  # 占位，实际创建在下方循环
USERS = [
    {'userid': 'alice13', 'username': '爱丽丝', 'email': 'alice13@test.local', 'password': 'alice123'},
    {'userid': 'bob13', 'username': '小鲍', 'email': 'bob13@test.local', 'password': 'bob123456'},
]
ids = {}
for u in USERS:
    st['t'], r['t'] = admin.req('/api/admin/users', 'POST', u)
    ok = st['t'] == 200 and r['t']['code'] == 0
    if ok:
        ids[u['userid']] = r['t']['data']['user']['id']
    else:
        # 已存在（重复运行）→ 通过用户列表找回
        st['t'], r['t'] = admin.req('/api/admin/users?q=' + u['userid'])
        for row in (r['t']['data']['list'] if r['t']['code'] == 0 else []):
            if row['userid'] == u['userid']:
                ids[u['userid']] = row['id']
                ok = True
    out(ok, f"创建/获取用户 {u['userid']}", f"id={ids.get(u['userid'])}")

A_ID, B_ID = ids.get('alice13'), ids.get('bob13')
assert A_ID and B_ID, '用户创建失败，无法继续'

st['t'], r['t'] = alice.req('/api/auth/login', 'POST', {'login': 'alice13', 'password': 'alice123'})
out(st['t'] == 200 and r['t']['code'] == 0, 'alice 登录', r['t'].get('message'))
st['t'], r['t'] = bob.req('/api/auth/login', 'POST', {'login': 'bob13', 'password': 'bob123456'})
out(st['t'] == 200 and r['t']['code'] == 0, 'bob 登录', r['t'].get('message'))

# ---------- 3. 好友：alice 邀请 bob，bob 接受（幂等：已是好友则跳过） ----------
st['t'], r['t'] = alice.req('/api/friends')
already_friends = any(f['id'] == B_ID for f in (r['t']['data']['list'] if r['t'] and r['t']['code'] == 0 else []))

if not already_friends:
    st['t'], r['t'] = alice.req('/api/friends/requests', 'POST', {'user_id': B_ID})
    out(st['t'] == 200 and r['t']['code'] == 0, 'alice 发送好友邀请', r['t'].get('message'))

    st['t'], r['t'] = bob.req('/api/friends/requests/incoming')
    req_id = None
    if r['t'] and r['t']['code'] == 0:
        for row in r['t']['data']['list']:
            if row['user_id'] == A_ID:
                req_id = row['id']
    out(req_id is not None, 'bob 收到邀请（incoming）', f'req_id={req_id}')

    st['t'], r['t'] = bob.req(f'/api/friends/requests/{req_id}/accept', 'POST')
    out(st['t'] == 200 and r['t']['code'] == 0, 'bob 接受邀请', r['t'].get('message'))
else:
    out(True, 'alice 发送好友邀请（已是好友，幂等跳过）', '')
    out(True, 'bob 收到邀请（幂等跳过）', '')
    out(True, 'bob 接受邀请（幂等跳过）', '')

# ---------- 4. 单聊消息 + 红点角标 ----------
st['t'], r['t'] = alice.req('/api/messages', 'POST', {'peer_id': B_ID, 'content': '你好，bob！这条消息会触发红点'})
msg_id = r['t']['data']['message']['id'] if r['t'] and r['t']['code'] == 0 else None
out(st['t'] == 200 and r['t']['code'] == 0, 'alice 发送消息', f"msg_id={msg_id}")

st['t'], r['t'] = bob.req('/api/badges')
unread0 = r['t']['data']['unread'] if r['t'] and r['t']['code'] == 0 else -1
out(st['t'] == 200 and r['t']['code'] == 0 and unread0 >= 1, 'badges 红点角标（未读 ≥1）', f'unread={unread0}')

st['t'], r['t'] = bob.req('/api/messages/read', 'POST', {'peer_id': A_ID})
st['t'], r['t'] = bob.req('/api/badges')
unread1 = r['t']['data']['unread'] if r['t'] and r['t']['code'] == 0 else -1
out(unread1 == 0, '已读后红点清零', f'unread={unread1}')

# ---------- 5. 会话设置：置顶 / 免打扰 / 拉黑 ----------
st['t'], r['t'] = alice.req('/api/friends/settings', 'POST',
                            {'friend_id': B_ID, 'is_pinned': 1, 'is_muted': 1})
out(st['t'] == 200 and r['t']['code'] == 0 and r['t']['data']['is_pinned'] == 1,
    'alice 给 bob 会话 开启置顶+免打扰', str(r['t'].get('data')))

st['t'], r['t'] = alice.req('/api/conversations')
conv = None
if r['t'] and r['t']['code'] == 0:
    for c in r['t']['data']['list']:
        if c['type'] == 'friend' and c['id'] == B_ID:
            conv = c
out(conv is not None and conv['is_pinned'] == 1 and conv['is_muted'] == 1,
    '会话列表带置顶/免打扰字段', str({k: conv.get(k) for k in ('is_pinned', 'is_muted')} if conv else '无会话'))

st['t'], r['t'] = alice.req('/api/friends/settings', 'POST', {'friend_id': B_ID, 'is_blocked': 1})
out(st['t'] == 200 and r['t']['code'] == 0, 'alice 拉黑 bob', r['t'].get('message'))

st['t'], r['t'] = alice.req('/api/conversations')
blocked_entry = None
last_entry = None
if r['t'] and r['t']['code'] == 0:
    entries = [c for c in r['t']['data']['list'] if c['type'] == 'friend' and c['id'] == B_ID]
    blocked_entry = entries[0] if entries else None
    lst = r['t']['data']['list'] or []
    last_entry = lst[-1] if lst else None
# v1.3.1：拉黑会话保留在列表中（is_blocked=1、置底灰显），保证有解除拉黑的 UI 入口
ok_blocked = (blocked_entry is not None
              and int(blocked_entry.get('is_blocked') or 0) == 1
              and last_entry is not None
              and last_entry.get('type') == 'friend'
              and int(last_entry.get('id') or 0) == B_ID)
out(ok_blocked, '拉黑后会话置底灰显保留（is_blocked=1）', '')

st['t'], r['t'] = bob.req('/api/messages', 'POST', {'peer_id': A_ID, 'content': '被拉黑后应该发不出去'})
out(st['t'] == 403 and r['t']['code'] != 0, '被拉黑后对方发送消息被拒', f"msg={r['t'].get('message')}")

st['t'], r['t'] = alice.req('/api/friends/settings', 'POST', {'friend_id': B_ID, 'is_blocked': 0, 'is_muted': 0})
out(st['t'] == 200 and r['t']['code'] == 0, 'alice 解除拉黑与免打扰', '')

# ---------- 6. 个人资料 / 明信片 ----------
st['t'], r['t'] = alice.req('/api/users/profile', 'PUT', {'bio': '热爱编程与咖啡，明信片简介测试'})
out(st['t'] == 200 and r['t']['code'] == 0 and r['t']['data']['user']['bio'] == '热爱编程与咖啡，明信片简介测试',
    'alice 修改自己的简介（users/profile）', r['t'].get('message'))

st['t'], r['t'] = alice.req(f'/api/users/postcard?id={B_ID}')
card = r['t']['data'] if r['t'] and r['t']['code'] == 0 else {}
out(card.get('is_friend') == 1 and 'bio' in card.get('user', {}),
    '用户明信片（含好友关系与简介字段）', str({k: card.get(k) for k in ('is_friend', 'is_self')}))

# ---------- 7. 群聊：建群 / 群简介 / 群明信片 / 群会话设置（幂等：bob 已有同名群则复用） ----------
st['t'], r['t'] = bob.req('/api/groups')
gid = None
if r['t'] and r['t']['code'] == 0:
    for g in r['t']['data']['list']:
        if g['name'] == '测试群':
            gid = g['id']
            break
if gid is None:
    st['t'], r['t'] = bob.req('/api/groups', 'POST', {'name': '测试群', 'member_ids': [A_ID]})
    gid = r['t']['data']['group']['id'] if r['t'] and r['t']['code'] == 0 else None
out(st['t'] == 200 and gid is not None, 'bob 创建/复用群聊（含 alice）', f'group_id={gid}')
# 确保 alice 在群内（复用旧群时补加成员；INSERT IGNORE 幂等）
st['t'], r['t'] = bob.req(f'/api/groups/{gid}/members', 'POST', {'user_ids': [A_ID]})

st['t'], r['t'] = bob.req(f'/api/groups/{gid}', 'PUT', {'description': '这是群明信片的简介'})
out(st['t'] == 200 and r['t']['code'] == 0, '群主修改群简介', r['t'].get('message'))

st['t'], r['t'] = alice.req(f'/api/groups/postcard?id={gid}')
gcard = r['t']['data']['group'] if r['t'] and r['t']['code'] == 0 else {}
out(gcard.get('description') == '这是群明信片的简介' and gcard.get('is_member') == 1,
    '群明信片（简介 + 成员可见性）', str({k: gcard.get(k) for k in ('description', 'is_member', 'member_count')}))

st['t'], r['t'] = bob.req('/api/group_messages', 'POST', {'group_id': gid, 'content': '@爱丽丝 群里 @ 你了'})
out(st['t'] == 200 and r['t']['code'] == 0, '群消息发送（含 @提及文本）', r['t'].get('message'))

st['t'], r['t'] = alice.req('/api/groups/member_settings', 'POST', {'group_id': gid, 'is_pinned': 1})
out(st['t'] == 200 and r['t']['code'] == 0 and r['t']['data']['is_pinned'] == 1,
    'alice 群会话置顶（groups/member_settings）', str(r['t'].get('data')))

st['t'], r['t'] = alice.req('/api/groups/member_settings', 'GET', None)
# GET 需要 query 参数
st['t'], r['t'] = alice.req(f'/api/groups/member_settings?group_id={gid}')
out(st['t'] == 200 and r['t']['code'] == 0 and r['t']['data']['is_pinned'] == 1,
    'GET 读取群会话设置', str(r['t'].get('data')))

# ---------- 8. 管理员消息审核 ----------
st['t'], r['t'] = admin.req('/api/admin/messages?limit=50')
rows = r['t']['data']['list'] if r['t'] and r['t']['code'] == 0 else []
out(st['t'] == 200 and len(rows) >= 2, '消息审核列表（单聊+群聊合并）', f'rows={len(rows)}')

target = rows[0] if rows else None
deleted_ok = False
if target:
    st['t'], r['t'] = admin.req('/api/admin/messages/delete', 'POST',
                                {'scope': target['scope'], 'id': target['id']})
    deleted_ok = st['t'] == 200 and r['t']['code'] == 0
out(deleted_ok, f"审核软删除消息（{target['scope']} #{target['id']}）" if target else '无消息可删', r['t'].get('message') if target else '')

# 聊天侧验证：alice 与 bob 的单聊里不应再出现被删除内容
if target and target['scope'] == 'private':
    st['t'], r['t'] = alice.req(f'/api/messages?peer_id={B_ID}&limit=50')
    hidden_ok = all(m['id'] != target['id'] for m in r['t']['data']['messages']) if r['t'] and r['t']['code'] == 0 else False
    out(hidden_ok, '被删除消息聊天侧不再下发', '')

    st['t'], r['t'] = admin.req('/api/admin/messages/restore', 'POST',
                                {'scope': target['scope'], 'id': target['id']})
    out(st['t'] == 200 and r['t']['code'] == 0, '恢复被删除消息', r['t'].get('message'))

# ---------- 9. 伪静态开关 ----------
st['t'], r['t'] = admin.req('/api/admin/settings', 'PUT', {'rewrite_enabled': '0'})
out(st['t'] == 200 and r['t']['code'] == 0 and r['t']['data']['settings']['rewrite_enabled'] == '0',
    '关闭伪静态开关（admin/settings）', str(r['t']['data']['settings'].get('rewrite_enabled')))

st['t'], r['t'] = admin.req('/api/admin/settings', 'PUT', {'rewrite_enabled': '1'})
out(st['t'] == 200 and r['t']['code'] == 0 and r['t']['data']['settings']['rewrite_enabled'] == '1',
    '重新开启伪静态', '')

# 页面伪静态：/login 与未登录 /friends 重定向
st['t'], _ = alice.req('/login')
out(st['t'] == 200, '伪静态页面 /login 可访问', f'http={st["t"]}')

# 未登录访问 /friends 应 302（不跟随重定向的裸请求验证）
code = NoRedirectClient().get('/friends')
out(code == 302, '未登录访问 /friends 重定向登录页', f'http={code}')

st['t'], _ = alice.req('/chat/' + str(B_ID))
out(st['t'] == 200, '伪静态深链 /chat/{id} 可访问', f'http={st["t"]}')

# ---------- 10. 封禁：立即踢出 + 登录提示 ----------
st['t'], r['t'] = admin.req(f'/api/admin/users/{B_ID}/ban', 'POST')
out(st['t'] == 200 and r['t']['code'] == 0, '管理员封禁 bob', r['t'].get('message'))

st['t'], r['t'] = bob.req('/api/auth/me')
out(st['t'] == 403 and r['t']['code'] == 40310, '封禁后会话立即失效（40310）', f"msg={r['t'].get('message')}")

st['t'], r['t'] = bob.req('/api/auth/login', 'POST', {'login': 'bob13', 'password': 'bob123456'})
out(st['t'] == 403 and r['t']['code'] == 40310 and '封禁' in r['t'].get('message', ''),
    '被封禁账号登录提示「账号已封禁」', f"msg={r['t'].get('message')}")

st['t'], r['t'] = admin.req(f'/api/admin/users/{B_ID}/unban', 'POST')
out(st['t'] == 200 and r['t']['code'] == 0, '管理员解封 bob', r['t'].get('message'))

st['t'], r['t'] = bob.req('/api/auth/login', 'POST', {'login': 'bob13', 'password': 'bob123456'})
out(st['t'] == 200 and r['t']['code'] == 0, '解封后可重新登录', '')

print()
print(f'========== 结果：PASS {PASS} / FAIL {FAIL} ==========')
sys.exit(1 if FAIL else 0)
