/* ============================================================
 * IM Chat · 通讯录（好友系统）
 *
 * 左栏三个入口（PC）：
 *   1. 新朋友  —— 独立页面：上半部分展示「收到的邀请」（接受/拒绝），
 *                下半部分展示「我发出的邀请」（等待对方处理）
 *   2. 添加好友 —— 独立页面：搜索框（按用户ID/用户名/邮箱）+ 搜索结果发邀请
 *   3. 我的好友 —— 点击好友进入单聊（index.php?chat={id}）
 * 移动端：通讯录主页为入口列表，点入口进入对应子页（带返回按钮）。
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'friends', site: 'IM Chat', rewrite: false };
  const R = API_ROUTES;
  const state = {
    isMobile: window.innerWidth < 768,
    me: null,
    view: 'new',      // PC 右栏页面：new 新朋友 | add 添加好友
    mobileView: 'main',  // 移动端：main 通讯录主页 | new 新朋友 | add 添加好友
    incoming: [],     // 收到的待处理邀请
    outgoing: [],     // 我发出的待处理邀请
    friends: [],      // 我的好友
    q: '',            // 添加好友搜索关键字
    results: null,    // 搜索结果（null = 未搜索）
    searching: false,
    badges: { unread: 0, requests: 0 },   // 全局红点角标（v1.3）
  };
  const app = document.getElementById('app');

  /* ================= 数据加载 ================= */

  async function loadAll() {
    try {
      const [incoming, outgoing, friends] = await Promise.all([
        api(R.friendIncoming),
        api(R.friendOutgoing),
        api(R.friends),
      ]);
      state.incoming = incoming.list || [];
      state.outgoing = outgoing.list || [];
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

  /** 搜索用户（用户ID/用户名/邮箱，后端已标注关系状态） */
  async function searchUsers() {
    const q = state.q.trim();
    if (!q) { state.results = null; renderResultArea(); return; }
    state.searching = true;
    renderResultArea();
    try {
      const data = await api(R.userSearch, { query: { q } });
      state.results = data.list || [];
    } catch (e) {
      toast(e.message, 'error');
      state.results = [];
    } finally {
      state.searching = false;
      renderResultArea();
    }
  }

  /** 全局红点角标（消息页未读 + 新朋友邀请数，v1.3） */
  async function loadBadges() {
    try {
      state.badges = await api(R.badges);
    } catch (e) { /* 静默 */ }
  }

  function renderBadges() {
    renderBadgeCount(document.getElementById('rail-badge-chat'), state.badges.unread);
    renderBadgeCount(document.getElementById('rail-badge-contacts'), state.badges.requests);
    renderBadgeCount(document.getElementById('nav-badge-chat'), state.badges.unread);
    renderBadgeCount(document.getElementById('nav-badge-contacts'), state.badges.requests);
  }

  /**
   * 异步同步（v1.3）：定时轮询刷新邀请与角标。
   * 新邀请到达时新朋友入口自动出红点，无需手动刷新；页面隐藏时暂停。
   */
  let pollTimer = null;
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const [incoming, outgoing, friends] = await Promise.all([
          api(R.friendIncoming),
          api(R.friendOutgoing),
          api(R.friends),
        ]);
        const nextIn = incoming.list || [];
        const nextOut = outgoing.list || [];
        const nextFriends = friends.list || [];
        // 内容无变化时只刷角标，不整页重绘（避免打断搜索输入）
        const changed = nextIn.length !== state.incoming.length
          || nextOut.length !== state.outgoing.length
          || nextFriends.length !== state.friends.length;
        state.incoming = nextIn;
        state.outgoing = nextOut;
        state.friends = nextFriends;
        await loadBadges();
        if (changed && !(document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName))) {
          render();
        } else {
          renderBadges();
        }
      } catch (e) {
        if (e.status === 401 || e.code === 40310) { redirectToLogin(e.code === 40310); return; }
        /* 其余错误静默，下轮重试 */
      }
    }, 5000);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) render();
    });
  }

  /** 接受好友邀请 */
  async function acceptRequest(requestId) {
    try {
      await api(R.friendAccept(requestId), { method: 'POST' });
      toast('已添加好友', 'success');
      await loadAll();
      render();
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
      render();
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
      render();                  // 邀请成功后同步刷新「新朋友」页的我发出的邀请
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

  /** 搜索结果项：展示名 + @登录ID · 邮箱 + 明信片 / 邀请操作 */
  function searchResultItem(u) {
    return `
      <div class="list-item" style="cursor:default;">
        <div class="avatar"><img src="${esc(avatarUrl(u))}" alt="${esc(u.username)}" data-postcard-user="${u.id}"></div>
        <div class="info">
          <div class="row"><span class="name">${esc(u.username)}</span></div>
          <div class="msg" title="${esc(u.email)}">@${esc(u.userid)} · ${esc(u.email)}</div>
        </div>
        <div class="item-actions">
          <button class="md-btn small tonal" data-action="postcard" data-id="${u.id}">明信片</button>
          ${userActionBtn(u)}
        </div>
      </div>
    `;
  }

  /** 收到的邀请项（新朋友页上半部分） */
  function incomingItem(r) {
    return `
      <div class="list-item" style="cursor:default;">
        <div class="avatar"><img src="${esc(avatarUrl(r))}" alt="${esc(r.username)}"></div>
        <div class="info">
          <div class="row"><span class="name">${esc(r.username)}</span><span class="time">${fmtTime(r.created_at)}</span></div>
          <div class="msg" title="${esc(r.email)}">@${esc(r.userid)} 想添加你为好友</div>
        </div>
        <div class="item-actions">
          <button class="md-btn small tonal" data-action="accept" data-req="${r.id}">接受</button>
          <button class="md-btn small text danger" data-action="reject" data-req="${r.id}">拒绝</button>
        </div>
      </div>
    `;
  }

  /** 我发出的邀请项（新朋友页下半部分） */
  function outgoingItem(r) {
    return `
      <div class="list-item" style="cursor:default;">
        <div class="avatar"><img src="${esc(avatarUrl(r))}" alt="${esc(r.username)}"></div>
        <div class="info">
          <div class="row"><span class="name">${esc(r.username)}</span><span class="time">${fmtTime(r.created_at)}</span></div>
          <div class="msg" title="${esc(r.email)}">已向 @${esc(r.userid)} 发出邀请，等待对方处理</div>
        </div>
        <div class="item-actions"><span class="chip pending">等待处理</span></div>
      </div>
    `;
  }

  function friendItem(f) {
    return `
      <div class="list-item" data-friend="${f.id}">
        <div class="avatar"><img src="${esc(avatarUrl(f))}" alt="${esc(f.username)}" data-postcard-user="${f.id}"></div>
        <div class="info">
          <div class="row"><span class="name">${esc(f.username)}</span></div>
          <div class="msg">@${esc(f.userid)}${Number(f.is_banned) === 1 ? ' · 账号已被封禁' : ''}</div>
        </div>
        <div class="item-actions">
          <button class="md-btn small tonal" data-action="postcard" data-id="${f.id}">明信片</button>
        </div>
        <span class="trailing" style="color:var(--md-on-surface-variant);">${icon('chevron', 20)}</span>
      </div>
    `;
  }

  /** 空状态 */
  function emptyState(iconName, text) {
    return `
      <div class="empty-state">
        <div class="big">${icon(iconName, 44)}</div>
        <div>${esc(text)}</div>
      </div>
    `;
  }

  /* ================= PC：左栏（入口 + 好友） ================= */

  function leftListHTML() {
    const badge = state.incoming.length > 0
      ? `<span class="count-badge">${state.incoming.length}</span>` : '';
    return `
      <div class="list-item entry ${state.view === 'new' ? 'active' : ''}" data-entry="new">
        <div class="icon-box">${icon('notif')}</div>
        <div class="info">
          <div class="name">新朋友</div>
          <div class="msg">有人向你发送好友邀请</div>
        </div>
        ${badge}
      </div>
      <div class="list-item entry ${state.view === 'add' ? 'active' : ''}" data-entry="add">
        <div class="icon-box">${icon('person_add')}</div>
        <div class="info">
          <div class="name">添加好友</div>
          <div class="msg">搜索用户并邀请</div>
        </div>
      </div>
      <div class="list-section-label">我的好友（${state.friends.length}）</div>
      ${state.friends.length === 0
        ? '<div style="padding:8px 16px;color:var(--md-on-surface-variant);font-size:13px;">还没有好友，点击上方「添加好友」邀请一位吧</div>'
        : state.friends.map(friendItem).join('')}
    `;
  }

  /* ================= PC：右栏（按入口切换） ================= */

  function newFriendsPanelHTML() {
    return `
      <div class="mgmt-header"><span class="title">新朋友</span></div>
      <div class="mgmt-body">
        <div class="list-section-label" style="padding-left:0;">收到的邀请（${state.incoming.length}）</div>
        ${state.incoming.length === 0
          ? '<div style="padding:8px 0 16px;color:var(--md-on-surface-variant);font-size:14px;">暂无好友邀请，别人邀请你时会出现在这里</div>'
          : `<div class="list-items" style="padding:0;">${state.incoming.map(incomingItem).join('')}</div>`}
        <div class="list-section-label" style="padding-left:0;margin-top:12px;">我发出的邀请（${state.outgoing.length}）</div>
        ${state.outgoing.length === 0
          ? '<div style="padding:8px 0 16px;color:var(--md-on-surface-variant);font-size:14px;">还没有发出邀请，去「添加好友」邀请别人吧</div>'
          : `<div class="list-items" style="padding:0;">${state.outgoing.map(outgoingItem).join('')}</div>`}
      </div>
    `;
  }

  function addFriendPanelHTML() {
    return `
      <div class="mgmt-header"><span class="title">添加好友</span></div>
      <div class="mgmt-search-row">
        <div class="search-field">
          ${icon('search')}
          <input id="invite-search" placeholder="输入用户ID / 用户名 / 邮箱搜索" value="${esc(state.q)}">
        </div>
        <button class="md-btn filled" id="invite-search-btn">${state.searching ? '搜索中…' : '搜索'}</button>
      </div>
      <div class="mgmt-body" id="invite-results">
        ${inviteResultsHTML()}
      </div>
    `;
  }

  function inviteResultsHTML() {
    if (state.searching) {
      return '<div style="padding:24px;color:var(--md-on-surface-variant);font-size:14px;">搜索中…</div>';
    }
    if (state.results === null) {
      return emptyState('person_add', '输入用户ID / 用户名 / 邮箱搜索用户，发送好友邀请');
    }
    if (state.results.length === 0) {
      return emptyState('search', '没有找到匹配的用户');
    }
    return `
      <div class="list-section-label" style="padding-left:0;">搜索结果（${state.results.length}）</div>
      <div class="list-items" style="padding:0;">
        ${state.results.map(searchResultItem).join('')}
      </div>
    `;
  }

  function renderPC() {
    app.innerHTML = `
      <div class="pc">
        <div class="nav-rail">
          <img class="me" src="${esc(avatarUrl(state.me))}" alt="me" id="rail-me" title="我的明信片">
          <button class="rail-item" id="rail-chat" title="聊天">
            <span class="indicator">${icon('chat')}</span>
            <span class="rail-badge" id="rail-badge-chat"></span>
          </button>
          <button class="rail-item active" title="通讯录">
            <span class="indicator">${icon('contacts')}</span>
            <span class="rail-badge" id="rail-badge-contacts"></span>
          </button>
          <div class="spacer"></div>
          <button class="rail-item" id="rail-settings" title="设置（在聊天页）"><span class="indicator">${icon('settings')}</span></button>
        </div>
        <div class="list-col">
          <div class="col-header"><h2>通讯录</h2></div>
          <div class="list-items" id="left-list">${leftListHTML()}</div>
        </div>
        <div class="content">
          ${state.view === 'new' ? newFriendsPanelHTML() : addFriendPanelHTML()}
        </div>
      </div>
    `;
    renderBadges();
    bindEvents();
  }

  /** 局部刷新：搜索后只更新结果区，不重绘搜索框（保持焦点） */
  function renderResultArea() {
    const results = document.getElementById('invite-results');
    if (results) results.innerHTML = inviteResultsHTML();
    const mResults = document.getElementById('m-invite-results');
    if (mResults) mResults.innerHTML = mSearchResultsHTML();
    bindListActions();
  }

  /* ================= 移动端 ================= */

  function renderMobile() {
    if (state.mobileView === 'new') return renderMobileNew();
    if (state.mobileView === 'add') return renderMobileAdd();
    renderMobileMain();
  }

  /** 通讯录主页：入口列表 + 好友 */
  function renderMobileMain() {
    const badge = state.incoming.length > 0
      ? `<span class="count-badge">${state.incoming.length}</span>` : '';
    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar centered"><span class="title">通讯录</span></div>
        <div class="mobile-content">
          <div class="scroll-area">
            <div class="m-list-section" style="padding-top:8px;">
              <div class="m-list-item" data-entry="new">
                <div class="leading-icon icon-box" style="width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;">${icon('notif')}</div>
                <span class="label">新朋友<br><span style="font-size:12px;color:var(--md-on-surface-variant);">有人向你发送好友邀请</span></span>
                <span class="trailing" style="display:flex;align-items:center;gap:8px;">${badge}${icon('chevron')}</span>
              </div>
              <div class="m-list-item" data-entry="add">
                <div class="leading-icon icon-box" style="width:40px;height:40px;border-radius:12px;display:flex;align-items:center;justify-content:center;">${icon('person_add')}</div>
                <span class="label">添加好友<br><span style="font-size:12px;color:var(--md-on-surface-variant);">搜索用户并邀请</span></span>
                <span class="trailing">${icon('chevron')}</span>
              </div>
            </div>
            <div class="m-list-section">
              <div class="list-section-label" style="padding:8px 16px 4px;">我的好友（${state.friends.length}）</div>
              ${state.friends.length === 0
                ? '<div style="padding:4px 16px 8px;color:var(--md-on-surface-variant);font-size:13px;">还没有好友，点击上方「添加好友」邀请一位吧</div>'
                : state.friends.map((f) => `
                    <div class="m-list-item" data-friend="${f.id}">
                      <div class="leading-icon" style="width:44px;height:44px;border-radius:50%;overflow:hidden;">
                        <img src="${esc(avatarUrl(f))}" style="width:100%;height:100%;object-fit:cover;">
                      </div>
                      <span class="label">${esc(f.username)}<br><span style="font-size:12px;color:var(--md-on-surface-variant);">@${esc(f.userid)}</span></span>
                      <span class="trailing">${icon('chevron')}</span>
                    </div>
                  `).join('')}
            </div>
            <div style="height:24px;"></div>
          </div>
        </div>
        <div class="nav-bar">
          <button class="nav-bar-item" data-nav="app">
            <span class="icon-wrap">${icon('chat')}<span class="rail-badge nav-badge" id="nav-badge-chat"></span></span><span class="label">消息</span>
          </button>
          <button class="nav-bar-item active">
            <span class="icon-wrap">${icon('contacts')}<span class="rail-badge nav-badge" id="nav-badge-contacts"></span></span><span class="label">通讯录</span>
          </button>
          <button class="nav-bar-item" data-nav="app">
            <span class="icon-wrap">${icon('me')}</span><span class="label">我</span>
          </button>
        </div>
      </div>
    `;
    renderBadges();
    bindEvents();
  }

  /** 子页：新朋友（收到的邀请在上，我发出的邀请在下） */
  function renderMobileNew() {
    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar">
          <button class="back-btn" data-entry="back">${icon('back')}</button>
          <span class="title" style="margin-left:52px;">新朋友</span>
        </div>
        <div class="mobile-content">
          <div class="scroll-area" style="padding:12px 16px;">
            <div class="list-section-label" style="padding:8px 0 4px;">收到的邀请（${state.incoming.length}）</div>
            ${state.incoming.length === 0
              ? '<div style="padding:8px 0;color:var(--md-on-surface-variant);font-size:13px;">暂无好友邀请，别人邀请你时会出现在这里</div>'
              : state.incoming.map((r) => `
                  <div class="m-list-item" style="cursor:default;">
                    <div class="leading-icon" style="width:44px;height:44px;border-radius:50%;overflow:hidden;">
                      <img src="${esc(avatarUrl(r))}" style="width:100%;height:100%;object-fit:cover;">
                    </div>
                    <span class="label">${esc(r.username)}<br><span style="font-size:12px;color:var(--md-on-surface-variant);">@${esc(r.userid)} · ${fmtTime(r.created_at)}</span></span>
                    <span class="trailing" style="display:flex;gap:6px;">
                      <button class="md-btn small tonal" data-action="accept" data-req="${r.id}">接受</button>
                      <button class="md-btn small text danger" data-action="reject" data-req="${r.id}">拒绝</button>
                    </span>
                  </div>
                `).join('')}
            <div class="list-section-label" style="padding:16px 0 4px;">我发出的邀请（${state.outgoing.length}）</div>
            ${state.outgoing.length === 0
              ? '<div style="padding:8px 0;color:var(--md-on-surface-variant);font-size:13px;">还没有发出邀请</div>'
              : state.outgoing.map((r) => `
                  <div class="m-list-item" style="cursor:default;">
                    <div class="leading-icon" style="width:44px;height:44px;border-radius:50%;overflow:hidden;">
                      <img src="${esc(avatarUrl(r))}" style="width:100%;height:100%;object-fit:cover;">
                    </div>
                    <span class="label">${esc(r.username)}<br><span style="font-size:12px;color:var(--md-on-surface-variant);">已向 @${esc(r.userid)} 发出邀请</span></span>
                    <span class="trailing"><span class="chip pending">等待处理</span></span>
                  </div>
                `).join('')}
            <div style="height:24px;"></div>
          </div>
        </div>
      </div>
    `;
    bindEvents();
  }

  /** 子页：添加好友（搜索框 + 搜索结果发邀请） */
  function renderMobileAdd() {
    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar">
          <button class="back-btn" data-entry="back">${icon('back')}</button>
          <span class="title" style="margin-left:52px;">添加好友</span>
        </div>
        <div class="mobile-content">
          <div class="scroll-area" style="padding:12px 16px;">
            <div class="search-field" style="margin-bottom:12px;">
              ${icon('search')}
              <input id="invite-search" placeholder="输入用户ID / 用户名 / 邮箱搜索" value="${esc(state.q)}">
            </div>
            <button class="md-btn filled block" id="invite-search-btn" style="margin-bottom:8px;">${state.searching ? '搜索中…' : '搜索'}</button>
            <div id="m-invite-results">${mSearchResultsHTML()}</div>
            <div style="height:24px;"></div>
          </div>
        </div>
      </div>
    `;
    bindEvents();
  }

  function mSearchResultsHTML() {
    if (state.searching) return '<div style="padding:8px 0;color:var(--md-on-surface-variant);font-size:13px;">搜索中…</div>';
    if (!state.results) return '<div style="padding:4px 0 8px;color:var(--md-on-surface-variant);font-size:13px;">搜索用户ID / 用户名 / 邮箱后发送好友邀请</div>';
    if (state.results.length === 0) return '<div style="padding:4px 0 8px;color:var(--md-on-surface-variant);font-size:13px;">没有找到匹配的用户</div>';
    return state.results.map((u) => `
      <div class="m-list-item" style="cursor:default;">
        <div class="leading-icon" style="width:44px;height:44px;border-radius:50%;overflow:hidden;">
          <img src="${esc(avatarUrl(u))}" style="width:100%;height:100%;object-fit:cover;" data-postcard-user="${u.id}">
        </div>
        <span class="label">${esc(u.username)}<br><span style="font-size:12px;color:var(--md-on-surface-variant);">@${esc(u.userid)} · ${esc(u.email)}</span></span>
        <span class="trailing" style="display:flex;gap:6px;">
          <button class="md-btn small tonal" data-action="postcard" data-id="${u.id}">明信片</button>
          ${userActionBtn(u, true)}
        </span>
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
    // 明信片（搜索结果 / 好友行，v1.3）
    app.querySelectorAll('[data-action="postcard"]').forEach((el) => {
      el.onclick = (e) => { e.stopPropagation(); Postcard.show('user', Number(el.dataset.id)); };
    });
    // 点击好友 → 进入聊天
    app.querySelectorAll('[data-friend]').forEach((el) => {
      el.onclick = () => { location.href = PAGE_URL.chat(el.dataset.friend); };
    });
  }

  function bindEvents() {
    bindListActions();

    // 左栏入口 / 移动端入口：new 新朋友 | add 添加好友（PC 切右栏，移动端切子页）
    app.querySelectorAll('[data-entry]').forEach((el) => {
      const v = el.dataset.entry;
      el.onclick = () => {
        if (v === 'back') {          // 移动端子页返回
          state.mobileView = 'main';
        } else if (state.isMobile) {
          state.mobileView = v;
        } else {
          state.view = v;            // PC 切换右栏页面
        }
        render();
      };
    });

    const railChat = document.getElementById('rail-chat');
    if (railChat) railChat.onclick = () => { location.href = PAGE_URL.app; };
    const railSettings = document.getElementById('rail-settings');
    if (railSettings) railSettings.onclick = () => { location.href = PAGE_URL.app; };
    const railMe = document.getElementById('rail-me');
    if (railMe) railMe.onclick = () => { Postcard.show('user', state.me.id); };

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
    await loadBadges();
    render();
    // 邀请与角标轮询同步（v1.3）
    startPolling();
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
