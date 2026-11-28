BB.boot(async () => {
  const me = BB.state.me;
  const userId = Number(BB.param('id')) || (me ? me.id : 0);
  if (!userId) {
    location.replace(BB.loginLink('/user.html'));
    return;
  }

  const isSelf = !!me && me.id === userId;
  const rawTab = BB.param('tab');
  const tab = ['threads', 'replies', 'bookmarks', 'likes', 'following', 'followers'].includes(rawTab)
    ? rawTab
    : 'threads';
  const page = Math.max(1, Number(BB.param('page') || 1) || 1);
  const data = await BB.api(`/api/users/${userId}`);
  const user = data.user;
  document.title = `${user.display_name || user.username} · 方块盒子论坛`;

  // 绑定失败（比如这个微信已经绑了别的账号）带回来的原因：直接在页面上说清楚
  const bindError = BB.param('oauth_error');
  if (isSelf && bindError) {
    BB.toast(bindError, 'error');
    const url = new URL(location.href);
    url.searchParams.delete('oauth_error');
    url.searchParams.delete('oauth_bind');
    history.replaceState(null, '', url.toString());
  }

  // 第三方登录 / 绑定完成后回到这里，给一句明确的结果提示
  if (isSelf) {
    const created = BB.param('oauth_created');
    const linked = BB.param('oauth_linked');
    const signedIn = BB.param('oauth_login');
    const providerName = (id) =>
      ({ github: 'GitHub', littleskin: 'LittleSkin', shimu: '拾木空间', wechat: '微信', qq: 'QQ' })[id] ||
      '第三方账号';
    if (created) BB.toast(`已通过 ${providerName(created)} 创建并登录方块盒子账号`, 'ok');
    else if (linked) BB.toast(`已绑定 ${providerName(linked)}`, 'ok');
    else if (signedIn) BB.toast(`已通过 ${providerName(signedIn)} 登录`, 'ok');
    if (created || linked || signedIn) {
      const url = new URL(location.href);
      for (const key of ['oauth_created', 'oauth_linked', 'oauth_login']) url.searchParams.delete(key);
      history.replaceState(null, '', url.toString());
    }
  }

  const roleChip =
    user.role === 'admin'
      ? '<span class="chip">管理员</span>'
      : user.role === 'moderator'
        ? '<span class="chip">次级管理员</span>'
        : '<span class="chip chip-grey">成员</span>';
  const statusChip =
    user.status === 'banned'
      ? '<span class="chip chip-danger">已封禁</span>'
      : user.status === 'muted'
        ? '<span class="chip chip-warn">已禁言</span>'
        : '';

  // 禁言详情（禁止哪些内容 / 还剩多久 / 理由）只对本人和管理员可见
  const muteNote =
    user.status === 'muted' && user.mute_scope !== undefined
      ? `<div class="mute-note">已被禁言：禁止${BB.muteScopeLabel(user.mute_scope)} · ${BB.muteUntilText(user.muted_until)}${
          user.mute_reason ? ` · 理由：${BB.esc(user.mute_reason)}` : ''
        }${user.mute_by && isSelf ? ` · 由 ${BB.esc(user.mute_by)} 操作` : ''}</div>`
      : '';

  const coverHtml = user.cover
    ? `<img src="${BB.esc(BB.media(user.cover))}" alt="" loading="lazy">`
    : isSelf
      ? '<span class="profile-cover-hint">还没有设置封面图</span>'
      : '';
  const coverAction = isSelf
    ? `<label class="profile-cover-action" title="上传或更换封面">📷 换封面
         <input type="file" id="coverInput" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
       </label>`
    : '';

  /** 非自己的主页给出关注 / 好友操作（关注是单向的，不用对方同意） */
  const following = !!data.following;
  const followActionHtml =
    isSelf || user.status === 'banned'
      ? ''
      : `<button class="btn ${following ? 'btn-ghost' : 'btn-primary'} btn-sm" id="followBtn" data-following="${following ? 1 : 0}">${
          following ? '✓ 已关注' : '＋ 关注'
        }</button>`;
  const friendActionHtml =
    isSelf || user.status === 'banned'
      ? ''
      : user.friendship === 'friends'
        ? `<a class="btn btn-primary btn-sm" href="/friends.html?peer=${userId}">💬 发私信</a>`
        : user.friendship === 'outgoing'
          ? `<button class="btn btn-ghost btn-sm" id="withdrawFriendBtn">已申请，点击撤回</button>`
          : user.friendship === 'incoming'
            ? `<a class="btn btn-primary btn-sm" href="/friends.html">对方想加你好友</a>`
            : `<button class="btn btn-primary btn-sm" id="addFriendBtn">＋ 加好友</button>`;

  // 会员等级：有会员才显示，颜色跟着档位（支持者蓝 / 体验绿 / 标准金）
  const member = user.member || {};
  const memberChip =
    member.active && (member.badge || member.name)
      ? `<span class="profile-member-chip" style="color:${BB.esc(member.color || '#22a06b')};border-color:${BB.esc(
          member.color || '#22a06b',
        )}" title="${BB.esc(
          member.permanent ? `${member.name}（永久）` : `${member.name}，${BB.dateText ? '' : ''}`,
        )}">${BB.esc(member.badge || member.name)}</span>`
      : '';

  document.getElementById('profileCard').innerHTML = `
    <div class="profile-cover">${coverHtml}${coverAction}</div>
    <div class="profile-body">
      ${BB.avatar(user, 'avatar-lg')}
      <div class="info">
        <h1>${BB.esc(user.display_name || user.username)} ${memberChip} ${roleChip}${statusChip}</h1>
        <div class="uname">@${BB.esc(user.username)}</div>
        <div class="bio">${user.bio ? BB.esc(user.bio) : '<span class="muted">这位玩家还没写简介</span>'}</div>
        ${muteNote}
        <div class="profile-stats">
          <span><a href="/user.html?id=${userId}&tab=following"><b id="statFollowing">${BB.num(data.following_count || 0)}</b> 关注</a></span>
          <span><a href="/user.html?id=${userId}&tab=followers"><b id="statFollowers">${BB.num(data.follower_count || 0)}</b> 粉丝</a></span>
          <span><b>${BB.num(user.thread_count)}</b> 主题</span>
          <span><b>${BB.num(user.post_count)}</b> 帖子</span>
          <span><b>${BB.num(user.points || 0)}</b> 方块</span>
          <span>加入于 ${BB.datetime(user.created_at).slice(0, 10)}</span>
          <span>最近活跃 ${BB.time(user.last_seen_at) || '很久前'}</span>
        </div>
        ${member.active ? `<div class="profile-member-line">${BB.esc(member.name)}${
          member.permanent
            ? '（永久有效）'
            : `（${new Date(member.until * 1000).toLocaleDateString('zh-CN')} 到期）`
        }${member.fastlane ? ' · 联机快速通道' : ''}</div>` : ''}
      </div>
      <div class="profile-actions">
        ${followActionHtml}
        ${friendActionHtml}
        <a class="btn btn-ghost btn-sm" href="/member.html">${member.active ? '会员中心' : '开通会员'}</a>
        ${isSelf ? '<a class="btn btn-ghost btn-sm" href="/wallet.html">余额</a>' : ''}
        ${isSelf ? '<a class="btn btn-ghost btn-sm" href="/bills.html">账单</a>' : ''}
        ${isSelf ? '<a class="btn btn-ghost btn-sm" href="/points.html">我的方块</a>' : ''}
        ${isSelf ? '<a class="btn btn-ghost btn-sm" href="/gallery.html">我的相册</a>' : ''}
        ${isSelf ? '<a class="btn btn-ghost btn-sm" href="https://skin.mcblockbox.top/" target="_blank" rel="noopener">皮肤站</a>' : ''}
        ${isSelf ? '<button class="btn btn-ghost btn-sm" id="editProfileBtn">编辑资料</button>' : ''}
        ${isSelf && (user.role === 'admin' || user.role === 'moderator') ? '<a class="btn btn-ghost btn-sm" href="/admin.html">管理后台</a>' : ''}
      </div>
    </div>`;

  if (isSelf) bindCoverInput('coverInput');

  document.getElementById('profileCard').addEventListener('click', async (event) => {
    const follow = event.target.closest('#followBtn');
    if (follow) {
      const wasFollowing = follow.dataset.following === '1';
      follow.disabled = true;
      try {
        const res = await BB.api(`/api/users/${userId}/follow`, {
          method: wasFollowing ? 'DELETE' : 'POST',
        });
        follow.dataset.following = res.following ? '1' : '0';
        follow.textContent = res.following ? '✓ 已关注' : '＋ 关注';
        follow.className = `btn ${res.following ? 'btn-ghost' : 'btn-primary'} btn-sm`;
        const stat = document.getElementById('statFollowers');
        if (stat) stat.textContent = BB.num(res.follower_count);
        BB.toast(res.following ? '已关注' : '已取消关注', 'ok');
      } catch (error) {
        if (error.status === 401) {
          location.href = BB.loginLink();
          return;
        }
        BB.toast(error.message || '操作失败', 'error');
      } finally {
        follow.disabled = false;
      }
      return;
    }
    const add = event.target.closest('#addFriendBtn');
    if (add) {
      add.disabled = true;
      try {
        const res = await BB.api('/api/friends/requests', { method: 'POST', body: { user_id: userId } });
        BB.toast(res.status === 'friends' ? '对方也申请了你，已经成为好友' : '申请已发出，等对方同意', 'ok');
        add.outerHTML = '<button class="btn btn-ghost btn-sm" disabled>已申请</button>';
      } catch (error) {
        if (error.status === 401) {
          location.href = BB.loginLink();
          return;
        }
        add.disabled = false;
        BB.toast(error.message || '操作失败', 'error');
      }
      return;
    }
    const withdraw = event.target.closest('#withdrawFriendBtn');
    if (withdraw) {
      withdraw.disabled = true;
      try {
        const mine = await BB.api('/api/friends');
        const row = (mine.outgoing || []).find((item) => item.user.id === userId);
        if (row) await BB.api(`/api/friends/requests/${row.id}`, { method: 'DELETE' });
        BB.toast('已撤回好友申请', 'ok');
        withdraw.outerHTML = `<button class="btn btn-primary btn-sm" id="addFriendBtn">＋ 加好友</button>`;
      } catch (error) {
        withdraw.disabled = false;
        BB.toast(error.message || '操作失败', 'error');
      }
    }
  });

  const tabs = [
    ['threads', `主题 ${data.thread_total}`],
    ['replies', '最近回复'],
    ['following', `关注 ${data.following_count || 0}`],
    ['followers', `粉丝 ${data.follower_count || 0}`],
  ];
  if (isSelf) tabs.push(['likes', '我赞过的'], ['bookmarks', '我的收藏']);
  document.getElementById('userTabs').innerHTML = tabs
    .map(
      ([key, label]) =>
        `<a href="/user.html?id=${userId}&tab=${key}" class="${key === tab ? 'active' : ''}">${label}</a>`,
    )
    .join('');

  if (isSelf) renderEditPanel(user);
  await renderList(tab, page, userId);

  /** 关注 / 粉丝名单里的一行：头像 + 昵称 + 账号名 / 简介，右侧是关注按钮 */
  function followUserRow(person) {
    const name = person.display_name || person.username;
    const roleChip =
      person.role === 'admin'
        ? '<span class="chip">管理员</span>'
        : person.role === 'moderator'
          ? '<span class="chip chip-grey">次级管理员</span>'
          : '';
    const toggle =
      !me || me.id === person.id
        ? ''
        : `<button class="btn ${person.following ? 'btn-ghost' : 'btn-primary'} btn-sm"
                   data-follow-toggle="${person.id}" data-following="${person.following ? 1 : 0}">${
                     person.following ? '✓ 已关注' : '＋ 关注'
                   }</button>`;
    return `<div class="fr-row">
      <a href="/user.html?id=${person.id}">${BB.avatar(person, 'avatar-sm')}</a>
      <div class="fr-main">
        <div class="fr-top">
          <a class="fr-name" href="/user.html?id=${person.id}">${BB.esc(name)}</a>${roleChip}
        </div>
        <div class="fr-preview">@${BB.esc(person.username)}${
          person.bio ? ` · ${BB.esc(person.bio)}` : ''
        }</div>
      </div>
      <div class="fr-actions">${toggle}</div>
    </div>`;
  }

  /** 名单里的关注 / 取关按钮：点完把同一用户的所有按钮一起换状态 */
  function bindFollowButtons(root) {
    root.querySelectorAll('[data-follow-toggle]').forEach((button) => {
      button.addEventListener('click', async (event) => {
        event.preventDefault();
        event.stopPropagation();
        const targetId = Number(button.dataset.followToggle);
        const wasFollowing = button.dataset.following === '1';
        button.disabled = true;
        try {
          const res = await BB.api(`/api/users/${targetId}/follow`, {
            method: wasFollowing ? 'DELETE' : 'POST',
          });
          document.querySelectorAll(`[data-follow-toggle="${targetId}"]`).forEach((other) => {
            other.dataset.following = res.following ? '1' : '0';
            other.textContent = res.following ? '✓ 已关注' : '＋ 关注';
            other.className = `btn ${res.following ? 'btn-ghost' : 'btn-primary'} btn-sm`;
            other.disabled = false;
          });
          BB.toast(res.following ? '已关注' : '已取消关注', 'ok');
        } catch (error) {
          button.disabled = false;
          if (error.status === 401) {
            location.href = BB.loginLink();
            return;
          }
          BB.toast(error.message || '操作失败', 'error');
        }
      });
    });
  }

  async function renderList(which, targetPage, id) {
    const host = document.getElementById('userContent');
    if (which === 'following' || which === 'followers') {
      const list = await BB.api(`/api/users/${id}/${which}?page=${targetPage}&per_page=20`);
      const emptyText =
        which === 'following'
          ? isSelf
            ? '还没有关注任何人，在别人的主页点「关注」就会出现在这里'
            : 'TA 还没有关注任何人'
          : isSelf
            ? '还没有粉丝，多发帖、多回复让大家认识你'
            : 'TA 还没有粉丝';
      host.innerHTML = list.users.length
        ? `<div class="user-follow-list">${list.users.map(followUserRow).join('')}</div>`
        : `<div class="empty">${emptyText}</div>`;
      document.getElementById('listHint').textContent = `共 ${list.pagination.total} 人`;
      document.getElementById('pager').innerHTML = BB.pagination(
        list.pagination,
        (target) => `/user.html?id=${id}&tab=${which}&page=${target}`,
      );
      bindFollowButtons(host);
      return;
    }
    if (which === 'likes') {
      const list = await BB.api(`/api/me/likes?page=${targetPage}&per_page=20`);
      host.innerHTML = list.likes.length
        ? `<div class="thread-list">${list.likes
            .map(
              (item) => `
          <div class="thread-row with-snippet">
            ${BB.avatar(item.author, 'avatar-sm')}
            <div class="thread-main">
              <div class="thread-title">
                <a class="row-link" href="/thread.html?id=${item.thread_id}#post-${item.post_id}">${BB.esc(item.thread_title)}</a>
                <span class="chip chip-grey">${item.floor} 楼</span>
              </div>
              <div class="thread-meta">
                ${BB.boardTag(item.board)}
                <span class="dot">·</span>
                <span>${BB.esc(item.author ? item.author.display_name || item.author.username : '未知用户')}</span>
                <span class="dot">·</span>
                <span class="thread-snippet">${BB.esc(item.snippet)}</span>
                <span class="dot">·</span>
                <span>赞于 ${BB.time(item.liked_at)}</span>
              </div>
            </div>
          </div>`,
            )
            .join('')}</div>`
        : '<div class="empty">还没有赞过别人的楼层。帖子里的 👍 会把点赞记录到这里。</div>';
      document.getElementById('listHint').textContent = `共 ${list.pagination.total} 条`;
      document.getElementById('pager').innerHTML = BB.pagination(
        list.pagination,
        (target) => `/user.html?id=${id}&tab=likes&page=${target}`,
      );
      return;
    }
    if (which === 'bookmarks') {
      const list = await BB.api(`/api/me/bookmarks?page=${targetPage}&per_page=20`);
      host.innerHTML = list.threads.length
        ? `<div class="thread-list">${list.threads.map((thread) => BB.threadRow(thread)).join('')}</div>`
        : '<div class="empty">还没有收藏。主题右上角的「☆ 收藏」可以把帖子存到这里。</div>';
      document.getElementById('listHint').textContent = `共 ${list.pagination.total} 条收藏`;
      document.getElementById('pager').innerHTML = BB.pagination(
        list.pagination,
        (target) => `/user.html?id=${id}&tab=bookmarks&page=${target}`,
      );
      return;
    }
    if (which === 'threads') {
      const list = await BB.api(`/api/users/${id}/threads?page=${targetPage}&per_page=20`);
      host.innerHTML = list.threads.length
        ? `<div class="thread-list">${list.threads.map((thread) => BB.threadRow(thread)).join('')}</div>`
        : '<div class="empty">还没有发过主题</div>';
      document.getElementById('listHint').textContent = `共 ${list.pagination.total} 个主题`;
      document.getElementById('pager').innerHTML = BB.pagination(
        list.pagination,
        (target) => `/user.html?id=${id}&tab=threads&page=${target}`,
      );
    } else {
      const list = await BB.api(`/api/users/${id}/posts?page=${targetPage}&per_page=20`);
      host.innerHTML = list.posts.length
        ? `<div class="thread-list">${list.posts
            .map(
              (reply) => `
          <div class="thread-row with-snippet">
            <div class="thread-main">
              <div class="thread-title">
                <a class="row-link" href="/thread.html?id=${reply.thread_id}">回复了「${BB.esc(reply.thread_title)}」</a>
              </div>
              <div class="thread-meta">
                ${BB.boardTag(reply.board)}
                <span class="dot">·</span>
                <span class="thread-snippet">${BB.esc(reply.snippet)}</span>
                <span class="dot">·</span>
                <span>${BB.time(reply.created_at)}</span>
              </div>
            </div>
          </div>`,
            )
            .join('')}</div>`
        : '<div class="empty">还没有回复过别人</div>';
      document.getElementById('listHint').textContent = `共 ${list.pagination.total} 条回复`;
      document.getElementById('pager').innerHTML = BB.pagination(
        list.pagination,
        (target) => `/user.html?id=${id}&tab=replies&page=${target}`,
      );
    }
  }

  function renderEditPanel(currentUser) {
    const host = document.getElementById('editHost');
    // 第三方登录自动创建的账号还没有密码：这里显示「设置密码」，不需要填旧密码
    const hasPassword = currentUser.password_set !== false;
    const passwordPanelHtml = (user) => `
      <section class="card composer hidden" id="passwordPanel" style="margin-top: 16px">
        <h3>${hasPassword ? '修改密码' : '设置密码'}</h3>
        <div id="passwordError"></div>
        <div class="form-row">
          ${
            hasPassword
              ? `<div class="field">
                   <label>当前密码</label>
                   <input class="input" id="currentPassword" type="password" autocomplete="current-password">
                 </div>`
              : ''
          }
          <div class="field">
            <label>${hasPassword ? '新密码' : '密码'}</label>
            <input class="input" id="newPassword" type="password" autocomplete="new-password">
          </div>
        </div>
        <div class="composer-foot">
          <span class="muted">${
            hasPassword
              ? '改完密码后其他设备需要重新登录'
              : `这个账号是用第三方登录创建的，设置密码后也能用账号密码登录（当前账号 @${BB.esc(user.username)}）`
          }</span>
          <button class="btn btn-primary btn-sm" id="savePasswordBtn">${hasPassword ? '更新密码' : '设置密码'}</button>
        </div>
      </section>`;
    host.innerHTML = `
      <section class="card composer hidden" id="editPanel" style="margin-top: 16px">
        <h3>编辑资料</h3>
        <div id="editError"></div>
        <div class="field">
          <label>昵称</label>
          <input class="input" id="displayNameInput" maxlength="24" value="${BB.esc(currentUser.display_name || '')}" placeholder="显示在帖子上的名字">
        </div>
        <div class="field">
          <label>个人简介</label>
          <textarea class="textarea" id="bioInput" maxlength="300" style="min-height: 90px" placeholder="介绍一下自己，比如常玩的版本和整合包">${BB.esc(
            currentUser.bio || '',
          )}</textarea>
        </div>
        <div class="field">
          <label>邮箱（可选，仅用于联系）</label>
          <input class="input" id="emailInput" maxlength="120" value="${BB.esc(currentUser.email || '')}" placeholder="you@example.com">
        </div>
        <div class="composer-foot" style="flex-wrap: wrap">
          <span class="muted">头像 / 封面支持 PNG、JPG、WebP、GIF，上传前可以先拖动裁切</span>
          <label class="btn btn-ghost btn-sm" style="cursor:pointer">
            换头像
            <input type="file" id="avatarInput" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
          </label>
          <label class="btn btn-ghost btn-sm" style="cursor:pointer">
            ${currentUser.cover ? '换封面' : '上传封面'}
            <input type="file" id="coverInputPanel" accept="image/png,image/jpeg,image/webp,image/gif" hidden>
          </label>
          ${currentUser.cover ? '<button class="btn btn-ghost btn-sm" id="removeCoverBtn">删除封面</button>' : ''}
          <button class="btn btn-primary btn-sm" id="saveProfileBtn">保存资料</button>
        </div>
      </section>

      ${passwordPanelHtml(currentUser)}

      <section class="card composer hidden" id="linkedPanel" style="margin-top: 16px">
        <h3>第三方账号</h3>
        <p class="muted" style="margin-bottom: 12px">绑定后可以直接用 GitHub / LittleSkin / 拾木空间 / 微信 / QQ 一键登录方块盒子，不用记密码；微信 / QQ 会打开扫码授权页，扫的就是方块盒子的授权二维码。</p>
        <div id="linkedError"></div>
        <div id="linkedList" class="linked-list"><span class="muted">正在读取…</span></div>
      </section>`;

    document.getElementById('editProfileBtn').addEventListener('click', () => {
      const panel = document.getElementById('editPanel');
      const showing = panel.classList.toggle('hidden');
      const opening = !showing;
      for (const id of ['passwordPanel', 'linkedPanel']) {
        const item = document.getElementById(id);
        if (item) item.classList.toggle('hidden', !opening);
      }
      if (opening) panel.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });

    loadLinkedAccounts();

    document.getElementById('saveProfileBtn').addEventListener('click', async () => {
      const errorHost = document.getElementById('editError');
      try {
        const updated = await BB.api('/api/me', {
          method: 'PATCH',
          body: {
            display_name: document.getElementById('displayNameInput').value,
            bio: document.getElementById('bioInput').value,
            email: document.getElementById('emailInput').value,
          },
        });
        BB.state.me = updated.user;
        BB.toast('资料已保存', 'ok');
        setTimeout(() => location.reload(), 500);
      } catch (error) {
        BB.showError(errorHost, error.message);
      }
    });

    document.getElementById('avatarInput').addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      if (!file) return;
      if (file.size > 8 * 1024 * 1024) {
        BB.toast('图片太大了，请选 8 MB 以内的图片', 'error');
        return;
      }
      // 先让用户拖拽/缩放裁成方形，再上传压缩后的 256px PNG
      const cropped = await BB.cropSquare(file, { size: 256 });
      event.target.value = '';
      if (!cropped) return;
      try {
        await BB.api('/api/me/avatar', {
          method: 'POST',
          raw: true,
          headers: { 'content-type': 'image/png' },
          body: cropped,
        });
        BB.toast('头像已更新', 'ok');
        setTimeout(() => location.reload(), 400);
      } catch (error) {
        BB.toast(error.message, 'error');
      }
    });

    document.getElementById('savePasswordBtn').addEventListener('click', async () => {
      const errorHost = document.getElementById('passwordError');
      const currentInput = document.getElementById('currentPassword');
      const currentPassword = currentInput ? currentInput.value : '';
      const newPassword = document.getElementById('newPassword').value;
      if (newPassword.length < 6) {
        BB.showError(errorHost, '新密码至少 6 位');
        return;
      }
      try {
        await BB.api('/api/me/password', {
          method: 'POST',
          body: { current_password: currentPassword, new_password: newPassword },
        });
        BB.toast(hasPassword ? '密码已更新' : '密码已设置，以后也能用账号密码登录', 'ok');
        if (currentInput) currentInput.value = '';
        document.getElementById('newPassword').value = '';
        setTimeout(() => location.reload(), 600);
      } catch (error) {
        BB.showError(errorHost, error.message);
      }
    });

    /** 第三方账号：列出已绑定 / 可绑定的入口，支持绑定与解除绑定 */
    async function loadLinkedAccounts() {
      const host = document.getElementById('linkedList');
      const errorHost = document.getElementById('linkedError');
      if (!host) return;
      if (errorHost) BB.showError(errorHost, '');
      try {
        const data = await BB.api('/api/me/oauth');
        const providers = (data.providers || []).filter((item) => item.enabled);
        if (!providers.length) {
          host.innerHTML = '<span class="muted">当前站点还没有开启第三方登录。</span>';
          return;
        }
        const linked = new Map((data.links || []).map((item) => [item.provider, item]));
        const next = encodeURIComponent(location.pathname + location.search);
        const badges = { github: 'GH', littleskin: 'LS', shimu: 'SM', wechat: '微', qq: 'QQ' };
        host.innerHTML = providers
          .map((provider) => {
            const link = linked.get(provider.id);
            const badge = badges[provider.id] || provider.name.slice(0, 1);
            return `<div class="linked-row">
              <div class="linked-main">
                <span class="oauth-badge oauth-${BB.esc(provider.id)}">${BB.esc(badge)}</span>
                <div>
                  <b>${BB.esc(provider.name)}</b>
                  <div class="muted">${
                    link
                      ? `已绑定${link.display_name ? `「${BB.esc(link.display_name)}」` : ''}`
                      : '未绑定'
                  }</div>
                </div>
              </div>
              ${
                link
                  ? `<button class="btn btn-ghost btn-sm" data-unlink="${BB.esc(provider.id)}">解除绑定</button>`
                  : `<a class="btn btn-ghost btn-sm" href="/oauth/start/${encodeURIComponent(provider.id)}?bind=1&next=${next}">绑定</a>`
              }
            </div>`;
          })
          .join('');

        host.querySelectorAll('[data-unlink]').forEach((button) => {
          button.addEventListener('click', async () => {
            const provider = button.dataset.unlink;
            button.disabled = true;
            try {
              await BB.api(`/api/me/oauth/${encodeURIComponent(provider)}`, { method: 'DELETE' });
              BB.toast('已解除绑定', 'ok');
              await loadLinkedAccounts();
            } catch (error) {
              BB.showError(errorHost, error.message);
              button.disabled = false;
            }
          });
        });
      } catch (error) {
        BB.showError(errorHost, error.message);
      }
    }

    // 编辑面板里的封面：上传 / 删除
    bindCoverInput('coverInputPanel');
    const removeCoverBtn = document.getElementById('removeCoverBtn');
    if (removeCoverBtn) {
      removeCoverBtn.addEventListener('click', async () => {
        try {
          await BB.api('/api/me/cover', { method: 'DELETE' });
          BB.toast('封面已删除', 'ok');
          setTimeout(() => location.reload(), 400);
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    }
  }

  /** 选图 → 裁成 3:1 横图 → 上传；个人主页封面按钮和编辑面板共用 */
  function bindCoverInput(id) {
    const input = document.getElementById(id);
    if (!input) return;
    input.addEventListener('change', async (event) => {
      const file = event.target.files && event.target.files[0];
      event.target.value = '';
      if (!file) return;
      if (file.size > 12 * 1024 * 1024) {
        BB.toast('图片太大了，请选 12 MB 以内的图片', 'error');
        return;
      }
      const cropped = await BB.cropCover(file);
      if (!cropped) return;
      try {
        await BB.api('/api/me/cover', {
          method: 'POST',
          raw: true,
          headers: { 'content-type': 'image/png' },
          body: cropped,
        });
        BB.toast('封面已更新', 'ok');
        setTimeout(() => location.reload(), 400);
      } catch (error) {
        BB.toast(error.message, 'error');
      }
    });
  }
});
