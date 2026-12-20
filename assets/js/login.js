/* ============================================================
 * IM Chat · 登录页逻辑（Material You 卡片式布局，与主站统一视觉）
 * 接口地址集中定义见 core.js 顶部 API_ROUTES
 *
 * v1.4：自助注册入口 —— 由后台 register.mode 控制：
 *   off 关闭（默认，显示「账号由管理员创建」） / invite 邀请码注册 / open 开放注册。
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'login', site: 'IM Chat' };
  const state = {
    loading: false,
    error: '',
    view: 'login',        // login 登录 | register 注册 | recover 找回密码
    regMode: 'off',       // off | invite | open（由 auth/register/mode 探测）
    regLoading: false,
    regError: '',
    recoverEnabled: false,     // 找回密码开关（recover/status 探测；默认关闭）
    recoverEmailReset: false,  // 邮件重置流程（true=正式流程：请求邮件 → 验证码重置）
    recStage: 'request',       // 邮件流程阶段：request 请求邮件 | confirm 验证码重置
    recLogin: '',              // 已提交账号（第二阶段固定使用）
    recEmailMasked: '',        // 脱敏邮箱（展示）
    recLoading: false,
    recError: '',
    recDone: false,            // 找回成功提示
  };
  const app = document.getElementById('app');

  /** 启动：探测注册模式与找回密码开关（决定入口显示） */
  async function init() {
    try {
      const data = await api(API_ROUTES.registerMode);
      state.regMode = (data && data.mode) || 'off';
    } catch (e) {
      state.regMode = 'off';   // 探测失败按关闭处理（入口隐藏）
    }
    try {
      const data = await api(API_ROUTES.recoverStatus);
      state.recoverEnabled = !!(data && data.enabled);
      state.recoverEmailReset = !!(data && data.email_reset);
    } catch (e) {
      state.recoverEnabled = false;
    }
    render();
  }

  /* ================= 登录视图 ================= */

  function loginHTML() {
    const regOpen = state.regMode === 'invite' || state.regMode === 'open';
    return `
      <div class="auth-wrap">
        <div class="auth-card">
          <div class="auth-hero">
            <div class="hero-icon">${icon('chat', 36)}</div>
            <div class="auth-title">${esc(boot.site || 'IM Chat')}</div>
            <div class="auth-sub">${regOpen ? '登录后开始聊天 · 新用户可自助注册' : '登录后开始聊天 · 账号由管理员统一创建，暂不支持自助注册'}</div>
          </div>
          ${boot.banned ? `
            <div class="notice">${icon('warning', 20)}<span>你的账号已被封禁，如有疑问请联系管理员</span></div>
          ` : ''}
          <div class="form-grid">
            <div class="form-field">
              <label for="login-name">用户ID或邮箱</label>
              <input id="login-name" type="text" autocomplete="username" placeholder="输入用户ID或邮箱">
            </div>
            <div class="form-field">
              <label for="login-pass">密码</label>
              <input id="login-pass" type="password" autocomplete="current-password" placeholder="输入密码">
            </div>
          </div>
          <div class="inline-error" id="login-error">${esc(state.error)}</div>
          <div class="auth-actions">
            <button class="md-btn filled block" id="login-btn" ${state.loading ? 'disabled' : ''}>
              ${state.loading ? '登录中…' : '登录'}
            </button>
          </div>
          <div class="auth-footnote">
            <div style="display:flex;align-items:center;justify-content:center;gap:14px;">
              ${regOpen ? '<button class="md-btn text" id="go-register" style="margin:0;">没有账号？注册新账号 →</button>' : ''}
              ${state.recoverEnabled
                ? '<button class="md-btn text" id="go-recover" style="margin:0;">忘记密码？</button>'
                : ''}
            </div>
            ${!regOpen ? '<div style="margin-top:6px;">没有账号？请联系管理员在管理后台创建</div>' : ''}
          </div>
        </div>
      </div>
    `;
  }

  /* ================= 找回密码视图（Beta） ================= */

  function recoverHTML() {
    const betaTag = state.recoverEmailReset ? '' :
      '<span class="chip admin" style="background:#fdeceb;color:#b3261e;font-size:11px;">Beta</span>';
    if (state.recoverEmailReset) {
      // 邮件重置流程（正式）
      if (state.recDone) {
        return `
          <div class="auth-wrap"><div class="auth-card">
            <div class="auth-hero">
              <div class="hero-icon">${icon('lock', 36)}</div>
              <div class="auth-title">找回密码</div>
            </div>
            <div class="notice" style="background:#e6f4ea;color:#1e7b36;">
              ${icon('check', 20)}<span>密码已重置，请使用新密码登录</span>
            </div>
            <div class="auth-actions">
              <button class="md-btn filled block" id="rec-back-login">返回登录</button>
            </div>
          </div></div>
        `;
      }
      if (state.recStage === 'confirm') {
        return `
          <div class="auth-wrap"><div class="auth-card">
            <div class="auth-hero">
              <div class="hero-icon">${icon('mail', 36)}</div>
              <div class="auth-title">输入验证码</div>
              <div class="auth-sub">重置验证邮件已发送${state.recEmailMasked ? '至 ' + esc(state.recEmailMasked) : ''}，请在有效期内完成重置</div>
            </div>
            <div class="form-grid">
              <div class="form-field">
                <label>邮箱验证码</label>
                <input id="rec-code" type="text" placeholder="6 位验证码" autocomplete="one-time-code">
              </div>
              <div class="form-field">
                <label>新密码</label>
                <input id="rec-pass" type="password" autocomplete="new-password" placeholder="6-64 位">
              </div>
              <div class="form-field">
                <label>确认新密码</label>
                <input id="rec-pass2" type="password" autocomplete="new-password" placeholder="再次输入新密码">
              </div>
            </div>
            <div class="inline-error" id="rec-error">${esc(state.recError)}</div>
            <div class="auth-actions">
              <button class="md-btn filled block" id="rec-btn" ${state.recLoading ? 'disabled' : ''}>
                ${state.recLoading ? '提交中…' : '重置密码'}
              </button>
            </div>
            <div class="auth-footnote">验证码一次性使用；重置成功后该账号所有登录将被强制退出</div>
            <div class="auth-footnote">
              <button class="md-btn text" id="rec-resend" style="margin:0;">没收到？重新发送</button>
            </div>
            <div class="auth-footnote">
              <button class="md-btn text" id="back-login" style="margin:0 auto;">← 返回登录</button>
            </div>
          </div></div>
        `;
      }
      return `
        <div class="auth-wrap"><div class="auth-card">
          <div class="auth-hero">
            <div class="hero-icon">${icon('mail', 36)}</div>
            <div class="auth-title">找回密码</div>
            <div class="auth-sub">输入注册时的用户ID/邮箱，我们将发送重置验证邮件</div>
          </div>
          <div class="form-grid">
            <div class="form-field">
              <label for="rec-login">用户ID或邮箱</label>
              <input id="rec-login" type="text" autocomplete="off" placeholder="输入你的用户ID或邮箱">
            </div>
          </div>
          <div class="inline-error" id="rec-error">${esc(state.recError)}</div>
          <div class="auth-actions">
            <button class="md-btn filled block" id="rec-btn" ${state.recLoading ? 'disabled' : ''}>
              ${state.recLoading ? '发送中…' : '发送重置邮件'}
            </button>
          </div>
          <div class="auth-footnote">同一 IP / 账号短时间多次尝试将被限制</div>
          <div class="auth-footnote">
            <button class="md-btn text" id="back-login" style="margin:0 auto;">← 返回登录</button>
          </div>
        </div></div>
      `;
    }
    // Beta 直接改密式（recover.email_reset=0 时的简化流程）
    return `
      <div class="auth-wrap"><div class="auth-card">
        <div class="auth-hero">
          <div class="hero-icon">${icon('lock', 36)}</div>
          <div class="auth-title">找回密码</div>
          <div class="auth-sub">
            ${betaTag}
            输入用户ID/邮箱后直接设置新密码（简化流程，正式邮箱验证待接入）
          </div>
        </div>
        ${state.recDone ? `
          <div class="notice" style="background:#e6f4ea;color:#1e7b36;">
            ${icon('check', 20)}<span>密码已重置，请使用新密码登录</span>
          </div>
          <div class="auth-actions">
            <button class="md-btn filled block" id="rec-back-login">返回登录</button>
          </div>
        ` : `
          <div class="form-grid">
            <div class="form-field">
              <label for="rec-login">用户ID或邮箱</label>
              <input id="rec-login" type="text" autocomplete="off" placeholder="输入你的用户ID或邮箱">
            </div>
            <div class="form-field">
              <label for="rec-pass">新密码</label>
              <input id="rec-pass" type="password" autocomplete="new-password" placeholder="6-64 位">
            </div>
            <div class="form-field">
              <label for="rec-pass2">确认新密码</label>
              <input id="rec-pass2" type="password" autocomplete="new-password" placeholder="再次输入新密码">
            </div>
          </div>
          <div class="inline-error" id="rec-error">${esc(state.recError)}</div>
          <div class="auth-actions">
            <button class="md-btn filled block" id="rec-btn" ${state.recLoading ? 'disabled' : ''}>
              ${state.recLoading ? '提交中…' : '重置密码'}
            </button>
          </div>
          <div class="auth-footnote">同一 IP / 账号短时间多次尝试将被限制；重置成功后该账号所有登录将被强制退出</div>
          <div class="auth-footnote">
            <button class="md-btn text" id="back-login" style="margin:0 auto;">← 返回登录</button>
          </div>
        `}
      </div></div>
    `;
  }

  function render() {
    app.innerHTML = state.view === 'register' ? registerHTML()
      : state.view === 'recover' ? recoverHTML()
      : loginHTML();
    bindEvents();
  }

  function bindEvents() {
    if (state.view === 'register') {
      bindRegister();
    } else if (state.view === 'recover') {
      bindRecover();
    } else {
      bindLogin();
    }
  }

  function bindRecover() {
    const back = document.getElementById('back-login');
    if (back) back.onclick = () => { state.view = 'login'; state.error = ''; render(); };
    const back2 = document.getElementById('rec-back-login');
    if (back2) back2.onclick = () => { state.view = 'login'; state.error = ''; state.recDone = false; render(); };
    const errEl = () => document.getElementById('rec-error');

    if (state.recoverEmailReset) {
      const doRequest = async () => {
        if (state.recLoading) return;
        const el = document.getElementById('rec-login');
        const login = el ? el.value.trim() : '';
        if (!login) { state.recError = '请输入用户ID或邮箱'; if (errEl()) errEl().textContent = state.recError; return; }
        state.recLoading = true;
        render();
        try {
          const data = await api(API_ROUTES.recoverPasswordRequest, { method: 'POST', body: { login } });
          state.recLoading = false;
          state.recStage = 'confirm';
          state.recLogin = login;
          state.recEmailMasked = (data && data.email_masked) || '';
          state.recError = '';
          render();
        } catch (e) {
          state.recLoading = false;
          state.recError = e.message;
          render();
        }
      };
      const doConfirm = async () => {
        if (state.recLoading) return;
        const code = (document.getElementById('rec-code') || {}).value || '';
        const pass = (document.getElementById('rec-pass') || {}).value || '';
        const pass2 = (document.getElementById('rec-pass2') || {}).value || '';
        if (!code.trim()) { state.recError = '请输入验证码'; if (errEl()) errEl().textContent = state.recError; return; }
        if (pass.length < 6) { state.recError = '新密码至少 6 位'; if (errEl()) errEl().textContent = state.recError; return; }
        if (pass !== pass2) { state.recError = '两次输入的新密码不一致'; if (errEl()) errEl().textContent = state.recError; return; }
        state.recLoading = true;
        render();
        try {
          await api(API_ROUTES.recoverPasswordConfirm, {
            method: 'POST', body: { login: state.recLogin, code: code.trim(), new_password: pass } });
          state.recLoading = false;
          state.recDone = true;
          render();
        } catch (e) {
          state.recLoading = false;
          state.recError = e.message;
          render();
        }
      };
      const resend = async () => {
        if (state.recLoading) return;
        state.recLoading = true;
        render();
        try {
          const data = await api(API_ROUTES.recoverPasswordRequest, { method: 'POST', body: { login: state.recLogin } });
          state.recEmailMasked = (data && data.email_masked) || state.recEmailMasked;
          state.recLoading = false;
          state.recError = '';
          toast('重置邮件已重新发送', 'success');
          render();
        } catch (e) {
          state.recLoading = false;
          state.recError = e.message;
          render();
        }
      };
      const btn = document.getElementById('rec-btn');
      if (btn) btn.onclick = state.recStage === 'confirm' ? doConfirm : doRequest;
      ['rec-login', 'rec-code', 'rec-pass', 'rec-pass2'].forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') btn && btn.click(); });
      });
      const resendBtn = document.getElementById('rec-resend');
      if (resendBtn) resendBtn.onclick = resend;
      return;
    }

    // Beta 直接改密式
    const doRecover = async () => {
      if (state.recLoading) return;
      const login = (document.getElementById('rec-login') || {}).value || '';
      const pass = (document.getElementById('rec-pass') || {}).value || '';
      const pass2 = (document.getElementById('rec-pass2') || {}).value || '';
      state.recError = '';
      if (!login.trim()) { state.recError = '请输入用户ID或邮箱'; if (errEl()) errEl().textContent = state.recError; return; }
      if (pass.length < 6) { state.recError = '新密码至少 6 位'; if (errEl()) errEl().textContent = state.recError; return; }
      if (pass !== pass2) { state.recError = '两次输入的新密码不一致'; if (errEl()) errEl().textContent = state.recError; return; }
      state.recLoading = true;
      render();
      try {
        await api(API_ROUTES.recoverPassword, { method: 'POST', body: { login: login.trim(), new_password: pass } });
        state.recLoading = false;
        state.recDone = true;
        render();
      } catch (e) {
        state.recLoading = false;
        state.recError = e.message;
        render();
      }
    };
    const btn = document.getElementById('rec-btn');
    if (btn) btn.onclick = doRecover;
    ['rec-login', 'rec-pass', 'rec-pass2'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') doRecover(); });
    });
  }

  function bindLogin() {
    const doLogin = async () => {
      if (state.loading) return;
      const name = document.getElementById('login-name').value.trim();
      const pass = document.getElementById('login-pass').value;
      state.error = '';
      if (!name) { state.error = '请输入用户ID或邮箱'; render(); return; }
      if (!pass) { state.error = '请输入密码'; render(); return; }

      state.loading = true;
      render();
      try {
        // 登录支持用户ID（userid）或邮箱任一匹配（后端 findByLogin）；username 为展示名不参与登录
        await api(API_ROUTES.login, { method: 'POST', body: { login: name, password: pass } });
        location.href = PAGE_URL.app;
      } catch (e) {
        // 登录失败（含封禁 40310）：错误信息随重绘保留显示
        state.loading = false;
        state.error = e.message;
        render();
      }
    };

    document.getElementById('login-btn').onclick = doLogin;
    // 回车提交
    ['login-name', 'login-pass'].forEach((id) => {
      document.getElementById(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') doLogin();
      });
    });
    // 注册入口（off 模式不渲染该按钮）
    const goReg = document.getElementById('go-register');
    if (goReg) goReg.onclick = () => {
      state.view = 'register';
      state.regError = '';
      render();
    };
    // 找回密码入口（recover.enabled 关闭时不渲染该按钮；Beta）
    const goRec = document.getElementById('go-recover');
    if (goRec) goRec.onclick = () => {
      state.view = 'recover';
      state.recError = '';
      state.recDone = false;
      render();
    };
  }

  function bindRegister() {
    const doRegister = async () => {
      if (state.regLoading) return;
      const inviteEl = document.getElementById('reg-invite');
      const userid = document.getElementById('reg-userid').value.trim();
      const username = document.getElementById('reg-username').value.trim();
      const email = document.getElementById('reg-email').value.trim();
      const pass = document.getElementById('reg-pass').value;
      const pass2 = document.getElementById('reg-pass2').value;
      state.regError = '';

      // 前端快速校验（最终以后端为准）
      if (!userid) { state.regError = '请输入用户ID'; render(); return; }
      if (!/^[A-Za-z0-9][A-Za-z0-9_]{2,31}$/.test(userid)) { state.regError = '用户ID需 3-32 位，字母/数字/下划线，字母或数字开头'; render(); return; }
      if (!username || username.length < 2) { state.regError = '请输入用户名（至少 2 个字符）'; render(); return; }
      if (!email) { state.regError = '请输入邮箱'; render(); return; }
      if (pass.length < 6) { state.regError = '密码至少 6 位'; render(); return; }
      if (pass !== pass2) { state.regError = '两次输入的密码不一致'; render(); return; }
      if (state.regMode === 'invite' && inviteEl && inviteEl.value.trim() === '') {
        state.regError = '请输入邀请码';
        render();
        return;
      }

      state.regLoading = true;
      render();
      try {
        const body = { userid, username, email, password: pass };
        if (state.regMode === 'invite' && inviteEl) {
          body.invite_code = inviteEl.value.trim();
        }
        await api(API_ROUTES.register, { method: 'POST', body });
        // 注册成功自动登录（后端已建立会话）
        location.href = PAGE_URL.app;
      } catch (e) {
        state.regLoading = false;
        state.regError = e.message;
        render();
      }
    };

    document.getElementById('reg-btn').onclick = doRegister;
    ['reg-invite', 'reg-userid', 'reg-username', 'reg-email', 'reg-pass', 'reg-pass2'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') doRegister(); });
    });
    const back = document.getElementById('back-login');
    if (back) back.onclick = () => {
      state.view = 'login';
      state.error = '';
      render();
    };
  }

  init();
})();
