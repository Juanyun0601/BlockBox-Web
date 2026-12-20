/**
 * 免登录客服：没登录时聊天页只留和「方块盒子官方客服」的对话，访客用本机保存的
 * 随机口令直接聊（/api/support/guest/*）；好友、群聊、图片和文件仍然要登录才能用。
 * 客服回复由管理后台「客服消息」发出，这里每 4 秒轮询一次。
 */
async function bootGuestFriends() {
  const sideBody = document.getElementById('friendSideBody');
  const searchInput = document.getElementById('friendsSearch');
  const menuWrap = document.getElementById('friendsMenuWrap');
  const chatMain = document.getElementById('chatMain');
  const chatEmpty = document.getElementById('chatEmpty');
  const chatHead = document.getElementById('chatHead');
  const chatMsgs = document.getElementById('chatMsgs');
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');
  const chatSend = document.getElementById('chatSend');
  const chatMore = document.getElementById('chatMore');
  if (!sideBody || !chatMain || !chatForm || !chatInput || !chatMsgs) return;

  const TOKEN_KEY = 'bbf-guest-support-token';
  const esc = BB.esc;
  let support = {
    id: 0,
    username: 'blockbox_support',
    display_name: '方块盒子官方客服',
    avatar: '',
    official: true,
  };
  const messages = [];
  let lastId = 0;
  let hasMore = false;
  let loaded = false;
  let pollBusy = false;
  let sending = false;
  let loadingOlder = false;

  // 好友 / 群聊 / 图片 / 表情这些都要登录，免登录模式里先收起来
  if (searchInput) searchInput.hidden = true;
  if (menuWrap) menuWrap.hidden = true;
  if (chatEmpty) chatEmpty.hidden = true;
  chatMain.hidden = false;
  if (chatMore) chatMore.hidden = true;
  for (const id of ['chatEmoji', 'chatImage', 'chatReply', 'chatSys', 'chatFileInput', 'emojiPanel']) {
    const el = document.getElementById(id);
    if (el) el.hidden = true;
  }

  function readToken() {
    try {
      return localStorage.getItem(TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  function writeToken(token) {
    try {
      if (token) localStorage.setItem(TOKEN_KEY, token);
      else localStorage.removeItem(TOKEN_KEY);
    } catch {
      /* 浏览器不让写本地存储时，这一次打开页面仍然能继续聊 */
    }
  }

  function hhmm(seconds) {
    const date = new Date(Number(seconds || 0) * 1000);
    const pad = (value) => String(value).padStart(2, '0');
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const today = new Date();
    if (date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
      return time;
    }
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
  }

  function renderHead() {
    chatHead.innerHTML = `
      ${BB.avatar(support, 'avatar-sm')}
      <div>
        <div class="chat-head-name">${esc(support.display_name || '方块盒子官方客服')} <span class="fr-official">官方</span></div>
        <div class="chat-head-status">免登录也能直接提问</div>
      </div>`;
  }

  function renderSide() {
    const last = messages.length ? messages[messages.length - 1] : null;
    const preview = !last
      ? '免登录也能直接提问'
      : `${last.mine ? '我：' : ''}${last.body || ''}`;
    sideBody.innerHTML = `
      <div class="fr-row active" title="官方客服">
        ${BB.avatar(support, 'avatar-sm')}
        <div class="fr-main">
          <div class="fr-top">
            <span class="fr-name">${esc(support.display_name || '方块盒子官方客服')}</span>
            <span class="fr-official">官方</span>
          </div>
          <div class="fr-preview">${esc(preview)}</div>
        </div>
      </div>
      <div class="empty" style="padding: 18px 14px; line-height: 1.7">
        登录后可以查看好友和群聊，也能互发图片和文件。
        <div style="margin-top: 10px">
          <a class="btn btn-primary btn-sm" href="${BB.loginLink('/friends.html')}">去登录</a>
        </div>
      </div>`;
  }

  function messageHtml(msg) {
    const mine = !!msg.mine;
    const time = `<span class="msg-time">${esc(hhmm(msg.created_at))}${mine && msg.read_at ? ' · 已读' : ''}</span>`;
    const body = `<div class="msg-text">${esc(msg.body || '')}</div>`;
    if (mine) {
      return `<div class="msg-row mine" data-mid="${Number(msg.id)}"><div class="msg-body">${body}${time}</div></div>`;
    }
    return `<div class="msg-row theirs" data-mid="${Number(msg.id)}">${BB.avatar(support, 'avatar-xs')}<div class="msg-body">${body}${time}</div></div>`;
  }

  /** 只换消息区的内容（不动滚动条），滚动位置由调用方决定 */
  function paintMessages() {
    chatMsgs.innerHTML = messages.length
      ? messages.map(messageHtml).join('')
      : '<div class="empty">还没有消息，打个招呼吧</div>';
  }

  function renderMessages(forceBottom = false) {
    const stick = forceBottom ||
      (chatMsgs.scrollHeight - chatMsgs.scrollTop - chatMsgs.clientHeight < 80);
    paintMessages();
    if (stick) chatMsgs.scrollTop = chatMsgs.scrollHeight;
  }

  function mergeMessages(list) {
    let added = false;
    for (const msg of list || []) {
      if (!msg || !msg.id || messages.some((item) => item.id === msg.id)) continue;
      messages.push(msg);
      if (msg.id > lastId) lastId = msg.id;
      added = true;
    }
    if (added) messages.sort((a, b) => a.id - b.id);
    return added;
  }

  let sessionPromise = null;
  async function openSession() {
    // 首次加载的轮询和刚发出去的消息可能同时来：共用同一次「开会话」，别各开一段
    if (sessionPromise) return sessionPromise;
    sessionPromise = (async () => {
      const token = readToken();
      const data = await BB.api('/api/support/guest/session', {
        method: 'POST',
        body: token ? { token } : {},
      });
      if (data && data.token) writeToken(data.token);
      if (data && data.support) support = { ...support, ...data.support };
      return data;
    })();
    try {
      return await sessionPromise;
    } finally {
      sessionPromise = null;
    }
  }

  /** 免登录客服请求：口令失效（比如服务端数据清过）就重开一段会话再试一次 */
  async function guestApi(path, payload, retry = true) {
    if (!readToken()) await openSession();
    try {
      const data = await BB.api(path, {
        method: 'POST',
        body: { ...payload, token: readToken() },
      });
      if (data && data.support) support = { ...support, ...data.support };
      return data;
    } catch (error) {
      if (retry && error && (error.code === 'guest_session_invalid' || error.status === 401)) {
        writeToken('');
        await openSession();
        return guestApi(path, payload, false);
      }
      throw error;
    }
  }

  async function poll() {
    if (document.hidden || pollBusy) return;
    pollBusy = true;
    const initial = !loaded;
    try {
      const data = await guestApi('/api/support/guest/poll', { after_id: lastId });
      mergeMessages(data.messages);
      if (initial) {
        loaded = true;
        hasMore = !!data.has_more;
        if (chatMore) chatMore.hidden = !hasMore;
        renderMessages(true);
      } else if (data.messages && data.messages.length) {
        renderMessages(false);
      }
      renderHead();
      renderSide();
    } catch (error) {
      if (error && error.code === 'human_required') return;
      if (!loaded) {
        chatMsgs.innerHTML =
          `<div class="empty">连接客服失败：${esc(error && error.message ? error.message : '稍后再试')}<br>稍后会自动重试</div>`;
      }
    } finally {
      pollBusy = false;
    }
  }

  async function send() {
    const content = chatInput.value.trim();
    if (!content || sending) return;
    sending = true;
    chatSend.disabled = true;
    try {
      const data = await guestApi('/api/support/guest/messages', { body: content });
      chatInput.value = '';
      if (data && data.message) {
        mergeMessages([data.message]);
        loaded = true;
        renderMessages(true);
        renderSide();
      }
      chatInput.focus();
    } catch (error) {
      if (error && error.code === 'human_required') return;
      BB.toast(error.message || '发送失败，稍后再试', 'error');
    } finally {
      sending = false;
      chatSend.disabled = false;
    }
  }

  async function loadOlder() {
    if (loadingOlder || !messages.length) return;
    loadingOlder = true;
    const beforeId = messages[0].id;
    const prevHeight = chatMsgs.scrollHeight;
    const prevTop = chatMsgs.scrollTop;
    try {
      const data = await guestApi('/api/support/guest/poll', { before_id: beforeId });
      if (mergeMessages(data.messages)) {
        hasMore = !!data.has_more;
        paintMessages();
        // 把视口停在刚才看的那条消息上，别一加载更早的消息就跳回顶上
        chatMsgs.scrollTop = chatMsgs.scrollHeight - prevHeight + prevTop;
      } else {
        hasMore = false;
      }
      if (chatMore) chatMore.hidden = !hasMore;
    } catch (error) {
      if (!(error && error.code === 'human_required')) {
        BB.toast(error.message || '加载更早的消息失败', 'error');
      }
    } finally {
      loadingOlder = false;
    }
  }

  renderHead();
  renderSide();
  chatMsgs.innerHTML = '<div class="empty">正在连接客服…</div>';
  chatInput.placeholder = '输入消息，Enter 发送，Shift+Enter 换行';
  chatInput.maxLength = 1000;

  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    send();
  });
  chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  });
  const moreButton = document.getElementById('chatMoreBtn');
  if (moreButton) moreButton.addEventListener('click', loadOlder);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) poll();
  });
  setInterval(poll, 4000);
  poll();
}

