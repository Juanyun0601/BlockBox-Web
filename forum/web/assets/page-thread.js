BB.boot(async () => {
  const threadId = Number(BB.param('id'));
  if (!threadId) {
    location.replace('/');
    return;
  }
  const page = Math.max(1, Number(BB.param('page') || 1) || 1);
  const me = BB.state.me;
  let current = null;
  let currentThread = null;
  let replyTarget = null;
  const postCache = new Map();

  // 插件帖 / 投影帖 / 资源帖是资源详情页：没有楼层、没有楼中楼，只有一个平铺的评论区。
  // 判断口径与启动器一致：帖子上挂了插件 / 投影 / 资源，或者本来就在对应分享板块。
  const RESOURCE_BOARDS = new Set(['plugin-share', 'schematic-share', 'resource-share']);
  const isResourceThread = (thread) =>
    !!(thread && (thread.plugin || thread.schematic || thread.resource)) ||
    !!(thread && thread.board && RESOURCE_BOARDS.has(thread.board.slug));

  // 教程帖：正文（1 楼）单独一张卡，讨论同样走平铺的评论区，不再盖楼。
  // 注意别把「教程分享」板块算进资源板块：两者都不盖楼，但资源帖才有下载与相关链接。
  const isTutorialThread = (thread) => !!(thread && (thread.tutorial || (thread.attachments || []).length));

  // 导航帖：分享一个网址（thread_navigations 里有行），标题下面一张地址卡，
  // 一键打开 + 复制地址，讨论同样走平铺的评论区。
  const isNavigationThread = (thread) =>
    !!(thread && thread.navigation && thread.navigation.url) ||
    !!(thread &&
       thread.board &&
       ['website-nav', 'server-nav'].includes(thread.board.slug));

  // 资源帖 / 教程帖 / 导航帖共用一套平铺评论
  const isCommentThread = (thread) =>
    isResourceThread(thread) || isTutorialThread(thread) || isNavigationThread(thread);

  // 有奖问答：回复照常盖楼，赏金由服务端托管，作者采纳任意一层后当场发放
  const isQuestionThread = (thread) => !!(thread && thread.question);

  /** 当前登录用户能不能采纳这一层（只有提问者 / 管理员，且只能采纳别人的楼层） */
  const canAcceptPost = (thread, post) =>
    !!me &&
    !!thread &&
    !!thread.question &&
    thread.question.status === 'open' &&
    !!thread.question.can_accept &&
    !post.deleted &&
    post.floor > 1 &&
    post.author &&
    post.author.id !== thread.author.id;

  const canEditPost = (post) => !!me && !post.deleted && (me.id === post.author.id || BB.isAdmin());

  /** 赏金卡的状态文案：托管中 / 已发放 / 已退回 */
  function questionStateText(thread) {
    const question = thread.question;
    if (question.status === 'settled') {
      const winner = question.winner;
      const floorText = winner && winner.floor ? `${winner.floor} 楼` : '回答';
      const name = winner && winner.user ? winner.user.display_name || winner.user.username : '回答者';
      const source = question.settle_source === 'likes' ? ' · 到期按赞数自动发放' : '';
      return `已发放给 ${floorText} ${BB.esc(name)}${source}`;
    }
    if (question.status === 'refunded') return '没有人回答，赏金已退回提问者';
    const days = Math.max(0, Number(question.days_left) || 0);
    if (days > 0) return `还剩 ${days} 天 · 到期后按点赞最高的回答自动发放`;
    return '正在结算…';
  }

  function questionCardHtml(thread) {
    const question = thread.question;
    const state = ['settled', 'refunded'].includes(question.status) ? question.status : 'open';
    const pillText = state === 'settled' ? '已发放' : state === 'refunded' ? '已退回' : '待采纳';
    const authorHint =
      question.status === 'open' && question.can_accept
        ? '<p class="question-tip">在下面任意一层回答上点「采纳」，赏金会立刻打给对方。</p>'
        : question.status === 'open'
          ? '<p class="question-tip">提问者采纳回答后，赏金当场到账。</p>'
          : '';
    return `<div class="question-card ${state}">
      <div class="question-main">
        <span class="question-gift" aria-hidden="true">🎁</span>
        <div class="question-text">
          <div class="question-bounty-line">
            <span class="question-bounty-label">悬赏</span>
            <span class="question-bounty-value">${BB.num(question.bounty)}</span>
            <span class="question-bounty-unit">方块</span>
            <span class="question-pill ${state}">${pillText}</span>
          </div>
          <div class="question-state">${questionStateText(thread)}</div>
        </div>
      </div>
      ${authorHint}
    </div>`;
  }

  /** 导航帖的地址卡：类型徽章 + 完整网址 + 一键打开 / 复制地址。
   *  域名命中开发者平台已审核的链接卡片时（thread.navigation.card），
   *  换成品牌色描边、图标、徽章与卡片标题；没有 card 时保持原来的紫色地址卡。 */
  function navigationCardHtml(thread) {
    const nav = thread.navigation || {};
    const url = String(nav.url || '');
    const isServer = nav.kind === 'server';
    const canOpen = /^https?:\/\//i.test(url);
    const card = nav.card && typeof nav.card === 'object' ? nav.card : null;

    if (card) {
      const color = /^#[0-9a-f]{6}$/i.test(String(card.color || '')) ? String(card.color) : '#2e7d32';
      const channels = [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));
      const rgba = (alpha) => `rgba(${channels[0]}, ${channels[1]}, ${channels[2]}, ${alpha})`;
      // 深色模式下把品牌色往白色方向提亮，保证标题在小卡片上仍然清楚
      const isDark = document.documentElement.dataset.theme === 'dark';
      const ink = isDark
        ? `rgb(${channels.map((value) => Math.round(value + (255 - value) * 0.5)).join(', ')})`
        : color;
      const icon = /^https:\/\//i.test(String(card.icon || '')) ? String(card.icon) : '';
      const title = String(card.title || '').trim() || url;
      const description = String(card.description || '').trim();
      const badge = String(card.badge || '').trim();
      const domain = String(card.domain || '').trim();
      return `<div class="nav-card has-card" style="--navc: ${color}; --navc-ink: ${ink}; --navc-soft: ${rgba(0.14)}; --navc-line: ${rgba(0.36)}">
        <div class="nav-main">
          <span class="nav-gift nav-brand-icon" aria-hidden="true">${
            icon
              ? `<img class="nav-brand-img" src="${BB.esc(icon)}" alt="" loading="lazy">`
              : isServer
                ? '🖥️'
                : '🌐'
          }</span>
          <div class="nav-text">
            <div class="nav-line">
              <span class="nav-label">${isServer ? '服务器地址' : '网站'}</span>
              <a class="nav-url nav-brand-title" href="${canOpen ? BB.esc(url) : 'javascript:void 0'}"${
                canOpen ? ' target="_blank" rel="noopener noreferrer"' : ''
              }>${BB.esc(title)}</a>
              ${badge ? `<span class="nav-brand-badge">${BB.esc(badge)}</span>` : ''}
            </div>
            ${description ? `<p class="nav-brand-desc">${BB.esc(description)}</p>` : ''}
            <div class="nav-state">${
              domain ? `${BB.esc(domain)} · ` : ''
            }${canOpen ? '点「一键打开」直达这个网站' : '地址暂时打不开'}</div>
          </div>
        </div>
        <div class="nav-actions">
          ${canOpen ? '<button type="button" class="btn btn-primary btn-sm" data-act="nav-open">🔗 一键打开</button>' : ''}
          <button type="button" class="btn btn-ghost btn-sm" data-act="nav-copy">📋 复制地址</button>
        </div>
      </div>`;
    }

    return `<div class="nav-card${isServer ? ' server' : ''}">
      <div class="nav-main">
        <span class="nav-gift" aria-hidden="true">${isServer ? '🖥️' : '🌐'}</span>
        <div class="nav-text">
          <div class="nav-line">
            <span class="nav-label">${isServer ? '服务器地址' : '网址'}</span>
            <a class="nav-url" href="${canOpen ? BB.esc(url) : 'javascript:void 0'}"${
              canOpen ? ' target="_blank" rel="noopener noreferrer"' : ''
            }>${BB.esc(url)}</a>
          </div>
          <div class="nav-state">${
            isServer ? '进游戏添加服务器时粘贴这个地址就能加入' : '点「一键打开」就能在浏览器里直达这个网站'
          }</div>
        </div>
      </div>
      <div class="nav-actions">
        ${canOpen ? '<button type="button" class="btn btn-primary btn-sm" data-act="nav-open">🔗 一键打开</button>' : ''}
        <button type="button" class="btn btn-ghost btn-sm" data-act="nav-copy">📋 复制地址</button>
      </div>
    </div>`;
  }

  /**
   * 投影帖的「投影文件」卡：每个版本一行，点「3D 预览」在弹层里直接转着看，
   * 不用先下载、也不用装模组（预览页在 iframe 里跑同一套网页预览）。
   */
  function schematicCardHtml(thread) {
    const schematic = thread.schematic;
    if (!schematic) return '';
    const files =
      Array.isArray(schematic.files) && schematic.files.length
        ? schematic.files
        : [
            {
              id: 0,
              label: schematic.name || schematic.file_name || '投影',
              file_name: schematic.file_name || '',
              file_size: schematic.file_size || 0,
              downloads: schematic.downloads || 0,
            },
          ];
    const rows = files
      .map((file) => {
        const label = file.label || file.file_name || '投影';
        const meta = [file.file_name, BB.humanSize(file.file_size || 0), `${BB.num(file.downloads || 0)} 次下载`]
          .filter(Boolean)
          .join(' · ');
        return `<div class="sch-file">
          <span class="label">${BB.esc(label)}</span>
          <span class="meta">${BB.esc(meta)}</span>
          <span class="actions">
            <button type="button" class="btn btn-primary btn-sm" data-sch-preview="${Number(file.id) || 0}">3D 预览</button>
          </span>
        </div>`;
      })
      .join('');
    return `<section class="sch-card">
      <div class="sch-card-head">
        <span class="t">📐 投影文件</span>
        ${schematic.name ? `<span class="m">${BB.esc(schematic.name)}</span>` : ''}
        ${files.length > 1 ? `<span class="chip chip-grey">${files.length} 个版本</span>` : ''}
      </div>
      ${rows}
    </section>`;
  }

  /**
   * 资源帖的「资源文件」卡（模组 / 资源包 / 光影包 / 数据包）：
   * 每个版本一行，直接给公开下载直链（服务端计数后 302 到 CDN），
   * 兼容范围、文件大小和下载次数都摆在一起，和启动器的资源详情页口径一致。
   */
  function resourceCardHtml(thread) {
    const resource = thread.resource;
    if (!resource) return '';
    const KIND_LABELS = {
      mod: '模组',
      resourcepack: '资源包',
      shader: '光影包',
      datapack: '数据包',
    };
    const kindLabel = KIND_LABELS[resource.kind] || '资源';
    const versions =
      Array.isArray(resource.versions) && resource.versions.length
        ? resource.versions
        : resource.latest_version
          ? [resource.latest_version]
          : [];
    const rows = versions.length
      ? versions
          .map((version) => {
            const compat = [
              (version.game_versions || []).slice(0, 3).join(', '),
              resource.kind === 'mod' ? (version.loaders || []).join(', ') : '',
            ]
              .filter(Boolean)
              .join(' · ');
            const meta = [
              version.name,
              compat,
              BB.humanSize(version.file_size || 0),
              `${BB.num(version.downloads || 0)} 次下载`,
            ]
              .filter(Boolean)
              .join(' · ');
            const label = version.version
              ? `v${BB.esc(version.version)}`
              : BB.esc(version.name || '版本');
            return `<div class="sch-file">
          <span class="label">${label}</span>
          <span class="meta">${BB.esc(meta)}</span>
          <span class="actions">
            <a class="btn btn-primary btn-sm" href="/api/forum-resources/versions/${Number(version.id) || 0}/file">下载</a>
          </span>
        </div>`;
          })
          .join('')
      : '<div class="sch-file sch-file-empty"><span class="meta">还没有上传可下载的版本</span></div>';
    return `<section class="sch-card">
      <div class="sch-card-head">
        <span class="t">📦 ${kindLabel}</span>
        ${resource.latest_version && resource.latest_version.version
          ? `<span class="m">v${BB.esc(resource.latest_version.version)}</span>`
          : ''}
        ${versions.length > 1 ? `<span class="chip chip-grey">${versions.length} 个版本</span>` : ''}
      </div>
      ${rows}
    </section>`;
  }


  function openSchematicPreview(thread, fileId) {
    let modal = document.getElementById('pvModal');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'pvModal';
      modal.className = 'pv-modal';
      modal.hidden = true;
      modal.innerHTML = `<div class="pv-modal-box">
        <button type="button" class="pv-modal-close" aria-label="关闭预览">×</button>
        <iframe title="投影 3D 预览" allow="fullscreen" allowfullscreen></iframe>
      </div>`;
      document.body.appendChild(modal);
      const close = () => closeSchematicPreview();
      modal.querySelector('.pv-modal-close').addEventListener('click', close);
      modal.addEventListener('click', (event) => {
        if (event.target === modal) close();
      });
      document.addEventListener('keydown', (event) => {
        if (event.key === 'Escape' && !modal.hidden) close();
      });
      // 焦点在 iframe 里时按 Esc：预览页会 postMessage 过来，由这里关掉弹层
      window.addEventListener('message', (event) => {
        if (event.origin !== location.origin) return;
        if (event.data && event.data.type === 'bb-preview-close' && !modal.hidden) close();
      });
    }
    const iframe = modal.querySelector('iframe');
    iframe.src = `/preview.html?embed=1&thread=${thread.id}&file=${Number(fileId) || 0}`;
    modal.hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeSchematicPreview() {
    const modal = document.getElementById('pvModal');
    if (!modal) return;
    modal.hidden = true;
    const iframe = modal.querySelector('iframe');
    if (iframe) iframe.src = 'about:blank';
    document.body.style.overflow = '';
  }

  /** 帖子轮播：thread.carousel 里的图片与 B 站视频（服务端按顺序给全，最多 8 条）。
   *  图片点开灯箱，B 站视频点击后原位换成官方播放器 iframe（不点不加载，省流量）。 */
  function carouselHtml(thread) {
    const items = thread.carousel || [];
    if (!items.length) return '';
    const slides = items
      .map((item, index) => {
        if (item.kind === 'bilibili') {
          const bv = (String(item.url || '').match(/BV[0-9A-Za-z]+/) || [''])[0];
          return `<div class="carousel-slide" data-index="${index}">
            <div class="carousel-video">
              <button type="button" class="btn btn-ghost carousel-play" data-act="car-play" data-bv="${BB.esc(bv)}">▶ 播放 B 站视频</button>
              <span class="carousel-video-hint">${BB.esc(bv)}</span>
            </div>
          </div>`;
        }
        const src = item.thumb || item.url;
        return `<div class="carousel-slide" data-index="${index}">
          <a class="img-link" data-full="${BB.esc(item.url)}" href="javascript:void 0">
            <img src="${BB.esc(src)}" loading="lazy" alt="轮播图 ${index + 1}">
          </a>
        </div>`;
      })
      .join('');
    const dots = items
      .map(
        (_, index) =>
          `<button type="button" class="carousel-dot${index === 0 ? ' active' : ''}" data-dot="${index}" aria-label="第 ${index + 1} 张"></button>`,
      )
      .join('');
    return `<div class="carousel" data-carousel data-count="${items.length}">
      <div class="carousel-frame">
        <div class="carousel-track" data-track>${slides}</div>
        ${items.length > 1 ? '<button type="button" class="carousel-nav prev" data-act="car-prev" aria-label="上一张">‹</button><button type="button" class="carousel-nav next" data-act="car-next" aria-label="下一张">›</button>' : ''}
      </div>
      ${items.length > 1 ? `<div class="carousel-footer"><div class="carousel-dots" data-dots>${dots}</div><span class="carousel-counter" data-counter>1 / ${items.length}</span></div>` : ''}
    </div>`;
  }

  /** 轮播交互：翻页 / 圆点跳转 / 自动轮播（悬停暂停） / B 站视频点击换成播放器 */
  function bindCarousel(head, thread) {
    const carousel = head.querySelector('[data-carousel]');
    if (!carousel) return;
    const count = Number(carousel.dataset.count) || 0;
    if (count <= 0) return;
    const track = carousel.querySelector('[data-track]');
    const counter = carousel.querySelector('[data-counter]');
    let index = 0;
    let timer = null;

    const apply = () => {
      if (track) track.style.transform = `translateX(-${index * 100}%)`;
      carousel.querySelectorAll('.carousel-dot').forEach((dot, dotIndex) => {
        dot.classList.toggle('active', dotIndex === index);
      });
      if (counter) counter.textContent = `${index + 1} / ${count}`;
    };
    const goTo = (target) => {
      index = ((target % count) + count) % count;
      apply();
    };

    const stopAuto = () => {
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
    };
    const startAuto = () => {
      stopAuto();
      if (count > 1) timer = setInterval(() => goTo(index + 1), 5000);
    };

    carousel.querySelector('[data-act="car-prev"]')?.addEventListener('click', () => goTo(index - 1));
    carousel.querySelector('[data-act="car-next"]')?.addEventListener('click', () => goTo(index + 1));
    carousel.querySelectorAll('[data-dot]').forEach((dot) => {
      dot.addEventListener('click', () => goTo(Number(dot.dataset.dot) || 0));
    });
    // B 站视频：点击后原位换成官方播放器 iframe（与正文里 B 站链接同一套拼法）
    carousel.querySelectorAll('[data-act="car-play"]').forEach((button) => {
      button.addEventListener('click', () => {
        const bv = button.dataset.bv || '';
        const holder = button.closest('.carousel-video');
        if (!holder || !bv) return;
        holder.innerHTML =
          `<iframe class="carousel-video-frame" src="https://player.bilibili.com/player.html?bvid=${BB.esc(bv)}&autoplay=0&danmaku=0" loading="lazy" allowfullscreen scrolling="no" frameborder="0"></iframe>`;
      });
    });
    carousel.addEventListener('mouseenter', stopAuto);
    carousel.addEventListener('mouseleave', startAuto);
    startAuto();
  }

  // ---------------------------------------------------------------- 渲染

  function likeButton(post) {
    const liked = post.liked ? ' liked' : '';
    return `<button type="button" class="act${liked}" data-act="like" data-post="${post.id}" title="给这一楼点个赞">
      <span class="act-ico">👍</span><span data-like-count>${post.likes || 0}</span>
    </button>`;
  }

  function childHtml(child) {
    const author = child.author || {};
    const name = author.display_name || author.username || '未知用户';
    const mine = me && me.id === author.id;
    return `<div class="child" data-post-id="${child.id}">
      ${BB.avatar(author, 'avatar-sm')}
      <div class="child-body">
        <div class="child-head">
          <a class="name" href="/user.html?id=${author.id}">${BB.esc(name)}</a>
          ${author.role === 'admin' ? '<span class="chip chip-grey">管理员</span>' : author.role === 'moderator' ? '<span class="chip chip-grey">次级管理员</span>' : ''}
          <span class="child-time">${BB.time(child.created_at)}</span>
          <span class="floor">#${child.floor}</span>
        </div>
        <div class="child-content">${
          child.deleted ? '<span class="deleted">该楼层已删除</span>' : BB.md(child.content)
        }</div>
        <div class="child-actions">
          ${child.deleted ? '' : `<button type="button" class="act" data-act="reply" data-post="${child.id}">回复</button>`}
          ${child.deleted ? '' : likeButton(child)}
          ${!child.deleted && !mine && me ? `<button type="button" class="act" data-act="report" data-post="${child.id}">举报</button>` : ''}
          ${mine && !child.deleted ? `<button type="button" class="act danger" data-act="delete-child" data-post="${child.id}">删除</button>` : ''}
        </div>
      </div>
    </div>`;
  }

  function postHtml(post) {
    const author = post.author || {};
    const mine = me && me.id === author.id;
    const name = author.display_name || author.username || '未知用户';
    const joined = author.joined_at ? `注册于 ${BB.datetime(author.joined_at).slice(0, 10)}` : '';
    const children = post.children || [];
    const visible = children.slice(0, 6);
    const hidden = children.slice(6);
    const hasHidden = hidden.length > 0;
    const isOp = post.floor === 1;
    const question = currentThread ? currentThread.question : null;
    const isWinner = !!question && question.winner_post_id === post.id;
    const isAnswer = !!question && post.floor > 1;
    // 「采纳」放在楼层右上角：这是问答里最该被看见的操作，不埋在操作行的小胶囊里
    const acceptButton = canAcceptPost(currentThread, post)
      ? `<button type="button" class="head-accept" data-act="accept" data-post="${post.id}" title="采纳这层回答，赏金立刻发给对方">采纳 · 发放 ${BB.num(
          currentThread.question.bounty,
        )} 方块</button>`
      : '';

    return `<article class="post${isOp ? ' is-op' : ''}${isAnswer ? ' is-answer' : ''}${isWinner ? ' is-winner' : ''}" id="post-${post.id}" data-post-id="${post.id}">
      <div class="post-side">
        ${BB.avatar(author)}
        <a class="name" href="/user.html?id=${author.id}">${BB.esc(name)}</a>
        <div class="role">${author.role === 'admin' ? '<span class="chip chip-grey">管理员</span>' : author.role === 'moderator' ? '<span class="chip chip-grey">次级管理员</span>' : ''}</div>
        <div class="counts">
          <span>${BB.num(author.post_count || 0)} 帖 · ${BB.num(author.thread_count || 0)} 主题</span>
          ${joined ? `<span>${joined}</span>` : ''}
        </div>
      </div>
      <div class="post-body">
        <div class="post-head">
          ${isOp ? '<span class="chip chip-op">楼主</span>' : ''}
          ${isAnswer ? '<span class="answer-tag">回答</span>' : ''}
          ${isWinner ? `<span class="chip chip-bounty">🏆 赏金得主 +${BB.num(question.bounty)} 方块</span>` : ''}
          <span class="post-time" title="${BB.datetime(post.created_at)}">${BB.time(post.created_at)}</span>
          ${post.edit_count > 0 ? '<span class="edited">已编辑</span>' : ''}
          <span class="post-head-right">
            <span class="floor">${post.floor} 楼</span>
            ${acceptButton}
          </span>
        </div>
        <div class="post-content">${
          post.deleted ? '<span class="deleted">该楼层已被作者或管理员删除</span>' : BB.md(post.content)
        }</div>
        <div class="post-actions">
          ${post.deleted ? '' : `<button type="button" class="act" data-act="reply" data-post="${post.id}">回复</button>`}
          ${post.deleted ? '' : `<button type="button" class="act" data-act="quote" data-post="${post.id}">引用</button>`}
          ${post.deleted ? '' : likeButton(post)}
          <button type="button" class="act" data-act="copy-link" data-post="${post.id}">复制链接</button>
          <span class="act-gap"></span>
          ${canEditPost(post) ? `<button type="button" class="act" data-act="edit" data-post="${post.id}">编辑</button>` : ''}
          ${!post.deleted && !mine && me ? `<button type="button" class="act" data-act="report" data-post="${post.id}">举报</button>` : ''}
          ${canEditPost(post) ? `<button type="button" class="act danger" data-act="delete" data-post="${post.id}">删除</button>` : ''}
        </div>
        ${
          children.length
            ? `<div class="children" data-children="${children.length}">
                 ${visible.map((child) => childHtml(child)).join('')}
                 <div class="children-more hidden" data-more>${hidden.map((child) => childHtml(child)).join('')}</div>
                 ${hasHidden ? `<button type="button" class="children-toggle" data-act="toggle-children">查看全部 ${children.length} 条回复</button>` : ''}
               </div>`
            : ''
        }
      </div>
    </article>`;
  }

  // ---------------------------------------------------------------- 评论区

  function commentHtml(comment) {
    const author = comment.author || {};
    const mine = me && me.id === author.id;
    const canDelete = !!me && (mine || BB.isAdmin());
    const name = author.display_name || author.username || '未知用户';
    const role = author.role === 'admin' ? '管理员' : author.role === 'moderator' ? '次级管理员' : '';
    return `<article class="comment card" id="comment-${comment.id}" data-comment-id="${comment.id}">
      <div class="comment-head">
        ${BB.avatar(author, 'avatar-sm')}
        <div class="comment-who">
          <a class="name" href="/user.html?id=${author.id}">${BB.esc(name)}</a>
          ${role ? `<span class="chip chip-grey">${role}</span>` : ''}
          <span class="comment-time" title="${BB.datetime(comment.created_at)}">${BB.time(comment.created_at)}</span>
        </div>
        <button type="button" class="comment-like${comment.liked ? ' liked' : ''}" data-act="comment-like" data-comment="${comment.id}" title="给这条评论点个赞">
          <span class="act-ico">👍</span><span data-like-count>${comment.likes || 0}</span>
        </button>
      </div>
      <div class="comment-content post-content">${BB.md(comment.content)}</div>
      <div class="comment-actions">
        <button type="button" class="act" data-act="comment-reply" data-comment="${comment.id}">回复</button>
        ${canDelete ? `<button type="button" class="act danger" data-act="comment-delete" data-comment="${comment.id}">删除</button>` : ''}
        ${!mine && me ? `<button type="button" class="act" data-act="comment-report" data-comment="${comment.id}">举报</button>` : ''}
      </div>
    </article>`;
  }

  function bindCommentActions() {
    document.querySelectorAll('[data-act^="comment-"]').forEach((button) => {
      const commentId = Number(button.dataset.comment);
      if (!commentId) return;
      const action = button.dataset.act;

      if (action === 'comment-like') {
        button.addEventListener('click', async () => {
          if (!me) {
            location.href = BB.loginLink();
            return;
          }
          try {
            const result = await BB.api(`/api/comments/${commentId}/like`, { method: 'POST', body: {} });
            button.classList.toggle('liked', result.liked);
            const count = button.querySelector('[data-like-count]');
            if (count) count.textContent = result.likes;
          } catch (error) {
            BB.toast(error.message, 'error');
          }
        });
        return;
      }

      if (action === 'comment-reply') {
        button.addEventListener('click', () => {
          if (!me) {
            location.href = BB.loginLink();
            return;
          }
          const box = document.getElementById('commentBox');
          const card = document.getElementById('commentComposerCard');
          if (!box) return;
          // 评论没有楼中楼：回复就是在自己的评论里 @ 对方
          const name = (button.closest('.comment')?.querySelector('.comment-who .name')?.textContent || '').trim();
          const prefix = name ? `@${name} ` : '';
          if (!prefix || !box.value.includes(prefix)) {
            box.value = `${prefix}${box.value}`;
            box.focus();
            box.setSelectionRange(box.value.length, box.value.length);
            box.dispatchEvent(new Event('input'));
          }
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        return;
      }

      if (action === 'comment-delete') {
        button.addEventListener('click', async () => {
          if (!confirm('确定删除这条评论吗？')) return;
          try {
            await BB.api(`/api/comments/${commentId}`, { method: 'DELETE' });
            BB.toast('评论已删除', 'ok');
            location.reload();
          } catch (error) {
            BB.toast(error.message, 'error');
          }
        });
        return;
      }

      if (action === 'comment-report') {
        button.addEventListener('click', async () => {
          if (!me) {
            location.href = BB.loginLink();
            return;
          }
          const reason = prompt('举报理由（例如：广告、人身攻击、刷屏）', '');
          if (reason === null) return;
          try {
            await BB.api(`/api/comments/${commentId}/report`, { method: 'POST', body: { reason } });
            BB.toast('已提交举报，管理员会尽快处理', 'ok');
          } catch (error) {
            BB.toast(error.message, 'error');
          }
        });
      }
    });
  }

  /** 评论区的发表框：登录 / 锁定两种前置状态和楼层回复框一致 */
  function renderCommentComposer(thread) {
    const host = document.getElementById('composerHost');
    const tutorial = isTutorialThread(thread);
    if (!me) {
      host.innerHTML = `<section class="card composer">
        <h3>来说两句？</h3>
        <p class="muted small" style="margin-bottom: 12px">登录后就能评论${tutorial ? '这篇教程' : '这个资源'}，也可以用同一账号在方块盒子论坛发帖。</p>
        <div class="composer-foot"><a class="btn btn-primary" href="${BB.loginLink()}">登录 / 注册</a></div>
      </section>`;
      return;
    }

    if (thread.locked && !BB.isAdmin()) {
      host.innerHTML = `<section class="card composer">
        <h3>主题已锁定</h3>
        <p class="muted small">这个主题已由管理员锁定，暂时不能评论。</p>
      </section>`;
      return;
    }

    host.innerHTML = `<section class="card composer" id="commentComposerCard">
      <div class="composer-head">
        ${BB.avatar(me, 'avatar-sm')}
        <h3>发表评论</h3>
        <span class="composer-hint">支持 Markdown · 可直接粘贴图片</span>
      </div>
      <div id="commentComposerError"></div>
      <textarea class="textarea" id="commentBox" placeholder="看过之后想说点什么…支持 Markdown：**加粗**、\`代码\`，也能直接粘贴或拖入图片" style="min-height:110px"></textarea>
      <div class="composer-foot">
        <span class="muted small">以 ${BB.esc(me.display_name || me.username)} 的身份评论 · 草稿自动保存 · Ctrl + Enter 发送</span>
        <span class="composer-count" id="commentCount">0 字</span>
        <button class="btn btn-primary" id="commentSubmit">发表评论</button>
      </div>
    </section>`;

    const box = document.getElementById('commentBox');
    const errorHost = document.getElementById('commentComposerError');
    const submit = document.getElementById('commentSubmit');
    const counter = document.getElementById('commentCount');

    const updateCount = () => {
      if (counter) counter.textContent = `${[...box.value.trim()].length} 字`;
    };

    const sendComment = async () => {
      const content = box.value.trim();
      if (!content) {
        BB.showError(errorHost, '评论内容不能为空');
        return;
      }
      submit.disabled = true;
      submit.textContent = '发送中…';
      try {
        const result = await BB.api(`/api/threads/${thread.id}/comments`, {
          method: 'POST',
          body: { content },
        });
        BB.draft.clear(`comment:${thread.id}`);
        const newId = result && result.comment ? result.comment.id : 0;
        location.href = `/thread.html?id=${thread.id}${newId ? `#comment-${newId}` : ''}`;
      } catch (error) {
        BB.showError(errorHost, error.message);
        submit.disabled = false;
        submit.textContent = '发表评论';
      }
    };

    const insertImageFiles = BB.attachImagePaste(box);
    BB.attachMentions(box);
    BB.bindDraft(box, `comment:${thread.id}`);
    BB.attachMarkdownEditor(box, { imageFiles: insertImageFiles });

    box.addEventListener('input', updateCount);
    box.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        sendComment();
      }
    });
    submit.addEventListener('click', sendComment);
    updateCount();
  }

  // ---------------------------------------------------------------- 转载认领

  const claimNameOf = (user) =>
    (user && (user.display_name || user.username)) || '某位用户';

  function claimStatusText(status) {
    if (status === 'pending') return '等待作者确认';
    if (status === 'approved') return '已转移作品';
    if (status === 'rejected') return '已被拒绝';
    if (status === 'cancelled') return '已撤回';
    return '';
  }

  /** 认领相关弹窗（同款居中遮罩）：点遮罩或 Esc 关闭 */
  function showClaimModal(innerHtml) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `<div class="modal-card modal-wide" role="dialog" aria-modal="true">${innerHtml}</div>`;
    document.body.appendChild(mask);
    document.body.classList.add('modal-open');
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    const close = () => {
      mask.remove();
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
    document.addEventListener('keydown', onKey);
    mask.addEventListener('click', (event) => {
      if (event.target === mask) {
        close();
        return;
      }
      if (event.target.closest('[data-close]')) close();
    });
    return { mask, close };
  }

  /** 提交认领：填一句说明，提交后等转载作者确认 */
  function openClaimSubmit(thread) {
    const { mask, close } = showClaimModal(`
      <h3>认领该内容</h3>
      <p class="muted small">作品：《${BB.esc(thread.title)}》 · 转载作者：${BB.esc(claimNameOf(thread.author))}</p>
      <p class="muted small">如果你是原作品的作者，可以提交认领并向转载作者说明情况；对方同意后，作品会转到你的创作中心。</p>
      <div class="field">
        <label>认领说明（最多 300 字）</label>
        <textarea class="textarea" id="claimMessage" maxlength="300">我是这个作品的原创作者，请把作品转给我。</textarea>
      </div>
      <div class="modal-error" id="claimSubmitError"></div>
      <div class="modal-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-close>取消</button>
        <button type="button" class="btn btn-primary btn-sm" data-submit>提交认领</button>
      </div>`);
    const errorHost = mask.querySelector('#claimSubmitError');
    const submit = mask.querySelector('[data-submit]');
    submit.addEventListener('click', async () => {
      const message = (mask.querySelector('#claimMessage').value || '').trim();
      submit.disabled = true;
      try {
        await BB.api(`/api/threads/${thread.id}/claim`, { method: 'POST', body: { message } });
        close();
        BB.toast('认领已提交，转载作者确认后作品会转到你名下', 'ok');
        location.reload();
      } catch (error) {
        submit.disabled = false;
        errorHost.textContent = error.message || '提交失败，稍后再试';
      }
    });
  }

  /** 转载作者：列出这个帖子里等待处理的认领（多条时先选人） */
  async function openThreadClaims(thread) {
    let data;
    try {
      data = await BB.api(`/api/me/claims?box=incoming&status=pending&thread_id=${thread.id}`);
    } catch (error) {
      BB.toast(error.message || '读取认领请求失败', 'error');
      return;
    }
    const claims = data.claims || [];
    if (!claims.length) {
      BB.toast('目前没有待处理的认领请求');
      return;
    }
    if (claims.length === 1) {
      openClaimChat(claims[0].id, () => location.reload());
      return;
    }
    const { mask, close } = showClaimModal(`
      <h3>认领请求（${claims.length}）</h3>
      <div class="claim-list">
        ${claims
          .map(
            (claim) => `<div class="claim-item">
              <div class="claim-item-main">
                <b>${BB.esc(claimNameOf(claim.claimant))}</b>
                <span class="muted small">${BB.time(claim.created_at)}</span>
                <div class="muted small">${BB.esc(claim.message || '（没有填写认领说明）')}</div>
              </div>
              <button type="button" class="btn btn-primary btn-sm" data-claim-open="${claim.id}">沟通并处理</button>
            </div>`,
          )
          .join('')}
      </div>
      <div class="modal-actions"><button type="button" class="btn btn-ghost btn-sm" data-close>关闭</button></div>`);
    mask.querySelectorAll('[data-claim-open]').forEach((button) => {
      button.addEventListener('click', () => {
        close();
        openClaimChat(Number(button.dataset.claimOpen), () => location.reload());
      });
    });
  }

  /** 认领沟通：双方发消息；转载作者可以同意转移 / 拒绝，认领人可以撤回 */
  function openClaimChat(claimId, onChanged) {
    const { mask, close } = showClaimModal(`
      <h3>认领沟通</h3>
      <div id="claimChatBody"><p class="muted small">正在读取…</p></div>`);
    const body = mask.querySelector('#claimChatBody');
    let detail = null;
    let busy = false;

    const refresh = async () => {
      try {
        detail = await BB.api(`/api/claims/${claimId}`);
        render();
      } catch (error) {
        body.innerHTML = `<p class="modal-error">${BB.esc(error.message || '读取失败')}</p>`;
      }
    };

    const render = () => {
      const claim = detail.claim || {};
      const messages = detail.messages || [];
      const pending = claim.status === 'pending';
      const role = detail.my_role;
      body.innerHTML = `
        <p class="muted small">作品：《${BB.esc((claim.thread && claim.thread.title) || '')}》 · ${claimStatusText(claim.status)}</p>
        <p class="muted small">认领人：${BB.esc(claimNameOf(claim.claimant))} · 转载作者：${BB.esc(claimNameOf(claim.author))}</p>
        ${claim.message ? `<p class="thread-claim-note">认领说明：${BB.esc(claim.message)}</p>` : ''}
        <div class="claim-messages">
          ${
            messages.length
              ? messages
                  .map(
                    (message) => `<div class="claim-msg">
                      <div class="claim-msg-head">${BB.esc(claimNameOf(message.sender))} · ${BB.time(message.created_at)}</div>
                      <div class="claim-msg-body">${BB.esc(message.content)}</div>
                    </div>`,
                  )
                  .join('')
              : '<p class="muted small">还没有沟通记录，可以先和对方说明情况。</p>'
          }
        </div>
        ${
          pending
            ? `<div class="field">
                 <label>发消息</label>
                 <textarea class="textarea" id="claimChatInput" maxlength="500" placeholder="和对方说明情况（最多 500 字）"></textarea>
               </div>
               <div class="modal-error" id="claimChatError"></div>
               <div class="modal-actions">
                 ${role === 'claimant' ? '<button type="button" class="btn btn-ghost btn-sm" data-act="cancel">撤回认领</button>' : ''}
                 ${role === 'author' ? '<button type="button" class="btn btn-ghost btn-sm" data-act="reject">拒绝认领</button>' : ''}
                 <button type="button" class="btn btn-primary btn-sm" data-act="send">发送</button>
                 ${role === 'author' ? '<button type="button" class="btn btn-primary btn-sm" data-act="approve">同意转移作品</button>' : ''}
               </div>`
            : `<div class="modal-error" id="claimChatError"></div>
               <p class="muted small">这张认领单已经处理完了，只能查看沟通记录。</p>`
        }
        <div class="modal-actions"><button type="button" class="btn btn-ghost btn-sm" data-close>关闭</button></div>`;
    };

    mask.addEventListener('click', async (event) => {
      const button = event.target.closest('[data-act]');
      if (!button || busy) return;
      const action = button.dataset.act;
      const errorHost = mask.querySelector('#claimChatError');
      const fail = (error) => {
        if (errorHost) errorHost.textContent = error.message || '操作失败，稍后再试';
      };
      try {
        if (action === 'send') {
          const input = mask.querySelector('#claimChatInput');
          const content = (input ? input.value : '').trim();
          if (!content) {
            if (errorHost) errorHost.textContent = '先写点内容再发送';
            return;
          }
          busy = true;
          button.disabled = true;
          await BB.api(`/api/claims/${claimId}/messages`, { method: 'POST', body: { content } });
          busy = false;
          await refresh();
          return;
        }
        if (action === 'approve') {
          if (
            !confirm(
              `确定把《${detail.claim.thread.title}》转移给${claimNameOf(detail.claim.claimant)}吗？\n\n转移后作品归对方所有，转载标记和原链接会被去掉。`,
            )
          )
            return;
          busy = true;
          button.disabled = true;
          await BB.api(`/api/claims/${claimId}/approve`, { method: 'POST' });
          close();
          BB.toast('作品已转移给认领人', 'ok');
          if (onChanged) onChanged();
          return;
        }
        if (action === 'reject') {
          const reply = prompt('写一句拒绝理由（可留空，会记进沟通记录）', '');
          if (reply === null) return;
          busy = true;
          button.disabled = true;
          await BB.api(`/api/claims/${claimId}/reject`, { method: 'POST', body: { reply } });
          close();
          BB.toast('已拒绝这次认领', 'ok');
          if (onChanged) onChanged();
          return;
        }
        if (action === 'cancel') {
          if (!confirm('确定撤回这次认领吗？撤回后可以重新提交。')) return;
          busy = true;
          button.disabled = true;
          await BB.api(`/api/claims/${claimId}/cancel`, { method: 'POST' });
          close();
          BB.toast('已撤回认领', 'ok');
          if (onChanged) onChanged();
        }
      } catch (error) {
        busy = false;
        button.disabled = false;
        fail(error);
      }
    });

    refresh();
  }

  // ---------------------------------------------------------------- 作品合集

  /** 合集列表里的类型标识：和封面卡用的同一套口径（BB.coverKindOf），问答单独算一类 */
  function collectionKindChip(thread) {
    if (thread && thread.question) return '<span class="chip chip-question">问答</span>';
    const kinds = {
      tutorial: ['教程', 'chip-tutorial'],
      plugin: ['插件', 'chip-grey'],
      schematic: ['投影', 'chip-grey'],
      resource: ['资源', 'chip-grey'],
      website: ['网站', 'chip-nav'],
      server: ['服务器', 'chip-nav'],
      post: ['帖子', 'chip-grey'],
    };
    const meta = kinds[BB.coverKindOf(thread || {})] || kinds.post;
    return `<span class="chip ${meta[1]}">${meta[0]}</span>`;
  }

  /**
   * 「所属合集」卡片：帖子 JSON 带 thread.collection 时挂在正文上方。
   * 先只画合集标题和作者，点「查看同合集作品」再拉 GET /api/collections/:id，
   * 列出除当前帖以外的作品；合集为空、接口 404 或拉取失败都只留标题卡（静默降级），不影响正文。
   */
  function renderCollectionCard(thread) {
    const card = document.getElementById('collectionCard');
    if (!card) return;
    const collection = thread && thread.collection;
    if (!collection || !collection.id) {
      card.classList.add('hidden');
      card.innerHTML = '';
      return;
    }

    const author = thread.author || {};
    const authorName = author.display_name || author.username || '匿名';
    card.classList.remove('hidden');
    card.innerHTML = `
      <h3 class="rail-title">所属合集</h3>
      <div class="collection-summary">
        <span class="collection-name">${BB.esc(collection.title || '未命名合集')}</span>
        <span class="collection-author">作者
          <a href="/user.html?id=${Number(author.id) || 0}">${BB.esc(authorName)}</a>
        </span>
        <button type="button" class="btn btn-ghost btn-sm collection-toggle" data-collection-toggle aria-expanded="false">查看同合集作品</button>
      </div>
      <div class="rail-list collection-list hidden" id="collectionThreadList"></div>`;

    const toggle = card.querySelector('[data-collection-toggle]');
    const list = card.querySelector('#collectionThreadList');
    const authorLink = card.querySelector('.collection-author a');
    let loaded = false;
    let loading = false;

    const collapse = () => {
      toggle.setAttribute('aria-expanded', 'false');
      toggle.textContent = '查看同合集作品';
      list.classList.add('hidden');
    };

    const expand = async () => {
      toggle.setAttribute('aria-expanded', 'true');
      toggle.textContent = '收起同合集作品';
      list.classList.remove('hidden');
      if (loaded || loading) return;
      loading = true;
      list.innerHTML = '<div class="rail-empty">加载中…</div>';
      try {
        const data = await BB.api(`/api/collections/${encodeURIComponent(collection.id)}`);
        const detail = data.collection || {};
        // 合集接口给了作者就用它（帖子作者口径可能受转载影响），没给就沿用帖子作者
        if (detail.author) {
          const name = detail.author.display_name || detail.author.username || authorName;
          if (authorLink) {
            authorLink.textContent = name;
            if (detail.author.id) authorLink.href = `/user.html?id=${Number(detail.author.id)}`;
          }
        }
        const items = (data.threads || []).filter((item) => Number(item.id) !== Number(thread.id));
        list.innerHTML = items.length
          ? items
              .map(
                (item) => `<a class="rail-thread" href="/thread.html?id=${Number(item.id) || 0}">
                  <span class="t">${BB.esc(item.title || '')}</span>
                  <span class="m">${collectionKindChip(item)} ${BB.time(item.created_at) || ''}</span>
                </a>`,
              )
              .join('')
          : '<div class="rail-empty">这个合集里还没有其他作品</div>';
        loaded = true;
      } catch {
        // 合集接口没上线 / 暂时读不到：只提示这一小块，帖子正文照常
        list.innerHTML = '<div class="rail-empty">暂时读不到同合集作品</div>';
      } finally {
        loading = false;
      }
    };

    toggle.addEventListener('click', () => {
      if (toggle.getAttribute('aria-expanded') === 'true') collapse();
      else expand();
    });
  }

  function renderHead(thread) {
    // 有奖问答不再额外挂一个同名徽章：板块胶囊已经写着「有奖问答」，多一个反而重复
    const flags = `${thread.pinned ? '<span class="chip chip-warn">置顶</span>' : ''}${
      thread.locked ? '<span class="chip chip-grey">已锁定</span>' : ''
    }${thread.tutorial ? '<span class="chip chip-tutorial">教程</span>' : ''}`;
    const tags = (thread.tags || [])
      .map(
        (tag) =>
          `<a class="tag" href="/board.html?slug=${encodeURIComponent(thread.board.slug)}&tag=${encodeURIComponent(tag)}">#${BB.esc(tag)}</a>`,
      )
      .join('');

    const adminActions = BB.isAdmin()
      ? `<div class="post-actions thread-admin">
           <button type="button" class="act" data-admin="pin">${thread.pinned ? '取消置顶' : '置顶'}</button>
           <button type="button" class="act" data-admin="lock">${thread.locked ? '取消锁定' : '锁定'}</button>
           <button type="button" class="act danger" data-admin="delete">删除主题</button>
         </div>`
      : '';

    const bookmark = me
      ? `<button type="button" class="btn btn-ghost btn-sm bookmark-btn${thread.bookmarked ? ' active' : ''}" data-bookmark="${thread.id}">
           ${thread.bookmarked ? '★ 已收藏' : '☆ 收藏'}
         </button>`
      : `<a class="btn btn-ghost btn-sm bookmark-btn" href="${BB.loginLink()}">☆ 收藏</a>`;

    const commentMode = isCommentThread(thread);
    const countLine = commentMode
      ? `<span>${BB.num(thread.comment_count || 0)} 条评论</span>`
      : `<span>${BB.num(thread.reply_count || 0)} 条回复</span>`;

    // 转载作品：亮出转载徽章和原作品链接，说明也一并交代（服务端只在转载帖上带 source）；
    // 认领入口跟在出处行下面：原创作者可以认领，转载作者看到的是待处理请求数。
    const claim = thread.claim || null;
    let claimHtml = '';
    if (claim) {
      if (claim.incoming > 0) {
        claimHtml = `<span class="thread-claim-hint">有 ${BB.num(claim.incoming)} 个认领请求，可在「创作中心」处理</span>
          <button type="button" class="btn btn-primary btn-sm" data-claim-act="handle">处理认领</button>`;
      } else if (claim.mine) {
        const mineText =
          claim.mine.status === 'pending'
            ? '已提交认领，等待转载作者确认'
            : claim.mine.status === 'rejected'
              ? '上次认领被转载作者拒绝了'
              : claim.mine.status === 'cancelled'
                ? '上次认领已撤回'
                : '上次认领已处理';
        claimHtml = `<span class="thread-claim-hint">${mineText}</span>
          <button type="button" class="btn btn-ghost btn-sm" data-claim-act="view">查看沟通</button>${
            claim.mine.status !== 'pending'
              ? '<button type="button" class="btn btn-primary btn-sm" data-claim-act="claim">重新认领</button>'
              : ''
          }`;
      } else if (!me) {
        claimHtml = `<a class="btn btn-ghost btn-sm" href="${BB.loginLink()}">认领该内容</a>
          <span class="thread-claim-hint">登录后，如果这是你的原创作品可以认领</span>`;
      } else if (claim.can_claim) {
        claimHtml = `<button type="button" class="btn btn-primary btn-sm" data-claim-act="claim">认领该内容</button>
          <span class="thread-claim-hint">原创作者可以认领，转载作者同意后作品会转到你名下</span>`;
      }
    }
    const sourceBlock =
      thread.source && thread.source.type === 'repost' && thread.source.url
        ? `<div class="thread-source">
            <span class="chip chip-grey">转载</span>
            <span>原作品：<a href="${BB.esc(thread.source.url)}" target="_blank" rel="noopener noreferrer">${BB.esc(
              thread.source.url,
            )}</a></span>${
            thread.source.note
              ? `<span class="thread-source-note">转载说明：${BB.esc(thread.source.note)}</span>`
              : ''
          }
          </div>${
            claimHtml ? `<div class="thread-claim">${claimHtml}</div>` : ''
          }`
        : '';

    document.getElementById('threadHead').innerHTML = `
      ${flags ? `<div class="thread-flags">${flags}</div>` : ''}
      <h1>${BB.esc(thread.title)}</h1>
      <div class="meta">
        ${BB.boardTag(thread.board)}
        <a class="meta-author" href="/user.html?id=${thread.author.id}">
          ${BB.avatar(thread.author, 'avatar-xs')}
          <span>${BB.esc(thread.author.display_name)}</span>
        </a>
        <span class="meta-dot">·</span>
        <span>发布于 ${BB.datetime(thread.created_at)}</span>
        <span class="meta-dot">·</span>
        <span>${BB.num(thread.views)} 次浏览</span>
        <span class="meta-dot">·</span>
        ${countLine}
        ${bookmark}
      </div>
      ${tags ? `<div class="post-tags">${tags}</div>` : ''}
      ${sourceBlock}
      ${isQuestionThread(thread) ? questionCardHtml(thread) : ''}
      ${thread.navigation && thread.navigation.url ? navigationCardHtml(thread) : ''}
      ${carouselHtml(thread)}
      ${schematicCardHtml(thread)}
      ${resourceCardHtml(thread)}
      ${adminActions}`;

    const head = document.getElementById('threadHead');
    const bookmarkButton = head.querySelector('[data-bookmark]');
    if (bookmarkButton) {
      bookmarkButton.addEventListener('click', async () => {
        const result = await BB.toggleBookmark(thread.id);
        if (!result) return;
        thread.bookmarked = result.bookmarked;
        bookmarkButton.classList.toggle('active', result.bookmarked);
        bookmarkButton.textContent = result.bookmarked ? '★ 已收藏' : '☆ 收藏';
        BB.toast(result.bookmarked ? '已收藏，可在个人主页查看' : '已取消收藏', 'ok');
      });
    }

    head.querySelectorAll('[data-admin]').forEach((button) => {
      button.addEventListener('click', async () => {
        const action = button.dataset.admin;
        try {
          if (action === 'pin' || action === 'lock') {
            await BB.api(`/api/admin/threads/${thread.id}`, {
              method: 'PATCH',
              body: action === 'pin' ? { pinned: !thread.pinned } : { locked: !thread.locked },
            });
          } else if (action === 'delete') {
            if (!confirm('确定删除这个主题吗？删除后不可恢复。')) return;
            await BB.api(`/api/threads/${thread.id}`, { method: 'DELETE' });
          }
          location.reload();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });

    // 导航帖地址卡：一键打开交给浏览器新标签，复制地址写进剪贴板
    const navUrl = thread.navigation ? String(thread.navigation.url || '') : '';
    if (navUrl) {
      const openButton = head.querySelector('[data-act="nav-open"]');
      if (openButton) {
        openButton.addEventListener('click', () => {
          window.open(navUrl, '_blank', 'noopener,noreferrer');
        });
      }
      const copyButton = head.querySelector('[data-act="nav-copy"]');
      if (copyButton) {
        copyButton.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(navUrl);
            BB.toast('地址已复制', 'ok');
          } catch {
            // 剪贴板权限被拒时退回手工复制：选中文本让用户 Ctrl + C
            const selection = window.getSelection();
            const range = document.createRange();
            const urlAnchor = head.querySelector('.nav-url');
            if (urlAnchor) {
              range.selectNodeContents(urlAnchor);
              selection.removeAllRanges();
              selection.addRange(range);
            }
            BB.toast('复制失败，请手动选中地址按 Ctrl + C', 'error');
          }
        });
      }

      // 专属卡片的图标是开发者填的外链，加载失败就退回类型图标，别留一个破图
      head.querySelectorAll('.nav-brand-img').forEach((img) => {
        const fallback = () => {
          const iconHost = img.parentElement;
          if (iconHost) {
            iconHost.textContent = thread.navigation && thread.navigation.kind === 'server' ? '🖥️' : '🌐';
          }
        };
        img.addEventListener('error', fallback);
        if (img.complete && img.naturalWidth === 0) fallback();
      });
    }

    // 转载认领：提交认领 / 查看沟通 / 转载作者处理请求
    head.querySelectorAll('[data-claim-act]').forEach((button) => {
      button.addEventListener('click', () => {
        const action = button.dataset.claimAct;
        if (action === 'claim') openClaimSubmit(thread);
        else if (action === 'view' && claim && claim.mine)
          openClaimChat(claim.mine.id, () => location.reload());
        else if (action === 'handle') openThreadClaims(thread);
      });
    });

    // 轮播：翻页、圆点、B 站播放与自动轮播都在这里接上事件
    bindCarousel(head, thread);

    // 投影帖：每个版本一个「3D 预览」按钮，点开在弹层里直接看
    head.querySelectorAll('[data-sch-preview]').forEach((button) => {
      button.addEventListener('click', () => openSchematicPreview(thread, button.dataset.schPreview));
    });
  }

  // ---------------------------------------------------------------- 右侧栏

  async function renderRail(thread, { commentMode = false, tutorialToc = null, attachments = [] } = {}) {
    const rail = document.getElementById('threadRail');
    if (!rail) return;
    const board = thread.board || {};
    const lockedNote = thread.locked
      ? `<div class="rail-note">该主题已锁定，暂不接受新${commentMode ? '评论' : '回复'}</div>`
      : '';

    // 插件帖 / 投影帖：作者绑定的相关链接（官网 / 仓库 / 反馈等），老帖没有就不出这个卡
    const resourceLinks =
      (thread.plugin && thread.plugin.links) ||
      (thread.schematic && thread.schematic.links) ||
      (thread.resource && thread.resource.links) ||
      [];
    const linksCard = resourceLinks.length
      ? `<section class="card rail-card">
          <h3 class="rail-title">相关链接</h3>
          <div class="rail-list">
            ${resourceLinks
              .map(
                (link) =>
                  `<a class="rail-thread rail-link" href="${BB.esc(link.url)}" target="_blank" rel="noopener noreferrer"><span class="t">${BB.esc(
                    link.label || '链接',
                  )} ↗</span><span class="m">${BB.esc(link.url)}</span></a>`,
              )
              .join('')}
          </div>
        </section>`
      : '';

    // 教程帖：正文标题自动生成的目录（正文在当前页才有锚点可跳，翻页时不出这张卡）
    const tocCard =
      tutorialToc && tutorialToc.length
        ? `<section class="card rail-card rail-toc">
            <h3 class="rail-title">目录</h3>
            <nav class="toc-list">
              ${tutorialToc
                .map(
                  (entry) =>
                    `<a class="toc-row toc-level-${entry.level}" data-target="${BB.esc(entry.id)}" href="javascript:void 0">${BB.esc(entry.text)}</a>`,
                )
                .join('')}
            </nav>
          </section>`
        : '';

    // 教程帖：作者上传的资料附件，点一下取下载地址再触发保存
    const attachmentCard = attachments.length
      ? `<section class="card rail-card">
          <h3 class="rail-title">资料附件</h3>
          <div class="rail-list">
            ${attachments
              .map(
                (item) => `<a class="rail-thread rail-attachment" href="javascript:void 0" data-attachment="${item.id}">
                  <span class="t">📎 ${BB.esc(item.name || item.file_name || '附件')}</span>
                  <span class="m">${BB.humanSize(item.file_size)} · ${BB.num(item.downloads || 0)} 次下载</span>
                </a>`,
              )
              .join('')}
          </div>
        </section>`
      : '';

    rail.innerHTML = `
      <section class="card rail-card">
        <h3 class="rail-title">主题信息</h3>
        <div class="rail-stats">
          <div><b>${BB.num(thread.views)}</b><span>浏览</span></div>
          <div><b>${BB.num(commentMode ? thread.comment_count || 0 : thread.reply_count || 0)}</b><span>${
            commentMode ? '评论' : '回复'
          }</span></div>
        </div>
        <div class="rail-info">
          <div class="row"><span class="k">版块</span><span class="v"><a href="/board.html?slug=${encodeURIComponent(
            board.slug,
          )}">${board.icon ? `${board.icon} ` : ''}${BB.esc(board.name)}</a></span></div>
          <div class="row"><span class="k">楼主</span><span class="v"><a href="/user.html?id=${
            thread.author.id
          }">${BB.esc(thread.author.display_name)}</a></span></div>
          <div class="row"><span class="k">发布</span><span class="v">${BB.datetime(thread.created_at)}</span></div>
          <div class="row"><span class="k">${commentMode ? '最后活动' : '最后回复'}</span><span class="v">${BB.time(thread.last_post_at) || '—'}</span></div>
        </div>
        ${lockedNote}
        <button type="button" class="rail-share" data-share>复制本页链接</button>
      </section>

      ${tocCard}
      ${attachmentCard}
      ${linksCard}

      <section class="card rail-card">
        <h3 class="rail-title">同版块主题</h3>
        <div class="rail-list" id="railBoardList"><div class="rail-empty">加载中…</div></div>
      </section>

      <section class="card rail-card">
        <h3 class="rail-title">社区提示</h3>
        <ul class="rail-tips">
          <li>友善交流，就事论事</li>
          <li>提问前先搜一下同类问题</li>
          <li>图片可直接粘贴进回复框</li>
        </ul>
      </section>`;

    const shareButton = rail.querySelector('[data-share]');
    if (shareButton) {
      shareButton.addEventListener('click', () => copyLink(location.href, '本页链接已复制'));
    }

    // 教程目录：点击滚到对应章节，滚动时高亮当前章节
    const tocRows = Array.from(rail.querySelectorAll('.toc-row[data-target]'));
    if (tocRows.length) {
      tocRows.forEach((row) => {
        row.addEventListener('click', () => {
          const target = document.getElementById(row.dataset.target);
          if (!target) return;
          target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          target.classList.add('flash');
          setTimeout(() => target.classList.remove('flash'), 2400);
        });
      });

      const spyTargets = tocRows
        .map((row) => ({ row, el: document.getElementById(row.dataset.target) }))
        .filter((item) => item.el);
      const spy = () => {
        const marker = window.scrollY + 120;
        let active = spyTargets[0];
        for (const item of spyTargets) {
          if (item.el.offsetTop <= marker) active = item;
        }
        tocRows.forEach((row) => row.classList.toggle('active', active && row === active.row));
      };
      window.addEventListener('scroll', spy, { passive: true });
      window.addEventListener('resize', spy);
      spy();
    }

    // 资料附件：取下载地址后触发浏览器保存
    rail.querySelectorAll('[data-attachment]').forEach((row) => {
      row.addEventListener('click', async () => {
        const attachmentId = Number(row.dataset.attachment);
        try {
          const data = await BB.api(`/api/threads/${thread.id}/attachments/${attachmentId}/download`);
          const anchor = document.createElement('a');
          anchor.href = data.url;
          anchor.download = data.filename || '';
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
        } catch (error) {
          BB.toast(error.message || '下载失败', 'error');
        }
      });
    });

    const list = document.getElementById('railBoardList');
    if (!board.slug || !list) return;
    try {
      const data = await BB.api(`/api/boards/${encodeURIComponent(board.slug)}?sort=latest`);
      const items = (data.threads || []).filter((item) => item.id !== thread.id).slice(0, 5);
      list.innerHTML = items.length
        ? items
            .map(
              (item) => `<a class="rail-thread" href="/thread.html?id=${item.id}">
                <span class="t">${BB.esc(item.title)}</span>
                <span class="m">${BB.esc((item.author && item.author.display_name) || '匿名')} · ${BB.num(
                  item.tutorial ? item.comment_count : item.reply_count,
                )} ${item.tutorial ? '评论' : '回复'}</span>
              </a>`,
            )
            .join('')
        : '<div class="rail-empty">这个版块还没有其他主题</div>';
    } catch {
      list.innerHTML = '<div class="rail-empty">暂时读不到同版块主题</div>';
    }
  }

  // ---------------------------------------------------------------- 回复框

  function replyTargetHtml() {
    if (!replyTarget) return '';
    return `<div class="reply-target" id="replyTargetBar">
      <span>正在回复 <b>${BB.esc(replyTarget.name)}</b> 的第 ${replyTarget.floor} 楼</span>
      <button type="button" id="clearReplyTarget">取消</button>
    </div>`;
  }

  function renderComposer(thread) {
    const host = document.getElementById('composerHost');
    const questionMode = !!thread.question;
    if (!me) {
      host.innerHTML = `<section class="card composer">
        <h3>${questionMode ? '想回答这个问题？' : '想参与讨论？'}</h3>
        <p class="muted small" style="margin-bottom: 12px">登录后就能${questionMode ? '回答' : '回复'}这个主题，也可以用同一账号在方块盒子论坛发帖。</p>
        <div class="composer-foot"><a class="btn btn-primary" href="${BB.loginLink()}">登录 / 注册</a></div>
      </section>`;
      return;
    }

    if (thread.locked && !BB.isAdmin()) {
      host.innerHTML = `<section class="card composer">
        <h3>主题已锁定</h3>
        <p class="muted small">这个主题已由管理员锁定，暂时不能回复。</p>
      </section>`;
      return;
    }

    host.innerHTML = `<section class="card composer" id="composerCard">
      <div class="composer-head">
        ${BB.avatar(me, 'avatar-sm')}
        <h3>${questionMode ? '写回答' : '回复主题'}</h3>
        <span class="composer-hint">${questionMode ? '你的回答会参与点赞与采纳' : '支持 Markdown · 可直接粘贴图片'}</span>
      </div>
      <div id="composerTarget">${replyTargetHtml()}</div>
      <div id="composerError"></div>
      <textarea class="textarea" id="replyBox" placeholder="${
        questionMode
          ? '写下你的答案…支持 Markdown：**加粗**、`代码`、> 引用；输入 @ 可以选人，也能直接粘贴或拖入图片'
          : '说点什么…支持 Markdown：**加粗**、`代码`、> 引用；输入 @ 可以选人，也能直接粘贴或拖入图片'
      }" style="min-height:140px"></textarea>
      <div class="composer-foot">
        <span class="muted small">以 ${BB.esc(me.display_name || me.username)} 的身份${questionMode ? '回答' : '回复'} · 草稿自动保存 · Ctrl + Enter 发送</span>
        <span class="composer-count" id="replyCount">0 字</span>
        <button class="btn btn-primary" id="replyBtn">${questionMode ? '发布回答' : '发表回复'}</button>
      </div>
    </section>`;

    const box = document.getElementById('replyBox');
    const errorHost = document.getElementById('composerError');
    const submit = document.getElementById('replyBtn');
    const counter = document.getElementById('replyCount');

    const updateCount = () => {
      if (!counter) return;
      counter.textContent = `${[...box.value.trim()].length} 字`;
    };

    const sendReply = async () => {
      const content = box.value.trim();
      if (!content) {
        BB.showError(errorHost, '回复内容不能为空');
        return;
      }
      submit.disabled = true;
      submit.textContent = '发送中…';
      try {
        await BB.api(`/api/threads/${thread.id}/posts`, {
          method: 'POST',
          body: { content, ...(replyTarget ? { reply_to: replyTarget.id } : {}) },
        });
        BB.draft.clear(`reply:${thread.id}`);
        location.href = replyTarget
          ? `/thread.html?id=${thread.id}#post-${replyTarget.id}`
          : `/thread.html?id=${thread.id}&page=${current.pagination.pages}#last`;
      } catch (error) {
        BB.showError(errorHost, error.message);
        submit.disabled = false;
        submit.textContent = '发表回复';
      }
    };

    const insertImageFiles = BB.attachImagePaste(box);
    BB.attachMentions(box);
    BB.bindDraft(box, `reply:${thread.id}`);
    BB.attachMarkdownEditor(box, { imageFiles: insertImageFiles });
    bindReplyTargetButtons();

    box.addEventListener('input', updateCount);
    box.addEventListener('keydown', (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
        event.preventDefault();
        sendReply();
      }
    });
    submit.addEventListener('click', sendReply);

    if (BB.param('quote')) {
      box.value = `> ${BB.param('quote')}\n\n`;
    }
    updateCount();
  }

  function bindReplyTargetButtons() {
    const bar = document.getElementById('replyTargetBar');
    if (!bar) return;
    bar.querySelector('#clearReplyTarget').addEventListener('click', () => {
      replyTarget = null;
      document.getElementById('composerTarget').innerHTML = '';
    });
  }

  function setReplyTarget(post) {
    const author = post.author || {};
    replyTarget = {
      id: post.id,
      floor: post.floor,
      name: author.display_name || author.username || '未知用户',
    };
    const host = document.getElementById('composerTarget');
    if (host) host.innerHTML = replyTargetHtml();
    bindReplyTargetButtons();
    const card = document.getElementById('composerCard');
    if (card) {
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      const box = document.getElementById('replyBox');
      if (box) {
        if (!box.value.trim()) box.value = `回复 @${author.username}：`;
        box.focus();
        box.setSelectionRange(box.value.length, box.value.length);
        box.dispatchEvent(new Event('input'));
      }
    }
  }

  // ---------------------------------------------------------------- 复制链接 / 滚动条

  async function copyLink(text, okMessage) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        const helper = document.createElement('textarea');
        helper.value = text;
        helper.setAttribute('readonly', '');
        helper.style.position = 'fixed';
        helper.style.opacity = '0';
        document.body.appendChild(helper);
        helper.select();
        document.execCommand('copy');
        helper.remove();
      }
      BB.toast(okMessage || '链接已复制', 'ok');
    } catch {
      BB.toast('复制失败，可手动复制地址栏链接', 'error');
    }
  }

  function bindScrollChrome() {
    const bar = document.getElementById('readProgress');
    const toTop = document.getElementById('toTop');
    const onScroll = () => {
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      if (toTop) toTop.classList.toggle('show', y > 480);
      if (bar) {
        const span = document.documentElement.scrollHeight - window.innerHeight;
        bar.style.width = `${span > 0 ? Math.min(100, Math.max(0, (y / span) * 100)) : 0}%`;
      }
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    if (toTop) {
      toTop.addEventListener('click', () => window.scrollTo({ top: 0, behavior: 'smooth' }));
    }
    onScroll();
  }

  // ---------------------------------------------------------------- 交互

  function bindActions() {
    document.querySelectorAll('[data-act]').forEach((button) => {
      const postId = Number(button.dataset.post);
      const action = button.dataset.act;
      if (!postId && action !== 'toggle-children') return;
      const post = postCache.get(postId);

      if (action === 'like') {
        button.addEventListener('click', async () => {
          const result = await BB.likePost(postId);
          if (!result) return;
          button.classList.toggle('liked', result.liked);
          const count = button.querySelector('[data-like-count]');
          if (count) count.textContent = result.likes;
          if (post) {
            post.likes = result.likes;
            post.liked = result.liked;
          }
        });
        return;
      }

      if (action === 'copy-link') {
        button.addEventListener('click', () => {
          copyLink(`${location.origin}/thread.html?id=${threadId}#post-${postId}`, '这一楼的链接已复制');
        });
        return;
      }

      button.addEventListener('click', async () => {
        try {
          if (action === 'reply') {
            if (post) setReplyTarget(post);
          } else if (action === 'quote') {
            const box = document.getElementById('replyBox');
            if (!box || !post) return;
            const text = BB.md(post.content);
            const plain = new DOMParser().parseFromString(text, 'text/html').body.innerText || '';
            box.value = `> ${plain.trim().slice(0, 160).replace(/\n+/g, ' ')}\n\n${box.value}`;
            box.focus();
            box.dispatchEvent(new Event('input'));
            setReplyTarget(post);
          } else if (action === 'delete') {
            if (!confirm('确定删除这条回复吗？')) return;
            await BB.api(`/api/posts/${postId}`, { method: 'DELETE' });
            location.reload();
          } else if (action === 'delete-child') {
            if (!confirm('确定删除这条楼中楼回复吗？')) return;
            await BB.api(`/api/posts/${postId}`, { method: 'DELETE' });
            location.reload();
          } else if (action === 'report') {
            await BB.reportPost(postId);
          } else if (action === 'accept') {
            const question = currentThread && currentThread.question;
            if (!question) return;
            if (!confirm(`确定采纳这一层吗？采纳后 ${question.bounty} 方块会立刻发给对方，不能更改。`)) return;
            await BB.api(`/api/threads/${threadId}/question/accept`, {
              method: 'POST',
              body: { post_id: postId },
            });
            BB.toast(`已采纳，${question.bounty} 方块赏金已发放`, 'ok');
            location.reload();
          } else if (action === 'edit') {
            if (post) startEdit(postId);
          } else if (action === 'toggle-children') {
            const container = button.closest('.children');
            const more = container.querySelector('[data-more]');
            const expanded = !more.classList.contains('hidden');
            more.classList.toggle('hidden', expanded);
            button.textContent = expanded ? `查看全部 ${container.dataset.children} 条回复` : '收起回复';
          }
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  function startEdit(postId) {
    const post = postCache.get(postId);
    const element = document.querySelector(`#post-${postId} .post-content`);
    if (!post || !element) return;
    element.innerHTML = `
      <textarea class="textarea" style="min-height:150px"></textarea>
      <div class="edit-actions">
        <button type="button" class="btn btn-primary btn-sm" data-save>保存</button>
        <button type="button" class="btn btn-ghost btn-sm" data-cancel>取消</button>
      </div>`;
    const textarea = element.querySelector('textarea');
    textarea.value = post.content;
    const insertImageFiles = BB.attachImagePaste(textarea);
    BB.attachMentions(textarea);
    BB.attachMarkdownEditor(textarea, { imageFiles: insertImageFiles });
    textarea.focus();
    element.querySelector('[data-cancel]').addEventListener('click', () => load());
    element.querySelector('[data-save]').addEventListener('click', async () => {
      try {
        await BB.api(`/api/posts/${postId}`, { method: 'PATCH', body: { content: textarea.value } });
        BB.toast('已保存', 'ok');
        load();
      } catch (error) {
        BB.toast(error.message, 'error');
      }
    });
  }

  async function load() {
    const data = await BB.api(`/api/threads/${threadId}?page=${page}&per_page=20`);
    current = data;
    currentThread = data.thread;
    const thread = data.thread;

    // 问答帖的回帖区单独加点修饰（回答层左侧暖金细条等），普通帖子不受影响
    const mainColumn = document.querySelector('.thread-main');
    if (mainColumn) mainColumn.classList.toggle('qa-thread', !!thread.question);

    document.title = `${thread.title} · 方块盒子论坛`;
    document.getElementById('crumbs').innerHTML = `
      <a href="/">首页</a><span>›</span>
      <a href="/board.html?slug=${encodeURIComponent(thread.board.slug)}">${BB.esc(thread.board.name)}</a>
      <span>›</span><span>${BB.esc(thread.title)}</span>`;

    postCache.clear();
    data.posts.forEach((post) => {
      postCache.set(post.id, post);
      (post.children || []).forEach((child) => postCache.set(child.id, child));
    });

    renderHead(thread);
    // 合集卡片只吃帖子 JSON 里的 thread.collection，不额外占正文渲染的时间
    renderCollectionCard(thread);

    // 插件帖 / 投影帖 / 教程帖：没有楼层与楼中楼，正文（1 楼）单独一张卡，下面是平铺的评论区
    if (isCommentThread(thread)) {
      const tutorial = isTutorialThread(thread);
      let firstPost = (data.posts || []).find((post) => post.floor === 1 && !post.deleted);
      if (!firstPost && page > 1) {
        // 翻评论页时楼层接口翻过了 1 楼：把第 1 页单独要回来，正文和目录才不会「翻页就消失」
        try {
          const firstPage = await BB.api(`/api/threads/${threadId}?page=1&per_page=20`);
          firstPost = (firstPage.posts || []).find((post) => post.floor === 1 && !post.deleted);
        } catch {
          firstPost = null;
        }
      }

      const comments = await BB.api(`/api/threads/${threadId}/comments?page=${page}&per_page=20`);
      const list = comments.comments || [];
      if (firstPost) postCache.set(firstPost.id, firstPost);
      const navigation = isNavigationThread(thread);
      const navServer = !!thread.navigation && thread.navigation.kind === 'server';
      const bodyHtml = firstPost
        ? `<article class="card thread-body" id="post-${firstPost.id}" data-post-id="${firstPost.id}">
             <div class="thread-body-head">
               <h2 class="thread-body-title">${tutorial ? '教程正文' : '详细信息'}</h2>
               <div class="post-actions thread-body-actions">
                 <button type="button" class="act" data-act="copy-link" data-post="${firstPost.id}">复制链接</button>
                 ${canEditPost(firstPost) ? `<button type="button" class="act" data-act="edit" data-post="${firstPost.id}">编辑正文</button>` : ''}
               </div>
             </div>
             <div class="post-content">${BB.md(firstPost.content)}</div>
           </article>`
        : '';
      const emptyHtml = tutorial
        ? `<div class="card comment-empty">
             <b>还没有评论</b>
             <p class="muted small">看完有什么想法、哪一段没讲清楚，都可以写在下面。</p>
           </div>`
        : navigation
          ? `<div class="card comment-empty">
               <b>还没有评论</b>
               <p class="muted small">去过这个${navServer ? '服务器' : '网站'}的话，说说你的感受或建议。</p>
             </div>`
          : `<div class="card comment-empty">
               <b>还没有评论</b>
               <p class="muted small">用过的感受、遇到的问题、想提的建议，都可以写在下面。</p>
             </div>`;
      document.getElementById('postList').innerHTML =
        bodyHtml + (list.length ? list.map((comment) => commentHtml(comment)).join('') : emptyHtml);
      document.getElementById('pager').innerHTML = BB.pagination(
        comments.pagination,
        (target) => `/thread.html?id=${threadId}&page=${target}`,
      );
      renderCommentComposer(thread);
      bindCommentActions();
      bindActions();
      // 教程帖：目录从正文标题生成，正文在当前页才有锚点可跳
      renderRail(thread, {
        commentMode: true,
        tutorialToc: tutorial && firstPost ? BB.tocOf(firstPost.content) : null,
        attachments: thread.attachments || [],
      });
    } else {
      document.getElementById('postList').innerHTML = data.posts.map(postHtml).join('');
      document.getElementById('pager').innerHTML = BB.pagination(
        data.pagination,
        (target) => `/thread.html?id=${threadId}&page=${target}`,
      );
      renderComposer(thread);
      bindActions();
      renderRail(thread);
    }

    const hash = location.hash || '';
    const anchor = hash.startsWith('#comment-') ? hash : hash.startsWith('#post-') ? hash : '';
    if (anchor) {
      const target = document.querySelector(anchor);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add('flash');
        setTimeout(() => target.classList.remove('flash'), 2400);
      }
    }
  }

  bindScrollChrome();
  await load();
});
