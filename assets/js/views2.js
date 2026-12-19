/* ============================================================
   PHP Chat — 视图：通讯录 / 新朋友 / 添加好友 / 明信片 / 我的 / 管理后台
   ============================================================ */
'use strict';

window.VIEWS = window.VIEWS || {};

/* ---------- 通讯录 ---------- */
VIEWS.contacts = async function (main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner', style: 'max-width:680px;' });
  page.appendChild(inner);
  main.appendChild(page);
  inner.appendChild(el('div', { class: 'section-h' }, el('span', { text: '通讯录' })));

  // 功能入口：新朋友（带红点角标） + 添加好友
  const entryCard = el('div', { class: 'list-card' });
  entryCard.appendChild(el('div', { class: 'list-row', onclick: () => navigate('app/new-friends') },
    el('span', { class: 'avatar', style: 'width:46px;height:46px;font-size:20px;background:var(--md-tertiary-container);color:var(--md-on-tertiary-container);', text: '🔔' }),
    el('div', { class: 'grow' },
      el('div', { class: 't', text: '新朋友' }),
      el('div', { class: 's', text: '收到的好友邀请' })),
    el('div', { class: 'row-side' },
      el('span', { class: 'dot hidden', id: 'dot-contacts-page' }),
      el('span', { class: 'muted', text: '›' }))));
  entryCard.appendChild(el('div', { class: 'list-row', onclick: () => navigate('app/add-friend') },
    el('span', { class: 'avatar', style: 'width:46px;height:46px;font-size:20px;background:var(--md-primary-container);color:var(--md-on-primary-container);', text: '🔍' }),
    el('div', { class: 'grow' },
      el('div', { class: 't', text: '添加好友' }),
      el('div', { class: 's', text: '按登录名 / 展示名 / 邮箱搜索' })),
    el('div', { class: 'row-side' }, el('span', { class: 'muted', text: '›' }))));
  inner.appendChild(entryCard);
  setDot('dot-contacts-page', state.badges.requests);

  // 好友
  const fr = await api('friends/list');
  inner.appendChild(el('div', { class: 'section-h' }, el('span', { text: '我的好友（' + fr.items.length + '）' })));
  const fCard = el('div', { class: 'list-card' });
  if (!fr.items.length) fCard.appendChild(el('div', { class: 'empty-tip', text: '还没有好友，点上方「添加好友」搜索添加' }));
  fr.items.forEach(f => {
    const cardBtn = el('button', { class: 'icon-btn-mini', title: '查看明信片', text: '🎴' });
    cardBtn.addEventListener('click', e => { e.stopPropagation(); navigate('app/postcard/u/' + f.id); });
    fCard.appendChild(el('div', { class: 'list-row', onclick: () => navigate('app/chat/p/' + f.id) },
      avatarEl(f.username, f.avatar, 46),
      el('div', { class: 'grow' },
        el('div', { class: 't', text: f.username }),
        el('div', { class: 's', text: '@' + f.userid + (f.is_blocked ? ' · 已拉黑' : '') })),
      el('div', { class: 'row-side' }, cardBtn, el('span', { class: 'muted', text: '›' }))));
  });
  inner.appendChild(fCard);

  // 群聊
  const gr = await api('groups/list');
  const gHead = el('div', { class: 'section-h' },
    el('span', { text: '群聊（' + gr.items.length + '）' }),
    el('button', { class: 'btn btn-tonal btn-sm', text: '＋ 发起群聊', onclick: () => openCreateGroupModal() }));
  inner.appendChild(gHead);
  const gCard = el('div', { class: 'list-card' });
  if (!gr.items.length) gCard.appendChild(el('div', { class: 'empty-tip', text: '还没有群聊，点右上角「发起群聊」创建' }));
  gr.items.forEach(g => {
    const cardBtn = el('button', { class: 'icon-btn-mini', title: '群明信片', text: '🎴' });
    cardBtn.addEventListener('click', e => { e.stopPropagation(); navigate('app/postcard/g/' + g.id); });
    gCard.appendChild(el('div', { class: 'list-row', onclick: () => navigate('app/chat/g/' + g.id) },
      avatarEl(g.name, g.avatar, 46),
      el('div', { class: 'grow' },
        el('div', { class: 't', text: g.name }),
        el('div', { class: 's', text: g.member_count + ' 名成员 · ' + ({ owner: '你是群主', admin: '你是管理员', member: '成员' }[g.role] || '') })),
      el('div', { class: 'row-side' }, cardBtn, el('span', { class: 'muted', text: '›' }))));
  });
  inner.appendChild(gCard);
};

