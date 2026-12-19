/* ============================================================
 * IM Chat · 通讯录（好友系统）
 * 两个入口：
 *   1. 新朋友 —— 查看别人发给我的好友邀请，可接受或拒绝
 *   2. 邀请好友 —— 按用户名或邮箱搜索用户，发送好友邀请
 * 成为好友后点击好友项进入单聊（index.php?chat={id}）
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'friends', site: 'IM Chat' };
  const R = API_ROUTES;
  const state = {
    isMobile: window.innerWidth < 768,
    me: null,
    incoming: [],     // 别人发给我的待处理邀请
    friends: [],      // 我的好友
    q: '',            // 邀请搜索关键字
    results: null,    // 搜索结果（null = 未搜索）
    searching: false,
  };
  const app = document.getElementById('app');

  /* ================= 数据加载 ================= */

  async function loadAll() {
    try {
      const [incoming, friends] = await Promise.all([
        api(R.friendIncoming),
        api(R.friends),
      ]);
      state.incoming = incoming.list || [];
      state.friends = friends.list || [];
    } catch (e) {
      if (e.status === 401 || e.status === 403) return redirectToLogin(e.code === 40310);
      toast(e.message, 'error');
    }
  }

  async function loadMe() {
    try {
      const data = await api(R.me);
      state.me = data.user;
    } catch (e) {
      redirectToLogin(e.code === 40310);
      throw e;
    }
  }

  /** 搜索用户（用户名或邮箱，后端已标注关系状态） */
  async function searchUsers() {
    const q = state.q.trim();
    if (!q) { state.results = null; renderLists(); return; }
    state.searching = true;
    renderLists();
    try {
      const data = await api(R.userSearch, { query: { q } });
      state.results = data.list || [];
    } catch (e) {
      toast(e.message, 'error');
      state.results = [];
    } finally {
      state.searching = false;
      renderLists();
    }
  }

  /** 接受好友邀请 */
  async function acceptRequest(requestId) {
    try {
      await api(R.friendAccept(requestId), { method: 'POST' });
      toast('已添加好友', 'success');
      await loadAll();
      renderLists();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 拒绝好友邀请 */
  async function rejectRequest(requestId) {
    try {
      await api(R.friendReject(requestId), { method: 'POST' });
      toast('已拒绝好友请求', 'success');
      await loadAll();
      renderLists();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 发送好友邀请 */
  async function invite(userId) {
    try {
      const data = await api(R.friendRequest, { method: 'POST', body: { user_id: userId } });
      // status=accepted 表示对方已先邀请过我，自动互认
      toast(data.status === 'accepted' ? '对方已邀请过你，已自动成为好友' : '好友邀请已发送', 'success');
      await loadAll();
      if (state.results) await searchUsers();   // 刷新搜索结果里的状态标签
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /* ================= 渲染片段 ================= */

  function relationBadge(u) {
    if (u.relation === 'friends') return '<span class="chip active">已是好友</span>';
    if (u.relation === 'pending_out') return '<span class="chip pending">已邀请</span>';
    if (u.relation === 'pending_in') return '<span class="chip pending">对方邀请了你</span>';
    return '';
  }

  function userActionBtn(u, small) {
    const cls = small ? 'md-btn small' : 'md-btn small';
    if (u.relation === 'friends') return relationBadge(u);
    if (u.relation === 'pending_out') return relationBadge(u);
    if (u.relation === 'pending_in') {
      return `<button class="${cls} filled" data-action="accept-in" data-req="${u.request_id}">接受</button>`;
    }
    return `<button class="${cls} tonal" data-action="invite" data-id="${u.id}">${icon('person_add', 16)} 邀请</button>`;
  }

  function searchResultItem(u) {
    return `
      <div class="list-item" style="cursor:default;">
        <div class="avatar"><img src="${esc(avatarUrl(u))}" alt="${esc(u.username)}"></div>
        <div class="info">
          <div class="row"><span class="name">${esc(u.username)}</span></div>
          <div class="msg">${esc(u.email)}</div>
        </div>
        <div class="item-actions">${userActionBtn(u)}</div>
      </div>
    `;
  }

  function incomingItem(r) {
    return `
      <div class="list-item" style="cursor:default;">
        <div class="avatar"><img src="${esc(avatarUrl(r))}" alt="${esc(r.username)}"></div>
        <div class="info">
          <div class="row"><span class="name">${esc(r.username)}</span><span class="time">${fmtTime(r.created_at)}</span></div>
          <div class="msg">${esc(r.email)}</div>
        </div>
        <div class="item-actions">
          <button class="md-btn small tonal" data-action="accept" data-req="${r.id}">接受</button>
          <button class="md-btn small text danger" data-action="reject" data-req="${r.id}">拒绝</button>
        </div>
      </div>
    `;
  }

  function friendItem(f) {
    return `
      <div class="list-item" data-friend="${f.id}">
        <div class="avatar"><img src="${esc(avatarUrl(f))}" alt="${esc(f.username)}"></div>
        <div class="info">
          <div class="row"><span class="name">${esc(f.username)}</span></div>
          <div class="msg">${Number(f.is_banned) === 1 ? '账号已被封禁' : '发消息'}</div>
        </div>
        <span class="trailing" style="color:var(--md-on-surface-variant);">${icon('chevron', 20)}</span>
      </div>
    `;
  }

  /* ================= 渲染：PC ================= */

  function renderPC() {
    app.innerHTML = `
      <div class="pc">
        <div class="nav-rail">
          <img class="me" src="${esc(avatarUrl(state.me))}" alt="me">
          <button class="rail-item" id="rail-chat" title="聊天"><span class="indicator">${icon('chat')}</span></button>
          <button class="rail-item active" title="通讯录"><span class="indicator">${icon('contacts')}</span></button>
          <div class="spacer"></div>
          <button class="rail-item" id="rail-settings" title="设置（在聊天页）"><span class="indicator">${icon('settings')}</span></button>
        </div>
        <div class="list-col">
          <div class="col-header"><h2>通讯录</h2></div>
          <div class="list-items" id="left-list">${leftListHTML()}</div>
        </div>
        <div class="content">
          <div class="mgmt-header">
            <span class="title">邀请好友</span>
          </div>
          <div class="mgmt-search-row">
            <div class="search-field">
              ${icon('search')}
              <input id="invite-search" placeholder="输入用户名或邮箱搜索用户" value="${esc(state.q)}">
            </div>
            <button class="md-btn filled" id="invite-search-btn">${state.searching ? '搜索中…' : '搜索'}</button>
          </div>
          <div class="mgmt-body" id="invite-results">
            ${inviteResultsHTML()}
          </div>
        </div>
      </div>
    `;
    bindEvents();
  }

  function leftListHTML() {
    return `
      <div class="list-section-label">新朋友（${state.incoming.length}）</div>
      ${state.incoming.length === 0
        ? '<div style="padding:8px 16px;color:var(--md-on-surface-variant);font-size:13px;">暂无好友邀请</div>'
        : state.incoming.map(incomingItem).join('')}
      <div class="list-section-label">我的好友（${state.friends.length}）</div>
      ${state.friends.length === 0
        ? '<div style="padding:8px 16px;color:var(--md-on-surface-variant);font-size:13px;">还没有好友，用右侧搜索邀请一位吧</div>'
        : state.friends.map(friendItem).join('')}
    `;
  }

  function inviteResultsHTML() {
    if (state.searching) {
      return '<div style="padding:24px;color:var(--md-on-surface-variant);font-size:14px;">搜索中…</div>';
    }
    if (state.results === null) {
      return `
        <div class="empty-state">
          <div class="big">${icon('person_add', 44)}</div>
          <div>输入用户名或邮箱搜索用户，发送好友邀请</div>
        </div>
      `;
    }
    if (state.results.length === 0) {
      return `
        <div class="empty-state">
          <div class="big">${icon('search', 44)}</div>
          <div>没有找到匹配的用户</div>
        </div>
      `;
    }
    return `
      <div class="list-section-label">搜索结果（${state.results.length}）</div>
      <div class="list-items" style="padding:0;">
        ${state.results.map(searchResultItem).join('')}
      </div>
    `;
  }

  /** 局部刷新左栏与搜索结果（不重绘输入框，保持焦点） */
  function renderLists() {
    const left = document.getElementById('left-list');
    if (left) left.innerHTML = leftListHTML();
    const results = document.getElementById('invite-results');
    if (results) results.innerHTML = inviteResultsHTML();
    bindListActions();
  }

  /* ================= 渲染：移动端 ================= */

  function renderMobile() {
    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar centered"><span class="title">通讯录</span></div>
        <div class="mobile-content">
          <div class="scroll-area">
            <div class="m-list-section" style="padding:12px 16px 0;">
              <div class="search-field">
                ${icon('search')}
                <input id="invite-search" placeholder="输入用户名或邮箱搜索用户" value="${esc(state.q)}">
              </div>
            </div>
            <div class="m-list-section">
              <div class="list-section-label" style="padding:8px 16px 4px;">新朋友（${state.incoming.length}）</div>
              ${state.incoming.length === 0
                ? '<div style="padding:4px 16px 8px;color:var(--md-on-surface-variant);font-size:13px;">暂无好友邀请</div>'
                : state.incoming.map((r) => `
                    <div class="m-list-item" style="cursor:default;">
                      <div class="leading-icon" style="width:44px;height:44px;border-radius:50%;overflow:hidden;">
                        <img src="${esc(avatarUrl(r))}" style="width:100%;height:100%;object-fit:cover;">
                      </div>
                      <span class="label">${esc(r.username)}<br><span style="font-size:12px;color:var(--md-on-surface-variant);">${esc(r.email)}</span></span>
                      <span class="trailing" style="display:flex;gap:6px;">
                        <button class="md-btn small tonal" data-action="accept" data-req="${r.id}">接受</button>
                        <button class="md-btn small text danger" data-action="reject" data-req="${r.id}">拒绝</button>
                      </span>
                    </div>
                  `).join('')}
            </div>
            <div class="m-list-section">
              <div class="list-section-label" style="padding:8px 16px 4px;">我的好友（${state.friends.length}）</div>
              ${state.friends.length === 0
                ? '<div style="padding:4px 16px 8px;color:var(--md-on-surface-variant);font-size:13px;">还没有好友</div>'
                : state.friends.map((f) => `
                    <div class="m-list-item" data-friend="${f.id}">
                      <div class="leading-icon" style="width:44px;height:44px;border-radius:50%;overflow:hidden;">
                        <img src="${esc(avatarUrl(f))}" style="width:100%;height:100%;object-fit:cover;">
                      </div>
                      <span class="label">${esc(f.username)}</span>
                      <span class="trailing">${icon('chevron')}</span>
                    </div>
                  `).join('')}
            </div>
            <div class="m-list-section">
              <div class="list-section-label" style="padding:8px 16px 4px;">邀请好友</div>
              <div id="m-invite-results">${mInviteResultsHTML()}</div>
            </div>
            <div style="height:24px;"></div>
          </div>
        </div>
        <div class="nav-bar">
          <button class="nav-bar-item" data-nav="app">
            <span class="icon-wrap">${icon('chat')}</span><span class="label">消息</span>
          </button>
          <button class="nav-bar-item active">
            <span class="icon-wrap">${icon('contacts')}</span><span class="label">通讯录</span>
          </button>
          <button class="nav-bar-item" data-nav="app">
            <span class="icon-wrap">${icon('me')}</span><span class="label">我</span>
          </button>
        </div>
      </div>
    `;
    bindEvents();
  }

  function mInviteResultsHTML() {
    if (state.searching) return '<div style="padding:8px 16px;color:var(--md-on-surface-variant);font-size:13px;">搜索中…</div>';
    if (!state.results) return '<div style="padding:4px 16px 8px;color:var(--md-on-surface-variant);font-size:13px;">搜索后发送好友邀请</div>';
    if (state.results.length === 0) return '<div style="padding:4px 16px 8px;color:var(--md-on-surface-variant);font-size:13px;">没有找到匹配的用户</div>';
    return state.results.map((u) => `
      <div class="m-list-item" style="cursor:default;">
        <div class="leading-icon" style="width:44px;height:44px;border-radius:50%;overflow:hidden;">
          <img src="${esc(avatarUrl(u))}" style="width:100%;height:100%;object-fit:cover;">
        </div>
        <span class="label">${esc(u.username)}<br><span style="font-size:12px;color:var(--md-on-surface-variant);">${esc(u.email)}</span></span>
        <span class="trailing">${userActionBtn(u, true)}</span>
      </div>
    `).join('');
  }

  /* ================= 事件绑定 ================= */

  function bindListActions() {
    // 好友请求：接受 / 拒绝
    app.querySelectorAll('[data-action="accept"]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); acceptRequest(Number(el.dataset.req)); };
    });
    app.querySelectorAll('[data-action="reject"]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); rejectRequest(Number(el.dataset.req)); };
    });
    // 搜索结果中的邀请 / 接受
    app.querySelectorAll('[data-action="invite"]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); invite(Number(el.dataset.id)); };
    });
    app.querySelectorAll('[data-action="accept-in"]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); acceptRequest(Number(el.dataset.req)); };
    });
    // 点击好友 → 进入聊天
    app.querySelectorAll('[data-friend]').forEach((el) => {
      el.onclick = () => { location.href = PAGE_URL.chat(el.dataset.friend); };
    });
  }

  function bindEvents() {
    bindListActions();

    const railChat = document.getElementById('rail-chat');
    if (railChat) railChat.onclick = () => { location.href = PAGE_URL.app; };
    const railSettings = document.getElementById('rail-settings');
    if (railSettings) railSettings.onclick = () => { location.href = PAGE_URL.app; };

    // 搜索（回车或按钮触发）
    const searchInput = document.getElementById('invite-search');
    if (searchInput) {
      searchInput.addEventListener('input', () => { state.q = searchInput.value; });
      searchInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') searchUsers();
      });
    }
    const searchBtn = document.getElementById('invite-search-btn');
    if (searchBtn) searchBtn.onclick = searchUsers;

    // 移动端底部导航
    app.querySelectorAll('[data-nav]').forEach((el) => {
      el.onclick = () => { location.href = PAGE_URL.app; };
    });
  }

  function render() {
    if (state.isMobile) renderMobile();
    else renderPC();
  }

  async function init() {
    try {
      await loadMe();
    } catch (e) { return; }   // loadMe 内部已跳转
    await loadAll();
    render();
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
