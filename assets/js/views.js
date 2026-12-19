/* ============================================================
   PHP Chat — 视图：登录/注册、消息列表、聊天窗口（@提及 / 统一设置弹窗）
   ============================================================ */
'use strict';

window.VIEWS = window.VIEWS || {};

/* ---------- 认证视图 ---------- */
const VIEW_AUTH = {
  login(wrap, route) {
    const errBox = el('div', { class: 'auth-error' });
    if (state.bannedMsg) { errBox.textContent = state.bannedMsg; errBox.classList.add('show'); }
    if (new URLSearchParams(location.search).get('banned')) {
      errBox.textContent = '账号已被封禁，如有疑问请联系管理员';
      errBox.classList.add('show');
    }
    const account = el('input', { class: 'input', placeholder: '登录名（userid）或邮箱', autocomplete: 'username' });
    const password = el('input', { class: 'input', type: 'password', placeholder: '密码', autocomplete: 'current-password' });
    const btn = el('button', { class: 'btn btn-primary', style: 'width:100%;margin-top:6px;', text: '登 录' });
    btn.addEventListener('click', async () => {
      errBox.classList.remove('show');
      btn.disabled = true;
      try {
        const r = await api('auth/login', { data: { account: account.value.trim(), password: password.value } });
        state.me = r.user;
        state.bannedMsg = '';
        loadConversations().then(() => render());
        navigate('app/chats');
        startSync();
      } catch (e) {
        errBox.textContent = e.message;
        errBox.classList.add('show');
        btn.disabled = false;
      }
    });
    password.addEventListener('keydown', e => { if (e.key === 'Enter') btn.click(); });

    wrap.appendChild(el('div', { class: 'auth-wrap' },
      el('div', { class: 'auth-card' },
        el('div', { class: 'logo-line' },
          SITE.icon ? el('img', { src: SITE.icon, alt: '' }) : el('span', { class: 'logo-ph', text: '💬' }),
          el('div', {}, el('h1', { text: SITE.name }), el('div', { class: 'muted small', text: '登录以开始聊天' }))),
        errBox,
        el('div', { class: 'field' }, el('label', { text: '账号' }), account),
        el('div', { class: 'field' }, el('label', { text: '密码' }), password),
        btn,
        el('div', { class: 'auth-foot' },
          '还没有账号？', el('a', { href: pageUrl('register'), 'data-nav': '', 'data-nav-path': 'register', text: '注册新账号' })))));
  },

  register(wrap) {
    const errBox = el('div', { class: 'auth-error' });
    const f = {
      userid: el('input', { class: 'input', placeholder: '字母/数字/下划线/短横线，3-30 位，唯一' }),
      username: el('input', { class: 'input', placeholder: '其他人看到的名称，可以重复' }),
      email: el('input', { class: 'input', type: 'email', placeholder: 'user@example.com' }),
      password: el('input', { class: 'input', type: 'password', placeholder: '至少 6 位' }),
    };
    const btn = el('button', { class: 'btn btn-primary', style: 'width:100%;margin-top:6px;', text: '注 册' });
    btn.addEventListener('click', async () => {
      errBox.classList.remove('show');
      btn.disabled = true;
      try {
        await api('auth/register', { data: {
          userid: f.userid.value.trim(), username: f.username.value.trim(),
          email: f.email.value.trim(), password: f.password.value,
        } });
        toast('注册成功，请登录');
        navigate('login');
      } catch (e) {
        errBox.textContent = e.message;
        errBox.classList.add('show');
        btn.disabled = false;
      }
    });
    wrap.appendChild(el('div', { class: 'auth-wrap' },
      el('div', { class: 'auth-card' },
        el('div', { class: 'logo-line' },
          SITE.icon ? el('img', { src: SITE.icon, alt: '' }) : el('span', { class: 'logo-ph', text: '💬' }),
          el('div', {}, el('h1', { text: '注册账号' }), el('div', { class: 'muted small', text: '登录名不可重复，展示名可重复' }))),
        errBox,
        el('div', { class: 'field' }, el('label', { text: '登录名（userid）' }), f.userid),
        el('div', { class: 'field' }, el('label', { text: '展示名（username）' }), f.username),
        el('div', { class: 'field' }, el('label', { text: '邮箱' }), f.email),
        el('div', { class: 'field' }, el('label', { text: '密码' }), f.password),
        btn,
        el('div', { class: 'auth-foot' },
          '已有账号？', el('a', { href: pageUrl('login'), 'data-nav': '', 'data-nav-path': 'login', text: '返回登录' })))));
  },
};