function openCreateGroupModal() {
  openModal((modal, close) => {
    modal.appendChild(el('button', { class: 'btn btn-icon modal-close', text: '✕', onclick: close }));
    modal.appendChild(el('h3', { text: '发起群聊' }));
    let avatar = '';
    const avWrap = el('div', { class: 'avatar-up' });
    const renderAv = () => {
      avWrap.innerHTML = '';
      avWrap.appendChild(avatarEl('群', avatar, 64));
      const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: 'display:none' });
      file.addEventListener('change', async () => {
        if (!file.files[0]) return;
        try { avatar = await uploadFile(file.files[0], 'groups'); renderAv(); } catch (e) { toast(e.message, 'err'); }
      });
      avWrap.appendChild(el('button', { class: 'btn btn-outline btn-sm', text: '上传群头像', onclick: () => file.click() }));
      avWrap.appendChild(file);
    };
    renderAv();
    modal.appendChild(avWrap);
    const nameIn = el('input', { class: 'input', placeholder: '群名称' });
    const descIn = el('textarea', { class: 'input', rows: 2, placeholder: '群简介（可选，展示在群明信片）' });
    modal.appendChild(el('div', { class: 'field', style: 'margin-top:14px;' }, el('label', { text: '群名称' }), nameIn));
    modal.appendChild(el('div', { class: 'field' }, el('label', { text: '群简介' }), descIn));
    const btn = el('button', { class: 'btn btn-primary', text: '创建群聊' });
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const r = await api('groups/create', { data: { name: nameIn.value.trim(), description: descIn.value.trim(), avatar } });
        toast('群聊创建成功');
        close();
        await loadConversations();
        navigate('app/chat/g/' + r.id);
      } catch (e) { toast(e.message, 'err'); btn.disabled = false; }
    });
    modal.appendChild(el('div', { class: 'modal-actions' }, btn));
  });
}

/* ---------- 新朋友（单独页面：上半部分展示收到的邀请） ---------- */
VIEWS.newFriends = async function (main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner', style: 'max-width:680px;' });
  page.appendChild(inner);
  main.appendChild(page);
  inner.appendChild(el('div', { class: 'section-h' }, el('span', { text: '新朋友' }),
    el('a', { href: pageUrl('app/add-friend'), 'data-nav': '', 'data-nav-path': 'app/add-friend', class: 'small', text: '去添加好友 →' })));

  const r = await api('friends/requests');

  // 收到的邀请
  inner.appendChild(el('div', { class: 'section-h', text: '收到的邀请（' + r.received.length + '）' }));
  const rCard = el('div', { class: 'list-card' });
  if (!r.received.length) rCard.appendChild(el('div', { class: 'empty-tip', text: '暂无收到的好友邀请' }));
  r.received.forEach(req => {
    const ok = el('button', { class: 'btn btn-primary btn-sm', text: '接受' });
    const no = el('button', { class: 'btn btn-ghost btn-sm', text: '拒绝' });
    ok.addEventListener('click', async () => {
      await api('friends/accept', { data: { id: req.id } });
      toast('已接受，你们现在是好友了');
      refreshPage();
    });
    no.addEventListener('click', async () => {
      await api('friends/reject', { data: { id: req.id } });
      toast('已拒绝邀请');
      refreshPage();
    });
    rCard.appendChild(el('div', { class: 'list-row' },
      avatarEl(req.username, req.avatar, 46),
      el('div', { class: 'grow' },
        el('div', { class: 't', text: req.username }),
        el('div', { class: 's', text: '@' + req.userid + (req.message ? ' · ' + req.message : '') })),
      el('div', { class: 'row-side' },
        el('span', { class: 'time-mini', text: fmtTime(req.created_at) }), ok, no)));
  });
  inner.appendChild(rCard);

  // 我发出的邀请
  inner.appendChild(el('div', { class: 'section-h', text: '我发出的邀请' }));
  const sCard = el('div', { class: 'list-card' });
  if (!r.sent.length) sCard.appendChild(el('div', { class: 'empty-tip', text: '还没有发出过邀请' }));
  const statusMap = { pending: ['待对方处理', ''], accepted: ['已接受', 'green'], rejected: ['已拒绝', 'red'] };
  r.sent.forEach(s => {
    const [txt, cls] = statusMap[s.status] || [s.status, ''];
    sCard.appendChild(el('div', { class: 'list-row' },
      avatarEl(s.username, s.avatar, 46),
      el('div', { class: 'grow' },
        el('div', { class: 't', text: s.username }),
        el('div', { class: 's', text: '@' + s.userid })),
      el('div', { class: 'row-side' },
        el('span', { class: 'tag ' + cls, text: txt }),
        el('span', { class: 'time-mini', text: fmtTime(s.created_at) }))));
  });
  inner.appendChild(sCard);

  async function refreshPage() {
    await loadConversations();
    render();
  }
};

