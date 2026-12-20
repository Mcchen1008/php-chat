/* ============================================================
 * IM Chat · 聊天主界面（基于 demo 改造：保留布局与样式，替换数据与逻辑）
 *
 * 数据来源：全部通过 core.js 的 api() 调用后端接口（接口地址集中定义在 core.js 顶部）。
 * 关键逻辑：
 *   - 会话列表 /conversations：好友（type=friend）+ 群聊（type=group）混合排列，
 *     置顶会话最前（v1.3）；拉黑/屏蔽的会话后端直接不下发
 *   - 异步同步（v1.3）：3 秒轮询增量拉取（after_id 游标 + badges 角标），
 *     新消息到达自动追加渲染，无需手动刷新；页面隐藏时自动暂停
 *   - 发送消息：POST 返回后立即追加渲染；按消息 id 去重
 *   - 气泡头像（微信风格）：自己消息头像在右侧，对方头像在左侧另一边（v1.3 修正）；
 *     群聊在气泡上方显示发送者名字；点击头像可看明信片
 *   - @ 提及（v1.3）：群聊输入 @ 弹出成员面板，输入过滤，上下键导航，回车选中
 *   - 统一设置按钮（v1.3）：聊天区右上角唯一按钮，弹窗上半为会话信息/设置，
 *     下半为 置顶 / 免打扰 / 拉黑
 *   - 红点（v1.3）：消息/通讯录入口显示未读数与待处理邀请数角标；
 *     免打扰会话列表角标变灰色圆点
 *   - 明信片（v1.3）：用户/群聊通用（widgets.js Postcard），用户可编辑自己简介
 *   - 明暗主题与主题色：Theme（core.js），外观面板可切换
 * ============================================================ */