/**
 * 聊天页（好友与私信）：
 * 左栏只放「聊天」标题 + 菜单按钮 + 搜索框 + 会话列表（好友和群聊合并按时间排）；
 * 菜单里有创建群聊、添加好友、刷新；有好友申请时左栏顶部出现「系统通知」，
 * 右侧面板里直接同意 / 拒绝，不用再切换页签。
 * 未登录时只保留「方块盒子官方客服」的免登录对话；每 4 秒轮询一次新消息。
 * 登录后每 4 秒轮询一次 /api/messages/poll，刷新角标、会话列表和当前会话的新消息。
 */
BB.boot(async () => {
  const layout = document.getElementById('friendsLayout');
  const sideBody = document.getElementById('friendSideBody');
  const searchInput = document.getElementById('friendsSearch');
  const menuWrap = document.getElementById('friendsMenuWrap');
  const menuBtn = document.getElementById('friendsMenuBtn');
  const menu = document.getElementById('friendsMenu');
  const chatSys = document.getElementById('chatSys');
  const chatSysList = document.getElementById('chatSysList');
  const chatSysStatus = document.getElementById('chatSysStatus');
  const readAllBtn = document.getElementById('chatSysReadAll');

  if (!BB.state.me) {
    // 没登录也能直接找官方客服；好友 / 群聊仍然要登录
    await bootGuestFriends();
    return;
  }

  // ------------------------------------------------------------ 状态

  let data = { friends: [], incoming: [], outgoing: [], groups: [], total_unread: 0 };
  let peer = null;            // 当前私聊的好友
  let group = null;           // 当前打开的群聊（和 peer 同时只会有一个）
  let activeKind = 'friend';  // 聊天面板现在是私聊（friend）还是群聊（group）
  let sysOpen = false;        // 右侧面板现在是不是「系统通知」（好友申请）
  let keyword = '';           // 左栏搜索框里的关键字
  const msgs = new Map();     // 当前会话的消息 id -> msg
  let lastId = 0;             // 已拿到的最大消息 id
  let hasMore = false;
  let sending = false;
  let pollBusy = false;
  let imageUploading = false;
  let replyTarget = null;     // 正在引用的消息（null = 没有）
  let searchResults = [];     // 「添加好友」弹窗的搜索结果

  const esc = BB.esc;
  const EMOJIS = ['😀','😁','😂','🤣','😊','😍','😘','😜','🤔','😎','😴','😭','🥺','😡','🤯','🙄',
    '👋','👍','👎','👌','🙏','💪','🤝','✌️','🎉','🔥','❤️','💔','🌹','⭐','🌙','☀️',
    '🎮','⛏️','🏠','🐷','🐮','🐶','🐱','🐭','🍕','🍔','🍺','☕','🎁','💰','⚡','💎'];
  const chatMain = document.getElementById('chatMain');
  const chatEmpty = document.getElementById('chatEmpty');
  const chatHead = document.getElementById('chatHead');
  const chatMsgs = document.getElementById('chatMsgs');
  const chatForm = document.getElementById('chatForm');
  const chatInput = document.getElementById('chatInput');
  const chatSend = document.getElementById('chatSend');
  const chatMore = document.getElementById('chatMore');

  // ------------------------------------------------------------ 小工具

  function hhmm(seconds) {
    const date = new Date(seconds * 1000);
    const pad = (value) => String(value).padStart(2, '0');
    const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
    const today = new Date();
    if (date.getFullYear() === today.getFullYear() && date.getMonth() === today.getMonth() && date.getDate() === today.getDate()) {
      return time;
    }
    return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
  }

  function sizeText(bytes) {
    const n = Number(bytes || 0);
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }

  /** 顶栏「好友」角标 = 未读私信 + 待处理申请 + 群聊未读 */
  function syncBadge() {
    BB.state.friendUnread = Number(data.total_unread || 0) + data.incoming.length + groupUnreadTotal();
    BB.syncFriendNav();
  }

  function friendById(id) {
    return data.friends.find((item) => item.id === id) || null;
  }

  function groupById(id) {
    return data.groups.find((item) => item.id === id) || null;
  }

  function groupUnreadTotal() {
    return data.groups.reduce((sum, item) => sum + Number(item.unread || 0), 0);
  }

  /** 官方全用户群始终排最前面，其余群按最后一条消息时间倒序 */
  function sortedGroups() {
    return [...data.groups].sort((a, b) => {
      if (!!b.official !== !!a.official) return b.official ? 1 : -1;
      const at = a.last_message ? a.last_message.created_at : 0;
      const bt = b.last_message ? b.last_message.created_at : 0;
      return bt - at;
    });
  }

  /** 会话列表 / 引用条里的消息摘要 */
  function messagePreview(msg) {
    if (!msg) return '';
    if (msg.kind === 'withdrawn') return '撤回了一条消息';
    if (msg.kind === 'image') return '[图片]';
    if (msg.kind === 'file') return '[文件]';
    return msg.body || '';
  }

  /** 这条消息的发送者昵称（群聊里别人的消息用它） */
  function senderNameOf(msg) {
    if (msg.mine) return '我';
    if (msg.sender) return msg.sender.display_name || msg.sender.username || '群成员';
    return peer ? peer.display_name : '';
  }

  /** 引用条里被回复人的昵称 */
  function replyNameOf(msg) {
    if (msg.reply_mine) return '我';
    if (activeKind === 'group') {
      const target = msgs.get(Number(msg.reply_to));
      if (target) return senderNameOf(target);
      return '群成员';
    }
    return peer ? peer.display_name : '';
  }

  function setMessageReply(msg) {
    replyTarget = msg;
    const text = `回复 ${senderNameOf(msg)}：${messagePreview(msg)}`;
    document.getElementById('chatReplyText').textContent = text;
    document.getElementById('chatReplyText').title = text;
    document.getElementById('chatReply').hidden = false;
    chatInput.focus();
  }

  function clearReply() {
    replyTarget = null;
    document.getElementById('chatReply').hidden = true;
  }

  function toggleEmojiPanel() {
    const panel = document.getElementById('emojiPanel');
    if (!panel.dataset.built) {
      panel.innerHTML = EMOJIS.map((e) => `<button type="button" data-emoji="${e}">${e}</button>`).join('');
      panel.dataset.built = '1';
    }
    panel.hidden = !panel.hidden;
  }

  /** 当前打开的是哪一个会话（私聊 / 群聊），没打开就返回 null */
  function activeConv() {
    if (activeKind === 'group') return group;
    return peer;
  }

  async function withdrawMessage(id) {
    if (!window.confirm('确定撤回这条消息吗？')) return;
    try {
      if (activeKind === 'group' && group) {
        await BB.api(`/api/group-messages/${id}`, { method: 'DELETE' });
      } else {
        await BB.api(`/api/messages/${id}`, { method: 'DELETE' });
      }
    } catch (error) {
      BB.toast(error.message || '撤回失败', 'error');
    }
    reopenActive();
  }

  /** 提取（下载）一条会话文件：服务端校验资格并扣本周流量 */
  async function extractFile(msg) {
    if (!msg) return;
    const path = activeKind === 'group'
      ? `/api/groups/files/${msg.id}/extract`
      : `/api/messages/file/${msg.id}/extract`;
    try {
      const res = await BB.api(path, { method: 'POST' });
      const href = res.dl_url || res.url;
      const link = document.createElement('a');
      link.href = href;
      link.download = res.name || msg.file_name || '';
      link.rel = 'noopener';
      document.body.appendChild(link);
      link.click();
      link.remove();
      BB.toast(`开始下载，本周还剩 ${sizeText(res.remaining)} 流量`, 'ok');
    } catch (error) {
      BB.toast(error.message || '提取失败', 'error');
    }
  }

  async function sendImageFile(file) {
    if (!activeConv() || imageUploading) return;
    if (file.size > 4 * 1024 * 1024) {
      BB.toast('图片超过 4 MB，先压缩一下吧', 'error');
      return;
    }
    imageUploading = true;
    BB.toast('正在上传图片…');
    try {
      const uploaded = await BB.uploadImage(file);
      const path = activeKind === 'group'
        ? `/api/groups/${group.id}/messages`
        : `/api/messages/${peer.id}`;
      const payload = { kind: 'image', image: uploaded };
      if (replyTarget) payload.reply_to = replyTarget.id;
      const res = await BB.api(path, { method: 'POST', body: payload });
      appendMessages([res.message]);
      scrollBottom(true);
      clearReply();
    } catch (error) {
      BB.toast(error.message || '发送失败，请稍后再试', 'error');
    } finally {
      imageUploading = false;
    }
  }

  async function reload() {
    data = await BB.api('/api/friends');
    if (!Array.isArray(data.groups)) data.groups = [];
    if (typeof data.unread_notifications === 'number') notifyUnread = data.unread_notifications;
    syncBadge();
  }

  // ------------------------------------------------------------ 左栏列表

  function friendRow(f) {
    const unread = f.unread ? `<span class="fr-badge">${f.unread > 99 ? '99+' : f.unread}</span>` : '';
    const time = f.last_message ? `<span class="fr-time">${esc(hhmm(f.last_message.created_at))}</span>` : '';
    const lastText = f.last_message ? messagePreview(f.last_message) : '';
    const preview = f.last_message
      ? esc(`${f.last_message.mine && f.last_message.kind !== 'withdrawn' ? '我：' : ''}${lastText}`)
      : '还没有聊过天';
    return `<div class="fr-row${peer && peer.id === f.id ? ' active' : ''}" data-peer="${f.id}" title="打开会话">
      ${BB.avatar(f, 'avatar-sm')}
      <div class="fr-main">
        <div class="fr-top">
          <span class="fr-name">${esc(f.display_name)}</span>
          ${f.official ? '<span class="fr-official">官方</span>' : ''}
          ${f.official ? '' : `<span class="fr-online${f.online ? ' on' : ''}" title="${f.online ? '在线' : `最近活跃 ${BB.time(f.last_seen_at)}`}"></span>`}
          ${unread}${time}
        </div>
        <div class="fr-preview">${preview}</div>
      </div>
    </div>`;
  }

  /** 群头像：官方全用户群用方块盒子图标，设了图片用图片，设了表情用表情，否则显示群名首字 */
  function groupAvatar(g) {
    const name = String((g && g.name) || '群聊');
    if (g && g.avatar && String(g.avatar).startsWith('/uploads/')) {
      return `<span class="avatar avatar-sm"><img src="${esc(BB.media(g.avatar))}" alt="${esc(name)}" loading="lazy"></span>`;
    }
    if (g && g.official) {
      return `<span class="avatar avatar-sm gr-avatar-official" title="方块盒子官方群">📦</span>`;
    }
    const label = g && g.avatar ? [...String(g.avatar)].slice(0, 2).join('') : ([...name][0] || '群');
    return `<span class="avatar avatar-sm gr-avatar" style="background:var(--g700)">${esc(label)}</span>`;
  }

  function groupRow(g) {
    const unread = g.unread ? `<span class="fr-badge">${g.unread > 99 ? '99+' : g.unread}</span>` : '';
    const last = g.last_message;
    const time = last ? `<span class="fr-time">${esc(hhmm(last.created_at))}</span>` : '';
    let preview = `${Number(g.member_count || 0)} 名成员`;
    if (last) {
      const who = last.mine ? '我' : (last.sender_name || '');
      preview = `${who ? `${who}：` : ''}${messagePreview(last)}`;
    }
    return `<div class="fr-row${group && group.id === g.id ? ' active' : ''}" data-group="${g.id}" title="打开群聊">
      ${groupAvatar(g)}
      <div class="fr-main">
        <div class="fr-top">
          <span class="fr-name">${esc(g.name)}</span>
          ${g.official ? '<span class="fr-official">官方</span>' : ''}
          ${unread}${time}
        </div>
        <div class="fr-preview">${esc(preview)}</div>
      </div>
    </div>`;
  }

  /** 系统通知（站内通知）：钉在会话列表最上面，好友申请就在这里处理 */
  function sysNotifyRow() {
    const incoming = data.incoming;
    let preview;
    if (incoming.length > 1) preview = `${incoming.length} 位玩家申请加你为好友`;
    else if (incoming.length === 1) preview = `${incoming[0].user.display_name} 申请加你为好友`;
    else if (notifyUnread > 0) preview = `${notifyUnread} 条未读通知`;
    else if (data.outgoing.length > 0) preview = `${data.outgoing.length} 条申请等待对方同意`;
    else preview = '暂无新通知';
    const badge = notifyUnread > 0
      ? `<span class="fr-badge">${notifyUnread > 99 ? '99+' : notifyUnread}</span>`
      : '';
    return `<div class="fr-row sys-row${sysOpen ? ' active' : ''}" data-sys="1" title="查看系统通知">
      <span class="avatar avatar-sm sys-avatar" aria-hidden="true">🔔</span>
      <div class="fr-main">
        <div class="fr-top">
          <span class="fr-name">系统通知</span>
          ${badge}
        </div>
        <div class="fr-preview">${esc(preview)}</div>
      </div>
    </div>`;
  }

  /** 左栏会话行：官方全用户群、官方客服固定在最上面，其余按最后一条消息时间倒序 */
  function conversationRows() {
    const kw = keyword.trim().toLowerCase();
    const hit = (name) => !kw || String(name || '').toLowerCase().includes(kw);
    const rows = [];
    for (const g of sortedGroups()) {
      if (!hit(g.name)) continue;
      rows.push({ rank: g.official ? 0 : 2, ts: g.last_message ? g.last_message.created_at : 0, html: groupRow(g) });
    }
    const friends = [...data.friends].sort((a, b) => {
      const at = a.last_message ? a.last_message.created_at : 0;
      const bt = b.last_message ? b.last_message.created_at : 0;
      if (!!b.official !== !!a.official) return b.official ? 1 : -1;
      return bt - at;
    });
    for (const f of friends) {
      if (!hit(f.display_name || f.username)) continue;
      rows.push({ rank: f.official ? 1 : 2, ts: f.last_message ? f.last_message.created_at : 0, html: friendRow(f) });
    }
    rows.sort((a, b) => (a.rank !== b.rank ? a.rank - b.rank : b.ts - a.ts));
    return rows.map((row) => row.html);
  }

  function renderSide() {
    const scrollTop = sideBody.scrollTop;
    const parts = [sysNotifyRow()];
    const rows = conversationRows();
    if (rows.length) {
      parts.push(...rows);
    } else if (keyword.trim()) {
      parts.push('<div class="empty">没有找到匹配的会话</div>');
    } else {
      parts.push('<div class="empty">还没有好友，点右上角菜单「添加好友」加一个吧</div>');
    }
    sideBody.innerHTML = parts.join('');
    sideBody.scrollTop = scrollTop;
  }

  // ------------------------------------------------------------ 系统通知（复用站内通知）
  // 左栏「系统通知」= 顶栏铃铛 / 通知页 / 启动器通知页的同一份数据（GET /api/notifications），
  // 好友申请在通知里带 request_id，点开就能同意 / 拒绝，不再单独维护一套申请列表。

  let notifyItems = [];   // 站内通知（当前一页）
  let notifyUnread = 0;   // 未读通知数（左栏角标 + 顶栏角标共用）
  let notifyBusy = false;

  /** 通知里是谁：最多三个名字，多了显示「等 N 人」 */
  function notifActorsText(item) {
    const names = (item.actors || []).map((actor) => actor.display_name || actor.username).filter(Boolean);
    if (!names.length) {
      if (item.type === 'system') return item.target_kind === 'admin' ? '管理团队' : '方块盒子';
      return '系统';
    }
    if (Number(item.actor_count || names.length) > names.length) {
      return `${names[0]} 等 ${item.actor_count} 人`;
    }
    return names.join('、');
  }

  /** 通知动作：好友申请 / 已通过 / 回复 / 提及 / 系统消息 */
  function notifActionText(item) {
    if (item.type === 'friend') return '申请加你为好友';
    if (item.type === 'friend_accepted') return '同意了你的好友申请';
    if (item.type === 'mention') return '在帖子里提到了你';
    // 订单 / 会员提醒：标题本身就是一句完整的话，不再补动作文案
    if (item.type === 'system') return item.target_kind === 'admin' ? '发来一条消息' : '';
    if (item.target_kind === 'post') return '回复了你的楼层';
    return '回复了你的主题';
  }

  function notifHref(item) {
    if (item.thread_id) return `/thread.html?id=${item.thread_id}${item.post_id ? `#post-${item.post_id}` : ''}`;
    if (item.target_kind === 'order') return '/bills.html#orders';
    if (item.target_kind === 'member') return '/member.html';
    return '';
  }

  function notifRow(item) {
    const requestId = Number(item.request_id || 0);
    const ids = (item.ids && item.ids.length ? item.ids : [item.id]).join(',');
    const href = notifHref(item);
    const avatars = (item.actors || []).slice(0, 3).map((actor) => BB.avatar(actor, 'avatar-sm')).join('');
    const quote = item.type === 'friend' || item.type === 'friend_accepted'
      ? ''
      : (item.thread_title ? `「${item.thread_title}」` : '');
    const actions = requestId
      ? `<div class="fr-actions">
           <button class="btn btn-primary btn-sm" data-accept="${requestId}">同意</button>
           <button class="btn btn-ghost btn-sm" data-decline="${requestId}">拒绝</button>
         </div>`
      : (href ? '<span class="sys-go" aria-hidden="true">›</span>' : '');
    return `<div class="sys-item notif${item.unread ? ' unread' : ''}" data-notif="${item.id}"
        data-ids="${esc(ids)}"${href ? ` data-href="${esc(href)}"` : ''}>
      <div class="sys-avatars">${avatars || '<span class="avatar avatar-sm sys-avatar" aria-hidden="true">🔔</span>'}</div>
      <div class="sys-main">
        <div class="sys-title">
          <span class="fr-name">${esc(notifActorsText(item))}</span>
          <span class="sys-text">${esc(notifActionText(item))}</span>
        </div>
        ${quote ? `<div class="sys-quote">${esc(quote)}</div>` : ''}
        ${item.excerpt ? `<div class="sys-quote">${esc(item.excerpt)}</div>` : ''}
        <div class="sys-meta"><span class="sys-time">${esc(BB.time(item.created_at))}</span>${item.count > 1 ? ` · 共 ${item.count} 条` : ''}</div>
      </div>
      ${actions}
    </div>`;
  }

  /** 我发出去、还在等对方同意的申请：跟着通知列表一起显示，方便撤回 */
  function sysOutgoingRow(item) {
    const user = item.user;
    return `<div class="sys-item">
      ${BB.avatar(user, 'avatar-sm')}
      <div class="sys-main">
        <div class="sys-title"><span class="fr-name">${esc(user.display_name)}</span><span class="sys-time">${esc(BB.time(item.created_at))}</span></div>
        <div class="sys-text">等待对方同意</div>
      </div>
      <div class="fr-actions">
        <button class="btn btn-ghost btn-sm" data-withdraw="${item.id}">撤回</button>
      </div>
    </div>`;
  }

  function renderSys() {
    chatSysStatus.textContent = notifyUnread > 0 ? `${notifyUnread} 条未读通知` : '暂无未读通知';
    if (readAllBtn) readAllBtn.disabled = notifyUnread === 0;
    const blocks = [];
    if (notifyItems.length) {
      blocks.push(notifyItems.map(notifRow).join(''));
    } else if (notifyBusy) {
      blocks.push('<div class="empty">正在加载通知…</div>');
    } else {
      blocks.push('<div class="empty">还没有通知。别人回复你、在帖子里 @ 你，或申请加你好友，都会收进这里。</div>');
    }
    if (data.outgoing.length) {
      blocks.push('<div class="sys-group-title">我发出的好友申请</div>');
      blocks.push(data.outgoing.map(sysOutgoingRow).join(''));
    }
    chatSysList.innerHTML = blocks.join('');
  }

  /** 拉一页站内通知（和通知页同一个接口），顺带同步未读数 */
  async function loadNotifications() {
    notifyBusy = true;
    try {
      const res = await BB.api('/api/notifications?per_page=20');
      notifyItems = res.items || [];
      notifyUnread = Number(res.unread || 0);
      BB.state.unread = notifyUnread;
      if (BB.refreshNav) BB.refreshNav();
    } catch (error) {
      notifyItems = [];
      BB.toast(error.message || '通知加载失败', 'error');
    } finally {
      notifyBusy = false;
      if (sysOpen) renderSys();
      renderSide();
    }
  }

  /** 打开系统通知面板：右侧换成一列站内通知，好友申请就地处理 */
  async function openSys() {
    sysOpen = true;
    peer = null;
    group = null;
    activeKind = 'friend';
    resetConvState();
    chatEmpty.hidden = true;
    chatMain.hidden = true;
    chatSys.hidden = false;
    notifyItems = [];
    renderSys();
    renderSide();
    await loadNotifications();
  }

  /** 把通知标为已读（组内一起），并同步角标 */
  async function markNotifRead(ids) {
    if (!ids.length) return;
    try {
      const res = await BB.api('/api/notifications/read', { method: 'POST', body: { ids } });
      notifyUnread = Number(res.unread || 0);
      BB.state.unread = notifyUnread;
      if (BB.refreshNav) BB.refreshNav();
    } catch {
      /* 标记失败不影响继续看，下次进面板再同步 */
    }
    await loadNotifications();
  }

  // ------------------------------------------------------------ 弹窗

  /** 通用弹窗：返回 mask 和关闭函数，点遮罩 / 按 Esc 都能关 */
  function openModal(label, html) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `<div class="modal-card" role="dialog" aria-modal="true" aria-label="${esc(label)}">${html}</div>`;
    document.body.appendChild(mask);
    document.body.classList.add('modal-open');
    const close = () => {
      mask.remove();
      if (!document.querySelector('.modal-mask')) document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => { if (event.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    mask.addEventListener('click', (event) => { if (event.target === mask) close(); });
    return { mask, close };
  }

  /** 创建群聊：起个名字 + 勾好友；建好直接打开这个群 */
  function openCreateGroup() {
    const invitable = data.friends.filter((item) => !item.official);
    const picks = invitable.length
      ? invitable.map((item) => `<label class="gr-pick-row">
          <input type="checkbox" value="${item.id}">
          ${BB.avatar(item, 'avatar-sm')}
          <span class="gr-pick-name">${esc(item.display_name)}</span>
        </label>`).join('')
      : '<div class="empty" style="padding:16px">还没有好友，先从菜单里添加好友吧</div>';
    const { mask, close } = openModal('创建群聊', `
      <h3>创建群聊</h3>
      <p class="muted small">给群聊起个名字，再勾选要一起聊的好友。</p>
      <div class="field">
        <label for="grName">群名称</label>
        <input class="input" id="grName" maxlength="20" placeholder="给群聊起个名字">
      </div>
      <div class="field">
        <label>邀请好友</label>
        <div class="gr-pick" id="grPick">${picks}</div>
      </div>
      <div class="modal-error" id="grError"></div>
      <div class="modal-actions">
        <button class="btn btn-ghost btn-sm" data-act="cancel" type="button">取消</button>
        <button class="btn btn-primary btn-sm" data-act="ok" type="button">创建</button>
      </div>`);
    const nameInput = mask.querySelector('#grName');
    const errorHost = mask.querySelector('#grError');
    const okButton = mask.querySelector('[data-act="ok"]');
    nameInput.focus();
    mask.addEventListener('click', async (event) => {
      if (event.target.closest('[data-act="cancel"]')) { close(); return; }
      if (!event.target.closest('[data-act="ok"]')) return;
      const name = nameInput.value.trim();
      const memberIds = [...mask.querySelectorAll('#grPick input:checked')].map((el) => Number(el.value));
      if (!name) { errorHost.textContent = '先给群聊起个名字'; nameInput.focus(); return; }
      if (!memberIds.length) { errorHost.textContent = '至少勾选一位好友'; return; }
      okButton.disabled = true;
      errorHost.textContent = '';
      try {
        const res = await BB.api('/api/groups', { method: 'POST', body: { name, member_ids: memberIds } });
        close();
        BB.toast('群聊已创建', 'ok');
        await reload().catch(() => {});
        renderSide();
        const created = groupById(res.group && res.group.id);
        if (created) openGroup(created);
      } catch (error) {
        errorHost.textContent = error.message || '创建失败，请稍后再试';
      } finally {
        okButton.disabled = false;
      }
    });
  }

  /** 添加好友：搜人 + 加好友 / 同意 / 撤回，申请结果都回到系统通知里看 */
  function openAddFriend() {
    searchResults = [];
    const { mask, close } = openModal('添加好友', `
      <h3>添加好友</h3>
      <p class="muted small">按用户名或昵称搜索玩家，对方同意后就能聊天。</p>
      <div class="field">
        <label for="frSearchInput">搜索玩家</label>
        <input class="input" id="frSearchInput" type="search" maxlength="24" placeholder="输入用户名或昵称搜索">
      </div>
      <div class="fr-results" id="frSearchResults"><div class="empty">搜到玩家后点「加好友」，对方同意就能聊天了</div></div>
      <div class="modal-actions">
        <button class="btn btn-ghost btn-sm" data-act="close" type="button">关闭</button>
      </div>`);
    mask.querySelector('#frSearchInput').focus();
    mask.addEventListener('input', (event) => {
      if (event.target.id !== 'frSearchInput') return;
      window.clearTimeout(searchTimer);
      searchTimer = window.setTimeout(() => doSearch(event.target.value), 300);
    });
    mask.addEventListener('keydown', (event) => {
      if (event.target.id === 'frSearchInput' && event.key === 'Enter') {
        event.preventDefault();
        window.clearTimeout(searchTimer);
        doSearch(event.target.value);
      }
    });
    mask.addEventListener('click', async (event) => {
      if (event.target.closest('[data-act="close"]')) { close(); return; }
      const accept = event.target.closest('[data-accept]');
      if (accept) return acceptRequest(Number(accept.dataset.accept));
      const decline = event.target.closest('[data-decline]');
      if (decline) return declineRequest(Number(decline.dataset.decline));
      const withdraw = event.target.closest('[data-withdraw]');
      if (withdraw) return withdrawRequest(Number(withdraw.dataset.withdraw));
      const add = event.target.closest('[data-add]');
      if (add) return addFriend(Number(add.dataset.add));
    });
  }

  // ------------------------------------------------------------ 右侧聊天

  function messageHtml(msg) {
    if (msg.kind === 'system') {
      return `<div class="msg-system">${esc(msg.body)}</div>`;
    }
    if (msg.kind === 'withdrawn') {
      const who = activeKind === 'group' && !msg.mine ? senderNameOf(msg) : (msg.mine ? '你' : '对方');
      return `<div class="msg-withdrawn">${esc(who === '你' ? '你撤回了一条消息' : `${who}撤回了一条消息`)}</div>`;
    }
    const quote = msg.reply_to
      ? `<div class="msg-quote">回复 ${esc(replyNameOf(msg))}：${esc(msg.reply_body)}</div>`
      : '';
    let inner;
    if (msg.kind === 'image') {
      const src = esc(BB.media(msg.image));
      inner = `${quote}<a class="img-link" href="${src}" data-full="${src}"><img class="msg-image" src="${src}" alt="图片" loading="lazy"></a>${msg.body ? `<div class="msg-text">${esc(msg.body)}</div>` : ''}`;
    } else if (msg.kind === 'file') {
      inner = `${quote}<div class="msg-file">📎<span class="msg-file-name">${esc(msg.file_name || '文件')}</span>`
        + `<span class="msg-file-size">${esc(sizeText(msg.file_size))}</span>`
        + `<button type="button" class="btn btn-ghost btn-sm" data-extract="${msg.id}">提取</button></div>`
        + `${msg.body ? `<div class="msg-text">${esc(msg.body)}</div>` : ''}`;
    } else {
      inner = `${quote}<div class="msg-text">${esc(msg.body)}</div>`;
    }
    const canWithdraw = msg.mine && Date.now() / 1000 - msg.created_at <= 600;
    const actions = `<span class="msg-actions">
        <button type="button" data-reply="${msg.id}" title="回复">↩</button>
        ${msg.kind === 'text' && msg.body ? `<button type="button" data-copy="${msg.id}" title="复制文字">⧉</button>` : ''}
        ${canWithdraw ? `<button type="button" data-withdraw-msg="${msg.id}" title="撤回">✕</button>` : ''}
      </span>`;
    const readMark = activeKind === 'group' ? '' : (msg.mine && msg.read_at ? ' · 已读' : '');
    const time = `<span class="msg-time">${esc(hhmm(msg.created_at))}${readMark}</span>`;
    if (msg.mine) return `<div class="msg-row mine" data-mid="${msg.id}">${actions}<div class="msg-body">${inner}${time}</div></div>`;
    const senderLine = activeKind === 'group' && msg.sender
      ? `<div class="msg-sender">${esc(senderNameOf(msg))}</div>`
      : '';
    const avatarUser = activeKind === 'group' ? (msg.sender || {}) : peer;
    return `<div class="msg-row theirs" data-mid="${msg.id}">${BB.avatar(avatarUser, 'avatar-xs')}<div class="msg-body">${senderLine}${inner}${time}</div>${actions}</div>`;
  }

  function renderMessages() {
    const list = [...msgs.values()].sort((a, b) => a.id - b.id);
    const emptyText = activeKind === 'group' ? '还没有人说话，来打个招呼吧' : '还没有消息，打个招呼吧';
    chatMsgs.innerHTML = list.length ? list.map(messageHtml).join('') : `<div class="empty">${emptyText}</div>`;
    chatMore.hidden = !hasMore;
  }

  function nearBottom() {
    return chatMsgs.scrollHeight - chatMsgs.scrollTop - chatMsgs.clientHeight < 80;
  }

  function scrollBottom(force) {
    if (force || nearBottom()) chatMsgs.scrollTop = chatMsgs.scrollHeight;
  }

  function appendMessages(list) {
    let added = false;
    for (const msg of list) {
      if (!msgs.has(msg.id)) {
        msgs.set(msg.id, msg);
        if (msg.id > lastId) lastId = msg.id;
        added = true;
      }
    }
    if (added) {
      renderMessages();
      scrollBottom(false);
    }
    return added;
  }

  function renderChatHead() {
    // 官方客服是默认好友：不显示「删除」，状态也换成固定的客服说明
    const status = peer.official
      ? '官方客服 · 随时提问'
      : peer.online
        ? '在线'
        : `最近活跃 ${BB.time(peer.last_seen_at || 0)}`;
    chatHead.innerHTML = `
      ${BB.avatar(peer, 'avatar-sm')}
      <div>
        <div class="chat-head-name">${esc(peer.display_name)}${peer.official ? ' <span class="fr-official">官方</span>' : ''}</div>
        <div class="chat-head-status">${esc(status)}</div>
      </div>
      <div class="chat-head-actions">
        <a class="btn btn-ghost btn-sm" href="/user.html?id=${peer.id}">主页</a>
        ${peer.official ? '' : '<button class="btn btn-danger btn-sm" data-remove-friend>删除好友</button>'}
      </div>`;
  }

  function renderGroupHead() {
    const status = [
      `${Number(group.member_count || 0)} 名成员`,
      group.official ? '所有玩家都在这里' : '',
    ].filter(Boolean).join(' · ');
    chatHead.innerHTML = `
      ${groupAvatar(group)}
      <div>
        <div class="chat-head-name">${esc(group.name)}${group.official ? ' <span class="fr-official">官方</span>' : ''}</div>
        <div class="chat-head-status">${esc(status)}</div>
      </div>
      <div class="chat-head-actions">
        ${group.official ? '' : '<button class="btn btn-danger btn-sm" data-leave-group>退出群聊</button>'}
      </div>`;
  }

  /** 清空当前会话的临时状态（换会话、关会话都走这里） */
  function resetConvState() {
    msgs.clear();
    lastId = 0;
    hasMore = false;
    clearReply();
    document.getElementById('emojiPanel').hidden = true;
  }

  async function openChat(friend) {
    peer = { ...friend };
    group = null;
    activeKind = 'friend';
    sysOpen = false;
    resetConvState();
    chatEmpty.hidden = true;
    chatSys.hidden = true;
    chatMain.hidden = false;
    chatMsgs.innerHTML = '<div class="empty">正在加载消息…</div>';
    renderChatHead();
    renderSide();
    try {
      const res = await BB.api(`/api/messages/${peer.id}`);
      peer = { ...peer, ...res.user };
      for (const msg of res.messages) {
        msgs.set(msg.id, msg);
        if (msg.id > lastId) lastId = msg.id;
      }
      hasMore = !!res.has_more;
      renderChatHead();
      renderMessages();
      scrollBottom(true);
      const mine = friendById(peer.id);
      if (mine) {
        // 立刻清零这个好友的未读并同步总角标，不用等下一轮轮询
        data.total_unread = Math.max(0, Number(data.total_unread || 0) - Number(mine.unread || 0));
        mine.unread = 0;
      }
      syncBadge();
      renderSide();
    } catch (error) {
      chatMsgs.innerHTML = `<div class="empty">${esc(error.message || '加载失败')}</div>`;
    }
  }

  async function openGroup(target) {
    group = { ...target };
    peer = null;
    activeKind = 'group';
    sysOpen = false;
    resetConvState();
    chatEmpty.hidden = true;
    chatSys.hidden = true;
    chatMain.hidden = false;
    chatMsgs.innerHTML = '<div class="empty">正在加载消息…</div>';
    renderGroupHead();
    renderSide();
    try {
      const res = await BB.api(`/api/groups/${group.id}/messages`);
      group = { ...group, ...res.group, member_count: res.member_count };
      for (const msg of res.messages) {
        msgs.set(msg.id, msg);
        if (msg.id > lastId) lastId = msg.id;
      }
      hasMore = !!res.has_more;
      renderGroupHead();
      renderMessages();
      scrollBottom(true);
      const mine = groupById(group.id);
      if (mine) mine.unread = 0;
      syncBadge();
      renderSide();
    } catch (error) {
      chatMsgs.innerHTML = `<div class="empty">${esc(error.message || '加载失败')}</div>`;
    }
  }

  function closeChat() {
    peer = null;
    group = null;
    activeKind = 'friend';
    sysOpen = false;
    msgs.clear();
    lastId = 0;
    hasMore = false;
    chatMain.hidden = true;
    chatSys.hidden = true;
    chatEmpty.hidden = false;
    renderSide();
  }

  /** 重新拉一遍当前打开的会话（撤回后刷新用） */
  function reopenActive() {
    if (activeKind === 'group' && group) openGroup(group);
    else if (peer) openChat(peer);
    else if (sysOpen) loadNotifications();
  }

  // ------------------------------------------------------------ 动作

  async function sendMessage() {
    const body = chatInput.value.trim();
    if (!body || sending || !activeConv()) return;
    const path = activeKind === 'group'
      ? `/api/groups/${group.id}/messages`
      : `/api/messages/${peer.id}`;
    sending = true;
    chatSend.disabled = true;
    try {
      const payload = { body };
      if (replyTarget) payload.reply_to = replyTarget.id;
      const res = await BB.api(path, { method: 'POST', body: payload });
      chatInput.value = '';
      appendMessages([res.message]);
      scrollBottom(true);
      clearReply();
    } catch (error) {
      if (error.status === 403) {
        BB.toast(error.message || '发送失败', 'error');
        await reload().catch(() => {});
        closeChat();
      } else {
        BB.toast(error.message || '发送失败，请稍后再试', 'error');
      }
    } finally {
      sending = false;
      chatSend.disabled = false;
      chatInput.focus();
    }
  }

  let loadingOlder = false;

  async function loadOlder() {
    if (!activeConv() || !hasMore || loadingOlder) return;
    loadingOlder = true;
    const button = document.getElementById('chatMoreBtn');
    if (button) button.disabled = true;
    try {
      const oldest = Math.min(...msgs.keys());
      const path = activeKind === 'group'
        ? `/api/groups/${group.id}/messages?before_id=${oldest}`
        : `/api/messages/${peer.id}?before_id=${oldest}`;
      const res = await BB.api(path);
      const keep = chatMsgs.scrollHeight - chatMsgs.scrollTop;
      for (const msg of res.messages) msgs.set(msg.id, msg);
      hasMore = !!res.has_more;
      renderMessages();
      chatMsgs.scrollTop = chatMsgs.scrollHeight - keep;
    } catch (error) {
      BB.toast(error.message || '加载失败', 'error');
    } finally {
      loadingOlder = false;
      if (button) button.disabled = false;
    }
  }

  /** 同意申请：刷新列表和系统通知；如果正开着系统通知，就直接打开和 TA 的聊天 */
  async function acceptRequest(id) {
    let userId = 0;
    try {
      const res = await BB.api(`/api/friends/requests/${id}/accept`, { method: 'POST' });
      userId = Number(res.user_id || 0);
      BB.toast('已同意好友申请', 'ok');
    } catch (error) {
      BB.toast(error.message || '操作失败', 'error');
    }
    const stayOnSys = sysOpen;
    await reload().catch(() => {});
    renderSide();
    renderSearchResults();
    await loadNotifications();
    if (stayOnSys && userId) {
      const friend = friendById(userId);
      if (friend) openChat(friend);
    }
  }

  async function declineRequest(id) {
    try {
      await BB.api(`/api/friends/requests/${id}/decline`, { method: 'POST' });
    } catch (error) {
      BB.toast(error.message || '操作失败', 'error');
    }
    await reload().catch(() => {});
    renderSide();
    renderSearchResults();
    await loadNotifications();
  }

  async function withdrawRequest(id) {
    try {
      await BB.api(`/api/friends/requests/${id}`, { method: 'DELETE' });
    } catch (error) {
      BB.toast(error.message || '操作失败', 'error');
    }
    await reload().catch(() => {});
    renderSide();
    renderSearchResults();
    await loadNotifications();
  }

  async function addFriend(userId) {
    try {
      const res = await BB.api('/api/friends/requests', { method: 'POST', body: { user_id: userId } });
      BB.toast(res.status === 'friends' ? '对方也申请了你，已经成为好友' : '申请已发出，等对方同意', 'ok');
    } catch (error) {
      BB.toast(error.message || '操作失败', 'error');
    }
    await reload().catch(() => {});
    renderSearchResults();
    renderSide();
    renderSys();
  }

  async function removeFriend() {
    if (!peer || !window.confirm(`确定删除好友「${peer.display_name}」吗？聊天记录将不再可见。`)) return;
    try {
      await BB.api(`/api/friends/${peer.id}`, { method: 'DELETE' });
      BB.toast('已删除好友', 'ok');
    } catch (error) {
      BB.toast(error.message || '操作失败', 'error');
    }
    closeChat();
    await reload().catch(() => {});
    renderSide();
  }

  /** 退出群聊（群主退出即解散；官方全用户群不能退） */
  async function leaveGroup() {
    if (!group || group.official) return;
    const isOwner = Number(group.owner_id) === Number(BB.state.me.id);
    const text = isOwner
      ? `你是群主，退出将解散群聊「${group.name}」，所有群消息都会删除。确定退出吗？`
      : `确定退出群聊「${group.name}」吗？退出后要再聊就得让群主重新邀请。`;
    if (!window.confirm(text)) return;
    try {
      const res = await BB.api(`/api/groups/${group.id}`, { method: 'DELETE' });
      BB.toast(res.dissolved ? '群聊已解散' : '已退出群聊', 'ok');
    } catch (error) {
      BB.toast(error.message || '操作失败', 'error');
    }
    closeChat();
    await reload().catch(() => {});
    renderSide();
  }

  let searchTimer = 0;
  async function doSearch(keywordValue) {
    const query = keywordValue.trim();
    if (!query) {
      searchResults = [];
      renderSearchResults();
      return;
    }
    try {
      const res = await BB.api(`/api/users/search?q=${encodeURIComponent(query)}`);
      searchResults = res.users || [];
      renderSearchResults();
    } catch {
      /* 搜索失败不打扰用户，清空结果即可 */
    }
  }

  /** 搜索结果行：按钮文案按当前好友关系决定 */
  function addActionButton(user) {
    if (data.friends.some((item) => item.id === user.id)) {
      return '<button class="btn btn-ghost btn-sm" disabled>已是好友</button>';
    }
    const incoming = data.incoming.find((item) => item.user.id === user.id);
    if (incoming) {
      return `<button class="btn btn-primary btn-sm" data-accept="${incoming.id}">同意申请</button>`;
    }
    const outgoing = data.outgoing.find((item) => item.user.id === user.id);
    if (outgoing) {
      return `<button class="btn btn-ghost btn-sm" data-withdraw="${outgoing.id}">撤回申请</button>`;
    }
    return `<button class="btn btn-primary btn-sm" data-add="${user.id}">加好友</button>`;
  }

  function renderSearchResults() {
    const host = document.getElementById('frSearchResults');
    if (!host) return;
    if (!searchResults.length) {
      host.innerHTML = '<div class="empty">没有找到这个用户</div>';
      return;
    }
    host.innerHTML = searchResults.map((user) => `
      <div class="fr-row" data-user="${user.id}">
        ${BB.avatar(user, 'avatar-sm')}
        <div class="fr-main">
          <div class="fr-top"><span class="fr-name">${esc(user.display_name)}</span></div>
          <div class="fr-preview">@${esc(user.username)}</div>
        </div>
        <div class="fr-actions">${addActionButton(user)}</div>
      </div>`).join('');
  }

  /** 菜单里的「刷新」：重拉列表，顺带把当前打开的面板刷一遍 */
  async function refreshAll() {
    await reload().catch(() => {});
    renderSide();
    if (sysOpen) await loadNotifications();
    if (activeConv()) reopenActive();
    BB.toast('已刷新', 'ok');
  }

  // ------------------------------------------------------------ 菜单

  function setMenu(open) {
    menu.hidden = !open;
    menuBtn.setAttribute('aria-expanded', String(open));
  }

  // ------------------------------------------------------------ 轮询

  /** 新收到好友申请时提示一下，免得只看到一个不显眼的角标 */
  function notifyRequests() {
    BB.toast('收到新的好友申请，点左侧「系统通知」查看', 'ok');
  }

  async function poll() {
    if (document.hidden || pollBusy) return;
    pollBusy = true;
    try {
      const params = new URLSearchParams();
      if (activeKind === 'friend' && peer) {
        params.set('peer_id', peer.id);
        if (lastId > 0) params.set('after_id', lastId);
      }
      if (activeKind === 'group' && group) {
        params.set('group_id', group.id);
        if (lastId > 0) params.set('group_after_id', lastId);
      }
      const res = await BB.api(`/api/messages/poll?${params}`);
      const before = data.incoming.length;
      const beforeUnread = notifyUnread;
      data.friends = res.friends || [];
      data.groups = res.groups || [];
      data.total_unread = Number(res.total_unread || 0);
      const incomingCount = Number(res.incoming_requests || 0);
      if (typeof res.unread_notifications === 'number') notifyUnread = res.unread_notifications;
      // 申请数量变了就把申请详情重拉一遍（列表里只带数量）
      if (incomingCount !== before) {
        await reload().catch(() => {});
        if (incomingCount > before) notifyRequests();
      }
      // 通知有新动静（自己申请通过 / 别人回复等）时同步那一页通知
      if (sysOpen && notifyUnread !== beforeUnread) await loadNotifications();
      if (activeKind === 'group' && group) {
        const fresh = groupById(group.id);
        if (!fresh) {
          // 群解散了或者自己已经被移出群聊
          BB.toast('这个群聊已经不在列表里了，可能已经解散', 'error');
          closeChat();
        } else {
          group = { ...group, ...fresh };
          fresh.unread = 0;
          if (res.group_messages && res.group_messages.length) appendMessages(res.group_messages);
          renderGroupHead();
        }
      } else if (peer && res.messages && res.messages.length) {
        appendMessages(res.messages);
        const mine = friendById(peer.id);
        if (mine && mine.unread > 0) mine.unread = 0;
      }
      if (sysOpen) renderSys();
      renderSide();
      syncBadge();
    } catch {
      /* 网络抖动忽略，等下一轮 */
    } finally {
      pollBusy = false;
    }
  }

  setInterval(poll, 4000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });

  // ------------------------------------------------------------ 事件

  menuBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    setMenu(menu.hidden);
  });
  menu.addEventListener('click', (event) => {
    const item = event.target.closest('[data-menu]');
    if (!item) return;
    setMenu(false);
    const action = item.dataset.menu;
    if (action === 'group') openCreateGroup();
    else if (action === 'add') openAddFriend();
    else if (action === 'refresh') refreshAll();
  });
  document.addEventListener('click', (event) => {
    if (!menu.hidden && !event.target.closest('#friendsMenuWrap')) setMenu(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !menu.hidden) setMenu(false);
  });

  searchInput.addEventListener('input', () => {
    keyword = searchInput.value;
    renderSide();
  });
  searchInput.addEventListener('search', () => {
    keyword = searchInput.value;
    renderSide();
  });

  sideBody.addEventListener('click', (event) => {
    if (event.target.closest('[data-sys]')) {
      openSys();
      return;
    }
    const row = event.target.closest('[data-peer]');
    if (row) {
      const friend = friendById(Number(row.dataset.peer));
      if (friend) openChat(friend);
      return;
    }
    const groupRowEl = event.target.closest('[data-group]');
    if (groupRowEl) {
      const target = groupById(Number(groupRowEl.dataset.group));
      if (target) openGroup(target);
    }
  });

  chatSysList.addEventListener('click', async (event) => {
    const accept = event.target.closest('[data-accept]');
    if (accept) return acceptRequest(Number(accept.dataset.accept));
    const decline = event.target.closest('[data-decline]');
    if (decline) return declineRequest(Number(decline.dataset.decline));
    const withdraw = event.target.closest('[data-withdraw]');
    if (withdraw) return withdrawRequest(Number(withdraw.dataset.withdraw));
    // 点一行通知：标已读，帖子类通知顺带跳过去
    const row = event.target.closest('[data-notif]');
    if (!row) return;
    const ids = (row.dataset.ids || '').split(',').map(Number).filter((id) => id > 0);
    const href = row.dataset.href || '';
    if (href) {
      try {
        await BB.api('/api/notifications/read', { method: 'POST', body: { ids } });
      } catch {
        /* 标记失败也照常跳转 */
      }
      location.href = href;
      return;
    }
    if (row.classList.contains('unread')) await markNotifRead(ids);
  });

  if (readAllBtn) {
    readAllBtn.addEventListener('click', async () => {
      readAllBtn.disabled = true;
      try {
        const res = await BB.api('/api/notifications/read', { method: 'POST', body: {} });
        notifyUnread = Number(res.unread || 0);
        BB.state.unread = notifyUnread;
        if (BB.refreshNav) BB.refreshNav();
        BB.toast('已全部标为已读', 'ok');
      } catch (error) {
        BB.toast(error.message || '操作失败', 'error');
      }
      await loadNotifications();
    });
  }

  chatForm.addEventListener('submit', (event) => {
    event.preventDefault();
    sendMessage();
  });
  chatInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      sendMessage();
    }
  });
  document.getElementById('chatMoreBtn').addEventListener('click', loadOlder);
  document.getElementById('chatEmoji').addEventListener('click', toggleEmojiPanel);
  document.getElementById('chatReplyCancel').addEventListener('click', clearReply);
  document.getElementById('chatImage').addEventListener('click', () => document.getElementById('chatFileInput').click());
  document.getElementById('chatFileInput').addEventListener('change', (event) => {
    const file = event.target.files && event.target.files[0];
    if (file) sendImageFile(file);
    event.target.value = '';
  });
  document.getElementById('emojiPanel').addEventListener('click', (event) => {
    const button = event.target.closest('[data-emoji]');
    if (!button) return;
    chatInput.value += button.dataset.emoji;
    document.getElementById('emojiPanel').hidden = true;
    chatInput.focus();
  });
  chatMsgs.addEventListener('click', (event) => {
    const replyButton = event.target.closest('[data-reply]');
    if (replyButton) {
      const msg = msgs.get(Number(replyButton.dataset.reply));
      if (msg) setMessageReply(msg);
      return;
    }
    const copyButton = event.target.closest('[data-copy]');
    if (copyButton) {
      const msg = msgs.get(Number(copyButton.dataset.copy));
      if (msg) navigator.clipboard.writeText(msg.body).then(() => BB.toast('已复制', 'ok'));
      return;
    }
    const extractButton = event.target.closest('[data-extract]');
    if (extractButton) {
      extractFile(msgs.get(Number(extractButton.dataset.extract)));
      return;
    }
    const withdrawButton = event.target.closest('[data-withdraw-msg]');
    if (withdrawButton) withdrawMessage(Number(withdrawButton.dataset.withdrawMsg));
  });
  chatInput.addEventListener('paste', (event) => {
    const files = Array.from((event.clipboardData && event.clipboardData.files) || [])
      .filter((file) => file.type.startsWith('image/'));
    if (files.length > 0) {
      event.preventDefault();
      sendImageFile(files[0]);
    }
  });
  chatHead.addEventListener('click', (event) => {
    if (event.target.closest('[data-remove-friend]')) removeFriend();
    if (event.target.closest('[data-leave-group]')) leaveGroup();
  });

  // ------------------------------------------------------------ 启动

  await reload().catch(() => {});
  renderSide();

  const peerId = Number(BB.param('peer')) || 0;
  if (peerId) {
    const friend = friendById(peerId);
    openChat(friend || { id: peerId, username: '', display_name: '…', avatar: '', online: false, last_seen_at: 0 });
  }

  const groupId = Number(BB.param('group')) || 0;
  if (groupId) {
    const target = groupById(groupId);
    if (target) openGroup(target);
  }
});