/* ---------- 添加好友（搜索 + 添加） ---------- */
VIEWS.addFriend = async function (main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner', style: 'max-width:680px;' });
  page.appendChild(inner);
  main.appendChild(page);
  inner.appendChild(el('div', { class: 'section-h' }, el('span', { text: '添加好友' }),
    el('a', { href: pageUrl('app/new-friends'), 'data-nav': '', 'data-nav-path': 'app/new-friends', class: 'small', text: '查看收到的邀请 →' })));

  const qIn = el('input', { class: 'input', placeholder: '输入对方展示名 / 登录名 / 邮箱搜索' });
  const btn = el('button', { class: 'btn btn-primary', text: '搜索' });
  const result = el('div', { class: 'list-card', style: 'margin-top:16px;' });
  result.appendChild(el('div', { class: 'empty-tip', text: '输入关键词开始搜索' }));

  async function doSearch() {
    const q = qIn.value.trim();
    if (!q) { toast('请输入搜索关键词', 'err'); return; }
    const r = await api('users/search', { data: { q } });
    result.innerHTML = '';
    if (!r.items.length) { result.appendChild(el('div', { class: 'empty-tip', text: '没有找到匹配的用户' })); return; }
    r.items.forEach(u => {
      const act = el('button', { class: 'btn btn-primary btn-sm' });
      if (u.is_friend) { act.textContent = '已是好友'; act.classList.add('disabled'); }
      else if (u.pending_sent) { act.textContent = '已发送邀请'; act.classList.add('disabled'); }
      else {
        act.textContent = '＋ 加好友';
        act.addEventListener('click', async () => {
          try {
            await api('friends/request', { data: { to_user_id: u.id } });
            toast('好友邀请已发送');
            act.textContent = '已发送邀请';
            act.classList.add('disabled');
          } catch (e) { toast(e.message, 'err'); }
        });
      }
      const cardBtn = el('button', { class: 'icon-btn-mini', title: '查看明信片', text: '🎴' });
      cardBtn.addEventListener('click', () => navigate('app/postcard/u/' + u.id));
      result.appendChild(el('div', { class: 'list-row' },
        avatarEl(u.username, u.avatar, 46),
        el('div', { class: 'grow' },
          el('div', { class: 't', text: u.username }),
          el('div', { class: 's', text: '@' + u.userid + (u.bio ? ' · ' + u.bio : '') })),
        el('div', { class: 'row-side' }, cardBtn, act)));
    });
  }
  btn.addEventListener('click', doSearch);
  qIn.addEventListener('keydown', e => { if (e.key === 'Enter') doSearch(); });

  inner.appendChild(el('div', { style: 'display:flex;gap:10px;' }, qIn, btn));
  inner.appendChild(result);
};

