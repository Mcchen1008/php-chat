/* ============================================================
 * IM Chat · 登录页逻辑（Material You 卡片式布局，与主站统一视觉）
 * 接口地址集中定义见 core.js 顶部 API_ROUTES
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'login', site: 'IM Chat' };
  const state = { loading: false, error: '' };
  const app = document.getElementById('app');

  function render() {
    app.innerHTML = `
      <div class="auth-wrap">
        <div class="auth-card">
          <div class="auth-hero">
            <div class="hero-icon">${icon('chat', 36)}</div>
            <div class="auth-title">${esc(boot.site || 'IM Chat')}</div>
            <div class="auth-sub">登录后开始聊天 · 账号由管理员统一创建，暂不支持自助注册</div>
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
          <div class="auth-footnote">没有账号？请联系管理员在管理后台创建</div>
        </div>
      </div>
    `;
    bindEvents();
  }

  function bindEvents() {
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
  }

  render();
})();
