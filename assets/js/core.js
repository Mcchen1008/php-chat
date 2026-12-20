/* ============================================================
 * IM Chat · 核心公共脚本（所有页面共用）
 *
 * 内容：
 *   1. 接口地址集中定义（API_BASE + API_ROUTES）——后端路径变化只改这里
 *   2. 统一请求封装 api()（JSON、Cookie 会话、统一错误对象）
 *   3. Material You 主题管理（明暗切换 + 5 种主题色，localStorage 持久化）
 *   4. 图标库、Toast、时间格式化、转义等工具函数
 * ============================================================ */

// ============ 1. 接口地址集中定义 ============
// 伪静态开关（系统设置 rewrite_enabled，由页面外壳注入 __BOOT__.rewrite）：
//   开启：页面 /login /friends /admin /chat/{id}；接口 /api/{资源路径}
//   关闭：页面 index.php?page=...；接口 api.php?route=...
// 两种形式服务端始终同时可用，开关只决定前端生成哪一种链接。
const REWRITE = !!(window.__BOOT__ && window.__BOOT__.rewrite);
// 伪静态开：走 /api/{资源路径}；关：走站点根的 api.php?route=（两者均为绝对路径，
// 保证 /chat/{id} 等深层路径下 API 请求不落到错误层级）
const API_BASE = REWRITE ? '/api/' : '/api.php';

const API_ROUTES = {
  // 认证
  login:    'auth/login',
  logout:   'auth/logout',
  me:       'auth/me',
  registerMode: 'auth/register/mode',   // GET：注册模式探测（公开，v1.4）
  register:     'auth/register',        // POST：自助注册（off/invite/open，v1.4）
  recoverStatus:   'recover/status',    // GET：找回密码开关探测（公开；v1.5 含 email_reset）
  recoverPassword: 'recover/password',  // POST：Beta 直接改密式找回（email_reset=1 时关闭）
  recoverPasswordRequest: 'recover/password/request',  // POST：邮件重置·请求邮件（防枚举，v1.5）
  recoverPasswordConfirm: 'recover/password/confirm',  // POST：邮件重置·验证码重置（一次性，v1.5）
  realtimeToken:   'realtime/token',    // GET：以登录态换取一次性 WS 连接令牌（v1.4）
  accountPassword: 'account/password',           // POST：自助修改密码（成功后强制重登，v1.4）
  resetNoticeAck:  'account/reset-notice/ack',   // POST：密码重置站内通知标记已读（v1.4）
  // 用户搜索（邀请好友）
  userSearch: 'users/search',
  // 好友
  friends:        'friends',
  friendIncoming: 'friends/requests/incoming',
  friendOutgoing: 'friends/requests/outgoing',
  friendRequest:  'friends/requests',
  friendAccept: (id) => `friends/requests/${id}/accept`,
  friendReject: (id) => `friends/requests/${id}/reject`,
  // 会话与消息（单聊）
  conversations: 'conversations',
  messages:      'messages',
  messagesRead:  'messages/read',
  msgRecall:     'messages/recall',          // POST：撤回消息（窗口内，v1.4）
  msgDelete:     'messages/delete',          // POST：删除消息（超时，仅自己侧，v1.4）
  // 群聊（v1.2）
  groups:           'groups',
  group:            (id) => `groups/${id}`,
  groupMembers:     (id) => `groups/${id}/members`,
  groupMember:      (id, uid) => `groups/${id}/members/${uid}`,
  groupLeave:       (id) => `groups/${id}/leave`,
  groupMessages:    'group_messages',
  groupMessagesRead:'group_messages/read',
  groupMsgRecall:   'group_messages/recall',   // POST：撤回群消息（窗口内，v1.4）
  groupMsgDelete:   'group_messages/delete',   // POST：删除群消息（超时，仅自己侧，v1.4）
  // 系统设置（公开品牌信息）
  settingsPublic: 'settings/public',
  // 品牌/群头像上传（multipart，需管理员或群主身份由后端校验）
  uploadBranding: 'upload/branding',
  uploadMessage:  'upload/message',        // POST：消息附件上传（图片/文件，v1.4）
  fileDownload:   (id, mode) => `files/download?id=${id}` + (mode ? `&mode=${mode}` : ''),   // GET：附件下载/预览/缩略图（全鉴权，v1.4）
  // 管理后台
  adminUsers:   'admin/users',
  adminUser:    (id) => `admin/users/${id}`,   // PUT：编辑用户（登录ID/展示名/邮箱/密码/角色）
  adminStats:   'admin/stats',
  adminBan:     (id) => `admin/users/${id}/ban`,
  adminUnban:   (id) => `admin/users/${id}/unban`,
  adminSettings:'admin/settings',              // GET/PUT：站点名称、Logo、浏览器图标、伪静态开关
  adminInviteCodes:  'admin/invite_codes',      // GET/POST：邀请码列表 / 生成（v1.4）
  adminInviteCode:   (id) => `admin/invite_codes/${id}`,   // DELETE：删除邀请码（v1.4）
  adminLogs:         'admin/logs',              // GET：操作日志（v1.4）
  adminGroups:  'admin/groups',
  adminGroup:   (id) => `admin/groups/${id}`,  // DELETE：解散群聊
  // 管理后台：消息审核（v1.3）
  adminMessages:        'admin/messages',          // GET：全站消息列表（支持 scope/q/before_id）
  adminMessageDelete:   'admin/messages/delete',   // POST：软删除违规消息
  adminMessageRestore:  'admin/messages/restore',  // POST：恢复已删除消息
  // v1.3：红点角标 / 会话设置 / 明信片 / 个人资料
  badges:           'badges',                 // GET：未读消息总数 + 待处理好友邀请数
  friendSettings:   'friends/settings',       // POST：好友会话 置顶/免打扰/拉黑
  friendDelete:     (id) => `friends/${id}`,  // DELETE：删除好友（双向解除，会话保留，v1.4）
  groupMemberSettings: 'groups/member_settings', // POST：群会话 置顶/免打扰/拉黑
  userProfile:      'users/profile',          // PUT：修改自己的展示名与简介（明信片）
  userPostcard:     'users/postcard',         // GET：用户明信片（含好友/邀请状态）
  groupPostcard:    'groups/postcard',        // GET：群聊明信片
};