/* ---------- 用户明信片 ---------- */
VIEWS.postcardUser = async function (main, route) {
  const uid = route.params.id;
  const page = el('div', { class: 'page' });
  main.appendChild(page);
  const r = await api('users/postcard', { data: { id: uid } });
  const u = r.user;

  const card = el('div', { class: 'postcard' });
  page.appendChild(card);
  card.appendChild(el('button', { class: 'btn btn-icon', style: 'float:left;', text: '←', onclick: () => history.back() }));

  let avatar = u.avatar;
  const avWrap = el('div');
  const renderAv = () => {
    avWrap.innerHTML = '';
    avWrap.appendChild(avatarEl(u.username, avatar, 104)).classList.add('pc-avatar');
  };
  renderAv();
  card.appendChild(avWrap);
  card.appendChild(el('div', { class: 'pc-name', text: u.username }));
  card.appendChild(el('div', { class: 'pc-sub', text: '@' + u.userid + ' · ' + (u.created_at || '').slice(0, 10) + ' 加入' }));

  const bioBox = el('div', { class: 'pc-bio', text: u.bio || '这个人很懒，什么都没有写' });
  card.appendChild(bioBox);

  const actions = el('div', { class: 'pc-actions' });
  card.appendChild(actions);

  if (u.is_self) {
    // 自己的明信片：可直接编辑头像 / 展示名 / 简介
    card.appendChild(el('div', { class: 'section-h', style: 'margin-top:22px;', text: '编辑我的明信片' }));
    const avEdit = el('div', { class: 'avatar-up pc-edit-row' });
    const renderEditAv = () => {
      avEdit.innerHTML = '';
      avEdit.appendChild(avatarEl(u.username, avatar, 64));
      const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: 'display:none' });
      file.addEventListener('change', async () => {
        if (!file.files[0]) return;
        try {
          avatar = await uploadFile(file.files[0], 'avatars');
          renderEditAv();
        } catch (e) { toast(e.message, 'err'); }
      });
      avEdit.appendChild(el('button', { class: 'btn btn-outline btn-sm', text: '上传头像', onclick: () => file.click() }));
      avEdit.appendChild(file);
    };
    renderEditAv();
    card.appendChild(avEdit);
    const nameIn = el('input', { class: 'input', value: u.username });
    const bioIn = el('textarea', { class: 'input', rows: 3 });
    bioIn.value = u.bio || '';
    card.appendChild(el('div', { class: 'pc-edit-row' }, el('div', { class: 'small muted', style: 'margin-bottom:6px;', text: '展示名（可重复）' }), nameIn));
    card.appendChild(el('div', { class: 'pc-edit-row' }, el('div', { class: 'small muted', style: 'margin-bottom:6px;', text: '简介' }), bioIn));
    const save = el('button', { class: 'btn btn-primary', text: '保存明信片' });
    save.addEventListener('click', async () => {
      try {
        await api('users/profile', { data: { username: nameIn.value.trim(), bio: bioIn.value.trim(), avatar } });
        state.me.username = nameIn.value.trim();
        state.me.avatar = avatar;
        toast('明信片已更新');
        render();
      } catch (e) { toast(e.message, 'err'); }
    });
    card.appendChild(save);
  } else {
    if (u.is_friend) {
      actions.appendChild(el('button', { class: 'btn btn-primary', text: '💬 发消息', onclick: () => navigate('app/chat/p/' + u.id) }));
    } else {
      const addBtn = el('button', { class: 'btn btn-primary', text: u.pending_sent ? '邀请已发送' : '＋ 加好友' });
      if (!u.pending_sent) {
        addBtn.addEventListener('click', async () => {
          try {
            await api('friends/request', { data: { to_user_id: u.id } });
            toast('好友邀请已发送');
            addBtn.textContent = '邀请已发送';
            addBtn.classList.add('disabled');
          } catch (e) { toast(e.message, 'err'); }
        });
      } else addBtn.classList.add('disabled');
      actions.appendChild(addBtn);
    }
    if (state.me.role === 'admin' || state.me.id !== u.id) {
      // 管理员可从这里快速进入用户管理
      if (state.me.role === 'admin') {
        actions.appendChild(el('button', { class: 'btn btn-outline', text: '🛡 用户管理', onclick: () => navigate('app/admin/users') }));
      }
    }
  }
};

