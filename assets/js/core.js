/* ============================================================
   PHP Chat — SPA 核心：路由 / 同步轮询 / 小红点 / 主题 / 公共组件
   接口地址统一通过 api() / pageUrl() 生成，受系统设置「伪静态」控制
   ============================================================ */
'use strict';

const SITE = window.SITE || { name: 'PHP Chat', icon: '/assets/img/logo.svg', rewrite: true, path: '/' };

/* ---------- 全局状态 ---------- */
window.state = {
  me: null,
  badges: { unread_total: 0, unread_all: 0, requests: 0 },
  convs: [],
  ver: null,
  cur: null,          // 当前打开会话 {scope, peer, name, avatar, ...}
  msgs: [],
  afterId: 0,
  bannedMsg: '',
  chatSeq: 0,         // 会话切换序号，防止过期响应覆盖
};

/* ---------- 小工具 ---------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return node;
}

function toast(msg, type) {
  const root = document.getElementById('toast-root');
  const t = el('div', { class: 'toast' + (type === 'err' ? ' err' : ''), text: msg });
  root.appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; }, 2400);
  setTimeout(() => t.remove(), 2800);
}

/* ---------- URL 生成（伪静态开关） ---------- */
function apiUrl(path) { return SITE.rewrite ? '/api/' + path : '/index.php?api=' + path; }
function pageUrl(path) { return SITE.rewrite ? '/' + path : '/index.php?p=' + encodeURIComponent(path); }

/* ---------- API 请求封装 ---------- */
async function api(path, opts = {}) {
  const method = opts.method || (opts.data ? 'POST' : 'GET');
  let url = apiUrl(path);
  const init = { method, credentials: 'same-origin', headers: {} };
  if (method === 'GET' && opts.data) {
    const qs = new URLSearchParams(opts.data).toString();
    url += (url.includes('?') ? '&' : '?') + qs;
  } else if (opts.data) {
    init.headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(opts.data);
  } else if (opts.form) {
    init.body = opts.form; // FormData（上传）
  }
  const resp = await fetch(url, init);
  let j = null;
  try { j = await resp.json(); } catch (e) { j = { ok: 0, msg: '服务器响应异常' }; }
  if (j.code === 'banned') { onBanned(j.msg); throw new Error(j.msg); }
  if (resp.status === 401 || j.code === 'unauth') {
    state.me = null;
    render();
    throw new Error('未登录');
  }
  return j;
}

async function uploadFile(file, dir) {
  const fd = new FormData();
  fd.append('file', file);
  fd.append('dir', dir);
  const resp = await fetch(apiUrl('upload'), { method: 'POST', body: fd, credentials: 'same-origin' });
  const j = await resp.json();
  if (j.code === 'banned') { onBanned(j.msg); throw new Error(j.msg); }
  if (!j.ok) throw new Error(j.msg || '上传失败');
  return j.url;
}

/** 被封禁：立即退出到登录页并提示 */
function onBanned(msg) {
  state.me = null;
  state.cur = null;
  state.bannedMsg = msg || '账号已被封禁，如有疑问请联系管理员';
  if (location.hash !== '') location.hash = '';
  history.replaceState({}, '', pageUrl('login'));
  render();
}

/* ---------- 时间格式化 ---------- */
function parseTime(s) { return new Date(String(s).replace(' ', 'T')); }
function hm(d) { return d.toTimeString().slice(0, 5); }
function fmtTime(s) {
  if (!s) return '';
  const d = parseTime(s), now = new Date();
  return d.toDateString() === now.toDateString() ? hm(d) : `${d.getMonth() + 1}-${d.getDate()} ${hm(d)}`;
}
function fmtDivider(s) {
  const d = parseTime(s), now = new Date();
  const yest = new Date(now); yest.setDate(now.getDate() - 1);
  const md = `${d.getMonth() + 1}-${d.getDate()} ${hm(d)}`;
  if (d.toDateString() === now.toDateString()) return `今天 ${hm(d)}`;
  if (d.toDateString() === yest.toDateString()) return `昨天 ${hm(d)}`;
  return md;
}