/** 附件访问地址（全鉴权，走 files/download 接口；v1.4）
 *  mode: download 附件下载 | inline 内联预览（文本类强制纯文本）| thumb 缩略图 */
function fileUrl(attId, mode) {
  const route = 'files/download?id=' + encodeURIComponent(attId) + (mode ? '&mode=' + encodeURIComponent(mode) : '');
  return REWRITE ? API_BASE + route : API_BASE + '?route=' + encodeURIComponent(route);
}

// 页面跳转入口（index.php 路由分发，见 index.php 头部注释）
// 伪静态开启时生成 /xxx/xxx 路径样式；关闭时生成参数样式（两种始终可用）
const PAGE_URL = {
  app:     REWRITE ? '/chat' : '/index.php',
  login:   REWRITE ? '/login' : '/index.php?page=login',
  friends: REWRITE ? '/friends' : '/index.php?page=friends',
  admin:   REWRITE ? '/admin' : '/index.php?page=admin',
  // id 可为好友用户ID（数字）或群ID（"group-N"），由 index.php 原样透传、app.js 解析
  chat:    (id) => REWRITE ? '/chat/' + id : '/index.php?chat=' + encodeURIComponent(id),
};

// ============ 2. 统一请求封装 ============
/**
 * 调用后端接口。
 * @param {string} route  资源路径（API_ROUTES 中定义）
 * @param {{method?:string, body?:object, query?:object}} opts
 * @returns {Promise<object>} 响应中的 data 字段
 * @throws {Error} 带 .status（HTTP 状态码）与 .code（业务码）属性
 */
async function api(route, opts = {}) {
  const { method = 'GET', body = null, query = null } = opts;
  let url = REWRITE ? API_BASE + route : API_BASE + '?route=' + encodeURIComponent(route);
  if (query) {
    url += (REWRITE ? '?' : '&') + new URLSearchParams(query).toString();
  }
  const resp = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    credentials: 'same-origin',   // 携带 Session Cookie
  });
  let json = null;
  try { json = await resp.json(); } catch (e) { /* 非 JSON 响应 */ }
  if (!resp.ok || !json || json.code !== 0) {
    const err = new Error((json && json.message) || ('请求失败（HTTP ' + resp.status + '）'));
    err.status = resp.status;
    err.code = json ? json.code : -1;
    throw err;
  }
  return json.data;
}

/**
 * multipart 文件上传（品牌 Logo / 浏览器图标 / 群头像）。
 * @param {string} route  资源路径
 * @param {File} file     待上传文件
 * @param {object} extra  附加表单字段（如 {type:'logo'}）
 * @returns {Promise<object>} 响应中的 data 字段
 */
