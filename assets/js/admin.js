/* ============================================================
 * IM Chat · 管理后台（仅 role=admin 可访问，index.php 已做服务端校验）
 * 功能：创建用户 / 封禁 / 解封 / 用户列表与统计
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'admin', site: 'IM Chat', me: { id: 0, username: '' } };
  const R = API_ROUTES;
  const state = {
    isMobile: window.innerWidth < 768,
    users: [],
    stats: { total: 0, active: 0, banned: 0, admins: 0 },
    dialogOpen: false,
    form: { username: '', email: '', password: '', role: 'user' },
    formError: '',
    creating: false,
  };
  const app = document.getElementById('app');

  /* ================= 数据加载 ================= */

  async function loadUsers() {
    const data = await api(R.adminUsers);
    state.users = data.list || [];
  }

  async function loadStats() {
    const data = await api(R.adminStats);
    state.stats = data.stats || state.stats;
  }

  async function loadAll() {
    try {
      await Promise.all([loadUsers(), loadStats()]);
    } catch (e) {
      if (e.status === 401 || e.status === 403) return redirectToLogin(e.code === 40310);
      toast(e.message, 'error');
    }
  }

  /** 封禁 / 解封（封禁后该账号立即无法登录与发言：接口层每次请求实时校验 is_banned） */
  async function setBan(id, banned) {
    try {
      await api(banned ? R.adminBan(id) : R.adminUnban(id), { method: 'POST' });
      toast(banned ? '已封禁，该账号立即无法登录与发言' : '已解封', 'success');
      await loadAll();
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 创建用户（第一阶段唯一的注册入口：管理员在后台创建） */
  async function createUser() {
    if (state.creating) return;
    const f = state.form;
    state.formError = '';
    // 前端先行校验，最终以后端为准
    if (f.username.trim().length < 2) { state.formError = '用户名至少 2 个字符'; renderDialogError(); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) { state.formError = '邮箱格式不正确'; renderDialogError(); return; }
    if (f.password.length < 6) { state.formError = '密码至少 6 位'; renderDialogError(); return; }

    state.creating = true;
    try {
      await api(R.adminUsers, {
        method: 'POST',
        body: { username: f.username.trim(), email: f.email.trim(), password: f.password, role: f.role },
      });
      toast('用户创建成功：' + f.username.trim(), 'success');
      state.dialogOpen = false;
      state.form = { username: '', email: '', password: '', role: 'user' };
      await loadAll();
      render();
    } catch (e) {
      state.formError = e.message;
      renderDialogError();
    } finally {
      state.creating = false;
    }
  }

  function renderDialogError() {
    const el = document.getElementById('form-error');
    if (el) el.textContent = state.formError;
    const btn = document.getElementById('create-submit');
    if (btn) { btn.disabled = state.creating; btn.textContent = state.creating ? '创建中…' : '创建'; }
  }

  /* ================= 渲染片段 ================= */

  function statCards() {
    return `
      <div class="stat-cards">
        <div class="stat-card"><span class="value">${state.stats.total}</span><span class="label">用户总数</span></div>
        <div class="stat-card"><span class="value">${state.stats.active}</span><span class="label">正常用户</span></div>
        <div class="stat-card"><span class="value">${state.stats.banned}</span><span class="label">已封禁</span></div>
        <div class="stat-card"><span class="value">${state.stats.admins}</span><span class="label">管理员</span></div>
      </div>
    `;
  }

  function userRow(u) {
    const isSelf = Number(u.id) === Number(boot.me.id);
    const banned = Number(u.is_banned) === 1;
    return `
      <tr data-row>
        <td><div class="user-cell"><img src="${esc(avatarUrl(u))}" alt=""><span>${esc(u.username)}</span></div></td>
        <td style="color:var(--md-on-surface-variant);">${u.id}</td>
        <td><span class="chip ${u.role === 'admin' ? 'admin' : 'user'}">${u.role === 'admin' ? '管理员' : '普通用户'}</span></td>
        <td><span class="chip ${banned ? 'disabled' : 'active'}">${banned ? '已封禁' : '正常'}</span></td>
        <td style="color:var(--md-on-surface-variant);">${esc(u.created_at)}</td>
        <td>
          <div class="row-actions">
            ${isSelf
              ? '<span class="chip user">当前账号</span>'
              : `<button class="md-btn text" data-action="toggle-ban" data-id="${u.id}" data-banned="${banned ? 1 : 0}">${banned ? '解封' : '封禁'}</button>`}
          </div>
        </td>
      </tr>
    `;
  }

  function usersPanelHTML() {
    return `
      <div class="mgmt-header">
        <span class="title">用户管理</span>
        <div class="actions">
          <button class="md-btn filled" id="add-user-btn">${icon('person_add', 18)} 添加用户</button>
        </div>
      </div>
      <div class="mgmt-search-row">
        <div class="search-field">${icon('search')}<input id="user-search" placeholder="搜索用户名或邮箱..."></div>
        <span class="mgmt-count" id="user-count">共 ${state.users.length} 个用户</span>
      </div>
      <div class="mgmt-body">
        ${statCards()}
        <table class="mgmt-table">
          <thead>
            <tr><th>用户</th><th>ID</th><th>角色</th><th>状态</th><th>注册时间</th><th>操作</th></tr>
          </thead>
          <tbody id="user-tbody">
            ${state.users.length === 0
              ? '<tr><td colspan="6" style="text-align:center;color:var(--md-on-surface-variant);padding:32px;">还没有用户，点击右上角“添加用户”创建第一个账号</td></tr>'
              : state.users.map(userRow).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  function adminMenuHTML() {
    const tabs = [
      { key: 'users', icon: 'contacts', label: '用户管理', desc: '创建用户、封禁与解封', enabled: true },
      { key: 'groups', icon: 'group', label: '群聊管理', desc: '暂未开放（后续版本）', enabled: false },
      { key: 'messages', icon: 'shield', label: '消息审核', desc: '暂未开放（后续版本）', enabled: false },
      { key: 'system', icon: 'tune', label: '系统设置', desc: '暂未开放（后续版本）', enabled: false },
    ];
    return `
      <div class="col-header">
        <button class="back-icon-btn" id="admin-back" title="返回聊天">${icon('back', 22)}</button>
        <h2>管理后台</h2>
      </div>
      <div class="list-items">
        ${tabs.map((t) => `
          <div class="list-item ${t.enabled ? 'active' : 'disabled'}" data-admin-tab="${t.key}">
            <div class="icon-box">${icon(t.icon)}</div>
            <div class="info">
              <div class="name">${t.label}</div>
              <div class="msg">${t.desc}</div>
            </div>
          </div>
        `).join('')}
      </div>
    `;
  }

  /** 创建用户对话框 */
  function dialogHTML() {
    if (!state.dialogOpen) return '';
    const f = state.form;
    return `
      <div class="dialog-backdrop" id="dialog-backdrop">
        <div class="dialog">
          <h3>添加用户</h3>
          <div class="form-grid">
            <div class="form-field">
              <label>用户名</label>
              <input id="f-username" value="${esc(f.username)}" placeholder="2-32 位，中文/字母/数字/下划线">
            </div>
            <div class="form-field">
              <label>邮箱</label>
              <input id="f-email" value="${esc(f.email)}" placeholder="user@example.com">
            </div>
            <div class="form-field">
              <label>初始密码</label>
              <input id="f-password" type="text" value="${esc(f.password)}" placeholder="至少 6 位（创建后告知用户）">
            </div>
            <div class="form-field">
              <label>角色</label>
              <select id="f-role">
                <option value="user" ${f.role === 'user' ? 'selected' : ''}>普通用户</option>
                <option value="admin" ${f.role === 'admin' ? 'selected' : ''}>管理员</option>
              </select>
            </div>
          </div>
          <div class="inline-error" id="form-error">${esc(state.formError)}</div>
          <div class="dialog-actions">
            <button class="md-btn text" id="create-cancel">取消</button>
            <button class="md-btn filled" id="create-submit">${state.creating ? '创建中…' : '创建'}</button>
          </div>
        </div>
      </div>
    `;
  }

  /* ================= 渲染 ================= */

  function renderPC() {
    app.innerHTML = `
      <div class="pc">
        <div class="nav-rail">
          <img class="me" src="assets/img/avatar-default.svg" alt="me">
          <button class="rail-item" id="rail-chat" title="聊天"><span class="indicator">${icon('chat')}</span></button>
          <button class="rail-item" id="rail-contacts" title="通讯录"><span class="indicator">${icon('contacts')}</span></button>
          <div class="spacer"></div>
          <button class="rail-item active" title="管理后台"><span class="indicator">${icon('shield')}</span></button>
        </div>
        <div class="list-col">${adminMenuHTML()}</div>
        <div class="content">${usersPanelHTML()}</div>
      </div>
      ${dialogHTML()}
    `;
    bindEvents();
  }

  function renderMobile() {
    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar">
          <button class="back-btn" id="m-back">${icon('back')}</button>
          <span class="title" style="margin-left:52px;">管理后台</span>
          <button class="action-btn" id="m-add">${icon('person_add')}</button>
        </div>
        <div class="mobile-content">
          <div class="scroll-area" style="padding:16px;">
            ${statCards()}
            <div class="stat-cards" style="margin:0 0 12px;">
              <div class="stat-card" style="grid-column:1/-1;padding:12px;">
                <div style="display:flex;gap:12px;align-items:center;">
                  <div class="search-field" style="flex:1;height:40px;">
                    ${icon('search')}<input id="user-search" placeholder="搜索用户名或邮箱...">
                  </div>
                  <span class="mgmt-count" id="user-count" style="margin:0;">共 ${state.users.length} 人</span>
                </div>
              </div>
            </div>
            <div style="overflow-x:auto;">
              <table class="mgmt-table">
                <thead><tr><th>用户</th><th>角色</th><th>状态</th><th>操作</th></tr></thead>
                <tbody id="user-tbody">
                  ${state.users.map((u) => {
                    const isSelf = Number(u.id) === Number(boot.me.id);
                    const banned = Number(u.is_banned) === 1;
                    return `
                      <tr data-row>
                        <td><div class="user-cell"><img src="${esc(avatarUrl(u))}" alt=""><span>${esc(u.username)}</span></div></td>
                        <td><span class="chip ${u.role === 'admin' ? 'admin' : 'user'}">${u.role === 'admin' ? '管理员' : '用户'}</span></td>
                        <td><span class="chip ${banned ? 'disabled' : 'active'}">${banned ? '已封禁' : '正常'}</span></td>
                        <td>${isSelf ? '<span class="chip user">当前</span>'
                          : `<button class="md-btn text" data-action="toggle-ban" data-id="${u.id}" data-banned="${banned ? 1 : 0}">${banned ? '解封' : '封禁'}</button>`}</td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        ${dialogHTML()}
      </div>
    `;
    bindEvents();
  }

  function render() {
    if (state.isMobile) renderMobile();
    else renderPC();
  }

  /* ================= 事件 ================= */

  function bindEvents() {
    // 返回聊天
    const back = document.getElementById('admin-back');
    if (back) back.onclick = () => { location.href = PAGE_URL.app; };
    const mBack = document.getElementById('m-back');
    if (mBack) mBack.onclick = () => { location.href = PAGE_URL.app; };
    const railChat = document.getElementById('rail-chat');
    if (railChat) railChat.onclick = () => { location.href = PAGE_URL.app; };
    const railContacts = document.getElementById('rail-contacts');
    if (railContacts) railContacts.onclick = () => { location.href = PAGE_URL.friends; };

    // 打开创建用户对话框
    const addBtn = document.getElementById('add-user-btn');
    if (addBtn) addBtn.onclick = () => { state.dialogOpen = true; state.formError = ''; render(); };
    const mAdd = document.getElementById('m-add');
    if (mAdd) mAdd.onclick = () => { state.dialogOpen = true; state.formError = ''; render(); };

    // 未开放的功能项
    app.querySelectorAll('[data-admin-tab]:not(.active)').forEach((el) => {
      el.onclick = () => toast('该功能第一阶段未开放', 'info');
    });

    // 封禁 / 解封
    app.querySelectorAll('[data-action="toggle-ban"]').forEach((el) => {
      el.onclick = () => {
        const banned = el.dataset.banned === '1';
        const id = Number(el.dataset.id);
        const u = state.users.find((x) => Number(x.id) === id);
        const name = u ? u.username : '该用户';
        if (confirm(banned ? `确定解封用户「${name}」？` : `确定封禁用户「${name}」？封禁后立即无法登录与发言。`)) {
          setBan(id, !banned);
        }
      };
    });

    // 用户搜索（前端过滤，与 demo 行为一致）
    const userSearch = document.getElementById('user-search');
    if (userSearch) {
      userSearch.addEventListener('input', debounce(() => {
        const kw = userSearch.value.toLowerCase();
        let count = 0;
        app.querySelectorAll('#user-tbody tr[data-row]').forEach((tr) => {
          const visible = tr.textContent.toLowerCase().includes(kw);
          tr.style.display = visible ? '' : 'none';
          if (visible) count++;
        });
        const el = document.getElementById('user-count');
        if (el) el.textContent = '共 ' + count + ' 个用户';
      }, 120));
    }

    // 对话框
    const backdrop = document.getElementById('dialog-backdrop');
    if (backdrop) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) { state.dialogOpen = false; render(); }
      });
      const f = state.form;
      const bindF = (id, key) => {
        const el = document.getElementById(id);
        el.addEventListener('input', () => { f[key] = el.value; });
      };
      bindF('f-username', 'username');
      bindF('f-email', 'email');
      bindF('f-password', 'password');
      document.getElementById('f-role').addEventListener('change', (e) => { f.role = e.target.value; });
      document.getElementById('create-cancel').onclick = () => { state.dialogOpen = false; render(); };
      document.getElementById('create-submit').onclick = createUser;
    }
  }

  async function init() {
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