/* ---------- 群明信片 ---------- */
VIEWS.postcardGroup = async function (main, route) {
  const gid = route.params.id;
  const page = el('div', { class: 'page' });
  main.appendChild(page);
  const r = await api('groups/postcard', { data: { id: gid } });
  const g = r.group;

  const card = el('div', { class: 'postcard' });
  page.appendChild(card);
  card.appendChild(el('button', { class: 'btn btn-icon', style: 'float:left;', text: '←', onclick: () => history.back() }));
  card.appendChild(avatarEl(g.name, g.avatar, 104)).classList.add('pc-avatar');
  card.appendChild(el('div', { class: 'pc-name', text: g.name }));
  card.appendChild(el('div', { class: 'pc-sub', text: '群主：' + g.owner_name + ' · ' + g.member_count + ' 名成员 · ' + (g.created_at || '').slice(0, 10) + ' 创建' }));
  card.appendChild(el('div', { class: 'pc-bio', text: g.description || '这个群还没有简介' }));
  const actions = el('div', { class: 'pc-actions' });
  card.appendChild(actions);
  if (g.is_member) {
    actions.appendChild(el('button', { class: 'btn btn-primary', text: '💬 进入群聊', onclick: () => navigate('app/chat/g/' + g.id) }));
  } else {
    const joinBtn = el('button', { class: 'btn btn-primary', text: '＋ 加入群聊' });
    joinBtn.addEventListener('click', async () => {
      try {
        await api('groups/join', { data: { id: g.id } });
        toast('已加入群聊');
        navigate('app/chat/g/' + g.id);
      } catch (e) { toast(e.message, 'err'); }
    });
    actions.appendChild(joinBtn);
  }
};

/* ---------- 我的 ---------- */
VIEWS.me = async function (main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner', style: 'max-width:620px;' });
  page.appendChild(inner);
  main.appendChild(page);

  const card = el('div', { class: 'list-card', style: 'padding:20px;display:flex;gap:16px;align-items:center;' });
  card.appendChild(avatarEl(state.me.username, state.me.avatar, 64));
  card.appendChild(el('div', {},
    el('div', { style: 'font-weight:800;font-size:19px;', text: state.me.username }),
    el('div', { class: 'muted small', text: '@' + state.me.userid + ' · ' + state.me.email }),
    el('div', { style: 'margin-top:6px;' },
      el('span', { class: 'tag green', text: state.me.role === 'admin' ? '管理员' : '普通用户' }))));
  inner.appendChild(card);

  const menu = el('div', { class: 'list-card', style: 'margin-top:16px;' });
  const row = (ico, label, onclick, extra) => el('div', { class: 'list-row', onclick },
    el('span', { class: 'ico', style: 'font-size:20px;width:26px;text-align:center;', text: ico }),
    el('span', { class: 'grow t', text: label }), extra || el('span', { class: 'muted', text: '›' }));
  menu.appendChild(row('🎴', '我的明信片（头像 / 展示名 / 简介）', () => navigate('app/postcard/u/' + state.me.id)));
  if (state.me.role === 'admin') menu.appendChild(row('🛡️', '管理后台（用户 / 消息审核 / 系统设置）', () => navigate('app/admin/users')));
  const sw = switchEl(document.documentElement.dataset.theme === 'dark', () => toggleTheme());
  sw.addEventListener('click', e => e.stopPropagation()); // 避免触发行点击导致双重切换
  const themeRow = row('🎨', '深色模式', () => toggleTheme(), sw);
  menu.appendChild(themeRow);
  menu.appendChild(row('🚪', '退出登录', () => doLogout()));
  inner.appendChild(menu);

  inner.appendChild(el('div', { class: 'muted small', style: 'text-align:center;margin-top:20px;', text: SITE.name + ' · PHP Chat' }));
};

