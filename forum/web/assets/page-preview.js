/* 网页端投影预览：加载文件 → 解析 → 3D 显示 → 视角 / 剖切 / 材料清单 */
BB.boot(async () => {
  const q = new URLSearchParams(location.search);
  const embed = q.get('embed') === '1';
  const threadId = Number(q.get('thread') || 0) || 0;
  const fileId = Number(q.get('file') || 0) || 0;
  const directUrl = q.get('url') || '';

  if (embed) document.body.classList.add('pv-embed');

  const $ = (id) => document.getElementById(id);
  const canvas = $('pvCanvas');
  const stage = $('pvStage');
  const overlay = $('pvOverlay');
  const overlayTitle = $('pvOverlayTitle');
  const overlayText = $('pvOverlayText');
  const overlayActions = $('pvOverlayActions');
  const spinner = $('pvSpinner');
  const progress = $('pvProgress');
  const progressBar = $('pvProgressBar');
  const statsHost = $('pvStats');
  const layerBar = $('pvLayer');
  const layerRange = $('pvLayerRange');
  const layerValue = $('pvLayerValue');
  const layerModeBtn = $('pvLayerMode');
  const layerAxis = $('pvLayerAxis');
  const materialHost = $('pvMaterials');
  const materialCount = $('pvMaterialCount');
  const materialFilter = $('pvMaterialFilter');
  const moreMaterials = $('pvMoreMaterials');
  const threadLink = $('pvThreadLink');
  const downloadLink = $('pvDownloadLink');
  const fileInput = $('pvFileInput');
  const hoverTip = $('pvHover');

  const VIEWS = [
    ['iso', '等距'],
    ['front', '前'],
    ['back', '后'],
    ['left', '左'],
    ['right', '右'],
    ['top', '顶'],
    ['bottom', '底'],
  ];
  const MATERIAL_PREVIEW = 12;
  const FORMAT_LABEL = {
    litematic: 'Litematic 投影',
    schem: 'Sponge 原理图',
    schematic: '旧版 .schematic',
    nbt: '结构文件',
  };

  // 手机内存小：超过上限就先提示，别硬撑到标签页崩掉
  const SMALL_SCREEN = Math.min(window.innerWidth, window.innerHeight) <= 700;
  const LIMITS = {
    maxCells: SMALL_SCREEN ? 20 * 1024 * 1024 : 48 * 1024 * 1024,
    maxFaces: SMALL_SCREEN ? 500000 : 1200000,
  };

  const state = {
    model: null,
    viewer: null,
    axis: 1,
    mode: 'below',
    layer: 0,
    spinning: false,
    materials: [],
    showAllMaterials: false,
    materialFilter: '',
    title: '投影预览',
    remote: null, // 来自投影帖时的文件信息
    debug: q.get('debug') === '1',
    loadToken: 0,
    timings: {},
  };

  /** 调试用：?debug=1 时把耗时写进页面，方便无头浏览器抓（--dump-dom） */
  function reportDebug() {
    if (!state.debug) return;
    const stageRect = stage.getBoundingClientRect();
    const payload = {
      ...state.timings,
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
      stage: [Math.round(stageRect.left), Math.round(stageRect.width), Math.round(stageRect.height)],
      canvas: [canvas.width, canvas.height],
    };
    const text = JSON.stringify(payload);
    let host = document.getElementById('pvDebug');
    if (!host) {
      host = document.createElement('div');
      host.id = 'pvDebug';
      host.hidden = true;
      document.body.appendChild(host);
    }
    host.textContent = text;
    document.title = `pv-debug ${text}`;
  }

  // ---------------------------------------------------------------- 界面小工具

  function setOverlay({ title, text = '', actions = [], loading = false, showProgress = false } = {}) {
    overlay.hidden = false;
    overlayTitle.textContent = title || '';
    overlayText.textContent = text || '';
    overlayText.hidden = !text;
    spinner.hidden = !loading;
    progress.hidden = !showProgress;
    overlayActions.innerHTML = '';
    for (const action of actions) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `btn ${action.primary ? 'btn-primary' : 'btn-ghost'} btn-sm`;
      button.textContent = action.label;
      button.addEventListener('click', action.onClick);
      overlayActions.appendChild(button);
    }
  }

  function hideOverlay() {
    overlay.hidden = true;
  }

  function setProgress(ratio, label) {
    progress.hidden = false;
    progressBar.style.width = `${Math.max(2, Math.min(100, Math.round(ratio * 100)))}%`;
    if (label) overlayText.textContent = label;
  }

  /**
   * 让浏览器先把「正在解析…」这类提示画出来，再做重活。
   * 只用 rAF 的话，标签页在后台（或某些无头环境）rAF 不触发，加载会一直卡住，
   * 所以补一个 setTimeout 兜底。
   */
  function nextFrame() {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      requestAnimationFrame(finish);
      setTimeout(finish, 60);
    });
  }

  function errorTextOf(error) {
    const code = error && error.code;
    if (code === 'too_large') return '这份投影的体量太大，浏览器里放不下。可以在方块盒子客户端里打开，那里不受这个限制。';
    if (code === 'too_many_faces') return '这份投影的细节太多，浏览器算不过来。可以试试在客户端里看，或者只导出其中一部分再预览。';
    if (code === 'browser_old') return '这个浏览器版本有点旧，解不开压缩过的投影文件。换成新版 Chrome / Edge / Safari 再试试。';
    if (code === 'unsupported_format') return error.message || '这个格式网页端还不支持。';
    if (code === 'bad_file' || code === 'bad_nbt' || code === 'bad_litematic' || code === 'bad_schem') {
      return '文件读不出来，可能不是完整的投影文件（下载中断或改过后缀都会这样）。';
    }
    if (code === 'empty') return '这个投影里没有方块。';
    return (error && error.message) || '预览失败，稍后再试。';
  }

  function showError(error, extraActions = []) {
    console.error('[投影预览]', error);
    setOverlay({
      title: '这个投影看不了',
      text: errorTextOf(error),
      actions: [
        ...extraActions,
        { label: '换个文件', primary: true, onClick: () => fileInput.click() },
      ],
    });
  }

  // ---------------------------------------------------------------- 视角按钮

  function buildViewButtons() {
    const host = $('pvViews');
    host.innerHTML = VIEWS.map(
      ([key, label], index) =>
        `<button type="button" data-view="${key}" title="${label}视角（${index + 1}）"${key === 'iso' ? ' class="active"' : ''}>${label}</button>`,
    ).join('');
    host.querySelectorAll('button').forEach((button) => {
      button.addEventListener('click', () => {
        applyView(button.dataset.view);
      });
    });
  }

  function applyView(key) {
    if (state.viewer) state.viewer.setViewPreset(key);
    const host = $('pvViews');
    host.querySelectorAll('button').forEach((button) => {
      button.classList.toggle('active', button.dataset.view === key);
    });
  }

  // ---------------------------------------------------------------- 3D 视图

  function ensureViewer() {
    if (state.viewer) return state.viewer;
    try {
      state.viewer = new BBProjectionViewer(canvas, {
        onError: (message) => showError(new Error(message)),
        onHover: showHover,
      });
    } catch (error) {
      state.viewer = null;
      throw error;
    }
    return state.viewer;
  }

  /** 鼠标悬停：在指针旁边显示方块名和坐标（触摸屏不弹） */
  let hoverPoint = null;
  function showHover(hit) {
    if (!hit) {
      hoverTip.hidden = true;
      return;
    }
    const point = hoverPoint || { x: stage.clientWidth / 2, y: stage.clientHeight / 2 };
    const color = hit.color || [160, 160, 160, 255];
    const swatch = `<i class="pv-swatch" style="background: rgba(${color[0]},${color[1]},${color[2]},${(color[3] / 255).toFixed(2)})"></i>`;
    hoverTip.innerHTML = `<b>${swatch}${BB.esc(hit.name)}</b><span>X ${hit.cell.x} · Y ${hit.cell.y} · Z ${hit.cell.z}</span>`;
    hoverTip.hidden = false;
    // 靠近右 / 下边缘时翻到另一边，别被裁掉
    const tipWidth = hoverTip.offsetWidth || 140;
    const tipHeight = hoverTip.offsetHeight || 40;
    const flipX = point.x + tipWidth + 28 > stage.clientWidth;
    const flipY = point.y + tipHeight + 34 > stage.clientHeight;
    hoverTip.style.left = `${Math.max(4, point.x - (flipX ? tipWidth + 24 : 0))}px`;
    hoverTip.style.top = `${Math.max(4, point.y - (flipY ? tipHeight + 26 : 0))}px`;
    hoverTip.style.transform = flipX ? 'translate(-6px, 14px)' : 'translate(14px, 16px)';
  }

  function layersOf(model, axis) {
    if (!model) return 1;
    return axis === 0 ? model.sizeX : axis === 2 ? model.sizeZ : model.sizeY;
  }

  function applyLayer() {
    if (!state.viewer || !state.model) return;
    const total = layersOf(state.model, state.axis);
    const index = Math.min(Math.max(0, state.layer), total - 1);
    state.viewer.setLayer(index, state.axis, state.mode);
    // 换了层，原来高亮的方块可能已经被切掉，提示也一起收起来
    state.viewer.setHighlight(null);
    hoverTip.hidden = true;
    // 切开的位置没有顶面，补一层盖子；没剖切（看到最顶层）时不需要
    if (index < total - 1) {
      state.viewer.setCap(BBProjectionFormat.buildCapMesh(state.model, state.axis, index));
    } else {
      state.viewer.setCap(null);
    }
    layerValue.textContent = `第 ${index + 1} 层 · 共 ${total} 层`;
    const percent = total > 1 ? (index / (total - 1)) * 100 : 100;
    layerRange.style.setProperty('--pv-fill', `${percent}%`);
    layerModeBtn.textContent = state.mode === 'only' ? '只看该层' : '该层及以下';
    layerModeBtn.classList.toggle('active', state.mode === 'only');
  }

  function refreshLayerBar() {
    if (!state.model) return;
    const total = layersOf(state.model, state.axis);
    layerBar.hidden = total <= 1;
    layerRange.max = String(Math.max(0, total - 1));
    state.layer = total - 1;
    layerRange.value = String(state.layer);
    applyLayer();
  }

  function stepLayer(delta) {
    if (!state.model) return;
    stopScan();
    const total = layersOf(state.model, state.axis);
    state.layer = Math.min(total - 1, Math.max(0, state.layer + delta));
    layerRange.value = String(state.layer);
    applyLayer();
  }

  // ---------------------------------------------------------------- 逐层扫描

  let scanTimer = null;
  let scanRestoreTimer = null;

  /** 从屋顶一层层往下扫：扫到底停一下再把模型合回去 */
  function startScan() {
    if (!state.model) return;
    stopScan();
    const total = layersOf(state.model, state.axis);
    if (total <= 1) return;
    state.layer = total - 1;
    layerRange.value = String(state.layer);
    applyLayer();
    $('pvLayerScan').classList.add('active');
    scanTimer = setInterval(() => {
      if (state.layer <= 0) {
        clearInterval(scanTimer);
        scanTimer = null;
        // 扫到底停一会儿，再把整份模型合回来
        scanRestoreTimer = setTimeout(() => {
          scanRestoreTimer = null;
          if (!state.model) return;
          state.layer = layersOf(state.model, state.axis) - 1;
          layerRange.value = String(state.layer);
          applyLayer();
          $('pvLayerScan').classList.remove('active');
        }, 650);
        return;
      }
      state.layer -= 1;
      layerRange.value = String(state.layer);
      applyLayer();
    }, 130);
  }

  function stopScan() {
    if (scanTimer) {
      clearInterval(scanTimer);
      scanTimer = null;
    }
    if (scanRestoreTimer) {
      clearTimeout(scanRestoreTimer);
      scanRestoreTimer = null;
    }
    $('pvLayerScan').classList.remove('active');
  }

  function toggleScan() {
    if (scanTimer || scanRestoreTimer) stopScan();
    else startScan();
  }

  // ---------------------------------------------------------------- 统计与材料

  function renderStats(model, mesh) {
    const kinds = state.materials.length;
    const parts = [
      `<div><b>${model.sizeX}×${model.sizeY}×${model.sizeZ}</b><span>尺寸</span></div>`,
      `<div><b>${BB.num(model.blocks)}</b><span>方块</span></div>`,
      `<div><b>${BB.num(kinds)}</b><span>材料</span></div>`,
    ];
    if (model.entities > 0) {
      parts.push(`<div><b>${BB.num(model.entities)}</b><span>生物</span></div>`);
    }
    if (mesh && mesh.faces) {
      parts.push(`<div><b>${BB.num(mesh.faces)}</b><span>可见面</span></div>`);
    }
    statsHost.innerHTML = parts.join('');
  }

  function collectMaterials(model) {
    const map = new Map();
    for (const entry of model.palette) {
      if (!entry.count) continue;
      const found = map.get(entry.name);
      if (found) {
        found.count += entry.count;
      } else {
        map.set(entry.name, { name: entry.name, count: entry.count, color: entry.color });
      }
    }
    state.materials = [...map.values()].sort((a, b) => b.count - a.count);
    materialCount.textContent = `${state.materials.length} 种`;
  }

  function renderMaterials() {
    const keyword = state.materialFilter.trim().toLowerCase();
    const matched = keyword
      ? state.materials.filter((item) => item.name.toLowerCase().includes(keyword))
      : state.materials;
    const list = state.showAllMaterials || keyword ? matched : matched.slice(0, MATERIAL_PREVIEW);
    materialHost.innerHTML = list.length
      ? list
          .map(
            (item) =>
              `<div class="pv-material"><span class="pv-swatch" style="background: rgba(${item.color[0]},${item.color[1]},${item.color[2]},${(
                item.color[3] / 255
              ).toFixed(2)})"></span><span class="name">${BB.esc(item.name)}</span><span class="count">${BB.num(item.count)}</span></div>`,
          )
          .join('')
      : '<div class="pv-material"><span class="name muted">没有匹配的方块</span></div>';
    materialCount.textContent = keyword
      ? `${matched.length} / ${state.materials.length} 种`
      : `${state.materials.length} 种`;
    moreMaterials.hidden = !!keyword || state.materials.length <= MATERIAL_PREVIEW;
    moreMaterials.textContent = state.showAllMaterials ? '收起' : `展开全部 ${state.materials.length} 种`;
    materialFilter.hidden = state.materials.length <= 16;
  }

  // ---------------------------------------------------------------- 加载

  function setTitle(title, sub) {
    state.title = title || '投影预览';
    $('pvTitle').textContent = state.title;
    $('pvSub').textContent = sub || '';
    document.title = `${state.title} · 投影预览 · 方块盒子论坛`;
  }

  function describe(model) {
    const format = FORMAT_LABEL[model.format] || '投影文件';
    const bits = [];
    if (model.author) bits.push(`作者 ${model.author}`);
    bits.push(format, `${model.sizeX}×${model.sizeY}×${model.sizeZ}`, `${BB.num(model.blocks)} 方块`);
    if (model.entities > 0) bits.push(`${BB.num(model.entities)} 个生物`);
    return bits.join(' · ');
  }

  // ---------------------------------------------------------------- 后台线程

  let worker = null;
  let workerBroken = false;
  let workerSeq = 0;

  /** 页面里那份解析脚本的地址（带版本号），worker 里也加载同一份 */
  function formatScriptUrl() {
    const tag = document.querySelector('script[src*="projection-format.js"]');
    return tag ? tag.src : '/assets/projection-format.js';
  }

  /**
   * 解析 + 生成网格放到 worker 里做，几十 MB 的投影也不会把页面卡住。
   * 拿不到 Worker（老浏览器、脚本被拦）就退回主线程，功能不受影响。
   */
  function parseInWorker(buffer, fileName, onStage) {
    if (workerBroken || typeof Worker !== 'function') return null;
    if (!worker) {
      try {
        worker = new Worker('/assets/projection-worker.js');
      } catch (error) {
        workerBroken = true;
        return null;
      }
    }
    const requestId = ++workerSeq;
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
        fn(value);
      };
      const onMessage = (event) => {
        const data = event.data || {};
        // 同一时间只认自己这次请求的结果，别被上一次的迟到消息串了
        if (data.id !== requestId) return;
        if (data.type === 'stage') {
          if (onStage) onStage(data.stage);
        } else if (data.type === 'done') {
          finish(resolve, { model: data.model, mesh: data.mesh });
        } else if (data.type === 'error') {
          const error = new Error(data.message || '解析失败');
          error.code = data.code;
          finish(reject, error);
        }
      };
      const onError = (event) => {
        workerBroken = true;
        const error = new Error((event && event.message) || '解析线程出错');
        error.code = 'worker_error';
        finish(reject, error);
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      try {
        // 不转移 buffer：万一后台线程出问题，主线程还能拿原数据再算一次
        worker.postMessage({
          type: 'parse',
          id: requestId,
          buffer,
          name: fileName,
          maxCells: LIMITS.maxCells,
          maxFaces: LIMITS.maxFaces,
          formatUrl: formatScriptUrl(),
        });
      } catch (error) {
        workerBroken = true;
        finish(reject, error);
      }
    });
  }

  async function showModel(buffer, fileName) {
    // 连着拖了两个文件时，只让最后一次的结果上屏
    const token = ++state.loadToken;
    setOverlay({ title: '正在解析投影…', text: '大建筑需要几秒钟', loading: true });
    await nextFrame();

    let model;
    let mesh;
    const parseStart = performance.now();
    const workerResult = parseInWorker(buffer, fileName, (stageName) => {
      if (token !== state.loadToken) return;
      if (stageName === 'mesh') {
        setOverlay({ title: '正在生成画面…', text: '把方块拼成看得见的表面', loading: true });
      }
    });

    if (workerResult) {
      try {
        const result = await workerResult;
        model = result.model;
        mesh = result.mesh;
      } catch (error) {
        if (error && error.code && error.code !== 'worker_error' && error.code !== 'worker_load_failed') {
          if (token === state.loadToken) showError(error);
          return;
        }
        // 后台线程本身出问题：退回主线程再算一次
        workerBroken = true;
        if (token === state.loadToken) {
          setOverlay({ title: '正在解析投影…', text: '换个方式再算一次', loading: true });
          await nextFrame();
        }
      }
    }
    if (token !== state.loadToken) return;

    if (!model) {
      try {
        model = await BBProjectionFormat.parse(buffer, { name: fileName, maxCells: LIMITS.maxCells });
      } catch (error) {
        if (token === state.loadToken) showError(error);
        return;
      }
      if (token !== state.loadToken) return;
      setOverlay({ title: '正在生成画面…', text: `${model.sizeX}×${model.sizeY}×${model.sizeZ}，${BB.num(model.blocks)} 个方块`, loading: true });
      await nextFrame();
      try {
        mesh = BBProjectionFormat.buildMesh(model, { maxFaces: LIMITS.maxFaces });
      } catch (error) {
        if (token === state.loadToken) showError(error);
        return;
      }
    }
    if (token !== state.loadToken) return;
    state.timings.parseMs = Math.round(performance.now() - parseStart);
    state.timings.bytes = buffer.byteLength || (buffer.length || 0);
    state.timings.faces = mesh.faces;
    state.timings.blocks = model.blocks;

    await nextFrame();
    const uploadStart = performance.now();
    try {
      const viewer = ensureViewer();
      viewer.setModel(model, mesh);
      viewer.setBackground([0.055, 0.075, 0.085]);
      // 调试模式（?debug=1）下把渲染器挂到 window 上，方便排查
      if (state.debug) window.__pvViewer = viewer;
    } catch (error) {
      showError(error);
      return;
    }
    state.timings.uploadMs = Math.round(performance.now() - uploadStart);
    reportDebug();

    state.model = model;
    state.showAllMaterials = false;
    state.materialFilter = '';
    materialFilter.value = '';
    stopScan();
    collectMaterials(model);
    renderMaterials();
    renderStats(model, mesh);
    refreshLayerBar();
    // 投影帖里的「版本名 / 投影名」比文件名更像标题
    const preferred = (state.remote && (state.remote.label || state.remote.name)) || model.name || fileName;
    setTitle(preferred, describe(model));
    hideOverlay();
  }

  function loadLocalFile(file) {
    if (!file) return;
    const name = file.name || '投影';
    state.remote = null;
    threadLink.hidden = true;
    downloadLink.hidden = true;
    setTitle(name, `${BB.humanSize(file.size)} · 本地文件`);
    setOverlay({ title: '正在读取文件…', text: name, loading: true });
    const reader = new FileReader();
    reader.onerror = () => showError(new Error('读取文件失败，可能文件被占用或已损坏'));
    reader.onload = () => {
      showModel(new Uint8Array(reader.result), name);
    };
    reader.readAsArrayBuffer(file);
  }

  function fetchWithProgress(url, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('GET', url, true);
      xhr.responseType = 'arraybuffer';
      xhr.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve(xhr.response);
        else reject(new Error(`文件下载失败（${xhr.status}）`));
      };
      xhr.onerror = () => reject(new Error('文件下载失败，请检查网络'));
      xhr.ontimeout = () => reject(new Error('文件下载超时，稍后再试'));
      xhr.send();
    });
  }

  async function loadFromThread() {
    setOverlay({ title: '正在读取投影信息…', text: '', loading: true });
    let meta;
    try {
      meta = await BB.api(`/api/threads/${threadId}/schematic/preview?file=${fileId}`);
    } catch (error) {
      showError(error, [{ label: '选择本地投影', onClick: () => fileInput.click() }]);
      return;
    }
    state.remote = meta;
    const name = meta.label || meta.name || meta.filename || '投影';
    setTitle(name, [meta.thread_title ? `来自《${meta.thread_title}》` : '', BB.humanSize(meta.size || 0)].filter(Boolean).join(' · '));
    threadLink.hidden = false;
    threadLink.href = `/thread.html?id=${threadId}`;
    downloadLink.hidden = false;
    downloadLink.onclick = async (event) => {
      event.preventDefault();
      try {
        const data = await BB.api(`/api/threads/${threadId}/schematic/download?file=${fileId}`);
        if (data && data.url) location.href = data.url;
      } catch (error) {
        BB.toast(error.message || '下载失败', 'error');
      }
    };

    setOverlay({ title: '正在下载投影…', text: BB.humanSize(meta.size || 0), loading: true, showProgress: true });
    let buffer;
    try {
      buffer = await fetchWithProgress(meta.url, (ratio) => setProgress(ratio, `正在下载投影… ${Math.round(ratio * 100)}%`));
    } catch (error) {
      showError(error, [{ label: '选择本地投影', onClick: () => fileInput.click() }]);
      return;
    }
    await showModel(new Uint8Array(buffer), meta.filename || `${name}.litematic`);
  }

  async function loadFromUrl(url) {
    const name = decodeURIComponent((url.split('/').pop() || '投影').split('?')[0]);
    setTitle(name, '正在下载…');
    setOverlay({ title: '正在下载投影…', text: url, loading: true, showProgress: true });
    let buffer;
    try {
      buffer = await fetchWithProgress(url, (ratio) => setProgress(ratio, `正在下载投影… ${Math.round(ratio * 100)}%`));
    } catch (error) {
      showError(error);
      return;
    }
    await showModel(new Uint8Array(buffer), name);
  }

  // ---------------------------------------------------------------- 交互绑定

  function bindToolbar() {
    buildViewButtons();

    $('pvSpin').addEventListener('click', () => {
      state.spinning = !state.spinning;
      $('pvSpin').classList.toggle('active', state.spinning);
      if (state.viewer) state.viewer.setAutoRotate(state.spinning, 14);
    });

    $('pvReset').addEventListener('click', () => {
      stopScan();
      if (state.viewer) state.viewer.resetView();
      applyView('iso');
      if (state.model) {
        state.layer = layersOf(state.model, state.axis) - 1;
        layerRange.value = String(state.layer);
        applyLayer();
      }
    });

    $('pvShot').addEventListener('click', saveScreenshot);
    $('pvCopyShot').addEventListener('click', copyScreenshot);
    $('pvLayerScan').addEventListener('click', toggleScan);
    $('pvFull').addEventListener('click', toggleFullscreen);

    layerRange.addEventListener('input', () => {
      stopScan();
      state.layer = Number(layerRange.value) || 0;
      applyLayer();
    });
    $('pvLayerDown').addEventListener('click', () => stepLayer(-1));
    $('pvLayerUp').addEventListener('click', () => stepLayer(1));
    layerModeBtn.addEventListener('click', () => {
      stopScan();
      state.mode = state.mode === 'only' ? 'below' : 'only';
      applyLayer();
    });
    layerAxis.addEventListener('change', () => {
      stopScan();
      state.axis = Number(layerAxis.value) || 0;
      refreshLayerBar();
    });

    moreMaterials.addEventListener('click', () => {
      state.showAllMaterials = !state.showAllMaterials;
      renderMaterials();
    });

    materialFilter.addEventListener('input', () => {
      state.materialFilter = materialFilter.value || '';
      renderMaterials();
    });

    fileInput.addEventListener('change', () => {
      const file = fileInput.files && fileInput.files[0];
      if (file) loadLocalFile(file);
      fileInput.value = '';
    });

    // 悬停提示要知道鼠标在画面里的位置
    stage.addEventListener('pointermove', (event) => {
      const rect = stage.getBoundingClientRect();
      hoverPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    });
    stage.addEventListener('pointerdown', () => {
      // 开始拖动时先把提示收起来，免得跟着转
      hoverTip.hidden = true;
    });
    stage.addEventListener('pointerleave', () => {
      hoverTip.hidden = true;
      hoverPoint = null;
    });

    // 手机上点一下方块：弹几秒方块信息（没有鼠标悬停，只能点）
    let tapStart = null;
    let tapTipTimer = null;
    stage.addEventListener('pointerdown', (event) => {
      if (event.pointerType !== 'touch') return;
      tapStart = { x: event.clientX, y: event.clientY, at: Date.now() };
    });
    stage.addEventListener('pointerup', (event) => {
      if (event.pointerType !== 'touch' || !tapStart) return;
      const moved = Math.hypot(event.clientX - tapStart.x, event.clientY - tapStart.y);
      const quick = Date.now() - tapStart.at < 600;
      tapStart = null;
      if (moved > 12 || !quick || !state.viewer) return;
      const rect = stage.getBoundingClientRect();
      hoverPoint = { x: event.clientX - rect.left, y: event.clientY - rect.top };
      const hit = state.viewer.pick(event.clientX, event.clientY);
      if (!hit) return;
      state.viewer.setHighlight(hit.cell);
      showHover(hit);
      if (tapTipTimer) clearTimeout(tapTipTimer);
      tapTipTimer = setTimeout(() => {
        hoverTip.hidden = true;
        state.viewer.setHighlight(null);
      }, 2600);
    });

    // 复制预览链接（去掉弹层参数，方便发给别人）
    $('pvCopyLink').addEventListener('click', async () => {
      const url = new URL(location.href);
      url.searchParams.delete('embed');
      try {
        await navigator.clipboard.writeText(url.toString());
        BB.toast('预览链接已复制', 'ok');
      } catch (error) {
        BB.toast('复制失败，请手动复制地址栏的链接', 'error');
      }
    });
    if (embed) {
      // 弹层里给一个「新标签打开」：想细看或者分享的时候用
      $('pvCopyLink').hidden = true;
      const open = document.createElement('a');
      open.className = 'btn btn-ghost btn-sm';
      open.textContent = '新标签打开';
      open.href = location.href.replace(/([?&])embed=1&?/, '$1').replace(/[?&]$/, '');
      open.target = '_blank';
      open.rel = 'noopener';
      document.querySelector('.pv-head-actions').appendChild(open);
    }

    // 拖文件到舞台上直接看
    let dragDepth = 0;
    const hasFiles = (event) => event.dataTransfer && Array.from(event.dataTransfer.types || []).includes('Files');
    window.addEventListener('dragenter', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth += 1;
      stage.classList.add('dragging');
    });
    window.addEventListener('dragover', (event) => {
      if (hasFiles(event)) event.preventDefault();
    });
    window.addEventListener('dragleave', (event) => {
      if (!hasFiles(event)) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (!dragDepth) stage.classList.remove('dragging');
    });
    window.addEventListener('drop', (event) => {
      if (!hasFiles(event)) return;
      event.preventDefault();
      dragDepth = 0;
      stage.classList.remove('dragging');
      const file = event.dataTransfer.files && event.dataTransfer.files[0];
      if (file) loadLocalFile(file);
    });

    document.addEventListener('keydown', (event) => {
      if (event.target && /^(INPUT|TEXTAREA|SELECT)$/.test(event.target.tagName)) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'escape' && embed) {
        // 弹层里按 Esc 关掉整个预览（iframe 里的按键不会冒泡到父页面）
        try {
          parent.postMessage({ type: 'bb-preview-close' }, location.origin);
        } catch (error) {
          /* 不在 iframe 里就算了 */
        }
        return;
      }
      if (key === 'f') {
        event.preventDefault();
        toggleFullscreen();
      } else if (key === 'p') {
        event.preventDefault();
        saveScreenshot();
      } else if (key === 's') {
        event.preventDefault();
        toggleScan();
      } else if (key === 'r') {
        stopScan();
        if (state.viewer) state.viewer.resetView();
      } else if (key === ' ') {
        event.preventDefault();
        $('pvSpin').click();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        stepLayer(1);
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        stepLayer(-1);
      } else if (/^[1-7]$/.test(key)) {
        const view = VIEWS[Number(key) - 1];
        if (view) applyView(view[0]);
      }
    });

    document.addEventListener('fullscreenchange', () => {
      const active = document.fullscreenElement === stage;
      $('pvFull').classList.toggle('active', active);
      $('pvFull').textContent = active ? '退出全屏' : '全屏';
      if (state.viewer) state.viewer.resize();
    });
  }

  function saveScreenshot() {
    if (!state.viewer) return;
    const data = state.viewer.screenshot();
    if (!data) {
      BB.toast('截图失败，试试重新加载页面', 'error');
      return;
    }
    const anchor = document.createElement('a');
    anchor.href = data;
    anchor.download = `${(state.title || '投影').replace(/[\\/:*?"<>|]/g, '_')}.png`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    BB.toast('截图已保存', 'ok');
  }

  /** 把画面复制到剪贴板（和启动器里 Ctrl+C 一个用法） */
  async function copyScreenshot() {
    if (!state.viewer) return;
    const data = state.viewer.screenshot();
    if (!data) {
      BB.toast('复制失败，试试重新加载页面', 'error');
      return;
    }
    if (typeof ClipboardItem !== 'function' || !navigator.clipboard || !navigator.clipboard.write) {
      BB.toast('这个浏览器不支持复制图片，可以点「截图」保存', 'error');
      return;
    }
    try {
      const blob = await (await fetch(data)).blob();
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      BB.toast('画面已复制，去聊天框 Ctrl+V 就能发', 'ok');
    } catch (error) {
      BB.toast('复制失败，可以点「截图」保存成图片', 'error');
    }
  }

  function toggleFullscreen() {
    if (document.fullscreenElement === stage) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (stage.requestFullscreen) {
      stage.requestFullscreen().catch(() => {
        BB.toast('这个浏览器不允许全屏，可以试试按 F11', 'error');
      });
    }
  }

  // ---------------------------------------------------------------- 启动

  bindToolbar();

  try {
    ensureViewer();
  } catch (error) {
    setOverlay({
      title: '这个浏览器画不了 3D',
      text: '需要开启 WebGL（浏览器设置里搜「硬件加速」），或者换新版 Chrome / Edge / Safari。',
    });
    return;
  }

  if (threadId > 0) {
    await loadFromThread();
  } else if (directUrl) {
    await loadFromUrl(directUrl);
  } else {
    setOverlay({
      title: '把投影拖进来就能看',
      text: '支持 .litematic / .schem / .schematic / .nbt，也可以点下面按钮选一个本地文件。',
      actions: [{ label: '选择投影文件', primary: true, onClick: () => fileInput.click() }],
    });
  }
});