/* ---------- 消息列表视图 ---------- */
function convPreview(c) {
  if (!c.last) return '';
  let prefix = '';
  if (c.last.mine) prefix = '我：';
  else if (c.type === 'group' && c.last.sender_name) prefix = c.last.sender_name + '：';
  let content = String(c.last.content || '');
  if (content.startsWith('sys:')) return '📢 ' + content.slice(4);
  return prefix + content;
}

function chatRow(c) {
  const sub = el('div', { class: 'last', text: convPreview(c) || '暂无消息' });
  const side = el('div', { class: 'row-side' });
  if (c.is_pinned) side.appendChild(el('span', { class: 'icon-btn-mini', text: '📌' }));
  if (c.is_muted) side.appendChild(el('span', { class: 'icon-btn-mini', text: '🔕' }));
  if (c.unread > 0) side.appendChild(el('span', { class: 'dot', text: c.unread > 99 ? '99+' : String(c.unread) }));
  else side.appendChild(el('span', { class: 'time-mini', text: c.last ? fmtTime(c.last.created_at) : '' }));
  return el('div', { class: 'list-row', onclick: () => navigate(`app/chat/${c.type === 'private' ? 'p' : 'g'}/${c.id}`) },
    avatarEl(c.name, c.avatar, 46),
    el('div', { class: 'grow' },
      el('div', { class: 't', text: c.name + (c.is_blocked ? '（已拉黑）' : '') }),
      sub),
    side);
}

async function viewChats(main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner', style: 'max-width:680px;' });
  page.appendChild(inner);
  main.appendChild(page);
  inner.appendChild(el('div', { class: 'section-h' },
    el('span', { text: '消息' }),
    el('span', { class: 'muted small', text: '每 2 秒自动同步新消息' })));
  const card = el('div', { class: 'list-card' });
  inner.appendChild(card);
  if (!state.convs.length) {
    card.appendChild(el('div', { class: 'empty-tip', text: '还没有会话。去「通讯录」添加好友或发起群聊吧！' }));
    return;
  }
  state.convs.forEach(c => card.appendChild(chatRow(c)));
}

/* ---------- 聊天窗口视图 ---------- */
function contentWithMentions(container, text, members) {
  const names = (members || []).map(m => m.username).filter(Boolean)
    .sort((a, b) => b.length - a.length);
  let i = 0, buf = '';
  const flush = () => { if (buf) { container.appendChild(document.createTextNode(buf)); buf = ''; } };
  while (i < text.length) {
    if (text[i] === '@') {
      let matched = null;
      for (const n of names) { if (n && text.startsWith(n, i + 1)) { matched = n; break; } }
      if (matched) {
        flush();
        container.appendChild(el('span', { class: 'mention', text: '@' + matched }));
        i += 1 + matched.length;
        continue;
      }
    }
    buf += text[i++];
  }
  flush();
}

function renderMessages() {
  const list = document.getElementById('msg-list');
  if (!list) return;
  list.innerHTML = '';
  let lastDay = '';
  for (const m of state.msgs) {
    const day = parseTime(m.created_at).toDateString();
    if (day !== lastDay) {
      lastDay = day;
      list.appendChild(el('div', { class: 'time-divider' }, el('span', { text: fmtDivider(m.created_at) })));
    }
    if (m.content.startsWith('sys:')) {
      list.appendChild(el('div', { class: 'sys-msg' }, el('span', { text: m.content.slice(4) })));
      continue;
    }
    const isMine = m.mine;
    const av = avatarEl(m.sender_name, m.sender_avatar, 38);
    av.style.cursor = 'pointer';
    av.title = '查看名片';
    av.addEventListener('click', () => navigate('app/postcard/u/' + m.sender_id));
    const col = el('div', { class: 'msg-col' });
    if (state.cur.scope === 'group' && !isMine) {
      col.appendChild(el('div', { class: 'msg-sender', text: m.sender_name }));
    }
    const bubble = el('div', { class: 'bubble ' + (isMine ? 'mine' : 'theirs') });
    contentWithMentions(bubble, m.content, state.cur.members || []);
    col.appendChild(bubble);
    col.appendChild(el('div', { class: 'bubble-time', text: hm(parseTime(m.created_at)) }));
    list.appendChild(el('div', { class: 'msg-row' + (isMine ? ' mine' : '') }, av, col));
  }
}