async function apiUpload(route, file, extra = {}) {
  const fd = new FormData();
  fd.append('file', file);
  Object.entries(extra).forEach(([k, v]) => fd.append(k, v));
  const resp = await fetch(REWRITE ? API_BASE + route : API_BASE + '?route=' + encodeURIComponent(route), {
    method: 'POST',
    body: fd,
    credentials: 'same-origin',
  });
  let json = null;
  try { json = await resp.json(); } catch (e) { /* 非 JSON 响应 */ }
  if (!resp.ok || !json || json.code !== 0) {
    const err = new Error((json && json.message) || ('上传失败（HTTP ' + resp.status + '）'));
    err.status = resp.status;
    err.code = json ? json.code : -1;
    throw err;
  }
  return json.data;
}

// ============ 3. 主题管理（明暗 + 动态主色） ============
const Theme = {
  KEY: 'imchat-theme',
  get() {
    try {
      return JSON.parse(localStorage.getItem(this.KEY)) || {};
    } catch (e) { return {}; }
  },
  /** 应用当前主题到 <html> 的 data 属性（CSS 变量据此切换） */
  apply() {
    const t = this.get();
    document.documentElement.dataset.theme = t.dark ? 'dark' : 'light';
    if (t.color) {
      document.documentElement.dataset.color = t.color;
    } else {
      delete document.documentElement.dataset.color;   // 默认绿色
    }
  },
  /** 保存并应用（局部更新，如 {dark:true} 或 {color:'blue'}） */
  set(patch) {
    localStorage.setItem(this.KEY, JSON.stringify(Object.assign(this.get(), patch)));
    this.apply();
  },
};
Theme.apply();   // 立即应用，避免页面闪烁

