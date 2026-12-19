/* ============================================================
 * IM Chat · 聊天主界面（基于 demo 改造：保留布局与样式，替换数据与逻辑）
 *
 * 数据来源：全部通过 core.js 的 api() 调用后端接口（接口地址集中定义在 core.js 顶部）。
 * 关键逻辑：
 *   - 会话列表 /conversations：好友 + 最后一条消息 + 未读数
 *   - 打开会话：首次加载最近 50 条；随后“刷新按钮”按 after_id 增量拉取
 *   - 发送消息：POST 返回后立即追加渲染，不依赖刷新；按消息 id 去重
 *   - 明暗主题与主题色：Theme（core.js），外观面板可切换
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'app', chat: 0, site: 'IM Chat' };
  const R = API_ROUTES;
  const state = {
    isMobile: window.innerWidth < 768,
    me: null,
    mode: 'main',            // main 聊天 | settings 设置
    settingsTab: 'account',  // account | appearance | about
    conversations: [],
    selectedId: 0,           // 当前会话好友 id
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

  /** 打开某好友的会话：首次加载最近 50 条 */
  async function openChat(peerId) {
    const conv = state.conversations.find((c) => Number(c.id) === Number(peerId));
    if (!conv) {
      toast('未找到该会话，对方可能不是你的好友', 'error');
      return;
    }
    state.selectedId = Number(peerId);
    state.draft = '';
    try {
      const data = await api(R.messages, { query: { peer_id: state.selectedId, limit: 50 } });
      state.messages = [];
      state.msgIds = new Set();
      state.lastId = 0;
      (data.messages || []).forEach(appendMessage);   // appendMessage 内部按 id 去重
      render();
      markRead();
      scrollToBottom(false);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 标记会话已读（is_read 字段；同时清除列表未读角标） */
  async function markRead() {
    if (!state.selectedId) return;
    try {
      await api(R.messagesRead, { method: 'POST', body: { peer_id: state.selectedId } });
      const c = state.conversations.find((x) => Number(x.id) === state.selectedId);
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
        const data = await api(R.messages, {
          query: { peer_id: state.selectedId, after_id: state.lastId, limit: 200 },
        });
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
      const data = await api(R.messages, {
        method: 'POST',
        body: { peer_id: state.selectedId, content: text, client_msg_id: genClientId() },
      });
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
    const c = state.conversations.find((x) => Number(x.id) === Number(m.receiver_id));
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

  /* ================= 渲染：PC ================= */

  function convItem(c) {
    const active = Number(c.id) === state.selectedId;
    return `
      <div class="list-item ${active ? 'active' : ''}" data-chat="${c.id}">
        <div class="avatar">
          <img src="${esc(avatarUrl(c))}" alt="${esc(c.username)}">
          ${Number(c.unread) > 0 ? `<span class="badge">${Number(c.unread)}</span>` : ''}
        </div>
        <div class="info">
          <div class="row">
            <span class="name" title="@${esc(c.userid)}">${esc(c.username)}</span>
            <span class="time">${fmtTime(c.last_time)}</span>
          </div>
          <div class="msg">${c.last_content ? esc(c.last_content) : '开始聊天吧'}</div>
        </div>
      </div>
    `;
  }

  function renderMainList() {
    return `
      <div class="col-header"><h2>${esc(boot.site || 'IM Chat')}</h2></div>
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
    box.innerHTML = state.messages.map((m) => `
      <div class="bubble-row ${Number(m.sender_id) === state.me.id ? 'me' : 'other'}">
        <div class="bubble" title="${esc(fmtFullTime(m.created_at))}">${esc(m.content)}</div>
      </div>
    `).join('');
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
      <div class="content-header">
        <span class="title">${esc(state.peer ? state.peer.username : '')}</span>
        <span class="spacer"></span>
        <button class="icon-button tonal" id="refresh-btn" title="刷新消息" style="width:40px;height:40px;">
          <span class="refresh-spin-target">${icon('refresh', 22)}</span>
        </button>
      </div>
      <div class="messages">${state.messages.map((m) => `
        <div class="bubble-row ${Number(m.sender_id) === state.me.id ? 'me' : 'other'}">
          <div class="bubble" title="${esc(fmtFullTime(m.created_at))}">${esc(m.content)}</div>
        </div>
      `).join('')}</div>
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
              <div class="msg">创建用户、封禁与解封</div>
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
        <div class="about-row"><span>版本</span><span class="value">1.0.0</span></div>
        <div class="about-row"><span>技术栈</span><span class="value">PHP 8.4 + MySQL</span></div>
        <div class="section-title">说明</div>
        <div class="about-row"><span>消息获取</span><span class="value">手动刷新（第一阶段）</span></div>
        <div class="about-row"><span>头像</span><span class="value">统一默认头像（预留）</span></div>
      </div>
    `;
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

    app.innerHTML = `<div class="pc">${railHTML}<div class="list-col">${listHTML}</div><div class="content">${contentHTML}</div></div>`;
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

    // 聊天区：刷新 / 发送 / 输入
    const refreshBtn = document.getElementById('refresh-btn');
    if (refreshBtn) refreshBtn.onclick = refresh;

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
  }

  function bindConvListEvents() {
    document.querySelectorAll('#conv-list [data-chat]').forEach((el) => {
      el.onclick = () => openChat(Number(el.dataset.chat));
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
                <div class="m-chat-item" data-chat="${c.id}">
                  <div class="avatar">
                    <img src="${esc(avatarUrl(c))}" alt="${esc(c.username)}">
                    ${Number(c.unread) > 0 ? `<span class="badge">${Number(c.unread)}</span>` : ''}
                  </div>
                  <div class="info">
                    <div class="row">
                      <span class="name" title="@${esc(c.userid)}">${esc(c.username)}</span>
                      <span class="time">${fmtTime(c.last_time)}</span>
                    </div>
                    <div class="msg">${c.last_content ? esc(c.last_content) : '开始聊天吧'}</div>
                  </div>
                </div>
              `).join('')}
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
        el.onclick = () => openMobileChat(Number(el.dataset.chat));
      });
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
  }

  /** 移动端打开会话 */
  async function openMobileChat(peerId) {
    const conv = state.conversations.find((c) => Number(c.id) === Number(peerId));
    if (!conv) { toast('未找到该会话', 'error'); return; }
    state.selectedId = Number(peerId);
    state.draft = '';
    try {
      const data = await api(R.messages, { query: { peer_id: state.selectedId, limit: 50 } });
      state.messages = [];
      state.msgIds = new Set();
      state.lastId = 0;
      (data.messages || []).forEach(appendMessage);
      state.mobileView = 'chat';
      render();
      markRead();
      scrollToBottom(false);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function renderMobileChatDetail() {
    const peer = state.conversations.find((c) => Number(c.id) === state.selectedId);
    app.innerHTML = `
      <div class="mobile">
        <div class="m-chat-detail">
          <div class="top-bar">
            <button class="back-btn" id="m-back">${icon('back')}</button>
            <span class="title" style="margin-left:52px;">${peer ? esc(peer.username) : ''}</span>
            <button class="action-btn" id="m-refresh" title="刷新消息">
              <span class="refresh-spin-target">${icon('refresh')}</span>
            </button>
          </div>
          <div class="m-messages">${state.messages.map((m) => `
            <div class="bubble-row ${Number(m.sender_id) === state.me.id ? 'me' : 'other'}">
              <div class="bubble" title="${esc(fmtFullTime(m.created_at))}">${esc(m.content)}</div>
            </div>
          `).join('')}</div>
          <div class="input-area">
            <div class="input-field">
              <textarea id="msg-input" rows="1" placeholder="输入消息，Enter 发送">${esc(state.draft)}</textarea>
            </div>
            <button class="icon-button" id="send-btn" title="发送">${icon('send')}</button>
          </div>
        </div>
      </div>
    `;

    document.getElementById('m-back').onclick = () => {
      state.mobileView = 'list';
      state.selectedId = 0;
      render();
    };
    document.getElementById('m-refresh').onclick = refresh;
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
  }

  /* 移动端刷新按钮（复用 refresh()，消息区为 .m-messages） */
  const _origRenderMessagesArea = renderMessagesArea;
  renderMessagesArea = function () {
    if (state.isMobile && state.mobileView === 'chat') {
      const box = document.querySelector('.m-messages');
      if (box) {
        box.innerHTML = state.messages.map((m) => `
          <div class="bubble-row ${Number(m.sender_id) === state.me.id ? 'me' : 'other'}">
            <div class="bubble" title="${esc(fmtFullTime(m.created_at))}">${esc(m.content)}</div>
          </div>
        `).join('');
      }
      return;
    }
    _origRenderMessagesArea();
  };

  function render() {
    if (state.isMobile) renderMobile();
    else renderPC();
  }

  /* ================= 启动 ================= */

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
    // 深链：index.php?chat={id} 直接打开会话
    if (boot.chat) {
      await openChat(Number(boot.chat));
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