function scrollMsgList(instant) {
  const list = document.getElementById('msg-list');
  if (!list) return;
  list.scrollTo({ top: list.scrollHeight, behavior: instant ? 'auto' : 'smooth' });
}

/* @提及面板 */
let mention = { open: false, items: [], active: 0, range: null };

function detectMention(ta) {
  const pos = ta.selectionStart;
  const before = ta.value.slice(0, pos);
  const m = before.match(/@([^\s@]*)$/);
  if (!m) return null;
  return { fragment: m[1], start: pos - m[0].length, end: pos };
}

function closeMention() {
  mention.open = false;
  const p = document.getElementById('mention-panel');
  if (p) { p.classList.remove('open'); p.innerHTML = ''; }
}

function renderMentionPanel(ta) {
  const p = document.getElementById('mention-panel');
  if (!p) return;
  p.innerHTML = '';
  if (!mention.items.length) {
    p.appendChild(el('div', { class: 'empty-tip', style: 'padding:16px;', text: '没有匹配的群成员' }));
  }
  mention.items.forEach((m, idx) => {
    p.appendChild(el('div', {
      class: 'mention-item' + (idx === mention.active ? ' active' : ''),
      onclick: () => selectMention(ta, m),
    },
      avatarEl(m.username, m.avatar, 30),
      el('span', { text: m.username }),
      el('span', { class: 'mu', text: '@' + m.userid })));
  });
  p.classList.add('open');
}

function openMentionPanel(ta, fragment) {
  const members = (state.cur && state.cur.members) || [];
  const frag = fragment.toLowerCase();
  mention.items = members.filter(m =>
    !frag ||
    m.username.toLowerCase().includes(frag) ||
    String(m.userid).toLowerCase().includes(frag)).slice(0, 12);
  mention.active = 0;
  mention.range = detectMention(ta);
  mention.open = true;
  renderMentionPanel(ta);
}

function selectMention(ta, member) {
  if (!mention.range) return;
  const { start, end } = mention.range;
  const insert = '@' + member.username + ' ';
  ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
  const pos = start + insert.length;
  ta.focus();
  ta.selectionStart = ta.selectionEnd = pos;
  closeMention();
}

function mentionKeydown(ta, e) {
  if (!mention.open) return false;
  if (e.key === 'ArrowUp') { mention.active = (mention.active - 1 + mention.items.length) % Math.max(mention.items.length, 1); renderMentionPanel(ta); return true; }
  if (e.key === 'ArrowDown') { mention.active = (mention.active + 1) % Math.max(mention.items.length, 1); renderMentionPanel(ta); return true; }
  if (e.key === 'Enter') {
    if (mention.items.length) { e.preventDefault(); selectMention(ta, mention.items[mention.active]); }
    else closeMention();
    return true;
  }
  if (e.key === 'Escape') { closeMention(); return true; }
  return false;
}

/* 统一设置弹窗（聊天窗口右上角唯一按钮） */
async function openChatSettings() {
  const cur = state.cur;
  if (!cur) return;
  openModal((modal, close) => {
    if (cur.scope === 'private') buildPrivateSettings(modal, close, cur);
    else buildGroupSettings(modal, close, cur);
  });
}

function switchEl(checked, onchange) {
  const cb = el('input', { type: 'checkbox' });
  cb.checked = !!checked;
  cb.addEventListener('change', () => onchange(cb.checked));
  return el('label', { class: 'switch' }, cb, el('span', { class: 'track' }));
}