// ============ 4. 图标库（demo 原版 + 新增 refresh/lock/logout 等） ============
const ICONS = {
  chat: '<path d="M20 2H4c-1.1 0-1.99.9-1.99 2L2 22l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2z"/>',
  contacts: '<path d="M20 0H4v2h16V0zM4 24h16v-2H4v2zM20 4H4c-1.1 0-2 .9-2 2v12c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm-8 2.75c1.24 0 2.25 1.01 2.25 2.25s-1.01 2.25-2.25 2.25S9.75 10.24 9.75 9 10.76 6.75 12 6.75zM17 17H7v-1.5c0-1.67 3.33-2.5 5-2.5s5 .83 5 2.5V17z"/>',
  me: '<path d="M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>',
  settings: '<path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58c.18-.14.23-.41.12-.61l-1.92-3.32c-.12-.22-.37-.29-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54c-.04-.24-.24-.41-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58c-.18.14-.23.41-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58zM12 15.6c-1.98 0-3.6-1.62-3.6-3.6s1.62-3.6 3.6-3.6 3.6 1.62 3.6 3.6-1.62 3.6-3.6 3.6z"/>',
  search: '<path d="M15.5 14h-.79l-.28-.27C15.41 12.59 16 11.11 16 9.5 16 5.91 13.09 3 9.5 3S3 5.91 3 9.5 5.91 16 9.5 16c1.61 0 3.09-.59 4.23-1.57l.27.28v.79l5 4.99L20.49 19l-4.99-5zm-6 0C7.01 14 5 11.99 5 9.5S7.01 5 9.5 5 14 7.01 14 9.5 11.99 14 9.5 14z"/>',
  send: '<path d="M2.01 21L23 12 2.01 3 2 10l15 2-15 2z"/>',
  back: '<path d="M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z"/>',
  chevron: '<path d="M10 6L8.59 7.41 13.17 12l-4.58 4.59L10 18l6-6z"/>',
  photo: '<path d="M21 19V5c0-1.1-.9-2-2-2H5c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h14c1.1 0 2-.9 2-2zM8.5 13.5l2.5 3.01L14.5 12l4.5 6H5l3.5-4.5z"/>',
  help: '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 17h-2v-2h2v2zm2.07-7.75l-.9.92C13.45 12.9 13 13.5 13 15h-2v-.5c0-1.1.45-2.1 1.17-2.83l1.24-1.26c.37-.36.59-.86.59-1.41 0-1.1-.9-2-2-2s-2 .9-2 2H8c0-2.21 1.79-4 4-4s4 1.79 4 4c0 .88-.36 1.68-.93 2.25z"/>',
  group: '<path d="M16 11c1.66 0 2.99-1.34 2.99-3S17.66 5 16 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S9.66 5 8 5C6.34 5 5 6.34 5 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/>',
  shield: '<path d="M12 1L3 5v6c0 5.55 3.84 10.74 9 12 5.16-1.26 9-6.45 9-12V5l-9-4z"/>',
  tune: '<path d="M3 17v2h6v-2H3zM3 5v2h10V5H3zm10 16v-2h8v-2h-8v-2h-2v6h2zM7 9v2H3v2h4v2h2V9H7zm14 4v-2H11v2h10zm-6-4h2V7h4V5h-4V3h-2v6z"/>',
  notif: '<path d="M12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/>',
  palette: '<path d="M12 3c-4.97 0-9 4.03-9 9s4.03 9 9 9c.83 0 1.5-.67 1.5-1.5 0-.39-.15-.74-.39-1.01-.23-.26-.38-.61-.38-.99 0-.83.67-1.5 1.5-1.5H16c2.76 0 5-2.24 5-5 0-4.42-4.03-8-9-8zm-5.5 9c-.83 0-1.5-.67-1.5-1.5S5.67 9 6.5 9 8 9.67 8 10.5 7.33 12 6.5 12zm3-4C8.67 8 8 7.33 8 6.5S8.67 5 9.5 5s1.5.67 1.5 1.5S10.33 8 9.5 8zm5 0c-.83 0-1.5-.67-1.5-1.5S13.67 5 14.5 5s1.5.67 1.5 1.5S15.33 8 14.5 8zm3 4c-.83 0-1.5-.67-1.5-1.5S16.67 9 17.5 9s1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/>',
  info: '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm1 15h-2v-6h2v6zm0-8h-2V7h2v2z"/>',
  /* 新增图标 */
  refresh: '<path d="M17.65 6.35A7.958 7.958 0 0012 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0112 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z"/>',
  lock: '<path d="M18 8h-1V6c0-2.76-2.24-5-5-5S7 3.24 7 6v2H6c-1.1 0-2 .9-2 2v10c0 1.1.9 2 2 2h12c1.1 0 2-.9 2-2V10c0-1.1-.9-2-2-2zm-6 9c-1.1 0-2-.9-2-2s.9-2 2-2 2 .9 2 2-.9 2-2 2zm3.1-9H8.9V6c0-1.71 1.39-3.1 3.1-3.1 1.71 0 3.1 1.39 3.1 3.1v2z"/>',
  logout: '<path d="M17 7l-1.41 1.41L18.17 11H8v2h10.17l-2.58 2.58L17 17l5-5zM4 5h8V3H4c-1.1 0-2 .9-2 2v14c0 1.1.9 2 2 2h8v-2H4V5z"/>',
  person_add: '<path d="M15 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm-9-2V7H4v3H1v2h3v3h2v-3h3v-2H6zm9 4c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z"/>',
  check: '<path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/>',
  close: '<path d="M19 6.41L17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12z"/>',
  warning: '<path d="M1 21h22L12 2 1 21zm12-3h-2v-2h2v2zm0-4h-2v-4h2v4z"/>',
  done_all: '<path d="M18 7l-1.41-1.41-6.34 6.34 1.41 1.41L18 7zm4.24-1.41L11.66 16.17 7.48 12l-1.41 1.41L11.66 19l12-12-1.42-1.41zm.83-4.24l-2.83-2.83-1.41 1.41 2.83 2.83 1.41-1.41zM1.41 12.59L0 14l7.52 7.52 1.41-1.41L1.41 12.59z"/>',
  database: '<path d="M12 2C7.58 2 4 3.34 4 5v14c0 1.66 3.58 3 8 3s8-1.34 8-3V5c0-1.66-3.58-3-8-3zm0 2c3.87 0 6 .99 6 1s-2.13 1-6 1-6-.99-6-1 2.13-1 6-1zm6 15c0 .01-2.13 1-6 1s-6-.99-6-1v-3.23c1.62.74 3.89.98 6 .98s4.38-.24 6-.98V19zm0-5.5c0 .01-2.13 1-6 1s-6-.99-6-1V9.27C7.62 10.01 9.89 10.25 12 10.25s4.38-.24 6-.98V13.5z"/>',
  edit: '<path d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25zM20.71 7.04c.39-.39.39-1.02 0-1.41l-2.34-2.34a.9959.9959 0 00-1.41 0l-1.83 1.83 3.75 3.75 1.83-1.83z"/>',
  block: '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zM4 12c0-4.42 3.58-8 8-8 1.85 0 3.55.63 4.9 1.69L5.69 16.9C4.63 15.55 4 13.85 4 12zm8 8c-1.85 0-3.55-.63-4.9-1.69L18.31 7.1C19.37 8.45 20 10.15 20 12c0 4.42-3.58 8-8 8z"/>',
  mail: '<path d="M20 4H4c-1.1 0-1.99.9-1.99 2L2 18c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V6c0-1.1-.9-2-2-2zm0 4l-8 5-8-5V6l8 5 8-5v2z"/>',
  rocket: '<path d="M9.19 6.35c-2.04 2.29-3.44 5.58-3.57 5.89L2 10.69l4.05-4.05c.47-.47 1.73-.33 2.4-.01l.74.72zm5.64 8.46c.31-.13 3.6-1.53 5.89-3.57l.71.74c.33.67.46 1.93-.01 2.4l-4.05 4.05-1.54-3.62zM12.03 3.4c1.71 0 4.5.93 6.44 2.88 3.22 3.22 3.07 7.32 2.82 8.28l-3.28 3.28c-.96.25-5.06.4-8.28-2.82-1.95-1.94-2.88-4.73-2.88-6.44 0-.72.09-1.29.23-1.72C4.92 5.06 3.14 5.85 2 7.14L.58 5.72C2.36 3.55 5.9 2.87 8.02 3.05c1.13-.44 2.6-.65 4.01.35zm-1.72 9.53c.78.78 2.05.78 2.83 0s.78-2.05 0-2.83-2.05-.78-2.83 0-.78 2.05 0 2.83zm-2.83 4.24l-.71.71-2.83-2.83.71-.71 2.83 2.83z"/>',
  /* v1.2 新增图标 */
  more: '<path d="M12 8c1.1 0 2-.9 2-2s-.9-2-2-2-2 .9-2 2 .9 2 2 2zm0 2c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2zm0 6c-1.1 0-2 .9-2 2s.9 2 2 2 2-.9 2-2-.9-2-2-2z"/>',
  group_add: '<path d="M8 10H5V7H3v3H0v2h3v3h2v-3h3v-2zm10 1c1.66 0 2.99-1.34 2.99-3S19.66 5 18 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm-8 0c1.66 0 2.99-1.34 2.99-3S11.66 5 10 5C8.34 5 7 6.34 7 8s1.34 3 3 3zm0 2c-2.33 0-7 1.17-7 3.5V19h14v-2.5c0-2.33-4.67-3.5-7-3.5zm8 0c-.29 0-.62.02-.97.05 1.16.84 1.97 1.97 1.97 3.45V19h6v-2.5c0-2.33-4.67-3.5-7-3.5z"/>',
  delete: '<path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/>',
  upload: '<path d="M9 16h6v-6h4l-7-7-7 7h4zm-4 2h14v2H5z"/>',
  web: '<path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z"/>',
  exit_to_app: '<path d="M10.09 15.59L11.5 17l5-5-5-5-1.41 1.41L12.67 11H3v2h9.67l-2.58 2.58zM19 3H5c-1.11 0-2 .9-2 2v4h2V5h14v14H5v-4H3v4c0 1.1.89 2 2 2h14c1.1 0 2-.9 2-2V5c0-1.1-.9-2-2-2z"/>',
  crown: '<path d="M5 16L3 5l5.5 5L12 4l3.5 6L21 5l-2 11zm14 3c0 .55-.45 1-1 1H6c-.55 0-1-.45-1-1v-1h14z"/>',
  /* v1.3 新增图标 */
  pin: '<path d="M16 9V4h1c.55 0 1-.45 1-1s-.45-1-1-1H7c-.55 0-1 .45-1 1s.45 1 1 1h1v5c0 1.66-1.34 3-3 3v2h5.97v7l1 1 1-1v-7H19v-2c-1.66 0-3-1.34-3-3z"/>',
  notifications_off: '<path d="M20 18.69L7.84 6.46 9.19 5.11l1.05 1.05c.07-.7.28-1.37.57-1.98C10.69 3.4 11.51 3 12.44 3c1.42 0 2.56 1.14 2.56 2.56v.68c2.87.68 4.5 3.26 4.5 6.26v3.91l1 1v.01-.01l.5.5L20 18.69zm-10.5 3.31c0 1.38 1.12 2.5 2.5 2.5s2.5-1.12 2.5-2.5h-5zM12 22c1.1 0 2-.9 2-2h-4c0 1.1.9 2 2 2zm6-6v-5c0-3.07-1.63-5.64-4.5-6.32V4c0-.83-.67-1.5-1.5-1.5s-1.5.67-1.5 1.5v.68C7.64 5.36 6 7.92 6 11v5l-2 2v1h16v-1l-2-2z"/>',
  /* v1.4 新增图标 */
  reply: '<path d="M10 9V5l-7 7 7 7v-4.1c5 0 8.5 1.6 11 5.1-1-5-4-10-11-11z"/>',
  undo: '<path d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8z"/>',
  download: '<path d="M19 9h-4V3H9v6H5l7 7 7-7zM5 18v2h14v-2H5z"/>',
};
/** 生成内联 SVG 图标 */
function icon(name, size) {
  return `<svg viewBox="0 0 24 24" width="${size || 24}" height="${size || 24}">${ICONS[name] || ''}</svg>`;
}

