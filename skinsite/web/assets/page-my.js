BB.boot(async () => {
  let data = await BB.api('/api/me');
  if (!data || !data.user) {
    location.replace(`/login?next=${encodeURIComponent('/my.html')}`);
    return;
  }

  const state = {
    user: data.user,
    profile: data.profile,
    textures: data.textures || [],
    capes: data.capes || [],
    presets: data.presets || [],
    favorites: [],
    history: [],
    tab: 'skin',
  };

  try {
    const [favorites, history] = await Promise.all([
      BB.api('/api/me/favorites'),
      BB.api('/api/me/history'),
    ]);
    state.favorites = favorites.items || [];
    state.history = history.items || [];
  } catch {
    /* 收藏 / 历史拿不到不影响衣柜主功能 */
  }

  const meCard = document.getElementById('meCard');
  const grid = document.getElementById('wardrobeGrid');
  const hint = document.getElementById('wardrobeHint');
  const dropzone = document.getElementById('dropzone');

  // ---------------------------------------------------------- 左侧资料卡
  meCard.innerHTML = `
    <div class="me-avatar" id="meAvatar"></div>
    <h2 id="meName">—</h2>
    <div class="uname" id="meUname">—</div>
    <div class="uuid mono" id="meUuid" title="角色的 UUID 固定不变，改玩家名不会换 UUID">—</div>
    <div class="notice" id="meNameNotice" hidden style="margin-top:10px">
      <b>还没设置角色名</b>
      <div class="small" style="margin:4px 0 6px">现在用的是系统按昵称拼的自动名，进游戏会显示成下划线。</div>
      <div class="uuid mono" id="meNameAuto" style="margin-bottom:8px"></div>
      <button class="btn btn-primary btn-sm" id="meNameSetBtn" type="button">设置角色名</button>
    </div>
    <div class="current-viewer"><canvas id="meViewer" aria-label="当前皮肤预览"></canvas></div>
    <div class="btn-row mt-2">
      <button class="btn btn-primary btn-sm" id="editProfileBtn" type="button">编辑资料</button>
      <a class="btn btn-ghost btn-sm" id="publicProfileLink" href="#" target="_blank" rel="noopener">公开主页</a>
      <a class="btn btn-ghost btn-sm" href="/logout" title="退出后论坛账号也会一起退出">退出</a>
    </div>
    <div class="me-stats">
      <div><b id="meSkinCount">0</b><span>皮肤</span></div>
      <div><b id="meCapeCount">0</b><span>披风</span></div>
      <div><b id="meLikeCount">0</b><span>获赞</span></div>
    </div>
    <p class="small muted" style="margin-top:10px">皮肤站账号与方块盒子论坛账号绑定，论坛登录后这里自动就是登录状态。</p>`;

  const viewer = new SkinViewer(document.getElementById('meViewer'), {
    model: state.profile.model,
    autoRotate: true,
    yaw: 0.35,
    distance: 70,
  });

  function updateCard() {
    const profile = state.profile;
    const user = state.user;
    // 玩家名还是自动拼的（一长串下划线）时，卡片标题先用论坛昵称，并给一条「还没设置角色名」的提示
    const needsName = !!profile.needs_name;
    const name = needsName
      ? user.display_name || user.username
      : profile.player_name || user.display_name || user.username;
    document.getElementById('meAvatar').innerHTML = BB.avatarHtml(user, '');
    document.getElementById('meName').textContent = name;
    document.getElementById('meUname').textContent = `@${user.username} · 论坛账号`;
    document.getElementById('meUuid').textContent = profile.player_uuid;
    document.getElementById('meUuid').title = `UUID：${profile.player_uuid}`;
    const notice = document.getElementById('meNameNotice');
    if (notice) {
      notice.hidden = !needsName;
      if (needsName) document.getElementById('meNameAuto').textContent = profile.player_name || '';
    }
    document.getElementById('publicProfileLink').href = `/profile.html?name=${encodeURIComponent(profile.player_name)}`;
    document.getElementById('meSkinCount').textContent = profile.count?.skins || 0;
    document.getElementById('meCapeCount').textContent = profile.count?.capes || 0;
    const likes = [...state.textures, ...state.capes].reduce((sum, item) => sum + (item.likes || 0), 0);
    document.getElementById('meLikeCount').textContent = likes;
    viewer.setModel(profile.model);
    if (profile.skin) viewer.loadTexture(profile.skin.url, 'skin');
    else viewer.loadTexture('/assets/skins/steve.png', 'skin');
    if (profile.cape) viewer.loadTexture(profile.cape.url, 'cape');
    else viewer.loadTexture('', 'cape');
  }

  // ---------------------------------------------------------- 衣柜列表
  function tabItems() {
    if (state.tab === 'cape') return state.capes;
    if (state.tab === 'preset') return [];
    if (state.tab === 'favorite') return state.favorites;
    if (state.tab === 'history') return state.history;
    return state.textures;
  }

  function renderWardrobe() {
    const items = tabItems();
    document.querySelectorAll('#wardrobeTabs button').forEach((button) => {
      button.classList.toggle('active', button.dataset.tab === state.tab);
    });
    const labels = {
      skin: `皮肤`,
      cape: `披风`,
      favorite: `收藏`,
      history: `最近使用`,
    };
    hint.textContent =
      state.tab === 'preset'
        ? '官方内置皮肤，点一下就能穿'
        : `${items.length} 件${labels[state.tab] || '皮肤'}`;

    if (state.tab === 'preset') {
      grid.innerHTML = state.presets
        .map(
          (preset) => `
          <article class="skin-card" data-preset="${BB.esc(preset.key)}" tabindex="0" role="button" aria-label="${BB.esc(preset.name)}">
            <div class="skin-thumb">
              <canvas data-skin="${BB.esc(preset.url)}" data-size="120" aria-hidden="true"></canvas>
              <span class="skin-tag">${preset.model === 'slim' ? 'Slim' : 'Classic'}</span>
            </div>
            <div class="skin-name">${BB.esc(preset.name)}</div>
            <div class="skin-meta"><span class="who">官方预设 · ${BB.esc(preset.desc)}</span></div>
          </article>`,
        )
        .join('');
      BB.paintHeads(grid);
      return;
    }

    if (!items.length) {
      const empty = {
        skin: ['衣柜还是空的', '点上面的虚线框上传一张皮肤（64×64），或者去「官方预设」里先挑一个。'],
        cape: ['还没有披风', '点上面的虚线框上传一张披风（64×32 / 22×17）。'],
        favorite: ['收藏夹是空的', '在皮肤库或别人主页看到喜欢的皮肤，点开详情点「收藏」就会出现在这里。'],
        history: ['还没有使用记录', '每次穿上皮肤或披风都会记在这里，方便随时换回来。'],
      }[state.tab] || ['这里还是空的', ''];
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><b>${empty[0]}</b>${empty[1]}</div>`;
      return;
    }

    const actions =
      state.tab === 'favorite'
        ? [{ act: 'unfavorite', label: '取消收藏' }]
        : state.tab === 'history'
          ? [{ act: 'apply', label: '再穿上' }]
          : null;
    grid.innerHTML = items
      .map((item) =>
        BB.skinCard(item, {
          showOwner: state.tab === 'favorite' || state.tab === 'history',
          manage: !actions,
          actions,
        }),
      )
      .join('');
    BB.bindSkinCards(grid, items, { onApplied: () => refreshProfileOnly() });
  }

  async function reload() {
    const [fresh, favorites, history] = await Promise.all([
      BB.api('/api/me'),
      BB.api('/api/me/favorites').catch(() => ({ items: [] })),
      BB.api('/api/me/history').catch(() => ({ items: [] })),
    ]);
    if (!fresh.user) return;
    Object.assign(state, {
      user: fresh.user,
      profile: fresh.profile,
      textures: fresh.textures || [],
      capes: fresh.capes || [],
      presets: fresh.presets || [],
      favorites: favorites.items || [],
      history: history.items || [],
    });
    updateCard();
    renderWardrobe();
  }

  async function refreshProfileOnly() {
    const [fresh, history] = await Promise.all([
      BB.api('/api/me'),
      BB.api('/api/me/history').catch(() => ({ items: [] })),
    ]);
    state.profile = fresh.profile;
    state.textures = fresh.textures || [];
    state.capes = fresh.capes || [];
    state.history = history.items || [];
    updateCard();
    if (state.tab === 'history') renderWardrobe();
  }

  // ---------------------------------------------------------- 衣柜卡片操作
  grid.addEventListener('click', async (event) => {
    const presetCard = event.target.closest('[data-preset]');
    if (presetCard) {
      if (event.target.closest('.card-actions')) return;
      try {
        await BB.api(`/api/presets/${encodeURIComponent(presetCard.dataset.preset)}/use`, { method: 'POST' });
        BB.toast('已穿上官方预设皮肤', 'ok');
        await reload();
      } catch (error) {
        BB.toast(error.message, 'error');
      }
      return;
    }

    const button = event.target.closest('[data-act]');
    if (!button) return;
    event.stopPropagation();
    const id = Number(button.closest('.card-actions')?.dataset.id);
    const item = [...state.textures, ...state.capes, ...state.favorites, ...state.history].find(
      (entry) => entry.id === id,
    );
    if (!item) return;

    if (button.dataset.act === 'unfavorite') {
      button.disabled = true;
      try {
        await BB.api(`/api/textures/${id}/favorite`, { method: 'POST' });
        state.favorites = state.favorites.filter((entry) => entry.id !== id);
        if (state.tab === 'favorite') renderWardrobe();
        BB.toast('已取消收藏', 'ok');
      } catch (error) {
        BB.toast(error.message, 'error');
        button.disabled = false;
      }
      return;
    }

    if (button.dataset.act === 'apply') {
      button.disabled = true;
      try {
        await BB.api(`/api/textures/${id}/apply`, { method: 'POST' });
        BB.toast(item.kind === 'cape' ? '已设为披风' : '已穿上这套皮肤', 'ok');
        await refreshProfileOnly();
      } catch (error) {
        BB.toast(error.message, 'error');
      } finally {
        button.disabled = false;
      }
      return;
    }

    if (button.dataset.act === 'public') {
      const next = button.dataset.public !== '1';
      button.disabled = true;
      try {
        await BB.api(`/api/textures/${id}`, { method: 'PATCH', body: { public: next } });
        item.public = next;
        BB.toast(next ? '已公开分享到皮肤库' : '已设为仅自己可见', 'ok');
        renderWardrobe();
      } catch (error) {
        BB.toast(error.message, 'error');
        button.disabled = false;
      }
      return;
    }

    if (button.dataset.act === 'rename') {
      openRename(item);
      return;
    }

    if (button.dataset.act === 'delete') {
      const modal = BB.modal({
        title: '删除这件皮肤？',
        body: `<p style="color:var(--ink-2)">删除后它会从你的衣柜里移除；如果已经设为当前皮肤，角色会回到默认皮肤。这个操作不能撤销。</p>`,
        footer: '<button class="btn btn-ghost" data-close type="button">再想想</button><button class="btn btn-danger" data-confirm type="button">删除</button>',
        width: 460,
      });
      modal.root.querySelector('[data-close]').addEventListener('click', modal.close);
      modal.root.querySelector('[data-confirm]').addEventListener('click', async () => {
        try {
          await BB.api(`/api/textures/${id}`, { method: 'DELETE' });
          modal.close();
          BB.toast('已删除', 'ok');
          await reload();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    }
  });

  function openRename(item) {
    const modal = BB.modal({
      title: '给皮肤改个名字',
      body: `<div class="field"><label>名称</label><input type="text" id="renameInput" maxlength="40" value="${BB.esc(item.name)}"></div>`,
      footer: '<button class="btn btn-ghost" data-close type="button">取消</button><button class="btn btn-primary" data-save type="button">保存</button>',
      width: 420,
    });
    const input = modal.root.querySelector('#renameInput');
    input.focus();
    input.select();
    modal.root.querySelector('[data-close]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-save]').addEventListener('click', async () => {
      try {
        await BB.api(`/api/textures/${item.id}`, { method: 'PATCH', body: { name: input.value.trim() } });
        item.name = input.value.trim();
        modal.close();
        renderWardrobe();
        BB.toast('名称已更新', 'ok');
      } catch (error) {
        BB.toast(error.message, 'error');
      }
    });
  }

  // ---------------------------------------------------------- 首次起名 / 资料更新
  // 起名弹窗（core.js 的首次进入提示 / 卡片上的「设置角色名」）保存成功后广播，
  // 资料卡跟着换名字、提示条自己收起来，不用整页刷新
  window.addEventListener('bb:profile-updated', (event) => {
    const profile = event.detail && event.detail.profile;
    if (!profile) return;
    state.profile = profile;
    updateCard();
  });

  document.getElementById('meNameSetBtn').addEventListener('click', () => {
    BB.promptPlayerName({ onDone: (result) => result && reload() });
  });

  // ---------------------------------------------------------- 编辑资料
  document.getElementById('editProfileBtn').addEventListener('click', () => {
    const profile = state.profile;
    const modal = BB.modal({
      title: '编辑资料',
      body: `
        <div class="field">
          <label>玩家名（Minecraft 内显示的名字）</label>
          <input type="text" id="editName" maxlength="16" value="${BB.esc(profile.player_name)}" autocomplete="off">
          <div class="hint">只能包含字母、数字、下划线，3–16 位。改名不会改变 UUID。</div>
        </div>
        <div class="field">
          <label>默认模型</label>
          <div class="radio-row">
            <label class="radio-pill"><input type="radio" name="model" value="classic" ${profile.model === 'classic' ? 'checked' : ''}> Classic（4 像素手臂）</label>
            <label class="radio-pill"><input type="radio" name="model" value="slim" ${profile.model === 'slim' ? 'checked' : ''}> Slim（3 像素手臂）</label>
          </div>
        </div>
        <div class="field">
          <label>一句话简介（可选）</label>
          <textarea id="editAbout" maxlength="200" placeholder="介绍一下自己，或说说喜欢的皮肤风格…">${BB.esc(profile.about || '')}</textarea>
        </div>
        <div class="error-text" id="editError"></div>`,
      footer: '<button class="btn btn-ghost" data-close type="button">取消</button><button class="btn btn-primary" data-save type="button">保存</button>',
      width: 560,
    });
    modal.root.querySelector('[data-close]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-save]').addEventListener('click', async () => {
      const errorHost = modal.root.querySelector('#editError');
      errorHost.textContent = '';
      const model = modal.root.querySelector('input[name="model"]:checked')?.value || 'classic';
      try {
        const res = await BB.api('/api/profile', {
          method: 'POST',
          body: {
            player_name: modal.root.querySelector('#editName').value.trim(),
            model,
            about: modal.root.querySelector('#editAbout').value.trim(),
          },
        });
        state.profile = res.profile;
        modal.close();
        updateCard();
        BB.toast('资料已保存', 'ok');
      } catch (error) {
        errorHost.textContent = error.message;
      }
    });
  });

  // ---------------------------------------------------------- 上传
  async function handleFile(file) {
    if (!file) return;
    if (file.size > 1024 * 1024) {
      BB.toast('图片不能超过 1 MB', 'error');
      return;
    }
    let size;
    try {
      size = await BB.pngSize(file);
    } catch (error) {
      BB.toast(error.message, 'error');
      return;
    }
    const okSkin = (size.width === 64 && size.height === 64) || (size.width === 64 && size.height === 32);
    const okCape = (size.width === 64 && size.height === 32) || (size.width === 64 && size.height === 64) || (size.width === 22 && size.height === 17);
    if (!okSkin && !okCape) {
      BB.toast('不支持的尺寸：皮肤需要 64×64 / 64×32，披风需要 64×32 / 64×64 / 22×17', 'error');
      return;
    }
    openUpload(file, size, okSkin ? 'skin' : 'cape');
  }

  async function openUpload(file, size, defaultKind) {
    const dataUrl = await BB.readAsDataURL(file);
    const baseName = file.name.replace(/\.png$/i, '').slice(0, 40) || '我的皮肤';
    const modal = BB.modal({
      title: '上传到衣柜',
      body: `
        <div class="upload-preview">
          <div class="viewer-stage">
            <canvas id="uploadViewer" aria-label="上传预览"></canvas>
            <span class="viewer-hint">拖动看看效果</span>
          </div>
          <div>
            <div class="field">
              <label>用途</label>
              <div class="radio-row">
                <label class="radio-pill"><input type="radio" name="kind" value="skin" ${defaultKind === 'skin' ? 'checked' : ''}> 皮肤</label>
                <label class="radio-pill"><input type="radio" name="kind" value="cape" ${defaultKind === 'cape' ? 'checked' : ''}> 披风</label>
              </div>
              <div class="hint">${size.width}×${size.height} 像素</div>
            </div>
            <div class="field">
              <label>名称</label>
              <input type="text" id="uploadName" maxlength="40" value="${BB.esc(baseName)}">
            </div>
            <div class="field" id="modelField">
              <label>皮肤模型</label>
              <div class="radio-row">
                <label class="radio-pill"><input type="radio" name="skinModel" value="classic" checked> Classic</label>
                <label class="radio-pill"><input type="radio" name="skinModel" value="slim" ${size.height === 32 ? 'disabled' : ''}> Slim</label>
              </div>
              <div class="hint" id="modelHint">${size.height === 32 ? '64×32 的旧版皮肤只能使用 Classic 模型' : 'Slim 是 3 像素手臂，适合 Alex 风格的角色'}</div>
            </div>
            <div class="field">
              <label style="display:flex;align-items:center;gap:8px;font-weight:600">
                <input type="checkbox" id="uploadPublic" style="width:auto;accent-color:var(--brand)"> 公开分享到皮肤库
              </label>
              <div class="hint">公开后其他玩家可以预览和使用；随时可以再改成仅自己可见。</div>
            </div>
            <div class="field">
              <label style="display:flex;align-items:center;gap:8px;font-weight:600">
                <input type="checkbox" id="applyNow" checked style="width:auto;accent-color:var(--brand)"> 上传后立即穿上
              </label>
            </div>
            <div class="error-text" id="uploadError"></div>
          </div>
        </div>`,
      footer: '<button class="btn btn-ghost" data-close type="button">取消</button><button class="btn btn-primary" data-upload type="button">上传</button>',
      width: 720,
      onClose: () => uploadViewer.dispose(),
    });

    const uploadViewer = new SkinViewer(modal.root.querySelector('#uploadViewer'), {
      model: size.height === 32 ? 'classic' : 'classic',
      autoRotate: true,
      yaw: 0.3,
    });
    let kind = defaultKind;
    function refreshPreview() {
      if (kind === 'cape') {
        uploadViewer.loadTexture('/assets/skins/steve.png', 'skin');
        uploadViewer.loadTexture(dataUrl, 'cape');
        modal.root.querySelector('#modelField').hidden = true;
      } else {
        uploadViewer.loadTexture(dataUrl, 'skin');
        modal.root.querySelector('#modelField').hidden = false;
      }
    }
    refreshPreview();

    modal.root.querySelectorAll('input[name="kind"]').forEach((input) => {
      input.addEventListener('change', () => {
        kind = input.value;
        refreshPreview();
      });
    });

    modal.root.querySelectorAll('input[name="skinModel"]').forEach((input) => {
      input.addEventListener('change', () => {
        if (input.checked) uploadViewer.setModel(input.value);
      });
    });

    modal.root.querySelector('[data-close]').addEventListener('click', modal.close);
    modal.root.querySelector('[data-upload]').addEventListener('click', async () => {
      const errorHost = modal.root.querySelector('#uploadError');
      const button = modal.root.querySelector('[data-upload]');
      errorHost.textContent = '';
      const name = modal.root.querySelector('#uploadName').value.trim();
      const isPublic = modal.root.querySelector('#uploadPublic').checked;
      const applyNow = modal.root.querySelector('#applyNow').checked;
      const model = modal.root.querySelector('input[name="skinModel"]:checked')?.value || 'classic';
      if (kind === 'cape' && !(size.width === 64 && size.height === 32) && !(size.width === 64 && size.height === 64) && !(size.width === 22 && size.height === 17)) {
        errorHost.textContent = '披风需要 64×32、64×64 或 22×17 像素';
        return;
      }
      button.disabled = true;
      button.textContent = '上传中…';
      try {
        const params = new URLSearchParams({
          kind,
          model: kind === 'cape' ? 'classic' : model,
          name,
          public: isPublic ? '1' : '0',
        });
        const res = await fetch(`/api/textures?${params.toString()}`, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: file,
          credentials: 'same-origin',
        });
        const payload = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(payload.error || '上传失败');
        if (applyNow) {
          await BB.api(`/api/textures/${payload.texture.id}/apply`, { method: 'POST' });
        }
        modal.close();
        BB.toast(applyNow ? '上传成功，已经穿上' : '上传成功', 'ok');
        await reload();
      } catch (error) {
        errorHost.textContent = error.message;
        button.disabled = false;
        button.textContent = '上传';
      }
    });
  }

  /** 批量上传：全部按文件名命名、默认私密，穿哪张之后再单独点 */
  async function batchUpload(files) {
    const valid = [];
    for (const file of files.slice(0, 20)) {
      if (file.size > 1024 * 1024) continue;
      let size;
      try {
        size = await BB.pngSize(file);
      } catch {
        continue;
      }
      const kind =
        size.width === 22 && size.height === 17
          ? 'cape'
          : (size.width === 64 && size.height === 64) || (size.width === 64 && size.height === 32)
            ? 'skin'
            : '';
      if (!kind) continue;
      valid.push({ file, kind });
    }
    if (!valid.length) {
      BB.toast('没有可上传的皮肤：需要 64×64 / 64×32 皮肤或 64×32 / 22×17 披风', 'error');
      return;
    }
    let ok = 0;
    let fail = 0;
    for (const { file, kind } of valid) {
      const params = new URLSearchParams({
        kind,
        model: 'classic',
        name: file.name.replace(/\.png$/i, '').slice(0, 40),
        public: '0',
      });
      try {
        const res = await fetch(`/api/textures?${params.toString()}`, {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: file,
          credentials: 'same-origin',
        });
        if (res.ok) ok += 1;
        else fail += 1;
      } catch {
        fail += 1;
      }
    }
    BB.toast(`批量上传完成：成功 ${ok} 张${fail ? `，失败 ${fail} 张` : ''}`, ok ? 'ok' : 'error');
    await reload();
  }

  document.getElementById('batchUploadBtn').addEventListener('click', async () => {
    try {
      const files = await BB.pickImages({ maxBytes: 1024 * 1024, limit: 20 });
      await batchUpload(files);
    } catch (error) {
      if (error.message !== 'cancelled') BB.toast(error.message, 'error');
    }
  });

  document.getElementById('uploadSkinBtn').addEventListener('click', async () => {
    try {
      const file = await BB.pickImage({ maxBytes: 1024 * 1024 });
      await handleFile(file);
    } catch (error) {
      if (error.message !== 'cancelled') BB.toast(error.message, 'error');
    }
  });

  dropzone.addEventListener('click', async () => {
    try {
      const file = await BB.pickImage({ maxBytes: 1024 * 1024 });
      await handleFile(file);
    } catch (error) {
      if (error.message !== 'cancelled') BB.toast(error.message, 'error');
    }
  });
  dropzone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') dropzone.click();
  });
  ['dragenter', 'dragover'].forEach((name) =>
    dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      dropzone.classList.add('drag');
    }),
  );
  ['dragleave', 'drop'].forEach((name) =>
    dropzone.addEventListener(name, (event) => {
      event.preventDefault();
      dropzone.classList.remove('drag');
    }),
  );
  dropzone.addEventListener('drop', async (event) => {
    const files = [...(event.dataTransfer?.files || [])];
    if (files.length > 1) await batchUpload(files);
    else if (files[0]) await handleFile(files[0]);
  });

  // ---------------------------------------------------------- 页签
  document.getElementById('wardrobeTabs').addEventListener('click', (event) => {
    const button = event.target.closest('button[data-tab]');
    if (!button) return;
    state.tab = button.dataset.tab;
    renderWardrobe();
  });

  updateCard();
  renderWardrobe();
});
