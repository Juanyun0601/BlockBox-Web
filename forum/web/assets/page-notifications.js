BB.boot(async () => {
  const list = document.getElementById('notifList');
  const hint = document.getElementById('notifHint');
  const readAllButton = document.getElementById('readAllBtn');

  if (!BB.state.me) {
    list.innerHTML = `<div class="empty">登录后才能看到自己的通知。<br><br>
      <a class="btn btn-primary btn-sm" href="${BB.loginLink('/notifications.html')}">去登录</a></div>`;
    readAllButton.style.display = 'none';
    return;
  }

  const page = Math.max(1, Number(BB.param('page') || 1) || 1);
  const data = await BB.api(`/api/notifications?page=${page}&per_page=20`);

  BB.state.unread = data.unread;
  BB.refreshNav();
  hint.textContent = `${data.pagination.total} 组通知，${data.unread} 条未读`;

  const actionText = (item) => {
    if (item.target_kind === 'claim') return '发来一条认领消息';
    if (item.type === 'friend') return '申请加你为好友';
    if (item.type === 'friend_accepted') return '同意了你的好友申请';
    // 订单 / 会员提醒本身就是一句完整的话（标题 + 摘要），不再补「发来一条消息」
    if (item.type === 'system') return item.target_kind === 'admin' ? '发来一条消息' : '';
    if (item.type === 'mention') return '在帖子里提到了你';
    if (item.type === 'reply' && item.target_kind === 'post') return '回复了你的回复';
    return '回复了你的主题';
  };

  const actorsText = (item) => {
    if (!item.actors || item.actors.length === 0) {
      if (item.type === 'system') return item.target_kind === 'admin' ? '管理团队' : '方块盒子';
      return '系统';
    }
    const first = item.actors[0].display_name || item.actors[0].username;
    if (item.actor_count > 1) return `${first} 等 ${item.actor_count} 人`;
    return first;
  };

  // 系统通知点开去哪儿：订单去账单页的「最近订单」，会员说到期去会员中心，其余只在原地读
  const systemPage = { order: '/bills.html#orders', member: '/member.html' };

  list.innerHTML = data.items.length
    ? data.items
        .map((item) => {
          const target = item.thread_id
            ? `/thread.html?id=${item.thread_id}${item.post_id ? `#post-${item.post_id}` : ''}`
            : systemPage[item.target_kind] || null;
          const avatars = (item.actors || [])
            .slice(0, 3)
            .map((actor) => BB.avatar(actor, 'avatar-sm'))
            .join('');
          // 好友申请：通知行里直接同意 / 拒绝（申请已被处理过就不显示按钮）
          const requestId = Number(item.request_id || 0);
          const actions = requestId
            ? `<div class="notif-actions">
                 <button class="btn btn-primary btn-sm" data-accept="${requestId}">同意</button>
                 <button class="btn btn-ghost btn-sm" data-decline="${requestId}">拒绝</button>
               </div>`
            : '';
          return `<div class="notif-row${item.unread ? ' unread' : ''}" data-ids="${item.ids.join(',')}" ${
            target ? `data-href="${target}"` : ''
          }>
            <div class="notif-actors">${avatars || '<span class="avatar avatar-sm" style="background:#9bb39d">🔔</span>'}</div>
            <div class="notif-body">
              <div class="notif-title">
                <a href="${target || '/notifications.html'}">${BB.esc(actorsText(item))}</a>
                <span class="light">${actionText(item)}</span>
                ${item.count > 1 ? `<span class="chip chip-grey">共 ${item.count} 条</span>` : ''}
                ${item.thread_title ? `<span class="light">· 「${BB.esc(item.thread_title)}」</span>` : ''}
              </div>
              ${item.excerpt ? `<div class="notif-excerpt">${BB.esc(item.excerpt)}</div>` : ''}
            </div>
            ${actions}
            ${item.unread ? '<span class="notif-dot"></span>' : ''}
            <span class="notif-time">${BB.time(item.created_at)}</span>
          </div>`;
        })
        .join('')
    : '<div class="empty">还没有通知。别人回复你的主题、回复你的楼层或在帖子里 @ 你，就会出现在这里。</div>';

  document.getElementById('pager').innerHTML = BB.pagination(
    data.pagination,
    (target) => `/notifications.html?page=${target}`,
  );

  document.querySelectorAll('.notif-row').forEach((row) => {
    row.addEventListener('click', async (event) => {
      if (event.target.closest('a') || event.target.closest('button')) return;
      const ids = (row.dataset.ids || '')
        .split(',')
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value > 0);
      try {
        await BB.api('/api/notifications/read', { method: 'POST', body: { ids } });
      } catch {
        /* 标记失败也不影响跳转 */
      }
      if (row.dataset.href) {
        location.href = row.dataset.href;
        return;
      }
      row.classList.remove('unread');
      const dot = row.querySelector('.notif-dot');
      if (dot) dot.remove();
    });
  });

  // 好友申请：在通知行里直接同意 / 拒绝，处理完重拉这一页
  list.addEventListener('click', async (event) => {
    const accept = event.target.closest('[data-accept]');
    const decline = event.target.closest('[data-decline]');
    if (!accept && !decline) return;
    event.preventDefault();
    const button = accept || decline;
    button.disabled = true;
    try {
      if (accept) await BB.api(`/api/friends/requests/${accept.dataset.accept}/accept`, { method: 'POST' });
      else await BB.api(`/api/friends/requests/${decline.dataset.decline}/decline`, { method: 'POST' });
      BB.toast(accept ? '已同意好友申请' : '已拒绝好友申请', 'ok');
    } catch (error) {
      BB.toast(error.message || '操作失败', 'error');
      button.disabled = false;
      return;
    }
    location.reload();
  });

  readAllButton.addEventListener('click', async () => {
    await BB.markAllRead();
    hint.textContent = `${data.pagination.total} 组通知，0 条未读`;
    document.querySelectorAll('.notif-row.unread').forEach((row) => {
      row.classList.remove('unread');
      const dot = row.querySelector('.notif-dot');
      if (dot) dot.remove();
    });
    BB.toast('已全部标为已读', 'ok');
  });
});