// ============ 5. 通用工具 ============

/** HTML 转义：所有后端数据渲染前必须经过本函数，防 XSS */
function esc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * 资源地址规范化：深层伪静态路径（如 /chat/{id}）下，相对路径会解析到错误层级，
 * 上传资源（uploads/...）统一转为站点根绝对路径；外部 URL（scheme://、//、/ 开头）原样返回。
 */
function assetUrl(u) {
  if (!u || typeof u !== 'string') return u;
  if (u.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(u)) return u;
  return '/' + u;
}

/** 默认头像（第一阶段统一使用同一默认头像，avatar 字段已预留） */
const DEFAULT_AVATAR = '/assets/img/avatar-default.svg';
function avatarUrl(user) {
  return (user && user.avatar) ? assetUrl(user.avatar) : DEFAULT_AVATAR;
}

/** 会话头像：群会话无自定义头像时渲染 Material 图标块（区别于好友的默认头像） */
function convAvatarHtml(c, cls) {
  const cl = cls || 'avatar';
  if (c.type === 'group' && !c.avatar) {
    return `<div class="${cl} group-avatar" title="群聊">${icon('group', 24)}</div>`;
  }
  return `<div class="${cl}"><img src="${esc(avatarUrl(c))}" alt="${esc(c.username || '')}" onerror="this.src='${DEFAULT_AVATAR}'"></div>`;
}