/* ---------- 管理后台：用户管理 ---------- */
VIEWS.adminUsers = async function (main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner' });
  page.appendChild(inner);
  main.appendChild(page);
  inner.appendChild(adminTabs('users'));
  inner.appendChild(el('div', { class: 'section-h', text: '用户管理', style: 'margin-top:4px;' }));

  const qIn = el('input', { class: 'input', placeholder: '按登录名 / 展示名 / 邮箱搜索', style: 'max-width:320px;' });
  const btn = el('button', { class: 'btn btn-primary', text: '搜索' });
  btn.addEventListener('click', () => load(qIn.value.trim()));
  qIn.addEventListener('keydown', e => { if (e.key === 'Enter') load(qIn.value.trim()); });
  const toolbar = el('div', { class: 'toolbar-line' }, qIn, btn,
    el('span', { class: 'muted small', text: '点击用户行可编辑资料 / 封禁' }));
  inner.appendChild(toolbar);

  const tableBox = el('div');
  inner.appendChild(tableBox);

  async function load(q) {
    const r = await api('admin/users', { data: q ? { q } : {} });
    tableBox.innerHTML = '';
    const tbl = el('table', { class: 'adm-table' });
    tbl.appendChild(el('thead', {}, el('tr', {},
      el('th', { text: '用户' }), el('th', { text: '登录名' }), el('th', { text: '邮箱' }),
      el('th', { text: '角色' }), el('th', { text: '状态' }), el('th', { text: '注册时间' }))));
    const tbody = el('tbody');
    if (!r.items.length) tbody.appendChild(el('tr', {}, el('td', { colspan: 6 }, el('div', { class: 'empty-tip', text: '没有找到用户' }))));
    r.items.forEach(u => {
      const tr = el('tr', {},
        el('td', {},
          el('div', { style: 'display:flex;align-items:center;gap:10px;' },
            avatarEl(u.username, u.avatar, 34),
            el('span', { class: 't', text: u.username }))),
        el('td', { text: '@' + u.userid }),
        el('td', { text: u.email }),
        el('td', {}, el('span', { class: 'tag' + (u.role === 'admin' ? ' green' : ''), text: u.role === 'admin' ? '管理员' : '用户' })),
        el('td', {}, el('span', { class: 'tag' + (u.is_banned ? ' red' : ''), text: u.is_banned ? '已封禁' : '正常' })),
        el('td', { class: 'muted small', text: (u.created_at || '').slice(0, 10) }));
      tr.addEventListener('click', () => openEditUser(u, load));
      tbody.appendChild(tr);
    });
    tbl.appendChild(tbody);
    tableBox.appendChild(tbl);
  }
  await load('');
};

function adminTabs(on) {
  const mk = (key, label, path) =>
    el('button', { class: 'adm-tab' + (on === key ? ' on' : ''), text: label, onclick: () => navigate(path) });
  return el('div', { class: 'adm-tabs' },
    mk('users', '用户管理', 'app/admin/users'),
    mk('messages', '消息审核', 'app/admin/messages'),
    mk('settings', '系统设置', 'app/admin/settings'));
}

function openEditUser(u, reload) {
  openModal((modal, close) => {
    modal.appendChild(el('button', { class: 'btn btn-icon modal-close', text: '✕', onclick: close }));
    modal.appendChild(el('h3', { text: '编辑用户 @' + u.userid }));
    const username = el('input', { class: 'input', value: u.username });
    const email = el('input', { class: 'input', value: u.email });
    const password = el('input', { class: 'input', type: 'password', placeholder: '留空表示不修改' });
    const role = el('select', { class: 'input' },
      el('option', { value: 'user', text: '普通用户' }),
      el('option', { value: 'admin', text: '管理员' }));
    role.value = u.role;
    modal.appendChild(el('div', { class: 'field' }, el('label', { text: '展示名' }), username));
    modal.appendChild(el('div', { class: 'field' }, el('label', { text: '邮箱' }), email));
    modal.appendChild(el('div', { class: 'field' }, el('label', { text: '重置密码' }), password));
    modal.appendChild(el('div', { class: 'field' }, el('label', { text: '角色' }), role));
    const banCb = el('input', { type: 'checkbox' });
    banCb.checked = !!u.is_banned;
    modal.appendChild(el('div', { class: 'set-row' },
      el('span', {}, el('div', { text: '封禁账号' }), el('div', { class: 'muted small', text: '封禁后立即退出登录，再次登录提示账号已封禁' })),
      el('label', { class: 'switch' }, banCb, el('span', { class: 'track' }))));
    const save = el('button', { class: 'btn btn-primary', text: '保存修改' });
    save.addEventListener('click', async () => {
      try {
        await api('admin/user_save', { data: {
          id: u.id, username: username.value.trim(), email: email.value.trim(),
          password: password.value, role: role.value, is_banned: banCb.checked ? 1 : 0,
        } });
        toast('用户已更新' + (banCb.checked ? '，该账号将立即被踢出' : ''));
        close();
        reload();
      } catch (e) { toast(e.message, 'err'); }
    });
    modal.appendChild(el('div', { class: 'modal-actions' }, save));
  });
}