(function () {
  const boot = window.__BOOT__ || { page: 'app', chat: '', site: 'IM Chat', site_logo: '', site_icon: '', rewrite: false };
  const R = API_ROUTES;
  const state = {
    isMobile: window.innerWidth < 768,
    me: null,
    mode: 'main',            // main 聊天 | settings 设置
    settingsTab: 'account',  // account | appearance | about
    conversations: [],
    selectedId: 0,           // 当前会话ID：好友用户ID 或 群ID
    selectedType: 'friend',  // friend 单聊 | group 群聊
    peer: null,              // 当前单聊好友会话对象
    groupInfo: null,         // 当前群聊详情 {group, members, role}
    convPanelOpen: false,    // 统一会话设置弹窗（好友/群通用，v1.3）
    replyTo: null,           // 引用回复目标 {id, name, text}（v1.4 引用）
    syncTime: '',            // 服务器时钟游标（v1.4 撤回/删除增量同步）
    uploads: [],             // 上传队列 [{id,name,percent,status,error,xhr,file}]（v1.4）
    uploadSeq: 1,            // 上传临时ID序列
    createGroupOpen: false,  // 发起群聊对话框
    createGroupForm: { name: '', selected: [] },
    createGroupError: '',
    creatingGroup: false,
    settings: {},            // 站点公开配置（settings/public：好友/消息/上传/实时等 P0 项）
    pwdDialogOpen: false,    // 修改密码对话框（v1.4）
    pwdError: '',
    pwdSubmitting: false,
    pwdEmailCode: '',        // 改密邮箱验证码（v1.5：改密邮箱验证开启时使用）
    pwdCodeSent: false,      // 验证码已发送标记
    messages: [],
    msgIds: new Set(),       // 消息 id 去重集合
    lastId: 0,               // 已加载最大消息 id（增量拉取游标 after_id）
    draft: '',
    sending: false,
    badges: { unread: 0, requests: 0 },   // 全局红点角标（v1.3）
    mobileView: 'list',      // 移动端：list 会话列表 | chat 会话详情 | me 我
  };
  const app = document.getElementById('app');

  /* ================= 数据加载 ================= */

  async function loadMe() {
    const data = await api(R.me);
    state.me = data.user;
    // v1.4：密码被重置的站内通知（后台 recover.notify_user 开启且未读时下发）
    if (data.reset_notice) {
      setTimeout(() => {
        toast('提示：你的密码曾在 ' + String(data.reset_notice.at || '').slice(0, 19) + ' 被通过找回流程重置，如非本人操作请联系管理员', 'error');
        api(R.resetNoticeAck, { method: 'POST' }).catch(() => {});
      }, 800);
    }
  }

  async function loadConversations() {
    const data = await api(R.conversations);
    state.conversations = data.list || [];
  }

  /** 好友列表（发起群聊 / 群加人选择用） */
  async function loadFriends() {
    try {
      const data = await api(R.friends);
      state.friends = data.list || [];
    } catch (e) {
      state.friends = [];
    }
  }

  /** 当前选中会话对象（好友或群），用于标题等展示 */
  function selectedConv() {
    return state.conversations.find((c) => c.type === state.selectedType && Number(c.id) === state.selectedId) || null;
  }

  /** 全局红点角标（消息未读总数 + 待处理好友邀请数，v1.3） */
  async function loadBadges() {
    try {
      state.badges = await api(R.badges);
    } catch (e) { /* 角标拉取失败静默，下轮轮询重试 */ }
  }

  /** 站点公开配置（v1.4）：好友删除开关 / 撤回窗口 / 上传限制 / 实时开关等，控制前端入口 */
  async function loadSettings() {
    try {
      const data = await api(R.settingsPublic);
      state.settings = (data && data.settings) || {};
    } catch (e) {
      state.settings = {};   // 失败按保守默认（功能入口按后端配置渲染）
    }
  }

  /** 打开会话：type = 'friend' | 'group'；首次加载最近 50 条 */
  async function openChat(type, id) {
    const conv = state.conversations.find((c) => c.type === type && Number(c.id) === Number(id));
    if (!conv) {
      toast(type === 'group' ? '未找到该群聊' : '未找到该会话，对方可能不是你的好友', 'error');
      return;
    }
    state.selectedId = Number(id);
    state.selectedType = type;
    state.peer = type === 'friend' ? conv : null;
    state.groupInfo = null;
    state.convPanelOpen = false;
    state.draft = '';
    resetChatLocalState();
    try {
      // 群聊同时加载群详情（成员列表与我的角色，供设置面板与 @ 提及使用），失败不阻塞消息
      if (type === 'group') {
        loadGroupDetail(state.selectedId);
      }
      await loadMessages();
      render();
      markRead();
      scrollToBottom(false);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 拉取当前会话消息（单聊/群聊自动分支） */
  async function loadMessages(query) {
    const data = state.selectedType === 'group'
      ? await api(R.groupMessages, { query: Object.assign({ group_id: state.selectedId, limit: 50 }, query || {}) })
      : await api(R.messages, { query: Object.assign({ peer_id: state.selectedId, limit: 50 }, query || {}) });
    state.messages = [];
    state.msgIds = new Set();
    state.lastId = 0;
    state.syncTime = (data && data.sync_time) || '';   // 服务器时钟游标（撤回/删除增量同步）
    (data.messages || []).forEach(appendMessage);
    return data;
  }

  /** 群详情（信息 + 成员 + 我的角色）；静默加载，不打断当前输入 */
  async function loadGroupDetail(groupId) {
    try {
      const data = await api(R.group(groupId));
      state.groupInfo = data;
    } catch (e) { /* 群详情加载失败静默，消息列表仍可用 */ }
  }

  /** 打开会话时清空引用与同步游标 */
  function resetChatLocalState() {
    state.replyTo = null;
    state.syncTime = '';
  }

  /** 标记会话已读（单聊 is_read / 群聊 last_read_id；同时清除列表未读角标与全局红点） */
  async function markRead() {
    if (!state.selectedId) return;
    try {
      if (state.selectedType === 'group') {
        await api(R.groupMessagesRead, { method: 'POST', body: { group_id: state.selectedId } });
      } else {
        await api(R.messagesRead, { method: 'POST', body: { peer_id: state.selectedId } });
      }
      const c = selectedConv();
      if (c) {
        const was = Number(c.unread) || 0;
        if (was > 0) {
          c.unread = 0;
          // 同步扣减全局红点（免打扰会话不计入，避免扣减后变负数）
          if (Number(c.is_muted) !== 1) {
            state.badges.unread = Math.max(0, (Number(state.badges.unread) || 0) - was);
            renderBadges();
          }
          renderListArea();
        }
      }
    } catch (e) { /* 已读回执失败静默处理 */ }
  }

  /** 追加消息（按 id 去重），返回是否真的新增 */
  function appendMessage(m) {
    if (state.msgIds.has(m.id)) return false;
    state.msgIds.add(m.id);
    state.messages.push(m);
    state.lastId = Math.max(state.lastId, m.id);
    return true;
  }

  /**
   * 已加载消息的状态合并（v1.4）：撤回 → 占位；审核删除/自己单侧删除 → 移除。
   * 轮询（since 游标）与长连接推送（update 事件）共用，按 id 幂等合并。
   */
  function applyUpdateRows(rows) {
    let changed = 0;
    (rows || []).forEach((u) => {
      const idx = state.messages.findIndex((x) => Number(x.id) === Number(u.id));
      if (idx === -1) return;
      const m = state.messages[idx];
      if (Number(u.is_recalled) === 1 && Number(m.is_recalled) !== 1) {
        m.is_recalled = 1;
        m.recalled_at = u.recalled_at || null;
        changed++;
      } else if (Number(u.is_deleted) === 1) {
        state.messages.splice(idx, 1);
        state.msgIds.delete(Number(u.id));
        changed++;
      }
    });
    return changed;
  }

  /**
   * 异步同步（v1.3）：定时轮询增量拉取 —— 始终保留，作为长连接的断线补偿。
   *  - 会话列表 + 全局红点角标：每轮都刷新；
   *  - 当前打开的会话：按 after_id 游标增量拉取新消息 + since 游标拉状态变化；
   *  - 轮询间隔由后台配置（realtime.poll_interval，默认 3 秒）；
   *  - 页面隐藏（document.hidden）时跳过，回来时立即补一轮（降级保留）；
   *  - 长连接在线时新消息由 WS 秒达，轮询仅作兜底对账。
   */
  let pollTimer = null;
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    const interval = Math.max(1, Number((state.settings || {})['realtime.poll_interval']) || 3) * 1000;
    pollTimer = setInterval(pollOnce, interval);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) pollOnce();
    });
  }

  /* ================= 实时推送（WebSocket 长连接，v1.4） =================
   * 目标：在线即收、秒达。登录态换一次性令牌（realtime/token）→ 建立 WS 连接 →
   * 服务端推送新消息/状态变化/未读角标。断线自动重连（3s 起步退避）；
   * 3 秒轮询始终保留作断线补偿（见 startPolling），消息按 id 去重不重不漏。 */

  const wsState = { sock: null, retries: 0, timer: null, closed: false };

  function realtimeEnabled() {
    const v = Number((state.settings || {})['realtime.enabled']);
    return Number.isFinite(v) ? v === 1 : true;
  }

  function startRealtime() {
    if (!realtimeEnabled() || typeof WebSocket === 'undefined') return;
    wsState.closed = false;
    api(R.realtimeToken)
      .then((data) => {
        if (wsState.closed) return;
        // v1.5：WS 后端（builtin = PHP 内置服务直连端口；chatserver = Nginx /ws/ 反代
        // 或后台配置的 chatserver.ws_url 对外地址），token 同时支持 URL 查询参数鉴权
        if (data.backend === 'chatserver' && data.ws_url) {
          connectWs(data.ws_url + '?token=' + encodeURIComponent(data.token));
        } else {
          connectWs('ws://' + location.hostname + ':' + (Number(data.port) || 8081) + '/', data.token);
        }
      })
      .catch(() => scheduleReconnect());   // 换 token 失败退避重试
  }

  function connectWs(url, firstAuthToken) {
    try {
      const sock = new WebSocket(url);
      wsState.sock = sock;
      sock.onopen = () => {
        // builtin 服务走首帧鉴权；chat-server 已在握手前用查询参数校验（首帧可省）
        if (firstAuthToken) sock.send(JSON.stringify({ type: 'auth', token: firstAuthToken }));
      };
      sock.onmessage = (e) => {
        try { handleWsEvent(JSON.parse(e.data)); } catch (err) { /* 非 JSON 忽略 */ }
      };
      sock.onclose = () => {
        wsState.sock = null;
        scheduleReconnect();
      };
      sock.onerror = () => { /* onclose 会跟着触发，统一在 onclose 重连 */ };
    } catch (e) {
      scheduleReconnect();
    }
  }

  function scheduleReconnect() {
    if (wsState.closed || wsState.timer) return;
    wsState.retries = Math.min(wsState.retries + 1, 6);
    const delay = Math.min(1000 * Math.pow(2, wsState.retries), 30000);   // 2s 起步、上限 30s
    wsState.timer = setTimeout(() => {
      wsState.timer = null;
      if (!wsState.closed && realtimeEnabled()) startRealtime();
    }, delay);
  }

  /** 长连接事件处理：与轮询同一套合并/去重逻辑 */
  async function handleWsEvent(ev) {
    switch (ev.type) {
      case 'auth_ok':
        wsState.retries = 0;   // 连接健康，重置退避
        break;
      case 'message': {
        const m = ev.message;
        if (!m || !m.id) break;
        const isCurrent = ev.scope === 'group'
          ? (state.selectedType === 'group' && Number(state.selectedId) === Number(m.group_id))
          : (state.selectedType === 'friend'
            && Number(state.selectedId) === Number(m.sender_id !== state.me.id ? m.sender_id : m.receiver_id));
        if (isCurrent) {
          if (appendMessage(m)) {
            renderMessagesArea();
            markRead();
            updateConvPreview(m);
            scrollToBottom(nearBottom());
          }
        } else {
          // 非当前会话：刷新会话列表与红点（新消息/群消息到达）
          loadConversations().then(renderListArea).catch(() => {});
          loadBadges().then(renderBadges).catch(() => {});
        }
        break;
      }
      case 'update': {
        // 撤回/审核删除：仅当前会话的气泡需要立即变化；非当前会话靠下一轮轮询对账
        if ((ev.scope === 'group') === (state.selectedType === 'group')) {
          const changed = applyUpdateRows(ev.items);
          if (changed) renderMessagesArea();
        }
        break;
      }
      case 'unread':
        state.badges = { unread: Number(ev.unread) || 0, requests: Number(ev.requests) || 0 };
        renderBadges();
        break;
      case 'auth_fail':
        // 令牌失效：重走一遍换 token 流程（退避）
        if (wsState.sock) { try { wsState.sock.close(); } catch (e) { /* 忽略 */ } }
        break;
      case 'pong':
        break;
      default:
        break;
    }
  }

  function nearBottom() {
    const box = document.querySelector(state.isMobile ? '.m-messages' : '.messages');
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 120;
  }

  async function pollOnce() {
    if (document.hidden || state.sending) return;
    try {
      // 1. 会话列表 + 红点角标
      await loadConversations();
      await loadBadges();
      renderListArea();
      renderBadges();
      // 2. 当前会话增量拉取新消息 + 状态变化（撤回/删除，v1.4）
      if (state.selectedId) {
        const query = { after_id: state.lastId, limit: 200 };
        if (state.syncTime) query.since = state.syncTime;   // 撤回/审核删除增量同步
        const data = state.selectedType === 'group'
          ? await api(R.groupMessages, { query: Object.assign({ group_id: state.selectedId }, query) })
          : await api(R.messages, { query: Object.assign({ peer_id: state.selectedId }, query) });
        if (data.sync_time) state.syncTime = data.sync_time;
        let added = 0;
        (data.messages || []).forEach((m) => { if (appendMessage(m)) added++; });
        const changed = applyUpdateRows(data.updated);
        if (added || changed) {
          renderMessagesArea();
          if (added) { markRead(); scrollToBottom(nearBottom()); }
        }
      }
    } catch (e) {
      if (e.status === 401 || e.code === 40310) {
        redirectToLogin(e.code === 40310);
        return;
      }
      /* 其余错误静默，下一轮重试 */
    }
  }

  /** 发送消息：成功后立即追加返回的消息（不依赖刷新）；引用回复在正文前拼接引用块（v1.4） */
  async function sendMessage() {
    const el = document.getElementById('msg-input');
    if (!el || !state.selectedId) return;
    const text = el.value.trim();
    if (!text || state.sending) return;
    state.sending = true;
    const sendBtn = document.getElementById('send-btn');
    if (sendBtn) sendBtn.disabled = true;
    try {
      // 引用块：[[quote:{id}|{发送者}|{摘要}]] 换行 正文（服务端原样存储，渲染时解析）
      let content = text;
      if (state.replyTo) {
        const q = state.replyTo;
        const preview = String(q.text || '').replace(/\s+/g, ' ').slice(0, 80);
        content = `[[quote:${q.id}|${q.name}|${preview}]]\n` + text;
      }
      const body = { content, client_msg_id: genClientId() };
      const url = state.selectedType === 'group'
        ? (body.group_id = state.selectedId, R.groupMessages)
        : (body.peer_id = state.selectedId, R.messages);
      const data = await api(url, { method: 'POST', body });
      const m = data.message;
      const isNew = appendMessage(m);   // 服务端按 client_msg_id 幂等，前端再按 id 去重
      if (isNew) {
        renderMessagesArea();
        updateConvPreview(m);
        scrollToBottom(true);
      }
      el.value = '';
      state.draft = '';
      state.replyTo = null;   // 引用发送后清空
      renderReplyBar();
      autoGrow(el);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      state.sending = false;
      if (sendBtn) sendBtn.disabled = false;
      if (el) el.focus();
    }
  }

  /* ================= 消息撤回 / 删除 / 引用（v1.4） ================= */

  /** 撤回窗口（秒，来自后台配置 msg.recall_window，默认 120） */
  function recallWindowSec() {
    const w = Number((state.settings || {})['msg.recall_window']);
    return Number.isFinite(w) ? Math.max(0, w) : 120;
  }

  /** 超时后是否允许「删除」（后台配置 msg.allow_delete_overtime，默认允许） */
  function allowDeleteOvertime() {
    const v = Number((state.settings || {})['msg.allow_delete_overtime']);
    return Number.isFinite(v) ? v === 1 : true;
  }

  /** 消息已过撤回窗口？ */
  function msgPastWindow(m) {
    const t = new Date(String(m.created_at).replace(' ', 'T')).getTime();
    if (isNaN(t)) return true;
    return (Date.now() - t) / 1000 > recallWindowSec();
  }

  /** 撤回自己的消息（窗口内） */
  async function recallMessage(m) {
    const url = state.selectedType === 'group' ? R.groupMsgRecall : R.msgRecall;
    try {
      await api(url, { method: 'POST', body: { message_id: m.id } });
      m.is_recalled = 1;
      renderMessagesArea();
      toast('已撤回', 'success');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 删除自己的消息（超时后）：只删自己侧，对方不受影响 */
  async function deleteMessageOwnSide(m) {
    if (!confirm('删除这条消息？仅从你的会话中移除，对方仍可见。')) return;
    const url = state.selectedType === 'group' ? R.groupMsgDelete : R.msgDelete;
    try {
      await api(url, { method: 'POST', body: { message_id: m.id } });
      state.messages = state.messages.filter((x) => Number(x.id) !== Number(m.id));
      state.msgIds.delete(Number(m.id));
      renderMessagesArea();
      toast('已删除（仅自己侧）', 'success');
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 引用回复（v1.4）：设置引用目标并渲染输入区上方的引用条 */
  function startReply(m) {
    const mine = Number(m.sender_id) === Number(state.me.id);
    const name = mine ? (state.me.username || '我') : (m.sender_name || '对方');
    let text = String(m.content || '');
    text = text.replace(/^\[\[quote:\d+\|[^\]|]*\|[\s\S]*?\]\]\n?/, '');   // 引用消息时不再嵌套引用块
    state.replyTo = { id: m.id, name, text };
    renderReplyBar();
    const input = document.getElementById('msg-input');
    if (input) input.focus();
  }

  function cancelReply() {
    state.replyTo = null;
    renderReplyBar();
  }

  /** 仅更新输入区上方的引用条（不整页重绘，保持输入焦点与草稿） */
  function renderReplyBar() {
    const area = document.querySelector('.input-area');
    if (!area) return;
    let bar = area.querySelector('.reply-bar');
    if (!state.replyTo) {
      if (bar) bar.remove();
      return;
    }
    const preview = String(state.replyTo.text || '').replace(/\s+/g, ' ').slice(0, 60);
    if (!bar) {
      bar = document.createElement('div');
      bar.className = 'reply-bar';
      area.insertBefore(bar, area.querySelector('.input-field'));
    }
    bar.innerHTML = `
      ${icon('reply', 14)}
      <span class="reply-text">引用 ${esc(state.replyTo.name)}：${esc(preview)}</span>
      <button type="button" id="reply-cancel" title="取消引用">${icon('close', 16)}</button>
    `;
    const btn = document.getElementById('reply-cancel');
    if (btn) btn.onclick = cancelReply;
  }

  /* ================= 消息附件上传（图片 / 文件，v1.4） =================
   * 流程：选择文件 → 鉴权接口上传（进度条 / 失败重试）→ 成功后立即以
   * attachment_id 发消息。上传目录禁直出，展示/下载全部走鉴权接口。
   * 上传开关（upload.enabled）由后台控制，关闭时附件按钮隐藏。 */

  const TEXT_PREVIEW_EXTS = ['txt', 'md', 'csv', 'json', 'js', 'css', 'log', 'xml', 'yml', 'yaml'];

  function uploadEnabled() {
    const v = Number((state.settings || {})['upload.enabled']);
    return Number.isFinite(v) ? v === 1 : true;
  }

  /** 文件大小人性化显示 */
  function fmtSize(bytes) {
    const n = Number(bytes) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / 1024 / 1024).toFixed(2) + ' MB';
  }

  /** 附件按钮（输入区）：enabled 才渲染 */
  function attachBtnHtml() {
    if (!uploadEnabled()) return '';
    return `
      <button class="icon-button" id="attach-btn" title="发送图片 / 文件">${icon('upload')}</button>
      <input type="file" id="attach-file" hidden multiple>
    `;
  }

  function renderUploadPanel() {
    const area = document.querySelector('.input-area');
    if (!area) return;
    let panel = area.querySelector('.upload-panel');
    const items = state.uploads;
    if (items.length === 0) {
      if (panel) panel.remove();
      return;
    }
    if (!panel) {
      panel = document.createElement('div');
      panel.className = 'upload-panel';
      area.insertBefore(panel, area.querySelector('.input-field'));
    }
    panel.innerHTML = items.map((u) => `
      <div class="upload-item" data-up-id="${u.id}">
        <span class="up-name">${esc(u.name)}</span>
        ${u.status === 'uploading' ? `<span class="up-bar"><i style="width:${u.percent}%"></i></span><span class="up-status">${u.percent}%</span>`
          : u.status === 'error' ? `<span class="up-status err" title="${esc(u.error || '')}">失败</span><button type="button" class="up-retry" data-up-retry="${u.id}">重试</button>`
          : `<span class="up-status">处理中…</span>`}
      </div>
    `).join('');
    panel.querySelectorAll('[data-up-retry]').forEach((btn) => {
      btn.onclick = () => retryUpload(Number(btn.dataset.upRetry));
    });
  }

  /** 发起上传（XHR 支持进度）；成功后自动发送附件消息 */
  function startUpload(file) {
    if (!uploadEnabled()) {
      toast('管理员已关闭文件上传', 'error');
      return;
    }
    const tempId = state.uploadSeq++;
    const item = { id: tempId, name: file.name, percent: 0, status: 'uploading', error: '', xhr: null, file };
    state.uploads.push(item);
    renderUploadPanel();
    doUpload(item);
  }

  function doUpload(item) {
    const fd = new FormData();
    fd.append('file', item.file);
    const url = REWRITE ? API_BASE + R.uploadMessage : API_BASE + '?route=' + encodeURIComponent(R.uploadMessage);
    const xhr = new XMLHttpRequest();
    item.xhr = xhr;
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.upload.addEventListener('progress', (e) => {
      if (e.lengthComputable) {
        item.percent = Math.min(99, Math.round((e.loaded / e.total) * 100));
        renderUploadPanel();
      }
    });
    xhr.addEventListener('load', () => {
      let json = null;
      try { json = JSON.parse(xhr.responseText); } catch (e) { /* 非 JSON */ }
      if (xhr.status === 200 && json && json.code === 0) {
        item.percent = 100;
        state.uploads = state.uploads.filter((x) => x.id !== item.id);
        renderUploadPanel();
        sendAttachmentMessage(json.data.attachment);
      } else {
        item.status = 'error';
        item.error = (json && json.message) || ('上传失败（HTTP ' + xhr.status + '）');
        renderUploadPanel();
      }
    });
    xhr.addEventListener('error', () => {
      item.status = 'error';
      item.error = '网络错误';
      renderUploadPanel();
    });
    xhr.send(fd);
  }

  function retryUpload(tempId) {
    const item = state.uploads.find((x) => x.id === tempId);
    if (!item) return;
    item.status = 'uploading';
    item.error = '';
    item.percent = 0;
    renderUploadPanel();
    doUpload(item);
  }

  /** 附件消息发送（图片 / 文件）：成功后立即渲染返回的完整消息 */
  async function sendAttachmentMessage(att) {
    if (!state.selectedId) {
      toast('请先选择一个会话', 'error');
      return;
    }
    try {
      const body = { attachment_id: att.id, client_msg_id: genClientId() };
      const url = state.selectedType === 'group'
        ? (body.group_id = state.selectedId, R.groupMessages)
        : (body.peer_id = state.selectedId, R.messages);
      const data = await api(url, { method: 'POST', body });
      const m = data.message;
      if (appendMessage(m)) {
        renderMessagesArea();
        updateConvPreview(m);
        scrollToBottom(true);
      }
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /* ================= 消息操作菜单（长按 / 右键，v1.4） =================   * 规则：2 分钟内显示「撤回」（仅自己的消息）；超时菜单项变「删除」（只删自己侧，
   * 不影响对方）；引用对所有可见消息开放。手机端长按弹菜单，PC 端右键弹菜单。 */

  const msgMenu = { el: null, touchSuppressed: 0 };

  function hideMsgMenu() {
    if (msgMenu.el) {
      msgMenu.el.remove();
      msgMenu.el = null;
    }
  }

  /** 构建菜单项：引用（全部）+ 撤回（自己的、窗口内）/ 删除（自己的、超时且允许） */
  function msgMenuItems(m) {
    if (Number(m.is_recalled) === 1) return [];
    const mine = Number(m.sender_id) === Number(state.me.id);
    const items = [{ key: 'quote', label: '引用', icon: 'reply' }];
    if (mine && !msgPastWindow(m)) {
      items.push({ key: 'recall', label: '撤回', icon: 'undo' });
    } else if (mine && allowDeleteOvertime()) {
      items.push({ key: 'delete', label: '删除', icon: 'delete', danger: true });
    }
    return items;
  }

  function showMsgMenu(m, x, y, viaTouch) {
    hideMsgMenu();
    const items = msgMenuItems(m);
    if (items.length === 0) return;
    if (viaTouch) msgMenu.touchSuppressed = Date.now() + 900;   // 长按后移动端可能再触发 contextmenu
    const el = document.createElement('div');
    el.className = 'msg-menu';
    el.innerHTML = items.map((i) =>
      `<button class="menu-item ${i.danger ? 'danger' : ''}" data-mm="${i.key}">${icon(i.icon, 16)} ${i.label}</button>`
    ).join('');
    document.body.appendChild(el);
    const r = el.getBoundingClientRect();
    el.style.left = Math.max(8, Math.min(x, window.innerWidth - r.width - 8)) + 'px';
    el.style.top = Math.max(8, Math.min(y, window.innerHeight - r.height - 8)) + 'px';
    msgMenu.el = el;
    el.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-mm]');
      if (!b) return;
      const act = b.dataset.mm;
      hideMsgMenu();
      if (act === 'quote') startReply(m);
      else if (act === 'recall') recallMessage(m);
      else if (act === 'delete') deleteMessageOwnSide(m);
    });
    // 关闭交给 bindMsgMenuDelegates 里常驻的 document 级监听
    // （气泡上的 contextmenu 由 app 处理器负责「换目标重开」，此处不重复处理）
  }

  /** 消息区事件委托：PC 右键 / 移动端长按（绑定一次，消息区重绘无需重绑） */
  function bindMsgMenuDelegates(root) {
    if (!root || root._msgMenuBound) return;
    root._msgMenuBound = true;

    // PC：右键菜单（app 级委托：菜单打开/换目标重开）
    root.addEventListener('contextmenu', (e) => {
      const bubble = e.target.closest('.bubble[data-msg-id]');
      if (!bubble) return;
      e.preventDefault();
      const m = state.messages.find((x) => Number(x.id) === Number(bubble.dataset.msgId));
      if (m) showMsgMenu(m, e.clientX, e.clientY, false);
    });

    // 文档级常驻监听：点击 / 右键菜单外部时关闭菜单
    // 注意顺序：app 处理器在冒泡阶段先于 document 运行（先隐藏旧菜单再开新菜单），
    // 因此「右键另一条气泡」时这里直接放行，由 app 处理器完成重开
    document.addEventListener('click', (e) => {
      if (!msgMenu.el) return;
      if (msgMenu.el.contains(e.target)) return;   // 菜单内点击由菜单自身处理
      hideMsgMenu();
    });
    document.addEventListener('contextmenu', (e) => {
      if (!msgMenu.el) return;
      if (msgMenu.el.contains(e.target)) return;   // 菜单内右键不关闭
      if (e.target.closest && e.target.closest('.bubble[data-msg-id]')) return;
      hideMsgMenu();
    });

    // 移动端：长按 550ms 弹菜单（移动即取消，避免误触）
    let pressTimer = null, pressPos = null;
    root.addEventListener('touchstart', (e) => {
      const bubble = e.target.closest('.bubble[data-msg-id]');
      if (!bubble) return;
      const t = e.touches[0];
      pressPos = { x: t.clientX, y: t.clientY };
      const msgId = bubble.dataset.msgId;
      pressTimer = setTimeout(() => {
        const m = state.messages.find((x) => Number(x.id) === Number(msgId));
        if (m) {
          showMsgMenu(m, pressPos.x, pressPos.y, true);
          if (navigator.vibrate) { try { navigator.vibrate(30); } catch (err) { /* 忽略 */ } }
        }
      }, 550);
    }, { passive: true });
    const cancelPress = () => { if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; } };
    root.addEventListener('touchmove', cancelPress, { passive: true });
    root.addEventListener('touchend', cancelPress, { passive: true });
    root.addEventListener('touchcancel', cancelPress, { passive: true });
  }

  /** 本地更新会话预览（发送后立即反馈，无需整列表刷新） */
  function updateConvPreview(m) {
    const c = state.conversations.find((x) =>
      state.selectedType === 'group'
        ? x.type === 'group' && Number(x.id) === Number(m.group_id)
        : x.type === 'friend' && Number(x.id) === Number(m.receiver_id)
    );
    if (c) {
      c.last_content = m.content;
      c.last_time = m.created_at;
    }
    renderListArea();
  }

  function scrollToBottom(smooth) {
    const box = document.querySelector(state.isMobile ? '.m-messages' : '.messages');
    if (box) {
      box.scrollTo({ top: box.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    }
  }

  function autoGrow(el) {
    el.style.height = 'auto';
    el.style.height = Math.min(el.scrollHeight, 120) + 'px';
  }

  async function logout() {
    try { await api(R.logout, { method: 'POST' }); } catch (e) { /* 忽略 */ }
    location.href = PAGE_URL.login;
  }

  /* ================= 气泡渲染（头像 + 气泡，微信风格） ================= */

  /** 消息发送者头像（自己的消息用本人头像；好友/群消息用服务端返回的 sender_avatar） */
  function msgAvatarUrl(m) {
    if (Number(m.sender_id) === Number(state.me.id)) return avatarUrl(state.me);
    return m.sender_avatar ? m.sender_avatar : DEFAULT_AVATAR;
  }

  /** @ 提及高亮 + 引用块解析（v1.4）：内容先整体转义，再渲染结构与高亮 */
  function renderContent(m) {
    let text = esc(m.content);
    // 引用块：消息开头 [[quote:{id}|{发送者}|{摘要}]] → 样式化引用条 + 正文
    const qm = text.match(/^\[\[quote:(\d+)\|([^\]|]*)\|([\s\S]*?)\]\]\n?/);
    if (qm) {
      text = text.slice(qm[0].length);
      text = `<span class="quote-block"><span class="quote-head">${icon('reply', 12)} 引用 ${qm[2]}</span><span class="quote-text">${qm[3]}</span></span>` + text;
    }
    if (state.selectedType !== 'group') return text;
    const members = (state.groupInfo && state.groupInfo.members) || [];
    let html = text;
    members.forEach((u) => {
      if (!u.username) return;
      const display = esc(u.username);                                   // 展示用（已 HTML 转义）
      const pattern = display.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');    // 正则转义
      html = html.replace(
        new RegExp('@' + pattern + '(?=\\s|$)', 'g'),
        (match) => '<span class="mention">' + match + '</span>'          // 函数形式替换，避免 $ 序列歧义
      );
    });
    return html;
  }

  /** 撤回占位文案（v1.4）：自己 = 「你撤回了一条消息」；他人 = 「xx 撤回了一条消息」 */
  function recallPlaceholder(m) {
    const mine = Number(m.sender_id) === Number(state.me.id);
    return mine
      ? '你撤回了一条消息'
      : (state.selectedType === 'group' ? (m.sender_name || '对方') + ' 撤回了一条消息' : '对方撤回了一条消息');
  }

  /**
   * 单条消息行：头像在气泡两侧，微信风格（v1.3 修正方向）。
   *   自己的消息：气泡在左、头像在右（flex-end + order:2）。
   *   对方的消息：头像在左侧另一边，气泡跟在头像右侧。
   * 群聊在气泡上方显示发送者名字；点击头像打开发送者明信片。
   */
  function bubbleRow(m) {
    const mine = Number(m.sender_id) === Number(state.me.id);
    const isGroup = state.selectedType === 'group';
    const avatar = `<img class="bubble-avatar" src="${esc(msgAvatarUrl(m))}" alt="" title="查看明信片" data-postcard-user="${m.sender_id}" onerror="this.src='${DEFAULT_AVATAR}'">`;
    const nameHtml = isGroup && !mine
      ? `<div class="bubble-name">${esc(m.sender_name || '')}</div>` : '';
    // v1.4：已撤回 → 占位提示（不可交互）；图片/文件 → 附件气泡；纯文本 → 引用/正文
    let bubble;
    if (Number(m.is_recalled) === 1) {
      bubble = `<div class="bubble recalled-bubble" title="${esc(fmtFullTime(m.created_at))}">${esc(recallPlaceholder(m))}</div>`;
    } else if (m.msg_type === 'image') {
      bubble = `<div class="bubble bubble-att" title="${esc(fmtFullTime(m.created_at))}" data-msg-id="${m.id}" data-msg-mine="${mine ? 1 : 0}">${renderImageBubble(m)}</div>`;
    } else if (m.msg_type === 'file') {
      bubble = `<div class="bubble bubble-att" title="${esc(fmtFullTime(m.created_at))}" data-msg-id="${m.id}" data-msg-mine="${mine ? 1 : 0}">${renderFileBubble(m)}</div>`;
    } else {
      bubble = `<div class="bubble" title="${esc(fmtFullTime(m.created_at))}" data-msg-id="${m.id}" data-msg-mine="${mine ? 1 : 0}" data-msg-time="${esc(fmtFullTime(m.created_at))}">${renderContent(m)}</div>`;
    }
    return mine
      ? `<div class="bubble-row me">${bubble}${avatar}</div>`
      : `<div class="bubble-row other">${avatar}<div class="bubble-stack">${nameHtml}${bubble}</div></div>`;
  }

  /** 图片消息气泡：优先缩略图，点击灯箱看原图（URL 全部走鉴权接口） */
  function renderImageBubble(m) {
    const src = Number(m.att_has_thumb) === 1 ? fileUrl(m.attachment_id, 'thumb') : fileUrl(m.attachment_id, 'inline');
    const caption = (m.content && m.content !== '[图片]') ? `<div class="img-caption">${esc(m.content)}</div>` : '';
    return `<img class="msg-image" src="${esc(src)}" alt="${esc(m.att_name || '图片')}" data-image-full="${m.attachment_id}" loading="lazy">${caption}`;
  }

  /** 文件消息气泡：文件卡片（图标 + 文件名 + 大小/类型 + 下载/预览按钮） */
  function renderFileBubble(m) {
    const ext = String(m.att_ext || 'file').toUpperCase();
    const isText = TEXT_PREVIEW_EXTS.includes(String(m.att_ext || ''));
    const sizeText = fmtSize(m.att_size);
    return `
      <div class="file-card" data-file-id="${m.attachment_id}">
        <div class="fc-icon">${isText ? icon('web', 22) : icon('upload', 22)}</div>
        <div class="fc-body">
          <div class="fc-name" title="${esc(m.att_name || '')}">${esc(m.att_name || '附件')}</div>
          <div class="fc-meta">${ext} · ${esc(sizeText)}${isText ? ' · 可预览' : ''}</div>
        </div>
        <div class="fc-actions">
          ${isText ? `<button type="button" data-file-preview="${m.attachment_id}" title="预览内容（纯文本渲染，不执行）">${icon('info', 18)}</button>` : ''}
          <button type="button" data-file-dl="${m.attachment_id}" title="下载">${icon('download', 18)}</button>
        </div>
      </div>
      ${(m.content && !String(m.content).startsWith('[文件')) ? `<div class="img-caption">${esc(m.content)}</div>` : ''}
    `;
  }

  /* ---- 灯箱 / 文本预览弹层（v1.4） ---- */

  function openLightbox(attId) {
    closeOverlays();
    const el = document.createElement('div');
    el.className = 'lightbox';
    el.id = 'overlay-box';
    el.innerHTML = `<img src="${esc(fileUrl(attId, 'inline'))}" alt="图片">`;
    el.onclick = closeOverlays;
    document.body.appendChild(el);
  }

  /** 纯文本预览（js/txt/md 等）：内容经鉴权接口以 text/plain 拉取，渲染进 <pre>，绝不执行 */
  async function openTextPreview(attId, name, meta) {
    closeOverlays();
    const el = document.createElement('div');
    el.className = 'text-preview';
    el.id = 'overlay-box';
    el.innerHTML = `
      <div class="tp-box">
        <div class="tp-head">
          ${icon('web', 18)}
          <span>${esc(name || '预览')}</span>
          <span class="tp-meta">${esc(meta || '纯文本预览（不执行）')}</span>
          <button type="button" id="tp-close" title="关闭">${icon('close', 18)}</button>
        </div>
        <pre class="tp-body">加载中…</pre>
      </div>
    `;
    document.body.appendChild(el);
    el.addEventListener('click', (e) => { if (e.target === el) closeOverlays(); });
    document.getElementById('tp-close').onclick = closeOverlays;
    try {
      const resp = await fetch(fileUrl(attId, 'inline'), { credentials: 'same-origin' });
      if (!resp.ok) throw new Error('HTTP ' + resp.status);
      const text = await resp.text();
      const body = el.querySelector('.tp-body');
      if (body) body.textContent = text.slice(0, 200000);   // 大文件截断展示
    } catch (e) {
      const body = el.querySelector('.tp-body');
      if (body) body.textContent = '预览加载失败：' + e.message;
    }
  }

  function closeOverlays() {
    const el = document.getElementById('overlay-box');
    if (el) el.remove();
  }

  /** 附件交互事件委托：图片灯箱 / 文件下载 / 文本预览（绑定一次） */
  function bindAttachmentDelegates(root) {
    if (!root || root._attachBound) return;
    root._attachBound = true;
    root.addEventListener('click', (e) => {
      const img = e.target.closest('[data-image-full]');
      if (img) { openLightbox(Number(img.dataset.imageFull)); return; }
      const pv = e.target.closest('[data-file-preview]');
      if (pv) {
        const card = pv.closest('.file-card');
        const name = card ? card.querySelector('.fc-name') : null;
        openTextPreview(Number(pv.dataset.filePreview), name ? name.textContent : '附件', '纯文本预览（不执行）');
        return;
      }
      const dl = e.target.closest('[data-file-dl]');
      if (dl) {
        // 触发下载：临时 <a> 带 download 属性走鉴权接口
        const a = document.createElement('a');
        a.href = fileUrl(Number(dl.dataset.fileDl), 'download');
        a.download = '';
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    });
  }

  function messagesHtml() {
    return state.messages.map(bubbleRow).join('');
  }

  /* ================= 渲染：PC ================= */

  /** 会话列表项角标：免打扰会话显示灰色圆点，其余显示红色未读数（v1.3） */
  function convBadgeHtml(c) {
    const unread = Number(c.unread) || 0;
    if (unread <= 0) return '';
    if (Number(c.is_blocked) === 1) return '';   // 已拉黑会话不参与红点（不可接收新消息）
    if (Number(c.is_muted) === 1) return '<span class="badge muted-dot" title="免打扰"></span>';
    return `<span class="badge">${unread}</span>`;
  }

  function convItem(c) {
    const active = c.type === state.selectedType && Number(c.id) === state.selectedId;
    const blocked = Number(c.is_blocked) === 1;
    return `
      <div class="list-item ${active ? 'active' : ''} ${blocked ? 'blocked' : ''}" data-chat="${c.id}" data-chat-type="${c.type}">
        <div class="avatar-wrap">
          ${convAvatarHtml(c)}
          ${convBadgeHtml(c)}
        </div>
        <div class="info">
          <div class="row">
            <span class="name" title="${c.type === 'group' ? '群聊' : '@' + esc(c.userid)}">${Number(c.is_pinned) === 1 ? `<span class="pin-flag" title="已置顶">${icon('pin', 13)}</span>` : ''}${esc(c.username)}${blocked ? '<span class="blocked-flag">已拉黑</span>' : ''}</span>
            <span class="time">${fmtTime(c.last_time)}</span>
          </div>
          <div class="msg">${c.type === 'group'
            ? (c.last_content ? esc(c.last_content) : (c.member_count ? esc(c.member_count) + ' 人' : '开始聊天吧'))
            : (c.last_content ? esc(c.last_content) : '开始聊天吧')}</div>
        </div>
      </div>
    `;
  }

  function renderMainList() {
    const logo = boot.site_logo
      ? `<img class="site-logo" src="${esc(assetUrl(boot.site_logo))}" alt="">` : '';
    return `
      <div class="col-header"><div class="logo-title">${logo}<h2>${esc(boot.site || 'IM Chat')}</h2></div><span class="spacer"></span>
        <button class="icon-button tonal small-square" id="create-group-btn" title="发起群聊" style="width:40px;height:40px;">${icon('group_add', 22)}</button>
      </div>
      <div class="search-bar">
        <div class="search-field">${icon('search')}<input id="conv-search" placeholder="搜索会话"></div>
      </div>
      <div class="list-items" id="conv-list">
        ${state.conversations.length === 0
          ? `<div style="padding:24px 16px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">
               还没有会话<br><button class="md-btn tonal small" style="margin-top:12px;" id="go-friends-empty">去通讯录添加好友</button>
             </div>`
          : state.conversations.map(convItem).join('')}
      </div>
    `;
  }

  function renderMessagesArea() {
    const box = document.querySelector('.messages');
    if (!box || !state.selectedId) return;
    box.innerHTML = messagesHtml();
  }

  function renderListArea() {
    const box = document.getElementById('conv-list');
    if (box) {
      box.innerHTML = state.conversations.length === 0
        ? '<div style="padding:24px 16px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">还没有会话</div>'
        : state.conversations.map(convItem).join('');
      bindConvListEvents();
    }
  }

  /**
   * 聊天区头部：单聊显示好友名；群聊显示群名 + 成员数。
   * v1.3：右上角统一为唯一「设置」按钮（原刷新/群设置按钮合并），点击弹出会话设置弹窗。
   */
  function chatHeader() {
    const conv = selectedConv();
    if (!conv) return '';
    if (state.selectedType === 'group') {
      const memberCount = state.groupInfo ? state.groupInfo.members.length : (conv.member_count || '');
      return `
        <span class="title">${esc(conv.username)}${memberCount !== '' ? `<small class="header-sub">${esc(memberCount)} 人</small>` : ''}</span>
        <span class="spacer"></span>
        <button class="icon-button tonal" id="conv-settings-btn" title="会话设置" style="width:40px;height:40px;">
          ${icon('settings', 22)}
        </button>
      `;
    }
    return `
      <span class="title">${esc(conv.username)}</span>
      <span class="spacer"></span>
      <button class="icon-button tonal" id="conv-settings-btn" title="会话设置" style="width:40px;height:40px;">
        ${icon('settings', 22)}
      </button>
    `;
  }

  function renderChatContent() {
    if (!state.selectedId) {
      return `
        <div class="empty-state">
          <div class="big">${icon('chat', 44)}</div>
          <div>选择一个会话开始聊天</div>
          <button class="md-btn tonal" id="go-friends-empty2">去通讯录添加好友</button>
        </div>
      `;
    }
    return `
      <div class="content-header">${chatHeader()}</div>
      <div class="messages">${messagesHtml()}</div>
      <div class="input-area">
        <div class="mention-panel" id="mention-panel"></div>
        <div class="input-field">
          <textarea id="msg-input" rows="1" placeholder="输入消息，Enter 发送，Shift+Enter 换行；群聊输入 @ 可选人">${esc(state.draft)}</textarea>
        </div>
        ${attachBtnHtml()}
        <button class="icon-button" id="send-btn" title="发送">${icon('send')}</button>
      </div>
    `;
  }

  /* ---------- 设置面板（账号 / 外观 / 关于） ---------- */

  function renderSettingsMenu() {
    const tabs = [
      { key: 'account', icon: 'me', label: '账号', desc: '个人资料与登录信息' },
      { key: 'appearance', icon: 'palette', label: '外观', desc: '主题色与明暗模式' },
      { key: 'about', icon: 'info', label: '关于', desc: '版本信息' },
    ];
    return `
      <div class="col-header">
        <button class="back-icon-btn" id="settings-close">${icon('back', 22)}</button>
        <h2>设置</h2>
      </div>
      <div class="list-items">
        ${tabs.map((t) => `
          <div class="list-item ${state.settingsTab === t.key ? 'active' : ''}" data-settings-tab="${t.key}">
            <div class="icon-box">${icon(t.icon)}</div>
            <div class="info">
              <div class="name">${t.label}</div>
              <div class="msg">${t.desc}</div>
            </div>
          </div>
        `).join('')}
        ${state.me.role === 'admin' ? `
          <div class="list-section-label">管理员</div>
          <div class="list-item admin-entry" id="open-admin">
            <div class="icon-box">${icon('shield')}</div>
            <div class="info">
              <div class="name">管理后台</div>
              <div class="msg">用户 / 群聊 / 系统设置</div>
            </div>
          </div>
        ` : ''}
      </div>
    `;
  }

  function renderSettingsContent() {
    if (state.settingsTab === 'account') return renderAccountPanel();
    if (state.settingsTab === 'appearance') return renderAppearancePanel();
    return renderAboutPanel();
  }

  function renderAccountPanel() {
    const roleChip = state.me.role === 'admin'
      ? '<span class="chip admin">管理员</span>'
      : '<span class="chip user">普通用户</span>';
    return `
      <div class="mgmt-header"><span class="title">账号</span></div>
      <div class="mgmt-body">
        <div class="section-title">个人资料</div>
        <div class="profile-card">
          <img src="${esc(avatarUrl(state.me))}" alt="">
          <div class="info">
            <div class="name">${esc(state.me.username)}</div>
            <div class="sub">登录ID @${esc(state.me.userid)} · 编号 #${state.me.id}</div>
            <div class="sub">${state.me.bio ? esc(state.me.bio) : '简介：未设置（可在明信片中编辑）'}</div>
          </div>
          ${roleChip}
        </div>
        <div class="section-title">明信片</div>
        <div class="about-row">
          <span>查看 / 编辑我的明信片（头像、名称、简介）</span>
          <button class="md-btn tonal small" id="my-postcard-btn">打开明信片</button>
        </div>
        <div class="section-title">账号信息</div>
        <div class="about-row"><span>邮箱</span><span class="value">${esc(state.me.email)}</span></div>
        <div class="about-row"><span>角色</span>${roleChip}</div>
        <div class="about-row"><span>注册时间</span><span class="value">${esc(state.me.created_at)}</span></div>
        <div class="section-title">账号安全</div>
        <div class="about-row">
          <span>修改密码：验证旧密码后设置新密码，成功后需重新登录</span>
          <button class="md-btn tonal small" id="pwd-open-btn">${icon('lock', 16)} 修改密码</button>
        </div>
        <div class="section-title">其他</div>
        <button class="md-btn text danger" id="logout-btn" style="height:40px;font-size:14px;padding:0 0;">
          <span style="display:inline-flex;align-items:center;gap:6px;">${icon('logout', 18)} 退出登录</span>
        </button>
      </div>
    `;
  }

  function renderAppearancePanel() {
    const t = Theme.get();
    const color = t.color || 'green';
    return `
      <div class="mgmt-header"><span class="title">外观</span></div>
      <div class="mgmt-body">
        <div class="section-title">主题色</div>
        <div class="color-grid">
          ${['green', 'blue', 'purple', 'orange', 'pink'].map((c) => `
            <div class="color-dot ${c} ${color === c ? 'selected' : ''}" data-color-dot="${c}" title="${c}"></div>
          `).join('')}
        </div>
        <div class="section-title">显示</div>
        <div class="switch-row">
          <div><div class="label">深色模式</div><div class="desc">切换明暗主题</div></div>
          <div class="switch ${t.dark ? 'on' : ''}" id="dark-switch"></div>
        </div>
      </div>
    `;
  }

  function renderAboutPanel() {
    return `
      <div class="mgmt-header"><span class="title">关于</span></div>
      <div class="mgmt-body">
        <div class="section-title">应用信息</div>
        <div class="about-row"><span>应用名称</span><span class="value">${esc(boot.site || 'IM Chat')}</span></div>
        <div class="about-row"><span>版本</span><span class="value">1.3.0</span></div>
        <div class="about-row"><span>技术栈</span><span class="value">PHP 8.4 + MySQL</span></div>
        <div class="section-title">说明</div>
        <div class="about-row"><span>消息获取</span><span class="value">异步同步（3 秒轮询增量拉取）</span></div>
        <div class="about-row"><span>URL</span><span class="value">${REWRITE ? '伪静态 /xxx/xxx' : '参数式（系统设置可开启伪静态）'}</span></div>
        <div class="about-row"><span>群聊</span><span class="value">已支持（好友建群 / 群设置 / @ 提及）</span></div>
        <div class="about-row"><span>明信片</span><span class="value">已支持（用户 / 群聊通用）</span></div>
      </div>
    `;
  }

  /* ---------- 发起群聊对话框 ---------- */

  function createGroupDialogHTML() {
    if (!state.createGroupOpen) return '';
    const f = state.createGroupForm;
    const friends = state.friends || [];
    return `
      <div class="dialog-backdrop" id="create-group-backdrop">
        <div class="dialog">
          <h3>发起群聊</h3>
          <div class="form-field">
            <label>群名称</label>
            <input id="cg-name" value="${esc(f.name)}" placeholder="2-64 字符，例如：项目交流群">
          </div>
          <div class="section-title" style="margin-top:8px;">选择好友（可多选，稍后也可在群设置中添加）</div>
          <div class="member-pick-list" id="cg-friends">
            ${friends.length === 0
              ? '<div style="padding:16px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">还没有好友，先去通讯录添加好友吧</div>'
              : friends.map((u) => {
                  const on = f.selected.includes(Number(u.id));
                  return `
                    <label class="member-pick-item ${on ? 'on' : ''}" data-cg-uid="${u.id}">
                      <input type="checkbox" ${on ? 'checked' : ''}>
                      <img src="${esc(avatarUrl(u))}" alt="">
                      <span>${esc(u.username)}<small>@${esc(u.userid)}</small></span>
                    </label>
                  `;
                }).join('')}
          </div>
          <div class="inline-error" id="cg-error">${esc(state.createGroupError)}</div>
          <div class="dialog-actions">
            <button class="md-btn text" id="cg-cancel">取消</button>
            <button class="md-btn filled" id="cg-submit">${state.creatingGroup ? '创建中…' : '创建群聊'}</button>
          </div>
        </div>
      </div>
    `;
  }

  /* ---------- 统一会话设置弹窗（v1.3） ----------
   * 聊天区右上角唯一「设置」按钮触发。
   * 上半部分：好友信息 / 群信息与设置；下半部分：置顶 / 免打扰 / 拉黑。 */

  function convSettingsHTML() {
    if (!state.convPanelOpen || !state.selectedId) return '';
    return state.selectedType === 'group' ? groupSettingsModalHTML() : friendSettingsModalHTML();
  }

  /** 开关行（沿用外观面板的 switch 样式）：data-cps-key 标识会话设置键 */
  function convSwitchRow(label, key, checked, desc) {
    return `
      <div class="switch-row">
        <div><div class="label">${esc(label)}</div><div class="desc">${esc(desc || '')}</div></div>
        <div class="switch ${checked ? 'on' : ''}" data-cps-key="${key}"></div>
      </div>
    `;
  }

  /** 好友会话设置弹窗：上=好友信息+明信片入口；下=置顶/免打扰/拉黑 */
  function friendSettingsModalHTML() {
    const conv = selectedConv();
    if (!conv) return '';
    return `
      <div class="dialog-backdrop" id="conv-panel-backdrop">
        <div class="dialog conv-panel">
          <h3>好友设置</h3>
          <div class="section-title">好友信息</div>
          <div class="group-avatar-row">
            <img class="group-avatar-big" src="${esc(avatarUrl(conv))}" alt="" onerror="this.src='${DEFAULT_AVATAR}'">
            <div class="info">
              <div class="gp-name-view">${esc(conv.username)}</div>
              <div class="sub">@${esc(conv.userid || '')} · 编号 #${conv.id}</div>
            </div>
          </div>
          <div class="dialog-actions" style="justify-content:flex-start;">
            <button class="md-btn tonal" id="fp-postcard-btn">${icon('info', 18)} 查看明信片</button>
          </div>
          <div class="section-title">会话设置</div>
          ${convSwitchRow('置顶聊天', 'is_pinned', Number(conv.is_pinned) === 1, '该会话固定在消息列表最前')}
          ${convSwitchRow('免打扰', 'is_muted', Number(conv.is_muted) === 1, '不显示未读红点数字，仅灰色圆点提示')}
          ${convSwitchRow('拉黑', 'is_blocked', Number(conv.is_blocked) === 1, '拉黑后双方都无法发送新消息，会话从列表隐藏')}
          <div class="inline-error" id="cps-error"></div>
          ${Number((state.settings && state.settings['friends.allow_delete']) || 0) === 1 ? `
            <div class="section-title">危险操作</div>
            <div class="about-row">
              <span>删除好友：双向解除好友关系，双方列表同步移除；聊天记录保留（与拉黑互相独立）</span>
              <button class="md-btn text danger small" id="fd-delete-btn">${icon('delete', 16)} 删除好友</button>
            </div>
          ` : ''}
          <div class="dialog-actions">
            <span class="spacer" style="flex:1;"></span>
            <button class="md-btn text" id="cps-close">关闭</button>
          </div>
        </div>
      </div>
    `;
  }

  /** 群会话设置弹窗：上=群信息（群主可改名/头像/简介）+成员管理；下=置顶/免打扰/拉黑 */
  function groupSettingsModalHTML() {
    if (!state.groupInfo) {
      return `
        <div class="dialog-backdrop" id="conv-panel-backdrop">
          <div class="dialog conv-panel">
            <h3>群聊设置</h3>
            <div class="inline-error">群详情加载中，请稍候…</div>
            <div class="dialog-actions"><span class="spacer" style="flex:1;"></span>
              <button class="md-btn text" id="cps-close">关闭</button></div>
          </div>
        </div>
      `;
    }
    const g = state.groupInfo.group;
    const members = state.groupInfo.members || [];
    const myRole = state.groupInfo.role;             // owner | member
    const isOwner = myRole === 'owner';
    const friends = state.friends || [];
    const memberIds = members.map((x) => Number(x.id));
    const addable = friends.filter((u) => !memberIds.includes(Number(u.id)));
    const conv = selectedConv();
    const pinned = conv ? Number(conv.is_pinned) === 1 : false;
    const muted = conv ? Number(conv.is_muted) === 1 : false;

    return `
      <div class="dialog-backdrop" id="conv-panel-backdrop">
        <div class="dialog group-panel">
          <h3>群聊设置</h3>

          <div class="section-title">群信息${isOwner ? '（群主可修改）' : ''}</div>
          <div class="group-avatar-row">
            ${g.avatar
              ? `<img class="group-avatar-big" src="${esc(assetUrl(g.avatar))}" alt="" title="查看群明信片" data-postcard-group="${g.id}" style="cursor:pointer;">`
              : `<div class="group-avatar-big" title="查看群明信片" data-postcard-group="${g.id}" style="cursor:pointer;">${icon('group', 34)}</div>`}
            <div class="info">
              ${isOwner
                ? `<input id="gp-name" value="${esc(g.name)}" placeholder="群名称" maxlength="64">`
                : `<div class="gp-name-view">${esc(g.name)}</div>`}
              <div class="sub">${esc(members.length)} 名成员 · 群ID #${g.id} · 群主 ${esc(g.owner_name || '')}</div>
            </div>
            ${isOwner ? `
              <div class="gp-avatar-upload">
                <button class="md-btn tonal small" id="gp-avatar-btn">${icon('upload', 16)} 群头像</button>
                <input type="file" id="gp-avatar-file" accept=".jpg,.jpeg,.png,.gif,.webp,.svg,.ico" hidden>
              </div>
            ` : ''}
          </div>
          ${isOwner ? `
            <div class="form-field" style="margin-top:8px;">
              <label>群简介（明信片页展示）</label>
              <textarea id="gp-desc" rows="2" maxlength="300" placeholder="介绍一下这个群（最多 300 字）">${esc(g.description || '')}</textarea>
            </div>
          ` : `
            <div class="about-row"><span>群简介</span><span class="value">${g.description ? esc(g.description) : '暂无简介'}</span></div>
          `}

          <div class="section-title">群成员（${members.length}，点击头像查看明信片）</div>
          <div class="member-list">
            ${members.map((u) => `
              <div class="member-item" data-mid="${u.id}">
                <img src="${esc(avatarUrl(u))}" alt="" data-postcard-user="${u.id}" onerror="this.src='${DEFAULT_AVATAR}'">
                <span data-postcard-user="${u.id}">${esc(u.username)}<small>@${esc(u.userid)}</small></span>
                ${Number(u.id) === Number(g.owner_id)
                  ? `<span class="chip admin"><span style="display:inline-flex;vertical-align:-3px;">${icon('crown', 13)}</span> 群主</span>`
                  : (isOwner ? `<button class="md-btn text danger small" data-remove-member="${u.id}">移除</button>` : '')}
              </div>
            `).join('')}
          </div>

          ${isOwner ? `
            <div class="section-title">添加成员（从我的好友中选择）</div>
            <div class="member-pick-list small">
              ${addable.length === 0
                ? '<div style="padding:10px;color:var(--md-on-surface-variant);font-size:13px;text-align:center;">好友都已入群或暂无好友</div>'
                : addable.map((u) => `
                    <label class="member-pick-item" data-gp-uid="${u.id}">
                      <input type="checkbox">
                      <img src="${esc(avatarUrl(u))}" alt="">
                      <span>${esc(u.username)}<small>@${esc(u.userid)}</small></span>
                    </label>
                  `).join('')}
            </div>
            <div class="dialog-actions" style="justify-content:flex-start;">
              <button class="md-btn filled" id="gp-save" ${state.creatingGroup ? 'disabled' : ''}>保存修改</button>
              <button class="md-btn tonal" id="gp-add-submit" ${state.creatingGroup ? 'disabled' : ''}>添加所选成员</button>
            </div>
          ` : ''}

          <div class="section-title">会话设置</div>
          ${convSwitchRow('置顶聊天', 'is_pinned', pinned, '该群固定在消息列表最前')}
          ${convSwitchRow('免打扰', 'is_muted', muted, '不显示未读红点数字，仅灰色圆点提示')}
          ${convSwitchRow('拉黑（屏蔽该群消息）', 'is_blocked', Number((state.groupInfo.settings || {}).is_blocked) === 1, '屏蔽后收不到该群新消息，会话从列表隐藏')}

          <div class="inline-error" id="gp-error"></div>
          <div class="dialog-actions">
            <button class="md-btn tonal" id="gp-postcard-btn">${icon('info', 18)} 查看明信片</button>
            ${!isOwner ? `<button class="md-btn tonal" id="gp-leave">${icon('exit_to_app', 18)} 退出群聊</button>` : ''}
            ${isOwner ? `<button class="md-btn text danger" id="gp-dissolve">${icon('delete', 18)} 解散群聊</button>` : ''}
            <span class="spacer" style="flex:1;"></span>
            <button class="md-btn text" id="cps-close">关闭</button>
          </div>
        </div>
      </div>
    `;
  }

  /** 红点角标渲染：PC 侧栏 + 移动端底部导航（消息=未读数，通讯录=待处理邀请数） */
  function renderBadges() {
    renderBadgeCount(document.getElementById('rail-badge-chat'), state.badges.unread);
    renderBadgeCount(document.getElementById('rail-badge-contacts'), state.badges.requests);
    renderBadgeCount(document.getElementById('nav-badge-list'), state.badges.unread);
    renderBadgeCount(document.getElementById('nav-badge-contacts'), state.badges.requests);
  }

  /** 创建群聊 */
  async function submitCreateGroup() {
    if (state.creatingGroup) return;
    const name = state.createGroupForm.name.trim();
    const errEl = document.getElementById('cg-error');
    state.createGroupError = '';
    if (name.length < 2 || name.length > 64) {
      state.createGroupError = '群名称需在 2 - 64 字符之间';
      if (errEl) errEl.textContent = state.createGroupError;
      return;
    }
    state.creatingGroup = true;
    const btn = document.getElementById('cg-submit');
    if (btn) { btn.disabled = true; btn.textContent = '创建中…'; }
    try {
      const data = await api(R.groups, {
        method: 'POST',
        body: { name, member_ids: state.createGroupForm.selected },
      });
      state.createGroupOpen = false;
      state.createGroupForm = { name: '', selected: [] };
      await loadConversations();
      await openChat('group', data.group.id);
      toast('群聊「' + name + '」创建成功', 'success');
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
    } finally {
      state.creatingGroup = false;
      if (btn) { btn.disabled = false; btn.textContent = '创建群聊'; }
    }
  }

  /** 群设置：保存群名/群头像/群简介（仅群主） */
  async function saveGroupSettings() {
    if (!state.groupInfo) return;
    const nameEl = document.getElementById('gp-name');
    const descEl = document.getElementById('gp-desc');
    const errEl = document.getElementById('gp-error');
    const body = {};
    if (nameEl && nameEl.value.trim() !== '' && nameEl.value.trim() !== state.groupInfo.group.name) {
      body.name = nameEl.value.trim();
    }
    if (descEl && descEl.value.trim() !== (state.groupInfo.group.description || '')) {
      body.description = descEl.value.trim();
    }
    if (state.groupInfo._newAvatar !== undefined) {
      body.avatar = state.groupInfo._newAvatar;
    }
    if (Object.keys(body).length === 0) {
      if (errEl) errEl.textContent = '没有需要修改的内容';
      return;
    }
    const btn = document.getElementById('gp-save');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      await api(R.group(state.selectedId), { method: 'PUT', body });
      state.groupInfo._newAvatar = undefined;
      toast('群设置已保存', 'success');
      await loadConversations();
      await loadGroupDetail(state.selectedId);
      render();
      renderListArea();
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
      if (btn) { btn.disabled = false; btn.textContent = '保存修改'; }
    }
  }

  /** 群设置：添加所选成员（仅群主） */
  async function addGroupMembers() {
    if (!state.groupInfo) return;
    const errEl = document.getElementById('gp-error');
    const picked = Array.from(document.querySelectorAll('[data-gp-uid] input:checked'))
      .map((el) => Number(el.closest('[data-gp-uid]').dataset.gpUid));
    if (picked.length === 0) {
      if (errEl) errEl.textContent = '请先勾选要添加的好友';
      return;
    }
    const btn = document.getElementById('gp-add-submit');
    if (btn) { btn.disabled = true; btn.textContent = '添加中…'; }
    try {
      const data = await api(R.groupMembers(state.selectedId), {
        method: 'POST',
        body: { user_ids: picked },
      });
      toast(data.added > 0 ? '已添加 ' + data.added + ' 名成员' : '所选成员已在群内', 'success');
      await loadGroupDetail(state.selectedId);
      render();
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
      if (btn) { btn.disabled = false; btn.textContent = '添加所选成员'; }
    }
  }

  /** 群设置：移除成员（仅群主） */
  async function removeGroupMember(uid) {
    try {
      await api(R.groupMember(state.selectedId, uid), { method: 'DELETE' });
      toast('已移除该成员', 'success');
      await loadGroupDetail(state.selectedId);
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  /** 群设置：上传群头像（先传文件再 PUT 群头像字段） */
  async function uploadGroupAvatar(file) {
    const errEl = document.getElementById('gp-error');
    try {
      const data = await apiUpload(R.uploadBranding, file, { type: 'group' });
      await api(R.group(state.selectedId), { method: 'PUT', body: { avatar: data.url } });
      toast('群头像已更新', 'success');
      await loadConversations();
      await loadGroupDetail(state.selectedId);
      render();
      renderListArea();
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
    }
  }

  function dissolveCurrentGroup() {
    if (!state.groupInfo) return;
    const name = state.groupInfo.group.name;
    if (!confirm('确定解散群聊「' + name + '」？群内所有消息将被清除，不可恢复。')) return;
    api(R.group(state.selectedId), { method: 'DELETE' })
      .then(async () => {
        toast('群聊已解散', 'success');
        state.convPanelOpen = false;
        state.groupInfo = null;
        state.selectedId = 0;
        await loadConversations();
        render();
      })
      .catch((e) => toast(e.message, 'error'));
  }

  function leaveCurrentGroup() {
    const conv = selectedConv();
    if (!confirm('确定退出群聊「' + (conv ? conv.username : '') + '」？')) return;
    api(R.groupLeave(state.selectedId), { method: 'POST' })
      .then(async () => {
        toast('已退出群聊', 'success');
        state.convPanelOpen = false;
        state.groupInfo = null;
        state.selectedId = 0;
        await loadConversations();
        render();
      })
      .catch((e) => toast(e.message, 'error'));
  }

  /**
   * 打开统一会话设置弹窗（v1.3：右上角唯一设置按钮）。
   * 群聊：预加载群详情 + 好友列表（加人选择用）；同时拉取本人对该群的设置（拉黑态）。
   */
  async function openConvSettings() {
    state.convPanelOpen = true;
    if (state.selectedType === 'group') {
      if (!state.groupInfo) await loadGroupDetail(state.selectedId);
      try {
        state.groupInfo.settings = await api(R.groupMemberSettings, {
          query: { group_id: state.selectedId },
        });
      } catch (e) {
        if (state.groupInfo) state.groupInfo.settings = { is_pinned: 0, is_muted: 0, is_blocked: 0 };
      }
      if (!state.friends || state.friends.length === 0) {
        try { await loadFriends(); } catch (e) { /* 静默 */ }
      }
    }
    render();
  }

  /**
   * 会话设置开关切换（置顶 / 免打扰 / 拉黑，v1.3）。
   * 好友：friends/settings；群聊：groups/member_settings。成功后刷新会话列表
   * （重新排序/隐藏被拉黑会话）；拉黑后关闭弹窗并退出当前会话。
   */
  async function updateConvSetting(key, on) {
    const errEl = document.getElementById('cps-error') || document.getElementById('gp-error');
    try {
      if (state.selectedType === 'group') {
        const data = await api(R.groupMemberSettings, {
          method: 'POST',
          body: { group_id: state.selectedId, [key]: on ? 1 : 0 },
        });
        if (state.groupInfo) state.groupInfo.settings = data;
      } else {
        await api(R.friendSettings, {
          method: 'POST',
          body: { friend_id: state.selectedId, [key]: on ? 1 : 0 },
        });
      }
      const labels = { is_pinned: on ? '已置顶' : '已取消置顶', is_muted: on ? '已开启免打扰' : '已关闭免打扰', is_blocked: on ? '已拉黑' : '已解除拉黑' };
      toast(labels[key] || '会话设置已保存', 'success');
      await loadConversations();
      if (key === 'is_blocked' && on) {
        // 拉黑后会话从列表消失：关闭弹窗并退出会话
        state.convPanelOpen = false;
        state.selectedId = 0;
        render();
        return;
      }
      render();
      renderListArea();
    } catch (e) {
      if (errEl) errEl.textContent = e.message;
      // 失败回弹开关（重渲染当前弹窗）
      render();
    }
  }

  /**
   * 删除好友（v1.4）：双向解除，双方好友列表同步移除；单聊会话保留、消息不清。
   * 入口在好友设置弹窗（需后台 friends.allow_delete 开启）；二次确认防误触。
   */
  function deleteCurrentFriend() {
    const conv = selectedConv();
    if (!conv) return;
    const name = conv.username || ('用户 #' + conv.id);
    if (!confirm('确定删除好友「' + name + '」？\n\n· 双方好友列表将同步移除\n· 聊天记录保留，可手动逐条删除\n· 与拉黑互相独立，删除后仍可重新添加好友')) return;
    api(R.friendDelete(state.selectedId), { method: 'DELETE' })
      .then(async () => {
        toast('已删除好友', 'success');
        state.convPanelOpen = false;
        state.selectedId = 0;
        state.peer = null;
        await loadConversations();
        render();
      })
      .catch((e) => {
        const errEl = document.getElementById('cps-error');
        if (errEl) errEl.textContent = e.message;
        toast(e.message, 'error');
      });
  }

  /**
   * 修改密码对话框（v1.4）：验证旧密码 → 设置新密码 → 确认新密码。
   * 提供强度提示（长度 + 字符多样性），但不强制复杂规则；提交成功后强制重新登录。
   */
  function pwdStrength(pw) {
    if (!pw) return { score: -1, label: '', cls: '' };
    let s = 0;
    if (pw.length >= 8) s++;
    if (pw.length >= 12) s++;
    if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) s++;
    if (/\d/.test(pw)) s++;
    if (/[^A-Za-z0-9]/.test(pw)) s++;
    const map = [
      { label: '弱（建议加长到 8 位以上）', cls: 'weak' },
      { label: '一般（可混合大小写/数字/符号）', cls: 'mid' },
      { label: '较强', cls: 'good' },
      { label: '强', cls: 'good' },
    ];
    const idx = Math.min(Math.floor(s / 2), map.length - 1);
    return { score: s, label: map[idx].label, cls: map[idx].cls };
  }

  function pwdDialogHTML() {
    if (!state.pwdDialogOpen) return '';
    return `
      <div class="dialog-backdrop" id="pwd-backdrop">
        <div class="dialog" style="max-width:420px;">
          <h3>修改密码</h3>
          <div class="form-field">
            <label>旧密码</label>
            <input id="pwd-old" type="password" autocomplete="current-password" placeholder="输入当前密码">
          </div>
          <div class="form-field">
            <label>新密码</label>
            <input id="pwd-new" type="password" autocomplete="new-password" placeholder="6-64 位">
            <div class="pwd-strength" id="pwd-strength"></div>
          </div>
          <div class="form-field">
            <label>确认新密码</label>
            <input id="pwd-confirm" type="password" autocomplete="new-password" placeholder="再次输入新密码">
          </div>
          ${state.settings && state.settings['account.change_password_email_verify'] === '1' ? `
            <div class="form-field">
              <label>邮箱验证码</label>
              <div style="display:flex;gap:8px;">
                <input id="pwd-email-code" type="text" placeholder="6 位验证码" value="${esc(state.pwdEmailCode)}" style="flex:1;">
                <button class="md-btn tonal small" id="pwd-send-code" type="button" ${state.pwdCodeSent ? 'disabled' : ''}>${state.pwdCodeSent ? '已发送' : '获取验证码'}</button>
              </div>
            </div>
          ` : ''}
          <div class="inline-error" id="pwd-error">${esc(state.pwdError)}</div>
          <div class="dialog-actions">
            <button class="md-btn text" id="pwd-cancel">取消</button>
            <button class="md-btn filled" id="pwd-submit" ${state.pwdSubmitting ? 'disabled' : ''}>${state.pwdSubmitting ? '提交中…' : '确认修改'}</button>
          </div>
        </div>
      </div>
    `;
  }

  /** 改密邮箱验证是否开启（v1.5） */
  function pwdEmailVerifyOn() {
    return state.settings && state.settings['account.change_password_email_verify'] === '1';
  }

  /** 发送改密验证码（v1.5：邮箱验证开启时使用） */
  async function sendPwdEmailCode() {
    if (state.pwdCodeSent) return;
    try {
      const data = await api('account/password/email-code', { method: 'POST', body: {} });
      state.pwdCodeSent = true;
      toast('验证邮件已发送' + (data && data.email_masked ? '至 ' + data.email_masked : ''), 'success');
      render();
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  async function submitChangePassword() {
    if (state.pwdSubmitting) return;
    const oldEl = document.getElementById('pwd-old');
    const newEl = document.getElementById('pwd-new');
    const confirmEl = document.getElementById('pwd-confirm');
    const errEl = document.getElementById('pwd-error');
    state.pwdError = '';
    const oldPw = oldEl ? oldEl.value : '';
    const newPw = newEl ? newEl.value : '';
    const confirmPw = confirmEl ? confirmEl.value : '';
    if (!oldPw) { state.pwdError = '请输入旧密码'; if (errEl) errEl.textContent = state.pwdError; return; }
    if (newPw.length < 6 || newPw.length > 64) { state.pwdError = '新密码长度需在 6 - 64 位之间'; if (errEl) errEl.textContent = state.pwdError; return; }
    if (newPw !== confirmPw) { state.pwdError = '两次输入的新密码不一致'; if (errEl) errEl.textContent = state.pwdError; return; }
    if (newPw === oldPw) { state.pwdError = '新密码不能与旧密码相同'; if (errEl) errEl.textContent = state.pwdError; return; }
    // v1.5：改密邮箱验证开启时，先获取验证码（首次提交自动发码），再带码提交
    let emailCode = '';
    if (pwdEmailVerifyOn()) {
      const codeEl = document.getElementById('pwd-email-code');
      emailCode = codeEl ? codeEl.value.trim() : '';
      if (!emailCode) {
        if (!state.pwdCodeSent) {
          await sendPwdEmailCode();
          state.pwdError = '验证码已发送到你的邮箱，请查收后填入';
          if (errEl) errEl.textContent = state.pwdError;
          return;
        }
        state.pwdError = '请输入邮箱验证码';
        if (errEl) errEl.textContent = state.pwdError;
        return;
      }
    }
    state.pwdSubmitting = true;
    const btn = document.getElementById('pwd-submit');
    if (btn) { btn.disabled = true; btn.textContent = '提交中…'; }
    try {
      const body = { old_password: oldPw, new_password: newPw };
      if (pwdEmailVerifyOn() && emailCode) body.email_code = emailCode;
      const data = await api(R.accountPassword, { method: 'POST', body });
      toast(data && data.message ? data.message : '密码已修改，请重新登录', 'success');
      // 改密成功不保留登录状态：旧会话已失效，跳转登录页
      location.href = PAGE_URL.login;
    } catch (e) {
      state.pwdSubmitting = false;
      state.pwdError = e.message;
      if (btn) { btn.disabled = false; btn.textContent = '确认修改'; }
      if (errEl) errEl.textContent = e.message;
    }
  }

  function bindPwdDialogEvents() {
    const backdrop = document.getElementById('pwd-backdrop');
    if (!backdrop) return;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) { state.pwdDialogOpen = false; render(); }
    });
    const cancel = document.getElementById('pwd-cancel');
    if (cancel) cancel.onclick = () => { state.pwdDialogOpen = false; render(); };
    const submit = document.getElementById('pwd-submit');
    if (submit) submit.onclick = submitChangePassword;
    ['pwd-old', 'pwd-new', 'pwd-confirm'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') submitChangePassword();
      });
    });
    const newEl = document.getElementById('pwd-new');
    const meter = document.getElementById('pwd-strength');
    if (newEl && meter) {
      newEl.addEventListener('input', () => {
        const s = pwdStrength(newEl.value);
        meter.textContent = s.label;
        meter.className = 'pwd-strength ' + (s.cls || '');
      });
    }
    const sendCode = document.getElementById('pwd-send-code');
    if (sendCode) sendCode.onclick = sendPwdEmailCode;
    const codeInput = document.getElementById('pwd-email-code');
    if (codeInput) codeInput.addEventListener('input', () => { state.pwdEmailCode = codeInput.value; });
  }

  /* ================= @ 提及面板（v1.3，仅群聊） =================
   * 输入 @ 触发：弹出行内成员面板；继续输入按名字过滤；
   * ↑/↓ 导航、回车选中、Esc 关闭；鼠标点击也可选中。 */
  const mention = { open: false, items: [], active: 0, range: null };

  function detectMention(ta) {
    const pos = ta.selectionStart;
    const before = ta.value.slice(0, pos);
    const m = before.match(/@([^\s@]*)$/);
    if (!m) return null;
    return { fragment: m[1], start: pos - m[0].length, end: pos };
  }

  function closeMention() {
    mention.open = false;
    const p = document.getElementById('mention-panel');
    if (p) { p.classList.remove('open'); p.innerHTML = ''; }
  }

  function renderMentionPanel(ta) {
    const p = document.getElementById('mention-panel');
    if (!p) return;
    p.innerHTML = '';
    if (!mention.items.length) {
      p.innerHTML = '<div class="mention-empty">没有匹配的群成员</div>';
    } else {
      mention.items.forEach((m, idx) => {
        const item = document.createElement('div');
        item.className = 'mention-item' + (idx === mention.active ? ' active' : '');
        item.innerHTML = `
          <img src="${esc(avatarUrl(m))}" alt="" onerror="this.src='${DEFAULT_AVATAR}'">
          <span class="mn">${esc(m.username)}</span>
          <span class="mu">@${esc(m.userid)}</span>
        `;
        item.onclick = () => selectMention(ta, m);
        p.appendChild(item);
      });
    }
    p.classList.add('open');
    const activeEl = p.querySelector('.mention-item.active');
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }

  function openMentionPanel(ta) {
    const members = (state.groupInfo && state.groupInfo.members) || [];
    const range = detectMention(ta);
    if (!range) { closeMention(); return; }
    const frag = range.fragment.toLowerCase();
    mention.items = members.filter((m) =>
      Number(m.id) !== Number(state.me.id) && (
        !frag ||
        String(m.username || '').toLowerCase().includes(frag) ||
        String(m.userid || '').toLowerCase().includes(frag)
      )).slice(0, 12);
    mention.active = 0;
    mention.range = range;
    mention.open = true;
    renderMentionPanel(ta);
  }

  function selectMention(ta, member) {
    if (!mention.range) return;
    const { start, end } = mention.range;
    const insert = '@' + member.username + ' ';
    ta.value = ta.value.slice(0, start) + insert + ta.value.slice(end);
    const pos = start + insert.length;
    state.draft = ta.value;
    ta.focus();
    ta.selectionStart = ta.selectionEnd = pos;
    closeMention();
  }

  /** 键盘导航：返回 true 表示已处理（不再触发发送/换行） */
  function mentionKeydown(ta, e) {
    if (!mention.open) return false;
    if (e.key === 'ArrowUp') {
      mention.active = (mention.active - 1 + mention.items.length) % Math.max(mention.items.length, 1);
      renderMentionPanel(ta);
      return true;
    }
    if (e.key === 'ArrowDown') {
      mention.active = (mention.active + 1) % Math.max(mention.items.length, 1);
      renderMentionPanel(ta);
      return true;
    }
    if (e.key === 'Enter') {
      // 面板打开时回车不换行、不发送：有匹配则选中，无匹配仅关闭面板
      e.preventDefault();
      if (mention.items.length) {
        selectMention(ta, mention.items[mention.active]);
      } else {
        closeMention();
      }
      return true;
    }
    if (e.key === 'Escape') {
      closeMention();
      return true;
    }
    return false;
  }

  function renderPC() {
    const railHTML = `
      <div class="nav-rail">
        <img class="me" src="${esc(avatarUrl(state.me))}" alt="me" id="rail-me" title="我的明信片">
        <button class="rail-item ${state.mode === 'main' ? 'active' : ''}" id="rail-chat" title="聊天">
          <span class="indicator">${icon('chat')}</span>
          <span class="rail-badge" id="rail-badge-chat"></span>
        </button>
        <button class="rail-item" id="rail-contacts" title="通讯录">
          <span class="indicator">${icon('contacts')}</span>
          <span class="rail-badge" id="rail-badge-contacts"></span>
        </button>
        <div class="spacer"></div>
        <button class="rail-item ${state.mode === 'settings' ? 'active' : ''}" id="rail-settings" title="设置">
          <span class="indicator">${icon('settings')}</span>
        </button>
      </div>
    `;

    let listHTML, contentHTML;
    if (state.mode === 'settings') {
      listHTML = renderSettingsMenu();
      contentHTML = renderSettingsContent();
    } else {
      listHTML = renderMainList();
      contentHTML = renderChatContent();
    }

    app.innerHTML = `
      <div class="pc">${railHTML}<div class="list-col">${listHTML}</div><div class="content">${contentHTML}</div></div>
      ${createGroupDialogHTML()}
      ${convSettingsHTML()}
      ${pwdDialogHTML()}
    `;
    renderBadges();
    bindPCEvents();
  }

  function bindPCEvents() {
    document.getElementById('rail-chat').onclick = () => { state.mode = 'main'; render(); };
    document.getElementById('rail-contacts').onclick = () => { location.href = PAGE_URL.friends; };
    document.getElementById('rail-settings').onclick = () => {
      state.mode = state.mode === 'settings' ? 'main' : 'settings';
      if (state.mode === 'settings') state.settingsTab = 'account';
      render();
    };
    // 我的头像 → 我的明信片（编辑简介）
    const railMe = document.getElementById('rail-me');
    if (railMe) railMe.onclick = () => { Postcard.show('user', state.me.id); };

    // 会话列表
    bindConvListEvents();

    // 发起群聊
    const createGroupBtn = document.getElementById('create-group-btn');
    if (createGroupBtn) {
      createGroupBtn.onclick = async () => {
        state.createGroupOpen = true;
        state.createGroupError = '';
        render();
        await loadFriends();
        if (state.createGroupOpen) render();
      };
    }

    // 会话搜索（前端过滤，不重新渲染输入框，保持焦点）
    const convSearch = document.getElementById('conv-search');
    if (convSearch) {
      convSearch.addEventListener('input', debounce(() => {
        const kw = convSearch.value.toLowerCase();
        document.querySelectorAll('#conv-list .list-item').forEach((el) => {
          el.style.display = el.textContent.toLowerCase().includes(kw) ? '' : 'none';
        });
      }, 120));
    }

    // 去好友页按钮（空状态）
    ['go-friends-empty', 'go-friends-empty2'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.onclick = () => { location.href = PAGE_URL.friends; };
    });

    // 设置面板
    document.querySelectorAll('[data-settings-tab]').forEach((el) => {
      el.onclick = () => { state.settingsTab = el.dataset.settingsTab; render(); };
    });
    const closeBtn = document.getElementById('settings-close');
    if (closeBtn) closeBtn.onclick = () => { state.mode = 'main'; render(); };
    const adminEntry = document.getElementById('open-admin');
    if (adminEntry) adminEntry.onclick = () => { location.href = PAGE_URL.admin; };
    const myPostcardBtn = document.getElementById('my-postcard-btn');
    if (myPostcardBtn) myPostcardBtn.onclick = () => { Postcard.show('user', state.me.id); };

    // 外观：主题色与深色开关
    document.querySelectorAll('[data-color-dot]').forEach((el) => {
      el.onclick = () => {
        const c = el.dataset.colorDot;
        Theme.set({ color: c === 'green' ? null : c });
        render();
        toast('主题色已切换', 'success');
      };
    });
    const darkSwitch = document.getElementById('dark-switch');
    if (darkSwitch) {
      darkSwitch.onclick = () => {
        const dark = !Theme.get().dark;
        Theme.set({ dark });
        darkSwitch.classList.toggle('on', dark);
      };
    }

    // 退出登录
    const logoutBtn = document.getElementById('logout-btn');
    if (logoutBtn) logoutBtn.onclick = logout;

    // 修改密码（v1.4）
    const pwdOpen = document.getElementById('pwd-open-btn');
    if (pwdOpen) pwdOpen.onclick = () => {
      state.pwdDialogOpen = true;
      state.pwdError = '';
      render();
    };

    // 聊天区：发送 / 输入 / 统一设置按钮（v1.3：刷新与群设置已合并）
    const convSettingsBtn = document.getElementById('conv-settings-btn');
    if (convSettingsBtn) convSettingsBtn.onclick = openConvSettings;

    const sendBtn = document.getElementById('send-btn');
    if (sendBtn) sendBtn.onclick = sendMessage;

    const input = document.getElementById('msg-input');
    if (input) {
      input.addEventListener('input', () => {
        state.draft = input.value;
        autoGrow(input);
        // @ 提及：群聊中输入 @ 或继续输入过滤时实时刷新成员面板
        if (state.selectedType === 'group') {
          openMentionPanel(input);
        }
      });
      // Enter 发送，Shift+Enter 换行；@ 面板打开时优先处理导航/选中
      input.addEventListener('keydown', (e) => {
        if (mentionKeydown(input, e)) return;
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage();
        }
      });
      input.addEventListener('blur', () => {
        // 延迟关闭，避免点击面板选项时先失去焦点
        setTimeout(() => { if (mention.open) closeMention(); }, 180);
      });
    }

    // 气泡头像 / 群成员行 → 查看明信片（事件委托，消息区会被轮询重绘）
    bindPostcardDelegates(app);
    // 消息长按/右键菜单（引用 + 撤回/删除，v1.4，事件委托绑定一次）
    bindMsgMenuDelegates(app);
    // 附件交互（图片灯箱 / 文件下载 / 文本预览，v1.4）
    bindAttachmentDelegates(app);
    bindUploadEvents();

    bindDialogEvents();
  }

  /** 附件按钮事件（每次渲染重绑：file input 被重绘） */
  function bindUploadEvents() {
    const btn = document.getElementById('attach-btn');
    const file = document.getElementById('attach-file');
    if (btn && file) {
      btn.onclick = () => file.click();
      file.addEventListener('change', () => {
        if (file.files && file.files.length) {
          Array.from(file.files).forEach(startUpload);
          file.value = '';
        }
      });
    }
    renderUploadPanel();
  }

  /** 查看明信片的事件委托（根节点级，PC/移动端共用，重绘后无需重绑） */
  function bindPostcardDelegates(root) {
    if (!root || root._postcardBound) return;
    root._postcardBound = true;
    root.addEventListener('click', (e) => {
      const el = e.target.closest('[data-postcard-user]');
      if (el && el.dataset.postcardUser) {
        Postcard.show('user', Number(el.dataset.postcardUser));
        return;
      }
      const gp = e.target.closest('[data-postcard-group]');
      if (gp && gp.dataset.postcardGroup) {
        Postcard.show('group', Number(gp.dataset.postcardGroup));
      }
    });
  }

  /** 创建群聊 / 统一会话设置弹窗的事件绑定（PC 与移动端共用，渲染后调用） */
  function bindDialogEvents() {
    // ---- 发起群聊 ----
    const cgBackdrop = document.getElementById('create-group-backdrop');
    if (cgBackdrop) {
      cgBackdrop.addEventListener('click', (e) => {
        if (e.target === cgBackdrop) { state.createGroupOpen = false; render(); }
      });
      const nameEl = document.getElementById('cg-name');
      if (nameEl) nameEl.addEventListener('input', () => { state.createGroupForm.name = nameEl.value; });
      cgBackdrop.querySelectorAll('[data-cg-uid]').forEach((label) => {
        label.addEventListener('click', (e) => {
          e.preventDefault();
          const uid = Number(label.dataset.cgUid);
          const sel = state.createGroupForm.selected;
          const i = sel.indexOf(uid);
          if (i >= 0) sel.splice(i, 1); else sel.push(uid);
          label.classList.toggle('on', sel.includes(uid));
          const cb = label.querySelector('input');
          if (cb) cb.checked = sel.includes(uid);
        });
      });
      const cancel = document.getElementById('cg-cancel');
      if (cancel) cancel.onclick = () => { state.createGroupOpen = false; render(); };
      const submit = document.getElementById('cg-submit');
      if (submit) submit.onclick = submitCreateGroup;
    }

    // ---- 统一会话设置弹窗（好友 / 群通用） ----
    const cpBackdrop = document.getElementById('conv-panel-backdrop');
    if (cpBackdrop) {
      cpBackdrop.addEventListener('click', (e) => {
        if (e.target === cpBackdrop) { state.convPanelOpen = false; render(); }
      });
      const close = document.getElementById('cps-close');
      if (close) close.onclick = () => { state.convPanelOpen = false; render(); };

      // 置顶 / 免打扰 / 拉黑开关
      cpBackdrop.querySelectorAll('[data-cps-key]').forEach((sw) => {
        sw.onclick = () => updateConvSetting(sw.dataset.cpsKey, !sw.classList.contains('on'));
      });

      // 好友：查看明信片
      const fpPostcard = document.getElementById('fp-postcard-btn');
      if (fpPostcard) fpPostcard.onclick = () => {
        state.convPanelOpen = false;
        render();
        Postcard.show('user', state.selectedId);
      };

      // 好友：删除好友（v1.4，双向解除；入口在好友设置弹窗，需后台开启）
      const fdDelete = document.getElementById('fd-delete-btn');
      if (fdDelete) fdDelete.onclick = deleteCurrentFriend;

      // 群：查看群明信片（v1.3 补充缺失入口）
      const gpPostcard = document.getElementById('gp-postcard-btn');
      if (gpPostcard) gpPostcard.onclick = () => {
        const gid = state.selectedType === 'group' ? state.selectedId : 0;
        state.convPanelOpen = false;
        render();
        if (gid) Postcard.show('group', gid);
      };

      // 群：头像上传 / 保存 / 加人 / 移人 / 退出 / 解散
      const avatarBtn = document.getElementById('gp-avatar-btn');
      const avatarFile = document.getElementById('gp-avatar-file');
      if (avatarBtn && avatarFile) {
        avatarBtn.onclick = () => avatarFile.click();
        avatarFile.addEventListener('change', () => {
          if (avatarFile.files && avatarFile.files[0]) uploadGroupAvatar(avatarFile.files[0]);
        });
      }
      const save = document.getElementById('gp-save');
      if (save) save.onclick = saveGroupSettings;
      const addSubmit = document.getElementById('gp-add-submit');
      if (addSubmit) addSubmit.onclick = addGroupMembers;
      cpBackdrop.querySelectorAll('[data-remove-member]').forEach((btn) => {
        btn.onclick = () => removeGroupMember(Number(btn.dataset.removeMember));
      });
      const dissolve = document.getElementById('gp-dissolve');
      if (dissolve) dissolve.onclick = dissolveCurrentGroup;
      const leave = document.getElementById('gp-leave');
      if (leave) leave.onclick = leaveCurrentGroup;
    }

    // ---- 修改密码对话框（v1.4，PC/移动端共用） ----
    bindPwdDialogEvents();
  }

  function bindConvListEvents() {
    document.querySelectorAll('#conv-list [data-chat]').forEach((el) => {
      el.onclick = () => openChat(el.dataset.chatType || 'friend', Number(el.dataset.chat));
    });
  }

  /* ================= 渲染：移动端 ================= */

  function renderMobile() {
    if (state.mobileView === 'chat') {
      renderMobileChatDetail();
      return;
    }

    const titles = { list: boot.site || 'IM Chat', me: '我' };
    let content = '';

    if (state.mobileView === 'list') {
      content = `
        <div class="search-bar" style="padding:4px 16px 12px;">
          <div class="search-field">${icon('search')}<input id="m-conv-search" placeholder="搜索会话"></div>
        </div>
        <div class="scroll-area" id="m-conv-list">
          ${state.conversations.length === 0
            ? '<div style="padding:40px 16px;text-align:center;color:var(--md-on-surface-variant);font-size:14px;">还没有会话<br>先去通讯录添加好友吧</div>'
            : state.conversations.map((c) => `
                <div class="m-chat-item ${Number(c.is_blocked) === 1 ? 'blocked' : ''}" data-chat="${c.id}" data-chat-type="${c.type}">
                  <div class="avatar-wrap">
                    ${convAvatarHtml(c)}
                    ${convBadgeHtml(c)}
                  </div>
                  <div class="info">
                    <div class="row">
                      <span class="name">${Number(c.is_pinned) === 1 ? `<span class="pin-flag" title="已置顶">${icon('pin', 13)}</span>` : ''}${esc(c.username)}${Number(c.is_blocked) === 1 ? '<span class="blocked-flag">已拉黑</span>' : ''}</span>
                      <span class="time">${fmtTime(c.last_time)}</span>
                    </div>
                    <div class="msg">${c.type === 'group'
                      ? (c.last_content ? esc(c.last_content) : (c.member_count ? c.member_count + ' 人' : '开始聊天吧'))
                      : (c.last_content ? esc(c.last_content) : '开始聊天吧')}</div>
                  </div>
                </div>
              `).join('')}
          <div style="padding:12px 16px 24px;text-align:center;">
            <button class="md-btn tonal small" id="m-create-group">${icon('group_add', 18)} 发起群聊</button>
          </div>
        </div>
      `;
    } else {
      // 我
      const isAdmin = state.me.role === 'admin';
      content = `
        <div class="scroll-area">
          <div class="m-list-section" style="padding:0;">
            <div class="profile-header" id="m-me-card">
              <img class="avatar" src="${esc(avatarUrl(state.me))}" alt="me">
              <div class="info">
                <div class="name">${esc(state.me.username)}</div>
                <div class="id">@${esc(state.me.userid)} · #${state.me.id} · ${state.me.role === 'admin' ? '管理员' : '普通用户'}</div>
              </div>
              <span class="trailing">${icon('chevron')}</span>
            </div>
          </div>
          <div class="m-list-section">
            <div class="m-list-item" id="m-postcard">
              <span class="leading-icon">${icon('info')}</span>
              <span class="label">我的明信片（头像 / 名称 / 简介）</span>
              <span class="trailing">${icon('chevron')}</span>
            </div>
            <div class="m-list-item" id="m-dark-row">
              <span class="leading-icon">${icon('palette')}</span>
              <span class="label">深色模式</span>
              <span class="trailing"><span class="switch ${Theme.get().dark ? 'on' : ''}" id="m-dark-switch"></span></span>
            </div>
            ${isAdmin ? `
              <div class="m-list-item" id="m-admin">
                <span class="leading-icon">${icon('shield')}</span>
                <span class="label">管理后台</span>
                <span class="trailing">${icon('chevron')}</span>
              </div>
            ` : ''}
            <div class="m-list-item" id="m-logout">
              <span class="leading-icon">${icon('logout')}</span>
              <span class="label">退出登录</span>
              <span class="trailing">${icon('chevron')}</span>
            </div>
          </div>
        </div>
      `;
    }

    const tabDefs = [
      { key: 'list', icon: 'chat', label: '消息', badgeId: 'nav-badge-list' },
      { key: 'contacts', icon: 'contacts', label: '通讯录', badgeId: 'nav-badge-contacts' },
      { key: 'me', icon: 'me', label: '我', badgeId: null },
    ];
    const activeTab = state.mobileView === 'me' ? 'me' : 'list';

    app.innerHTML = `
      <div class="mobile">
        <div class="top-bar centered"><span class="title">${esc(titles[state.mobileView] || '')}</span></div>
        <div class="mobile-content">${content}</div>
        <div class="nav-bar">
          ${tabDefs.map((t) => `
            <button class="nav-bar-item ${activeTab === t.key ? 'active' : ''}" data-m-tab="${t.key}">
              <span class="icon-wrap">${icon(t.icon)}<span class="rail-badge nav-badge" id="${t.badgeId}"></span></span>
              <span class="label">${t.label}</span>
            </button>
          `).join('')}
        </div>
      </div>
      ${createGroupDialogHTML()}
      ${convSettingsHTML()}
      ${pwdDialogHTML()}
    `;
    renderBadges();

    // 底部导航：通讯录跳转好友页
    app.querySelectorAll('[data-m-tab]').forEach((el) => {
      el.onclick = () => {
        const k = el.dataset.mTab;
        if (k === 'contacts') { location.href = PAGE_URL.friends; return; }
        state.mobileView = k;
        render();
      };
    });

    if (state.mobileView === 'list') {
      app.querySelectorAll('#m-conv-list [data-chat]').forEach((el) => {
        el.onclick = () => openMobileChat(el.dataset.chatType || 'friend', Number(el.dataset.chat));
      });
      const mCreate = document.getElementById('m-create-group');
      if (mCreate) {
        mCreate.onclick = async () => {
          state.createGroupOpen = true;
          state.createGroupError = '';
          render();
          await loadFriends();
          if (state.createGroupOpen) render();
        };
      }
      const mSearch = document.getElementById('m-conv-search');
      if (mSearch) {
        mSearch.addEventListener('input', debounce(() => {
          const kw = mSearch.value.toLowerCase();
          app.querySelectorAll('#m-conv-list .m-chat-item').forEach((el) => {
            el.style.display = el.textContent.toLowerCase().includes(kw) ? '' : 'none';
          });
        }, 120));
      }
    } else {
      const meCard = document.getElementById('m-me-card');
      if (meCard) meCard.onclick = () => { Postcard.show('user', state.me.id); };
      const mPostcard = document.getElementById('m-postcard');
      if (mPostcard) mPostcard.onclick = () => { Postcard.show('user', state.me.id); };
      const adminBtn = document.getElementById('m-admin');
      if (adminBtn) adminBtn.onclick = () => { location.href = PAGE_URL.admin; };
      document.getElementById('m-logout').onclick = logout;
      const darkRow = document.getElementById('m-dark-row');
      if (darkRow) {
        darkRow.onclick = () => {
          const dark = !Theme.get().dark;
          Theme.set({ dark });
          const sw = document.getElementById('m-dark-switch');
          if (sw) sw.classList.toggle('on', dark);
        };
      }
    }
    bindDialogEvents();
  }

  /** 移动端打开会话 */
  async function openMobileChat(type, peerId) {
    const conv = state.conversations.find((c) => c.type === type && Number(c.id) === Number(peerId));
    if (!conv) { toast('未找到该会话', 'error'); return; }
    state.selectedId = Number(peerId);
    state.selectedType = type;
    state.peer = type === 'friend' ? conv : null;
    state.groupInfo = null;
    state.convPanelOpen = false;
    state.draft = '';
    resetChatLocalState();
    try {
      if (type === 'group') loadGroupDetail(state.selectedId);
      await loadMessages();
      state.mobileView = 'chat';
      render();
      markRead();
      scrollToBottom(false);
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  function renderMobileChatDetail() {
    const conv = selectedConv();
    const isGroup = state.selectedType === 'group';
    const memberCount = isGroup && state.groupInfo ? state.groupInfo.members.length : (conv && conv.member_count || '');
    app.innerHTML = `
      <div class="mobile">
        <div class="m-chat-detail">
          <div class="top-bar">
            <button class="back-btn" id="m-back">${icon('back')}</button>
            <span class="title" style="margin-left:52px;">${conv ? esc(conv.username) : ''}${isGroup && memberCount ? `<small class="header-sub">${esc(memberCount)} 人</small>` : ''}</span>
            <button class="action-btn" id="m-conv-settings" title="会话设置">
              ${icon('settings')}
            </button>
          </div>
          <div class="m-messages">${messagesHtml()}</div>
          <div class="input-area">
            <div class="mention-panel" id="mention-panel"></div>
            <div class="input-field">
              <textarea id="msg-input" rows="1" placeholder="输入消息，Enter 发送${isGroup ? '；@ 可选人' : ''}">${esc(state.draft)}</textarea>
            </div>
            ${attachBtnHtml()}
            <button class="icon-button" id="send-btn" title="发送">${icon('send')}</button>
          </div>
        </div>
      </div>
      ${convSettingsHTML()}
    `;
    renderBadges();

    document.getElementById('m-back').onclick = () => {
      state.mobileView = 'list';
      state.selectedId = 0;
      render();
    };
    document.getElementById('m-conv-settings').onclick = openConvSettings;
    const sendBtn = document.getElementById('send-btn');
    if (sendBtn) sendBtn.onclick = sendMessage;
    const input = document.getElementById('msg-input');
    if (input) {
      input.addEventListener('input', () => {
        state.draft = input.value;
        autoGrow(input);
        if (isGroup) openMentionPanel(input);
      });
      input.addEventListener('keydown', (e) => {
        if (mentionKeydown(input, e)) return;
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          sendMessage();
        }
      });
      input.addEventListener('blur', () => {
        setTimeout(() => { if (mention.open) closeMention(); }, 180);
      });
    }
    bindPostcardDelegates(app);
    bindMsgMenuDelegates(app);
    bindAttachmentDelegates(app);
    bindUploadEvents();
    bindDialogEvents();
  }

  function render() {
    if (state.isMobile) renderMobile();
    else renderPC();
    renderReplyBar();   // 引用条跨重绘恢复（v1.4）
  }

  /* ================= 启动 ================= */

  /** 解析深链参数：纯数字 = 好友单聊，group-N = 群聊 */
  function parseChatParam(raw) {
    const s = String(raw || '').trim();
    const gm = s.match(/^group-(\d+)$/i);
    if (gm) return { type: 'group', id: Number(gm[1]) };
    if (/^\d+$/.test(s) && Number(s) > 0) return { type: 'friend', id: Number(s) };
    return null;
  }

  async function init() {
    try {
      await loadMe();
    } catch (e) {
      // 401 未登录 / 403 被封禁 → 回登录页
      redirectToLogin(e.code === 40310);
      return;
    }
    try {
      await loadConversations();
    } catch (e) {
      toast(e.message, 'error');
    }
    await loadSettings();
    await loadFriends();
    await loadBadges();
    // 深链：/chat/{好友ID|group-群ID} 直接打开会话
    const deep = parseChatParam(boot.chat);
    if (deep) {
      await openChat(deep.type, deep.id);
      if (state.isMobile && state.selectedId) state.mobileView = 'chat';
    }
    render();
    // 异步同步：长连接实时推送 + 轮询兜底（v1.4）
    startRealtime();
    startPolling();

    // 窗口尺寸变化时切换 PC / 移动端布局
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
