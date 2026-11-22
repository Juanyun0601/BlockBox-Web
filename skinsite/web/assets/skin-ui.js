/* 方块盒子皮肤站 · 皮肤卡片、详情弹窗、举报（首页 / 皮肤库 / 玩家主页共用） */
(function () {
  'use strict';
  const BB = window.BB;

  const heartIcon = (size = 14, filled = false) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1-1.1a5.5 5.5 0 0 0-7.8 7.8l1 1.1L12 21l7.8-7.5 1-1.1a5.5 5.5 0 0 0 0-7.8Z"/></svg>`;
  const starIcon = (size = 14, filled = false) =>
    `<svg viewBox="0 0 24 24" width="${size}" height="${size}" fill="${filled ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3 2.7 5.8 6.3.7-4.7 4.3 1.3 6.2L12 17l-5.6 3 1.3-6.2L3 9.5l6.3-.7Z"/></svg>`;
  const downloadIcon = () =>
    '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 21h14"/></svg>';
  const commentIcon = () =>
    '<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a8 8 0 0 1-8 8H7l-4 3V12a8 8 0 0 1 8-8h2a8 8 0 0 1 8 8Z"/></svg>';

  const DEFAULT_ACTIONS = [
    { act: 'apply', label: '穿上' },
    { act: 'public', label: '{public}' },
    { act: 'rename', label: '改名' },
    { act: 'delete', label: '删除', cls: 'danger' },
  ];

  BB.skinCard = function (item, { showOwner = true, manage = false, actions = null } = {}) {
    if (!item) return '';
    const owner = item.owner || {};
    const who = owner.player_name || owner.display_name || owner.username || '方块盒子玩家';
    const model = item.model === 'slim' ? 'Slim' : 'Classic';
    const list = actions || (manage ? DEFAULT_ACTIONS : []);
    const thumb =
      item.kind === 'cape'
        ? `<img src="${BB.esc(item.url)}" alt="${BB.esc(item.name || '披风')}" style="width:74%;height:74%;object-fit:contain;image-rendering:pixelated">`
        : `<canvas data-skin="${BB.esc(item.url)}" data-size="120" aria-hidden="true"></canvas>`;
    return `
      <article class="skin-card" data-id="${item.id}" tabindex="0" role="button" aria-label="${BB.esc(item.name || '未命名皮肤')}">
        <div class="skin-thumb">
          ${thumb}
          <span class="skin-tag">${item.kind === 'cape' ? '披风' : model}</span>
        </div>
        <div class="skin-name">${BB.esc(item.name || '未命名皮肤')}</div>
        <div class="skin-meta">
          ${showOwner ? `<span class="who">@${BB.esc(who)}</span>` : '<span class="who">我的皮肤</span>'}
          <span class="num">
            <span title="点赞">${heartIcon(13)}${BB.num(item.likes)}</span>
            <span title="下载">${downloadIcon()}${BB.num(item.downloads)}</span>
          </span>
        </div>
        ${
          list.length
            ? `<div class="card-actions" data-id="${item.id}">
                 ${list
                   .map((action) => {
                     const label = String(action.label || '').replace('{public}', item.public ? '已公开' : '公开');
                     const extra = action.act === 'public' ? ` data-public="${item.public ? 1 : 0}"` : '';
                     const cls = action.cls ? ` class="${action.cls}"` : '';
                     return `<button type="button" data-act="${action.act}"${extra}${cls}>${BB.esc(label)}</button>`;
                   })
                   .join('')}
               </div>`
            : ''
        }
      </article>`;
  };

  BB.bindSkinCards = function (root, items, options = {}) {
    const list = root.querySelectorAll('.skin-card');
    list.forEach((card) => {
      const id = Number(card.dataset.id);
      const item = items.find((entry) => entry.id === id);
      if (!item) return;
      const open = (event) => {
        if (event && event.target.closest && event.target.closest('.card-actions')) return;
        BB.openSkinDetail(item, options);
      };
      card.addEventListener('click', open);
      card.addEventListener('keydown', (event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          open();
        }
      });
    });
    BB.paintHeads(root);
  };

  /** 复制 / 调用系统分享 */
  BB.shareLink = async (url, title = '方块皮肤站') => {
    try {
      if (navigator.share) {
        await navigator.share({ title, url });
        return;
      }
      await navigator.clipboard.writeText(url);
      BB.toast('链接已复制', 'ok');
    } catch (error) {
      if (error && error.name === 'AbortError') return;
      BB.toast('复制失败，请手动复制地址栏', 'error');
    }
  };

  /** 举报弹窗 */
  BB.openReport = function (item, onDone) {
    const reasons = [
      ['sexual', '色情低俗'],
      ['violence', '暴力血腥'],
      ['hate', '辱骂 / 引战'],
      ['ad', '垃圾广告'],
      ['copyright', '盗用他人作品'],
      ['other', '其他'],
    ];
    const body = `
      <div class="field">
        <label>举报原因</label>
        <div class="radio-row">
          ${reasons
            .map(
              ([value, label], index) =>
                `<label class="radio-pill"><input type="radio" name="reportReason" value="${value}" ${index === 0 ? 'checked' : ''}> ${label}</label>`,
            )
            .join('')}
        </div>
      </div>
      <div class="field">
        <label>补充说明（可选）</label>
        <textarea id="reportDetail" maxlength="200" placeholder="说明一下问题，方便管理员处理…"></textarea>
      </div>
      <div class="error-text" id="reportError"></div>`;
    const modal = BB.modal({
      title: '举报这件皮肤',
      body,
      footer:
        '<button class="btn btn-ghost" data-close type="button">取消</button><button class="btn btn-danger" data-submit type="button">提交举报</button>',
      width: 520,
    });
    modal.root.querySelector('[data-close]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-submit]').addEventListener('click', async () => {
      const button = modal.root.querySelector('[data-submit]');
      const errorHost = modal.root.querySelector('#reportError');
      const reason = modal.root.querySelector('input[name="reportReason"]:checked')?.value || 'other';
      const detail = modal.root.querySelector('#reportDetail').value.trim();
      button.disabled = true;
      try {
        await BB.api(`/api/textures/${item.id}/report`, { method: 'POST', body: { reason, detail } });
        modal.close();
        BB.toast('举报已提交，管理员会尽快处理', 'ok');
        if (onDone) onDone();
      } catch (error) {
        errorHost.textContent = error.message;
        button.disabled = false;
      }
    });
  };

  BB.openSkinDetail = function (item, { onApplied, onChanged } = {}) {
    const model = item.model === 'slim' ? 'Slim' : 'Classic';
    const owner = item.owner || {};
    const who = owner.player_name || owner.display_name || owner.username || '方块盒子玩家';
    const isMine = !!BB.state.me && (!item.owner || item.owner.id === BB.state.me.id);
    const body = `
      <div class="skin-detail">
        <div>
          <div class="viewer-stage">
            <canvas class="detail-viewer" aria-label="3D 皮肤预览"></canvas>
            <span class="viewer-hint">拖动旋转 · 滚轮缩放</span>
          </div>
        </div>
        <div>
          <div class="detail-title">${BB.esc(item.name || '未命名皮肤')}</div>
          <div class="detail-owner">
            ${who ? `<span>作者 <b>@${BB.esc(who)}</b></span>` : ''}
            ${isMine ? '<span class="chip chip-grey">我的皮肤</span>' : ''}
            ${item.comments ? `<span class="muted small">${commentIcon()} ${BB.num(item.comments)} 条评论</span>` : ''}
          </div>
          <div class="detail-facts">
            <span class="fact">类型 <b>${item.kind === 'cape' ? '披风' : '皮肤'}</b></span>
            <span class="fact">模型 <b>${item.kind === 'cape' ? '—' : model}</b></span>
            <span class="fact">点赞 <b data-like-count>${BB.num(item.likes)}</b></span>
            <span class="fact">下载 <b>${BB.num(item.downloads)}</b></span>
            <span class="fact">发布于 <b>${BB.time(item.created_at)}</b></span>
          </div>
          <p class="detail-desc">${
            item.kind === 'cape'
              ? '披风会显示在角色背后，进入支持披风的服务器或使用支持披风的客户端就能看到。'
              : '点击「使用这套皮肤」会复制到你的衣柜并立即穿上；之后用方块盒子登录游戏时，皮肤会自动同步。'
          }</p>
          <div class="btn-row">
            <button class="btn btn-primary" data-use>${isMine ? '立即穿上' : '使用这套皮肤'}</button>
            <a class="btn btn-ghost" href="${BB.esc(item.url)}?download=1" data-download>${downloadIcon()} 下载 PNG</a>
            ${
              isMine
                ? ''
                : `<button class="btn btn-ghost" data-like>${heartIcon(15)} 点赞</button>
                   <button class="btn btn-ghost" data-favorite>${starIcon(15, item.favorited)} ${item.favorited ? '已收藏' : '收藏'}</button>`
            }
            <button class="btn btn-ghost" data-share>分享</button>
          </div>
          <div class="mt-2">
            <a class="link small" href="/skin.html?id=${item.id}">查看完整详情和评论 →</a>
            ${isMine || !item.public ? '' : '<button class="copy-btn" type="button" data-report style="margin-left:10px">举报</button>'}
          </div>
          <div class="error-text" data-error></div>
        </div>
      </div>`;

    let viewer = null;
    const modal = BB.modal({
      title: '皮肤详情',
      body,
      width: 780,
      onClose: () => {
        if (viewer) viewer.dispose();
      },
    });
    const canvas = modal.root.querySelector('.detail-viewer');
    viewer = new window.SkinViewer(canvas, { model: item.model, autoRotate: true, yaw: 0.4 });
    if (item.kind === 'cape') {
      viewer.loadTexture('/assets/skins/steve.png', 'skin');
      viewer.loadTexture(item.url, 'cape');
    } else {
      viewer.loadTexture(item.url, 'skin');
    }

    const errorHost = modal.root.querySelector('[data-error]');
    const likeButton = modal.root.querySelector('[data-like]');
    const useButton = modal.root.querySelector('[data-use]');

    if (likeButton) {
      let liked = !!item.liked;
      const render = () => {
        likeButton.classList.toggle('btn-primary', liked);
        likeButton.classList.toggle('btn-ghost', !liked);
        likeButton.innerHTML = `${heartIcon(15)} ${liked ? '已点赞' : '点赞'}`;
        const count = modal.root.querySelector('[data-like-count]');
        if (count) count.textContent = BB.num(item.likes);
      };
      render();
      likeButton.addEventListener('click', async () => {
        if (!BB.state.me) {
          location.href = BB.loginLink();
          return;
        }
        likeButton.disabled = true;
        try {
          const res = await BB.api(`/api/textures/${item.id}/like`, { method: 'POST' });
          item.likes = res.likes;
          liked = res.liked;
          render();
          if (onChanged) onChanged();
        } catch (error) {
          errorHost.textContent = error.message;
        } finally {
          likeButton.disabled = false;
        }
      });
    }

    const favoriteButton = modal.root.querySelector('[data-favorite]');
    if (favoriteButton) {
      let favorited = !!item.favorited;
      const render = () => {
        favoriteButton.classList.toggle('btn-primary', favorited);
        favoriteButton.classList.toggle('btn-ghost', !favorited);
        favoriteButton.innerHTML = `${starIcon(15, favorited)} ${favorited ? '已收藏' : '收藏'}`;
      };
      render();
      favoriteButton.addEventListener('click', async () => {
        if (!BB.state.me) {
          location.href = BB.loginLink();
          return;
        }
        favoriteButton.disabled = true;
        try {
          const res = await BB.api(`/api/textures/${item.id}/favorite`, { method: 'POST' });
          favorited = res.favorited;
          item.favorited = favorited;
          render();
          BB.toast(favorited ? '已加入收藏' : '已取消收藏', 'ok');
          if (onChanged) onChanged();
        } catch (error) {
          errorHost.textContent = error.message;
        } finally {
          favoriteButton.disabled = false;
        }
      });
    }

    useButton.addEventListener('click', async () => {
      if (!BB.state.me) {
        location.href = BB.loginLink();
        return;
      }
      useButton.disabled = true;
      useButton.textContent = '正在穿上…';
      try {
        await BB.api(`/api/textures/${item.id}/use`, { method: 'POST' });
        BB.toast(item.kind === 'cape' ? '已设为披风' : '已穿上这套皮肤', 'ok');
        modal.close();
        if (onApplied) onApplied();
      } catch (error) {
        errorHost.textContent = error.message;
        useButton.disabled = false;
        useButton.textContent = isMine ? '立即穿上' : '使用这套皮肤';
      }
    });

    modal.root.querySelector('[data-share]')?.addEventListener('click', () => {
      BB.shareLink(`${location.origin}/skin.html?id=${item.id}`, `${item.name || '皮肤'} · 方块皮肤站`);
    });
    modal.root.querySelector('[data-report]')?.addEventListener('click', () => {
      if (!BB.state.me) {
        location.href = BB.loginLink();
        return;
      }
      BB.openReport(item);
    });
    modal.root.querySelector('[data-download]')?.addEventListener('click', () => {
      BB.toast('开始下载皮肤文件', 'ok');
    });
    return modal;
  };
})();