/* ---------- 管理后台：消息审核 ---------- */
VIEWS.adminMessages = async function (main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner' });
  page.appendChild(inner);
  main.appendChild(page);
  inner.appendChild(adminTabs('messages'));
  inner.appendChild(el('div', { class: 'section-h', text: '消息审核', style: 'margin-top:4px;' }));
  inner.appendChild(el('div', { class: 'muted small', style: 'margin-bottom:12px;', text: '删除为软删除：用户端不再展示该消息，可随时恢复。' }));

  const scope = el('select', { class: 'input', style: 'width:auto;' },
    el('option', { value: 'all', text: '全部消息' }),
    el('option', { value: 'private', text: '仅单聊' }),
    el('option', { value: 'group', text: '仅群聊' }));
  const qIn = el('input', { class: 'input', placeholder: '搜索消息内容 / 发送者', style: 'max-width:260px;' });
  const btn = el('button', { class: 'btn btn-primary', text: '查询' });
  const listBox = el('div');
  const pager = el('div', { class: 'pager' });
  let curPage = 1, pages = 1;

  async function load(p) {
    curPage = p || 1;
    const r = await api('admin/messages', { data: { scope: scope.value, q: qIn.value.trim(), page: curPage } });
    pages = r.pages || 1;
    listBox.innerHTML = '';
    if (!r.items.length) listBox.appendChild(el('div', { class: 'empty-tip', text: '没有符合条件的消息' }));
    r.items.forEach(m => {
      const item = el('div', { class: 'mod-item' + (m.is_deleted ? ' deleted' : '') },
        el('div', { class: 'mi-top' },
          el('span', { class: 'tag ' + (m.scope === 'group' ? 'green' : ''), text: m.scope === 'group' ? '群聊' : '单聊' }),
          el('span', { text: m.sender_name + '（@' + m.sender_userid + '） → ' + m.target }),
          el('span', { class: 'time-mini', text: m.created_at }),
          m.is_deleted ? el('span', { class: 'tag red', text: '已删除' }) : null,
          el('span', { style: 'flex:1' }),
          m.is_deleted
            ? el('button', { class: 'btn btn-outline btn-sm', text: '恢复', onclick: async () => { await api('admin/message_restore', { data: { id: m.id } }); toast('已恢复'); load(curPage); } })
            : el('button', { class: 'btn btn-danger btn-sm', text: '删除', onclick: async () => {
                if (!confirm('确定删除该消息吗？用户端将不再展示。')) return;
                await api('admin/message_delete', { data: { id: m.id } });
                toast('已删除');
                load(curPage);
              } })),
        el('div', { class: 'mi-content', text: m.content }));
      listBox.appendChild(item);
    });
    pager.innerHTML = '';
    const prev = el('button', { class: 'btn btn-outline btn-sm', text: '上一页' });
    const next = el('button', { class: 'btn btn-outline btn-sm', text: '下一页' });
    prev.disabled = curPage <= 1;
    next.disabled = curPage >= pages;
    prev.addEventListener('click', () => load(curPage - 1));
    next.addEventListener('click', () => load(curPage + 1));
    pager.appendChild(prev);
    pager.appendChild(el('span', { class: 'muted small', text: `第 ${curPage} / ${Math.max(pages, 1)} 页 · 共 ${r.total} 条` }));
    pager.appendChild(next);
  }
  btn.addEventListener('click', () => load(1));
  qIn.addEventListener('keydown', e => { if (e.key === 'Enter') load(1); });
  scope.addEventListener('change', () => load(1));

  inner.appendChild(el('div', { class: 'toolbar-line' }, scope, qIn, btn));
  inner.appendChild(listBox);
  inner.appendChild(pager);
  await load(1);
};

