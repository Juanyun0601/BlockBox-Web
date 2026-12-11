BB.boot(async () => {
  const host = document.getElementById('newHost');
  const errorHost = document.getElementById('formError');

  if (!BB.state.me) {
    host.innerHTML = `<div class="card composer">
      <h3>登录后才能发帖</h3>
      <p class="muted small" style="margin-bottom: 14px">用账号密码登录，或者几十秒注册一个。</p>
      <div class="composer-foot">
        <a class="btn btn-primary" href="${BB.loginLink('/new.html')}">登录 / 注册</a>
      </div>
    </div>`;
    return;
  }

  // 入站答题不再拦发帖：没通过的账号直接进入发帖表单
  const TUTORIAL_BOARD = 'tutorial-share';
  const ATTACHMENT_EXTS = ['pdf', 'zip', 'rar', '7z', 'txt', 'md', 'json', 'csv', 'log', 'mp3', 'wav', 'ogg'];
  const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

  const boardData = await BB.api('/api/boards');
  // 插件分享 / 投影分享 / 资源分享是资源板块：必须带文件，只能从启动器「发布 → 资源」发；
  // 教程分享只能从上面的「教程」模式发（固定板块 + 附件 + 目录）；有奖问答同理走「问答」模式。
  // 都从普通发帖下拉里隐藏。
  const boards = (boardData.boards || []).filter(
    (board) =>
      !['plugin-share', 'schematic-share', 'resource-share', 'tutorial-share', 'qa'].includes(board.slug),
  );
  const wanted = BB.param('board');
  const select = document.getElementById('boardSelect');
  select.innerHTML = boards
    .map(
      (board) =>
        `<option value="${BB.esc(board.slug)}"${board.slug === wanted ? ' selected' : ''}>${BB.esc(
          board.icon || '💬',
        )} ${BB.esc(board.name)}</option>`,
    )
    .join('');

  const titleInput = document.getElementById('titleInput');
  const contentInput = document.getElementById('contentInput');
  const submit = document.getElementById('submitBtn');

  // ---------------- 作品合集 ----------------
  // 登录后拉自己的合集填下拉：不加入合集 / 已有合集 / 新建合集…。
  // 选「新建合集…」才露出标题框，发布时把 collection_title 交给服务端顺手建一个；
  // 合集栏对所有发布类型都生效（帖子 / 教程 / 问答都带），不挂在某一种模式上。
  const NEW_COLLECTION = '__new__';
  const collectionField = document.getElementById('collectionField');
  const collectionSelect = document.getElementById('collectionSelect');
  const collectionNewField = document.getElementById('collectionNewField');
  const collectionTitleInput = document.getElementById('collectionTitleInput');
  let myCollections = [];

  const syncCollectionNew = () => {
    const isNew = collectionSelect.value === NEW_COLLECTION;
    collectionNewField.classList.toggle('hidden', !isNew);
    if (isNew) collectionTitleInput.focus();
  };

  const renderCollections = () => {
    collectionSelect.innerHTML = [
      '<option value="">不加入合集</option>',
      ...myCollections.map(
        (item) => `<option value="${Number(item.id) || 0}">${BB.esc(item.title || '未命名合集')}</option>`,
      ),
      `<option value="${NEW_COLLECTION}">新建合集…</option>`,
    ].join('');
    syncCollectionNew();
  };

  // 合集列表不是发帖必需品：拿到就填下拉，拿不到（接口未上线 / 暂时读不到）就把整栏藏起来，
  // 放到后台跑，不挡着编辑器和其它字段的初始化。
  BB.api('/api/collections/mine')
    .then((data) => {
      myCollections = Array.isArray(data.collections) ? data.collections : [];
      renderCollections();
      collectionSelect.addEventListener('change', syncCollectionNew);
    })
    .catch(() => collectionField.classList.add('hidden'));

  const insertImageFiles = BB.attachImagePaste(contentInput);
  BB.attachMentions(contentInput);
  BB.bindDraft(contentInput, 'new-thread');
  const editor = BB.attachMarkdownEditor(contentInput, { imageFiles: insertImageFiles, presets: 'thread' });

  // ---------------- 帖子 / 教程 / 问答 模式切换 ----------------
  // 教程固定发进「教程分享」板块：不选板块，多出资料附件和目录预览。
  // 问答固定发进「有奖问答」板块：不选板块，多出悬赏金额（发布时就从余额里托管）。
  const modePost = document.getElementById('modePost');
  const modeTutorial = document.getElementById('modeTutorial');
  const modeQuestion = document.getElementById('modeQuestion');
  const modeHint = document.getElementById('modeHint');
  const boardField = document.getElementById('boardField');
  const attachmentField = document.getElementById('attachmentField');
  const tocPreviewField = document.getElementById('tocPreviewField');
  const bountyField = document.getElementById('bountyField');
  const bountyInput = document.getElementById('bountyInput');
  const bountyHint = document.getElementById('bountyHint');
  const bountyPresets = document.getElementById('bountyPresets');
  // 活动页等入口可以直接用 ?mode=question / ?mode=tutorial 打开对应模式
  const wantedMode = BB.param('mode');
  let mode =
    wanted === TUTORIAL_BOARD || wantedMode === 'tutorial'
      ? 'tutorial'
      : wantedMode === 'question'
        ? 'question'
        : 'post';
  let myPoints = null;

  // 悬赏快捷金额：点一下就填好，当前金额和按钮对应时按钮高亮
  const syncBountyPresets = () => {
    if (!bountyPresets) return;
    const value = String(Math.floor(Number(bountyInput.value)));
    bountyPresets.querySelectorAll('[data-bounty]').forEach((button) => {
      button.classList.toggle('active', button.dataset.bounty === value);
    });
  };
  if (bountyPresets) {
    bountyPresets.addEventListener('click', (event) => {
      const button = event.target.closest('[data-bounty]');
      if (!button) return;
      bountyInput.value = button.dataset.bounty;
      syncBountyPresets();
    });
  }
  if (bountyInput) bountyInput.addEventListener('input', syncBountyPresets);

  const applyMode = () => {
    const tutorialMode = mode === 'tutorial';
    const questionMode = mode === 'question';
    modePost.classList.toggle('active', mode === 'post');
    modePost.setAttribute('aria-pressed', String(mode === 'post'));
    modeTutorial.classList.toggle('active', tutorialMode);
    modeTutorial.setAttribute('aria-pressed', String(tutorialMode));
    modeQuestion.classList.toggle('active', questionMode);
    modeQuestion.setAttribute('aria-pressed', String(questionMode));
    boardField.classList.toggle('hidden', tutorialMode || questionMode);
    attachmentField.classList.toggle('hidden', !tutorialMode);
    coverField.classList.toggle('hidden', !tutorialMode);
    tocPreviewField.classList.toggle('hidden', !tutorialMode);
    bountyField.classList.toggle('hidden', !questionMode);
    modeHint.textContent = tutorialMode
      ? '图文 / 视频教程与攻略：正文标题自动生成目录，支持折叠块、表格、思维导图，B 站链接直接贴进正文。'
      : questionMode
        ? '悬赏方块提问：发布时托管赏金，别人在下面盖楼回答，你采纳哪一层赏金就发给谁。'
        : '交流讨论、求助提问、分享作品，选一个板块发布。';
    titleInput.placeholder = tutorialMode
      ? '一句话说清这篇教程教什么'
      : questionMode
        ? '一句话说清你要问的问题'
        : '一句话说清问题或想聊的内容';
    if (editor && typeof editor.setPresets === 'function') editor.setPresets(tutorialMode ? 'tutorial' : 'thread');
    updateTocPreview();
    if (questionMode) {
      syncBountyPresets();
      loadPoints();
    }
  };
  modePost.addEventListener('click', () => {
    mode = 'post';
    applyMode();
  });
  modeTutorial.addEventListener('click', () => {
    mode = 'tutorial';
    applyMode();
  });
  modeQuestion.addEventListener('click', () => {
    mode = 'question';
    applyMode();
  });

  // 悬赏金额旁边显示当前余额，省得发到一半才发现方块不够
  const loadPoints = async () => {
    if (myPoints !== null) return;
    try {
      const data = await BB.api('/api/points');
      myPoints = Number(data.points) || 0;
      if (bountyHint) {
        bountyHint.innerHTML = `悬赏 1–500 个方块，你现在有 <b>${myPoints}</b> 个。发布时先从余额里扣下来托管，采纳回答后当场到账，30 天没人采纳就按点赞最高的回答自动发放。`;
      }
    } catch {
      /* 余额拿不到也不影响发布，服务端还会再校验一次 */
    }
  };

  // ---------------- 资料附件（教程模式） ----------------
  const attachmentList = document.getElementById('attachmentList');
  const attachmentAdd = document.getElementById('attachmentAdd');
  const attachmentPicker = document.createElement('input');
  attachmentPicker.type = 'file';
  attachmentPicker.multiple = true;
  attachmentPicker.hidden = true;
  document.body.appendChild(attachmentPicker);
  const attachments = []; // { upload_id, name, file_size }

  const renderAttachments = () => {
    attachmentList.innerHTML = attachments
      .map(
        (item, index) => `<span class="attachment-chip">📎 ${BB.esc(item.name)} <i>${Math.max(
          1,
          Math.round(item.file_size / 1024),
        )} KB</i><button type="button" data-index="${index}" aria-label="移除附件">×</button></span>`,
      )
      .join('');
  };

  attachmentList.addEventListener('click', (event) => {
    const button = event.target.closest('button[data-index]');
    if (!button) return;
    attachments.splice(Number(button.dataset.index), 1);
    renderAttachments();
  });

  attachmentAdd.addEventListener('click', () => attachmentPicker.click());
  attachmentPicker.addEventListener('change', async () => {
    const files = Array.from(attachmentPicker.files || []);
    attachmentPicker.value = '';
    for (const file of files) {
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      if (!ATTACHMENT_EXTS.includes(ext)) {
        BB.toast(`不支持 .${ext} 文件，试试 PDF、压缩包或文本类`, 'error');
        continue;
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        BB.toast(`${file.name} 超过 50MB`, 'error');
        continue;
      }
      if (attachments.length >= 10) {
        BB.toast('资料附件最多 10 个', 'error');
        break;
      }
      BB.toast(`正在上传 ${file.name}…`);
      try {
        const uploaded = await BB.uploadAttachment(file);
        attachments.push({ upload_id: uploaded.upload_id, name: uploaded.name || file.name, file_size: uploaded.file_size || file.size });
        renderAttachments();
        BB.toast(`${file.name} 已添加`, 'ok');
      } catch (error) {
        BB.toast(error.message || '附件上传失败', 'error');
      }
    }
  });

  // ---------------- 封面（教程模式） ----------------
  // 只存图床回执：发布时把 upload_id 带上去，服务端记下缩略图地址，
  // 板块瀑布流只加载这张小图（走 CDN），不占服务器出口流量。
  const coverField = document.getElementById('coverField');
  const coverPreview = document.getElementById('coverPreview');
  const coverPick = document.getElementById('coverPick');
  const coverClear = document.getElementById('coverClear');
  const coverPicker = document.createElement('input');
  coverPicker.type = 'file';
  coverPicker.accept = 'image/png,image/jpeg,image/webp,image/gif';
  coverPicker.hidden = true;
  document.body.appendChild(coverPicker);
  let cover = null; // { upload_id, url, thumb }
  let coverUploading = false;

  const renderCover = () => {
    if (!cover) {
      coverPreview.innerHTML = '<span class="muted small">还没选封面</span>';
      coverClear.classList.add('hidden');
      return;
    }
    coverPreview.innerHTML = `<img src="${BB.esc(BB.media(cover.thumb || cover.url))}" alt="封面预览">`;
    coverClear.classList.remove('hidden');
  };

  coverPick.addEventListener('click', () => coverPicker.click());
  coverClear.addEventListener('click', () => {
    cover = null;
    renderCover();
  });
  coverPicker.addEventListener('change', async () => {
    const file = (coverPicker.files || [])[0];
    coverPicker.value = '';
    if (!file) return;
    if (!/^image\//.test(file.type || '')) {
      BB.toast('封面只支持图片', 'error');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      BB.toast('封面图片别超过 4 MB，先压缩一下', 'error');
      return;
    }
    coverUploading = true;
    coverPick.disabled = true;
    BB.toast('正在上传封面…');
    try {
      const uploaded = await BB.uploadImageInfo(file);
      cover = { upload_id: uploaded.id, url: uploaded.url, thumb: uploaded.thumb || '' };
      renderCover();
      BB.toast('封面已就绪', 'ok');
    } catch (error) {
      BB.toast(error.message || '封面上传失败', 'error');
    } finally {
      coverUploading = false;
      coverPick.disabled = false;
    }
  });

  // ---------------- 目录预览（教程模式） ----------------
  const tocPreview = document.getElementById('tocPreview');
  const updateTocPreview = () => {
    if (mode !== 'tutorial' || !tocPreview) return;
    const toc = BB.tocOf(contentInput.value);
    tocPreview.innerHTML = toc.length
      ? toc
          .map(
            (entry) =>
              `<a class="toc-row toc-level-${entry.level}" href="javascript:void 0" style="pointer-events:none">${BB.esc(entry.text)}</a>`,
          )
          .join('')
      : '<span class="muted small">正文里还没有标题，写上「## 章节名」就会出现在这里。</span>';
  };
  contentInput.addEventListener('input', () => updateTocPreview());
  applyMode();

  // 正文字数（和回复框一致）
  const contentCount = document.getElementById('contentCount');
  const updateCount = () => {
    if (contentCount) contentCount.textContent = `${[...contentInput.value.trim()].length} 字`;
  };
  contentInput.addEventListener('input', updateCount);
  updateCount();

  // ---------------- 标签 ----------------
  const tags = [];
  const tagWrap = document.getElementById('tagWrap');
  const tagInput = document.getElementById('tagInput');

  function renderTags() {
    tagWrap.querySelectorAll('.tag-chip').forEach((chip) => chip.remove());
    tags.forEach((tag, index) => {
      const chip = document.createElement('span');
      chip.className = 'tag-chip';
      chip.innerHTML = `#${BB.esc(tag)}<button type="button" aria-label="移除标签">×</button>`;
      chip.querySelector('button').addEventListener('click', () => {
        tags.splice(index, 1);
        renderTags();
      });
      tagWrap.insertBefore(chip, tagInput);
    });
  }

  function commitTag() {
    const value = tagInput.value.trim().replace(/^#+/, '').slice(0, 12);
    tagInput.value = '';
    if (!value) return;
    if (tags.includes(value)) return;
    if (tags.length >= 4) {
      BB.toast('最多 4 个标签', 'error');
      return;
    }
    tags.push(value);
    renderTags();
  }

  tagInput.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ' || event.key === ',' || event.key === '，') {
      event.preventDefault();
      commitTag();
    } else if (event.key === 'Backspace' && !tagInput.value && tags.length > 0) {
      tags.pop();
      renderTags();
    }
  });
  tagInput.addEventListener('blur', commitTag);

  submit.addEventListener('click', async () => {
    const title = titleInput.value.trim();
    const content = contentInput.value.trim();
    if (title.length < 2) {
      BB.showError(errorHost, '标题至少 2 个字');
      titleInput.focus();
      return;
    }
    if (content.length < 2) {
      BB.showError(errorHost, '正文至少 2 个字');
      contentInput.focus();
      return;
    }

    // 问答模式的赏金：1~500 的整数，发布时服务端会直接从余额里扣下来托管
    let bounty = 0;
    if (mode === 'question') {
      bounty = Math.floor(Number(bountyInput.value));
      if (!Number.isInteger(bounty) || bounty < 1 || bounty > 500) {
        BB.showError(errorHost, '悬赏金额要填 1–500 之间的整数');
        bountyInput.focus();
        return;
      }
      if (myPoints !== null && bounty > myPoints) {
        BB.showError(errorHost, `方块不够：你现在有 ${myPoints} 个，悬赏要 ${bounty} 个`);
        return;
      }
    }

    // 合集：选已有的带 collection_id，选「新建合集…」带 collection_title（2–30 字），
    // 不加入则两个都不带；两个都给时服务端以 collection_id 为准。
    const collectionBody = {};
    if (collectionSelect.value === NEW_COLLECTION) {
      const collectionTitle = collectionTitleInput.value.trim();
      const collectionLength = [...collectionTitle].length;
      if (collectionLength < 2 || collectionLength > 30) {
        BB.showError(errorHost, '合集标题要 2–30 个字');
        collectionTitleInput.focus();
        return;
      }
      collectionBody.collection_title = collectionTitle;
    } else if (collectionSelect.value) {
      collectionBody.collection_id = Number(collectionSelect.value);
    }

    submit.disabled = true;
    submit.textContent = '发布中…';
    BB.showError(errorHost, '');
    commitTag();
    if (mode === 'tutorial' && coverUploading) {
      BB.showError(errorHost, '封面还在上传，等一下再发布');
      submit.disabled = false;
      submit.textContent = '发布';
      return;
    }
    try {
      const body =
        mode === 'tutorial'
          ? {
              board: TUTORIAL_BOARD,
              title,
              content,
              tags,
              tutorial: true,
              attachment_ids: attachments.map((item) => item.upload_id),
              ...(cover ? { cover_upload_id: cover.upload_id } : {}),
            }
          : mode === 'question'
            ? { title, content, tags, question: true, bounty }
            : { board: select.value, title, content, tags };
      const data = await BB.api('/api/threads', { method: 'POST', body: { ...body, ...collectionBody } });
      BB.draft.clear('new-thread');
      location.href = `/thread.html?id=${data.id}`;
    } catch (error) {
      BB.showError(errorHost, error.message);
      submit.disabled = false;
      submit.textContent = '发布';
    }
  });
});