/* ---------- 头像 / 徽标 ---------- */
function hueColor(s) {
  let h = 0; for (const ch of String(s || '?')) h = (h + ch.codePointAt(0)) % 360;
  return `hsl(${h}, 42%, 46%)`;
}
function avatarEl(name, avatar, size) {
  const a = el('span', { class: 'avatar' });
  a.style.width = a.style.height = size + 'px';
  a.style.fontSize = Math.round(size * 0.42) + 'px';
  if (avatar) {
    const img = document.createElement('img');
    img.src = avatar; img.alt = name || '';
    a.appendChild(img);
  } else {
    a.style.background = hueColor(name);
    a.textContent = String(name || '?').trim().charAt(0).toUpperCase();
  }
  return a;
}
function setDot(id, count, showDotWhenZero) {
  const d = document.getElementById(id);
  if (!d) return;
  if (count > 0) { d.textContent = count > 99 ? '99+' : String(count); d.classList.remove('hidden'); }
  else if (showDotWhenZero) { d.textContent = ''; d.classList.remove('hidden'); }
  else d.classList.add('hidden');
}
function applyBadges(b) {
  if (!b) return;
  state.badges = b;
  setDot('dot-nav-chats', b.unread_all);
  setDot('dot-bn-chats', b.unread_all);
  setDot('dot-nav-contacts', b.requests);
  setDot('dot-bn-contacts', b.requests);
}

/* ---------- 弹窗 ---------- */
function openModal(build) {
  const root = document.getElementById('modal-root');
  root.innerHTML = '';
  const mask = el('div', { class: 'modal-mask' });
  const modal = el('div', { class: 'modal' });
  mask.appendChild(modal);
  mask.addEventListener('mousedown', e => { if (e.target === mask) closeModal(); });
  root.appendChild(mask);
  build(modal, closeModal);
  return () => closeModal();
}
function closeModal() { document.getElementById('modal-root').innerHTML = ''; }

/* ---------- 主题 ---------- */
function applyTheme(theme) {
  const t = theme || localStorage.getItem('pc-theme') || 'light';
  document.documentElement.dataset.theme = t;
  localStorage.setItem('pc-theme', t);
  return t;
}
function toggleTheme() {
  const cur = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(cur);
  render(); // 重新渲染以刷新切换按钮状态
}

/* ---------- 路由 ---------- */
function normalizePath(p) { return String(p || '').replace(/^\/+|\/+$/g, ''); }
function routeFromUrl() {
  const u = new URL(location.href);
  const p = u.searchParams.get('p');
  return normalizePath(p !== null ? p : location.pathname);
}
function parseRoute(path) {
  const seg = normalizePath(path).split('/').filter(Boolean);
  const r = { view: 'chats', params: {} };
  if (seg[0] === 'login') r.view = 'login';
  else if (seg[0] === 'register') r.view = 'register';
  else if (seg[0] === 'app') {
    const v = seg[1];
    if (v === 'chat' && (seg[2] === 'p' || seg[2] === 'g')) {
      r.view = 'chat'; r.params = { scope: seg[2] === 'p' ? 'private' : 'group', id: parseInt(seg[3], 10) || 0 };
    } else if (v === 'contacts') r.view = 'contacts';
    else if (v === 'new-friends') r.view = 'newFriends';
    else if (v === 'add-friend') r.view = 'addFriend';
    else if (v === 'postcard' && seg[2] === 'u') { r.view = 'postcardUser'; r.params = { id: parseInt(seg[3], 10) || 0 }; }
    else if (v === 'postcard' && seg[2] === 'g') { r.view = 'postcardGroup'; r.params = { id: parseInt(seg[3], 10) || 0 }; }
    else if (v === 'me') r.view = 'me';
    else if (v === 'admin') {
      r.view = { users: 'adminUsers', messages: 'adminMessages', settings: 'adminSettings' }[seg[2]] || 'adminUsers';
    } else r.view = 'chats';
  } else if (!seg[0]) r.view = 'chats';
  return r;
}
function navigate(path) {
  history.pushState({}, '', pageUrl(path));
  render();
}
window.addEventListener('popstate', () => render());
document.addEventListener('click', e => {
  const a = e.target.closest('[data-nav]');
  if (!a) return;
  e.preventDefault();
  navigate(a.dataset.navPath || normalizePath(a.getAttribute('href')));
});