/* ---------- 管理后台：系统设置 ---------- */
VIEWS.adminSettings = async function (main) {
  const page = el('div', { class: 'page' });
  const inner = el('div', { class: 'page-inner', style: 'max-width:640px;' });
  page.appendChild(inner);
  main.appendChild(page);
  inner.appendChild(adminTabs('settings'));
  inner.appendChild(el('div', { class: 'section-h', text: '系统设置', style: 'margin-top:4px;' }));

  const r = await api('admin/settings');
  const s = r.settings;

  const card = el('div', { class: 'list-card', style: 'padding:22px;' });
  inner.appendChild(card);

  // 网站名称
  const nameIn = el('input', { class: 'input', value: s.site_name || 'PHP Chat' });
  card.appendChild(el('div', { class: 'field' }, el('label', { text: '网站名称（显示在侧栏与登录页、浏览器标题）' }), nameIn));

  // 网站图标
  let icon = s.site_icon || '';
  const avWrap = el('div', { class: 'avatar-up' });
  const renderAv = () => {
    avWrap.innerHTML = '';
    const prev = icon
      ? el('img', { src: icon, style: 'width:64px;height:64px;border-radius:16px;object-fit:cover;' })
      : el('span', { class: 'logo-ph', style: 'width:64px;height:64px;border-radius:16px;font-size:28px;display:inline-flex;align-items:center;justify-content:center;background:var(--md-primary-container);', text: '💬' });
    avWrap.appendChild(prev);
    const file = el('input', { type: 'file', accept: 'image/png,image/jpeg,image/gif,image/webp', style: 'display:none' });
    file.addEventListener('change', async () => {
      if (!file.files[0]) return;
      try {
        icon = await uploadFile(file.files[0], 'site');
        iconIn.value = icon;
        renderAv();
        toast('图标已上传，保存后生效');
      } catch (e) { toast(e.message, 'err'); }
    });
    avWrap.appendChild(el('button', { class: 'btn btn-outline btn-sm', text: '上传图标', onclick: () => file.click() }));
    avWrap.appendChild(file);
    avWrap.appendChild(el('button', { class: 'btn btn-ghost btn-sm', text: '清除', onclick: () => { icon = ''; iconIn.value = ''; renderAv(); } }));
  };
  const iconIn = el('input', { class: 'input', value: icon, placeholder: '图标地址（上传后自动填充）' });
  renderAv();
  card.appendChild(el('div', { class: 'field' }, el('label', { text: '网站图标（favicon / 侧栏 Logo）' }), avWrap, el('div', { style: 'margin-top:8px;' }, iconIn)));

  // 伪静态开关
  const rwCb = el('input', { type: 'checkbox' });
  rwCb.checked = (s.rewrite_enabled === '1');
  card.appendChild(el('div', { class: 'set-row', style: 'border:none;' },
    el('span', {},
      el('div', { text: '开启伪静态（/xxx/xxx 形式 URL）' }),
      el('div', { class: 'muted small', text: '开启后链接形如 /app/chats；关闭后为 /index.php?p=app/chats。需服务器支持 URL 重写（项目已附 Apache .htaccess，PHP 内置服务器默认支持）。保存后刷新页面生效。' })),
    el('label', { class: 'switch' }, rwCb, el('span', { class: 'track' }))));

  const save = el('button', { class: 'btn btn-primary', style: 'margin-top:16px;', text: '保存设置' });
  save.addEventListener('click', async () => {
    try {
      await api('admin/settings', { data: {
        site_name: nameIn.value.trim(),
        site_icon: iconIn.value.trim(),
        rewrite_enabled: rwCb.checked ? 1 : 0,
      } });
      toast('已保存，刷新页面后生效（图标与 URL 形式即刻按新值生成）');
      setTimeout(() => location.reload(), 900);
    } catch (e) { toast(e.message, 'err'); }
  });
  card.appendChild(save);
};
