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
                                  // features 功能配置 | invites 邀请码 | logs 操作日志（v1.4）
                                  // mailtpl 邮件模板 | maillogs 发送日志（v1.5）
    users: [],
    stats: { total: 0, active: 0, banned: 0, admins: 0 },
    groups: [],
    // 邀请码管理（v1.4，invite 模式注册用）
    invites: { list: [], form: { max_uses: 10, valid_days: 7 }, creating: false, error: '' },
    // 操作日志（v1.4）
    logs: { list: [], action: '', loading: false },
    // 邮件（v1.5）：chat-server 测试状态 / 测试发信 / 发送日志
    chatserver: { testing: false, result: '' },
    mailTest: { sending: false, to: '', message: '' },
    mailLogs: { list: [], loading: false },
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

  /** 加载注册邀请码列表（v1.4） */
  async function loadInvites() {
    try {
      const data = await api(R.adminInviteCodes);
      state.invites.list = data.list || [];
    } catch (e) {
      state.invites.list = [];
    }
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
    const jobs = [loadUsers(), loadStats(), loadGroups(), loadSettings(), loadInvites()];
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

  /* ================= 功能配置面板（v1.4）：按模块分组，默认值偏安全 ================= */

  /** 开关行（功能配置）：data-fs-key 标识设置键 */
  function featureSwitchRow(key, label, desc, warning) {
    const on = state.settingsForm[key] === '1';
    return `
      <div class="switch-row">
        <div>
          <div class="label">${esc(label)}${warning ? ' <span class="chip admin" style="background:#fdeceb;color:#b3261e;font-size:10px;">风险</span>' : ''}</div>
          <div class="desc">${desc}</div>
        </div>
        <div class="switch ${on ? 'on' : ''}" data-fs-key="${key}"></div>
      </div>
    `;
  }

  function featureNumRow(key, label, desc, min, max, unit) {
    return `
      <div class="switch-row">
        <div><div class="label">${esc(label)}</div><div class="desc">${desc}</div></div>
        <div class="feature-num"><input type="number" data-fs-num="${key}" min="${min}" max="${max}" value="${esc(state.settingsForm[key] ?? '')}"> ${unit || ''}</div>
      </div>
    `;
  }

  /** 文本输入行（功能配置）：data-fs-text 标识设置键（密码类用 text 型） */
  function featureTextRow(key, label, desc, placeholder, type) {
    return `
      <div class="switch-row">
        <div><div class="label">${esc(label)}</div><div class="desc">${desc}</div></div>
        <div class="feature-num"><input type="${type || 'text'}" data-fs-text="${key}" placeholder="${esc(placeholder || '')}" value="${esc(state.settingsForm[key] ?? '')}" style="width:${type === 'password' ? '150px' : '220px'};"></div>
      </div>
    `;
  }

  /** 下拉选择行（功能配置）：data-fs-select 标识设置键 */
  function featureSelectRow(key, label, desc, options) {
    const cur = state.settingsForm[key] || options[0].value;
    return `
      <div class="switch-row">
        <div><div class="label">${esc(label)}</div><div class="desc">${esc(desc)}</div></div>
        <select class="audit-scope" data-fs-select="${key}">
          ${options.map((o) => `<option value="${esc(o.value)}" ${cur === o.value ? 'selected' : ''}>${esc(o.label)}</option>`).join('')}
        </select>
      </div>
    `;
  }

  function featuresPanelHTML() {
    const f = state.settingsForm;
    const recoverOn = f['recover.enabled'] === '1';
    const regMode = f['register.mode'] || 'off';
    return `
      <div class="mgmt-header">
        <span class="title">功能配置</span>
        <div class="actions">
          <button class="md-btn filled" id="features-save" ${state.settingsSaving ? 'disabled' : ''}>${state.settingsSaving ? '保存中…' : '保存配置'}</button>
        </div>
      </div>
      <div class="mgmt-body">
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:16px;">
          P0 功能配置按模块分组；所有变更记录到操作日志。默认值偏安全：注册默认关闭、找回密码默认关闭、上传走白名单。
        </div>

        <div class="section-title">好友模块</div>
        ${featureSwitchRow('friends.allow_delete', '允许用户删除好友', '关闭后好友设置中的删除入口隐藏，接口直接拒绝（默认开启）。删除为双向解除，与拉黑互相独立，聊天记录保留。')}

        <div class="section-title">账号模块</div>
        ${featureSwitchRow('account.allow_change_password', '允许用户自助修改密码', '关闭后个人设置中的改密入口隐藏，接口直接拒绝（默认开启）。改密成功后强制重新登录，所有旧会话失效。')}
        ${featureSwitchRow('account.change_password_email_verify', '改密前邮箱验证', '开启后改密需先获取邮箱验证码（默认关闭；需邮件通道就绪）。')}
        ${featureNumRow('account.change_password_valid_minutes', '改密验证码有效期', '改密邮箱验证码的有效分钟数（1-1440，默认 15）。', 1, 1440, '分钟')}

        <div class="section-title">消息模块</div>
        ${featureNumRow('msg.recall_window', '撤回时间窗口', '窗口内消息菜单显示「撤回」；撤回后双方显示占位提示（默认 120 秒，0-86400）。', 0, 86400, '秒')}
        ${featureSwitchRow('msg.allow_delete_overtime', '超时后允许「删除」', '超过撤回窗口后菜单显示「删除」，只删自己侧、不影响对方（默认允许）。')}

        <div class="section-title">注册模块</div>
        <div class="switch-row">
          <div><div class="label">注册模式</div><div class="desc">关闭（默认）/ 邀请码注册 / 开放注册；邀请码在「注册邀请码」页生成管理</div></div>
          <select class="audit-scope" id="reg-mode-select">
            <option value="off" ${regMode === 'off' ? 'selected' : ''}>关闭注册</option>
            <option value="invite" ${regMode === 'invite' ? 'selected' : ''}>邀请码注册</option>
            <option value="open" ${regMode === 'open' ? 'selected' : ''}>开放注册</option>
          </select>
        </div>
        ${featureNumRow('register.invite_uses', '邀请码默认次数', '生成邀请码时预填的可使用次数（1-1000）。', 1, 1000, '次')}
        ${featureNumRow('register.invite_days', '邀请码默认有效期', '生成邀请码时预填的有效天数（1-365）。', 1, 365, '天')}
        ${featureSelectRow('register.email_verify', '注册邮箱验证', 'off 关闭 / on 强制 / follow 跟随注册模式（开放注册强制、邀请码注册不强制，默认）——需邮件通道就绪。', [
          { value: 'off', label: '关闭' }, { value: 'on', label: '开启' }, { value: 'follow', label: '跟随注册模式' }])}
        ${featureSelectRow('register.verify_method', '验证方式', '验证码（默认）或邮件链接（链接需配置站点地址）。', [
          { value: 'code', label: '验证码' }, { value: 'link', label: '邮件链接' }])}
        ${featureNumRow('register.verify_valid_minutes', '注册验证码有效期', '注册邮箱验证码的有效分钟数（1-1440，默认 15）。', 1, 1440, '分钟')}
        ${featureSelectRow('register.unverified_policy', '未验证账号状态', 'pending 未激活不能登录（默认）/ restrict 可登录但限制发消息。', [
          { value: 'pending', label: '未激活（不能登录）' }, { value: 'restrict', label: '限制发消息' }])}
        ${featureNumRow('verify.fail_lock', '验证码失败锁定', '同一验证码最大失败尝试次数，超限作废需重发（1-20，默认 5）。', 1, 20, '次')}

        <div class="section-title">上传模块</div>
        ${featureSwitchRow('upload.enabled', '允许上传图片与文件', '关闭后聊天输入区的附件按钮隐藏，上传接口直接拒绝（默认开启）。上传目录关闭脚本解析，下载/预览全部走鉴权接口。')}
        ${featureNumRow('upload.max_size_mb', '单文件大小上限', '超出拒绝上传（1-100 MB，默认 10）。', 1, 100, 'MB')}
        <div class="switch-row">
          <div><div class="label">扩展名白名单</div><div class="desc">逗号分隔；不在白名单的扩展名拒绝上传。.php/.phtml/.phar 等危险类型服务端硬编码禁传，不受白名单影响。</div></div>
          <textarea id="fs-ext-whitelist" rows="2" style="width:280px;border:1px solid var(--md-outline-variant);border-radius:10px;padding:8px;font-size:12px;background:var(--md-surface-container);color:var(--md-on-surface);">${esc(f['upload.ext_whitelist'] || '')}</textarea>
        </div>
        ${featureSwitchRow('upload.allow_js', '允许上传 .js 文件', '.js 可上传、可预览，但绝不执行：预览走纯文本渲染 + CSP sandbox，上传目录关闭脚本解析（默认允许）。关闭后即使白名单包含 js 也拒绝。', true)}

        <div class="section-title">找回密码模块（Beta）</div>
        <div class="notice" style="margin-bottom:10px;">${icon('warning', 18)}<span>
          <b>Beta 功能，不建议开启</b>：开启后任何人凭用户名/邮箱即可直接重置密码（无需邮箱验证）。
          建议等邮箱系统接入后再正式启用邮件重置流程。开启有风险确认、操作日志、限流与强制重登保护。
        </span></div>
        ${featureSwitchRow('recover.enabled', '开启找回密码入口', '开启时需风险确认并记录日志；关闭时登录页隐藏入口、接口直接拒绝（默认关闭）。', true)}
        ${featureSwitchRow('recover.email_reset', '邮件重置流程（转正）', '开启后使用「发送重置邮件 → 输入验证码」的正式流程（不再标 Beta），Beta 直接改密式入口关闭；需先配置邮件通道。')}
        ${featureNumRow('recover.token_valid_minutes', '重置验证码有效期', '邮件重置验证码的有效分钟数（1-1440，默认 30），一次性使用。', 1, 1440, '分钟')}
        ${featureSwitchRow('recover.force_logout', '重置后强制重新登录', '重置成功后该账号所有旧会话立即失效（默认开启）。')}
        ${featureSwitchRow('recover.log_enabled', '记录重置日志', '记录谁在什么时候给哪个账号重置了密码（默认开启）。')}
        ${featureNumRow('recover.rate_limit', '尝试限流阈值', '同一 IP/账号 15 分钟内最大尝试次数，超出锁定（1-100，默认 5）。', 1, 100, '次')}
        ${featureSwitchRow('recover.notify_user', '站内通知「密码被重置」', '重置后用户下次登录时收到站内提示（默认关闭）；邮件通知在「邮件模板」页配置。')}

        <div class="section-title">邮件模块（v1.5）</div>
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:10px;">
          手动部署默认只有 PHP（发信走 PHP 直发，原生 socket SMTP）；未配置 SMTP 时相关功能提示「邮件服务未配置」，不静默失败。
          模板内容与启停在「邮件模板」页维护，发送日志在「发送日志」页查看。
        </div>
        ${featureSwitchRow('mail.global_enabled', '邮件功能总开关', '关闭后所有发信行为停止（默认开启；实际可用性还取决于通道配置）。')}
        ${featureSelectRow('mail.channel', '发信通道', 'direct = PHP 原生 SMTP 直发；chatserver = Rust chat-server 代发（需先配置地址并测试连通）。', [
          { value: 'direct', label: 'PHP 直发（原生 SMTP）' }, { value: 'chatserver', label: 'chat-server 代发' }])}
        ${featureTextRow('mail.smtp.host', 'SMTP 主机', '如 smtp.example.com（留空 = 直发未配置，相关业务明确提示）。', 'smtp.example.com')}
        ${featureNumRow('mail.smtp.port', 'SMTP 端口', '明文 25 / STARTTLS 587（默认）/ SSL 465。', 1, 65535, '')}
        ${featureSelectRow('mail.smtp.encryption', '加密方式', 'tls = STARTTLS（默认）/ ssl = 隐式 TLS / none = 明文（仅本地调试）。', [
          { value: 'tls', label: 'STARTTLS' }, { value: 'ssl', label: 'SSL(465)' }, { value: 'none', label: '明文' }])}
        ${featureTextRow('mail.smtp.username', 'SMTP 用户名', '认证账号；留空 = 免认证（本地 MTA）。', 'user@example.com')}
        ${featureTextRow('mail.smtp.password', 'SMTP 密码/授权码', '认证密码或 SMTP 授权码（保存后仅存库，界面不回显）。', '', 'password')}
        ${featureTextRow('mail.smtp.from_email', '发件人邮箱', '多数服务商要求与认证账号一致。', 'noreply@example.com')}
        ${featureTextRow('mail.smtp.from_name', '发件人名称', '留空 = 使用站点名称。', 'IM Chat')}
        ${featureNumRow('mail.smtp.timeout', 'SMTP 超时', '连接与读超时秒数（3-60，默认 10）。', 3, 60, '秒')}
        ${featureNumRow('mail.rate_limit', '同邮箱发信限流', '同一收件邮箱每小时最大发信数（1-1000，默认 10），超出记 skipped。', 1, 1000, '封/时')}
        ${featureSwitchRow('mail.log_enabled', '发送日志', '记录每封邮件的通道/模板/收件人/结果/失败原因（默认开启）。')}
        <div class="about-row">
          <span>测试发信：向指定邮箱发送一封测试邮件（验证当前通道配置）</span>
          <span style="display:flex;gap:6px;align-items:center;">
            <input type="email" id="mail-test-to" placeholder="test@example.com" style="width:170px;height:36px;border:1px solid var(--md-outline-variant);border-radius:10px;padding:0 10px;font-size:13px;">
            <button class="md-btn tonal small" id="mail-test-btn" ${state.mailTest.sending ? 'disabled' : ''}>${state.mailTest.sending ? '发送中…' : '发送测试'}</button>
          </span>
        </div>
        <div class="inline-error" id="mail-test-result">${esc(state.mailTest.message)}</div>

        <div class="section-title">chat-server 模块（v1.5，Rust 副服务）</div>
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:10px;">
          手动部署默认没有 chat-server：不填地址即不启用，PHP 单机正常（WS 降级轮询、发信走 PHP 直发）。
          想用请在内网自行运行 chat-server（见 chat-server/ 目录），然后填地址并测试连通；连通后才允许切换代发通道与 WS 后端。
          不想用可直接删除 chat-server/ 文件夹，PHP 单机正常。
        </div>
        ${featureTextRow('chatserver.base_url', 'chat-server 地址', '内部接口地址（仅本机/内网），如 http://127.0.0.1:8082；留空 = 未部署。', 'http://127.0.0.1:8082')}
        ${featureTextRow('chatserver.internal_key', '内部接口鉴权 key', '与 chat-server 环境变量 CHATSERVER_INTERNAL_KEY 一致；留空 = 不校验（仅限内网）。', '', 'password')}
        <div class="about-row">
          <span>${esc(state.chatserver.result || '保存后点击「测试连通」，连通才可启用 chat-server 通道与 WS 后端')}</span>
          <button class="md-btn tonal small" id="chatserver-test-btn" ${state.chatserver.testing ? 'disabled' : ''}>${state.chatserver.testing ? '测试中…' : '测试连通'}</button>
        </div>

        <div class="section-title">离线消息邮件（v1.5，默认关闭）</div>
        ${featureSwitchRow('mail.offline.enabled', '离线消息邮件提醒', '接收方不在线时聚合提醒（摘要脱敏，只报数量不透露内容）；默认关闭。')}
        ${featureNumRow('mail.offline.window_minutes', '离线判定窗口', '接收方最近活跃在此窗口内则视为在线、不发提醒（1-1440 分钟，默认 10）。', 1, 1440, '分钟')}
        ${featureNumRow('mail.offline.min_interval_minutes', '提醒最小间隔', '同一用户两次提醒的最小间隔（聚合发送，不每条一封；1-1440 分钟，默认 30）。', 1, 1440, '分钟')}

        <div class="section-title">实时推送模块</div>
        ${featureSwitchRow('realtime.enabled', '长连接推送（WebSocket）', '在线即收、秒达；关闭后仅轮询。轮询始终保留作断线补偿（默认开启）。')}
        ${featureSelectRow('realtime.ws_backend', 'WS 后端', 'builtin = PHP 内置推送服务（tools/ws_server.php）；chatserver = Rust chat-server（需配置地址且可连通，容器内默认此模式）。', [
          { value: 'builtin', label: 'PHP 内置' }, { value: 'chatserver', label: 'chat-server' }])}
        ${featureNumRow('realtime.poll_interval', '轮询间隔兜底', '页面轮询增量拉取的间隔秒数（1-60，默认 3；页面隐藏时自动暂停）。', 1, 60, '秒')}
        ${featureSwitchRow('realtime.enabled', '长连接推送（WebSocket）', '在线即收、秒达；关闭后仅轮询。轮询始终保留作断线补偿（默认开启）。')}
        ${featureNumRow('realtime.poll_interval', '轮询间隔兜底', '页面轮询增量拉取的间隔秒数（1-60，默认 3；页面隐藏时自动暂停）。', 1, 60, '秒')}

        <div class="inline-error" id="features-error" style="margin-top:12px;"></div>
      </div>
    `;
  }

  /** 收集功能配置表单值 */
  function collectFeatureValues() {
    const values = {};
    document.querySelectorAll('[data-fs-key]').forEach((sw) => {
      values[sw.dataset.fsKey] = sw.classList.contains('on') ? '1' : '0';
    });
    document.querySelectorAll('[data-fs-num]').forEach((el) => {
      values[el.dataset.fsNum] = el.value.trim();
    });
    const wl = document.getElementById('fs-ext-whitelist');
    if (wl) values['upload.ext_whitelist'] = wl.value.trim();
    const regSel = document.getElementById('reg-mode-select');
    if (regSel) values['register.mode'] = regSel.value;
    document.querySelectorAll('[data-fs-text]').forEach((el) => {
      values[el.dataset.fsText] = el.value.trim();
    });
    document.querySelectorAll('[data-fs-select]').forEach((el) => {
      values[el.dataset.fsSelect] = el.value;
    });
    return values;
  }

  async function saveFeatures() {
    if (state.settingsSaving) return;
    const errEl = document.getElementById('features-error');
    const values = collectFeatureValues();
    const btn = document.getElementById('features-save');
    // 高风险：首次开启找回密码需二次风险确认（后端也校验 confirm=1）
    if (values['recover.enabled'] === '1' && state.settings['recover.enabled'] !== '1') {
      const ok = window.confirm(
        '【高风险操作确认】\n\n'
        + '即将开启「找回密码（Beta）」：开启后任何人凭用户名/邮箱即可直接重置该账号密码（无需邮箱验证）。\n\n'
        + '系统已内置保护：操作日志、限流（15 分钟窗口）、重置后强制重新登录。\n\n'
        + '仍要开启吗？'
      );
      if (!ok) return;
      values.confirm = '1';
    }
    state.settingsSaving = true;
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      const data = await api(R.adminSettings, { method: 'PUT', body: values });
      state.settings = data.settings || state.settings;
      state.settingsForm = Object.assign({}, state.settings);
      toast('功能配置已保存', 'success');
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
      toast(e.message, 'error');
    } finally {
      state.settingsSaving = false;
      render();
    }
  }

  /* ================= 操作日志面板（v1.4） ================= */

  const LOG_ACTION_LABELS = {
    'settings.update': '配置变更',
    'admin.reset_password': '管理员重置密码',
    'account.change_password': '用户修改密码',
    'recover.reset': '找回密码重置',
    'admin.invite.create': '生成邀请码',
    'admin.invite.delete': '删除邀请码',
  };

  function logsPanelHTML(compact) {
    const logs = state.logs.list;
    return `
      <div class="mgmt-header">
        <span class="title">操作日志</span>
        <div class="actions">
          <select class="audit-scope" id="log-action-filter">
            <option value="">全部动作</option>
            ${Object.entries(LOG_ACTION_LABELS).map(([k, v]) => `<option value="${k}" ${state.logs.action === k ? 'selected' : ''}>${v}</option>`).join('')}
          </select>
          <button class="md-btn tonal small" id="log-refresh">刷新</button>
        </div>
      </div>
      <div class="mgmt-body ${compact ? 'compact' : ''}">
        ${logs.length === 0 ? `
          <div style="padding:24px;text-align:center;color:var(--md-on-surface-variant);font-size:13px;">暂无日志记录</div>
        ` : `
          <table class="mgmt-table">
            <thead><tr><th>时间</th><th>动作</th><th>操作人</th><th>目标</th><th>详情</th><th>IP</th></tr></thead>
            <tbody>
              ${logs.map((r) => `
                <tr>
                  <td style="white-space:nowrap;">${esc(String(r.created_at).slice(0, 19))}</td>
                  <td>${esc(LOG_ACTION_LABELS[r.action] || r.action)}</td>
                  <td>${esc(r.actor_name || '系统')}</td>
                  <td style="max-width:180px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.target)}">${esc(r.target)}</td>
                  <td style="max-width:280px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.detail || '')}">${esc(r.detail || '')}</td>
                  <td>${esc(r.ip)}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          <div style="text-align:center;padding:12px;">
            <button class="md-btn tonal small" id="log-more" ${state.logs.loading ? 'disabled' : ''}>${state.logs.loading ? '加载中…' : '加载更早记录'}</button>
          </div>
        `}
      </div>
    `;
  }

  async function loadLogs(reset) {
    if (state.logs.loading) return;
    state.logs.loading = true;
    if (reset) state.logs.list = [];
    render();
    try {
      const params = { limit: 50 };
      if (state.logs.action !== '') params.action = state.logs.action;
      if (!reset && state.logs.list.length > 0) {
        params.before_id = state.logs.list[state.logs.list.length - 1].id;
      }
      const data = await api(R.adminLogs, { query: params });
      state.logs.list = reset ? (data.list || []) : state.logs.list.concat(data.list || []);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.logs.loading = false;
      render();
    }
  }

  /* ================= 邮件模板面板（v1.5）：内容 / 变量 / 启停 ================= */

  const MAIL_TPLS = [
    { key: 'register_verify', label: '注册验证', vars: '{{site_name}} {{username}} {{code}} {{minutes}} {{link}} {{raw_link_block}}' },
    { key: 'password_change_verify', label: '改密验证', vars: '{{site_name}} {{username}} {{code}} {{minutes}}' },
    { key: 'password_reset', label: '找回密码（邮件重置）', vars: '{{site_name}} {{login}} {{code}} {{minutes}} {{link}} {{raw_link_block}}' },
    { key: 'password_reset_notify', label: '密码被重置通知', vars: '{{site_name}} {{username}} {{time}}' },
    { key: 'register_welcome', label: '注册欢迎', vars: '{{site_name}} {{username}}' },
    { key: 'offline_message', label: '离线消息提醒（默认停用）', vars: '{{site_name}} {{username}} {{count}} {{summary}}' },
    { key: 'login_alert', label: '登录异常通知（默认停用，触发 P1 接入）', vars: '{{site_name}} {{username}} {{time}} {{ip}}' },
  ];

  function mailTplPanelHTML(compact) {
    return `
      <div class="mgmt-header">
        <span class="title">邮件模板</span>
        <div class="actions">
          <button class="md-btn filled" id="mailtpl-save" ${state.settingsSaving ? 'disabled' : ''}>${state.settingsSaving ? '保存中…' : '保存模板'}</button>
        </div>
      </div>
      <div class="mgmt-body ${compact ? 'compact' : ''}">
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:14px;">
          变量以 {{name}} 形式嵌入，保存时统一替换；{{raw_link_block}} 为受控 HTML（激活/重置链接），不转义。
          站点名称与站点地址（功能配置 → 邮件模块）会自动注入。
        </div>
        ${MAIL_TPLS.map((t) => {
          const enabled = state.settingsForm['mail.tpl.' + t.key + '_enabled'] === '1';
          return `
            <details class="mail-tpl-item" style="margin-bottom:10px;border:1px solid var(--md-outline-variant);border-radius:12px;padding:10px 14px;">
              <summary style="display:flex;align-items:center;gap:10px;cursor:pointer;font-size:14px;font-weight:500;">
                <span class="switch ${enabled ? 'on' : ''}" data-tpl-enabled="${t.key}" style="flex:none;"></span>
                ${esc(t.label)}
                <small style="color:var(--md-on-surface-variant);font-weight:400;margin-left:auto;">${esc(t.vars)}</small>
              </summary>
              <div class="form-field" style="margin-top:10px;">
                <label>主题</label>
                <input data-tpl-subject="${t.key}" value="${esc(state.settingsForm['mail.tpl.' + t.key + '_subject'] || '')}" maxlength="200">
              </div>
              <div class="form-field">
                <label>正文（HTML）</label>
                <textarea data-tpl-body="${t.key}" rows="5" maxlength="5000" style="width:100%;border:1px solid var(--md-outline-variant);border-radius:10px;padding:8px;font-size:13px;background:var(--md-surface-container);color:var(--md-on-surface);">${esc(state.settingsForm['mail.tpl.' + t.key + '_body'] || '')}</textarea>
              </div>
            </details>
          `;
        }).join('')}
        <div class="inline-error" id="mailtpl-error"></div>
      </div>
    `;
  }

  async function saveMailTemplates() {
    if (state.settingsSaving) return;
    const values = {};
    document.querySelectorAll('[data-tpl-enabled]').forEach((sw) => {
      values['mail.tpl.' + sw.dataset.tplEnabled + '_enabled'] = sw.classList.contains('on') ? '1' : '0';
    });
    document.querySelectorAll('[data-tpl-subject]').forEach((el) => {
      values['mail.tpl.' + el.dataset.tplSubject + '_subject'] = el.value;
    });
    document.querySelectorAll('[data-tpl-body]').forEach((el) => {
      values['mail.tpl.' + el.dataset.tplBody + '_body'] = el.value;
    });
    state.settingsSaving = true;
    render();
    try {
      await api(R.adminSettings, { method: 'PUT', body: values });
      toast('邮件模板已保存', 'success');
      await loadSettings();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.settingsSaving = false;
      render();
    }
  }

  /* ================= 发送日志面板（v1.5） ================= */

  function mailLogsPanelHTML(compact) {
    const list = state.mailLogs.list;
    return `
      <div class="mgmt-header">
        <span class="title">发送日志</span>
        <div class="actions">
          <button class="md-btn tonal small" id="maillogs-refresh">${state.mailLogs.loading ? '刷新中…' : '刷新'}</button>
        </div>
      </div>
      <div class="mgmt-body ${compact ? 'compact' : ''}">
        ${list.length === 0 ? `
          <div style="padding:24px;text-align:center;color:var(--md-on-surface-variant);font-size:13px;">暂无发送记录（发送日志开关需在功能配置中开启）</div>
        ` : `
          <table class="mgmt-table">
            <thead><tr><th>时间</th><th>通道</th><th>模板</th><th>收件人</th><th>主题</th><th>结果</th><th>失败原因</th></tr></thead>
            <tbody>
              ${list.map((r) => `
                <tr>
                  <td style="white-space:nowrap;">${esc(String(r.created_at).slice(0, 19))}</td>
                  <td>${r.channel === 'chatserver' ? 'chat-server' : 'PHP 直发'}</td>
                  <td>${esc(r.template)}</td>
                  <td>${esc(r.to_email)}</td>
                  <td style="max-width:200px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.subject)}">${esc(r.subject)}</td>
                  <td>${r.status === 'success' ? '<span class="chip user" style="color:#1e7b36;">成功</span>'
                       : r.status === 'skipped' ? '<span class="chip" style="color:var(--md-on-surface-variant);">跳过</span>'
                       : '<span class="chip admin" style="background:#fdeceb;color:#b3261e;">失败</span>'}</td>
                  <td style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${esc(r.error || '')}">${esc(r.error || '-')}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>
          <div style="text-align:center;padding:12px;">
            <button class="md-btn tonal small" id="maillogs-more" ${state.mailLogs.loading ? 'disabled' : ''}>${state.mailLogs.loading ? '加载中…' : '加载更早记录'}</button>
          </div>
        `}
      </div>
    `;
  }

  async function loadMailLogs(reset) {
    if (state.mailLogs.loading) return;
    state.mailLogs.loading = true;
    if (reset) state.mailLogs.list = [];
    render();
    try {
      const params = { limit: 50 };
      if (!reset && state.mailLogs.list.length > 0) {
        params.before_id = state.mailLogs.list[state.mailLogs.list.length - 1].id;
      }
      const data = await api('admin/mail/logs', { query: params });
      state.mailLogs.list = reset ? (data.list || []) : state.mailLogs.list.concat(data.list || []);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.mailLogs.loading = false;
      render();
    }
  }

  async function testChatserver() {
    if (state.chatserver.testing) return;
    state.chatserver.testing = true;
    state.chatserver.result = '';
    render();
    try {
      await api('admin/chatserver/test', { method: 'POST', body: {} });
      state.chatserver.result = '✓ chat-server 连接正常，可切换代发通道与 WS 后端';
    } catch (e) {
      state.chatserver.result = '✗ ' + e.message;
    } finally {
      state.chatserver.testing = false;
      render();
    }
  }

  async function sendTestMail() {
    if (state.mailTest.sending) return;
    const toEl = document.getElementById('mail-test-to');
    const to = toEl ? toEl.value.trim() : '';
    if (!to) { state.mailTest.message = '请先填写测试收件邮箱'; render(); return; }
    state.mailTest.sending = true;
    state.mailTest.message = '';
    render();
    try {
      await api('admin/mail/test', { method: 'POST', body: { to } });
      state.mailTest.message = '✓ 测试邮件已发送，请查收（含垃圾箱）';
    } catch (e) {
      state.mailTest.message = '✗ ' + e.message;
    } finally {
      state.mailTest.sending = false;
      render();
    }
  }

  function adminMenuHTML() {
    const tabs = [
      { key: 'users', icon: 'contacts', label: '用户管理', desc: '创建、编辑、封禁与解封', enabled: true },
      { key: 'groups', icon: 'group', label: '群聊管理', desc: '查看全部群聊与解散', enabled: true },
      { key: 'system', icon: 'tune', label: '系统设置', desc: '站点名称、Logo、图标与伪静态', enabled: true },
      { key: 'messages', icon: 'shield', label: '消息审核', desc: '全站消息查看 / 删除违规 / 恢复', enabled: true },
      { key: 'features', icon: 'tune', label: '功能配置', desc: '好友 / 账号 / 消息 / 上传 / 找回 / 邮件 / 实时', enabled: true },
      { key: 'mailtpl', icon: 'mail', label: '邮件模板', desc: '内容 / 变量 / 启停（v1.5）', enabled: true },
      { key: 'maillogs', icon: 'mail', label: '发送日志', desc: '通道 / 结果 / 失败原因（v1.5）', enabled: true },
      { key: 'invites', icon: 'person_add', label: '注册邀请码', desc: '生成邀请码（次数与有效期）', enabled: true },
      { key: 'logs', icon: 'database', label: '操作日志', desc: '配置变更与密码重置审计', enabled: true },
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
    if (state.activeTab === 'invites') return invitesPanelHTML(compact);
    if (state.activeTab === 'logs') return logsPanelHTML(compact);
    if (state.activeTab === 'mailtpl') return mailTplPanelHTML(compact);
    if (state.activeTab === 'maillogs') return mailLogsPanelHTML(compact);
    if (state.activeTab === 'features') return featuresPanelHTML();
    return usersPanelHTML(compact);
  }

  /* ================= 注册邀请码面板（v1.4） ================= */

  function inviteStatusChip(status) {
    if (status === 'active') return '<span class="chip user">可使用</span>';
    if (status === 'exhausted') return '<span class="chip" style="background:var(--md-surface-container-high);color:var(--md-on-surface-variant);">已用完</span>';
    return '<span class="chip admin" style="background:#fdeceb;color:#b3261e;">已过期</span>';
  }

  function invitesPanelHTML(compact) {
    const inv = state.invites;
    return `
      <div class="mgmt-header">
        <span class="title">注册邀请码</span>
        <div class="actions"></div>
      </div>
      <div class="mgmt-body ${compact ? 'compact' : ''}">
        <div style="color:var(--md-on-surface-variant);font-size:13px;margin-bottom:14px;">
          注册模式为「邀请码注册」时，新用户需凭有效邀请码注册。一码有次数上限与有效期，可多次使用，用完或过期自动失效。
          <a href="javascript:void(0)" id="invite-goto-settings" style="color:var(--md-primary);text-decoration:none;">前往功能配置切换注册模式 →</a>
        </div>

        <div class="section-title">生成新邀请码</div>
        <div class="invite-create-row">
          <label>可使用次数 <input type="number" id="invite-max-uses" min="1" max="1000" value="${esc(inv.form.max_uses)}"></label>
          <label>有效期（天） <input type="number" id="invite-valid-days" min="1" max="365" value="${esc(inv.form.valid_days)}"></label>
          <button class="md-btn filled" id="invite-create-btn" ${inv.creating ? 'disabled' : ''}>${inv.creating ? '生成中…' : '生成邀请码'}</button>
        </div>
        <div class="inline-error" id="invite-error">${esc(inv.error)}</div>

        <div class="section-title">邀请码列表（${inv.list.length}）</div>
        ${inv.list.length === 0 ? `
          <div style="padding:24px;text-align:center;color:var(--md-on-surface-variant);font-size:13px;">还没有邀请码，先在上方生成一个</div>
        ` : `
          <table class="mgmt-table">
            <thead><tr><th>邀请码</th><th>使用情况</th><th>有效期至</th><th>状态</th><th>创建人</th><th></th></tr></thead>
            <tbody>
              ${inv.list.map((c) => `
                <tr>
                  <td><code style="font-size:13px;font-weight:600;letter-spacing:1px;">${esc(c.code)}</code></td>
                  <td>${c.used_count} / ${c.max_uses} 次</td>
                  <td>${esc(String(c.expires_at).slice(0, 19))}</td>
                  <td>${inviteStatusChip(c.status)}</td>
                  <td>${esc(c.creator_name || '系统')}</td>
                  <td><button class="md-btn text danger small" data-invite-del="${c.id}">删除</button></td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        `}
      </div>
    `;
  }

  async function createInvite() {
    if (state.invites.creating) return;
    const usesEl = document.getElementById('invite-max-uses');
    const daysEl = document.getElementById('invite-valid-days');
    const errEl = document.getElementById('invite-error');
    state.invites.error = '';
    const maxUses = parseInt(usesEl ? usesEl.value : '0', 10);
    const validDays = parseInt(daysEl ? daysEl.value : '0', 10);
    if (!Number.isFinite(maxUses) || maxUses < 1 || maxUses > 1000) {
      state.invites.error = '可使用次数需在 1 - 1000 之间';
      if (errEl) errEl.textContent = state.invites.error;
      return;
    }
    if (!Number.isFinite(validDays) || validDays < 1 || validDays > 365) {
      state.invites.error = '有效期需在 1 - 365 天之间';
      if (errEl) errEl.textContent = state.invites.error;
      return;
    }
    state.invites.creating = true;
    render();
    try {
      const data = await api(R.adminInviteCodes, {
        method: 'POST',
        body: { max_uses: maxUses, valid_days: validDays },
      });
      state.invites.form = { max_uses: maxUses, valid_days: validDays };
      toast('邀请码已生成：' + (data.invite ? data.invite.code : ''), 'success');
      await loadInvites();
    } catch (e) {
      state.invites.error = e.message;
      toast(e.message, 'error');
    } finally {
      state.invites.creating = false;
      render();
    }
  }

  async function deleteInvite(id) {
    if (!confirm('确定删除该邀请码？删除后立即失效。')) return;
    try {
      await api(R.adminInviteCode(id), { method: 'DELETE' });
      toast('邀请码已删除', 'success');
      await loadInvites();
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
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
      const titles = { users: '用户管理', groups: '群聊管理', system: '系统设置', messages: '消息审核', features: '功能配置', invites: '注册邀请码', logs: '操作日志', mailtpl: '邮件模板', maillogs: '发送日志' };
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
        if (state.activeTab === 'logs') {
          await loadLogs(true);
          return;
        }
        if (state.activeTab === 'maillogs') {
          await loadMailLogs(true);
          return;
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
        if (state.activeTab === 'logs') {
          await loadLogs(true);
        }
        if (state.activeTab === 'maillogs') {
          await loadMailLogs(true);
        }
      };
    });

    // ---- 功能配置面板（v1.4） ----
    app.querySelectorAll('[data-fs-key]').forEach((sw) => {
      sw.onclick = () => { sw.classList.toggle('on'); };
    });
    const featuresSave = document.getElementById('features-save');
    if (featuresSave) featuresSave.onclick = saveFeatures;

    // ---- 邀请码面板（v1.4） ----
    const inviteCreate = document.getElementById('invite-create-btn');
    if (inviteCreate) inviteCreate.onclick = createInvite;
    const inviteGoto = document.getElementById('invite-goto-settings');
    if (inviteGoto) inviteGoto.onclick = () => { state.activeTab = 'features'; render(); };
    app.querySelectorAll('[data-invite-del]').forEach((btn) => {
      btn.onclick = () => deleteInvite(Number(btn.dataset.inviteDel));
    });

    // ---- 操作日志面板（v1.4） ----
    const logFilter = document.getElementById('log-action-filter');
    if (logFilter) logFilter.onchange = () => { state.logs.action = logFilter.value; loadLogs(true); };
    const logRefresh = document.getElementById('log-refresh');
    if (logRefresh) logRefresh.onclick = () => loadLogs(true);
    const logMore = document.getElementById('log-more');
    if (logMore) logMore.onclick = () => loadLogs(false);

    // ---- 邮件模块（v1.5） ----
    const chatserverTest = document.getElementById('chatserver-test-btn');
    if (chatserverTest) chatserverTest.onclick = testChatserver;
    const mailTestBtn = document.getElementById('mail-test-btn');
    if (mailTestBtn) mailTestBtn.onclick = sendTestMail;
    const mailTestTo = document.getElementById('mail-test-to');
    if (mailTestTo) mailTestTo.addEventListener('input', () => { state.mailTest.to = mailTestTo.value; });

    // ---- 邮件模板面板（v1.5） ----
    const mailtplSave = document.getElementById('mailtpl-save');
    if (mailtplSave) mailtplSave.onclick = saveMailTemplates;
    document.querySelectorAll('[data-tpl-enabled]').forEach((sw) => {
      sw.onclick = (e) => { e.preventDefault(); e.stopPropagation(); sw.classList.toggle('on'); };
    });

    // ---- 发送日志面板（v1.5） ----
    const maillogsRefresh = document.getElementById('maillogs-refresh');
    if (maillogsRefresh) maillogsRefresh.onclick = () => loadMailLogs(true);
    const maillogsMore = document.getElementById('maillogs-more');
    if (maillogsMore) maillogsMore.onclick = () => loadMailLogs(false);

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
