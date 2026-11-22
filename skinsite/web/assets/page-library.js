BB.boot(async () => {
  const state = {
    kind: BB.param('kind') === 'cape' ? 'cape' : 'skin',
    sort: ['hot', 'new', 'downloads'].includes(BB.param('sort')) ? BB.param('sort') : 'hot',
    model: ['classic', 'slim'].includes(BB.param('model')) ? BB.param('model') : '',
    q: BB.param('q') || '',
    page: Math.max(1, Number(BB.param('page')) || 1),
    pages: 1,
  };

  const grid = document.getElementById('libraryGrid');
  const pager = document.getElementById('pager');
  const search = document.getElementById('searchInput');
  const modelFilter = document.getElementById('modelFilter');
  const sortFilter = document.getElementById('sortFilter');
  const kindSeg = document.getElementById('kindSeg');

  search.value = state.q;
  modelFilter.value = state.model;
  sortFilter.value = state.sort;
  kindSeg.querySelectorAll('button').forEach((button) => {
    button.classList.toggle('active', button.dataset.kind === state.kind);
  });
  modelFilter.hidden = state.kind === 'cape';

  function syncUrl() {
    const params = new URLSearchParams();
    if (state.kind !== 'skin') params.set('kind', state.kind);
    if (state.sort !== 'hot') params.set('sort', state.sort);
    if (state.model && state.kind === 'skin') params.set('model', state.model);
    if (state.q) params.set('q', state.q);
    if (state.page > 1) params.set('page', state.page);
    const query = params.toString();
    history.replaceState(null, '', `${location.pathname}${query ? `?${query}` : ''}`);
  }

  let current = [];

  async function load() {
    grid.innerHTML = `<div class="skeleton" style="grid-column:1/-1">正在加载皮肤库…</div>`;
    pager.innerHTML = '';
    try {
      const params = new URLSearchParams({
        kind: state.kind,
        sort: state.sort,
        page: String(state.page),
        page_size: '24',
      });
      if (state.model && state.kind === 'skin') params.set('model', state.model);
      if (state.q) params.set('q', state.q);
      const data = await BB.api(`/api/library?${params.toString()}`);
      current = data.items || [];
      state.page = data.page;
      state.pages = data.pages;
      syncUrl();

      if (!current.length) {
        grid.innerHTML = `<div class="empty" style="grid-column:1/-1">
          <b>这里还没有皮肤</b>
          ${state.q ? '换个关键词试试。' : '还没有人公开分享，去「我的衣柜」上传第一张吧。'}
        </div>`;
        return;
      }
      grid.innerHTML = current.map((item) => BB.skinCard(item)).join('');
      BB.bindSkinCards(grid, current, {
        onApplied: () => BB.toast('已穿上这套皮肤，回游戏就能看到', 'ok'),
      });
      renderPager();
    } catch (error) {
      grid.innerHTML = `<div class="empty" style="grid-column:1/-1"><b>加载失败</b>${BB.esc(error.message)}</div>`;
    }
  }

  function renderPager() {
    if (state.pages <= 1) {
      pager.innerHTML = '';
      return;
    }
    const buttons = [];
    buttons.push(`<button type="button" data-page="${state.page - 1}" ${state.page <= 1 ? 'disabled' : ''}>‹</button>`);
    const pages = new Set([1, state.pages, state.page, state.page - 1, state.page + 1]);
    if (state.page <= 3) [2, 3, 4].forEach((n) => pages.add(n));
    if (state.page >= state.pages - 2) [state.pages - 1, state.pages - 2, state.pages - 3].forEach((n) => pages.add(n));
    const sorted = [...pages].filter((n) => n >= 1 && n <= state.pages).sort((a, b) => a - b);
    let last = 0;
    for (const n of sorted) {
      if (last && n - last > 1) buttons.push('<span class="muted">…</span>');
      buttons.push(
        `<button type="button" data-page="${n}" class="${n === state.page ? 'active' : ''}">${n}</button>`,
      );
      last = n;
    }
    buttons.push(`<button type="button" data-page="${state.page + 1}" ${state.page >= state.pages ? 'disabled' : ''}>›</button>`);
    pager.innerHTML = buttons.join('');
    pager.querySelectorAll('button[data-page]').forEach((button) => {
      button.addEventListener('click', () => {
        const page = Number(button.dataset.page);
        if (!page || page === state.page) return;
        state.page = page;
        load();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });
  }

  kindSeg.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-kind]');
    if (!button || button.dataset.kind === state.kind) return;
    state.kind = button.dataset.kind;
    state.page = 1;
    kindSeg.querySelectorAll('button').forEach((item) => item.classList.toggle('active', item === button));
    modelFilter.hidden = state.kind === 'cape';
    load();
  });

  modelFilter.addEventListener('change', () => {
    state.model = modelFilter.value;
    state.page = 1;
    load();
  });

  sortFilter.addEventListener('change', () => {
    state.sort = sortFilter.value;
    state.page = 1;
    load();
  });

  let timer = null;
  search.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.q = search.value.trim();
      state.page = 1;
      load();
    }, 320);
  });

  await load();
});
