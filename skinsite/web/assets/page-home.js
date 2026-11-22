BB.boot(async (data) => {
  const site = data.site || BB.state.site || {};
  const stats = data.stats || {};

  document.getElementById('statPlayers').textContent = BB.num(stats.players);
  document.getElementById('statSkins').textContent = BB.num(stats.skins);
  document.getElementById('statPublic').textContent = BB.num(stats.public_skins);
  document.getElementById('statDownloads').textContent = BB.num(stats.downloads);

  const address = `${location.origin}/api/yggdrasil`;
  document.getElementById('serverAddress').textContent = address;
  document.getElementById('serverAddress2').textContent = address;
  const download = document.getElementById('downloadLauncher');
  if (site.launcher) download.href = site.launcher;

  if (BB.state.me) {
    const primary = document.getElementById('heroPrimary');
    primary.href = '/my.html';
    primary.textContent = '进入我的衣柜';
  }

  // 复制按钮
  document.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-copy]');
    if (!button) return;
    const target = document.getElementById(button.dataset.copy);
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target.textContent.trim());
      button.textContent = '已复制';
      setTimeout(() => (button.textContent = '复制'), 1400);
    } catch {
      BB.toast('复制失败，请手动选中复制', 'error');
    }
  });

  // 3D 展示：优先社区最热公开皮肤，没有就展示官方 Steve
  const featured = data.featured || [];
  const presets = data.presets || [];
  const viewer = new SkinViewer(document.getElementById('heroViewer'), {
    model: featured[0]?.model || 'classic',
    autoRotate: true,
    yaw: 0.45,
  });

  function showSkin({ url, model, label }) {
    viewer.setModel(model || 'classic');
    viewer.loadTexture(url, 'skin');
    document.getElementById('heroBadge').textContent = label || '';
  }

  const strip = document.getElementById('presetStrip');
  strip.innerHTML = presets
    .slice(0, 8)
    .map(
      (preset) =>
        `<button class="preset-dot" type="button" data-url="${BB.esc(preset.url)}" data-model="${preset.model}" data-name="${BB.esc(preset.name)}" title="${BB.esc(preset.name)}">
           <canvas data-skin="${BB.esc(preset.url)}" data-size="64"></canvas>
         </button>`,
    )
    .join('');
  BB.paintHeads(strip);
  strip.addEventListener('click', (event) => {
    const dot = event.target.closest('.preset-dot');
    if (!dot) return;
    strip.querySelectorAll('.preset-dot').forEach((item) => item.classList.toggle('active', item === dot));
    showSkin({ url: dot.dataset.url, model: dot.dataset.model, label: dot.dataset.name });
  });

  if (featured.length) {
    showSkin({ url: featured[0].url, model: featured[0].model, label: featured[0].name || '社区皮肤' });
  } else {
    showSkin({ url: '/assets/skins/steve.png', model: 'classic', label: 'Steve' });
  }

  // 精选卡片
  const grid = document.getElementById('featuredGrid');
  function renderFeatured(items) {
    if (!items.length) {
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><b>还没有人公开皮肤</b>去「我的衣柜」上传一张并打开公开分享，就会出现在这里。</div>`;
      return;
    }
    grid.innerHTML = items.map((item) => BB.skinCard(item)).join('');
    BB.bindSkinCards(grid, items, { onApplied: () => BB.toast('已穿上，回到游戏就能看到', 'ok') });
  }
  renderFeatured(featured);

  document.getElementById('shuffleFeatured')?.addEventListener('click', async () => {
    try {
      const res = await BB.api('/api/library?sort=random&page_size=8');
      const items = res.items || [];
      if (!items.length) {
        BB.toast('皮肤库还没有公开皮肤', 'error');
        return;
      }
      renderFeatured(items);
      showSkin({ url: items[0].url, model: items[0].model, label: items[0].name || '社区皮肤' });
      BB.toast('换了一批社区皮肤', 'ok');
    } catch (error) {
      BB.toast(error.message, 'error');
    }
  });
});
