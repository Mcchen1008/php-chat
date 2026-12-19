/* ============================================================
 * IM Chat · 聊天主界面（基于 demo 改造：保留布局与样式，替换数据与逻辑）
 *
 * 数据来源：全部通过 core.js 的 api() 调用后端接口（接口地址集中定义在 core.js 顶部）。
 * 关键逻辑：
 *   - 会话列表 /conversations：好友（type=friend）+ 群聊（type=group）混合排列
 *   - 打开会话：首次加载最近 50 条；随后“刷新按钮”按 after_id 增量拉取
 *   - 发送消息：POST 返回后立即追加渲染，不依赖刷新；按消息 id 去重
 *   - 气泡头像（微信风格）：消息两侧展示头像，群聊在气泡上方显示发送者名字
 *   - 群聊：发起群聊（选好友）、群设置（改名/群头像/加人/移人/退出/解散）
 *   - 明暗主题与主题色：Theme（core.js），外观面板可切换
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'app', chat: '', site: 'IM Chat', site_logo: '', site_icon: '' };
  const R = API_ROUTES;
  const state = {
    isMobile: window.innerWidth < 768,
    me: null,
    mode: 'main',            // main 聊天 | settings 设置
    settingsTab: 'account',  // account | appearance | about
    conversations: [],
    selectedId: 0,           // 当前会话ID：好友用户ID 或 群ID
    selectedType: 'friend',  // friend 单聊 | group 群聊
    peer: null,              // 当前单聊好友会话对象
    groupInfo: null,         // 当前群聊详情 {group, members, role}
    groupPanelOpen: false,   // 群设置面板（对话框）
    createGroupOpen: false,  // 发起群聊对话框
    createGroupForm: { name: '', selected: [] },
    createGroupError: '',
    creatingGroup: false,
    messages: [],
    msgIds: new Set(),       // 消息 id 去重集合
    lastId: 0,               // 已加载最大消息 id（增量拉取游标 after_id）
    draft: '',
    sending: false,
    refreshing: false,
    mobileView: 'list',      // 移动端：list 会话列表 | chat 会话详情 | me 我
  };
  const app = document.getElementById('app');

  /* ================= 数据加载 ================= */

  async function loadMe() {
    const data = await api(R.me);
    state.me = data.user;
  }

  async function loadConversations() {
    const data = await api(R.conversations);
    state.conversations = data.list || [];
  }

  /** 好友列表（发起群聊 / 群加人选择用） */
  async function loadFriends() {
    try {
      const data = await api(R.friends);
      state.friends = data.list || [];
    } catch (e) {
      state.friends = [];
    }
  }

  /** 当前选中会话对象（好友或群），用于标题等展示 */
  function selectedConv() {
    return state.conversations.find((c) => c.type === state.selectedType && Number(c.id) === state.selectedId) || null;
  }

  /** 打开会话：type = 'friend' | 'group'；首次加载最近 50 条 */
  async function openChat(type, id) {
    const conv = state.conversations.find((c) => c.type === type && Number(c.id) === Number(id));
    if (!conv) {
      toast(type === 'group' ? '未找到该群聊' : '未找到该会话，对方可能不是你的好友', 'error');
      return;
    }
    state.selectedId = Number(id);
    state.selectedType = type;
    state.peer = type === 'friend' ? conv : null;
    state.groupInfo = null;
    state.groupPanelOpen = false;
    state.draft = '';
    try {
      // 群聊同时加载群详情（成员列表与我的角色，供设置面板使用），失败不阻塞消息
      if (type === 'group') {
        loadGroupDetail(state.selectedId);
      }
      await loadMessages();
      render();
      markRead();
      scrollToBottom(false);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 拉取当前会话消息（单聊/群聊自动分支） */
  async function loadMessages(query) {
    const data = state.selectedType === 'group'
      ? await api(R.groupMessages, { query: Object.assign({ group_id: state.selectedId, limit: 50 }, query || {}) })
      : await api(R.messages, { query: Object.assign({ peer_id: state.selectedId, limit: 50 }, query || {}) });
    state.messages = [];
    state.msgIds = new Set();
    state.lastId = 0;
    (data.messages || []).forEach(appendMessage);
    return data;
  }

  /** 群详情（信息 + 成员 + 我的角色）；静默加载，不打断当前输入 */
  async function loadGroupDetail(groupId) {
    try {
      const data = await api(R.group(groupId));
      state.groupInfo = data;
    } catch (e) { /* 群详情加载失败静默，消息列表仍可用 */ }
  }

  /** 标记会话已读（单聊 is_read / 群聊 last_read_id；同时清除列表未读角标） */
  async function markRead() {
    if (!state.selectedId) return;
    try {
      if (state.selectedType === 'group') {
        await api(R.groupMessagesRead, { method: 'POST', body: { group_id: state.selectedId } });
      } else {
        await api(R.messagesRead, { method: 'POST', body: { peer_id: state.selectedId } });
      }
      const c = selectedConv();
      if (c && Number(c.unread) > 0) {
        c.unread = 0;
        renderListArea();
      }
    } catch (e) { /* 已读回执失败静默处理 */ }
  }

  /** 追加消息（按 id 去重），返回是否真的新增 */
  function appendMessage(m) {
    if (state.msgIds.has(m.id)) return false;
    state.msgIds.add(m.id);
    state.messages.push(m);
    state.lastId = Math.max(state.lastId, m.id);
    return true;
  }

  /**
   * 刷新按钮：增量拉取 after_id 之后的新消息 + 刷新会话列表。
   * 第一阶段手动刷新；接入实时推送后本方法保留作为断线补偿（见 docs/QUEUE-EXTENSION.md）。
   */
  async function refresh() {
    if (state.refreshing) return;
    state.refreshing = true;
    setRefreshSpin(true);
    let added = 0;
    try {
      if (state.selectedId) {
        const query = { after_id: state.lastId, limit: 200 };
        const data = state.selectedType === 'group'
          ? await api(R.groupMessages, { query: Object.assign({ group_id: state.selectedId }, query) })
          : await api(R.messages, { query: Object.assign({ peer_id: state.selectedId }, query) });
        (data.messages || []).forEach((m) => { if (appendMessage(m)) added++; });
        if (added) {
          renderMessagesArea();
          markRead();
          scrollToBottom(true);
        }
      }
      await loadConversations();
      renderListArea();
      toast(added > 0 ? '已刷新，新增 ' + added + ' 条消息' : '已是最新消息', 'success');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.refreshing = false;
      setRefreshSpin(false);
    }
  }

  /** 发送消息：成功后立即追加返回的消息（不依赖刷新） */
  async function sendMessage() {
    const el = document.getElementById('msg-input');
    if (!el || !state.selectedId) return;
    const text = el.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    const sendBtn = document.getElementById('send-btn');
    if (sendBtn) sendBtn.disabled = true;
    try {
      const body = { content: text, client_msg_id: genClientId() };
      const url = state.selectedType === 'group'
        ? (body.group_id = state.selectedId, R.groupMessages)
        : (body.peer_id = state.selectedId, R.messages);
      const data = await api(url, { method: 'POST', body });
      const m = data.message;
      const isNew = appendMessage(m);   // 服务端按 client_msg_id 幂等，前端再按 id 去重
      if (isNew) {
        renderMessagesArea();
        updateConvPreview(m);
        scrollToBottom(true);
      }
      el.value = '';
      state.draft = '';
      autoGrow(el);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.sending = false;
      if (sendBtn) sendBtn.disabled = false;
      if (el) el.focus();
    }
  }

  /** 本地更新会话预览（发送后立即反馈，无需整列表刷新） */
  function updateConvPreview(m) {
    const c = state.conversations.find((x) =>
      state.selectedType === 'group'
        ? x.type === 'group' && Number(x.id) === Number(m.group_id)
        : x.type === 'friend' && Number(x.id) === Number(m.receiver_id)
    );
    if (c) {
      c.last_content = m.content;
      c.last_time = m.created_at;
    }
    renderListArea();
  }

  function scrollToBottom(smooth) {
    const box = document.querySelector(state.isMobile ? '.m-messages' : '.messages');
    if (box) {
      box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    }
  }

  function autoGrow(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }

  function setRefreshSpin(on) {
    const svg = document.querySelector('.refresh-spin-target');
    if (svg) svg.classList.toggle('spin', !!on);
  }

  async function logout() {
    try { await api(R.logout, { method: 'POST' }); } catch (e) { /* 忽略 */ }
    location.href = PAGE_URL.login;
  }

  /* ================= 气泡渲染（头像 + 气泡，微信风格） ================= */

  /** 消息发送者头像（自己的消息用本人头像；好友/群消息用服务端返回的 sender_avatar） */
  function msgAvatarUrl(m) {
    if (Number(m.sender_id) === Number(state.me.id)) return avatarUrl(state.me);
    return m.sender_avatar ? m.sender_avatar : DEFAULT_AVATAR;
  }

  /** 单条消息行：头像在气泡两侧（other 左 / me 右）；群聊在气泡上方显示发送者名字 */
  function bubbleRow(m) {
    const mine = Number(m.sender_id) === Number(state.me.id);
    const isGroup = state.selectedType === 'group';
    const avatar = `<img class="bubble-avatar" src="${esc(msgAvatarUrl(m))}" alt="" onerror="this.src='${DEFAULT_AVATAR}'">`;
    const nameHtml = isGroup && !mine
      ? `<div class="bubble-name">${esc(m.sender_name || '')}</div>` : '';
    const bubble = `<div class="bubble" title="${esc(fmtFullTime(m.created_at))}">${esc(m.content)}</div>`;
    return mine
      ? `<div class="bubble-row me">${bubble}${avatar}</div>`
      : `<div class="bubble-row other"><div class="bubble-stack">${nameHtml}${bubble}</div>${avatar}</div>`;
  }

  function messagesHtml() {
    return state.messages.map(bubbleRow).join('');
  }

  /* ================= 渲染：PC ================= */

  function convItem(c) {
    const active = c.type === state.selectedType && Number(c.id) === state.selectedId;
    return `
      <div class="list-item ${active ? 'active' : ''}" data-chat="${c.id}" data-chat-type="${c.type}">
        <div class="avatar-wrap">
          ${convAvatarHtml(c)}
          ${Number(c.unread) > 0 ? `<span class="badge">${Number(c.unread)}</span>` : ''}
        </div>
        <div class="info">
          <div class="row">
            <span class="name" title="${c.type === 'group' ? '群聊' : '@' + esc(c.userid)}">${esc(c.username)}</span>
            <span class="time">${fmtTime(c.last_time)}</span>
          </div>
          <div class="msg">${c.type === 'group'
            ? (c.last_content ? esc(c.last_content) : (c.member_count ? esc(c.member_count) + ' 人' : '开始聊天吧'))
            : (c.last_content ? esc(c.last_content) : '开始聊天吧')}</div>
        </div>
      </div>
    `;
  }

  function renderMainList() {
    const logo = boot.site_logo
      ? `<img class="site-logo" src="${esc(boot.site_logo)}" alt="">` : '';
    return `
      <div class="col-header"><div class="logo-title">${logo}<h2>${esc(boot.site || 'IM Chat')}</h2></div><span class="spacer"></span>
        <button class="icon-button tonal small-square" id="create-group-btn" title="发起群聊" style="width:40px;height:40px;">${icon('group_add', 22)}</button>
      </div>
      <div class="search-bar">
        <div class="search-field">${icon('search')}<input id="conv-search" placeholder="搜索会话"></div>
      </div>
      <div class="list-items" id="conv-list">
        ${state.conversations.length === 0
          ? `<div style="padding:24px 16px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">
               还没有会话<br><button class="md-btn tonal small" style="margin-top:12px;" id="go-friends-empty">去通讯录添加好友</button>
             </div>`
          : state.conversations.map(convItem).join('')}
      </div>
    `;
  }

  function renderMessagesArea() {
    const box = document.querySelector('.messages');
    if (!box || !state.selectedId) return;
    box.innerHTML = messagesHtml();
  }

  function renderListArea() {
    const box = document.getElementById('conv-list');
    if (box) {
      box.innerHTML = state.conversations.length === 0
        ? '<div style="padding:24px 16px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">还没有会话</div>'
        : state.conversations.map(convItem).join('');
      bindConvListEvents();
    }
  }

  /** 聊天区头部：单聊显示好友名；群聊显示群名 + 成员数，并提供群设置按钮 */
  function chatHeader() {
    const conv = selectedConv();
    if (!conv) return '';
    if (state.selectedType === 'group') {
      const memberCount = state.groupInfo ? state.groupInfo.members.length : (conv.member_count || '');
      return `
        <span class="title">${esc(conv.username)}${memberCount !== '' ? `<small class="header-sub">${esc(memberCount)} 人</small>` : ''}</span>
        <span class="spacer"></span>
        <button class="icon-button tonal" id="group-settings-btn" title="群聊设置" style="width:40px;height:40px;">
          ${icon('tune', 22)}
        </button>
        <button class="icon-button tonal" id="refresh-btn" title="刷新消息" style="width:40px;height:40px;">
          <span class="refresh-spin-target">${icon('refresh', 22)}</span>
        </button>
      `;
    }
    return `
      <span class="title">${esc(conv.username)}</span>
      <span class="spacer"></span>
      <button class="icon-button tonal" id="refresh-btn" title="刷新消息" style="width:40px;height:40px;">
        <span class="refresh-spin-target">${icon('refresh', 22)}</span>
      </button>
    `;
  }

  function renderChatContent() {
    if (!state.selectedId) {
      return `
        <div class="empty-state">
          <div class="big">${icon('chat', 44)}</div>
          <div>选择一个会话开始聊天</div>
          <button class="md-btn tonal" id="go-friends-empty2">去通讯录添加好友</button>
        </div>
      `;
    }
    return `
      <div class="content-header">${chatHeader()}</div>
      <div class="messages">${messagesHtml()}</div>
      <div class="input-area">
        <div class="input-field">
          <textarea id="msg-input" rows="1" placeholder="输入消息，Enter 发送，Shift+Enter 换行">${esc(state.draft)}</textarea>
        </div>
        <button class="icon-button" id="send-btn" title="发送">${icon('send')}</button>
      </div>
    `;
  }

  /* ---------- 设置面板（账号 / 外观 / 关于） ---------- */

  function renderSettingsMenu() {
    const tabs = [
      { key: 'account', icon: 'me', label: '账号', desc: '个人资料与登录信息' },
      { key: 'appearance', icon: 'palette', label: '外观', desc: '主题色与明暗模式' },
      { key: 'about', icon: 'info', label: '关于', desc: '版本信息' },
    ];
    return `
      <div class="col-header">
        <button class="back-icon-btn" id="settings-close">${icon('back', 22)}</button>
        <h2>设置</h2>
      </div>
      <div class="list-items">
        ${tabs.map((t) => `
          <div class="list-item ${state.settingsTab === t.key ? 'active' : ''}" data-settings-tab="${t.key}">
            <div class="icon-box">${icon(t.icon)}</div>
            <div class="info">
              <div class="name">${t.label}</div>
              <div class="msg">${t.desc}</div>
            </div>
          </div>
        `).join('')}
        ${state.me.role === 'admin' ? `
          <div class="list-section-label">管理员</div>
          <div class="list-item admin-entry" id="open-admin">
            <div class="icon-box">${icon('shield')}</div>
            <div class="info">
              <div class="name">管理后台</div>
              <div class="msg">用户 / 群聊 / 系统设置</div>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderSettingsContent() {
    if (state.settingsTab === 'account') return renderAccountPanel();
    if (state.settingsTab === 'appearance') return renderAppearancePanel();
    return renderAboutPanel();
  }

  function renderAccountPanel() {
    const roleChip = state.me.role === 'admin'
      ? '<span class="chip admin">管理员</span>'
      : '<span class="chip user">普通用户</span>';
    return `
      <div class="mgmt-header"><span class="title">账号</span></div>
      <div class="mgmt-body">
        <div class="section-title">个人资料</div>
        <div class="profile-card">
          <img src="${esc(avatarUrl(state.me))}" alt="">
          <div class="info">
            <div class="name">${esc(state.me.username)}</div>
            <div class="sub">登录ID @${esc(state.me.userid)} · 编号 #${state.me.id}</div>
          </div>
          <span class="chip user" title="第一阶段统一使用默认头像，头像系统预留">默认头像</span>
        </div>
        <div class="section-title">账号信息</div>
        <div class="about-row"><span>邮箱</span><span class="value">${esc(state.me.email)}</span></div>
        <div class="about-row"><span>角色</span>${roleChip}</div>
        <div class="about-row"><span>注册时间</span><span class="value">${esc(state.me.created_at)}</span></div>
        <div class="section-title">其他</div>
        <button class="md-btn text danger" id="logout-btn" style="height:40px;font-size:14px;padding:0 0;">
          <span style="display:inline-flex;align-items:center;gap:6px;">${icon('logout', 18)} 退出登录</span>
        </button>
      </div>
    `;
  }

  function renderAppearancePanel() {
    const t = Theme.get();
    const color = t.color || 'green';
    return `
      <div class="mgmt-header"><span class="title">外观</span></div>
      <div class="mgmt-body">
        <div class="section-title">主题色</div>
        <div class="color-grid">
          ${['green', 'blue', 'purple', 'orange', 'pink'].map((c) => `
            <div class="color-dot ${c} ${color === c ? 'selected' : ''}" data-color-dot="${c}" title="${c}"></div>
          `).join('')}
        </div>
        <div class="section-title">显示</div>
        <div class="switch-row">
          <div><div class="label">深色模式</div><div class="desc">切换明暗主题</div></div>
          <div class="switch ${t.dark ? 'on' : ''}" id="dark-switch"></div>
        </div>
      </div>
    `;
  }

  function renderAboutPanel() {
    return `
      <div class="mgmt-header"><span class="title">关于</span></div>
      <div class="mgmt-body">
        <div class="section-title">应用信息</div>
        <div class="about-row"><span>应用名称</span><span class="value">${esc(boot.site || 'IM Chat')}</span></div>
        <div class="about-row"><span>版本</span><span class="value">1.2.0</span></div>
        <div class="about-row"><span>技术栈</span><span class="value">PHP 8.4 + MySQL</span></div>
        <div class="section-title">说明</div>
        <div class="about-row"><span>消息获取</span><span class="value">手动刷新（第一阶段）</span></div>
        <div class="about-row"><span>群聊</span><span class="value">已支持（好友建群 / 群设置）</span></div>
        <div class="about-row"><span>头像</span><span class="value">统一默认头像（预留）</span></div>
      </div>
    `;
  }

  /* ---------- 发起群聊对话框 ---------- */

  function createGroupDialogHTML() {
    if (!state.createGroupOpen) return '';
    const f = state.createGroupForm;
    const friends = state.friends || [];
    return `
      <div class="dialog-backdrop" id="create-group-backdrop">
        <div class="dialog">
          <h3>发起群聊</h3>
          <div class="form-field">
            <label>群名称</label>
            <input id="cg-name" value="${esc(f.name)}" placeholder="2-64 字符，例如：项目交流群">
          </div>
          <div class="section-title" style="margin-top:8px;">选择好友（可多选，稍后也可在群设置中添加）</div>
          <div class="member-pick-list" id="cg-friends">
            ${friends.length === 0
              ? '<div style="padding:16px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">还没有好友，先去通讯录添加好友吧</div>'
              : friends.map((u) => {
                  const on = f.selected.includes(Number(u.id));
                  return `
                    <label class="member-pick-item ${on ? 'on' : ''}" data-cg-uid="${u.id}">
                      <input type="checkbox" ${on ? 'checked' : ''}>
                      <img src="${esc(avatarUrl(u))}" alt="">
                      <span>${esc(u.username)}<small>@${esc(u.userid)}</small></span>
                    </label>
                  `;
                }).join('')}
          </div>
          <div class="inline-error" id="cg-error">${esc(state.createGroupError)}</div>
          <div class="dialog-actions">
            <button class="md-btn text" id="cg-cancel">取消</button>
            <button class="md-btn filled" id="cg-submit">${state.creatingGroup ? '创建中…' : '创建群聊'}</button>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------- 群聊设置面板（对话框） ---------- */

  function groupPanelHTML() {
    if (!state.groupPanelOpen || !state.groupInfo) return '';
    const g = state.groupInfo.group;
    const members = state.groupInfo.members || [];
    const myRole = state.groupInfo.role;             // owner | member
    const isOwner = myRole === 'owner';
    const friends = state.friends || [];
    const memberIds = members.map((x) => Number(x.id));
    const addable = friends.filter((u) => !memberIds.includes(Number(u.id)));

    return `
      <div class="dialog-backdrop" id="group-panel-backdrop">
        <div class="dialog group-panel">
          <h3>群聊设置</h3>

          <div class="section-title">群信息${isOwner ? '（群主可修改）' : ''}</div>
          <div class="group-avatar-row">
            ${g.avatar
              ? `<img class="group-avatar-big" src="${esc(g.avatar)}" alt="">`
              : `<div class="group-avatar-big">${icon('group', 34)}</div>`}
            <div class="info">
              ${isOwner
                ? `<input id="gp-name" value="${esc(g.name)}" placeholder="群名称" maxlength="64">`
                : `<div class="gp-name-view">${esc(g.name)}</div>`}
              <div class="sub">${esc(members.length)} 名成员 · 群ID #${g.id} · 群主 ${esc(g.owner_name || '')}</div>
            </div>
            ${isOwner ? `
              <div class="gp-avatar-upload">
                <button class="md-btn tonal small" id="gp-avatar-btn">${icon('upload', 16)} 群头像</button>
                <input type="file" id="gp-avatar-file" accept=".jpg,.jpeg,.png,.gif,.webp,.svg,.ico" hidden>
              </div>
            ` : ''}
          </div>

          <div class="section-title">群成员（${members.length}）</div>
          <div class="member-list">
            ${members.map((u) => `
              <div class="member-item" data-mid="${u.id}">
                <img src="${esc(avatarUrl(u))}" alt="">
                <span>${esc(u.username)}<small>@${esc(u.userid)}</small></span>
                ${Number(u.id) === Number(g.owner_id)
                  ? `<span class="chip admin"><span style="display:inline-flex;vertical-align:-3px;">${icon('crown', 13)}</span> 群主</span>`
                  : (isOwner ? `<button class="md-btn text danger small" data-remove-member="${u.id}">移除</button>` : '')}
              </div>
            `).join('')}
          </div>

          ${isOwner ? `
            <div class="section-title">添加成员（从我的好友中选择）</div>
            <div class="member-pick-list small">
              ${addable.length === 0
                ? '<div style="padding:10px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">好友都已入群或暂无好友</div>'
                : addable.map((u) => `
                    <label class="member-pick-item" data-gp-uid="${u.id}">
                      <input type="checkbox">
                      <img src="${esc(avatarUrl(u))}" alt="">
                      <span>${esc(u.username)}<small>@${esc(u.userid)}</small></span>
                    </label>
                  `).join('')}
            </div>
            <div class="dialog-actions" style="justify-content:flex-start;">
              <button class="md-btn filled" id="gp-save" ${state.creatingGroup ? 'disabled' : ''}>保存修改</button>
              <button class="md-btn tonal" id="gp-add-submit" ${state.creatingGroup ? 'disabled' : ''}>添加所选成员</button>
            </div>
          ` : ''}

          <div class="inline-error" id="gp-error"></div>
          <div class="dialog-actions">
            ${!isOwner ? `<button class="md-btn tonal" id="gp-leave">${icon('exit_to_app', 18)} 退出群聊</button>` : ''}
            ${isOwner ? `<button class="md-btn text danger" id="gp-dissolve">${icon('delete', 18)} 解散群聊</button>` : ''}
            <span class="spacer" style="flex:1;"></span>
            <button class="md-btn text" id="gp-close">关闭</button>
          </div>
        </div>
      </div>
    `;
  }

  /** 创建群聊 */
  async function submitCreateGroup() {
    if (state.creatingGroup) return;
    const name = state.createGroupForm.name.trim();
    const errEl = document.getElementById('cg-error');
    state.createGroupError = '';
    if (name.length < 2 || name.length > 64) {
      state.createGroupError = '群名称需在 2 - 64 字符之间';
      if (errEl) errEl.textContent = state.createGroupError;
      return;
    }
    state.creatingGroup = true;
    const btn = document.getElementById('cg-submit');
    if (btn) { btn.disabled = true; btn.textContent = '创建中…'; }
    try {
      const data = await api(R.groups, {
        method: 'POST',
        body: { name, member_ids: state.createGroupForm.selected },
      });
      state.createGroupOpen = false;
      state.createGroupForm = { name: '', selected: [] };
      await loadConversations();
      await openChat('group', data.group.id);
      toast('群聊「' + name + '」创建成功', 'success');
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
    } finally {
      state.creatingGroup = false;
      if (btn) { btn.disabled = false; btn.textContent = '创建群聊'; }
    }
  }

  /** 群设置：保存群名/群头像（仅群主） */
  async function saveGroupSettings() {
    if (!state.groupInfo) return;
    const nameEl = document.getElementById('gp-name');
    const errEl = document.getElementById('gp-error');
    const body = {};
    if (nameEl && nameEl.value.trim() !== '' && nameEl.value.trim() !== state.groupInfo.group.name) {
      body.name = nameEl.value.trim();
    }
    if (state.groupInfo._newAvatar !== undefined) {
      body.avatar = state.groupInfo._newAvatar;
    }
    if (Object.keys(body).length === 0) {
      if (errEl) errEl.textContent = '没有需要修改的内容';
      return;
    }
    const btn = document.getElementById('gp-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      await api(R.group(state.selectedId), { method: 'PUT', body });
      state.groupInfo._newAvatar = undefined;
      toast('群设置已保存', 'success');
      await loadConversations();
      await loadGroupDetail(state.selectedId);
      render();
      renderListArea();
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
      if (btn) { btn.disabled = false; btn.textContent = '保存修改'; }
    }
  }

  /** 群设置：添加所选成员（仅群主） */
  async function addGroupMembers() {
    if (!state.groupInfo) return;
    const errEl = document.getElementById('gp-error');
    const picked = Array.from(document.querySelectorAll('[data-gp-uid] input:checked'))
      .map((el) => Number(el.closest('[data-gp-uid]').dataset.gpUid));
    if (picked.length === 0) {
      if (errEl) errEl.textContent = '请先勾选要添加的好友';
      return;
    }
    const btn = document.getElementById('gp-add-submit');
    if (btn) { btn.disabled = true; btn.textContent = '添加中…'; }
    try {
      const data = await api(R.groupMembers(state.selectedId), {
        method: 'POST',
        body: { user_ids: picked },
      });
      toast(data.added > 0 ? '已添加 ' + data.added + ' 名成员' : '所选成员已在群内', 'success');
      await loadGroupDetail(state.selectedId);
      render();
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
      if (btn) { btn.disabled = false; btn.textContent = '添加所选成员'; }
    }
  }

  /** 群设置：移除成员（仅群主） */
  async function removeGroupMember(uid) {
    try {
      await api(R.groupMember(state.selectedId, uid), { method: 'DELETE' });
      toast('已移除该成员', 'success');
      await loadGroupDetail(state.selectedId);
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 群设置：上传群头像（先传文件再 PUT 群头像字段） */
  async function uploadGroupAvatar(file) {
    const errEl = document.getElementById('gp-error');
    try {
      const data = await apiUpload(R.uploadBranding, file, { type: 'group' });
      await api(R.group(state.selectedId), { method: 'PUT', body: { avatar: data.url } });
      toast('群头像已更新', 'success');
      await loadConversations();
      await loadGroupDetail(state.selectedId);
      render();
      renderListArea();
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
    }
  }

  function dissolveCurrentGroup() {
    if (!state.groupInfo) return;
    const name = state.groupInfo.group.name;
    if (!confirm('确定解散群聊「' + name + '」？群内所有消息将被清除，不可恢复。')) return;
    api(R.group(state.selectedId), { method: 'DELETE' })
      .then(async () => {
        toast('群聊已解散', 'success');
        state.groupPanelOpen = false;
        state.groupInfo = null;
        state.selectedId = 0;
        await loadConversations();
        render();
      })
      .catch((e) => toast(e.message, 'error'));
  }

  function leaveCurrentGroup() {
    const conv = selectedConv();
    if (!confirm('确定退出群聊「' + (conv ? conv.username : '') + '」？')) return;
    api(R.groupLeave(state.selectedId), { method: 'POST' })
      .then(async () => {
        toast('已退出群聊', 'success');
        state.groupPanelOpen = false;
        state.groupInfo = null;
        state.selectedId = 0;
        await loadConversations();
        render();
      })
      .catch((e) => toast(e.message, 'error'));
  }

  /** 打开群设置面板：预加载好友列表（加人选择用） */
  async function openGroupPanel() {
    state.groupPanelOpen = true;
    if (!state.groupInfo) await loadGroupDetail(state.selectedId);
    if (!state.friends || state.friends.length === 0) {
      try { await loadFriends(); } catch (e) { /* 静默 */ }
    }
    render();
  }

  function renderPC() {
    const railHTML = `
      <div class="nav-rail">
        <img class="me" src="${esc(avatarUrl(state.me))}" alt="me">
        <button class="rail-item ${state.mode === 'main' ? 'active' : ''}" id="rail-chat" title="聊天">
          <span class="indicator">${icon('chat')}</span>
        </button>
        <button class="rail-item" id="rail-contacts" title="通讯录">
          <span class="indicator">${icon('contacts')}</span>
        </button>
        <div class="spacer"></div>
        <button class="rail-item ${state.mode === 'settings' ? 'active' : ''}" id="rail-settings" title="设置">
          <span class="indicator">${icon('settings')}</span>
        </button>
      </div>
    `;

    let listHTML, contentHTML;
    if (state.mode === 'settings') {
      listHTML = renderSettingsMenu();
      contentHTML = renderSettingsContent();
    } else {
      listHTML = renderMainList();
      contentHTML = renderChatContent();
    }

    app.innerHTML = `
      <div class="pc">${railHTML}<div class="list-col">${listHTML}</div><div class="content">${contentHTML}</div></div>
      ${createGroupDialogHTML()}
      ${groupPanelHTML()}
    `;
    bindPCEvents();
  }

  function bindPCEvents() {
    document.getElementById('rail-chat').onclick = () => { state.mode = 'main'; render(); };
    document.getElementById('rail-contacts').onclick = () => { location.href = PAGE_URL.friends; };
    document.getElementById('rail-settings').onclick = () => {
      state.mode = state.mode === 'settings' ? 'main' : 'settings';
      if (state.mode === 'settings') state.settingsTab = 'account';
      render();
    };

    // 会话列表
    bindConvListEvents();

    // 发起群聊
    const createGroupBtn = document.getElementById('create-group-btn');
    if (createGroupBtn) {
      createGroupBtn.onclick = async () => {
        state.createGroupOpen = true;
        state.createGroupError = '';
        render();
        await loadFriends();
        if (state.createGroupOpen) render();
      };
    }

    // 会话搜索（前端过滤，不重新渲染输入框，保持焦点）
    const convSearch = document.getElementById('conv-search');
    if (convSearch) {
      convSearch.addEventListener('input', debounce(() => {
        const kw = convSearch.value.toLowerCase();
        document.querySelectorAll('#conv-list .list-item').forEach((el) => {
          el.style.display = el.textContent.toLowerCase().includes(kw) ? '' : 'none';
        });
      }, 120));
    }

    // 去好友页按钮（空状态）
    ['go-friends-empty', 'go-friends-empty2'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.onclick = () => { location.href = PAGE_URL.friends; };
    });

    // 设置面板
    document.querySelectorAll('[data-settings-tab]').forEach((el) => {
      el.onclick = () => { state.settingsTab = el.dataset.settingsTab; render(); };
    });
    const closeBtn = document.getElementById('settings-close');
    if (closeBtn) closeBtn.onclick = () => { state.mode = 'main'; render(); };
    const adminEntry = document.getElementById('open-admin');
    if (adminEntry) adminEntry.onclick = () => { location.href = PAGE_URL.admin; };

    // 外观：主题色与深色开关
    document.querySelectorAll('[data-color-dot]').forEach((el) => {
      el.onclick = () => {
        const c = el.dataset.colorDot;
        Theme.set({ color: c === 'green' ? null : c });
        render();
        toast('主题色已切换', 'success');
      };
    });
    const darkSwitch = document.getElementById('dark-switch');
    if (darkSwitch) {
      darkSwitch.onclick = () => {
        const dark = !Theme.get().dark;
        Theme.set({ dark });
        darkSwitch.classList.toggle('on', dark);
      };
    }

    // 退出登录
    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) logoutBtn.onclick = logout;

    // 聊天区：刷新 / 发送 / 输入 / 群设置
    const refreshBtn = document.getElementById('refresh-btn');
    if (refreshBtn) refreshBtn.onclick = refresh;
    const groupSettingsBtn = document.getElementById('group-settings-btn');
    if (groupSettingsBtn) groupSettingsBtn.onclick = openGroupPanel;

    const sendBtn = document.getElementById('send-btn');
    if (sendBtn) sendBtn.onclick = sendMessage;

    const input = document.getElementById('msg-input');
    if (input) {
      input.addEventListener('input', () => {
        state.draft = input.value;
        autoGrow(input);
      });
      // Enter 发送，Shift+Enter 换行
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage();
        }
      });
    }

    bindDialogEvents();
  }

  /** 创建群聊 / 群设置面板的事件绑定（PC 与移动端共用，渲染后调用） */
  function bindDialogEvents() {
    // ---- 发起群聊 ----
    const cgBackdrop = document.getElementById('create-group-backdrop');
    if (cgBackdrop) {
      cgBackdrop.addEventListener('click', (e) => {
        if (e.target === cgBackdrop) { state.createGroupOpen = false; render(); }
      });
      const nameEl = document.getElementById('cg-name');
      if (nameEl) nameEl.addEventListener('input', () => { state.createGroupForm.name = nameEl.value; });
      cgBackdrop.querySelectorAll('[data-cg-uid]').forEach((label) => {
        label.addEventListener('click', (e) => {
          e.preventDefault();
          const uid = Number(label.dataset.cgUid);
          const sel = state.createGroupForm.selected;
          const i = sel.indexOf(uid);
          if (i >= 0) sel.splice(i, 1); else sel.push(uid);
          label.classList.toggle('on', sel.includes(uid));
          const cb = label.querySelector('input');
          if (cb) cb.checked = sel.includes(uid);
        });
      });
      const cancel = document.getElementById('cg-cancel');
      if (cancel) cancel.onclick = () => { state.createGroupOpen = false; render(); };
      const submit = document.getElementById('cg-submit');
      if (submit) submit.onclick = submitCreateGroup;
    }

    // ---- 群设置面板 ----
    const gpBackdrop = document.getElementById('group-panel-backdrop');
    if (gpBackdrop) {
      gpBackdrop.addEventListener('click', (e) => {
        if (e.target === gpBackdrop) { state.groupPanelOpen = false; render(); }
      });
      const close = document.getElementById('gp-close');
      if (close) close.onclick = () => { state.groupPanelOpen = false; render(); };

      const avatarBtn = document.getElementById('gp-avatar-btn');
      const avatarFile = document.getElementById('gp-avatar-file');
      if (avatarBtn && avatarFile) {
        avatarBtn.onclick = () => avatarFile.click();
        avatarFile.addEventListener('change', () => {
          if (avatarFile.files && avatarFile.files[0]) uploadGroupAvatar(avatarFile.files[0]);
        });
      }
      const save = document.getElementById('gp-save');
      if (save) save.onclick = saveGroupSettings;
      const addSubmit = document.getElementById('gp-add-submit');
      if (addSubmit) addSubmit.onclick = addGroupMembers;
      gpBackdrop.querySelectorAll('[data-remove-member]').forEach((btn) => {
        btn.onclick = () => removeGroupMember(Number(btn.dataset.removeMember));
      });
      const dissolve = document.getElementById('gp-dissolve');
      if (dissolve) dissolve.onclick = dissolveCurrentGroup;
      const leave = document.getElementById('gp-leave');
      if (leave) leave.onclick = leaveCurrentGroup;
    }
  }

  function bindConvListEvents() {
    document.querySelectorAll('#conv-list [data-chat]').forEach((el) => {
      el.onclick = () => openChat(el.dataset.chatType || 'friend', Number(el.dataset.chat));
    });
  }

  /* ================= 渲染：移动端 ================= */

  function renderMobile() {
    if (state.mobileView === 'chat') {
      renderMobileChatDetail();
      return;
    }

    const titles = { list: boot.site || 'IM Chat', me: '我' };
    let content = '';

    if (state.mobileView === 'list') {
      content = `
        <div class="search-bar" style="padding:4px 16px 12px;">
          <div class="search-field">${icon('search')}<input id="m-conv-search" placeholder="搜索会话"></div>
        </div>
        <div class="scroll-area" id="m-conv-list">
          ${state.conversations.length === 0
            ? '<div style="padding:40px 16px;text-align:center;color:var(--md-on-surface-variant);font-size:14px;">还没有会话<br>先去通讯录添加好友吧</div>'
            : state.conversations.map((c) => `
                <div class="m-chat-item" data-chat="${c.id}" data-chat-type="${c.type}">
                  <div class="avatar-wrap">
                    ${convAvatarHtml(c)}
                    ${Number(c.unread) > 0 ? `<span class="badge">${Number(c.unread)}</span>` : ''}
                  </div>
                  <div class="info">
                    <div class="row">
                      <span class="name">${esc(c.username)}</span>
                      <span class="time">${fmtTime(c.last_time)}</span>
                    </div>
                    <div class="msg">${c.type === 'group'
                      ? (c.last_content ? esc(c.last_content) : (c.member_count ? c.member_count + ' 人' : '开始聊天吧'))
                      : (c.last_content ? esc(c.last_content) : '开始聊天吧')}</div>
                  </div>
                </div>
              `).join('')}
          <div style="padding:12px 16px 24px;text-align:center;">
            <button class="md-btn tonal small" id="m-create-group">${icon('group_add', 18)} 发起群聊</button>
          </div>
        </div>
      `;
    } else {
      // 我
      const isAdmin = state.me.role === 'admin';
      content = `
        <div class="scroll-area">
          <div class="m-list-section" style="padding:0;">
            <div class="profile-header">
              <img class="avatar" src="${esc(avatarUrl(state.me))}" alt="me">
              <div class="info">
                <div class="name">${esc(state.me.username)}</div>
                <div class="id">@${esc(state.me.userid)} · #${state.me.id} · ${state.me.role === 'admin' ? '管理员' : '普通用户'}</div>
              </div>
              <span class="trailing">${icon('chevron')}</span>
            </div>
          </div>
          <div class="m-list-section">
            <div class="m-list-item" id="m-dark-row">
              <span class="leading-icon">${icon('palette')}</span>
              <span class="label">深色模式</span>
              <span class="trailing"><span class="switch ${Theme.get().dark ? 'on' : ''}" id="m-dark-switch"></span></span>
            </div>
            ${isAdmin ? `
              <div class="m-list-item" id="m-admin">
                <span class="leading-icon">${icon('shield')}</span>
                <span class="label">管理后台</span>
                <span class="trailing">${icon('chevron')}</span>
              </div>
            ` : ''}
            <div class="m-list-item" id="m-logout">
              <span class="leading-icon">${icon('logout')}</span>
              <span class="label">退出登录</span>
              <span class="trailing">${icon('chevron')}</span>
            </div>
          </div>
        </div>
      `;
    }

    const tabDefs = [
      { key: 'list', icon: 'chat', label: '消息' },
      { key: 'contacts', icon: 'contacts', label: '通讯录' },
      { key: 'me', icon: 'me', label: '我' },
    ];
    const activeTab = state.mobileView === 'me' ? 'me' : 'list';

    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar centered"><span class="title">${esc(titles[state.mobileView] || '')}</span></div>
        <div class="mobile-content">${content}</div>
        <div class="nav-bar">
          ${tabDefs.map((t) => `
            <button class="nav-bar-item ${activeTab === t.key ? 'active' : ''}" data-m-tab="${t.key}">
              <span class="icon-wrap">${icon(t.icon)}</span>
              <span class="label">${t.label}</span>
            </button>
          `).join('')}
        </div>
      </div>
      ${createGroupDialogHTML()}
      ${groupPanelHTML()}
    `;

    // 底部导航：通讯录跳转好友页
    app.querySelectorAll('[data-m-tab]').forEach((el) => {
      el.onclick = () => {
        const k = el.dataset.mTab;
        if (k === 'contacts') { location.href = PAGE_URL.friends; return; }
        state.mobileView = k;
        render();
      };
    });

    if (state.mobileView === 'list') {
      app.querySelectorAll('#m-conv-list [data-chat]').forEach((el) => {
        el.onclick = () => openMobileChat(el.dataset.chatType || 'friend', Number(el.dataset.chat));
      });
      const mCreate = document.getElementById('m-create-group');
      if (mCreate) {
        mCreate.onclick = async () => {
          state.createGroupOpen = true;
          state.createGroupError = '';
          render();
          await loadFriends();
          if (state.createGroupOpen) render();
        };
      }
      const mSearch = document.getElementById('m-conv-search');
      if (mSearch) {
        mSearch.addEventListener('input', debounce(() => {
          const kw = mSearch.value.toLowerCase();
          app.querySelectorAll('#m-conv-list .m-chat-item').forEach((el) => {
            el.style.display = el.textContent.toLowerCase().includes(kw) ? '' : 'none';
          });
        }, 120));
      }
    } else {
      const adminBtn = document.getElementById('m-admin');
      if (adminBtn) adminBtn.onclick = () => { location.href = PAGE_URL.admin; };
      document.getElementById('m-logout').onclick = logout;
      const darkRow = document.getElementById('m-dark-row');
      if (darkRow) {
        darkRow.onclick = () => {
          const dark = !Theme.get().dark;
          Theme.set({ dark });
          const sw = document.getElementById('m-dark-switch');
          if (sw) sw.classList.toggle('on', dark);
        };
      }
    }
    bindDialogEvents();
  }

  /** 移动端打开会话 */
  async function openMobileChat(type, peerId) {
    const conv = state.conversations.find((c) => c.type === type && Number(c.id) === Number(peerId));
    if (!conv) { toast('未找到该会话', 'error'); return; }
    state.selectedId = Number(peerId);
    state.selectedType = type;
    state.peer = type === 'friend' ? conv : null;
    state.groupInfo = null;
    state.groupPanelOpen = false;
    state.draft = '';
    try {
      if (type === 'group') loadGroupDetail(state.selectedId);
      await loadMessages();
      state.mobileView = 'chat';
      render();
      markRead();
      scrollToBottom(false);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function renderMobileChatDetail() {
    const conv = selectedConv();
    const isGroup = state.selectedType === 'group';
    const memberCount = isGroup && state.groupInfo ? state.groupInfo.members.length : (conv && conv.member_count || '');
    app.innerHTML = `
      <div class="mobile">
        <div class="m-chat-detail">
          <div class="top-bar">
            <button class="back-btn" id="m-back">${icon('back')}</button>
            <span class="title" style="margin-left:52px;">${conv ? esc(conv.username) : ''}${isGroup && memberCount ? `<small class="header-sub">${esc(memberCount)} 人</small>` : ''}</span>
            ${isGroup ? `<button class="action-btn" id="m-group-settings" title="群聊设置" style="right:56px;">${icon('tune')}</button>` : ''}
            <button class="action-btn" id="m-refresh" title="刷新消息">
              <span class="refresh-spin-target">${icon('refresh')}</span>
            </button>
          </div>
          <div class="m-messages">${messagesHtml()}</div>
          <div class="input-area">
            <div class="input-field">
              <textarea id="msg-input" rows="1" placeholder="输入消息，Enter 发送">${esc(state.draft)}</textarea>
            </div>
            <button class="icon-button" id="send-btn" title="发送">${icon('send')}</button>
          </div>
        </div>
      </div>
      ${groupPanelHTML()}
    `;

    document.getElementById('m-back').onclick = () => {
      state.mobileView = 'list';
      state.selectedId = 0;
      render();
    };
    document.getElementById('m-refresh').onclick = refresh;
    const gpBtn = document.getElementById('m-group-settings');
    if (gpBtn) gpBtn.onclick = openGroupPanel;
    const sendBtn = document.getElementById('send-btn');
    if (sendBtn) sendBtn.onclick = sendMessage;
    const input = document.getElementById('msg-input');
    if (input) {
      input.addEventListener('input', () => {
        state.draft = input.value;
        autoGrow(input);
      });
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage();
        }
      });
    }
    bindDialogEvents();
  }

  function render() {
    if (state.isMobile) renderMobile();
    else renderPC();
  }

  /* ================= 启动 ================= */

  /** 解析深链参数：纯数字 = 好友单聊，group-N = 群聊 */
  function parseChatParam(raw) {
    const s = String(raw || '').trim();
    const gm = s.match(/^group-(\d+)$/i);
    if (gm) return { type: 'group', id: Number(gm[1]) };
    if (/^\d+$/.test(s) && Number(s) > 0) return { type: 'friend', id: Number(s) };
    return null;
  }

  async function init() {
    try {
      await loadMe();
    } catch (e) {
      // 401 未登录 / 403 被封禁 → 回登录页
      redirectToLogin(e.code === 40310);
      return;
    }
    try {
      await loadConversations();
    } catch (e) {
      toast(e.message, 'error');
    }
    await loadFriends();
    // 深链：index.php?chat={好友ID|group-群ID} 直接打开会话
    const deep = parseChatParam(boot.chat);
    if (deep) {
      await openChat(deep.type, deep.id);
      if (state.isMobile && state.selectedId) state.mobileView = 'chat';
    }
    render();

    // 窗口尺寸变化时切换 PC / 移动端布局
    window.addEventListener('resize', debounce(() => {
      const isMobile = window.innerWidth < 768;
      if (isMobile !== state.isMobile) {
        state.isMobile = isMobile;
        render();
      }
    }, 150));
  }

  init();
})();