/** 时间格式化：今天显示 HH:MM，昨天显示 昨天 HH:MM，其余显示 MM-DD */
function fmtTime(str) {
  if (!str) return '';
  const d = new Date(String(str).replace(' ', 'T'));
  if (isNaN(d.getTime())) return String(str);
  const now = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  const hm = pad(d.getHours()) + ':' + pad(d.getMinutes());
  const startOfDay = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diffDays = Math.round((startOfDay(now) - startOfDay(d)) / 86400000);
  if (diffDays === 0) return hm;
  if (diffDays === 1) return '昨天 ' + hm;
  if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '-' + d.getDate();
  return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
}

/** 消息完整时间（气泡 title 提示用） */
function fmtFullTime(str) {
  if (!str) return '';
  return String(str).replace('T', ' ').slice(0, 19);
}

/** 防抖 */
function debounce(fn, ms) {
  let timer = null;
  return function (...args) {
    clearTimeout(timer);
    timer = setTimeout(() => fn.apply(this, args), ms);
  };
}

/** 客户端幂等 ID（消息去重扩展点，MQ 接入后可直接用作生产端幂等键） */
function genClientId() {
  return Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

/** Toast 全局提示 */
function toast(message, type) {
  let root = document.getElementById('toast-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toast-root';
    document.body.appendChild(root);
  }
  const el = document.createElement('div');
  el.className = 'toast' + (type ? ' ' + type : '');
  el.textContent = message;
  root.appendChild(el);
  setTimeout(() => {
    el.style.transition = 'opacity .25s';
    el.style.opacity = '0';
    setTimeout(() => el.remove(), 260);
  }, 2400);
}

/** 未登录/被封禁时跳转登录页（各页面 JS 在 /auth/me 失败后调用） */
function redirectToLogin(banned) {
  const sep = PAGE_URL.login.includes('?') ? '&' : '?';
  location.href = PAGE_URL.login + (banned ? sep + 'banned=1' : '');
}