async function refreshConvsAndChat() {
  await loadConversations();
  const conv = state.convs.find(c => c.type === state.cur.scope && c.id === state.cur.peer);
  if (conv) {
    state.cur.is_pinned = conv.is_pinned;
    state.cur.is_muted = conv.is_muted;
    state.cur.is_blocked = conv.is_blocked;
  }
  if (state._view === 'chats') render();
}

function buildPrivateSettings(modal, close, cur) {
  modal.appendChild(el('button', { class: 'btn btn-icon modal-close', text: '✕', onclick: close }));
  modal.appendChild(el('h3', { text: '好友设置' }));
  // 上半部分：好友信息
  modal.appendChild(el('div', { class: 'set-head' },
    avatarEl(cur.name, cur.avatar, 62),
    el('div', {},
      el('div', { style: 'font-weight:800;font-size:18px;', text: cur.name }),
      el('div', { class: 'muted small', text: cur.userid ? '@' + cur.userid : '' }))));
  modal.appendChild(el('div', { class: 'set-row' },
    el('span', { text: '查看名片页' }),
    el('button', { class: 'btn btn-outline btn-sm', text: '明信片', onclick: () => { close(); navigate('app/postcard/u/' + cur.peer); } })));
  // 下半部分：置顶 / 免打扰 / 拉黑
  modal.appendChild(el('div', { class: 'set-row' }, el('span', { text: '置顶聊天' }),
    switchEl(cur.is_pinned, async v => {
      await api('friends/settings', { data: { friend_id: cur.peer, is_pinned: v ? 1 : 0 } });
      toast(v ? '已置顶' : '已取消置顶');
      refreshConvsAndChat();
    })));
  modal.appendChild(el('div', { class: 'set-row' }, el('span', { text: '免打扰' }),
    switchEl(cur.is_muted, async v => {
      await api('friends/settings', { data: { friend_id: cur.peer, is_muted: v ? 1 : 0 } });
      toast(v ? '已开启免打扰' : '已关闭免打扰');
      refreshConvsAndChat();
    })));
  modal.appendChild(el('div', { class: 'set-row' }, el('span', { text: '拉黑（对方将无法给你发消息）' }),
    switchEl(cur.is_blocked, async v => {
      await api('friends/settings', { data: { friend_id: cur.peer, is_blocked: v ? 1 : 0 } });
      toast(v ? '已拉黑' : '已解除拉黑');
      refreshConvsAndChat();
      render(); // 刷新聊天页输入区状态
    })));
  modal.appendChild(el('div', { class: 'modal-actions' },
    el('button', {
      class: 'btn btn-danger',
      text: '删除好友',
      onclick: async () => {
        if (!confirm('确定删除该好友吗？聊天记录将保留但无法继续发消息。')) return;
        await api('friends/remove', { data: { friend_id: cur.peer } });
        toast('已删除好友');
        close();
        await loadConversations();
        navigate('app/chats');
      },
    })));
}