/* ---------- 外壳渲染 ---------- */
function navDot(id) { return el('span', { class: 'dot hidden', id }); }

function navItems(route) {
  const mk = (path, label, ico, dotId, on) =>
    el('a', {
      class: 'nav-item' + (on ? ' on' : ''),
      href: pageUrl(path),
      'data-nav': '', 'data-nav-path': path,
    },
      el('span', { class: 'ico', text: ico }),
      el('span', { class: 'lbl', text: label }),
      navDot(dotId));
  return [
    mk('app/chats', '消息', '💬', 'dot-nav-chats', ['chats', 'chat'].includes(route.view)),
    mk('app/contacts', '通讯录', '👥', 'dot-nav-contacts', ['contacts', 'newFriends', 'addFriend'].includes(route.view)),
    mk('app/postcard/u/' + state.me.id, '我的明信片', '🎴', '', route.view.startsWith('postcard')),
    mk('app/me', '我的', '🙂', '', route.view === 'me'),
  ].concat(state.me.role === 'admin'
    ? [mk('app/admin/users', '管理后台', '🛡️', '', route.view.startsWith('admin'))]
    : []);
}

function buildShell(route) {
  const shell = el('div', { class: 'app-shell' });
  const side = el('aside', { class: 'sidebar' });
  const logo = SITE.icon
    ? el('img', { src: SITE.icon, alt: SITE.name })
    : el('span', { class: 'logo-ph', text: '💬' });
  side.appendChild(el('div', { class: 'side-logo' }, logo, el('b', { text: SITE.name })));
  navItems(route).forEach(i => side.appendChild(i));

  const bottom = el('div', { class: 'side-bottom' });
  const themeBtn = el('button', { class: 'nav-item', onclick: () => toggleTheme() },
    el('span', { class: 'ico', text: document.documentElement.dataset.theme === 'dark' ? '🌞' : '🌙' }),
    el('span', { class: 'lbl', text: document.documentElement.dataset.theme === 'dark' ? '浅色模式' : '深色模式' }));
  bottom.appendChild(themeBtn);
  bottom.appendChild(el('div', { class: 'side-user' },
    avatarEl(state.me.username, state.me.avatar, 40),
    el('div', {},
      el('div', { class: 'name', text: state.me.username }),
      el('div', { class: 'uid', text: '@' + state.me.userid }))),
  );
  bottom.appendChild(el('button', { class: 'nav-item', onclick: doLogout },
    el('span', { class: 'ico', text: '🚪' }), el('span', { class: 'lbl', text: '退出登录' })));
  side.appendChild(bottom);
  shell.appendChild(side);

  const main = el('main', { class: 'main', id: 'view' });
  shell.appendChild(main);

  // 移动端底部导航
  const bn = el('nav', { class: 'bottom-nav' });
  const bnItem = (path, label, ico, dotId, on) =>
    el('a', {
      class: 'bn-item' + (on ? ' on' : ''), href: pageUrl(path), 'data-nav': '', 'data-nav-path': path,
    }, el('span', { class: 'ico', text: ico }), el('span', { text: label }), navDot(dotId));
  bn.appendChild(bnItem('app/chats', '消息', '💬', 'dot-bn-chats', ['chats', 'chat'].includes(route.view)));
  bn.appendChild(bnItem('app/contacts', '通讯录', '👥', 'dot-bn-contacts', ['contacts', 'newFriends', 'addFriend'].includes(route.view)));
  bn.appendChild(bnItem('app/postcard/u/' + state.me.id, '明信片', '🎴', '', route.view.startsWith('postcard')));
  if (state.me.role === 'admin') bn.appendChild(bnItem('app/admin/users', '管理', '🛡️', '', route.view.startsWith('admin')));
  bn.appendChild(bnItem('app/me', '我的', '🙂', '', route.view === 'me'));
  shell.appendChild(bn);
  return shell;
}

