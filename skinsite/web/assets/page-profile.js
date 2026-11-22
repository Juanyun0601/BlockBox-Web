BB.boot(async () => {
  const name = BB.param('name') || '';
  const host = document.getElementById('profileHost');
  if (!name) {
    host.innerHTML = `<div class="empty"><b>没有指定玩家</b>从皮肤库或玩家列表点进来，或者直接访问 /profile.html?name=玩家名。</div>`;
    return;
  }

  let profile;
  try {
    const data = await BB.api(`/api/users/${encodeURIComponent(name)}`);
    profile = data.profile;
  } catch (error) {
    host.innerHTML = `<div class="empty"><b>找不到这位玩家</b>${BB.esc(error.message)}。也许对方还没在皮肤站创建角色。</div>`;
    return;
  }

  document.title = `${profile.player_name} · 方块盒子皮肤站`;
  const owner = profile.user || {};
  const likes = (profile.textures || []).reduce((sum, item) => sum + (item.likes || 0), 0);
  const address = `${location.origin}/api/yggdrasil`;
  const isSelf = BB.state.me && BB.state.me.id === profile.user_id;

  host.innerHTML = `
    <section class="profile-hero">
      <div class="viewer-stage">
        <canvas id="profileViewer" aria-label="3D 皮肤预览"></canvas>
        <span class="viewer-hint">拖动旋转 · 滚轮缩放</span>
      </div>
      <div>
        <span class="kicker">PLAYER PROFILE</span>
        <h1 class="profile-name">${BB.esc(profile.player_name)}</h1>
        <div class="profile-sub">
          ${owner.display_name ? `${BB.esc(owner.display_name)} · ` : ''}@${BB.esc(owner.username || '')}
          <span class="chip chip-grey" style="margin-left:6px">${profile.model === 'slim' ? 'Slim' : 'Classic'}</span>
          ${isSelf ? '<span class="chip" style="margin-left:4px">这是你</span>' : ''}
        </div>
        <p class="profile-bio">${profile.about ? BB.esc(profile.about) : '<span class="muted">这位玩家还没有写简介。</span>'}</p>
        <div class="profile-facts">
          <span class="fact"><b>${BB.num(profile.count?.skins || 0)}</b> 皮肤</span>
          <span class="fact"><b>${BB.num(profile.count?.capes || 0)}</b> 披风</span>
          <span class="fact"><b>${BB.num(likes)}</b> 获赞</span>
          <span class="fact">加入于 <b>${BB.datetime(profile.created_at).slice(0, 10)}</b></span>
        </div>
        <div class="btn-row mt-3" style="max-width:460px">
          ${isSelf ? '<a class="btn btn-primary" href="/my.html">管理我的衣柜</a>' : ''}
          <button class="btn btn-ghost" type="button" id="copyServer">复制认证地址</button>
          <button class="btn btn-ghost" type="button" id="shareProfile">分享主页</button>
        </div>
        <div class="code-line mt-2" style="max-width:520px"><code>${BB.esc(address)}</code></div>
      </div>
    </section>

    <section class="section">
      <div class="section-head">
        <div>
          <h2>公开的皮肤</h2>
          <p>${(profile.textures || []).length ? '点开可以预览并直接使用。' : '这位玩家还没有公开分享皮肤。'}</p>
        </div>
        <a class="btn btn-ghost btn-sm" href="/library.html">去皮肤库</a>
      </div>
      <div class="skin-grid" id="profileSkins"></div>
    </section>

    <section class="section" id="capeSection" hidden>
      <div class="section-head">
        <div>
          <h2>公开的披风</h2>
          <p>公开分享的披风作品。</p>
        </div>
      </div>
      <div class="skin-grid" id="profileCapes"></div>
    </section>`;

  const viewer = new SkinViewer(document.getElementById('profileViewer'), {
    model: profile.model,
    autoRotate: true,
    yaw: 0.4,
    distance: 70,
  });
  if (profile.skin) viewer.loadTexture(profile.skin.url, 'skin');
  else viewer.loadTexture('/assets/skins/steve.png', 'skin');
  if (profile.cape) viewer.loadTexture(profile.cape.url, 'cape');

  const grid = document.getElementById('profileSkins');
  const textures = profile.textures || [];
  if (textures.length) {
    grid.innerHTML = textures.map((item) => BB.skinCard(item)).join('');
    BB.bindSkinCards(grid, textures, { onApplied: () => BB.toast('已穿上这套皮肤', 'ok') });
  } else {
    grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><b>暂无公开作品</b>公开分享的皮肤会显示在这里。</div>';
  }

  const capes = profile.capes || [];
  if (capes.length) {
    const capeSection = document.getElementById('capeSection');
    capeSection.hidden = false;
    const capeGrid = document.getElementById('profileCapes');
    capeGrid.innerHTML = capes.map((item) => BB.skinCard(item)).join('');
    BB.bindSkinCards(capeGrid, capes, { onApplied: () => BB.toast('已设为披风', 'ok') });
  }

  document.getElementById('copyServer').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(address);
      BB.toast('认证地址已复制', 'ok');
    } catch {
      BB.toast('复制失败，请手动选中上方地址', 'error');
    }
  });

  document.getElementById('shareProfile').addEventListener('click', () => {
    BB.shareLink(`${location.origin}/profile.html?name=${encodeURIComponent(profile.player_name)}`, `${profile.player_name} · 方块皮肤站`);
  });
});
