/* ============================================================
 * IM Chat · 管理后台（仅 role=admin 可访问，index.php 已做服务端校验）
 * 功能：用户管理 / 群聊管理 / 系统设置（v1.2 新增后两者）
 *
 * v1.1：用户ID（userid，登录名，唯一）与用户名（username，展示名，可重复）分离；
 *       点击用户行弹出编辑对话框，可修改登录ID、展示名、邮箱、重置密码与角色。
 * v1.2：群聊管理（查看/解散群聊）；系统设置（站点名称 / Logo / 浏览器图标上传）；
 *       移动端完整适配：菜单 + 各面板全屏切换，管理员在手机上同样可用。
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'admin', site: 'IM Chat', site_logo: '', site_icon: '', me: { id: 0, userid: '', username: '' } };
  const R = API_ROUTES;
  const state = {
    isMobile: window.innerWidth < 768,
    mobileView: 'menu',           // 移动端：menu 功能菜单 | panel 具体面板
    activeTab: 'users',           // users 用户管理 | groups 群聊管理 | system 系统设置 | messages 消息审核（v1.3）
    users: [],
    stats: { total: 0, active: 0, banned: 0, admins: 0 },
    groups: [],
    settings: { site_name: 'IM Chat', site_logo: '', site_icon: '', rewrite_enabled: '1' },
    settingsForm: { site_name: '', site_logo: '', site_icon: '', rewrite_enabled: '1' },   // 表单暂存（含未保存的上传结果）
    settingsSaving: false,
    uploading: '',                // 正在上传的品牌资源：logo | icon | ''
    // 消息审核（v1.3）
    audit: { list: [], q: '', scope: 'all', loading: false },
    dialogOpen: false,            // 创建用户对话框
    form: { userid: '', username: '', email: '', password: '', role: 'user' },
    formError: '',
    creating: false,
    editOpen: false,              // 编辑用户对话框（点击用户行打开）
    editUser: null,               // 正在编辑的用户对象
    editForm: { userid: '', username: '', email: '', password: '', role: 'user' },
    editError: '',
    saving: false,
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

  async function loadGroups() {
    const data = await api(R.adminGroups);
    state.groups = data.list || [];
  }

  async function loadSettings() {
    const data = await api(R.adminSettings);
    state.settings = data.settings || state.settings;
    state.settingsForm = Object.assign({}, state.settings);   // 表单暂存 = 当前生效值
  }

  /** 加载消息审核列表（v1.3）：全站单聊 + 群聊消息，倒序，支持关键字与 scope 过滤 */
  async function loadAudit(reset) {
    if (state.audit.loading) return;
    state.audit.loading = true;
    if (reset) state.audit.list = [];
    try {
      const params = { scope: state.audit.scope, limit: 50 };
      if (state.audit.q.trim() !== '') params.q = state.audit.q.trim();
      if (!reset && state.audit.list.length > 0) {
        params.before_id = state.audit.list[state.audit.list.length - 1].key;
      }
      const data = await api(R.adminMessages, { query: params });
      const rows = (data.list || []).map((r) => ({
        ...r,
        // 复合键：scope+id，合并后的游标分页用（同一 id 可能同时出现在单聊/群聊表）
        key: r.scope === 'group' ? 1000000000000 + Number(r.id) : Number(r.id),
      }));
      if (reset) {
        state.audit.list = rows;
      } else {
        state.audit.list = state.audit.list.concat(rows);
      }
    } catch (e) {
      if (e.status === 401 || e.status === 403) return redirectToLogin(e.code === 40310);
      toast(e.message, 'error');
    } finally {
      state.audit.loading = false;
    }
  }

  /** 审核操作：软删除 / 恢复（v1.3） */
  async function auditSetDeleted(scope, id, deleted) {
    try {
      await api(deleted ? R.adminMessageDelete : R.adminMessageRestore, {
        method: 'POST',
        body: { scope, id },
      });
      toast(deleted ? '消息已删除（聊天侧不再展示，可恢复）' : '消息已恢复', 'success');
      await loadAudit(true);
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function loadAll() {
    const jobs = [loadUsers(), loadStats(), loadGroups(), loadSettings()];
    try {
      await Promise.all(jobs.map((p) => p.catch((e) => { throw e; })));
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
      await Promise.all([loadUsers(), loadStats()]);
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
    if (!/^[A-Za-z0-9][A-Za-z0-9_]{2,31}$/.test(f.userid.trim())) {
      state.formError = '用户ID需 3-32 位，仅字母/数字/下划线，且以字母或数字开头';
      renderDialogError(); return;
    }
    if (f.username.trim().length < 2) { state.formError = '用户名至少 2 个字符'; renderDialogError(); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) { state.formError = '邮箱格式不正确'; renderDialogError(); return; }
    if (f.password.length < 6) { state.formError = '密码至少 6 位'; renderDialogError(); return; }

    state.creating = true;
    try {
      await api(R.adminUsers, {
        method: 'POST',
        body: {
          userid: f.userid.trim(),
          username: f.username.trim(),
          email: f.email.trim(),
          password: f.password,
          role: f.role,
        },
      });
      toast('用户创建成功：' + f.username.trim(), 'success');
      state.dialogOpen = false;
      state.form = { userid: '', username: '', email: '', password: '', role: 'user' };
      await Promise.all([loadUsers(), loadStats()]);
      render();
    } catch (e) {
      state.formError = e.message;
    } finally {
      state.creating = false;
      // 必须在 finally 重置 creating 之后重渲染按钮，否则按钮会永久停留在“创建中…”（禁用）
      renderDialogError();
    }
  }

  /* ================= 编辑用户（点击用户行打开） ================= */

  /** 打开编辑对话框：表单预填当前值（密码留空 = 不修改） */
  function openEdit(u) {
    state.editUser = u;
    state.editForm = {
      userid: u.userid || '',
      username: u.username || '',
      email: u.email || '',
      password: '',                  // 密码不回填，留空表示不修改
      role: u.role === 'admin' ? 'admin' : 'user',
    };
    state.editError = '';
    state.editOpen = true;
    render();
  }

  async function saveEdit() {
    if (state.saving || !state.editUser) return;
    const f = state.editForm;
    state.editError = '';
    // 前端先行校验（最终以后端为准）
    if (!/^[A-Za-z0-9][A-Za-z0-9_]{2,31}$/.test(f.userid.trim())) {
      state.editError = '用户ID需 3-32 位，仅字母/数字/下划线，且以字母或数字开头';
      renderEditError(); return;
    }
    if (f.username.trim().length < 2) { state.editError = '用户名至少 2 个字符'; renderEditError(); return; }
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email)) { state.editError = '邮箱格式不正确'; renderEditError(); return; }
    if (f.password !== '' && f.password.length < 6) { state.editError = '新密码至少 6 位（留空表示不修改）'; renderEditError(); return; }

    state.saving = true;
    try {
      const body = {
        userid: f.userid.trim(),
        username: f.username.trim(),
        email: f.email.trim(),
        role: f.role,
      };
      if (f.password !== '') body.password = f.password;   // 留空不提交，后端不改密码
      const data = await api(R.adminUser(state.editUser.id), { method: 'PUT', body });
      toast('已保存对「' + data.user.username + '」的修改', 'success');
      state.editOpen = false;
      state.editUser = null;
      await Promise.all([loadUsers(), loadStats()]);
      render();
    } catch (e) {
      state.editError = e.message;
    } finally {
      state.saving = false;
      // 与 createUser 相同：finally 重置 saving 后再渲染，避免按钮卡在“保存中…”
      renderEditError();
    }
  }

  /* ================= 群聊管理 ================= */

  /** 解散群聊（CASCADE 清理成员与群消息） */
  function dissolveGroup(id, name) {
    if (!confirm('确定解散群聊「' + name + '」？群内所有消息将被清除，不可恢复。')) return;
    api(R.adminGroup(id), { method: 'DELETE' })
      .then(async () => {
        toast('群聊「' + name + '」已解散', 'success');
        await loadGroups();
        render();
      })
      .catch((e) => toast(e.message, 'error'));
  }

  /* ================= 系统设置 ================= */

  /** 上传品牌图片（Logo / 浏览器图标），成功后写入表单暂存，随“保存设置”一起生效 */
  async function uploadBrand(kind, file) {
    state.uploading = kind;
    render();
    try {
      const data = await apiUpload(R.uploadBranding, file, { type: kind === 'logo' ? 'logo' : 'icon' });
      state.settingsForm[kind === 'logo' ? 'site_logo' : 'site_icon'] = data.url;
      toast('上传成功，点击“保存设置”生效', 'success');
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.uploading = '';
      render();
    }
  }

  /** 保存系统设置（站点名称 + Logo + 图标 + 伪静态开关，一次性 PUT） */
  async function saveSettings() {
    if (state.settingsSaving) return;
    const f = state.settingsForm;
    const name = f.site_name.trim();
    if (name.length < 1 || name.length > 30) {
      toast('站点名称需在 1 - 30 字符之间', 'error');
      return;
    }
    state.settingsSaving = true;
    const btn = document.getElementById('settings-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      const data = await api(R.adminSettings, {
        method: 'PUT',
        body: {
          site_name: name,
          site_logo: f.site_logo || '',
          site_icon: f.site_icon || '',
          rewrite_enabled: f.rewrite_enabled === '1' ? '1' : '0',
        },
      });
      state.settings = data.settings;
      state.settingsForm = Object.assign({}, data.settings);
      toast('设置已保存，刷新页面后全站生效（伪静态开关影响链接样式）', 'success');
      render();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.settingsSaving = false;
      if (btn) { btn.disabled = false; btn.textContent = '保存设置'; }
    }
  }

  function renderDialogError() {
    const el = document.getElementById('form-error');
    if (el) el.textContent = state.formError;
    const btn = document.getElementById('create-submit');
    if (btn) { btn.disabled = state.creating; btn.textContent = state.creating ? '创建中…' : '创建'; }
  }

  function renderEditError() {
    const el = document.getElementById('edit-error');
    if (el) el.textContent = state.editError;
    const btn = document.getElementById('edit-submit');
    if (btn) { btn.disabled = state.saving; btn.textContent = state.saving ? '保存中…' : '保存'; }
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

  /** 用户名 cell：展示名 + @登录ID（可重复的展示名靠唯一登录ID区分） */
  function userCell(u) {
    return `
      <div class="user-cell">
        <img src="${esc(avatarUrl(u))}" alt="">
        <span>${esc(u.username)}<small style="display:block;font-weight:400;color:var(--md-on-surface-variant);">@${esc(u.userid)}</small></span>
      </div>
    `;
  }

  function userRow(u, compact) {
    const isSelf = Number(u.id) === Number(boot.me.id);
    const banned = Number(u.is_banned) === 1;
    return `
      <tr data-row data-user-id="${u.id}" title="点击编辑用户">
        <td>${userCell(u)}</td>
        <td><span class="chip ${u.role === 'admin' ? 'admin' : 'user'}">${u.role === 'admin' ? '管理员' : '普通用户'}</span></td>
        <td><span class="chip ${banned ? 'disabled' : 'active'}">${banned ? '已封禁' : '正常'}</span></td>
        ${compact ? '' : `<td style="color:var(--md-on-surface-variant);">${esc(u.created_at)}</td>`}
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

  function usersPanelHTML(compact) {
    return `
      <div class="mgmt-header">
        <span class="title">用户管理</span>
        <div class="actions">
          <button class="md-btn filled" id="add-user-btn">${icon('person_add', 18)} 添加用户</button>
        </div>
      </div>
      <div class="mgmt-search-row">
        <div class="search-field">${icon('search')}<input id="user-search" placeholder="搜索用户ID / 用户名 / 邮箱..."></div>
        <span class="mgmt-count" id="user-count">共 ${state.users.length} 个用户</span>
      </div>
      <div class="mgmt-body">
        ${statCards()}
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:8px;">提示：点击用户行可编辑登录ID、用户名、邮箱、密码与角色</div>
        <div style="${compact ? 'overflow-x:auto;' : ''}">
          <table class="mgmt-table">
            <thead>
              <tr><th>用户</th><th>角色</th><th>状态</th>${compact ? '' : '<th>注册时间</th>'}<th>操作</th></tr>
            </thead>
            <tbody id="user-tbody">
              ${state.users.length === 0
                ? '<tr><td colspan="5" style="text-align:center;color:var(--md-on-surface-variant);padding:32px;">还没有用户，点击右上角“添加用户”创建第一个账号</td></tr>'
                : state.users.map((u) => userRow(u, compact)).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  /** 群聊管理面板 */
  function groupsPanelHTML(compact) {
    return `
      <div class="mgmt-header">
        <span class="title">群聊管理</span>
      </div>
      <div class="mgmt-search-row">
        <div class="search-field">${icon('search')}<input id="group-search" placeholder="搜索群名称 / 群主..."></div>
        <span class="mgmt-count" id="group-count">共 ${state.groups.length} 个群聊</span>
      </div>
      <div class="mgmt-body">
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:8px;">提示：解散群聊会同时删除全部群消息，不可恢复</div>
        <div style="${compact ? 'overflow-x:auto;' : ''}">
          <table class="mgmt-table">
            <thead>
              <tr><th>群聊</th>${compact ? '' : '<th>群主</th>'}<th>成员</th><th>消息</th>${compact ? '' : '<th>创建时间</th>'}<th>操作</th></tr>
            </thead>
            <tbody id="group-tbody">
              ${state.groups.length === 0
                ? '<tr><td colspan="6" style="text-align:center;color:var(--md-on-surface-variant);padding:32px;">还没有群聊，用户可以在聊天页发起群聊</td></tr>'
                : state.groups.map((g) => `
                    <tr data-grow data-group-id="${g.id}">
                      <td>
                        <div class="group-cell">
                          ${g.avatar
                            ? `<div class="g-avatar"><img src="${esc(g.avatar)}" alt=""></div>`
                            : `<div class="g-avatar">${icon('group', 22)}</div>`}
                          <div>
                            <span class="g-name">${esc(g.name)}</span>
                            <small class="g-sub">群ID #${g.id}</small>
                          </div>
                        </div>
                      </td>
                      ${compact ? '' : `<td>${esc(g.owner_name)}<small class="g-sub">@${esc(g.owner_userid)}</small></td>`}
                      <td>${g.member_count}</td>
                      <td>${g.message_count}</td>
                      ${compact ? '' : `<td style="color:var(--md-on-surface-variant);">${esc(g.created_at)}</td>`}
                      <td>
                        <div class="row-actions">
                          <button class="md-btn text danger" data-action="dissolve-group" data-id="${g.id}" data-name="${esc(g.name)}">解散</button>
                        </div>
                      </td>
                    </tr>
                  `).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }

  /** 系统设置面板（站点名称 / Logo / 浏览器图标） */
  function systemPanelHTML() {
    const f = state.settingsForm;
    const logoHtml = f.site_logo
      ? `<img src="${esc(f.site_logo)}" alt="">`
      : icon('photo', 26);
    const iconHtml = f.site_icon
      ? `<img src="${esc(f.site_icon)}" alt="">`
      : icon('web', 26);
    return `
      <div class="mgmt-header">
        <span class="title">系统设置</span>
        <div class="actions">
          <button class="md-btn filled" id="settings-save" ${state.settingsSaving ? 'disabled' : ''}>${state.settingsSaving ? '保存中…' : '保存设置'}</button>
        </div>
      </div>
      <div class="mgmt-body">
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:16px;">站点名称、Logo 与浏览器图标修改保存后，全站页面刷新即生效</div>

        <div class="section-title">站点名称</div>
        <div class="brand-row">
          <div class="brand-preview">${icon('chat', 26)}</div>
          <div class="info">
            <div class="label">显示在登录页、侧栏与浏览器标题</div>
            <input type="text" id="site-name-input" value="${esc(f.site_name)}" placeholder="例如：IM Chat" maxlength="30">
          </div>
        </div>

        <div class="section-title">站点 Logo</div>
        <div class="brand-row">
          <div class="brand-preview">${logoHtml}</div>
          <div class="info">
            <div class="label">聊天页侧栏标题前展示（不设置则只显示文字名称）</div>
            <div class="desc">支持 jpg / png / gif / webp / svg / ico，最大 2MB</div>
          </div>
          <div class="actions">
            <button class="md-btn tonal small" id="logo-upload-btn" ${state.uploading === 'logo' ? 'disabled' : ''}>${state.uploading === 'logo' ? '上传中…' : icon('upload', 16) + ' 上传'}</button>
            ${f.site_logo ? `<button class="md-btn text" id="logo-clear-btn">清除</button>` : ''}
          </div>
          <input type="file" id="logo-file" accept=".jpg,.jpeg,.png,.gif,.webp,.svg,.ico" hidden>
        </div>

        <div class="section-title">浏览器图标（favicon）</div>
        <div class="brand-row">
          <div class="brand-preview circle">${iconHtml}</div>
          <div class="info">
            <div class="label">浏览器标签页图标（不设置则使用默认图标）</div>
            <div class="desc">建议正方形 png / ico，最大 2MB</div>
          </div>
          <div class="actions">
            <button class="md-btn tonal small" id="icon-upload-btn" ${state.uploading === 'icon' ? 'disabled' : ''}>${state.uploading === 'icon' ? '上传中…' : icon('upload', 16) + ' 上传'}</button>
            ${f.site_icon ? `<button class="md-btn text" id="icon-clear-btn">清除</button>` : ''}
          </div>
          <input type="file" id="icon-file" accept=".jpg,.jpeg,.png,.gif,.webp,.svg,.ico" hidden>
        </div>

        <div class="section-title">伪静态（URL 重写）</div>
        <div class="switch-row">
          <div>
            <div class="label">开启伪静态</div>
            <div class="desc">开启后链接为 /login、/friends、/admin、/chat/{id} 路径样式；关闭后为 index.php?page=… 参数样式。两种形式服务端始终可用，开关只影响前端生成的链接，保存后刷新页面生效。</div>
          </div>
          <div class="switch ${f.rewrite_enabled === '1' ? 'on' : ''}" id="rewrite-switch"></div>
        </div>

        <div class="section-title">当前生效值</div>
        <div class="about-row"><span>站点名称</span><span class="value">${esc(state.settings.site_name)}</span></div>
        <div class="about-row"><span>Logo</span><span class="value">${state.settings.site_logo ? esc(state.settings.site_logo) : '未设置（默认文字）'}</span></div>
        <div class="about-row"><span>浏览器图标</span><span class="value">${state.settings.site_icon ? esc(state.settings.site_icon) : '未设置（默认图标）'}</span></div>
        <div class="about-row"><span>伪静态</span><span class="value">${state.settings.rewrite_enabled === '1' ? '已开启（路径样式）' : '已关闭（参数样式）'}</span></div>
      </div>
    `;
  }

  function adminMenuHTML() {
    const tabs = [
      { key: 'users', icon: 'contacts', label: '用户管理', desc: '创建、编辑、封禁与解封', enabled: true },
      { key: 'groups', icon: 'group', label: '群聊管理', desc: '查看全部群聊与解散', enabled: true },
      { key: 'system', icon: 'tune', label: '系统设置', desc: '站点名称、Logo、图标与伪静态', enabled: true },
      { key: 'messages', icon: 'shield', label: '消息审核', desc: '全站消息查看 / 删除违规 / 恢复', enabled: true },
    ];
    return `
      <div class="col-header">
        <button class="back-icon-btn" id="admin-back" title="返回聊天">${icon('back', 22)}</button>
        <h2>管理后台</h2>
      </div>
      <div class="list-items">
        ${tabs.map((t) => `
          <div class="list-item ${t.enabled ? (state.activeTab === t.key ? 'active' : '') : 'disabled'}" data-admin-tab="${t.key}">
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

  /** 表单字段（创建 / 编辑对话框共用） */
  function formFieldsHTML(f, idPrefix) {
    return `
      <div class="form-field">
        <label>用户ID（登录名，唯一）</label>
        <input id="${idPrefix}-userid" value="${esc(f.userid)}" placeholder="3-32 位，字母/数字/下划线，唯一不可重复">
      </div>
      <div class="form-field">
        <label>用户名（展示名，可重复）</label>
        <input id="${idPrefix}-username" value="${esc(f.username)}" placeholder="2-32 位，中文/字母/数字/下划线">
      </div>
      <div class="form-field">
        <label>邮箱</label>
        <input id="${idPrefix}-email" value="${esc(f.email)}" placeholder="user@example.com">
      </div>
      <div class="form-field">
        <label>${idPrefix === 'f' ? '初始密码' : '重置密码（留空不修改）'}</label>
        <input id="${idPrefix}-password" type="text" value="${esc(f.password)}" placeholder="${idPrefix === 'f' ? '至少 6 位（创建后告知用户）' : '留空表示保持原密码'}">
      </div>
      <div class="form-field">
        <label>角色</label>
        <select id="${idPrefix}-role">
          <option value="user" ${f.role === 'user' ? 'selected' : ''}>普通用户</option>
          <option value="admin" ${f.role === 'admin' ? 'selected' : ''}>管理员</option>
        </select>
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
            ${formFieldsHTML(f, 'f')}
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

  /** 编辑用户对话框（点击用户行打开） */
  function editDialogHTML() {
    if (!state.editOpen || !state.editUser) return '';
    const f = state.editForm;
    const isSelf = Number(state.editUser.id) === Number(boot.me.id);
    return `
      <div class="dialog-backdrop" id="edit-backdrop">
        <div class="dialog">
          <h3>编辑用户 <span style="color:var(--md-on-surface-variant);font-weight:400;">#${state.editUser.id}</span></h3>
          <div class="form-grid">
            ${formFieldsHTML(f, 'e')}
          </div>
          ${isSelf ? '<div class="inline-error" style="color:var(--md-on-surface-variant);">当前账号：不能修改自己的角色；封禁请使用列表中的操作</div>' : ''}
          <div class="inline-error" id="edit-error">${esc(state.editError)}</div>
          <div class="dialog-actions">
            <button class="md-btn text" id="edit-cancel">取消</button>
            <button class="md-btn filled" id="edit-submit">${state.saving ? '保存中…' : '保存'}</button>
          </div>
        </div>
      </div>
    `;
  }

  /** 消息审核面板（v1.3）：全站消息列表 + 删除/恢复 + 关键字/scope 过滤 + 游标分页 */
  function auditPanelHTML(compact) {
    const scopeNames = { all: '全部', private: '单聊', group: '群聊' };
    return `
      <div class="mgmt-header">
        <span class="title">消息审核</span>
        <div class="actions">
          <button class="md-btn tonal small" id="audit-refresh">${icon('refresh', 16)} 刷新</button>
        </div>
      </div>
      <div class="mgmt-search-row">
        <div class="search-field">
          ${icon('search')}
          <input id="audit-search" placeholder="搜索消息内容 / 发送者 / 接收者 / 群名" value="${esc(state.audit.q)}">
        </div>
        <select id="audit-scope" class="audit-scope">
          ${['all', 'private', 'group'].map((s) => `
            <option value="${s}" ${state.audit.scope === s ? 'selected' : ''}>${scopeNames[s]}</option>
          `).join('')}
        </select>
        <button class="md-btn filled" id="audit-search-btn">搜索</button>
      </div>
      <div class="mgmt-body">
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:8px;">
          提示：删除为软删除，聊天侧立即不可见，可随时恢复
        </div>
        <div style="${compact ? 'overflow-x:auto;' : ''}">
          <table class="mgmt-table audit-table">
            <thead>
              <tr><th>ID</th><th>类型</th><th>发送者</th><th>接收 / 群</th><th>内容</th><th>时间</th><th>状态</th><th>操作</th></tr>
            </thead>
            <tbody id="audit-tbody">
              ${state.audit.list.length === 0
                ? '<tr><td colspan="8" style="text-align:center;color:var(--md-on-surface-variant);padding:32px;">暂无消息记录</td></tr>'
                : state.audit.list.map((m) => `
                    <tr>
                      <td>#${m.id}</td>
                      <td><span class="chip ${m.scope === 'group' ? 'user' : 'active'}">${m.scope === 'group' ? '群聊' : '单聊'}</span></td>
                      <td>${esc(m.sender_name)}<small class="g-sub">@${esc(m.sender_userid)}</small></td>
                      <td>${m.scope === 'group'
                        ? `${esc(m.group_name || '')}<small class="g-sub">群 #${m.group_id}</small>`
                        : `${esc(m.receiver_name || '')}<small class="g-sub">@${esc(m.receiver_userid || '')}</small>`}</td>
                      <td class="audit-content" title="${esc(m.content)}">${esc(m.content.length > 40 ? m.content.slice(0, 40) + '…' : m.content)}</td>
                      <td style="color:var(--md-on-surface-variant);font-size:12px;">${esc(String(m.created_at).slice(0, 19))}</td>
                      <td>${Number(m.is_deleted) === 1
                        ? '<span class="chip pending">已删除</span>'
                        : '<span class="chip active">正常</span>'}</td>
                      <td>
                        <div class="row-actions">
                          ${Number(m.is_deleted) === 1
                            ? `<button class="md-btn text small" data-action="audit-restore" data-scope="${m.scope}" data-id="${m.id}">恢复</button>`
                            : `<button class="md-btn text danger small" data-action="audit-delete" data-scope="${m.scope}" data-id="${m.id}">删除</button>`}
                        </div>
                      </td>
                    </tr>
                  `).join('')}
            </tbody>
          </table>
        </div>
        ${state.audit.list.length >= 50
          ? `<div style="text-align:center;padding:12px;">
               <button class="md-btn tonal small" id="audit-more" ${state.audit.loading ? 'disabled' : ''}>${state.audit.loading ? '加载中…' : '加载更早的消息'}</button>
             </div>`
          : ''}
      </div>
    `;
  }

  /** 当前激活面板（PC 内容区 / 移动端 panel 视图共用） */
  function activePanelHTML(compact) {
    if (state.activeTab === 'groups') return groupsPanelHTML(compact);
    if (state.activeTab === 'system') return systemPanelHTML();
    if (state.activeTab === 'messages') return auditPanelHTML(compact);
    return usersPanelHTML(compact);
  }

  /* ================= 渲染 ================= */

  function renderPC() {
    app.innerHTML = `
      <div class="pc">
        <div class="nav-rail">
          <img class="me" src="${esc(boot.site_logo || '/assets/img/avatar-default.svg')}" alt="site" onerror="this.src='/assets/img/avatar-default.svg'">
          <button class="rail-item" id="rail-chat" title="聊天"><span class="indicator">${icon('chat')}</span></button>
          <button class="rail-item" id="rail-contacts" title="通讯录"><span class="indicator">${icon('contacts')}</span></button>
          <div class="spacer"></div>
          <button class="rail-item active" title="管理后台"><span class="indicator">${icon('shield')}</span></button>
        </div>
        <div class="list-col">${adminMenuHTML()}</div>
        <div class="content">${activePanelHTML(false)}</div>
      </div>
      ${dialogHTML()}
      ${editDialogHTML()}
    `;
    bindEvents();
  }

  function renderMobile() {
    if (state.mobileView === 'panel') {
      // 移动端具体面板：全屏展示当前 tab 内容（返回按钮回到菜单）
      const titles = { users: '用户管理', groups: '群聊管理', system: '系统设置', messages: '消息审核' };
      app.innerHTML = `
        <div class="mobile">
          <div class="top-bar">
            <button class="back-btn" id="m-panel-back">${icon('back')}</button>
            <span class="title" style="margin-left:52px;">${titles[state.activeTab] || ''}</span>
            ${state.activeTab === 'users' ? `<button class="action-btn" id="m-add">${icon('person_add')}</button>` : ''}
          </div>
          <div class="panel-scroll">${activePanelHTML(true)}</div>
          ${dialogHTML()}
          ${editDialogHTML()}
        </div>
      `;
      bindEvents();
      return;
    }

    // 移动端功能菜单
    const tabs = [
      { key: 'users', icon: 'contacts', label: '用户管理', desc: '创建、编辑、封禁与解封', enabled: true, count: state.users.length },
      { key: 'groups', icon: 'group', label: '群聊管理', desc: '查看全部群聊与解散', enabled: true, count: state.groups.length },
      { key: 'system', icon: 'tune', label: '系统设置', desc: '站点名称、Logo、图标与伪静态', enabled: true, count: null },
      { key: 'messages', icon: 'shield', label: '消息审核', desc: '全站消息查看 / 删除违规 / 恢复', enabled: true, count: null },
    ];
    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar">
          <button class="back-btn" id="m-back">${icon('back')}</button>
          <span class="title" style="margin-left:52px;">管理后台</span>
        </div>
        <div class="scroll-area">
          <div style="padding:16px;">${statCards()}</div>
          <div class="m-list-section" style="border-top:8px solid var(--md-surface-container);">
            ${tabs.map((t) => `
              <div class="m-list-item ${t.enabled ? '' : 'disabled'}" data-admin-tab="${t.key}">
                <span class="leading-icon">${icon(t.icon)}</span>
                <span class="label">${t.label}<small style="display:block;font-size:12px;color:var(--md-on-surface-variant);">${t.desc}</small></span>
                ${t.count !== null ? `<span class="trailing" style="font-size:13px;color:var(--md-on-surface-variant);">${t.count}</span>` : ''}
                <span class="trailing">${icon('chevron')}</span>
              </div>
            `).join('')}
          </div>
        </div>
        ${dialogHTML()}
        ${editDialogHTML()}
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
    // 返回聊天 / 返回菜单
    const back = document.getElementById('admin-back');
    if (back) back.onclick = () => { location.href = PAGE_URL.app; };
    const mBack = document.getElementById('m-back');
    if (mBack) mBack.onclick = () => { location.href = PAGE_URL.app; };
    const mPanelBack = document.getElementById('m-panel-back');
    if (mPanelBack) mPanelBack.onclick = () => { state.mobileView = 'menu'; render(); };
    const railChat = document.getElementById('rail-chat');
    if (railChat) railChat.onclick = () => { location.href = PAGE_URL.app; };
    const railContacts = document.getElementById('rail-contacts');
    if (railContacts) railContacts.onclick = () => { location.href = PAGE_URL.friends; };

    // tab 切换（PC：切换内容区；移动端：进入对应面板）
    app.querySelectorAll('[data-admin-tab].disabled, .m-list-item.disabled').forEach((el) => {
      el.onclick = () => toast('该功能暂未开放', 'info');
    });
    app.querySelectorAll('[data-admin-tab]:not(.disabled):not(.m-list-item)').forEach((el) => {
      el.onclick = async () => {
        state.activeTab = el.dataset.adminTab;
        if (state.activeTab === 'messages' && state.audit.list.length === 0) {
          render();
          await loadAudit(true);
        }
        render();
      };
    });
    app.querySelectorAll('.m-list-item[data-admin-tab]:not(.disabled)').forEach((el) => {
      el.onclick = async () => {
        state.activeTab = el.dataset.adminTab;
        state.mobileView = 'panel';
        render();
        if (state.activeTab === 'messages' && state.audit.list.length === 0) {
          await loadAudit(true);
          render();
        }
      };
    });

    // 打开创建用户对话框
    const addBtn = document.getElementById('add-user-btn');
    if (addBtn) addBtn.onclick = () => { state.dialogOpen = true; state.formError = ''; render(); };
    const mAdd = document.getElementById('m-add');
    if (mAdd) mAdd.onclick = () => { state.dialogOpen = true; state.formError = ''; render(); };

    // 封禁 / 解封（按钮阻止冒泡，避免触发整行的编辑）
    app.querySelectorAll('[data-action="toggle-ban"]').forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        const banned = el.dataset.banned === '1';
        const id = Number(el.dataset.id);
        const u = state.users.find((x) => Number(x.id) === id);
        const name = u ? u.username : '该用户';
        if (confirm(banned ? `确定解封用户「${name}」？` : `确定封禁用户「${name}」？封禁后立即无法登录与发言。`)) {
          setBan(id, !banned);
        }
      };
    });

    // 解散群聊
    app.querySelectorAll('[data-action="dissolve-group"]').forEach((el) => {
      el.onclick = (e) => {
        e.stopPropagation();
        dissolveGroup(Number(el.dataset.id), el.dataset.name);
      };
    });

    // 点击用户行 → 打开编辑对话框
    app.querySelectorAll('#user-tbody tr[data-user-id]').forEach((tr) => {
      tr.onclick = () => {
        const u = state.users.find((x) => Number(x.id) === Number(tr.dataset.userId));
        if (u) openEdit(u);
      };
    });

    // 用户搜索（前端过滤，与 demo 行为一致）
    bindTableSearch('user-search', '#user-tbody tr[data-row]', 'user-count', '个用户');
    // 群搜索
    bindTableSearch('group-search', '#group-tbody tr[data-grow]', 'group-count', '个群聊');

    // ---- 系统设置 ----
    const nameInput = document.getElementById('site-name-input');
    if (nameInput) {
      nameInput.addEventListener('input', () => { state.settingsForm.site_name = nameInput.value; });
    }
    const saveBtn = document.getElementById('settings-save');
    if (saveBtn) saveBtn.onclick = saveSettings;

    const logoBtn = document.getElementById('logo-upload-btn');
    const logoFile = document.getElementById('logo-file');
    if (logoBtn && logoFile) {
      logoBtn.onclick = () => logoFile.click();
      logoFile.addEventListener('change', () => {
        if (logoFile.files && logoFile.files[0]) uploadBrand('logo', logoFile.files[0]);
      });
    }
    const logoClear = document.getElementById('logo-clear-btn');
    if (logoClear) logoClear.onclick = () => { state.settingsForm.site_logo = ''; render(); };

    const iconBtn = document.getElementById('icon-upload-btn');
    const iconFile = document.getElementById('icon-file');
    if (iconBtn && iconFile) {
      iconBtn.onclick = () => iconFile.click();
      iconFile.addEventListener('change', () => {
        if (iconFile.files && iconFile.files[0]) uploadBrand('icon', iconFile.files[0]);
      });
    }
    const iconClear = document.getElementById('icon-clear-btn');
    if (iconClear) iconClear.onclick = () => { state.settingsForm.site_icon = ''; render(); };

    // 伪静态开关（系统设置，v1.3）
    const rewriteSwitch = document.getElementById('rewrite-switch');
    if (rewriteSwitch) {
      rewriteSwitch.onclick = () => {
        state.settingsForm.rewrite_enabled = state.settingsForm.rewrite_enabled === '1' ? '0' : '1';
        rewriteSwitch.classList.toggle('on', state.settingsForm.rewrite_enabled === '1');
      };
    }

    // ---- 消息审核（v1.3） ----
    const auditSearchBtn = document.getElementById('audit-search-btn');
    if (auditSearchBtn) {
      const doAuditSearch = async () => {
        const qEl = document.getElementById('audit-search');
        const sEl = document.getElementById('audit-scope');
        if (qEl) state.audit.q = qEl.value;
        if (sEl) state.audit.scope = sEl.value;
        await loadAudit(true);
        render();
      };
      auditSearchBtn.onclick = doAuditSearch;
      const auditSearchInput = document.getElementById('audit-search');
      if (auditSearchInput) {
        auditSearchInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') doAuditSearch();
        });
      }
      const refreshBtn = document.getElementById('audit-refresh');
      if (refreshBtn) refreshBtn.onclick = async () => { await loadAudit(true); render(); };
      const moreBtn = document.getElementById('audit-more');
      if (moreBtn) moreBtn.onclick = async () => {
        await loadAudit(false);
        render();
      };
    }
    app.querySelectorAll('[data-action="audit-delete"]').forEach((el) => {
      el.onclick = () => {
        const id = Number(el.dataset.id);
        if (confirm('确定删除该消息？聊天侧将立即不可见（可恢复）。')) auditSetDeleted(el.dataset.scope, id, true);
      };
    });
    app.querySelectorAll('[data-action="audit-restore"]').forEach((el) => {
      el.onclick = () => auditSetDeleted(el.dataset.scope, Number(el.dataset.id), false);
    });

    // ---- 创建用户对话框 ----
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
      bindF('f-userid', 'userid');
      bindF('f-username', 'username');
      bindF('f-email', 'email');
      bindF('f-password', 'password');
      document.getElementById('f-role').addEventListener('change', (e) => { f.role = e.target.value; });
      document.getElementById('create-cancel').onclick = () => { state.dialogOpen = false; render(); };
      document.getElementById('create-submit').onclick = createUser;
    }

    // ---- 编辑用户对话框 ----
    const editBackdrop = document.getElementById('edit-backdrop');
    if (editBackdrop) {
      editBackdrop.addEventListener('click', (e) => {
        if (e.target === editBackdrop) { state.editOpen = false; state.editUser = null; render(); }
      });
      const f = state.editForm;
      const bindE = (id, key) => {
        const el = document.getElementById(id);
        el.addEventListener('input', () => { f[key] = el.value; });
      };
      bindE('e-userid', 'userid');
      bindE('e-username', 'username');
      bindE('e-email', 'email');
      bindE('e-password', 'password');
      document.getElementById('e-role').addEventListener('change', (e) => { f.role = e.target.value; });
      document.getElementById('edit-cancel').onclick = () => { state.editOpen = false; state.editUser = null; render(); };
      document.getElementById('edit-submit').onclick = saveEdit;
    }
  }

  /** 表格搜索：输入过滤行并更新计数 */
  function bindTableSearch(inputId, rowSelector, countId, unit) {
    const input = document.getElementById(inputId);
    if (!input) return;
    input.addEventListener('input', debounce(() => {
      const kw = input.value.toLowerCase();
      let count = 0;
      app.querySelectorAll(rowSelector).forEach((tr) => {
        const visible = tr.textContent.toLowerCase().includes(kw);
        tr.style.display = visible ? '' : 'none';
        if (visible) count++;
      });
      const el = document.getElementById(countId);
      if (el) el.textContent = '共 ' + count + ' ' + unit;
    }, 120));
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