async function doLogout() {
  try { await api('auth/logout', { method: 'POST' }); } catch (e) { /* 忽略 */ }
  state.me = null; state.cur = null;
  navigate('login');
}

/* ---------- 会话列表与同步 ---------- */
async function loadConversations() {
  if (!state.me) return;
  const r = await api('messages/conversations');
  state.convs = r.items || [];
  state.ver = r.ver;
  applyBadges(r.badges);
}

let syncTimer = null;
function startSync() {
  if (syncTimer) clearInterval(syncTimer);
  syncTimer = setInterval(async () => {
    if (!state.me) return;
    try {
      const q = state.cur
        ? { scope: state.cur.scope, peer_id: state.cur.peer, after: state.afterId }
        : {};
      const r = await api('messages/sync', { data: q });
      applyBadges(r.badges);
      if (r.messages && r.messages.length) {
        state.msgs.push(...r.messages);
        state.afterId = Math.max(state.afterId, r.messages[r.messages.length - 1].id);
        renderMessages();
        scrollMsgList();
        const hasIncoming = r.messages.some(m => !m.mine);
        if (hasIncoming) {
          const rr = await api('messages/read', { data: { scope: state.cur.scope, peer_id: state.cur.peer } });
          applyBadges(rr.badges);
        }
      }
      if (r.ver && r.ver !== state.ver) {
        state.ver = r.ver;
        await loadConversations();
        if (['chats', 'contacts'].includes(currentViewName)) render();
      }
    } catch (e) { /* 网络抖动忽略，下轮继续 */ }
  }, 2000);
}

function currentViewName() { return state._view || 'chats'; }

/* ---------- 渲染入口 ---------- */
async function render() {
  let route = parseRoute(routeFromUrl());
  state._view = route.view;
  const app = document.getElementById('app');
  app.innerHTML = '';

  // 认证门卫：未登录一律到登录页（保留注册页）；已登录访问登录/注册页回到消息页
  if (!state.me && route.view !== 'login' && route.view !== 'register') {
    route.view = 'login';
  } else if (state.me && (route.view === 'login' || route.view === 'register')) {
    history.replaceState({}, '', pageUrl('app/chats'));
    route = parseRoute('app/chats');
  }
  if (route.view === 'chat') state.cur = null; // 由视图重新建立

  if (!state.me) {
    const wrap = el('div');
    app.appendChild(wrap);
    (route.view === 'register' ? VIEW_AUTH.register : VIEW_AUTH.login)(wrap, route);
    return;
  }

  app.appendChild(buildShell(route));
  const main = document.getElementById('view');
  const fn = VIEWS[route.view] || VIEWS.chats;
  try {
    await fn(main, route);
  } catch (e) {
    main.innerHTML = '';
    main.appendChild(el('div', { class: 'page' }, el('div', { class: 'empty-tip', text: '加载失败：' + (e.message || '未知错误') })));
  }
}

/* ---------- 启动（延迟到所有脚本就绪后执行） ---------- */
async function boot() {
  applyTheme();
  try {
    const r = await api('auth/me');
    state.me = r.user;
    if (r.banned) { state.bannedMsg = '账号已被封禁，如有疑问请联系管理员'; }
  } catch (e) { state.me = null; }
  render();
  if (state.me) {
    loadConversations().then(() => { if (state._view === 'chats') render(); });
    startSync();
  }
}
setTimeout(boot, 0);
