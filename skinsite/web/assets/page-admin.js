BB.boot(async () => {
  const me = BB.state.me;
  const listHost = document.getElementById('reportList');
  const statsHost = document.getElementById('adminStats');
  const seg = document.getElementById('reportStatusSeg');

  if (!me || (me.role !== 'admin' && me.role !== 'moderator')) {
    listHost.innerHTML = `<div class="empty"><b>没有权限</b>只有方块盒子论坛的管理员和次级管理员能进入这个页面。</div>`;
    return;
  }

  const REASONS = {
    sexual: '色情低俗',
    violence: '暴力血腥',
    hate: '辱骂 / 引战',
    ad: '垃圾广告',
    copyright: '盗用他人作品',
    other: '其他',
  };
  let status = 'open';

  async function load() {
    listHost.innerHTML = '<div class="skeleton">正在加载举报…</div>';
    try {
      const data = await BB.api(`/api/admin/reports?status=${encodeURIComponent(status)}`);
      const counts = data.counts || {};
      statsHost.innerHTML = `
        <div class="stat-card"><b>${BB.num(counts.open_reports || 0)}</b><span>待处理举报</span></div>
        <div class="stat-card"><b>${BB.num(counts.public_skins || 0)}</b><span>公开皮肤</span></div>
        <div class="stat-card"><b>${BB.num(counts.comments || 0)}</b><span>评论总数</span></div>
        <div class="stat-card"><b>${BB.num(data.items.length)}</b><span>本页记录</span></div>`;
      render(data.items || []);
    } catch (error) {
      listHost.innerHTML = `<div class="empty"><b>加载失败</b>${BB.esc(error.message)}</div>`;
    }
  }

  function render(items) {
    if (!items.length) {
      listHost.innerHTML = `<div class="empty"><b>没有${status === 'open' ? '待处理的' : ''}举报</b>社区暂时很安静。</div>`;
      return;
    }
    listHost.innerHTML = items
      .map((report) => {
        const texture = report.texture;
        const reporter = report.reporter || {};
        const owner = texture?.owner || {};
        const thumb = texture
          ? texture.kind === 'cape'
            ? `<img src="${BB.esc(texture.url)}" alt="" style="width:48px;height:48px;object-fit:contain;image-rendering:pixelated">`
            : `<canvas data-skin="${BB.esc(texture.url)}" data-size="48"></canvas>`
          : '<span class="muted">已删除</span>';
        return `
          <article class="report-card">
            <div class="report-thumb">${thumb}</div>
            <div class="report-main">
              <div class="report-title">
                ${
                  texture
                    ? `<a class="link" href="/skin.html?id=${texture.id}">${BB.esc(texture.name || '未命名皮肤')}</a>`
                    : '<span class="muted">皮肤已被删除</span>'
                }
                <span class="chip chip-grey">${REASONS[report.reason] || '其他'}</span>
                ${report.status === 'handled' ? '<span class="chip chip-grey">已处理</span>' : '<span class="chip">待处理</span>'}
              </div>
              <div class="small muted">
                举报人 @${BB.esc(reporter.display_name || reporter.username || '玩家')} · ${BB.time(report.created_at)}
                ${owner.player_name ? ` · 作者 @${BB.esc(owner.player_name)}` : ''}
              </div>
              ${report.detail ? `<p class="report-detail">${BB.esc(report.detail)}</p>` : ''}
            </div>
            <div class="report-actions">
              ${
                texture
                  ? `<a class="btn btn-ghost btn-sm" href="/skin.html?id=${texture.id}" target="_blank" rel="noopener">查看</a>`
                  : ''
              }
              ${
                report.status === 'open'
                  ? `
                    <button class="btn btn-ghost btn-sm" type="button" data-action="ignore" data-id="${report.id}">忽略</button>
                    ${texture?.public ? `<button class="btn btn-ghost btn-sm" type="button" data-action="hide" data-id="${report.id}">下架</button>` : ''}
                    ${texture ? `<button class="btn btn-danger btn-sm" type="button" data-action="delete" data-id="${report.id}">删除</button>` : ''}
                  `
                  : ''
              }
            </div>
          </article>`;
      })
      .join('');
    BB.paintHeads(listHost);

    listHost.querySelectorAll('[data-action]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.action;
        const reportId = button.dataset.id;
        if (action === 'delete') {
          const modal = BB.modal({
            title: '删除这件皮肤？',
            body: '<p style="color:var(--ink-2)">删除后作者和所有收藏者都看不到这件皮肤，文件也会一并清理，操作不可撤销。</p>',
            footer:
              '<button class="btn btn-ghost" data-close type="button">取消</button><button class="btn btn-danger" data-confirm type="button">确认删除</button>',
            width: 440,
          });
          modal.root.querySelector('[data-close]').addEventListener('click', modal.close);
          modal.root.querySelector('[data-confirm]').addEventListener('click', async () => {
            modal.close();
            await handle(reportId, action);
          });
          return;
        }
        handle(reportId, action);
      });
    });
  }

  async function handle(reportId, action) {
    try {
      await BB.api(`/api/admin/reports/${reportId}`, { method: 'POST', body: { action } });
      const text = action === 'hide' ? '已下架该皮肤' : action === 'delete' ? '已删除皮肤' : '已忽略举报';
      BB.toast(text, 'ok');
      await load();
    } catch (error) {
      BB.toast(error.message, 'error');
    }
  }

  seg.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-status]');
    if (!button) return;
    status = button.dataset.status;
    seg.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
    load();
  });

  await load();
});