function buildGroupSettings(modal, close, cur) {
  modal.appendChild(el('button', { class: 'btn btn-icon modal-close', text: '✕', onclick: close }));
  modal.appendChild(el('h3', { text: '群聊设置' }));
  const canManage = ['owner', 'admin'].includes(cur.my_role);

  // 上半部分：群信息与设置（可编辑头像/名称/简介）
  const avWrap = el('div', { class: 'avatar-up' });
  let avatar = cur.avatar || '';
  const renderAv = () => {
    avWrap.innerHTML = '';
    avWrap.appendChild(avatarEl(cur.name, avatar, 64));
    if (canManage) {
      const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: 'display:none' });
      file.addEventListener('change', async () => {
        if (!file.files[0]) return;
        try {
          avatar = await uploadFile(file.files[0], 'groups');
          cur.avatar = avatar;
          renderAv();
          toast('头像已上传，保存设置后生效');
        } catch (e) { toast(e.message, 'err'); }
      });
      avWrap.appendChild(el('button', { class: 'btn btn-outline btn-sm', text: '上传群头像', onclick: () => file.click() }));
      avWrap.appendChild(file);
    }
  };
  renderAv();
  modal.appendChild(avWrap);

  const nameIn = el('input', { class: 'input', value: cur.name || '' });
  const descIn = el('textarea', { class: 'input', rows: 2 });
  descIn.value = cur.description || '';
  if (canManage) {
    modal.appendChild(el('div', { class: 'field', style: 'margin-top:14px;' },
      el('label', { text: '群名称' }), nameIn));
    modal.appendChild(el('div', { class: 'field' },
      el('label', { text: '群简介（明信片展示）' }), descIn));
    modal.appendChild(el('div', { class: 'modal-actions', style: 'margin-top:0;' },
      el('button', {
        class: 'btn btn-primary btn-sm', text: '保存群设置',
        onclick: async () => {
          try {
            await api('groups/settings', { data: { id: cur.peer, name: nameIn.value.trim(), description: descIn.value.trim(), avatar } });
            toast('群设置已保存');
            cur.name = nameIn.value.trim();
            close();
            await loadConversations();
            render();
          } catch (e) { toast(e.message, 'err'); }
        },
      })));
  } else {
    modal.appendChild(el('div', { class: 'set-row', style: 'margin-top:10px;' }, el('span', { text: '群简介' }),
      el('span', { class: 'muted small', text: cur.description || '暂无简介' })));
  }

  // 成员列表
  const memberTitle = el('div', { class: 'section-h', text: '群成员' });
  modal.appendChild(memberTitle);
  const memberBox = el('div');
  modal.appendChild(memberBox);
  const renderMembers = () => {
    memberTitle.textContent = '群成员（' + (cur.members || []).length + '）';
    memberBox.innerHTML = '';
    (cur.members || []).forEach(m => {
      const roleTag = { owner: '群主', admin: '管理员', member: '成员' }[m.role] || m.role;
      const row = el('div', { class: 'member-row' },
        avatarEl(m.username, m.avatar, 36),
        el('div', { class: 'grow' },
          el('div', { class: 't', style: 'font-size:14px;', text: m.username }),
          el('div', { class: 's', text: '@' + m.userid })),
        el('span', { class: 'tag' + (m.role === 'owner' ? ' green' : ''), text: roleTag }));
      row.querySelector('.t').addEventListener('click', () => { close(); navigate('app/postcard/u/' + m.id); });
      row.querySelector('.t').style.cursor = 'pointer';
      if (state.me.role === 'admin' || (cur.my_role === 'owner' && m.role !== 'owner')) {
        if (m.role !== 'owner') {
          row.appendChild(el('button', {
            class: 'icon-btn-mini', title: '移出群聊', text: '✖',
            onclick: async () => {
              if (!confirm('将 ' + m.username + ' 移出群聊？')) return;
              await api('groups/remove_member', { data: { id: cur.peer, user_id: m.id } });
              toast('已移出');
              await reloadGroupMeta();
              renderMembers();
            },
          }));
        }
        if (cur.my_role === 'owner' && m.role !== 'owner') {
          row.appendChild(el('button', {
            class: 'btn btn-outline btn-sm', style: 'padding:4px 10px;font-size:12px;',
            text: m.role === 'admin' ? '设为成员' : '设为管理员',
            onclick: async () => {
              await api('groups/role', { data: { id: cur.peer, user_id: m.id, role: m.role === 'admin' ? 'member' : 'admin' } });
              toast('已更新身份');
              await reloadGroupMeta();
              renderMembers();
            },
          }));
        }
      }
      memberBox.appendChild(row);
    });
  };
  renderMembers();

  // 添加成员（从我的好友中选择）
  if (canManage) {
    modal.appendChild(el('div', { class: 'section-h', text: '添加成员' }));
    const sel = el('select', { class: 'input' });
    const addBtn = el('button', { class: 'btn btn-tonal btn-sm', text: '添加' });
    addBtn.disabled = true;
    sel.addEventListener('change', () => { addBtn.disabled = !sel.value; });
    addBtn.addEventListener('click', async () => {
      if (!sel.value) return;
      await api('groups/add_member', { data: { id: cur.peer, user_id: parseInt(sel.value, 10) } });
      toast('已添加到群聊');
      await reloadGroupMeta();
      renderMembers();
      loadFriendsIntoSelect(sel);
    });
    modal.appendChild(el('div', { style: 'display:flex;gap:10px;align-items:center;' }, sel, addBtn));
    loadFriendsIntoSelect(sel);
  }

  // 我的会话设置
  modal.appendChild(el('div', { class: 'set-row', style: 'margin-top:8px;' }, el('span', { text: '置顶聊天' }),
    switchEl(cur.is_pinned, async v => {
      await api('groups/member_settings', { data: { id: cur.peer, is_pinned: v ? 1 : 0 } });
      toast(v ? '已置顶' : '已取消置顶');
      refreshConvsAndChat();
    })));
  modal.appendChild(el('div', { class: 'set-row' }, el('span', { text: '免打扰' }),
    switchEl(cur.is_muted, async v => {
      await api('groups/member_settings', { data: { id: cur.peer, is_muted: v ? 1 : 0 } });
      toast(v ? '已开启免打扰' : '已关闭免打扰');
      refreshConvsAndChat();
    })));

  if (cur.my_role !== 'owner') {
    modal.appendChild(el('div', { class: 'modal-actions' },
      el('button', {
        class: 'btn btn-danger',
        text: '退出群聊',
        onclick: async () => {
          if (!confirm('确定退出群聊吗？')) return;
          await api('groups/leave', { data: { id: cur.peer } });
          toast('已退出群聊');
          close();
          await loadConversations();
          navigate('app/chats');
        },
      })));
  } else {
    modal.appendChild(el('div', { class: 'muted small', style: 'margin-top:14px;', text: '你是群主，暂不支持退出群聊' }));
  }
}

