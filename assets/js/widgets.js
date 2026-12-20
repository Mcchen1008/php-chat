/* ============================================================
 * IM Chat · 共享组件（v1.3）
 *
 * 内容：
 *   1. 明信片页面（用户 / 群聊通用）：头像、名称、简介 + 加好友/发消息
 *      —— 用户可在自己的明信片页编辑简介
 *   2. 红点角标渲染工具（导航栏小红点）
 * 依赖：core.js（api / API_ROUTES / esc / icon / avatarUrl / toast）
 * 引入顺序：core.js → widgets.js → 各页面 JS
 * ============================================================ */

/* ================= 1. 明信片 ================= */

const Postcard = {
  open: false,
  kind: 'user',      // user | group
  data: null,        // 接口返回（user|group + 关系字段）
  editing: false,    // 本人简介编辑态
  bioDraft: '',
  saving: false,
  error: '',

  /** 拉取并打开明信片：kind = 'user' | 'group' */
  async show(kind, id) {
    try {
      const data = kind === 'group'
        ? await api(API_ROUTES.groupPostcard, { query: { id } })
        : await api(API_ROUTES.userPostcard, { query: { id } });
      this.open = true;
      this.kind = kind;
      this.data = data;
      this.editing = false;
      this.error = '';
      this.render();
    } catch (e) {
      toast(e.message, 'error');
    }
  },

  close() {
    this.open = false;
    this.data = null;
    this.render();
  },

  /** 进入/退出本人简介编辑态 */
  toggleEdit() {
    if (!this.data || !this.data.user) return;
    this.editing = !this.editing;
    this.bioDraft = this.data.user.bio || '';
    this.error = '';
    this.render();
  },

  /** 保存本人简介（users/profile PUT） */
  async saveBio() {
    if (this.saving) return;
    this.saving = true;
    this.render();
    try {
      const data = await api(API_ROUTES.userProfile, {
        method: 'PUT',
        body: { bio: this.bioDraft },
      });
      if (this.data && this.data.user) this.data.user.bio = data.user.bio;
      this.editing = false;
      this.saving = false;
      this.render();
      toast('简介已保存', 'success');
      if (typeof Postcard.onSaved === 'function') Postcard.onSaved(data.user);
    } catch (e) {
      this.saving = false;
      this.error = e.message;
      this.render();
    }
  },

  /** 明信片下方加好友（发送好友邀请） */
  async addFriend(userId) {
    if (this.sending) return;
    this.sending = true;
    this.render();
    try {
      await api(API_ROUTES.friendRequest, { method: 'POST', body: { to_user_id: userId } });
      this.sending = false;
      if (this.data) this.data.request_outgoing = 1;
      this.render();
      toast('好友邀请已发送', 'success');
      if (typeof Postcard.onAction === 'function') Postcard.onAction('friend-request', userId);
    } catch (e) {
      this.sending = false;
      this.render();
      toast(e.message, 'error');
    }
  },

  /** 接受对方邀请（明信片显示“TA 已向你发送邀请”时；传邀请请求ID） */
  async acceptIncoming(requestId) {
    try {
      await api(API_ROUTES.friendAccept(requestId), { method: 'POST' });
      if (this.data) { this.data.request_incoming = 0; this.data.is_friend = 1; }
      this.render();
      toast('已添加好友', 'success');
      if (typeof Postcard.onAction === 'function') {
        const uid = this.data && this.data.user ? this.data.user.id : 0;
        Postcard.onAction('friend-accept', uid);
      }
    } catch (e) {
      toast(e.message, 'error');
    }
  },

  html() {
    if (!this.open || !this.data) return '';
    if (this.kind === 'group') return this._groupHtml();
    return this._userHtml();
  },

  _userHtml() {
    const u = this.data.user;
    const bioHtml = this.editing
      ? `<textarea id="postcard-bio" rows="4" maxlength="300" placeholder="介绍一下自己（最多 300 字）">${esc(this.bioDraft)}</textarea>
         <div class="inline-error">${esc(this.error)}</div>`
      : `<div class="postcard-bio">${u.bio ? esc(u.bio) : '<span class="postcard-bio-empty">这个人很神秘，什么都没有留下</span>'}</div>`;

    // 底部操作区：本人=编辑简介；好友=发消息；非好友=加好友 / 接受邀请
    let actions = '';
    if (Number(this.data.is_self) === 1) {
      actions = `<button class="md-btn tonal" id="postcard-edit-btn">${icon('edit', 18)} ${this.editing ? '取消编辑' : '编辑简介'}</button>`;
      if (this.editing) {
        actions += `<button class="md-btn filled" id="postcard-save-btn" ${this.saving ? 'disabled' : ''}>${this.saving ? '保存中…' : '保存简介'}</button>`;
      }
    } else if (Number(this.data.is_friend) === 1) {
      actions = `<span class="chip user">已是好友</span>
                 <button class="md-btn filled" id="postcard-msg-btn">${icon('chat', 18)} 发消息</button>`;
    } else if (Number(this.data.request_incoming) === 1) {
      actions = `<button class="md-btn filled" id="postcard-accept-btn">${icon('person_add', 18)} 接受对方的邀请</button>`;
    } else if (Number(this.data.request_outgoing) === 1) {
      actions = `<button class="md-btn tonal" disabled>${icon('check', 18)} 邀请已发送，等待对方处理</button>`;
    } else {
      actions = `<button class="md-btn filled" id="postcard-add-btn" ${this.sending ? 'disabled' : ''}>${icon('person_add', 18)} ${this.sending ? '发送中…' : '加好友'}</button>`;
    }

    return this._frame(`
      <div class="postcard-hero user">
        <img class="postcard-avatar" src="${esc(avatarUrl(u))}" alt="" onerror="this.src='${DEFAULT_AVATAR}'">
        <div class="postcard-name">${esc(u.username)}</div>
        <div class="postcard-sub">@${esc(u.userid)} · 编号 #${u.id}</div>
      </div>
      <div class="postcard-body">
        <div class="section-title">简介</div>
        ${bioHtml}
        <div class="about-row"><span>注册时间</span><span class="value">${esc(u.created_at)}</span></div>
      </div>
      <div class="postcard-actions">${actions}</div>
    `);
  },

  _groupHtml() {
    const g = this.data.group;
    return this._frame(`
      <div class="postcard-hero group">
        ${g.avatar
          ? `<img class="postcard-avatar" src="${esc(assetUrl(g.avatar))}" alt="">`
          : `<div class="postcard-avatar group-avatar">${icon('group', 44)}</div>`}
        <div class="postcard-name">${esc(g.name)}</div>
        <div class="postcard-sub">群ID #${g.id} · 群主 ${esc(g.owner_name || '')} · ${Number(g.member_count || 0)} 名成员</div>
      </div>
      <div class="postcard-body">
        <div class="section-title">群简介</div>
        <div class="postcard-bio">${g.description ? esc(g.description) : '<span class="postcard-bio-empty">这个群还没有简介</span>'}</div>
        <div class="about-row"><span>创建时间</span><span class="value">${esc(g.created_at)}</span></div>
      </div>
      <div class="postcard-actions">
        ${Number(g.is_member) === 1
          ? `<button class="md-btn filled" id="postcard-gmsg-btn">${icon('chat', 18)} 进入群聊</button>`
          : '<span class="chip user">仅群成员可在群内聊天</span>'}
      </div>
    `);
  },

  /** 统一外壳（沿用旧版对话框风格） */
  _frame(inner) {
    return `
      <div class="dialog-backdrop" id="postcard-backdrop">
        <div class="dialog postcard">
          <div class="postcard-close" id="postcard-close" title="关闭">${icon('close', 20)}</div>
          ${inner}
        </div>
      </div>
    `;
  },

  /** 渲染 + 事件绑定（幂等：未打开时清除既有节点） */
  render() {
    const old = document.getElementById('postcard-backdrop');
    if (old) old.remove();
    if (!this.open) return;
    const root = document.getElementById('toast-root') ? document.body : document.body;
    root.insertAdjacentHTML('beforeend', this.html());
    this.bind();
  },

  bind() {
    const backdrop = document.getElementById('postcard-backdrop');
    if (!backdrop) return;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.close();
    });
    const closeBtn = document.getElementById('postcard-close');
    if (closeBtn) closeBtn.onclick = () => this.close();

    const editBtn = document.getElementById('postcard-edit-btn');
    if (editBtn) editBtn.onclick = () => this.toggleEdit();
    const saveBtn = document.getElementById('postcard-save-btn');
    if (saveBtn) {
      saveBtn.onclick = () => {
        const ta = document.getElementById('postcard-bio');
        this.bioDraft = ta ? ta.value : '';
        this.saveBio();
      };
    }
    const addBtn = document.getElementById('postcard-add-btn');
    if (addBtn) addBtn.onclick = () => this.addFriend(this.data.user.id);
    const acceptBtn = document.getElementById('postcard-accept-btn');
    if (acceptBtn) acceptBtn.onclick = () => this.acceptIncoming(this.data.request_incoming_id);
    const msgBtn = document.getElementById('postcard-msg-btn');
    if (msgBtn) {
      msgBtn.onclick = () => {
        const uid = this.data.user.id;
        this.close();
        location.href = PAGE_URL.chat(uid);   // 直接打开与该好友的会话
      };
    }
    const gmsgBtn = document.getElementById('postcard-gmsg-btn');
    if (gmsgBtn) {
      gmsgBtn.onclick = () => {
        const gid = 'group-' + this.data.group.id;
        this.close();
        location.href = PAGE_URL.chat(gid);
      };
    }
  },
};

/* ================= 2. 红点角标工具 ================= */

/** 将角标写入指定元素：count>0 显示数字（99+ 封顶），否则隐藏 */
function renderBadgeCount(el, count) {
  if (!el) return;
  const n = Number(count) || 0;
  if (n > 0) {
    el.textContent = n > 99 ? '99+' : String(n);
    el.style.display = '';
  } else {
    el.style.display = 'none';
    el.textContent = '';
  }
}
