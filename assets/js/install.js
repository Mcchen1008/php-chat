/* ============================================================
 * IM Chat · 安装向导逻辑
 * 与主站同一套前端写法（Material You，JS 渲染，不混 PHP 模板）。
 * 后端动作接口：install.php?action=check_env / test_db / migrate / create_admin
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || {};
  const STEP_LABELS = ['欢迎', '数据库', '建表', '管理员', '完成'];
  const state = {
    step: 1,
    env: null,            // 环境检查结果
    db: { host: '127.0.0.1', port: '3306', database: 'phpchat', username: '', password: '', create_db: true },
    dbTesting: false,
    dbTested: false,
    mysqlVersion: '',
    dbSteps: null,        // 连接测试步骤清单
    dbError: '',
    migrateSteps: null,   // 建表步骤清单
    migrating: false,
    admin: { userid: '', username: '', email: '', password: '', confirm: '' },
    adminError: '',
    adminLoading: false,
  };
  const app = document.getElementById('app');

  /** 安装向导动作请求（install.php?action=...） */
  async function installApi(action, body) {
    const resp = await fetch('install.php?action=' + encodeURIComponent(action), {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      credentials: 'same-origin',
    });
    const json = await resp.json().catch(() => null);
    if (!json || json.code !== 0) {
      const err = new Error((json && json.message) || '请求失败（HTTP ' + resp.status + '）');
      err.data = json ? json.data : null;
      err.code = json ? json.code : -1;
      throw err;
    }
    return json;
  }

  /* ---------- 公共片段 ---------- */

  // 步骤指示条（1-5 步进度）
  function stepsBar() {
    return `
      <div class="steps">
        ${STEP_LABELS.map((_, i) => `<div class="step-dot ${i < state.step ? 'done' : ''}"></div>`).join('')}
      </div>
      <div class="step-labels">${STEP_LABELS.map((l, i) => `<span>${i + 1} ${l}</span>`).join('')}</div>
    `;
  }

  // 环境检查清单
  function envList() {
    if (!state.env) return '<div class="migrate-steps"><div class="migrate-row pending"><span class="m-icon">' + icon('refresh') + '</span><span class="m-name">正在检查环境…</span></div></div>';
    return `<div class="check-list">
      ${state.env.env.map((c) => `
        <div class="check-item ${c.ok ? 'ok' : 'bad'}">
          <span class="c-icon">${icon(c.ok ? 'check' : 'close', 20)}</span>
          <div class="c-info">
            <div class="c-name">${esc(c.name)}</div>
            <div class="c-desc">${esc(c.desc || '')}</div>
          </div>
          <span class="c-value">${esc(c.value || '')}</span>
        </div>
      `).join('')}
    </div>`;
  }

  // 动作步骤清单（连接测试 / 建表结果）
  function stepRows(rows, pendingText) {
    if (!rows) {
      return `<div class="migrate-steps"><div class="migrate-row pending">
        <span class="m-icon">${icon('refresh')}</span><span class="m-name">${esc(pendingText || '等待执行…')}</span>
      </div></div>`;
    }
    return `<div class="migrate-steps">
      ${rows.map((r) => `
        <div class="migrate-row ${r.ok ? 'ok' : 'bad'}">
          <span class="m-icon">${icon(r.ok ? 'check' : 'close', 20)}</span>
          <div class="m-name">${esc(r.name)}</div>
        </div>
      `).join('')}
    </div>`;
  }

  /* ---------- 各步骤页面 ---------- */

  // 步骤 1：欢迎 + 环境检查
  function renderWelcome() {
    return `
      <div class="auth-card">
        ${stepsBar()}
        <div class="auth-hero">
          <div class="hero-icon">${icon('chat', 36)}</div>
          <div class="auth-title">欢迎安装 IM Chat</div>
          <div class="auth-sub">安装向导将引导你完成：环境检查 → 数据库配置 → 自动建表 → 创建管理员。<br>全程约 1 分钟。</div>
        </div>
        ${envList()}
        <div class="auth-actions">
          <button class="md-btn filled block" id="next-btn" ${state.env && state.env.all_ok ? '' : 'disabled'}>下一步</button>
        </div>
      </div>
    `;
  }

  // 步骤 2：数据库配置（测试连接成功才能继续）
  function renderDatabase() {
    const d = state.db;
    return `
      <div class="auth-card">
        ${stepsBar()}
        <div class="auth-hero">
          <div class="hero-icon">${icon('database', 36)}</div>
          <div class="auth-title">配置数据库</div>
          <div class="auth-sub">填写 MySQL 连接信息，测试连接成功后才能继续</div>
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label>主机地址</label>
            <input id="db-host" value="${esc(d.host)}" placeholder="127.0.0.1">
          </div>
          <div class="form-field">
            <label>端口</label>
            <input id="db-port" value="${esc(d.port)}" placeholder="3306">
          </div>
          <div class="form-field">
            <label>数据库名</label>
            <input id="db-name" value="${esc(d.database)}" placeholder="phpchat">
          </div>
          <div class="form-field">
            <label>用户名</label>
            <input id="db-user" value="${esc(d.username)}" placeholder="root">
          </div>
          <div class="form-field">
            <label>密码</label>
            <input id="db-pass" type="password" value="${esc(d.password)}" placeholder="数据库密码">
          </div>
        </div>
        <div class="switch-row" style="margin-top:4px;">
          <div><div class="label">自动创建数据库</div><div class="desc">若库不存在则执行 CREATE DATABASE</div></div>
          <div class="switch ${d.create_db ? 'on' : ''}" id="db-createdb"></div>
        </div>
        ${stepRows(state.dbSteps, '尚未测试连接')}
        <div class="inline-error" id="db-error">${state.dbTested ? '连接成功' + (state.mysqlVersion ? '，MySQL ' + esc(state.mysqlVersion) : '') : esc(state.dbError)}</div>
        <div class="auth-actions" style="flex-direction:row;">
          <button class="md-btn tonal" id="test-btn" style="flex:1;">${state.dbTesting ? '测试中…' : '测试连接'}</button>
          <button class="md-btn filled" id="next-btn" style="flex:1;" ${state.dbTested ? '' : 'disabled'}>下一步</button>
        </div>
      </div>
    `;
  }

  // 步骤 3：自动建表 + 写入配置
  function renderMigrate() {
    const done = state.migrateSteps && state.migrateSteps.every((r) => r.ok);
    return `
      <div class="auth-card">
        ${stepsBar()}
        <div class="auth-hero">
          <div class="hero-icon">${icon('database', 36)}</div>
          <div class="auth-title">创建数据表</div>
          <div class="auth-sub">将自动创建 users / friend_requests / friendships / messages / settings / groups / group_members / group_messages 共 8 张表，并写入 config.php</div>
        </div>
        ${stepRows(state.migrateSteps, state.migrating ? '正在安装…' : '等待执行')}
        <div class="inline-error" id="migrate-error"></div>
        <div class="auth-actions" style="flex-direction:row;">
          <button class="md-btn tonal" id="retry-btn" style="flex:1;" ${state.migrating ? 'disabled' : ''}>重新执行</button>
          <button class="md-btn filled" id="next-btn" style="flex:1;" ${done ? '' : 'disabled'}>下一步</button>
        </div>
      </div>
    `;
  }

  // 步骤 4：创建管理员
  function renderAdmin() {
    const a = state.admin;
    return `
      <div class="auth-card">
        ${stepsBar()}
        <div class="auth-hero">
          <div class="hero-icon">${icon('shield', 36)}</div>
          <div class="auth-title">创建管理员账号</div>
          <div class="auth-sub">管理员可登录管理后台创建普通用户、封禁与解封账号</div>
        </div>
        <div class="form-grid">
          <div class="form-field">
            <label>用户ID（登录名）</label>
            <input id="adm-userid" value="${esc(a.userid)}" placeholder="3-32 位，字母/数字/下划线，唯一不可重复">
          </div>
          <div class="form-field">
            <label>用户名（展示名）</label>
            <input id="adm-name" value="${esc(a.username)}" placeholder="2-32 位，中文/字母/数字/下划线，可重复">
          </div>
          <div class="form-field">
            <label>邮箱</label>
            <input id="adm-email" value="${esc(a.email)}" placeholder="admin@example.com">
          </div>
          <div class="form-field">
            <label>密码</label>
            <input id="adm-pass" type="password" value="${esc(a.password)}" placeholder="至少 6 位">
          </div>
          <div class="form-field">
            <label>确认密码</label>
            <input id="adm-confirm" type="password" value="${esc(a.confirm)}" placeholder="再次输入密码">
          </div>
        </div>
        <div class="inline-error" id="adm-error">${esc(state.adminError)}</div>
        <div class="auth-actions">
          <button class="md-btn filled block" id="create-btn" ${state.adminLoading ? 'disabled' : ''}>
            ${state.adminLoading ? '创建中…' : '创建管理员并完成安装'}
          </button>
        </div>
        <div class="auth-footnote">密码使用 password_hash 加密存储，数据库中不保存明文</div>
      </div>
    `;
  }

  // 步骤 5：完成
  function renderDone() {
    return `
      <div class="auth-card">
        <div class="auth-hero">
          <div class="hero-icon success">${icon('done_all', 36)}</div>
          <div class="auth-title">安装完成</div>
          <div class="auth-sub">install.lock 已生成，安装向导已关闭；再次访问安装页会提示“已安装”</div>
        </div>
        <div class="about-row"><span>站点名称</span><span class="value">IM Chat</span></div>
        <div class="about-row"><span>用户ID（登录名）</span><span class="value">${esc(state.admin.userid)}</span></div>
        <div class="about-row"><span>用户名（展示名）</span><span class="value">${esc(state.admin.username)}</span></div>
        <div class="about-row"><span>MySQL 版本</span><span class="value">${esc(state.mysqlVersion || '-')}</span></div>
        <div class="auth-actions">
          <button class="md-btn filled block" id="go-login">进入登录页</button>
        </div>
        <div class="auth-footnote">普通用户由管理员在「管理后台 → 用户管理」中创建</div>
      </div>
    `;
  }

  // 已安装锁屏页
  function renderLocked() {
    const lock = boot.lock || {};
    return `
      <div class="auth-wrap"><div class="auth-card">
        <div class="auth-hero">
          <div class="hero-icon">${icon('lock', 36)}</div>
          <div class="auth-title">系统已安装</div>
          <div class="auth-sub">检测到 install.lock，安装向导已关闭。<br>如需重新安装，请删除站点目录下的 install.lock 与 config.php 后刷新本页。</div>
        </div>
        ${lock.installed_at ? `
          <div class="about-row"><span>安装时间</span><span class="value">${esc(lock.installed_at)}</span></div>
          <div class="about-row"><span>PHP 版本</span><span class="value">${esc(lock.php_version || '-')}</span></div>
          <div class="about-row"><span>MySQL 版本</span><span class="value">${esc(lock.mysql_version || '-')}</span></div>
        ` : ''}
        <div class="auth-actions">
          <button class="md-btn filled block" id="go-app">进入首页</button>
        </div>
      </div></div>
    `;
  }

  /* ---------- 渲染与事件 ---------- */

  function render() {
    if (boot.installed) {
      app.innerHTML = `<div class="auth-wrap">${renderLocked()}</div>`;
      const btn = document.getElementById('go-app');
      if (btn) btn.onclick = () => { location.href = PAGE_URL.app; };
      return;
    }

    let inner = '';
    if (state.step === 1) inner = renderWelcome();
    else if (state.step === 2) inner = renderDatabase();
    else if (state.step === 3) inner = renderMigrate();
    else if (state.step === 4) inner = renderAdmin();
    else inner = renderDone();
    app.innerHTML = `<div class="auth-wrap">${inner}</div>`;
    bindEvents();
  }

  function bindEvents() {
    // ---- 步骤 1 ----
    const nextBtn = document.getElementById('next-btn');
    if (state.step === 1 && nextBtn) {
      nextBtn.onclick = () => { state.step = 2; render(); };
    }

    // ---- 步骤 2：数据库表单 ----
    if (state.step === 2) {
      const bind = (id, key, isNum) => {
        const el = document.getElementById(id);
        el.addEventListener('input', () => {
          state.db[key] = el.value;
          state.dbTested = false;      // 表单变化后需重新测试
          const nb = document.getElementById('next-btn');
          if (nb) nb.disabled = true;
        });
        if (isNum) el.addEventListener('input', () => { el.value = el.value.replace(/[^0-9]/g, ''); });
      };
      bind('db-host', 'host');
      bind('db-port', 'port', true);
      bind('db-name', 'database');
      bind('db-user', 'username');
      bind('db-pass', 'password');

      const cd = document.getElementById('db-createdb');
      cd.onclick = () => {
        state.db.create_db = !state.db.create_db;
        cd.classList.toggle('on', state.db.create_db);
      };

      document.getElementById('test-btn').onclick = async () => {
        if (state.dbTesting) return;
        state.dbTesting = true;
        state.dbError = '';
        const btn = document.getElementById('test-btn');
        if (btn) btn.textContent = '测试中…';
        try {
          const resp = await installApi('test_db', {
            host: state.db.host,
            port: parseInt(state.db.port, 10) || 3306,
            database: state.db.database,
            username: state.db.username,
            password: state.db.password,
            create_db: state.db.create_db,
          });
          state.dbSteps = resp.data.steps;
          state.mysqlVersion = resp.data.mysql_version;
          state.dbTested = true;
          toast('数据库连接成功', 'success');
        } catch (e) {
          state.dbSteps = (e.data && e.data.steps) || null;
          state.dbError = e.message;
          state.dbTested = false;
        } finally {
          state.dbTesting = false;
          render();
        }
      };

      const next2 = document.getElementById('next-btn');
      if (next2) next2.onclick = () => { state.step = 3; state.migrateSteps = null; render(); };
    }

    // ---- 步骤 3：建表（进入即自动执行） ----
    if (state.step === 3) {
      if (!state.migrateSteps && !state.migrating) runMigrate();
      const next3 = document.getElementById('next-btn');
      if (next3) next3.onclick = () => { state.step = 4; render(); };
      const retry = document.getElementById('retry-btn');
      if (retry) retry.onclick = () => { state.migrateSteps = null; render(); };
    }

    // ---- 步骤 4：管理员表单 ----
    if (state.step === 4) {
      const bindA = (id, key) => {
        document.getElementById(id).addEventListener('input', (e) => { state.admin[key] = e.target.value; });
      };
      bindA('adm-userid', 'userid');
      bindA('adm-name', 'username');
      bindA('adm-email', 'email');
      bindA('adm-pass', 'password');
      bindA('adm-confirm', 'confirm');

      document.getElementById('create-btn').onclick = async () => {
        if (state.adminLoading) return;
        const errEl = document.getElementById('adm-error');
        errEl.textContent = '';
        // 前端先行校验（最终以后端为准）
        if (!/^[A-Za-z0-9][A-Za-z0-9_]{2,31}$/.test(state.admin.userid.trim())) {
          errEl.textContent = '用户ID需 3-32 位，仅字母/数字/下划线，且以字母或数字开头';
          return;
        }
        if (state.admin.password !== state.admin.confirm) {
          errEl.textContent = '两次输入的密码不一致';
          return;
        }
        state.adminLoading = true;
        const btn = document.getElementById('create-btn');
        if (btn) { btn.disabled = true; btn.textContent = '创建中…'; }
        try {
          await installApi('create_admin', {
            userid: state.admin.userid.trim(),
            username: state.admin.username,
            email: state.admin.email,
            password: state.admin.password,
          });
          state.step = 5;
          toast('安装完成', 'success');
        } catch (e) {
          state.adminError = e.message;
        } finally {
          state.adminLoading = false;
          render();
        }
      };
    }

    // ---- 步骤 5 ----
    const goLogin = document.getElementById('go-login');
    if (goLogin) goLogin.onclick = () => { location.href = PAGE_URL.login; };
  }

  async function runMigrate() {
    state.migrating = true;
    render();
    try {
      const resp = await installApi('migrate');
      state.migrateSteps = resp.data.steps;
      toast('建表完成', 'success');
    } catch (e) {
      state.migrateSteps = (e.data && e.data.steps) || [{ name: '安装中断', ok: false }];
      const errEl = document.getElementById('migrate-error');
      if (errEl) errEl.textContent = e.message;
      toast(e.message, 'error');
    } finally {
      state.migrating = false;
      render();
    }
  }

  /* ---------- 启动 ---------- */
  async function init() {
    render();
    if (!boot.installed) {
      // 进入向导先做环境检查
      try {
        const resp = await installApi('check_env');
        state.env = resp.data;
      } catch (e) {
        state.env = { env: [{ name: '环境检查失败', value: '', ok: false, desc: e.message }], all_ok: false };
      }
      render();
    }
  }
  init();
})();