async function reloadGroupMeta() {
  const r = await api('groups/get', { data: { id: state.cur.peer } });
  state.cur.members = r.members;
  state.cur.my_role = r.group.my_role;
  state.cur.name = r.group.name;
  state.cur.description = r.group.description;
  state.cur.avatar = r.group.avatar;
}

async function loadFriendsIntoSelect(sel) {
  sel.innerHTML = '';
  const r = await api('friends/list');
  const inGroup = new Set((state.cur.members || []).map(m => m.id));
  const candidates = r.items.filter(f => !inGroup.has(f.id));
  sel.appendChild(el('option', { value: '', text: candidates.length ? '选择要邀请的好友…' : '所有好友都已在群里' }));
  candidates.forEach(f => sel.appendChild(el('option', { value: String(f.id), text: f.username + '（@' + f.userid + '）' })));
}

/* ---------- 聊天页主渲染 ---------- */
async function viewChat(main, route) {
  const seq = ++state.chatSeq;
  const scope = route.params.scope;
  const peer = route.params.id;
  let meta;
  if (scope === 'private') {
    let conv = state.convs.find(c => c.type === 'private' && c.id === peer);
    if (!conv) {
      const r = await api('users/get', { data: { id: peer } });
      conv = { type: 'private', id: peer, name: r.user.username, avatar: r.user.avatar, userid: r.user.userid, is_pinned: 0, is_muted: 0, is_blocked: 0 };
    }
    meta = Object.assign({}, conv);
  } else {
    const r = await api('groups/get', { data: { id: peer } });
    meta = { type: 'group', id: peer, name: r.group.name, avatar: r.group.avatar, description: r.group.description, my_role: r.group.my_role, members: r.members };
  }
  if (seq !== state.chatSeq) return;
  state.cur = Object.assign({ scope, peer }, meta);

  const h = await api('messages/list', { data: { scope, peer_id: peer, after: 0 } });
  if (seq !== state.chatSeq || !state.cur || state.cur.peer !== peer) return;
  state.msgs = h.items;
  state.afterId = h.items.length ? h.items[h.items.length - 1].id : 0;

  renderChatPage(main);
  scrollMsgList(true);
  const rr = await api('messages/read', { data: { scope, peer_id: peer } });
  applyBadges(rr.badges);
}

function chatSubTitle(cur) {
  if (cur.scope === 'group') {
    const role = { owner: '你是群主', admin: '你是管理员', member: '你是成员' }[cur.my_role] || '';
    return (cur.members || []).length + ' 名成员' + (role ? ' · ' + role : '');
  }
  return cur.is_blocked ? '已拉黑，对方无法发来新消息' : '私聊';
}

