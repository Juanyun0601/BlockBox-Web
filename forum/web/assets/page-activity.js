/* 社区创作激励季 —— 活动详情页 */
BB.boot(async () => {
  const $ = (id) => document.getElementById(id);
  const exact = (value) => Number(value || 0).toLocaleString('zh-CN');

  const statusEl = $('eventStatus');
  const countdownEl = $('eventCountdown');
  const topEl = $('eventTop');
  const mineBody = $('eventMineBody');
  const mineHint = $('eventMineHint');

  let activity = null;
  let timer = null;
  let reloadedAtBoundary = false;

  const KIND_LABEL = {
    post: '帖子',
    question: '问答',
    resource: '资源',
    tutorial: '教程',
    navigation: '导航',
  };

  const STATUS_TEXT = {
    upcoming: '未开始',
    active: '进行中',
    ended: '已结束',
  };

  function statusLabel(info) {
    if (info.status === 'upcoming') {
      const minutes = Math.max(0, Math.round((Number(info.starts_at) * 1000 - Date.now()) / 60000));
      return minutes <= 60
        ? `${STATUS_TEXT.upcoming} · 即将开始`
        : `${STATUS_TEXT.upcoming} · 距开始 ${info.days_to_start || 0} 天`;
    }
    if (info.status === 'ended') return STATUS_TEXT.ended;
    return `${STATUS_TEXT.active} · 还剩 ${info.days_left || 0} 天`;
  }

  function renderStatus(info) {
    statusEl.textContent = statusLabel(info);
    statusEl.classList.toggle('is-active', info.status === 'active');
    statusEl.classList.toggle('is-ended', info.status === 'ended');
  }

  /** 倒计时：未开始倒计时到开始，进行中倒计时到结束，结束后显示已结束 */
  function renderCountdown(info) {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (info.status === 'ended') {
      countdownEl.innerHTML = '<span class="event-count-text">活动已结束，感谢每一位分享的玩家。</span>';
      return;
    }
    const target = info.status === 'upcoming' ? info.starts_at : info.ends_at;
    const prefix = info.status === 'upcoming' ? '距活动开始' : '距活动结束';
    const tick = () => {
      const remain = Math.max(0, Number(target) * 1000 - Date.now());
      const totalSeconds = Math.floor(remain / 1000);
      const days = Math.floor(totalSeconds / 86400);
      const hours = Math.floor((totalSeconds % 86400) / 3600);
      const minutes = Math.floor((totalSeconds % 3600) / 60);
      const seconds = totalSeconds % 60;
      countdownEl.innerHTML = `
        <span class="event-count-text">${prefix}</span>
        <div class="event-count-unit"><b>${days}</b><span>天</span></div>
        <div class="event-count-unit"><b>${String(hours).padStart(2, '0')}</b><span>时</span></div>
        <div class="event-count-unit"><b>${String(minutes).padStart(2, '0')}</b><span>分</span></div>
        <div class="event-count-unit"><b>${String(seconds).padStart(2, '0')}</b><span>秒</span></div>`;
      // 刚好跨过开始 / 结束：把活动状态和统计重新拉一遍
      if (remain <= 0 && !reloadedAtBoundary) {
        reloadedAtBoundary = true;
        setTimeout(load, 800);
      }
    };
    tick();
    timer = setInterval(tick, 1000);
  }

  function renderStats(data) {
    $('eventTotalPoints').textContent = exact(data.stats.total_points);
    $('eventParticipants').textContent = exact(data.stats.participants);
    $('eventThreads').textContent = exact(data.stats.threads);
    $('eventViews').textContent = exact(data.stats.views);
    $('eventDownloads').textContent = exact(data.stats.downloads);
  }

  function renderLeaderboard(rows) {
    if (!rows || !rows.length) {
      topEl.innerHTML = '<div class="event-mine-empty">还没有人上榜，发第一帖就能占住榜首。</div>';
      return;
    }
    topEl.innerHTML = `<div class="event-top-list">${rows
      .map(
        (row) => `<div class="event-top-row">
          <span class="event-top-rank">${row.rank}</span>
          ${BB.avatar(row.user, 'avatar-sm')}
          <span class="event-top-main">
            <a class="event-top-name" href="/user.html?id=${row.user.id}" title="${BB.esc(
              row.user.display_name || row.user.username,
            )}">${BB.esc(row.user.display_name || row.user.username)}</a>
            <span class="event-top-meta">${exact(row.threads)} 个作品</span>
          </span>
          <span class="event-top-points">${exact(row.points)}<i>方块</i></span>
        </div>`,
      )
      .join('')}</div>`;
  }

  function renderMine(me) {
    if (!me) {
      mineHint.textContent = '登录后查看';
      mineBody.innerHTML = `<div class="event-mine-login">
        <p>登录后就能看到这次活动一共拿了多少方块，以及每个作品被看了多少次、被下了多少次。</p>
        <a class="btn btn-primary" href="${BB.loginLink('/activity.html')}">登录 / 注册</a>
      </div>`;
      return;
    }

    mineHint.textContent = me.threads > 0 ? `共 ${exact(me.threads)} 个活动作品` : '还没有活动作品';
    const recent = (me.recent || []).length
      ? `<div class="event-mine-sub">
          <h3>最近到账</h3>
          <div class="event-recent">
            ${me.recent
              .map(
                (row) => `<div class="event-recent-row">
                  <span>${BB.esc(row.note || '活动奖励')}</span>
                  <b>+${exact(row.amount)}</b>
                  <em>${BB.time(row.created_at)}</em>
                </div>`,
              )
              .join('')}
          </div>
        </div>`
      : '';

    const contents = (me.contents || []).length
      ? `<div class="event-mine-sub">
          <h3>我的活动作品</h3>
          <div class="event-mine-list">
            ${me.contents
              .map((item) => {
                const title = item.deleted
                  ? `<span class="event-mine-row-title">${BB.esc(item.title || '已删除的内容')}（已删除）</span>`
                  : `<a class="event-mine-row-title" href="/thread.html?id=${item.thread_id}">${BB.esc(
                      item.title || '未命名内容',
                    )}</a>`;
                return `<div class="event-mine-row">
                  <span class="event-kind kind-${BB.esc(item.kind)}">${BB.esc(
                    item.kind_label || KIND_LABEL[item.kind] || '内容',
                  )}</span>
                  <span class="event-mine-row-main">
                    ${title}
                    <span class="event-mine-row-meta">
                      <span>浏览 ${exact(item.views)}</span>
                      <span>活动浏览 ${exact(item.paid_views)} 次</span>
                      <span>活动下载 ${exact(item.paid_downloads)} 次</span>
                      ${item.board ? `<span>${BB.esc(item.board.name)}</span>` : ''}
                    </span>
                  </span>
                  <span class="event-mine-row-points"><b>+${exact(item.points)}</b><span>方块</span></span>
                </div>`;
              })
              .join('')}
          </div>
        </div>`
      : `<div class="event-mine-empty">活动期间还没有发布作品。<br>
          <a class="btn btn-primary btn-sm" style="margin-top: 12px" href="/new.html">去发第一帖</a>
        </div>`;

    mineBody.innerHTML = `
      <div class="event-mine-summary">
        <div class="event-mine-main"><span>活动总收益</span><b>${exact(me.points)}</b><span>方块</span></div>
        <div class="event-mine-stat"><span>发布奖励</span><b>${exact(me.publish_points)}</b></div>
        <div class="event-mine-stat"><span>浏览奖励</span><b>${exact(me.view_points)}</b></div>
        <div class="event-mine-stat"><span>下载奖励</span><b>${exact(me.download_points)}</b></div>
      </div>
      ${recent}
      ${contents}`;
  }

  async function load() {
    try {
      const data = await BB.api('/api/activity');
      activity = data.activity;
      renderStatus(activity);
      renderCountdown(activity);
      renderStats(data);
      renderLeaderboard(data.leaderboard);
      renderMine(data.me);
    } catch (error) {
      statusEl.textContent = '活动信息加载失败';
      topEl.innerHTML = `<div class="event-mine-empty">${BB.esc(error.message || '稍后再试')}</div>`;
      mineBody.innerHTML = '<div class="event-mine-empty">活动收益加载失败，刷新页面试试。</div>';
    }
  }

  await load();
});
