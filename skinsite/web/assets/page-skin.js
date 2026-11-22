BB.boot(async () => {
  const host = document.getElementById('detailHost');
  const id = Number(BB.param('id')) || 0;
  if (!id) {
    host.innerHTML = `<div class="empty"><b>没有指定皮肤</b>从皮肤库点一件作品进来吧。</div>`;
    return;
  }

  let data;
  try {
    data = await BB.api(`/api/textures/${id}`);
  } catch (error) {
    host.innerHTML = `<div class="empty"><b>找不到这件皮肤</b>${BB.esc(error.message)}</div>`;
    return;
  }

  const texture = data.texture;
  const owner = texture.owner || {};
  const who = owner.player_name || owner.display_name || owner.username || '方块盒子玩家';
  const isMine = !!BB.state.me && (!texture.owner || texture.owner.id === BB.state.me.id);
  const canModerate = BB.state.me && (BB.state.me.role === 'admin' || BB.state.me.role === 'moderator');
  const model = texture.model === 'slim' ? 'Slim' : 'Classic';
  document.title = `${texture.name || '皮肤'} · 方块皮肤站`;

  host.innerHTML = `
    <section class="detail-card panel">
      <div class="detail-viewer-col">
        <div class="viewer-stage detail-stage">
          <canvas id="detailViewer" aria-label="3D 皮肤预览"></canvas>
          <span class="viewer-badge">${texture.kind === 'cape' ? '披风' : model}</span>
          <span class="viewer-hint">拖动旋转 · 滚轮缩放</span>
        </div>
        <div class="viewer-tools">
          <button type="button" data-view="0" class="active">正面</button>
          <button type="button" data-view="-1.5708">左侧</button>
          <button type="button" data-view="3.1416">背面</button>
          <button type="button" data-view="1.5708">右侧</button>
          <button type="button" data-rotate class="active">自动旋转</button>
          <button type="button" data-snapshot>保存预览图</button>
        </div>
      </div>
      <div class="detail-info">
        <div class="detail-title">${BB.esc(texture.name || '未命名皮肤')}</div>
        <div class="detail-owner">
          <span>作者
            ${
              owner.player_name
                ? `<a class="link" href="/profile.html?name=${encodeURIComponent(owner.player_name)}">@${BB.esc(who)}</a>`
                : `@${BB.esc(who)}`
            }
          </span>
          ${isMine ? '<span class="chip chip-grey">我的作品</span>' : ''}
          ${texture.public ? '<span class="chip">已公开</span>' : '<span class="chip chip-grey">仅自己可见</span>'}
        </div>
        <div class="detail-facts">
          <span class="fact">类型 <b>${texture.kind === 'cape' ? '披风' : '皮肤'}</b></span>
          <span class="fact">模型 <b>${texture.kind === 'cape' ? '—' : model}</b></span>
          <span class="fact">点赞 <b data-like-count>${BB.num(texture.likes)}</b></span>
          <span class="fact">收藏 <b data-favorite-count>${BB.num(data.favorite_count || 0)}</b></span>
          <span class="fact">下载 <b>${BB.num(texture.downloads)}</b></span>
          <span class="fact">评论 <b data-comment-count>${BB.num(texture.comments || 0)}</b></span>
          <span class="fact">发布于 <b>${BB.time(texture.created_at)}</b></span>
        </div>
        <p class="detail-desc">${
          texture.kind === 'cape'
            ? '披风会显示在角色背后。穿上后会同步到你的皮肤站账号，用方块盒子登录游戏即可看到。'
            : '使用后会复制到你的衣柜并立即穿上，之后用方块盒子登录游戏时皮肤会自动同步。'
        }</p>
        <div class="btn-row">
          <button class="btn btn-primary" data-use>${isMine ? '立即穿上' : '使用这套皮肤'}</button>
          <a class="btn btn-ghost" href="${BB.esc(texture.url)}?download=1">下载 PNG</a>
          ${
            isMine
              ? ''
              : `<button class="btn btn-ghost" data-like>${texture.liked ? '已点赞' : '点赞'}</button>
                 <button class="btn btn-ghost" data-favorite>${texture.favorited ? '已收藏' : '收藏'}</button>`
          }
          <button class="btn btn-ghost" data-share>分享</button>
        </div>
        <div class="mt-2 small muted">
          ${isMine || !texture.public ? '' : '<button class="copy-btn" type="button" data-report>举报这件皮肤</button>'}
          ${canModerate && !texture.public ? '<span style="margin-left:8px">已下架，作者和管理员仍可查看</span>' : ''}
        </div>
        <div class="error-text" data-error></div>
      </div>
    </section>

    <section class="section" id="relatedSection">
      <div class="section-head">
        <div>
          <h2>同作者的其他作品</h2>
          <p>来自 @${BB.esc(who)} 的公开皮肤。</p>
        </div>
        <a class="btn btn-ghost btn-sm" href="/profile.html?name=${encodeURIComponent(owner.player_name || '')}">查看主页</a>
      </div>
      <div class="skin-grid" id="relatedGrid"></div>
    </section>

    <section class="section panel comments-panel" id="comments">
      <div class="panel-head">
        <h2>评论</h2>
        <span class="small muted" id="commentCount">${BB.num(texture.comments || 0)} 条</span>
      </div>
      <div class="panel-body">
        <div id="commentList"><div class="skeleton">正在加载评论…</div></div>
        <div id="commentComposer"></div>
      </div>
    </section>`;

  // ------------------------------------------------------- 3D 预览
  const viewer = new SkinViewer(document.getElementById('detailViewer'), {
    model: texture.model,
    autoRotate: true,
    yaw: 0.45,
    distance: texture.kind === 'cape' ? 76 : 70,
  });
  if (texture.kind === 'cape') {
    viewer.loadTexture('/assets/skins/steve.png', 'skin');
    viewer.loadTexture(texture.url, 'cape');
  } else {
    viewer.loadTexture(texture.url, 'skin');
  }

  host.querySelectorAll('[data-view]').forEach((button) => {
    button.addEventListener('click', () => {
      host.querySelectorAll('[data-view]').forEach((item) => item.classList.toggle('active', item === button));
      const rotate = host.querySelector('[data-rotate]');
      if (rotate) rotate.classList.remove('active');
      viewer.setView(Number(button.dataset.view));
    });
  });
  host.querySelector('[data-rotate]')?.addEventListener('click', (event) => {
    const button = event.currentTarget;
    const next = !button.classList.contains('active');
    button.classList.toggle('active', next);
    viewer.setAutoRotate(next);
  });
  host.querySelector('[data-snapshot]')?.addEventListener('click', () => {
    const url = viewer.snapshot();
    if (!url) {
      BB.toast('预览图导出失败，换个浏览器试试', 'error');
      return;
    }
    const link = document.createElement('a');
    link.href = url;
    link.download = `${texture.name || 'skin'}-preview.png`;
    link.click();
    BB.toast('预览图已保存', 'ok');
  });

  // ------------------------------------------------------- 操作按钮
  const errorHost = host.querySelector('[data-error]');
  host.querySelector('[data-use]')?.addEventListener('click', async () => {
    if (!BB.state.me) {
      location.href = BB.loginLink();
      return;
    }
    try {
      await BB.api(`/api/textures/${texture.id}/use`, { method: 'POST' });
      BB.toast(texture.kind === 'cape' ? '已设为披风' : '已穿上这套皮肤', 'ok');
    } catch (error) {
      errorHost.textContent = error.message;
    }
  });

  host.querySelector('[data-like]')?.addEventListener('click', async (event) => {
    if (!BB.state.me) {
      location.href = BB.loginLink();
      return;
    }
    const button = event.currentTarget;
    button.disabled = true;
    try {
      const res = await BB.api(`/api/textures/${texture.id}/like`, { method: 'POST' });
      texture.likes = res.likes;
      host.querySelector('[data-like-count]').textContent = BB.num(res.likes);
      button.textContent = res.liked ? '已点赞' : '点赞';
    } catch (error) {
      errorHost.textContent = error.message;
    } finally {
      button.disabled = false;
    }
  });

  const favoriteButton = host.querySelector('[data-favorite]');
  if (favoriteButton) {
    favoriteButton.addEventListener('click', async () => {
      if (!BB.state.me) {
        location.href = BB.loginLink();
        return;
      }
      favoriteButton.disabled = true;
      try {
        const res = await BB.api(`/api/textures/${texture.id}/favorite`, { method: 'POST' });
        texture.favorited = res.favorited;
        favoriteButton.textContent = res.favorited ? '已收藏' : '收藏';
        data.favorite_count = Math.max(0, (data.favorite_count || 0) + (res.favorited ? 1 : -1));
        host.querySelector('[data-favorite-count]').textContent = BB.num(data.favorite_count);
        BB.toast(res.favorited ? '已加入收藏' : '已取消收藏', 'ok');
      } catch (error) {
        errorHost.textContent = error.message;
      } finally {
        favoriteButton.disabled = false;
      }
    });
  }

  host.querySelector('[data-share]')?.addEventListener('click', () => {
    BB.shareLink(`${location.origin}/skin.html?id=${texture.id}`, `${texture.name || '皮肤'} · 方块皮肤站`);
  });
  host.querySelector('[data-report]')?.addEventListener('click', () => {
    if (!BB.state.me) {
      location.href = BB.loginLink();
      return;
    }
    BB.openReport(texture);
  });

  // ------------------------------------------------------- 同作者作品
  const related = data.related || [];
  const relatedGrid = host.querySelector('#relatedGrid');
  if (related.length) {
    relatedGrid.innerHTML = related.map((item) => BB.skinCard(item)).join('');
    BB.bindSkinCards(relatedGrid, related, { onApplied: () => BB.toast('已穿上这套皮肤', 'ok') });
  } else {
    relatedGrid.innerHTML = '<div class="empty" style="grid-column:1/-1"><b>暂时没有其他公开作品</b></div>';
    host.querySelector('#relatedSection').hidden = true;
  }

  // ------------------------------------------------------- 评论
  const commentList = host.querySelector('#commentList');
  const composer = host.querySelector('#commentComposer');
  const commentCount = host.querySelector('#commentCount');

  async function loadComments() {
    try {
      const res = await BB.api(`/api/textures/${texture.id}/comments`);
      const items = res.items || [];
      commentCount.textContent = `${BB.num(res.count || items.length)} 条`;
      host.querySelector('[data-comment-count]').textContent = BB.num(res.count || items.length);
      if (!items.length) {
        commentList.innerHTML = '<div class="empty"><b>还没有评论</b>来说说这件皮肤怎么样吧。</div>';
        return;
      }
      commentList.innerHTML = items
        .map((comment) => {
          const user = comment.user || {};
          const canDelete = BB.state.me && (BB.state.me.id === user.id || canModerate);
          return `
            <div class="comment-item">
              ${BB.avatarHtml(user, 'avatar avatar-sm')}
              <div class="comment-main">
                <div class="comment-head">
                  <b>${BB.esc(user.player_name || user.display_name || user.username || '玩家')}</b>
                  <span class="muted">${BB.time(comment.created_at)}</span>
                  ${canDelete ? `<button class="copy-btn" type="button" data-delete-comment="${comment.id}">删除</button>` : ''}
                </div>
                <p class="comment-content">${BB.esc(comment.content)}</p>
              </div>
            </div>`;
        })
        .join('');
      commentList.querySelectorAll('[data-delete-comment]').forEach((button) => {
        button.addEventListener('click', async () => {
          try {
            await BB.api(`/api/comments/${button.dataset.deleteComment}`, { method: 'DELETE' });
            BB.toast('评论已删除', 'ok');
            await loadComments();
          } catch (error) {
            BB.toast(error.message, 'error');
          }
        });
      });
    } catch (error) {
      commentList.innerHTML = `<div class="empty"><b>评论加载失败</b>${BB.esc(error.message)}</div>`;
    }
  }

  if (!BB.state.me) {
    composer.innerHTML = `<div class="notice">登录后就能评论这件皮肤。<a class="link" href="${BB.loginLink()}">去登录</a></div>`;
  } else {
    composer.innerHTML = `
      <div class="comment-form">
        <textarea id="commentInput" maxlength="300" placeholder="说点什么…"></textarea>
        <div class="comment-form-foot">
          <span class="small muted" id="commentHint">最多 300 字</span>
          <button class="btn btn-primary btn-sm" id="commentSubmit" type="button">发表评论</button>
        </div>
      </div>`;
    const input = composer.querySelector('#commentInput');
    const hint = composer.querySelector('#commentHint');
    input.addEventListener('input', () => {
      hint.textContent = `${input.value.length} / 300`;
    });
    composer.querySelector('#commentSubmit').addEventListener('click', async () => {
      const content = input.value.trim();
      if (!content) {
        BB.toast('先写点内容再发吧', 'error');
        return;
      }
      const button = composer.querySelector('#commentSubmit');
      button.disabled = true;
      try {
        await BB.api(`/api/textures/${texture.id}/comments`, { method: 'POST', body: { content } });
        input.value = '';
        hint.textContent = '最多 300 字';
        BB.toast('评论已发布', 'ok');
        await loadComments();
      } catch (error) {
        BB.toast(error.message, 'error');
      } finally {
        button.disabled = false;
      }
    });
  }

  await loadComments();
});