function renderChatPage(main) {
  const cur = state.cur;
  main.innerHTML = '';
  const page = el('div', { class: 'chat-page' });

  /* 头部：返回 + 标题 + 统一设置按钮（唯一） */
  const backBtn = el('button', { class: 'btn btn-icon btn-back', text: '←', onclick: () => navigate('app/chats') });
  const titleBox = el('div', { style: 'flex:1;min-width:0;' },
    el('div', { class: 'hd-title', text: cur.name }),
    el('div', { class: 'hd-sub', text: chatSubTitle(cur) }));
  const setBtn = el('button', { class: 'btn btn-icon', title: '设置', text: '⚙', onclick: () => openChatSettings() });
  const head = el('div', { class: 'chat-head' }, backBtn, avatarEl(cur.name, cur.avatar, 40), titleBox, setBtn);
  page.appendChild(head);

  /* 消息列表 */
  page.appendChild(el('div', { class: 'msg-list', id: 'msg-list' }));

  /* 输入区 */
  const wrap = el('div', { class: 'composer-wrap' });
  const panel = el('div', { class: 'mention-panel', id: 'mention-panel' });
  wrap.appendChild(panel);

  const canSend = cur.scope === 'group' || !cur.is_blocked;
  if (canSend) {
    const ta = el('textarea', {
      id: 'msg-input',
      placeholder: cur.scope === 'group' ? '输入消息，键入 @ 提及成员' : '输入消息…',
    });
    const sendBtn = el('button', { class: 'btn btn-primary btn-icon', title: '发送', text: '➤' });

    const doSend = async () => {
      const content = ta.value.trim();
      if (!content) return;
      sendBtn.disabled = true;
      try {
        const r = await api('messages/send', { data: { scope: cur.scope, peer_id: cur.peer, content } });
        ta.value = '';
        ta.style.height = 'auto';
        closeMention();
        state.msgs.push(r.message);
        state.afterId = Math.max(state.afterId, r.message.id);
        renderMessages();
        scrollMsgList();
      } catch (e) {
        toast(e.message, 'err');
      } finally {
        sendBtn.disabled = false;
        ta.focus();
      }
    };
    sendBtn.addEventListener('click', doSend);
    ta.addEventListener('keydown', e => {
      if (mentionKeydown(ta, e)) return;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); doSend(); }
    });
    ta.addEventListener('input', () => {
      ta.style.height = 'auto';
      ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
      if (cur.scope === 'group') {
        const m = detectMention(ta);
        if (m) openMentionPanel(ta, m.fragment);
        else closeMention();
      }
    });

    const composer = el('div', { class: 'composer' }, ta, sendBtn);
    const tools = el('div', { class: 'composer-tools' });
    if (cur.scope === 'group') {
      tools.appendChild(el('button', {
        class: 'btn btn-ghost btn-sm', text: '@ 提及成员',
        onclick: () => {
          ta.value += '@';
          ta.focus();
          const m = detectMention(ta);
          openMentionPanel(ta, m ? m.fragment : '');
        },
      }));
      tools.appendChild(el('span', { class: 'muted small', text: '输入 @ 弹出成员面板 ↑↓ 选择 · 回车确认' }));
    } else {
      tools.appendChild(el('span', { class: 'muted small', text: 'Enter 发送 · Shift+Enter 换行' }));
    }
    wrap.appendChild(composer);
    wrap.appendChild(tools);
  } else {
    const unblock = el('button', { class: 'btn btn-tonal btn-sm', text: '解除拉黑', onclick: async () => {
      await api('friends/settings', { data: { friend_id: cur.peer, is_blocked: 0 } });
      toast('已解除拉黑');
      refreshConvsAndChat().then(() => render());
    } });
    wrap.appendChild(el('div', { style: 'padding:16px;display:flex;gap:10px;align-items:center;justify-content:center;' },
      el('span', { class: 'muted', text: '你已将对方拉黑，无法发送消息' }), unblock));
  }
  page.appendChild(wrap);
  main.appendChild(page);
  renderMessages();
}

VIEWS.chats = viewChats;
VIEWS.chat = viewChat;
