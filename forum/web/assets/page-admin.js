BB.boot(async () => {
  const host = document.getElementById('adminHost');

  if (!BB.state.me) {
    host.innerHTML = `<div class="card composer">
      <h3>需要管理员权限</h3>
      <p class="muted small" style="margin-bottom: 14px">请先用管理员账号登录。</p>
      <div class="composer-foot"><a class="btn btn-primary" href="${BB.loginLink('/admin.html')}">去登录</a></div>
    </div>`;
    return;
  }
  if (BB.state.me.role !== 'admin' && BB.state.me.role !== 'moderator') {
    host.innerHTML = `<div class="card composer">
      <h3>没有权限</h3>
      <p class="muted small">当前账号不是管理员，如需管理权限请联系站点负责人。</p>
    </div>`;
    return;
  }

  // 子页面由 HTML 上的 data-admin-section 决定；默认进统计首页
  const section = document.body.dataset.adminSection || 'home';

  // ------- 各子页面各自的数据，互不干扰 -------
  let overview = null; // /api/admin/overview：统计卡片 + 板块 + 最近主题
  let reports = null;
  let bannedWordData = null; // /api/admin/banned-words：违禁词 + 违禁原因 + 封禁时长
  let tagData = null;
  let userQuery = '';
  let adminUsers = [];
  let feedbackData = null;
  let feedbackStatus = 'open';
  // 诊断：崩溃报告 + 匿名使用统计
  let diagData = null;
  let diagCrashData = null;
  let diagDays = 30;
  let diagCrashStatus = 'new';
  let translationData = null;
  let translationStatus = 'pending';
  let visitData = null;
  let visitDays = 30;
  let announcementData = null;
  let surveyData = null;
  let releaseData = null;
  // 正在再次编辑的版本（null 表示表单处于「发布新版本」状态）
  let releaseEditing = null;

  // 邮件收件箱：状态 / 列表 / 当前打开的邮件
  let mailStatus = null;
  let mailData = null;
  let mailFilter = 'unread';
  let mailDetail = null;

  // 客服工作台：会话列表 / 当前打开的会话（玩家或未登录访客）/ 已加载的消息
  let supportData = null;
  let supportPeer = null;
  let supportKind = 'user'; // user 玩家 / guest 未登录访客
  let supportMessages = [];
  let supportHasMore = false;
  let supportSending = false;

  // 管理后台的子页面：页签在所有管理页顶部都能互相跳
  const ADMIN_TABS = [
    ['home', '统计', '/admin.html'],
    ['announcements', '公告', '/admin-announcements.html'],
    ['surveys', '问卷', '/admin-surveys.html'],
    ['releases', '版本', '/admin-releases.html'],
    ['visits', '访问', '/admin-visits.html'],
    ['content', '内容', '/admin-content.html'],
    ['reports', '举报', '/admin-reports.html'],
    ['feedback', '反馈', '/admin-feedback.html'],
    ['diagnostics', '诊断', '/admin-diagnostics.html'],
    ['mail', '邮件', '/admin-mail.html'],
    ['translations', '翻译', '/admin-translations.html'],
    ['support', '客服', '/admin-support.html'],
    ['users', '用户', '/admin-users.html'],
  ];

  function renderAdminTabs(active) {
    const tabs = document.getElementById('adminTabs');
    if (!tabs) return;
    tabs.innerHTML = ADMIN_TABS.map(
      ([key, label, href]) => `<a class="admin-tab${key === active ? ' active' : ''}" href="${href}">${label}</a>`,
    ).join('');
  }

  function statCard(value, label) {
    return `<div class="stat"><b>${BB.num(value)}</b><span>${label}</span></div>`;
  }

  // 下面几张对照表在各子页面里都要用，先声明再进入页面分发，免得撞上「用在了声明前」
  const PLATFORM_LABELS = {
    win64: 'Windows x64',
    winarm64: 'Windows ARM64',
    'linux-x64': 'Linux x64',
    'linux-arm64': 'Linux ARM64',
    'android-arm64-v8a': '安卓 arm64',
    'android-x86_64': '安卓 x86_64',
    'harmony-arm64-v8a': '鸿蒙',
    other: '其他',
  };

  const VISIT_RANGES = [
    [7, '近 7 天'],
    [30, '近 30 天'],
    [90, '近 90 天'],
  ];

  // 问卷题型 / 状态：要在页面分发（bootSurveys）之前就初始化好，
  // 否则 const 还在暂时性死区里，列表第一帧会报错
  const SURVEY_TYPE_LABELS = {
    single: '单选',
    multiple: '多选',
    text: '单行文本',
    textarea: '多行文本',
    rating: '星级评分',
  };

  const SURVEY_STATUS_LABELS = {
    draft: '草稿',
    active: '进行中',
    closed: '已结束',
  };

  // 举报分类 slug → 中文（与客户端举报页、服务端白名单一致）
  const REPORT_CATEGORY_LABELS = {
    spam: '垃圾广告',
    insult: '人身攻击',
    porn: '色情低俗',
    illegal: '违法违规',
    infringe: '侵权盗搬',
    privacy: '泄露隐私',
    flooding: '引战/刷屏',
    other: '其他',
  };

  /** 禁言时长：0 表示永久，需要管理员手动解除 */
  const MUTE_HOURS = [
    [1, '1 小时'],
    [24, '24 小时'],
    [72, '3 天'],
    [168, '7 天'],
    [720, '30 天'],
    [0, '永久（手动解除）'],
  ];

  /** 管理员在后台能做的事：设人之前先摊开讲清楚，免得手滑把权限给错人 */
  const ADMIN_POWERS = [
    ['内容', '删除主题和回复、置顶或锁定主题、处理举报'],
    ['成员', '禁言（可分开发帖 / 回复 / 私信）、解除禁言、封禁账号'],
    ['权限', '给别的成员授予或取消管理员（不能改自己）'],
    ['板块标签', '新增、改名、排序、删除板块；推荐、合并、删除标签'],
    ['公告反馈', '发布或删除启动器首页公告；处理并回复用户反馈；查看用户发来的邮件'],
    ['版本发布', '发布新版本、上传安装包、写更新日志、上线或下架版本'],
    ['访问数据', '浏览趋势、访客数、热门页面和全站统计'],
  ];

  try {
    renderAdminTabs(section);
    if (section === 'home') await bootHome();
    else if (section === 'announcements') await bootAnnouncements();
    else if (section === 'surveys') await bootSurveys();
    else if (section === 'releases') await bootReleases();
    else if (section === 'visits') await bootVisits();
    else if (section === 'content') await bootContent();
    else if (section === 'reports') await bootReports();
    else if (section === 'feedback') await bootFeedback();
    else if (section === 'diagnostics') await bootDiagnostics();
    else if (section === 'mail') await bootMail();
    else if (section === 'translations') await bootTranslations();
    else if (section === 'support') await bootSupport();
    else if (section === 'users') await bootUsers();
  } catch (error) {
    host.innerHTML = `<div class="card admin-section"><h2>加载失败</h2><p class="muted small">${BB.esc(
      error.message || '请刷新页面再试一次。',
    )}</p></div>`;
  }

  // ---------------- 统计首页 ----------------

  /** 首页只放统计数字和各子页面入口；带待处理数量的入口标红提醒 */
  async function bootHome() {
    const [data, reportData, feedbackResult, supportResult, mailResult] = await Promise.all([
      BB.api('/api/admin/overview'),
      // 下面几项只为了拿「待处理」角标，接口出问题就不显示角标，不影响其余统计
      BB.api('/api/admin/reports?status=open').catch(() => null),
      BB.api('/api/admin/feedbacks?status=open&per_page=1').catch(() => null),
      BB.api('/api/admin/support/overview').catch(() => null),
      BB.api('/api/admin/mail/status').catch(() => null),
    ]);
    overview = data;

    const stats = overview.stats;
    const hint = document.getElementById('adminHint');
    if (hint) hint.textContent = `数据库里共 ${stats.users} 位成员`;

    const reportBadge =
      reportData && reportData.counts && reportData.counts.open > 0 ? `待处理 ${reportData.counts.open}` : '';
    const feedbackBadge =
      feedbackResult && feedbackResult.counts && feedbackResult.counts.open > 0
        ? `待处理 ${feedbackResult.counts.open}`
        : '';
    const supportBadge = supportResult && supportResult.unread_total > 0 ? `待回复 ${supportResult.unread_total}` : '';
    const mailBadge = mailResult && mailResult.unread > 0 ? `未读 ${mailResult.unread}` : '';

    const entries = [
      ['📢', '公告管理', '启动器首页公告与重要弹窗公告', '/admin-announcements.html', ''],
      ['📋', '问卷调研', '发起问卷，启动器右下角弹窗收集反馈', '/admin-surveys.html', ''],
      ['🚀', '版本发布', '发新版本、传安装包、写更新日志', '/admin-releases.html', ''],
      ['📈', '访问数据', '浏览趋势、访客与热门页面', '/admin-visits.html', ''],
      ['🗃️', '内容管理', '板块、标签与最近主题', '/admin-content.html', ''],
      ['🚩', '举报审核', '处理玩家举报的帖子、维护违禁词', '/admin-reports.html', reportBadge],
      ['📝', '反馈管理', '查看和回复用户反馈', '/admin-feedback.html', feedbackBadge],
      ['✉️', '邮件收件箱', '用户发到专属邮箱的信，只收不回', '/admin-mail.html', mailBadge],
      ['🎧', '客服消息', '回复玩家给官方客服的提问', '/admin-support.html', supportBadge],
      ['👥', '用户管理', '搜索用户、禁言、授予管理员', '/admin-users.html', ''],
    ];

    host.innerHTML = `
      <div class="admin-grid">
        ${statCard(stats.users, '成员')}
        ${statCard(stats.threads, '主题')}
        ${statCard(stats.posts, '回复')}
        ${statCard(stats.online, '15 分钟在线')}
      </div>
      <div class="admin-entry-grid">
        ${entries
          .map(
            ([icon, label, desc, href, badge]) => `
          <a class="card admin-entry" href="${href}">
            <span class="admin-entry-icon" aria-hidden="true">${icon}</span>
            <span class="admin-entry-text"><b>${label}</b><span class="small muted">${desc}</span></span>
            ${badge ? `<span class="chip chip-danger admin-entry-badge">${BB.esc(badge)}</span>` : ''}
          </a>`,
          )
          .join('')}
      </div>`;
  }

  // ---------------- 公告管理（首页公告 + 重要公告） ----------------

  async function bootAnnouncements() {
    announcementData = await BB.api('/api/admin/announcements');

    host.innerHTML = `
      <section class="card admin-section">
        <div class="visit-head">
          <h2>首页公告</h2>
          <span class="small muted" id="announceFileState" style="margin-left: auto"></span>
        </div>
        <div class="admin-form announce-form">
          <input class="input" id="announceText" maxlength="200" placeholder="公告内容（一行显示，建议 60 字以内）">
          <input class="input" id="announceLink" maxlength="500" placeholder="跳转链接（可选，https://… 或 /download.html）">
          <button class="btn btn-primary btn-sm" id="publishAnnounceBtn">一键发布</button>
        </div>
        <p class="small muted" style="margin: 8px 0 12px">
          发布后会写进官网 announcement.json，启动器首页公告栏最长约 10 分钟后显示；新的公告排在最前面。
        </p>
        <div id="announceError"></div>
        <div id="announceFileHint"></div>
        <table class="table">
          <thead><tr><th>公告</th><th>链接</th><th>发布时间</th><th>操作</th></tr></thead>
          <tbody id="announceRows"></tbody>
        </table>
      </section>

      <section class="card admin-section">
        <div class="visit-head">
          <h2>启动重要公告</h2>
          <span class="small muted" id="importantState" style="margin-left: auto"></span>
        </div>
        <p class="small muted" style="margin-bottom: 12px">
          发布后写进官网 announcement.json，启动器下次启动会弹窗显示；正文支持 Markdown（标题、列表、加粗、链接、引用等）。
          同一时间只弹一条，新发布的会自动顶替旧的；用户勾选「不再弹出这条公告」后，同一条不会再打扰。
        </p>
        <div class="important-form">
          <input class="input" id="importantTitle" maxlength="60" placeholder="标题（如：服务器维护通知）">
          <input class="input" id="importantLink" maxlength="500" placeholder="跳转链接（可选，https://… 或 /download.html）">
        </div>
        <div class="important-body">
          <textarea class="input textarea-lg" id="importantContent" maxlength="5000" placeholder="正文，支持 Markdown：&#10;## 小标题&#10;- 列表项&#10;**加粗**、&#96;代码&#96;、[链接](https://…)"></textarea>
        </div>
        <div class="important-actions">
          <button class="btn btn-primary btn-sm" id="publishImportantBtn">发布重要公告</button>
          <span class="small muted">发布后启动器下次启动就会弹窗，正文里的 Markdown 会排版显示。</span>
        </div>
        <div id="importantError"></div>
        <h3 class="important-history-title">历史记录</h3>
        <table class="table">
          <thead><tr><th>标题 / 正文</th><th>状态</th><th>发布时间</th><th>操作</th></tr></thead>
          <tbody id="importantRows"></tbody>
        </table>
      </section>`;

    renderAnnouncements();
    renderImportant();

    document.getElementById('publishAnnounceBtn').addEventListener('click', publishAnnouncement);
    document.getElementById('publishImportantBtn').addEventListener('click', publishImportant);

    // 重要公告正文用与发帖相同的 Markdown 编辑器：工具栏 + 编辑/预览，发布前先看效果
    const importantEditor = document.getElementById('importantContent');
    if (importantEditor) BB.attachMarkdownEditor(importantEditor, { presets: 'announcement' });

    for (const id of ['announceText', 'announceLink']) {
      document.getElementById(id).addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          publishAnnouncement();
        }
      });
    }
    for (const id of ['importantTitle', 'importantLink']) {
      const input = document.getElementById(id);
      if (!input) continue;
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          publishImportant();
        }
      });
    }
  }

  function renderAnnouncements() {
    const stateHost = document.getElementById('announceFileState');
    const hintHost = document.getElementById('announceFileHint');
    const body = document.getElementById('announceRows');
    if (!stateHost || !hintHost || !body) return;

    const file = (announcementData && announcementData.file) || {};
    const list = (announcementData && announcementData.announcements) || [];
    const writable = !!file.writable;

    stateHost.innerHTML = writable
      ? `<span class="chip chip-grey">公告文件可写</span> <span class="mono small" style="overflow-wrap:anywhere">${BB.esc(file.path || '')}</span>`
      : `<span class="chip chip-danger">公告文件不可写</span> <span class="mono small" style="overflow-wrap:anywhere">${BB.esc(file.path || '')}</span>`;

    const fileHint = file.exists
      ? `论坛服务没有写 ${BB.esc(file.path || '公告文件')} 的权限：把它交给论坛服务用户，并允许服务写这个目录后再发布。`
      : `公告文件 ${BB.esc(file.path || 'announcement.json')} 不存在：检查论坛 .env 里的 ANNOUNCEMENT_FILE 是否指向官网根目录。`;
    hintHost.innerHTML = writable ? '' : `<div class="form-error" style="margin: 8px 0 12px; overflow-wrap:anywhere">${fileHint}</div>`;

    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="muted">还没有公告。发布一条，启动器首页就会出现。</td></tr>';
      return;
    }

    body.innerHTML = list
      .map((item) => {
        // 站内相对路径在论坛域名下点不开，只作为文字展示；完整 http(s) 地址可以点
        const linkHtml = !item.link
          ? '<span class="muted">—</span>'
          : /^https?:/i.test(item.link)
            ? `<a href="${BB.esc(item.link)}" target="_blank" rel="noopener">${BB.esc(item.link)}</a>`
            : `<span class="mono small">${BB.esc(item.link)}</span> <span class="chip chip-grey">站内</span>`;
        return `
      <tr>
        <td>${BB.esc(item.text)}${item.enabled ? '' : ' <span class="chip chip-grey">已下线</span>'}</td>
        <td class="small">${linkHtml}</td>
        <td class="small nowrap">${BB.time(item.created_at)}</td>
        <td class="row-actions">
          <button class="btn btn-danger btn-sm" data-announce="${item.id}">删除</button>
        </td>
      </tr>`;
      })
      .join('');

    body.querySelectorAll('[data-announce]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!confirm('删除这条公告？启动器首页会跟着消失。')) return;
        button.disabled = true;
        try {
          await BB.api(`/api/admin/announcements/${button.dataset.announce}`, { method: 'DELETE' });
          announcementData = await BB.api('/api/admin/announcements');
          renderAnnouncements();
          BB.toast('公告已删除', 'ok');
        } catch (error) {
          button.disabled = false;
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  async function publishAnnouncement() {
    const textInput = document.getElementById('announceText');
    const linkInput = document.getElementById('announceLink');
    const errorHost = document.getElementById('announceError');
    const button = document.getElementById('publishAnnounceBtn');
    const text = textInput.value.trim();
    if (!text) {
      BB.showError(errorHost, '先写公告内容');
      textInput.focus();
      return;
    }

    button.disabled = true;
    BB.showError(errorHost, '');
    try {
      await BB.api('/api/admin/announcements', {
        method: 'POST',
        body: { text, link: linkInput.value.trim() },
      });
      textInput.value = '';
      linkInput.value = '';
      announcementData = await BB.api('/api/admin/announcements');
      renderAnnouncements();
      BB.toast('公告已发布，启动器首页最长约 10 分钟后显示', 'ok');
    } catch (error) {
      BB.showError(errorHost, error.message);
    } finally {
      button.disabled = false;
    }
  }

  function renderImportant() {
    const stateHost = document.getElementById('importantState');
    const body = document.getElementById('importantRows');
    if (!stateHost || !body) return;

    const file = (announcementData && announcementData.file) || {};
    const list = (announcementData && announcementData.important) || [];
    const active = list.find((item) => item.enabled);

    stateHost.innerHTML = active
      ? `<span class="chip">正在弹窗：${BB.esc(active.title || '重要公告')}</span>`
      : '<span class="chip chip-grey">当前没有生效的重要公告</span>';

    if (!file.writable) {
      body.innerHTML =
        '<tr><td colspan="4" class="muted">公告文件不可写，发布前先按上面的提示修好文件权限。</td></tr>';
      return;
    }
    if (!list.length) {
      body.innerHTML = '<tr><td colspan="4" class="muted">还没有重要公告。发布一条，启动器下次启动时会弹窗显示。</td></tr>';
      return;
    }

    body.innerHTML = list
      .map((item) => {
        const linkHtml = item.link
          ? `<div class="small muted" style="margin-top: 4px; overflow-wrap:anywhere">链接：${BB.esc(item.link)}</div>`
          : '';
        return `
      <tr>
        <td>
          <div class="important-title">${BB.esc(item.title || '重要公告')}
            ${item.enabled ? '' : '<span class="chip chip-grey">已下线</span>'}
          </div>
          <details class="important-more">
            <summary>查看正文</summary>
            <div class="post-content">${BB.md(item.content || '')}</div>
          </details>
          ${linkHtml}
        </td>
        <td class="small nowrap">${item.enabled ? '弹窗中' : '—'}</td>
        <td class="small nowrap">${BB.time(item.created_at)}</td>
        <td class="row-actions">
          <button class="btn ${item.enabled ? 'btn-ghost' : 'btn-primary'} btn-sm"
                  data-important-toggle="${item.id}" data-enabled="${item.enabled ? '0' : '1'}">
            ${item.enabled ? '下线' : '重新上线'}
          </button>
          <button class="btn btn-danger btn-sm" data-important-remove="${item.id}">删除</button>
        </td>
      </tr>`;
      })
      .join('');

    body.querySelectorAll('[data-important-toggle]').forEach((button) => {
      button.addEventListener('click', async () => {
        const enabled = button.dataset.enabled === '1';
        button.disabled = true;
        try {
          await BB.api(`/api/admin/important-announcements/${button.dataset.importantToggle}`, {
            method: 'PATCH',
            body: { enabled },
          });
          announcementData = await BB.api('/api/admin/announcements');
          renderAnnouncements();
          renderImportant();
          BB.toast(enabled ? '重要公告已上线，启动器下次启动会弹窗' : '已下线，启动器不再弹这条', 'ok');
        } catch (error) {
          button.disabled = false;
          BB.toast(error.message, 'error');
        }
      });
    });

    body.querySelectorAll('[data-important-remove]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!confirm('删除这条重要公告？如果它正在弹窗，启动器下次启动就不会再显示了。')) return;
        button.disabled = true;
        try {
          await BB.api(`/api/admin/important-announcements/${button.dataset.importantRemove}`, {
            method: 'DELETE',
          });
          announcementData = await BB.api('/api/admin/announcements');
          renderAnnouncements();
          renderImportant();
          BB.toast('重要公告已删除', 'ok');
        } catch (error) {
          button.disabled = false;
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  async function publishImportant() {
    const titleInput = document.getElementById('importantTitle');
    const contentInput = document.getElementById('importantContent');
    const linkInput = document.getElementById('importantLink');
    const errorHost = document.getElementById('importantError');
    const button = document.getElementById('publishImportantBtn');
    if (!titleInput || !contentInput || !linkInput) return;

    const title = titleInput.value.trim();
    const content = contentInput.value.trim();
    const link = linkInput.value.trim();
    if (!title) {
      BB.showError(errorHost, '先给公告起个标题');
      titleInput.focus();
      return;
    }
    if (!content) {
      BB.showError(errorHost, '先写公告正文，支持 Markdown');
      contentInput.focus();
      return;
    }

    button.disabled = true;
    BB.showError(errorHost, '');
    try {
      await BB.api('/api/admin/important-announcements', {
        method: 'POST',
        body: { title, content, link },
      });
      titleInput.value = '';
      contentInput.value = '';
      linkInput.value = '';
      announcementData = await BB.api('/api/admin/announcements');
      renderAnnouncements();
      renderImportant();
      BB.toast('重要公告已发布，启动器下次启动会弹窗显示', 'ok');
    } catch (error) {
      BB.showError(errorHost, error.message);
    } finally {
      button.disabled = false;
    }
  }

  // ---------------- 问卷调研（启动器右下角弹窗） ----------------

  function emptySurveyQuestion(type = 'single') {
    return {
      type,
      title: '',
      description: '',
      required: true,
      options: type === 'single' || type === 'multiple' ? ['选项 1', '选项 2'] : [],
    };
  }

  function surveyStatusChip(status) {
    const kind = status === 'active' ? 'chip-ok' : 'chip-grey';
    return `<span class="chip ${kind}">${SURVEY_STATUS_LABELS[status] || '草稿'}</span>`;
  }

  async function reloadSurveys() {
    surveyData = await BB.api('/api/admin/surveys');
    renderSurveys();
  }

  async function bootSurveys() {
    surveyData = await BB.api('/api/admin/surveys');

    host.innerHTML = `
      <section class="card admin-section">
        <div class="visit-head">
          <h2>问卷调研</h2>
          <span class="small muted" id="surveyState" style="margin-left: auto"></span>
          <button class="btn btn-primary btn-sm" id="newSurveyBtn">发起问卷</button>
        </div>
        <p class="small muted" style="margin: 8px 0 12px">
          同一时间只保留一份进行中的问卷，打开方块盒子的用户会在右下角收到弹窗并直接填答；
          题目支持单选、多选、单行 / 多行文本和 1–5 星评分。一份问卷每人只收一次，结束后可以在「查看结果」里汇总。
        </p>
        <table class="table">
          <thead>
            <tr><th>标题</th><th>状态</th><th>题目</th><th>答卷</th><th>发起时间</th><th>操作</th></tr>
          </thead>
          <tbody id="surveyRows"></tbody>
        </table>
      </section>`;

    renderSurveys();
    document.getElementById('newSurveyBtn').addEventListener('click', () => openSurveyEditor(null));
  }

  function renderSurveys() {
    const stateHost = document.getElementById('surveyState');
    const body = document.getElementById('surveyRows');
    if (!stateHost || !body) return;

    const surveys = (surveyData && surveyData.surveys) || [];
    const active = surveys.find((item) => item.status === 'active');
    stateHost.innerHTML = active
      ? `<span class="chip chip-ok">正在弹窗：${BB.esc(active.title)}</span>`
      : '<span class="chip chip-grey">当前没有进行中的问卷</span>';

    if (!surveys.length) {
      body.innerHTML =
        '<tr><td colspan="6" class="muted">还没有问卷。点右上角「发起问卷」，写几道题就能发给所有启动器用户。</td></tr>';
      return;
    }

    body.innerHTML = surveys
      .map((item) => {
        const actions = [];
        const rowAttr = `data-survey="${item.id}"`;
        if (item.status === 'draft') {
          actions.push(`<button class="btn btn-ghost btn-sm" ${rowAttr} data-survey-act="edit">编辑</button>`);
          actions.push(`<button class="btn btn-primary btn-sm" ${rowAttr} data-survey-act="publish">发布</button>`);
        } else if (item.status === 'active') {
          actions.push(`<button class="btn btn-ghost btn-sm" ${rowAttr} data-survey-act="results">查看结果</button>`);
          actions.push(`<button class="btn btn-ghost btn-sm" ${rowAttr} data-survey-act="close">结束</button>`);
        } else {
          actions.push(`<button class="btn btn-ghost btn-sm" ${rowAttr} data-survey-act="results">查看结果</button>`);
          if (item.response_count > 0) {
            actions.push(
              `<button class="btn btn-ghost btn-sm" ${rowAttr} data-survey-act="publish">重新发布</button>`,
            );
          } else {
            actions.push(`<button class="btn btn-ghost btn-sm" ${rowAttr} data-survey-act="edit">编辑</button>`);
            actions.push(`<button class="btn btn-primary btn-sm" ${rowAttr} data-survey-act="publish">发布</button>`);
          }
        }
        actions.push(`<button class="btn btn-danger btn-sm" ${rowAttr} data-survey-act="delete">删除</button>`);

        return `
        <tr>
          <td>
            <div class="important-title">${BB.esc(item.title)}</div>
            <div class="small muted" style="margin-top: 2px">${BB.esc(item.description || '')}</div>
          </td>
          <td>${surveyStatusChip(item.status)}</td>
          <td class="small">${item.question_count} 题</td>
          <td class="small">${item.response_count} 份</td>
          <td class="small nowrap">${BB.time(item.created_at)}</td>
          <td class="row-actions">${actions.join('')}</td>
        </tr>`;
      })
      .join('');

    body.querySelectorAll('[data-survey-act]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = Number(button.dataset.survey);
        const item = surveys.find((survey) => survey.id === id);
        if (!item) return;
        const act = button.dataset.surveyAct;

        if (act === 'edit') {
          openSurveyEditor(item);
          return;
        }
        if (act === 'results') {
          openSurveyResults(id);
          return;
        }
        if (act === 'publish') {
          const text =
            item.status === 'active'
              ? ''
              : `发布「${item.title}」？\n\n所有现在打开方块盒子的用户都会在右下角收到弹窗；正在进行的其它问卷会自动结束。`;
          if (item.status !== 'active' && !confirm(text)) return;
          button.disabled = true;
          try {
            await BB.api(`/api/admin/surveys/${id}`, { method: 'PATCH', body: { status: 'active' } });
            await reloadSurveys();
            BB.toast('问卷已发布，用户会在启动器右下角收到弹窗', 'ok');
          } catch (error) {
            button.disabled = false;
            BB.toast(error.message, 'error');
          }
          return;
        }
        if (act === 'close') {
          if (!confirm(`结束「${item.title}」？\n\n结束后启动器不再弹出，已经收到的答卷都还留着。`)) return;
          button.disabled = true;
          try {
            await BB.api(`/api/admin/surveys/${id}`, { method: 'PATCH', body: { status: 'closed' } });
            await reloadSurveys();
            BB.toast('问卷已结束，答卷都留着', 'ok');
          } catch (error) {
            button.disabled = false;
            BB.toast(error.message, 'error');
          }
          return;
        }
        if (act === 'delete') {
          if (!confirm(`删除「${item.title}」？\n\n问卷和已经收到的 ${item.response_count} 份答卷都会一起删掉，不能恢复。`)) return;
          button.disabled = true;
          try {
            await BB.api(`/api/admin/surveys/${id}`, { method: 'DELETE' });
            await reloadSurveys();
            BB.toast('问卷已删除', 'ok');
          } catch (error) {
            button.disabled = false;
            BB.toast(error.message, 'error');
          }
        }
      });
    });
  }

  /** 发起 / 编辑问卷弹窗：题目、题型、必答和选项都在这一张卡里 */
  function openSurveyEditor(survey) {
    const editingId = survey ? survey.id : 0;
    let questions = ((survey && survey.questions) || []).map((item) => ({
      type: item.type || 'single',
      title: item.title || '',
      description: item.description || '',
      required: item.required !== false,
      options: Array.isArray(item.options) ? [...item.options] : [],
    }));
    if (!questions.length) questions.push(emptySurveyQuestion());

    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `
      <div class="modal-card survey-modal" role="dialog" aria-modal="true" aria-label="${editingId ? '编辑问卷' : '发起问卷'}">
        <div class="visit-head">
          <h2>${editingId ? '编辑问卷' : '发起问卷'}</h2>
          <span class="small muted" style="margin-left: auto">发布后会在方块盒子右下角弹窗</span>
        </div>
        <p class="small muted" style="margin: 8px 0 14px">
          填好的题目保存为草稿后还能再改；发布之后不能改题目，想调整就结束这份再重新发起一份。
        </p>
        <div class="field">
          <label>问卷标题 <span class="req">*</span></label>
          <input class="input" id="surveyTitle" maxlength="80" placeholder="例如：方块盒子体验调研"
                 value="${BB.esc((survey && survey.title) || '')}">
        </div>
        <div class="field">
          <label>开头说明</label>
          <textarea class="textarea" id="surveyDesc" maxlength="2000" rows="2"
                    placeholder="想对大家说的话（可选），支持换行">${BB.esc((survey && survey.description) || '')}</textarea>
        </div>

        <div class="survey-question-head-bar">
          <span class="small muted">题目（最多 30 道，发布后不可修改）</span>
          <button class="btn btn-ghost btn-sm" id="addSurveyQuestion" type="button">＋ 添加题目</button>
        </div>
        <div id="surveyQuestions" class="survey-question-list"></div>

        <div class="modal-error" id="surveyError"></div>
        <div class="modal-actions">
          <button class="btn btn-ghost btn-sm" data-survey-cancel type="button">取消</button>
          <button class="btn btn-ghost btn-sm" data-survey-save="draft" type="button">保存草稿</button>
          <button class="btn btn-primary btn-sm" data-survey-save="publish" type="button">发布问卷</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    document.body.classList.add('modal-open');

    const titleInput = mask.querySelector('#surveyTitle');
    const descInput = mask.querySelector('#surveyDesc');
    const errorHost = mask.querySelector('#surveyError');
    const qHost = mask.querySelector('#surveyQuestions');

    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };
    const close = () => {
      mask.remove();
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
    document.addEventListener('keydown', onKey);

    function renderQuestions() {
      if (!qHost) return;
      qHost.innerHTML = questions
        .map((item, index) => {
          const isChoice = item.type === 'single' || item.type === 'multiple';
          const hint =
            item.type === 'rating'
              ? '用户会看到 1–5 星。'
              : isChoice
                ? '每行一个选项，至少两个，最多 30 个。'
                : `最多 ${item.type === 'textarea' ? 2000 : 500} 个字。`;
          return `
            <div class="survey-question" data-q-index="${index}">
              <div class="survey-question-head">
                <b>第 ${index + 1} 题</b>
                <select class="select survey-type-select" data-q-field="type">
                  ${Object.entries(SURVEY_TYPE_LABELS)
                    .map(
                      ([value, label]) =>
                        `<option value="${value}"${item.type === value ? ' selected' : ''}>${label}</option>`,
                    )
                    .join('')}
                </select>
                <label class="survey-required-label">
                  <input type="checkbox" data-q-field="required"${item.required ? ' checked' : ''}> 必答
                </label>
                <button class="btn btn-ghost btn-sm" data-q-remove type="button">删除</button>
              </div>
              <input class="input" data-q-field="title" maxlength="200"
                     placeholder="题目，例如：你最常使用哪个功能？" value="${BB.esc(item.title || '')}">
              <input class="input" data-q-field="description" maxlength="300"
                     placeholder="补充说明（可选）" value="${BB.esc(item.description || '')}">
              ${
                isChoice
                  ? `<textarea class="textarea survey-options" data-q-field="options"
                              placeholder="每行一个选项，至少两个">${BB.esc((item.options || []).join('\n'))}</textarea>`
                  : ''
              }
              <div class="input-hint">${hint}</div>
            </div>`;
        })
        .join('');
    }

    renderQuestions();

    qHost.addEventListener('input', (event) => {
      const target = event.target;
      const field = target.dataset.qField;
      const card = target.closest('[data-q-index]');
      if (!field || !card) return;
      const index = Number(card.dataset.qIndex);
      const question = questions[index];
      if (!question) return;
      if (field === 'title') question.title = target.value;
      if (field === 'description') question.description = target.value;
      if (field === 'options') {
        question.options = target.value
          .split(/\r?\n/)
          .map((value) => value.trim())
          .filter(Boolean);
      }
    });

    qHost.addEventListener('change', (event) => {
      const target = event.target;
      const field = target.dataset.qField;
      const card = target.closest('[data-q-index]');
      if (!field || !card) return;
      const index = Number(card.dataset.qIndex);
      const question = questions[index];
      if (!question) return;
      if (field === 'type') {
        question.type = target.value;
        if (question.type === 'single' || question.type === 'multiple') {
          if (!question.options || question.options.length < 2) question.options = ['选项 1', '选项 2'];
        } else {
          question.options = [];
        }
        renderQuestions();
      }
      if (field === 'required') question.required = target.checked;
    });

    qHost.addEventListener('click', (event) => {
      const remove = event.target.closest('[data-q-remove]');
      if (!remove) return;
      const card = remove.closest('[data-q-index]');
      if (!card) return;
      if (questions.length <= 1) {
        BB.showError(errorHost, '至少留一道题，想发空问卷可不行');
        return;
      }
      questions.splice(Number(card.dataset.qIndex), 1);
      renderQuestions();
    });

    const addButton = mask.querySelector('#addSurveyQuestion');
    if (addButton) {
      addButton.addEventListener('click', () => {
        if (questions.length >= 30) {
          BB.showError(errorHost, '一份问卷最多 30 道题');
          return;
        }
        questions.push(emptySurveyQuestion());
        renderQuestions();
        if (qHost.lastElementChild) qHost.lastElementChild.scrollIntoView({ block: 'nearest' });
      });
    }

    function collectSurvey() {
      const title = titleInput.value.trim();
      const description = descInput.value.trim();
      if (!title) {
        BB.showError(errorHost, '先给问卷起个标题');
        titleInput.focus();
        return null;
      }
      if (!questions.length) {
        BB.showError(errorHost, '至少加一道题');
        return null;
      }
      const cleaned = [];
      for (let index = 0; index < questions.length; index += 1) {
        const item = questions[index];
        const questionTitle = String(item.title || '').trim();
        if (!questionTitle) {
          BB.showError(errorHost, `第 ${index + 1} 题还没有填写题目`);
          return null;
        }
        const type = SURVEY_TYPE_LABELS[item.type] ? item.type : 'single';
        const isChoice = type === 'single' || type === 'multiple';
        const options = isChoice
          ? [...new Set((item.options || []).map((value) => String(value).trim()).filter(Boolean))]
          : [];
        if (isChoice && options.length < 2) {
          BB.showError(errorHost, `第 ${index + 1} 题至少要有两个选项`);
          return null;
        }
        cleaned.push({
          type,
          title: questionTitle,
          description: String(item.description || '').trim(),
          required: !!item.required,
          options,
        });
      }
      return { title, description, questions: cleaned };
    }

    async function saveSurvey(mode) {
      const payload = collectSurvey();
      if (!payload) return;
      const buttons = [...mask.querySelectorAll('[data-survey-save]')];
      buttons.forEach((button) => {
        button.disabled = true;
      });
      BB.showError(errorHost, '');
      try {
        if (!editingId) {
          await BB.api('/api/admin/surveys', {
            method: 'POST',
            body: { ...payload, status: mode === 'publish' ? 'active' : 'draft' },
          });
        } else {
          await BB.api(`/api/admin/surveys/${editingId}`, { method: 'PATCH', body: payload });
          if (mode === 'publish') {
            await BB.api(`/api/admin/surveys/${editingId}`, { method: 'PATCH', body: { status: 'active' } });
          }
        }
        close();
        await reloadSurveys();
        BB.toast(mode === 'publish' ? '问卷已发布，用户会在启动器右下角收到弹窗' : '草稿已保存', 'ok');
      } catch (error) {
        buttons.forEach((button) => {
          button.disabled = false;
        });
        BB.showError(errorHost, error.message || '保存失败，稍后再试');
      }
    }

    mask.addEventListener('click', (event) => {
      if (event.target === mask) {
        close();
        return;
      }
      if (event.target.closest('[data-survey-cancel]')) close();
      const saveButton = event.target.closest('[data-survey-save]');
      if (saveButton) saveSurvey(saveButton.dataset.surveySave);
    });

    titleInput.focus();
  }

  /** 查看答卷汇总：选择题画占比条，评分算平均分，文本题列最近 100 条 */
  function openSurveyResults(id) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `
      <div class="modal-card survey-results-modal" role="dialog" aria-modal="true" aria-label="问卷结果">
        <div class="visit-head">
          <h2>问卷结果</h2>
          <button class="btn btn-ghost btn-sm" data-survey-result-close style="margin-left: auto" type="button">关闭</button>
        </div>
        <div id="surveyResultsBody"><div class="skeleton">正在汇总答卷…</div></div>
      </div>`;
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
      if (event.target === mask || event.target.closest('[data-survey-result-close]')) close();
    });

    const body = mask.querySelector('#surveyResultsBody');
    BB.api(`/api/admin/surveys/${id}/responses`)
      .then((data) => {
        if (!body) return;
        const survey = data.survey || {};
        const total = Number(data.total) || 0;
        const summary = data.summary || [];
        const head = `
          <div class="survey-results-head">
            <h3>${BB.esc(survey.title || '问卷')}</h3>
            <span class="chip ${total > 0 ? 'chip-ok' : 'chip-grey'}">共 ${total} 份答卷</span>
          </div>
          <p class="small muted" style="margin: 6px 0 14px">
            ${BB.esc(survey.description || '')}
          </p>`;
        if (!total) {
          body.innerHTML = `${head}<div class="survey-results-empty">还没有收到答卷。把问卷发布出去，等用户在启动器里提交后再来看。</div>`;
          return;
        }
        body.innerHTML =
          head +
          summary
            .map((item, index) => {
              const typeLabel = SURVEY_TYPE_LABELS[item.type] || '题目';
              const answered = Number(item.answered) || 0;
              let content = '';
              if (item.type === 'single' || item.type === 'multiple') {
                content = (item.options || [])
                  .map(
                    (option) => `
                      <div class="survey-result-row">
                        <span>${BB.esc(option.label)}</span>
                        <span class="survey-result-count">${option.count} 人 · ${option.percent}%</span>
                      </div>
                      <div class="survey-result-bar"><span style="width:${Math.max(0, Math.min(100, Number(option.percent) || 0))}%"></span></div>`,
                  )
                  .join('');
              } else if (item.type === 'rating') {
                const average = Number(item.average) || 0;
                const counts = [...(item.options || [])].reverse();
                content = `
                  <div class="survey-rating-summary">平均 <b>${average.toFixed(1)}</b> 星 · ${answered} 人评分</div>
                  ${counts
                    .map((entry) => {
                      const percent = answered > 0 ? Math.round((entry.count / answered) * 100) : 0;
                      return `
                        <div class="survey-result-row">
                          <span>${entry.star} 星</span>
                          <span class="survey-result-count">${entry.count} 人 · ${percent}%</span>
                        </div>
                        <div class="survey-result-bar"><span style="width:${percent}%"></span></div>`;
                    })
                    .join('')}`;
              } else {
                const answers = item.answers || [];
                content = answers.length
                  ? `<div class="survey-text-answers">${answers
                      .slice(0, 100)
                      .map((answer) => `<div class="survey-text-answer">${BB.esc(answer)}</div>`)
                      .join('')}</div>
                     ${
                       answers.length > 100
                         ? `<div class="small muted" style="margin-top: 8px">这里只显示最近 100 条，共有 ${answers.length} 条文字回答。</div>`
                         : ''
                     }`
                  : '<div class="survey-results-empty" style="margin: 4px 0">还没有人回答这道题。</div>';
              }
              return `
                <section class="survey-result-card">
                  <div class="survey-result-head">
                    <b>${index + 1}. ${BB.esc(item.title)}</b>
                    <span class="chip chip-grey">${typeLabel}</span>
                    <span class="small muted" style="margin-left: auto">${answered} 人回答${item.required ? ' · 必答' : ''}</span>
                  </div>
                  ${content}
                </section>`;
            })
            .join('');
      })
      .catch((error) => {
        if (body) {
          body.innerHTML = `<div class="survey-results-empty">加载失败：${BB.esc(error.message || '请稍后再试')}</div>`;
        }
      });
  }

  // ---------------- 版本发布 ----------------

  async function bootReleases() {
    // 版本数据单独容错：接口出问题时只是这块空着
    releaseData = await BB.api('/api/admin/releases').catch(() => null);

    host.innerHTML = `
      <section class="card admin-section">
        <div class="visit-head">
          <h2>版本发布</h2>
          <span class="small muted" id="releaseFileState" style="margin-left: auto"></span>
        </div>
        <p class="small muted" style="margin-bottom: 12px">
          发布后官网「一键下载」和启动器应用内更新马上用上新版本；安装包走官网 CDN 直链分发，浏览器下载前需过一次人机验证。
          先填版本号、更新日志和网盘链接点「发布」，再给这个版本上传各平台的安装包；同名文件重复上传会直接替换。
          官方源只保留<strong>最新两个正式版和两个测试版</strong>的安装包，更旧版本的文件会自动清理，
          版本号、更新日志和网盘链接则一直保留（老版本用户走网盘或 GitHub 下载）。
          已经发布过的版本可以在下方卡片上点「编辑」，内容会填回这里重新修改。
        </p>
        <div class="important-form">
          <input class="input" id="releaseVersion" maxlength="32" placeholder="版本号（如 beta8，与启动器内显示的保持一致）">
        </div>
        <div class="release-edit-bar" id="releaseEditBar" hidden>
          <span class="small">正在编辑 <b id="releaseEditVersion"></b> 的更新日志与下载链接：改完点「保存修改」，直接覆盖原版本；版本号不能改，要换版本号请先取消编辑、再当新版本发布。</span>
          <button class="btn btn-ghost btn-sm" id="releaseEditCancel" type="button" style="margin-left: auto">取消编辑</button>
        </div>
        <div class="important-form" style="grid-template-columns: 1fr 1fr 1fr">
          <input class="input" id="releaseLink123" maxlength="500" placeholder="123 盘链接（可选，https://…，老版本文件清理后用户从这里下载）">
          <input class="input" id="releaseLinkQuark" maxlength="500" placeholder="夸克网盘链接（可选，https://…）">
          <input class="input" id="releaseLinkGithub" maxlength="500" placeholder="GitHub Release 链接（可选，https://github.com/…）">
        </div>
        <div class="important-body">
          <textarea class="input textarea-lg" id="releaseNotes" placeholder="更新日志，支持 Markdown：&#10;## 修复&#10;- 修了某某问题"></textarea>
        </div>
        <div class="important-actions">
          <button class="btn btn-primary btn-sm" id="publishReleaseBtn">发布 / 更新版本</button>
          <span class="small muted">同版本号再次发布只更新日志，不会重复建条目；已发布的版本也可以点卡片上的「编辑」。</span>
        </div>
        <div id="releaseError"></div>
        <h3 class="important-history-title">已发布的版本</h3>
        <div id="releaseRows"></div>
      </section>`;

    renderReleases();

    document.getElementById('publishReleaseBtn').addEventListener('click', publishRelease);
    const cancelEditBtn = document.getElementById('releaseEditCancel');
    if (cancelEditBtn) {
      cancelEditBtn.addEventListener('click', () => {
        exitReleaseEdit();
        BB.toast('已取消编辑，表单恢复成发布新版本', 'ok');
      });
    }
    // 更新日志用与发帖相同的 Markdown 编辑器：工具栏 + 编辑/预览
    const releaseEditor = document.getElementById('releaseNotes');
    if (releaseEditor) BB.attachMarkdownEditor(releaseEditor, { presets: 'release' });
  }

  /**
   * 从安装包文件名猜平台标记（与一键打包的命名约定一致），猜不出交给管理员手选。
   * 鸿蒙必须排在安卓前面：鸿蒙包同样带 arm64-v8a（BlockBox-<版本>-harmony-arm64-v8a.hap），
   * 先判安卓就会把鸿蒙包认成安卓 arm64。
   */
  function guessReleasePlatform(filename) {
    const name = String(filename || '').toLowerCase();
    if (name.includes('harmony') || name.includes('ohos') || name.endsWith('.hap')) return 'harmony-arm64-v8a';
    if (name.includes('android') || name.endsWith('.apk')) {
      return name.includes('x86') || name.includes('x64') ? 'android-x86_64' : 'android-arm64-v8a';
    }
    if (name.includes('winarm64')) return 'winarm64';
    if (name.includes('win64')) return 'win64';
    if (name.includes('linux-arm64')) return 'linux-arm64';
    if (name.includes('linux-x64')) return 'linux-x64';
    if (name.includes('arm64-v8a')) return 'android-arm64-v8a';
    if (name.includes('x86_64')) return 'android-x86_64';
    if (name.includes('linux')) return 'linux-x64';
    return '';
  }

  function fileSizeText(bytes) {
    const value = Number(bytes || 0);
    if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
    if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(1)} MB`;
    if (value >= 1024) return `${Math.round(value / 1024)} KB`;
    return `${value} B`;
  }

  async function reloadReleases() {
    releaseData = await BB.api('/api/admin/releases');
    renderReleases();
  }

  /**
   * 再次编辑一个已发布版本：把它的更新日志与网盘链接填回上面的表单。
   * 版本号身份不能改，输入框锁住，保存时也按原版本号提交（服务端原地覆盖）。
   */
  function startReleaseEdit(item) {
    const versionInput = document.getElementById('releaseVersion');
    const notesInput = document.getElementById('releaseNotes');
    if (!versionInput || !notesInput) return;

    // 正在发布新版本、表单里已经有内容时先问一句，别把填了一半的日志冲掉
    if (!releaseEditing) {
      const draft =
        versionInput.value.trim() ||
        notesInput.value.trim() ||
        document.getElementById('releaseLink123').value.trim() ||
        document.getElementById('releaseLinkQuark').value.trim() ||
        document.getElementById('releaseLinkGithub').value.trim();
      if (draft && !confirm(`表单里已经有内容了，载入版本 ${item.version} 会全部替换掉，继续吗？`)) return;
    }

    releaseEditing = { id: item.id, version: item.version };
    versionInput.value = item.version;
    versionInput.readOnly = true;
    versionInput.title = '正在编辑已有版本，版本号不能改；要发新版本先点「取消编辑」';
    document.getElementById('releaseLink123').value = item.link_123pan || '';
    document.getElementById('releaseLinkQuark').value = item.link_quark || '';
    document.getElementById('releaseLinkGithub').value = item.link_github || '';
    notesInput.value = item.notes || '';
    // 之前停在「预览」时切回编辑模式，否则看不到刚载入的日志
    const editModeBtn = notesInput.parentElement && notesInput.parentElement.querySelector('.md-mode button[data-mode="edit"]');
    if (editModeBtn && !editModeBtn.classList.contains('active')) editModeBtn.click();

    const bar = document.getElementById('releaseEditBar');
    if (bar) bar.hidden = false;
    document.getElementById('releaseEditVersion').textContent = item.version;
    document.getElementById('publishReleaseBtn').textContent = '保存修改';
    BB.showError(document.getElementById('releaseError'), '');
    document
      .querySelectorAll('.release-card')
      .forEach((card) => card.classList.toggle('release-card-editing', card.dataset.version === String(item.id)));

    versionInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
    notesInput.focus({ preventScroll: true });
    BB.toast(`已载入版本 ${item.version}，改完点「保存修改」`, 'ok');
  }

  /** 退出再次编辑：表单清空并恢复成「发布新版本」 */
  function exitReleaseEdit() {
    releaseEditing = null;
    const versionInput = document.getElementById('releaseVersion');
    if (!versionInput) return;
    versionInput.value = '';
    versionInput.readOnly = false;
    versionInput.title = '';
    document.getElementById('releaseLink123').value = '';
    document.getElementById('releaseLinkQuark').value = '';
    document.getElementById('releaseLinkGithub').value = '';
    document.getElementById('releaseNotes').value = '';
    const bar = document.getElementById('releaseEditBar');
    if (bar) bar.hidden = true;
    document.getElementById('publishReleaseBtn').textContent = '发布 / 更新版本';
    document.querySelectorAll('.release-card').forEach((card) => card.classList.remove('release-card-editing'));
  }

  function renderReleases() {
    const stateHost = document.getElementById('releaseFileState');
    const rows = document.getElementById('releaseRows');
    if (!stateHost || !rows) return;

    if (!releaseData) {
      rows.innerHTML = '<p class="muted small">版本数据加载失败，刷新页面再试一次。</p>';
      return;
    }

    const file = releaseData.file || {};
    stateHost.innerHTML = file.writable
      ? `<span class="chip chip-grey">版本文件可写</span> <span class="mono small" style="overflow-wrap:anywhere">${BB.esc(file.path || '')}</span>`
      : `<span class="chip chip-danger">版本文件不可写</span> <span class="mono small" style="overflow-wrap:anywhere">${BB.esc(file.path || '')}</span>`;
    if (!file.writable) {
      rows.innerHTML = `<div class="form-error" style="margin: 8px 0; overflow-wrap:anywhere">论坛服务写不了版本文件 ${BB.esc(file.path || 'latest.json')}：把它交给论坛服务用户后再发布。</div>`;
      return;
    }

    const list = releaseData.versions || [];
    if (!list.length) {
      rows.innerHTML = '<p class="muted small">还没有发布任何版本：先在上面填好版本号、更新日志和下载链接，点「发布 / 更新版本」；发布后这里会出现版本卡片，卡片里就是「上传安装包」的位置。</p>';
      return;
    }

    const maxBytes = (releaseData.upload && releaseData.upload.max_bytes) || 300 * 1024 * 1024;
    rows.innerHTML = list
      .map((item) => {
        const files = item.files || [];
        const fileRows = files.length
          ? files
              .map(
                (f) => `
            <div class="release-file" data-file="${f.id}">
              <span class="mono small">${BB.esc(f.filename)}</span>
              <span class="chip chip-grey">${BB.esc(PLATFORM_LABELS[f.platform] || f.platform)}</span>
              <span class="small muted">${fileSizeText(f.size)} · 下载 ${BB.num(f.downloads)} 次</span>
              <button class="btn btn-ghost btn-sm" data-act="delfile">删除</button>
            </div>`,
              )
              .join('')
          : item.within_retention
            ? '<p class="small muted" style="margin: 6px 0">还没有安装包，用下面的按钮上传（可一次多选）。</p>'
            : '<p class="small muted" style="margin: 6px 0">安装包已按保留策略自动清理（只留最新两个正式版和两个测试版）；用户从下面的网盘链接或 GitHub 下载这个版本。</p>';
        const links = [
          ['123 盘', item.link_123pan],
          ['夸克网盘', item.link_quark],
          ['GitHub', item.link_github],
        ]
          .filter(([, link]) => link)
          .map(
            ([label, link]) =>
              `<a class="btn btn-ghost btn-sm" href="${BB.esc(link)}" target="_blank" rel="noopener" title="${BB.esc(link)}">${label}</a>`,
          )
          .join('');
        const uploadDisabled = !item.within_retention;
        const platformOptions = Object.entries(PLATFORM_LABELS)
          .map(([key, label]) => `<option value="${key}">${label}</option>`)
          .join('');
        return `
      <div class="card release-card${item.within_retention ? '' : ' release-card-pruned'}${releaseEditing && releaseEditing.id === item.id ? ' release-card-editing' : ''}" data-version="${item.id}" data-enabled="${item.enabled ? 1 : 0}">
        <div class="release-head">
          <b>${BB.esc(item.version)}</b>
          ${item.enabled ? '<span class="chip">现行版本</span>' : '<span class="chip chip-grey">已下架</span>'}
          ${item.within_retention ? '' : '<span class="chip chip-warn" title="官方源只保留最新两个正式版和两个测试版的安装包">文件已清理</span>'}
          <span class="small muted">${BB.time(item.created_at)} · ${BB.esc(item.created_by || '—')}</span>
          <span class="row-actions" style="margin-left:auto">
            <button class="btn btn-ghost btn-sm" data-act="edit" title="把这个版本的更新日志与下载链接填回上面的表单重新修改">编辑</button>
            <button class="btn btn-ghost btn-sm" data-act="toggle">${item.enabled ? '下架' : '上线'}</button>
            <button class="btn btn-danger btn-sm" data-act="del">删除</button>
          </span>
        </div>
        ${item.notes ? `<pre class="release-notes">${BB.esc(item.notes.length > 200 ? `${item.notes.slice(0, 200)}…` : item.notes)}</pre>` : ''}
        ${links ? `<div class="release-links">${links}</div>` : ''}
        <div class="release-files">${fileRows}</div>
        <div class="admin-form" style="grid-template-columns: 2fr auto auto">
          <input class="input" type="file" multiple data-act="pick"${uploadDisabled ? ' disabled' : ''}>
          <select class="input" data-act="platform"${uploadDisabled ? ' disabled' : ''}>
            <option value="">平台（按文件名识别）</option>
            ${platformOptions}
          </select>
          <button class="btn btn-primary btn-sm" data-act="upload"${uploadDisabled ? ' disabled title="这个版本的文件组已按保留策略清理，不能再上传；把安装包传网盘后把链接填进发布表单"' : ''}>上传安装包</button>
        </div>
        <div class="small muted" data-act="progress" style="margin-top: 6px; min-height: 1em"></div>
        <p class="small muted" style="margin: 4px 0 0">单个文件上限 ${fileSizeText(maxBytes)}；再大的包请传网盘或 GitHub，把链接填进上面的发布表单。</p>
      </div>`;
      })
      .join('');

    rows.querySelectorAll('.release-card').forEach((card) => {
      const versionId = card.dataset.version;
      const enabled = card.dataset.enabled === '1';
      const item = list.find((row) => String(row.id) === String(versionId));

      card.querySelector('[data-act="edit"]').addEventListener('click', () => {
        if (item) startReleaseEdit(item);
      });

      card.querySelector('[data-act="toggle"]').addEventListener('click', async (event) => {
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await BB.api(`/api/admin/releases/${versionId}`, { method: 'PATCH', body: { enabled: !enabled } });
          await reloadReleases();
          BB.toast(enabled ? '版本已下架：官网一键下载与启动器更新不再下发它' : '版本已上线：官网与启动器更新马上生效', 'ok');
        } catch (error) {
          button.disabled = false;
          BB.toast(error.message, 'error');
        }
      });

      card.querySelector('[data-act="del"]').addEventListener('click', async (event) => {
        if (!confirm('删除这个版本？安装包文件会一起从服务器删掉。')) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          await BB.api(`/api/admin/releases/${versionId}`, { method: 'DELETE' });
          // 删掉的正好是正在编辑的版本：表单一起退出，免得保存时又把它建回来
          if (releaseEditing && String(releaseEditing.id) === String(versionId)) exitReleaseEdit();
          await reloadReleases();
          BB.toast('版本已删除', 'ok');
        } catch (error) {
          button.disabled = false;
          BB.toast(error.message, 'error');
        }
      });

      card.querySelector('[data-act="upload"]').addEventListener('click', async () => {
        const picker = card.querySelector('[data-act="pick"]');
        const select = card.querySelector('[data-act="platform"]');
        const progress = card.querySelector('[data-act="progress"]');
        const files = Array.from((picker && picker.files) || []);
        if (!files.length) {
          progress.textContent = '先在左边选择要上传的安装包文件';
          return;
        }
        for (const file of files) {
          // 先按服务端给的上限拦一道：省得把一个超大包整个传完才被拒
          if (maxBytes && file.size > maxBytes) {
            progress.textContent = '';
            BB.toast(`${file.name}：超过单个文件上限 ${fileSizeText(maxBytes)}，请传网盘或 GitHub 后把链接填进发布表单`, 'error');
            return;
          }
          const platform = select.value || guessReleasePlatform(file.name) || 'other';
          try {
            await uploadReleaseFile(versionId, file, platform, progress);
          } catch (error) {
            progress.textContent = '';
            BB.toast(`${file.name}：${error.message}`, 'error');
            return;
          }
        }
        if (picker) picker.value = '';
        await reloadReleases();
        BB.toast('安装包上传完成，官网直链已更新', 'ok');
      });

      card.querySelectorAll('.release-file [data-act="delfile"]').forEach((button) => {
        button.addEventListener('click', async () => {
          const fileId = button.closest('[data-file]').dataset.file;
          if (!confirm('删除这个安装包文件？')) return;
          button.disabled = true;
          try {
            await BB.api(`/api/admin/releases/${versionId}/files/${fileId}`, { method: 'DELETE' });
            await reloadReleases();
            BB.toast('文件已删除', 'ok');
          } catch (error) {
            button.disabled = false;
            BB.toast(error.message, 'error');
          }
        });
      });
    });
  }

  /** 用 XHR 上传（fetch 拿不到上传进度）：原始字节直传，文件名与平台走查询串 */
  function uploadReleaseFile(versionId, file, platform, progressHost) {
    return new Promise((resolve, reject) => {
      const params = new URLSearchParams({ platform, filename: file.name });
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/admin/releases/${versionId}/files?${params}`);
      xhr.setRequestHeader('accept', 'application/json');
      xhr.upload.onprogress = (event) => {
        if (progressHost && event.lengthComputable) {
          progressHost.textContent = `正在上传 ${file.name}：${Math.round((event.loaded / event.total) * 100)}%`;
        }
      };
      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          /* 非 JSON 响应按错误处理 */
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          if (progressHost) progressHost.textContent = `${file.name} 上传完成`;
          resolve(data);
        } else {
          // 413 一般是反向代理拦的（响应不是我们的 JSON），提示里直接说清楚往哪儿改
          const reason =
            xhr.status === 413
              ? `文件太大，服务器拒绝接收（413）：反代允许的上传上限小于 ${fileSizeText(file.size)}，请把 Nginx 的 client_max_body_size / Caddy 的 max_size 调到 320m 以上，或改传网盘`
              : (data && data.error) || `上传失败（${xhr.status}）`;
          reject(new Error(reason));
        }
      };
      xhr.onerror = () => reject(new Error('网络错误，上传失败'));
      xhr.send(file);
    });
  }

  async function publishRelease() {
    const versionInput = document.getElementById('releaseVersion');
    const link123Input = document.getElementById('releaseLink123');
    const linkQuarkInput = document.getElementById('releaseLinkQuark');
    const linkGithubInput = document.getElementById('releaseLinkGithub');
    const notesInput = document.getElementById('releaseNotes');
    const errorHost = document.getElementById('releaseError');
    const button = document.getElementById('publishReleaseBtn');
    const version = versionInput.value.trim();
    if (!version) {
      BB.showError(errorHost, '先填版本号，比如 beta8');
      versionInput.focus();
      return;
    }
    // 再次编辑时按原版本号原地覆盖，避免输入框里的版本号被改动后多出一条新版本
    const editing = releaseEditing;
    const submitVersion = editing ? editing.version : version;

    button.disabled = true;
    BB.showError(errorHost, '');
    try {
      const result = await BB.api('/api/admin/releases', {
        method: 'POST',
        body: {
          version: submitVersion,
          notes: notesInput.value,
          link_123pan: link123Input.value.trim(),
          link_quark: linkQuarkInput.value.trim(),
          link_github: linkGithubInput.value.trim(),
        },
      });
      exitReleaseEdit();
      await reloadReleases();
      BB.toast(
        editing
          ? `版本 ${submitVersion} 的更新日志与下载链接已更新`
          : `版本 ${result.release.tag_name} 已发布，官网一键下载与启动器更新通道已生效`,
        'ok',
      );
    } catch (error) {
      BB.showError(errorHost, error.message);
    } finally {
      button.disabled = false;
    }
  }

  // ---------------- 访问数据 ----------------

  async function bootVisits() {
    // 访问数据单独容错：接口出问题时只是这块空着
    visitData = await BB.api(`/api/admin/visits?days=${visitDays}`).catch(() => null);

    host.innerHTML = `
      <section class="card admin-section">
        <div class="visit-head">
          <h2>访问数据</h2>
          <div class="visit-range" id="visitRange"></div>
        </div>
        <div class="visit-stats" id="visitStats"></div>
        <p class="small muted visit-note" id="visitNote"></p>
        <div class="visit-chart-box">
          <div class="visit-chart-head">
            <b>浏览趋势</b>
            <span class="visit-legend"><i class="visit-dot visit-dot-uv"></i>访客 <i class="visit-dot visit-dot-pv"></i>浏览</span>
          </div>
          <div class="visit-chart" id="visitChart"></div>
          <div class="visit-axis" id="visitAxis"></div>
        </div>
        <div class="visit-chart-head" style="margin-top: 18px"><b>今日 24 小时</b></div>
        <div class="visit-hours" id="visitHours"></div>
        <div class="visit-chart-head" style="margin-top: 18px"><b>访问最多的页面</b></div>
        <div id="visitPages"></div>
      </section>`;

    renderVisits();
  }

  /** 较昨日涨跌：昨天没有数据时不显示百分比，免得出现 +∞ */
  function visitDelta(value, base) {
    if (!base) return '';
    const pct = Math.round(((value - base) / base) * 100);
    return pct ? `较昨日 ${pct > 0 ? '+' : ''}${pct}%` : '与昨日持平';
  }

  function visitStatCard(value, label, note = '') {
    return `<div class="visit-stat"><b>${value}</b><span>${label}</span>${note ? `<em>${note}</em>` : ''}</div>`;
  }

  function renderVisits() {
    if (!visitData) {
      const note = document.getElementById('visitNote');
      if (note) note.textContent = '访问数据加载失败，刷新页面再试一次。';
      return;
    }
    const stats = visitData.summary;
    const series = visitData.series || [];
    const hours = visitData.hours || [];
    const pages = visitData.pages || [];
    const empty = !stats.total.pv;

    // 天数切换：7 / 30 / 90
    const range = document.getElementById('visitRange');
    range.innerHTML = VISIT_RANGES.map(
      ([days, label]) =>
        `<button class="btn btn-sm ${days === visitDays ? 'btn-primary' : 'btn-ghost'}" data-vdays="${days}">${label}</button>`,
    ).join('');
    range.querySelectorAll('[data-vdays]').forEach((button) => {
      button.addEventListener('click', async () => {
        const days = Number(button.dataset.vdays);
        if (days === visitDays) return;
        button.disabled = true;
        try {
          visitData = await BB.api(`/api/admin/visits?days=${days}`);
          visitDays = days;
          renderVisits();
        } catch (error) {
          button.disabled = false;
          BB.toast(error.message, 'error');
        }
      });
    });

    document.getElementById('visitNote').textContent = empty
      ? '还没有访问记录：有人打开论坛任意页面后就会自动开始统计。'
      : `只统计真实打开的页面，接口请求、图片、管理后台、人机验证页和搜索引擎爬虫都不算；访问明细保留 ${visitData.retention_days} 天。`;

    const peakNote = stats.peak ? `单日最高 ${BB.num(stats.peak.pv)}（${stats.peak.day.slice(5).replace('-', '/')}）` : '';
    document.getElementById('visitStats').innerHTML = [
      visitStatCard(BB.num(stats.today.pv), '今日浏览', visitDelta(stats.today.pv, stats.yesterday.pv)),
      visitStatCard(BB.num(stats.today.uv), '今日访客（日活）', `首次到访 ${BB.num(stats.today.new_visitors)}`),
      visitStatCard(BB.num(stats.week.uv), '近 7 天访客', `浏览 ${BB.num(stats.week.pv)}`),
      visitStatCard(BB.num(stats.month.uv), '近 30 天活跃（月活）', `浏览 ${BB.num(stats.month.pv)}`),
      visitStatCard(BB.num(stats.total.pv), '累计浏览', peakNote),
      visitStatCard(
        BB.num(stats.total.uv),
        '累计访客',
        stats.total.last_seen_at ? `最近 ${BB.time(stats.total.last_seen_at)}` : '',
      ),
    ].join('');

    // 趋势：每天的浏览（浅色柱）里有多少是访客（深色柱），同一根柱子里能直接看出比例
    const maxPv = Math.max(1, ...series.map((item) => item.pv));
    document.getElementById('visitChart').innerHTML = series
      .map((item) => {
        const pvHeight = item.pv ? Math.max(2, Math.round((item.pv / maxPv) * 100)) : 0;
        const uvHeight = item.uv ? Math.max(2, Math.round((item.uv / maxPv) * 100)) : 0;
        return `<div class="visit-bar-col" title="${item.day} · 浏览 ${item.pv} · 访客 ${item.uv}">
          <div class="visit-bar-track">
            <i class="visit-bar-pv" style="height: ${pvHeight}%"></i>
            <i class="visit-bar-uv" style="height: ${uvHeight}%"></i>
          </div>
        </div>`;
      })
      .join('');

    const labels = [series[0], series[Math.floor((series.length - 1) / 2)], series[series.length - 1]].filter(Boolean);
    document.getElementById('visitAxis').innerHTML = labels
      .map((item) => `<span>${item.day.slice(5).replace('-', '/')}</span>`)
      .join('');

    // 今日 24 小时：每 6 小时标一个刻度
    const maxHourPv = Math.max(1, ...hours.map((item) => item.pv));
    document.getElementById('visitHours').innerHTML = hours
      .map((item) => {
        const height = item.pv ? Math.max(2, Math.round((item.pv / maxHourPv) * 100)) : 0;
        return `<div class="visit-hour" title="${item.hour}:00 – ${item.hour + 1}:00 · 浏览 ${item.pv} · 访客 ${item.uv}">
          <div class="visit-hour-track"><i style="height: ${height}%"></i></div>
          <em>${item.hour % 6 === 0 ? item.hour : ''}</em>
        </div>`;
      })
      .join('');

    const pagesHost = document.getElementById('visitPages');
    if (!pages.length) {
      pagesHost.innerHTML = '<div class="empty">这段时间还没有访问记录。</div>';
      return;
    }
    const maxPagePv = Math.max(1, ...pages.map((item) => item.pv));
    pagesHost.innerHTML = `<table class="table">
      <thead><tr><th>页面</th><th>浏览</th><th>访客</th><th>占比</th></tr></thead>
      <tbody>${pages
        .map(
          (item) => `<tr>
            <td>${BB.esc(item.label)}<div class="small muted mono">${BB.esc(item.path)}</div></td>
            <td class="small">${BB.num(item.pv)}</td>
            <td class="small">${BB.num(item.uv)}</td>
            <td class="small"><span class="visit-share"><i style="width: ${Math.round((item.pv / maxPagePv) * 100)}%"></i></span></td>
          </tr>`,
        )
        .join('')}</tbody>
    </table>`;
  }

  // ---------------- 内容管理（板块 + 标签 + 最近主题） ----------------

  async function bootContent() {
    const [data, tagResult] = await Promise.all([BB.api('/api/admin/overview'), BB.api('/api/admin/tags')]);
    overview = data;
    tagData = tagResult;

    const hint = document.getElementById('adminHint');
    if (hint) hint.textContent = `数据库里共 ${overview.stats.users} 位成员`;

    host.innerHTML = `
      <section class="card admin-section">
        <h2>板块管理</h2>
        <table class="table">
          <thead><tr><th>板块</th><th>标识</th><th>名称</th><th>排序</th><th>主题 / 回复</th><th>操作</th></tr></thead>
          <tbody id="boardRows"></tbody>
        </table>
        <div class="admin-form" style="margin-top: 14px">
          <input class="input" id="newBoardSlug" placeholder="标识（英文小写）">
          <input class="input" id="newBoardName" placeholder="名称">
          <input class="input" id="newBoardDesc" placeholder="一句话简介">
          <input class="input" id="newBoardIcon" placeholder="图标" value="💬">
          <button class="btn btn-primary btn-sm" id="addBoardBtn">新增板块</button>
        </div>
        <div id="boardError"></div>
      </section>

      <section class="card admin-section">
        <h2>标签管理</h2>
        <table class="table">
          <thead><tr><th>标签</th><th>使用次数</th><th>推荐</th><th>操作</th></tr></thead>
          <tbody id="tagRows"></tbody>
        </table>
        <div class="admin-form" style="margin-top: 14px; grid-template-columns: 2fr 1fr auto">
          <input class="input" id="mergeFrom" placeholder="要合并的旧标签，逗号分隔，如：优化,优化设置">
          <input class="input" id="mergeTo" placeholder="合并成（留空=沿用第一个）">
          <button class="btn btn-primary btn-sm" id="mergeBtn">合并标签</button>
        </div>
        <div id="tagError"></div>
      </section>

      <section class="card admin-section">
        <h2>最近主题</h2>
        <table class="table">
          <thead><tr><th>标题</th><th>板块</th><th>作者</th><th>时间</th><th>操作</th></tr></thead>
          <tbody id="threadRows"></tbody>
        </table>
      </section>`;

    renderBoards();
    renderThreads();
    renderTags();

    document.getElementById('addBoardBtn').addEventListener('click', addBoard);
    document.getElementById('mergeBtn').addEventListener('click', mergeTags);
  }

  /** 板块 / 标签 / 最近主题有变动后一起刷新这三块 */
  async function refreshContent() {
    const [data, tagResult] = await Promise.all([BB.api('/api/admin/overview'), BB.api('/api/admin/tags')]);
    overview = data;
    tagData = tagResult;
    renderBoards();
    renderThreads();
    renderTags();
  }

  function renderBoards() {
    const body = document.getElementById('boardRows');
    body.innerHTML = overview.boards
      .map(
        (board) => `
      <tr data-board="${board.id}">
        <td>${BB.esc(board.icon || '💬')}</td>
        <td class="mono small">${BB.esc(board.slug)}</td>
        <td><input class="input" data-field="name" value="${BB.esc(board.name)}" style="height: 32px; padding: 0 8px"></td>
        <td><input class="input" data-field="sort_order" type="number" value="${board.sort_order}" style="height: 32px; padding: 0 8px; width: 80px"></td>
        <td class="small">${BB.num(board.thread_count)} / ${BB.num(board.post_count)}</td>
        <td class="row-actions">
          <button class="btn btn-ghost btn-sm" data-act="save">保存</button>
          <button class="btn btn-danger btn-sm" data-act="delete">删除</button>
        </td>
      </tr>`,
      )
      .join('');

    body.querySelectorAll('tr').forEach((row) => {
      const boardId = Number(row.dataset.board);
      row.querySelector('[data-act="save"]').addEventListener('click', async () => {
        try {
          await BB.api(`/api/admin/boards/${boardId}`, {
            method: 'PATCH',
            body: {
              name: row.querySelector('[data-field="name"]').value,
              sort_order: Number(row.querySelector('[data-field="sort_order"]').value),
            },
          });
          BB.toast('板块已更新', 'ok');
          refreshContent();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
      row.querySelector('[data-act="delete"]').addEventListener('click', async () => {
        if (!confirm('确定删除这个板块？板块里有主题时不能删。')) return;
        try {
          await BB.api(`/api/admin/boards/${boardId}`, { method: 'DELETE' });
          BB.toast('板块已删除', 'ok');
          refreshContent();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  async function addBoard() {
    const errorHost = document.getElementById('boardError');
    try {
      await BB.api('/api/admin/boards', {
        method: 'POST',
        body: {
          slug: document.getElementById('newBoardSlug').value.trim(),
          name: document.getElementById('newBoardName').value.trim(),
          description: document.getElementById('newBoardDesc').value.trim(),
          icon: document.getElementById('newBoardIcon').value.trim() || '💬',
          sort_order: 100,
        },
      });
      BB.showError(errorHost, '');
      BB.toast('板块已新增', 'ok');
      refreshContent();
    } catch (error) {
      BB.showError(errorHost, error.message);
    }
  }

  function renderThreads() {
    const body = document.getElementById('threadRows');
    body.innerHTML = overview.recent_threads
      .map(
        (thread) => `
      <tr>
        <td><a href="/thread.html?id=${thread.id}">${BB.esc(thread.title)}</a></td>
        <td class="small">${BB.esc(thread.board_name)}</td>
        <td class="small">${BB.esc(thread.display_name || thread.username)}</td>
        <td class="small nowrap">${BB.time(thread.created_at)}</td>
        <td class="row-actions">
          <button class="btn btn-ghost btn-sm" data-thread="${thread.id}" data-act="pin">置顶/取消</button>
          <button class="btn btn-ghost btn-sm" data-thread="${thread.id}" data-act="lock">锁定/取消</button>
          <button class="btn btn-danger btn-sm" data-thread="${thread.id}" data-act="delete">删除</button>
        </td>
      </tr>`,
      )
      .join('');

    body.querySelectorAll('[data-thread]').forEach((button) => {
      button.addEventListener('click', async () => {
        const threadId = Number(button.dataset.thread);
        const action = button.dataset.act;
        try {
          if (action === 'pin') await BB.api(`/api/admin/threads/${threadId}`, { method: 'PATCH', body: { pinned: true } });
          if (action === 'lock') await BB.api(`/api/admin/threads/${threadId}`, { method: 'PATCH', body: { locked: true } });
          if (action === 'delete') {
            if (!confirm('确定删除这个主题？')) return;
            await BB.api(`/api/threads/${threadId}`, { method: 'DELETE' });
          }
          BB.toast('操作成功', 'ok');
          refreshContent();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  function renderTags() {
    const body = document.getElementById('tagRows');
    if (!tagData || tagData.tags.length === 0) {
      body.innerHTML = '<tr><td colspan="4" class="muted">还没有标签。发帖时加标签后会出现在这里。</td></tr>';
      return;
    }

    body.innerHTML = tagData.tags
      .slice(0, 80)
      .map(
        (item) => `
      <tr>
        <td><span class="tag">#${BB.esc(item.tag)}</span></td>
        <td class="small">${item.count}</td>
        <td>${item.featured ? '<span class="chip">推荐中</span>' : '<span class="muted small">—</span>'}</td>
        <td class="row-actions">
          <button class="btn btn-ghost btn-sm" data-tag="${BB.esc(item.tag)}" data-act="feature">${
            item.featured ? '取消推荐' : '设为推荐'
          }</button>
          <button class="btn btn-danger btn-sm" data-tag="${BB.esc(item.tag)}" data-act="delete">删除</button>
        </td>
      </tr>`,
      )
      .join('');

    body.querySelectorAll('[data-tag]').forEach((button) => {
      button.addEventListener('click', async () => {
        const tag = button.dataset.tag;
        const item = tagData.tags.find((entry) => entry.tag === tag);
        try {
          if (button.dataset.act === 'feature') {
            await BB.api('/api/admin/tags/feature', {
              method: 'POST',
              body: { tag, featured: !(item && item.featured) },
            });
            BB.toast('已更新推荐状态', 'ok');
          } else {
            if (!confirm(`删除标签「#${tag}」？帖子上的这个标签会被移除。`)) return;
            await BB.api('/api/admin/tags/delete', { method: 'POST', body: { tag } });
            BB.toast('标签已删除', 'ok');
          }
          refreshContent();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  async function mergeTags() {
    const errorHost = document.getElementById('tagError');
    const raw = document.getElementById('mergeFrom').value.trim();
    if (!raw) {
      BB.showError(errorHost, '先填要合并的旧标签');
      return;
    }
    const from = raw
      .split(/[,，、\s]+/)
      .map((item) => item.replace(/^#+/, '').trim())
      .filter(Boolean);
    const to = document.getElementById('mergeTo').value.trim().replace(/^#+/, '') || from[0];

    try {
      const result = await BB.api('/api/admin/tags/merge', { method: 'POST', body: { from, to } });
      BB.showError(errorHost, '');
      BB.toast(`已合并 ${result.merged.length} 个标签，影响 ${result.threads} 个主题`, 'ok');
      document.getElementById('mergeFrom').value = '';
      document.getElementById('mergeTo').value = '';
      refreshContent();
    } catch (error) {
      BB.showError(errorHost, error.message);
    }
  }

  // ---------------- 举报审核 ----------------

  async function bootReports() {
    [reports, bannedWordData] = await Promise.all([
      BB.api('/api/admin/reports?status=open'),
      // 违禁词单独容错：老服务端没有这个接口时给提示，不影响审核队列
      BB.api('/api/admin/banned-words').catch(() => null),
    ]);

    host.innerHTML = `
      <section class="card admin-section">
        <div class="visit-head">
          <h2>违禁词设置</h2>
          <span class="small muted" id="badWordState" style="margin-left: auto"></span>
        </div>
        <p class="small muted" style="margin-bottom: 12px">
          命中的内容会被直接拦下，发布人按这里设的时长自动禁言（禁止发帖、回复、私信、群聊），到时间自动恢复；只检查发帖和回复，含修改后的内容。
        </p>
        <div class="badword-form">
          <input class="input" id="badWordInput" maxlength="30" placeholder="违禁词（如：代练广告）" autocomplete="off">
          <input class="input" id="badWordReason" maxlength="100" placeholder="违禁原因（会显示给被禁言的人）" autocomplete="off">
          <select class="select" id="badWordHours" aria-label="封禁时长">
            ${MUTE_HOURS.map(
              ([value, label]) => `<option value="${value}"${value === 24 ? ' selected' : ''}>${label}</option>`,
            ).join('')}
          </select>
          <button class="btn btn-primary btn-sm" id="badWordAddBtn">添加违禁词</button>
        </div>
        <div id="badWordError"></div>
        <table class="table">
          <thead><tr><th>违禁词</th><th>违禁原因</th><th>封禁时长</th><th>命中</th><th>状态</th><th>操作</th></tr></thead>
          <tbody id="badWordRows"></tbody>
        </table>
      </section>

      <section class="card admin-section">
        <h2 id="reportHead">审核队列 ${
          reports.counts.open > 0
            ? `<span class="chip chip-danger">待处理 ${reports.counts.open}</span>`
            : '<span class="chip chip-grey">没有待处理的举报</span>'
        }</h2>
        <table class="table">
          <thead><tr><th>楼层</th><th>所属主题</th><th>作者</th><th>举报人</th><th>理由</th><th>时间</th><th>操作</th></tr></thead>
          <tbody id="reportRows"></tbody>
        </table>
        <div id="reportError"></div>
      </section>`;

    renderBannedWords();
    renderReports();

    document.getElementById('badWordAddBtn').addEventListener('click', addBannedWord);
    for (const id of ['badWordInput', 'badWordReason']) {
      document.getElementById(id).addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          addBannedWord();
        }
      });
    }
  }

  /** 封禁时长的说法：固定几档用人话，其他小时数直接带单位 */
  function bannedHoursLabel(hours) {
    if (!hours) return '永久';
    const found = MUTE_HOURS.find(([value]) => value === hours);
    return found ? found[1] : `${hours} 小时`;
  }

  function renderBannedWords() {
    const body = document.getElementById('badWordRows');
    const state = document.getElementById('badWordState');
    if (!body) return;

    if (!bannedWordData) {
      if (state) state.textContent = '';
      body.innerHTML = '<tr><td colspan="6" class="muted">违禁词接口没有响应，刷新页面再试试。</td></tr>';
      return;
    }

    const words = bannedWordData.words || [];
    const active = words.filter((item) => item.enabled).length;
    if (state) {
      state.textContent = words.length
        ? `共 ${words.length} 个，其中 ${active} 个生效（上限 ${bannedWordData.limit || 200} 个）`
        : '';
    }
    if (words.length === 0) {
      body.innerHTML =
        '<tr><td colspan="6" class="muted">还没有设置违禁词。填好上面三项点「添加违禁词」，命中后会自动拦下并发禁言。</td></tr>';
      return;
    }

    body.innerHTML = words
      .map(
        (item) => `
      <tr>
        <td><span class="tag">${BB.esc(item.word)}</span></td>
        <td class="small">${item.reason ? BB.esc(item.reason) : '<span class="muted">—</span>'}</td>
        <td class="small nowrap">${item.ban_hours ? BB.esc(bannedHoursLabel(item.ban_hours)) : '<span class="muted">永久</span>'}</td>
        <td class="small">${
          item.hits
            ? `${BB.num(item.hits)} 次${item.last_hit_at ? `<div class="small muted">最近 ${BB.time(item.last_hit_at)}</div>` : ''}`
            : '<span class="muted">—</span>'
        }</td>
        <td>${
          item.enabled
            ? '<span class="chip chip-warn">生效中</span>'
            : '<span class="chip chip-grey">已停用</span>'
        }</td>
        <td class="row-actions">
          <button class="btn btn-ghost btn-sm" data-word="${item.id}" data-act="toggle">${
            item.enabled ? '停用' : '启用'
          }</button>
          <button class="btn btn-danger btn-sm" data-word="${item.id}" data-act="delete">删除</button>
        </td>
      </tr>`,
      )
      .join('');

    body.querySelectorAll('[data-word]').forEach((button) => {
      button.addEventListener('click', async () => {
        const wordId = Number(button.dataset.word);
        const item = (bannedWordData.words || []).find((entry) => entry.id === wordId);
        if (!item) return;
        try {
          if (button.dataset.act === 'toggle') {
            await BB.api(`/api/admin/banned-words/${wordId}`, {
              method: 'PATCH',
              body: { enabled: !item.enabled },
            });
            BB.toast(item.enabled ? '已停用这个违禁词' : '已启用这个违禁词', 'ok');
          } else {
            if (!confirm(`删除违禁词「${item.word}」？删除后这个说法不再被拦。`)) return;
            await BB.api(`/api/admin/banned-words/${wordId}`, { method: 'DELETE' });
            BB.toast('违禁词已删除', 'ok');
          }
          bannedWordData = await BB.api('/api/admin/banned-words');
          renderBannedWords();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  async function addBannedWord() {
    const errorHost = document.getElementById('badWordError');
    const wordInput = document.getElementById('badWordInput');
    const reasonInput = document.getElementById('badWordReason');
    const hoursInput = document.getElementById('badWordHours');
    if (!wordInput || !reasonInput || !hoursInput) return;

    const word = wordInput.value.trim();
    if (!word) {
      BB.showError(errorHost, '先填上要拦的违禁词');
      wordInput.focus();
      return;
    }

    try {
      await BB.api('/api/admin/banned-words', {
        method: 'POST',
        body: { word, reason: reasonInput.value.trim(), hours: Number(hoursInput.value) },
      });
      BB.showError(errorHost, '');
      wordInput.value = '';
      reasonInput.value = '';
      wordInput.focus();
      BB.toast(`已添加违禁词「${word}」`, 'ok');
      bannedWordData = await BB.api('/api/admin/banned-words');
      renderBannedWords();
    } catch (error) {
      BB.showError(errorHost, error.message);
    }
  }

  /** 处理完一条举报后重新拉队列 */
  async function refreshReports() {
    reports = await BB.api('/api/admin/reports?status=open');
    const head = document.getElementById('reportHead');
    if (head) {
      head.innerHTML = `审核队列 ${
        reports.counts.open > 0
          ? `<span class="chip chip-danger">待处理 ${reports.counts.open}</span>`
          : '<span class="chip chip-grey">没有待处理的举报</span>'
      }`;
    }
    renderReports();
  }

  function renderReports() {
    const body = document.getElementById('reportRows');
    if (!reports || reports.reports.length === 0) {
      body.innerHTML = '<tr><td colspan="7" class="muted">暂时没有新的举报。</td></tr>';
      return;
    }

    body.innerHTML = reports.reports
      .map(
        (report) => `
      <tr>
        <td class="small">
          ${
            report.kind === 'comment'
              ? '<span class="chip chip-grey">评论</span>'
              : `#${report.floor}`
          }
          <div class="muted" style="max-width: 300px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">
            ${report.post_deleted ? '（内容已删除）' : BB.esc(report.excerpt || '')}
          </div>
        </td>
        <td class="small">${
          report.thread_deleted
            ? '（主题已删除）'
            : `<a href="/thread.html?id=${report.thread_id}">${BB.esc(report.thread_title || '')}</a>`
        }</td>
        <td class="small">${report.author ? BB.esc(report.author.display_name || report.author.username) : '—'}</td>
        <td class="small">${report.reporter ? BB.esc(report.reporter.username) : '—'}</td>
        <td class="small">${
          REPORT_CATEGORY_LABELS[report.category]
            ? `<span class="chip chip-grey">${REPORT_CATEGORY_LABELS[report.category]}</span> `
            : ''
        }${BB.esc(report.reason || '未填写')}</td>
        <td class="small nowrap">${BB.time(report.created_at)}</td>
        <td class="row-actions">
          <a class="btn btn-ghost btn-sm" href="/thread.html?id=${report.thread_id}${
            report.kind === 'comment' ? '' : `#post-${report.post_id}`
          }">查看</a>
          <button class="btn btn-danger btn-sm" data-report="${report.id}" data-kind="${
            report.kind || 'post'
          }" data-act="delete">删${report.kind === 'comment' ? '评论' : '帖'}并处理</button>
          <button class="btn btn-ghost btn-sm" data-report="${report.id}" data-kind="${
            report.kind || 'post'
          }" data-act="ignore">忽略</button>
          ${
            report.reporter
              ? `<button class="btn btn-ghost btn-sm" data-reporter="${report.reporter.id}" data-username="${BB.esc(
                  report.reporter.username,
                )}">回复举报人</button>`
              : ''
          }
        </td>
      </tr>`,
      )
      .join('');

    body.querySelectorAll('[data-reporter]').forEach((button) => {
      button.addEventListener('click', () => {
        openNotifyDialog(
          { id: Number(button.dataset.reporter), username: button.dataset.username || '' },
          { title: '关于您举报的处理说明', context: '就这条举报向举报人说明处理情况。' },
        );
      });
    });

    body.querySelectorAll('[data-report]').forEach((button) => {
      button.addEventListener('click', async () => {
        const reportId = Number(button.dataset.report);
        const action = button.dataset.act;
        const kind = button.dataset.kind === 'comment' ? 'comment' : 'post';
        const what = kind === 'comment' ? '评论' : '回复';
        if (action === 'delete' && !confirm(`删除这条${what}，并把举报标记为已处理？`)) return;
        try {
          await BB.api(`/api/admin/reports/${reportId}`, {
            method: 'PATCH',
            body:
              action === 'delete'
                ? { kind, status: 'resolved', delete_post: true }
                : { kind, status: 'ignored' },
          });
          BB.toast('已处理', 'ok');
          refreshReports();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  // ---------------- 反馈管理 ----------------

  function feedbackChip(status) {
    if (status === 'resolved') return '<span class="chip">已处理</span>';
    if (status === 'ignored') return '<span class="chip chip-grey">已忽略</span>';
    return '<span class="chip chip-warn">待处理</span>';
  }

  function feedbackTypeChip(type) {
    return type === 'feature'
      ? '<span class="chip chip-grey">功能建议</span>'
      : '<span class="chip chip-danger">问题反馈</span>';
  }

  // 反馈正文里的 GitHub 模板标题（### xxx）渲染成加粗
  function feedbackContentHtml(content) {
    return BB.esc(content).replace(/^### (.+)$/gm, '<b>$1</b>');
  }

  function feedbackSource(item) {
    return item.source === 'launcher'
      ? `启动器${item.app_version ? ` · v${BB.esc(item.app_version)}` : ''}`
      : '网页';
  }

  async function bootFeedback() {
    feedbackData = await BB.api(`/api/admin/feedbacks?status=${feedbackStatus}&per_page=50`);

    host.innerHTML = `
      <section class="card admin-section">
        <h2>反馈管理 <span id="feedbackPendingChip"></span></h2>
        <div id="feedbackFilters" style="display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap"></div>
        <div id="feedbackRows"></div>
      </section>`;

    renderFeedback();
  }

  function renderFeedback() {
    if (!feedbackData) return;
    const counts = feedbackData.counts || {};

    const pendingChip = document.getElementById('feedbackPendingChip');
    pendingChip.innerHTML =
      counts.open > 0
        ? `<span class="chip chip-danger">待处理 ${counts.open}</span>`
        : '<span class="chip chip-grey">没有待处理的反馈</span>';

    const filters = document.getElementById('feedbackFilters');
    filters.innerHTML = [
      ['open', `待处理 ${counts.open || 0}`],
      ['resolved', `已处理 ${counts.resolved || 0}`],
      ['ignored', `已忽略 ${counts.ignored || 0}`],
      ['all', '全部'],
    ]
      .map(
        ([value, label]) =>
          `<button class="btn btn-sm ${feedbackStatus === value ? 'btn-primary' : 'btn-ghost'}" data-fstatus="${value}">${label}</button>`,
      )
      .join('');
    filters.querySelectorAll('[data-fstatus]').forEach((button) => {
      button.addEventListener('click', async () => {
        feedbackStatus = button.dataset.fstatus;
        try {
          feedbackData = await BB.api(`/api/admin/feedbacks?status=${feedbackStatus}&per_page=50`);
          renderFeedback();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });

    const rows = document.getElementById('feedbackRows');
    if (!feedbackData.feedbacks || feedbackData.feedbacks.length === 0) {
      rows.innerHTML = '<div class="empty">暂时没有反馈。</div>';
      return;
    }

    rows.innerHTML = feedbackData.feedbacks
      .map(
        (item) => `
      <div class="feedback-admin-row">
        <div class="feedback-admin-main">
          <div>
            ${feedbackTypeChip(item.type)}
            ${feedbackChip(item.status)}
            <span class="chip chip-grey">${BB.esc(feedbackSource(item))}</span>
          </div>
          <div class="feedback-admin-content">${feedbackContentHtml(item.content)}</div>
          <div class="feedback-admin-meta">
            ${item.user ? `${BB.esc(item.user.display_name || item.user.username)}` : '已注销用户'}
            · ${BB.datetime(item.created_at)}
            ${item.handled_by ? ` · 由 ${BB.esc(item.handled_by)} 处理` : ''}
          </div>
          ${item.reply ? `<div class="feedback-reply"><b>已回复</b>：${BB.esc(item.reply)}</div>` : ''}
        </div>
        <div class="feedback-admin-actions">
          <input class="input" placeholder="回复（会以系统通知和邮件发给用户，可选）" data-reply="${item.id}">
          <div class="btn-row">
            ${
              item.status === 'open'
                ? `<button class="btn btn-primary btn-sm" data-feedback="${item.id}" data-act="resolve">标记已处理</button>
                   <button class="btn btn-ghost btn-sm" data-feedback="${item.id}" data-act="ignore">忽略</button>`
                : `<button class="btn btn-ghost btn-sm" data-feedback="${item.id}" data-act="reopen">重新打开</button>`
            }
          </div>
        </div>
      </div>`,
      )
      .join('');

    rows.querySelectorAll('[data-feedback]').forEach((button) => {
      button.addEventListener('click', async () => {
        const feedbackId = Number(button.dataset.feedback);
        const action = button.dataset.act;
        const replyInput = rows.querySelector(`[data-reply="${feedbackId}"]`);
        const payload =
          action === 'resolve'
            ? { status: 'resolved', reply: replyInput ? replyInput.value.trim() : '' }
            : action === 'ignore'
              ? { status: 'ignored', reply: replyInput ? replyInput.value.trim() : '' }
              : { status: 'open', reply: '' };
        try {
          await BB.api(`/api/admin/feedbacks/${feedbackId}`, { method: 'PATCH', body: payload });
          BB.toast(action === 'reopen' ? '已重新打开' : '已处理', 'ok');
          feedbackData = await BB.api(`/api/admin/feedbacks?status=${feedbackStatus}&per_page=50`);
          renderFeedback();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  // ---------------- 启动器诊断（崩溃报告 / 匿名统计） ----------------

  const DIAG_PAGE_LABELS = {
    home: '首页',
    resources: '资源',
    settings: '设置',
    instances: '实例',
    account: '账号',
    launch_details: '启动详情',
    install_instance: '安装实例',
    tasks: '任务',
    task_detail: '任务详情',
    mod_download: '模组下载',
    mod_detail: '模组详情',
    modpack_import: '整合包导入',
    search: '搜索',
    content_download: '内容下载',
    content_detail: '内容详情',
    instance_manage: '实例管理',
    ai_chat: 'AI 助手',
    java_download: 'Java 下载',
    favorites: '收藏',
    skin_editor: '皮肤编辑',
    plugins: '插件',
    news: '资讯',
    community: '社区',
    forum_thread: '主题详情',
    forum_threads: '主题列表',
    forum_composer: '发帖',
    forum_profile: '用户主页',
    feedback: '反馈',
    forum_friends: '好友',
    feedback_compose: '提交反馈',
    forum_plugins: '插件板块',
    publish: '发布',
    publish_resource: '发布资源',
    publish_platform: '发布平台',
    publish_board: '发布版块',
    onboarding: '新手引导',
    game_launch: '启动游戏',
    feedback_detail: '反馈详情',
    community_skins: '皮肤库',
    skin_station: '皮肤站',
    annual_report: '年度报告',
    community_skin_detail: '皮肤详情',
    qr_scan: '扫码登录',
    library: '图书馆',
    more: '更多',
    seed_map: '种子地图',
    projection_editor: '投影编辑器',
    lan_transfer: '文件传输',
    memory_optimize: '内存优化',
  };

  const DIAG_REASON_LABELS = {
    unhandled_exception: '未处理异常',
    'std::terminate': '未捕获异常',
    qFatal: '内部中止',
    unexpected_exit: '异常退出',
    SIGSEGV: 'SIGSEGV',
    SIGABRT: 'SIGABRT',
    SIGFPE: 'SIGFPE',
    SIGILL: 'SIGILL',
    SIGBUS: 'SIGBUS',
  };

  const DIAG_CRASH_STATUS_LABELS = {
    new: '待处理',
    investigating: '排查中',
    fixed: '已修复',
    ignored: '已忽略',
  };

  const DIAG_EVENT_LABELS = {
    app_start: '启动启动器',
    app_exit: '正常退出',
    page_view: '页面访问',
    game_start: '启动游戏',
    game_crash: '游戏崩溃',
  };

  function diagPercent(value, total) {
    const n = Number(value) || 0;
    const sum = Number(total) || 0;
    return sum > 0 ? Math.min(100, Math.round((n / sum) * 100)) : 0;
  }

  function diagBarList(rows, valueKey, labelKey, labelMap, total) {
    if (!rows || rows.length === 0) return '<div class="empty">暂无数据。</div>';
    const sum =
      Number(total) || rows.reduce((acc, row) => acc + (Number(row[valueKey]) || 0), 0) || 1;
    return rows
      .map((row) => {
        const n = Number(row[valueKey]) || 0;
        const raw = row[labelKey];
        const label = (labelMap && labelMap[raw]) || raw || '未知';
        return `<div style="margin:9px 0">
          <div style="display:flex;justify-content:space-between;gap:10px;font-size:12.5px">
            <span>${BB.esc(label)}</span><b>${BB.num(n)}</b>
          </div>
          <div style="height:6px;background:var(--brand-soft);border-radius:99px;margin-top:4px">
            <div style="height:6px;width:${diagPercent(n, sum)}%;background:var(--brand);border-radius:99px"></div>
          </div>
        </div>`;
      })
      .join('');
  }

  function diagTrendHtml(daily) {
    if (!daily || daily.length === 0)
      return '<div class="empty">最近还没有上报数据。</div>';
    const max = Math.max(1, ...daily.map((item) => Number(item.active) || 0));
    return `<div style="display:flex;align-items:flex-end;gap:5px;height:130px;padding-top:6px">
      ${daily
        .map((item) => {
          const active = Number(item.active) || 0;
          const launches = Number(item.launches) || 0;
          const height = Math.max(3, Math.round((active / max) * 96));
          return `<div style="flex:1;text-align:center" title="${BB.esc(item.day)} · 活跃 ${active} · 启动 ${launches}">
            <div style="height:${height}px;background:var(--brand);border-radius:4px 4px 0 0;margin:0 1px"></div>
            <div class="small muted" style="margin-top:5px;font-size:10px">${BB.esc(String(item.day).slice(5))}</div>
          </div>`;
        })
        .join('')}
    </div>
    <p class="small muted" style="margin-top:8px">柱高为当天活跃设备数，鼠标悬停可看启动次数；没有上报的日子柱子为最矮的一条。</p>`;
  }

  async function bootDiagnostics() {
    diagData = await BB.api(`/api/admin/diagnostics/summary?days=${diagDays}`);
    diagCrashData = await BB.api(`/api/admin/crash-reports?status=${diagCrashStatus}`);

    host.innerHTML = `
      <section class="card admin-section">
        <h2>启动器诊断 <span class="chip chip-ok">匿名统计</span></h2>
        <p class="small muted" style="margin-bottom:10px">
          数据来自启动器「设置 → 高级设置 → 诊断与统计」：崩溃报告只在用户同意后上传；
          匿名使用统计默认关闭，用户主动开启后才会上报版本、系统、页面访问和会话时长，
          不含账号、实例名、存档或聊天内容。
        </p>
        <div id="diagRange" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:12px"></div>
        <div class="stats-row" id="diagStats"></div>
      </section>

      <section class="card admin-section">
        <h2>近 14 天活跃</h2>
        <div id="diagTrend"></div>
      </section>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(300px,1fr));gap:14px">
        <section class="card admin-section"><h2>版本分布</h2><div id="diagVersions"></div></section>
        <section class="card admin-section"><h2>运行平台</h2><div id="diagPlatforms"></div></section>
        <section class="card admin-section"><h2>热门页面</h2><div id="diagPages"></div></section>
        <section class="card admin-section"><h2>事件排行</h2><div id="diagEvents"></div></section>
      </div>

      <section class="card admin-section">
        <h2>崩溃报告 <span id="diagCrashCount"></span></h2>
        <p class="small muted" style="margin-bottom:10px">
          启动器在崩溃当场把调用栈和最后一段运行日志存在本地，下次启动经用户同意后上传；
          上传前会自动隐藏用户名、路径、IP 和登录令牌。
        </p>
        <div id="diagCrashFilters" style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px"></div>
        <div id="diagCrashRows"></div>
      </section>`;

    renderDiagnostics();
    renderDiagCrashes();
  }

  function renderDiagnostics() {
    if (!diagData) return;
    const range = document.getElementById('diagRange');
    range.innerHTML = VISIT_RANGES.map(
      ([days, label]) =>
        `<button class="btn btn-sm ${diagDays === days ? 'btn-primary' : 'btn-ghost'}" data-diag-days="${days}">${label}</button>`,
    ).join('');
    range.querySelectorAll('[data-diag-days]').forEach((button) => {
      button.addEventListener('click', async () => {
        diagDays = Number(button.dataset.diagDays);
        try {
          diagData = await BB.api(`/api/admin/diagnostics/summary?days=${diagDays}`);
          renderDiagnostics();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });

    const installations = diagData.installations || {};
    const sessions = diagData.sessions || {};
    const crashes = diagData.crashes || {};
    const crashCounts = crashes.counts || {};
    const avgSeconds = Number(sessions.avg_seconds) || 0;
    const avgLabel =
      avgSeconds >= 60
        ? `${Math.floor(avgSeconds / 60)} 分 ${avgSeconds % 60} 秒`
        : `${avgSeconds} 秒`;

    document.getElementById('diagStats').innerHTML = [
      diagStat(installations.active_today, '近 24 小时活跃'),
      diagStat(installations.active_7d, '7 日活跃设备'),
      diagStat(installations.total, '累计设备'),
      diagStat(sessions.launches, `启动次数（${diagDays} 天）`),
      diagStat(avgLabel, '平均会话时长'),
      diagStat(crashCounts.new, '待处理崩溃'),
      diagStat(crashes.last_7d, '7 日崩溃'),
      diagStat(installations.new_7d, '7 日新增设备'),
    ].join('');

    document.getElementById('diagTrend').innerHTML = diagTrendHtml(diagData.daily);

    document.getElementById('diagVersions').innerHTML = diagBarList(
      diagData.versions,
      'n',
      'version',
      null,
    );
    document.getElementById('diagPlatforms').innerHTML = diagBarList(
      diagData.platforms,
      'n',
      'platform',
      PLATFORM_LABELS,
    );
    document.getElementById('diagPages').innerHTML = diagBarList(
      diagData.pages,
      'n',
      'page',
      DIAG_PAGE_LABELS,
    );

    const events = diagData.events || [];
    document.getElementById('diagEvents').innerHTML = events.length
      ? events
          .map(
            (item) =>
              `<span class="chip chip-grey" style="margin:0 6px 6px 0">${BB.esc(DIAG_EVENT_LABELS[item.name] || item.name)} · ${BB.num(item.n)}</span>`,
          )
          .join('')
      : '<div class="empty">暂无数据。</div>';
  }

  function diagStat(value, label) {
    return `<div class="stat"><b>${typeof value === 'number' ? BB.num(value) : BB.esc(value || 0)}</b><span>${BB.esc(label)}</span></div>`;
  }

  function diagCrashChip(status) {
    const map = {
      new: 'chip-danger',
      investigating: 'chip-warn',
      fixed: 'chip-ok',
      ignored: 'chip-grey',
    };
    return `<span class="chip ${map[status] || 'chip-grey'}">${BB.esc(DIAG_CRASH_STATUS_LABELS[status] || status)}</span>`;
  }

  function renderDiagCrashes() {
    if (!diagCrashData) return;
    const counts = diagCrashData.counts || {};
    const chip = document.getElementById('diagCrashCount');
    chip.innerHTML =
      counts.new > 0
        ? `<span class="chip chip-danger">待处理 ${counts.new}</span>`
        : '<span class="chip chip-grey">没有待处理的崩溃</span>';

    const filters = document.getElementById('diagCrashFilters');
    filters.innerHTML = [
      ['new', `待处理 ${counts.new || 0}`],
      ['investigating', `排查中 ${counts.investigating || 0}`],
      ['fixed', `已修复 ${counts.fixed || 0}`],
      ['ignored', `已忽略 ${counts.ignored || 0}`],
      ['all', `全部 ${counts.total || 0}`],
    ]
      .map(
        ([value, label]) =>
          `<button class="btn btn-sm ${diagCrashStatus === value ? 'btn-primary' : 'btn-ghost'}" data-crash-status="${value}">${label}</button>`,
      )
      .join('');
    filters.querySelectorAll('[data-crash-status]').forEach((button) => {
      button.addEventListener('click', async () => {
        diagCrashStatus = button.dataset.crashStatus;
        try {
          diagCrashData = await BB.api(`/api/admin/crash-reports?status=${diagCrashStatus}`);
          renderDiagCrashes();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });

    const rows = document.getElementById('diagCrashRows');
    if (!diagCrashData.reports || diagCrashData.reports.length === 0) {
      rows.innerHTML = '<div class="empty">这个状态下还没有崩溃报告。</div>';
      return;
    }

    rows.innerHTML = diagCrashData.reports
      .map((item) => {
        const reason = DIAG_REASON_LABELS[item.reason] || item.reason || '异常退出';
        const platform = PLATFORM_LABELS[item.platform] || item.platform || '未知平台';
        const when = item.crash_time ? BB.datetime(item.crash_time) : BB.datetime(item.received_at);
        return `<div class="feedback-admin-row">
          <div class="feedback-admin-main">
            <div>
              ${diagCrashChip(item.status)}
              <span class="chip chip-grey">${BB.esc(reason)}</span>
              <span class="chip chip-grey">v${BB.esc(item.app_version || '?')}</span>
              <span class="chip chip-grey">${BB.esc(platform)}</span>
              ${item.phase ? `<span class="chip chip-grey">${BB.esc(item.phase)}</span>` : ''}
              ${item.page ? `<span class="chip chip-grey">${BB.esc(DIAG_PAGE_LABELS[item.page] || item.page)}</span>` : ''}
            </div>
            <div class="feedback-admin-meta">
              报告 #${item.id} · ${BB.esc(when)} · 系统 ${BB.esc(item.os || '?')} ${BB.esc(item.os_version || '')}
              ${item.signal ? ` · ${BB.esc(item.signal)}` : ''}
              ${item.fault_module ? ` · ${BB.esc(item.fault_module)}` : ''}
            </div>
            <div class="feedback-admin-content" style="margin-top:6px">
              <button class="btn btn-sm btn-ghost" data-crash-detail="${item.id}">查看调用栈 / 日志</button>
              <div id="diagCrashDetail-${item.id}" style="margin-top:8px"></div>
            </div>
            ${item.note ? `<div class="feedback-reply"><b>处理备注</b>：${BB.esc(item.note)}</div>` : ''}
          </div>
          <div class="feedback-admin-actions">
            <input class="input" placeholder="处理备注（可选）" data-crash-note="${item.id}">
            <div class="btn-row">
              ${
                item.status === 'new'
                  ? `<button class="btn btn-primary btn-sm" data-crash-act="fixed" data-id="${item.id}">已修复</button>
                     <button class="btn btn-ghost btn-sm" data-crash-act="investigating" data-id="${item.id}">排查中</button>
                     <button class="btn btn-ghost btn-sm" data-crash-act="ignored" data-id="${item.id}">忽略</button>`
                  : `<button class="btn btn-ghost btn-sm" data-crash-act="new" data-id="${item.id}">重新打开</button>`
              }
            </div>
          </div>
        </div>`;
      })
      .join('');

    rows.querySelectorAll('[data-crash-detail]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = Number(button.dataset.crashDetail);
        const target = document.getElementById(`diagCrashDetail-${id}`);
        if (target.dataset.loaded === '1') {
          target.innerHTML = '';
          target.dataset.loaded = '0';
          button.textContent = '查看调用栈 / 日志';
          return;
        }
        button.disabled = true;
        try {
          const data = await BB.api(`/api/admin/crash-reports/${id}`);
          const report = data.report || {};
          target.innerHTML = `
            <div class="small muted" style="margin-bottom:4px">调用栈</div>
            <pre style="white-space:pre-wrap;word-break:break-all;background:var(--brand-soft);border-radius:8px;padding:8px;max-height:220px;overflow:auto;font-size:11.5px">${BB.esc(report.stack || '（没有调用栈）')}</pre>
            <div class="small muted" style="margin:8px 0 4px">出事前最后一段运行日志</div>
            <pre style="white-space:pre-wrap;word-break:break-all;background:var(--brand-soft);border-radius:8px;padding:8px;max-height:260px;overflow:auto;font-size:11.5px">${BB.esc(report.log_tail || '（没有日志）')}</pre>
            ${report.context ? `<div class="small muted" style="margin:8px 0 4px">附加信息</div><pre style="white-space:pre-wrap;word-break:break-all;background:var(--brand-soft);border-radius:8px;padding:8px;max-height:160px;overflow:auto;font-size:11.5px">${BB.esc(report.context)}</pre>` : ''}
            <div class="small muted" style="margin-top:6px">上报时间：${BB.datetime(report.received_at)} · 匿名设备：${BB.esc(report.install_id || '未知')}</div>`;
          target.dataset.loaded = '1';
          button.textContent = '收起';
        } catch (error) {
          BB.toast(error.message, 'error');
        } finally {
          button.disabled = false;
        }
      });
    });

    rows.querySelectorAll('[data-crash-act]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = Number(button.dataset.id);
        const status = button.dataset.crashAct;
        const noteInput = rows.querySelector(`[data-crash-note="${id}"]`);
        try {
          await BB.api(`/api/admin/crash-reports/${id}`, {
            method: 'PATCH',
            body: { status, note: noteInput ? noteInput.value.trim() : '' },
          });
          BB.toast(
            status === 'new' ? '已重新打开' : `已标记为${DIAG_CRASH_STATUS_LABELS[status] || status}`,
            'ok',
          );
          diagCrashData = await BB.api(`/api/admin/crash-reports?status=${diagCrashStatus}`);
          diagData = await BB.api(`/api/admin/diagnostics/summary?days=${diagDays}`);
          renderDiagnostics();
          renderDiagCrashes();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  // ---------------- 邮件收件箱 ----------------

  /** 文件大小给人看：B / KB / MB */
  function mailSizeLabel(bytes) {
    const size = Number(bytes) || 0;
    if (size >= 1024 * 1024) return `${(size / 1048576).toFixed(1)} MB`;
    if (size >= 1024) return `${Math.round(size / 1024)} KB`;
    return `${size} B`;
  }

  async function bootMail() {
    host.innerHTML = `
      <section class="card admin-section">
        <h2>邮件收件箱 <span id="mailCountChip"></span></h2>
        <p class="small muted" style="margin-bottom: 10px">
          用户把问题发到方块盒子的收件地址：服务器可以直接用 SMTP 收（投递即入库），
          也可以从 IMAP 邮箱定时拉取；这里只负责收信和查看，要回复直接在邮件客户端里回即可。
        </p>
        <div id="mailStatusLine" class="small muted" style="margin-bottom: 12px"></div>
        <div style="display: flex; gap: 8px; flex-wrap: wrap; margin-bottom: 12px; align-items: center">
          <button class="btn btn-primary btn-sm" id="mailFetchBtn">立即收信</button>
          <button class="btn btn-ghost btn-sm" id="mailRefreshBtn">刷新</button>
          <span id="mailFilters" style="display: flex; gap: 6px; margin-left: auto"></span>
        </div>
        <div id="mailDetailHost"></div>
        <div id="mailRows"></div>
      </section>`;

    document.getElementById('mailFetchBtn').addEventListener('click', async () => {
      const button = document.getElementById('mailFetchBtn');
      if (button.disabled) return;
      button.disabled = true;
      button.textContent = '收取中…';
      try {
        const result = await BB.api('/api/admin/mail/fetch', { method: 'POST' });
        if (!result.ok) {
          BB.toast(result.error || '收信失败', 'error');
        } else {
          BB.toast(result.stored > 0 ? `收到 ${result.stored} 封新邮件` : '没有新邮件', 'ok');
        }
        await reloadMail();
      } catch (error) {
        BB.toast(error.message, 'error');
      } finally {
        button.disabled = false;
        button.textContent = '立即收信';
      }
    });
    document.getElementById('mailRefreshBtn').addEventListener('click', () => {
      reloadMail().catch((error) => BB.toast(error.message, 'error'));
    });
    document.getElementById('mailFilters').addEventListener('click', (event) => {
      const button = event.target.closest('[data-mail-filter]');
      if (!button) return;
      mailFilter = button.dataset.mailFilter;
      reloadMail().catch((error) => BB.toast(error.message, 'error'));
    });
    document.getElementById('mailRows').addEventListener('click', (event) => {
      const toggle = event.target.closest('[data-mail-toggle]');
      if (toggle) {
        event.stopPropagation();
        toggleMailRead(Number(toggle.dataset.mailToggle), !toggle.dataset.mailRead || toggle.dataset.mailRead === '0');
        return;
      }
      const row = event.target.closest('[data-mail-id]');
      if (row) openMail(Number(row.dataset.mailId));
    });
    document.getElementById('mailDetailHost').addEventListener('click', (event) => {
      const close = event.target.closest('[data-mail-close]');
      if (close) {
        mailDetail = null;
        renderMailDetail();
        return;
      }
      const toggle = event.target.closest('[data-mail-toggle]');
      if (toggle) {
        toggleMailRead(Number(toggle.dataset.mailToggle), toggle.dataset.mailRead !== '1');
        return;
      }
      const remove = event.target.closest('[data-mail-delete]');
      if (remove && confirm('删除后台这封邮件的副本？原邮箱里的邮件不受影响。')) {
        deleteMail(Number(remove.dataset.mailDelete));
      }
    });

    await reloadMail();
  }

  async function reloadMail() {
    const [data, status] = await Promise.all([
      BB.api(`/api/admin/mail/messages?filter=${mailFilter}&per_page=100`),
      BB.api('/api/admin/mail/status'),
    ]);
    mailData = data;
    mailStatus = status;
    renderMailHead();
    renderMailRows();
  }

  function renderMailHead() {
    if (!mailStatus || !mailData) return;
    const counts = mailData.counts || {};
    const smtp = mailStatus.smtp_in || {};
    const imapOk = !!mailStatus.configured;

    const chip = document.getElementById('mailCountChip');
    chip.innerHTML =
      counts.unread > 0
        ? `<span class="chip chip-danger">未读 ${counts.unread}</span>`
        : '<span class="chip chip-grey">没有未读邮件</span>';

    // 「立即收信」只对 IMAP 拉取有意义；服务器直收是投递即入库
    const fetchBtn = document.getElementById('mailFetchBtn');
    if (fetchBtn) {
      fetchBtn.style.display = imapOk ? '' : 'none';
      fetchBtn.disabled = !imapOk;
    }

    const statusLine = document.getElementById('mailStatusLine');
    if (smtp.listening) {
      const addresses = (smtp.addresses || []).join('、') || mailStatus.address || '—';
      const endpoint =
        smtp.host && smtp.host !== '0.0.0.0'
          ? `SMTP ${BB.esc(smtp.host)}${smtp.port ? `:${smtp.port}` : ''}`
          : `SMTP ${smtp.port || 25} 端口`;
      const parts = [
        `收件方式：<b>服务器直接收信</b>（${endpoint}）`,
        `收件地址：<b>${BB.esc(addresses)}</b>`,
        `已收到 ${BB.num(smtp.received)} 封`,
      ];
      if (imapOk) {
        parts.push(
          `IMAP 邮箱 ${BB.esc(mailStatus.address || mailStatus.imap_host)}（上次收取 ${mailStatus.last_checked_at ? BB.datetime(mailStatus.last_checked_at) : '还没收过'}）`,
        );
      }
      statusLine.innerHTML =
        parts.join(' · ') +
        (smtp.last_error
          ? `<div class="small" style="color: var(--danger); margin-top: 6px">收信服务异常：${BB.esc(smtp.last_error)}</div>`
          : '') +
        (mailStatus.last_error
          ? `<div class="small" style="color: var(--danger); margin-top: 6px">IMAP 收取失败：${BB.esc(mailStatus.last_error)}</div>`
          : '');
    } else if (imapOk) {
      const parts = [
        `收件方式：<b>IMAP 邮箱</b>（收件地址 <b>${BB.esc(mailStatus.address || mailStatus.imap_host)}</b>）`,
        `上次收取：${mailStatus.last_checked_at ? BB.datetime(mailStatus.last_checked_at) : '还没收过'}`,
        `共 ${BB.num(mailStatus.total)} 封，未读 ${BB.num(mailStatus.unread)}`,
      ];
      statusLine.innerHTML =
        parts.join(' · ') +
        (mailStatus.last_error
          ? `<div class="small" style="color: var(--danger); margin-top: 6px">上次收取失败：${BB.esc(mailStatus.last_error)}</div>`
          : '') +
        (smtp.enabled && !smtp.listening
          ? `<div class="small" style="color: var(--danger); margin-top: 6px">服务器直收没起来：${BB.esc(smtp.last_error || '端口被占用或没有监听权限')}</div>`
          : '');
    } else if (smtp.enabled) {
      statusLine.innerHTML =
        '<span class="chip chip-warn">服务器收信没起来</span> SMTP 服务没能监听端口（可能被 Postfix 占用或没有 25 端口权限），' +
        `原因：${BB.esc(smtp.last_error || '未知')}。也可以改用 IMAP 方式收信。`;
    } else {
      statusLine.innerHTML =
        '<span class="chip chip-warn">收信未配置</span> 想直接收 support@ 的来信，在论坛 .env 里设 <b>SMTP_IN_ENABLED=1</b>' +
        '（并让域名 MX 指到这台服务器）；或者填 <b>IMAP_HOST / IMAP_USER / IMAP_PASS</b> 收外部邮箱。改完重启服务。';
    }

    document.getElementById('mailFilters').innerHTML = [
      ['unread', `未读 ${counts.unread || 0}`],
      ['all', `全部 ${counts.total || 0}`],
    ]
      .map(
        ([value, label]) =>
          `<button class="btn btn-sm ${mailFilter === value ? 'btn-primary' : 'btn-ghost'}" data-mail-filter="${value}">${label}</button>`,
      )
      .join('');
  }

  function renderMailRows() {
    if (!mailData) return;
    const rows = document.getElementById('mailRows');
    if (!mailData.messages || mailData.messages.length === 0) {
      rows.innerHTML =
        mailFilter === 'unread'
          ? '<div class="empty">没有未读邮件，切到「全部」看看历史邮件。</div>'
          : '<div class="empty">还没有收到邮件。用户在任意邮箱里发到上面的收件地址就会出现在这里。</div>';
      return;
    }

    rows.innerHTML =
      mailData.messages
        .map((item) => {
          const fromName = item.from.name || item.from.address || '未知发件人';
          const fromAddress = item.from.name && item.from.address ? ` &lt;${BB.esc(item.from.address)}&gt;` : '';
          return `
      <div class="feedback-admin-row" data-mail-id="${item.id}" style="cursor: pointer">
        <div class="feedback-admin-main">
          <div style="display: flex; gap: 8px; align-items: center; flex-wrap: wrap">
            ${item.is_read ? '<span class="chip chip-grey">已读</span>' : '<span class="chip chip-danger">未读</span>'}
            <b>${BB.esc(item.subject)}</b>
            ${item.attachments ? `<span class="chip chip-grey">附件 ${item.attachments}</span>` : ''}
          </div>
          <div class="feedback-admin-meta">
            ${BB.esc(fromName)}${fromAddress} · ${BB.datetime(item.received_at)} · ${mailSizeLabel(item.size)}
          </div>
          ${item.preview ? `<div class="small muted" style="margin-top: 4px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap">${BB.esc(item.preview)}</div>` : ''}
        </div>
        <div class="feedback-admin-actions" style="width: auto">
          <button class="btn btn-ghost btn-sm" data-mail-toggle="${item.id}" data-mail-read="${item.is_read ? 1 : 0}">
            ${item.is_read ? '标为未读' : '标为已读'}
          </button>
        </div>
      </div>`;
        })
        .join('') +
      (mailData.messages.length >= 100
        ? '<div class="small muted" style="padding: 10px 16px">只显示最近 100 封，更早的邮件请到邮箱里查看。</div>'
        : '');
  }

  async function openMail(id) {
    try {
      const data = await BB.api(`/api/admin/mail/messages/${id}`);
      mailDetail = data.message;
      renderMailDetail();
      document.getElementById('mailDetailHost').scrollIntoView({ behavior: 'smooth', block: 'start' });
      await reloadMail();
    } catch (error) {
      BB.toast(error.message, 'error');
    }
  }

  function renderMailDetail() {
    const hostEl = document.getElementById('mailDetailHost');
    if (!hostEl) return;
    if (!mailDetail) {
      hostEl.innerHTML = '';
      return;
    }
    const item = mailDetail;
    const attachments = (item.attachments || [])
      .map((file) => `${BB.esc(file.name)}（${mailSizeLabel(file.size)}）`)
      .join('、');
    const body = item.html
      ? `<iframe sandbox="" srcdoc="${BB.esc(item.html)}" style="width: 100%; height: 320px; border: 1px solid var(--line); border-radius: 8px; background: #fff"></iframe>`
      : `<pre style="white-space: pre-wrap; word-break: break-word; margin: 0; font: inherit">${BB.esc(item.text || '（这封邮件没有正文）')}</pre>`;

    hostEl.innerHTML = `
      <section class="card" style="margin-bottom: 14px; padding: 16px; background: var(--card-2)">
        <div style="display: flex; gap: 12px; align-items: flex-start">
          <div style="min-width: 0; flex: 1">
            <h3 style="margin: 0 0 8px">${BB.esc(item.subject)}</h3>
            <div class="small muted">发件人：${BB.esc(item.from.name || item.from.address || '未知')}${
              item.from.name && item.from.address ? ` &lt;${BB.esc(item.from.address)}&gt;` : ''
            }</div>
            <div class="small muted">收件人：${BB.esc(item.to || '—')} · ${BB.datetime(item.received_at)} · ${mailSizeLabel(item.size)}</div>
            ${attachments ? `<div class="small muted">附件：${attachments}</div>` : ''}
          </div>
          <div style="display: flex; gap: 6px; flex: none; flex-wrap: wrap">
            <button class="btn btn-ghost btn-sm" data-mail-toggle="${item.id}" data-mail-read="${item.is_read ? 1 : 0}">
              ${item.is_read ? '标为未读' : '标为已读'}
            </button>
            <button class="btn btn-ghost btn-sm" data-mail-delete="${item.id}">删除</button>
            <button class="btn btn-ghost btn-sm" data-mail-close="1">关闭</button>
          </div>
        </div>
        <div style="margin-top: 12px">${body}</div>
      </section>`;
  }

  async function toggleMailRead(id, read) {
    try {
      await BB.api(`/api/admin/mail/messages/${id}`, { method: 'PATCH', body: { read } });
      if (mailDetail && mailDetail.id === id) mailDetail.is_read = read;
      renderMailDetail();
      await reloadMail();
    } catch (error) {
      BB.toast(error.message, 'error');
    }
  }

  async function deleteMail(id) {
    try {
      await BB.api(`/api/admin/mail/messages/${id}`, { method: 'DELETE' });
      BB.toast('已删除', 'ok');
      if (mailDetail && mailDetail.id === id) {
        mailDetail = null;
        renderMailDetail();
      }
      await reloadMail();
    } catch (error) {
      BB.toast(error.message, 'error');
    }
  }

  // ---------------- 内容翻译审核 ----------------

  /** 详情正文预览：沙箱 iframe，用户提交的 HTML 不可能带脚本跑起来 */
  function translationPreview(html) {
    if (!html) return '';
    return `<iframe class="translation-preview" sandbox="" srcdoc="${BB.esc(html)}"></iframe>`;
  }

  function translationChip(status) {
    if (status === 'approved') return '<span class="chip chip-ok">已通过</span>';
    if (status === 'rejected') return '<span class="chip chip-danger">已驳回</span>';
    return '<span class="chip chip-warn">待审核</span>';
  }

  async function bootTranslations() {
    translationData = await BB.api(`/api/admin/content-translations?status=${translationStatus}&per_page=50`);

    host.innerHTML = `
      <section class="card admin-section">
        <h2>内容翻译审核 <span id="translationCountsChip"></span></h2>
        <p class="small muted" style="margin-bottom: 12px">
          启动器在线详情页（CurseForge / Modrinth）的「创建翻译」提交都进这个队列。
          通过后其他用户打开同一个详情页，右下角翻译条就会显示这条人工翻译；驳回时写的理由会以系统通知发给提交人。
        </p>
        <div id="translationFilters" style="display: flex; gap: 8px; margin-bottom: 12px; flex-wrap: wrap"></div>
        <div id="translationRows"></div>
      </section>`;

    renderTranslations();
  }

  function renderTranslations() {
    if (!translationData) return;
    const counts = translationData.counts || {};

    const countsChip = document.getElementById('translationCountsChip');
    countsChip.innerHTML =
      counts.pending > 0
        ? `<span class="chip chip-danger">待审核 ${counts.pending}</span>`
        : '<span class="chip chip-grey">没有待审核的翻译</span>';

    const filters = document.getElementById('translationFilters');
    filters.innerHTML = [
      ['pending', `待审核 ${counts.pending || 0}`],
      ['approved', `已通过 ${counts.approved || 0}`],
      ['rejected', `已驳回 ${counts.rejected || 0}`],
      ['all', '全部'],
    ]
      .map(
        ([value, label]) =>
          `<button class="btn btn-sm ${translationStatus === value ? 'btn-primary' : 'btn-ghost'}" data-tstatus="${value}">${label}</button>`,
      )
      .join('');
    filters.querySelectorAll('[data-tstatus]').forEach((button) => {
      button.addEventListener('click', async () => {
        translationStatus = button.dataset.tstatus;
        try {
          translationData = await BB.api(`/api/admin/content-translations?status=${translationStatus}&per_page=50`);
          renderTranslations();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });

    const rows = document.getElementById('translationRows');
    if (!translationData.translations || translationData.translations.length === 0) {
      rows.innerHTML = '<div class="empty">暂时没有翻译提交。</div>';
      return;
    }

    const sourceLabel = (item) => (item.source === 'modrinth' ? 'Modrinth' : 'CurseForge');
    rows.innerHTML = translationData.translations
      .map(
        (item) => `
      <div class="feedback-admin-row">
        <div class="feedback-admin-main">
          <div>
            ${translationChip(item.status)}
            <span class="chip chip-grey">${sourceLabel(item)}</span>
            <b>${BB.esc(item.project_name || item.project_id)}</b>
            <span class="chip chip-grey">${BB.esc(item.lang)}</span>
          </div>
          <div class="feedback-admin-meta">
            提交人：${item.user ? BB.esc(item.user.display_name || item.user.username) : '已注销用户'}
            · ${BB.datetime(item.created_at)}
            ${item.reviewed_by ? ` · 由 ${BB.esc(item.reviewed_by)} 审核` : ''}
            ${item.review_note ? ` · 备注：${BB.esc(item.review_note)}` : ''}
          </div>
          <div class="translation-compare">
            <div>
              <div class="small muted" style="margin-bottom: 4px">简介原文</div>
              <div class="small">${BB.esc(item.source_summary || '（无）')}</div>
            </div>
            <div>
              <div class="small muted" style="margin-bottom: 4px">译文简介</div>
              <div class="small">${BB.esc(item.summary || '（无）')}</div>
            </div>
          </div>
          ${
            item.source_detail_html || item.detail_html
              ? `<details class="translation-detail-toggle">
                   <summary class="small muted">详细信息正文对照</summary>
                   <div class="translation-compare">
                     <div>
                       <div class="small muted" style="margin-bottom: 4px">原文</div>
                       ${translationPreview(item.source_detail_html)}
                     </div>
                     <div>
                       <div class="small muted" style="margin-bottom: 4px">译文</div>
                       ${translationPreview(item.detail_html)}
                     </div>
                   </div>
                 </details>`
              : ''
          }
          ${item.review_note ? `<div class="feedback-reply"><b>审核备注</b>：${BB.esc(item.review_note)}</div>` : ''}
        </div>
        <div class="feedback-admin-actions">
          <input class="input" placeholder="驳回理由（以系统通知发给用户，驳回时可填）" data-tnote="${item.id}">
          <div class="btn-row">
            ${
              item.status === 'pending'
                ? `<button class="btn btn-primary btn-sm" data-translation="${item.id}" data-act="approved">通过</button>
                   <button class="btn btn-ghost btn-sm" data-translation="${item.id}" data-act="rejected">驳回</button>`
                : `<button class="btn btn-ghost btn-sm" data-translation="${item.id}" data-act="approved">改为通过</button>`
            }
          </div>
        </div>
      </div>`,
      )
      .join('');

    rows.querySelectorAll('[data-translation]').forEach((button) => {
      button.addEventListener('click', async () => {
        const id = Number(button.dataset.translation);
        const action = button.dataset.act;
        const noteInput = rows.querySelector(`[data-tnote="${id}"]`);
        if (action === 'rejected' && !confirm('确定驳回这条翻译？写的理由会发给提交人。')) return;
        try {
          await BB.api(`/api/admin/content-translations/${id}`, {
            method: 'PATCH',
            body: { status: action, review_note: noteInput ? noteInput.value.trim() : '' },
          });
          BB.toast(action === 'approved' ? '已通过，其他用户现在能看到这条翻译' : '已驳回，理由已通知提交人', 'ok');
          translationData = await BB.api(
            `/api/admin/content-translations?status=${translationStatus}&per_page=50`,
          );
          renderTranslations();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }

  // ---------------- 客服消息 ----------------

  async function bootSupport() {
    // 客服消息单独容错：老服务端没有这个接口时给出提示，不影响别的页面
    supportData = await BB.api('/api/admin/support/overview').catch(() => null);

    host.innerHTML = `
      <section class="card admin-section">
        <div class="visit-head">
          <h2>客服消息 <span id="supportUnreadChip"></span></h2>
          <span class="small muted" style="margin-left: auto">以「方块盒子官方客服」身份回复</span>
        </div>
        <p class="small muted" style="margin-bottom: 12px">
          玩家在聊天页给官方客服发来的问题，以及启动器里未登录访客发的消息，都会出现在这里；
          点开一位玩家或访客就能直接回复，回复会立刻送进 TA 的聊天窗口，不用去动别的账号。
          有新提问时，这里每几秒自动刷新一次。
        </p>
        <div class="support-shell">
          <div class="support-list" id="supportList"></div>
          <div class="support-chat">
            <div class="support-chat-head" id="supportChatHead"></div>
            <div class="support-chat-body" id="supportChatBody"></div>
            <form class="support-composer" id="supportForm">
              <textarea class="textarea" id="supportInput" maxlength="1000" rows="2"
                        placeholder="写回复…（Enter 发送，Shift+Enter 换行）"></textarea>
              <button class="btn btn-primary btn-sm" id="supportSendBtn" type="submit">发送</button>
            </form>
          </div>
        </div>
      </section>`;

    renderSupport();

    // 列表点击 / 发送框只在进入页面时绑定一次，轮询只更新内容
    document.getElementById('supportList').addEventListener('click', (event) => {
      const row = event.target.closest('[data-support-kind]');
      if (row) openSupportChat(row.dataset.supportKind, Number(row.dataset.supportId));
    });
    document.getElementById('supportForm').addEventListener('submit', (event) => {
      event.preventDefault();
      sendSupportReply();
    });
    document.getElementById('supportInput').addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        sendSupportReply();
      }
    });

    // 后台开着时每 6 秒同步一次新提问和当前会话；正打开着就算已读
    setInterval(pollSupport, 6000);
  }

  function supportConversationPreview(item) {
    const last = item.last_message;
    if (!last) return '还没有聊过';
    const text = last.kind === 'withdrawn' ? '撤回了一条消息' : last.kind === 'image' ? '[图片]' : last.body || '';
    return `${last.mine ? '客服：' : ''}${text}`;
  }

  function supportMessageHtml(msg) {
    if (msg.kind === 'withdrawn') {
      return `<div class="msg-withdrawn">${msg.mine ? '客服撤回了一条消息' : '玩家撤回了一条消息'}</div>`;
    }
    let inner;
    if (msg.kind === 'image' && msg.image) {
      const url = BB.esc(BB.media(msg.image));
      inner =
        `<a class="img-link" href="${url}" data-full="${url}" target="_blank" rel="noopener">` +
        `<img class="msg-image" src="${url}" alt="图片" loading="lazy"></a>` +
        (msg.body ? `<div class="msg-text">${BB.esc(msg.body)}</div>` : '');
    } else {
      inner = `<div class="msg-text">${BB.esc(msg.body || '')}</div>`;
    }
    const time = `<span class="msg-time">${BB.datetime(msg.created_at)}</span>`;
    return `<div class="msg-row ${msg.mine ? 'mine' : 'theirs'}">
      ${msg.mine ? '' : BB.avatar(supportPeer, 'avatar-xs')}
      <div class="msg-body"><div class="msg-bubble">${inner}</div>${time}</div>
    </div>`;
  }

  /** 客服工作台合并后的会话列表：玩家 + 未登录访客，按最后一条消息倒序 */
  function supportRows() {
    const rows = [];
    for (const item of supportData?.conversations || [])
      rows.push({ kind: 'user', id: item.user.id, item });
    for (const item of supportData?.guests || [])
      rows.push({ kind: 'guest', id: item.guest.id, item });
    rows.sort(
      (a, b) =>
        Number(b.item.last_message?.created_at || 0) - Number(a.item.last_message?.created_at || 0),
    );
    return rows;
  }

  /** 当前打开的是不是这一行 */
  function supportActive(kind, id) {
    return supportKind === kind && supportPeer && supportPeer.id === id;
  }

  /** 只重画会话列表 / 聊天区；输入框与事件监听不重建 */
  function renderSupport() {
    const list = document.getElementById('supportList');
    const head = document.getElementById('supportChatHead');
    const body = document.getElementById('supportChatBody');
    const chip = document.getElementById('supportUnreadChip');
    if (!list || !head || !body || !chip) return;

    if (!supportData) {
      chip.innerHTML = '<span class="chip chip-danger">客服接口未响应</span>';
      list.innerHTML = '<div class="empty">客服接口没有响应，刷新页面再试试。</div>';
      head.innerHTML = '<div class="support-head-empty">选择左侧的玩家或访客，查看提问并回复</div>';
      body.innerHTML = '<div class="empty">玩家和访客的消息会出现在这里</div>';
      return;
    }

    chip.innerHTML =
      supportData.unread_total > 0
        ? `<span class="chip chip-danger">待回复 ${supportData.unread_total}</span>`
        : '<span class="chip chip-grey">没有待回复的消息</span>';

    const rows = supportRows();
    list.innerHTML = rows.length
      ? rows
          .map(({ kind, id, item }) => {
            const profile = kind === 'guest' ? item.guest : item.user;
            const name = profile.display_name || profile.username || `#${id}`;
            return `<div class="support-row${supportActive(kind, id) ? ' active' : ''}"
                         data-support-kind="${kind}" data-support-id="${id}">
              ${BB.avatar(profile, 'avatar-sm')}
              <div class="support-row-main">
                <div class="support-row-top">
                  <span class="fr-name">${BB.esc(name)}</span>
                  ${kind === 'guest' ? '<span class="chip chip-grey">免登录</span>' : ''}
                  ${item.unread ? `<span class="fr-badge">${item.unread > 99 ? '99+' : item.unread}</span>` : ''}
                  <span class="fr-time">${item.last_message ? BB.time(item.last_message.created_at) : ''}</span>
                </div>
                <div class="fr-preview">${BB.esc(supportConversationPreview(item))}</div>
              </div>
            </div>`;
          })
          .join('')
      : '<div class="empty">还没有玩家或访客提问。玩家在聊天页、未登录访客在启动器里给官方客服发消息后会显示在这里。</div>';

    if (!supportPeer) {
      head.innerHTML = '<div class="support-head-empty">选择左侧的玩家或访客，查看提问并回复</div>';
      body.innerHTML = '<div class="empty">玩家和访客的消息会出现在这里</div>';
      return;
    }

    const name = supportPeer.display_name || supportPeer.username || `#${supportPeer.id}`;
    const status = supportPeer.online
      ? '在线'
      : supportPeer.last_seen_at
        ? `最近活跃 ${BB.time(supportPeer.last_seen_at)}`
        : '离线';
    const guestTag = supportKind === 'guest' ? '未登录访客 · ' : '';
    const profileLink =
      supportKind === 'guest'
        ? ''
        : ` · <a href="/user.html?id=${supportPeer.id}" target="_blank" rel="noopener">查看主页</a>`;
    head.innerHTML = `
      ${BB.avatar(supportPeer, 'avatar-sm')}
      <div class="support-head-text">
        <div class="chat-head-name">${BB.esc(name)}</div>
        <div class="chat-head-status">${guestTag}${status}${profileLink}</div>
      </div>`;
    body.innerHTML = supportMessages.length
      ? `${supportHasMore ? '<div class="small muted" style="text-align:center">只显示最近 60 条消息</div>' : ''}${supportMessages
          .map(supportMessageHtml)
          .join('')}`
      : `<div class="empty">${supportKind === 'guest' ? '这位访客' : '这位玩家'}还没有发过消息</div>`;
  }

  function scrollSupportBottom() {
    const body = document.getElementById('supportChatBody');
    if (body) body.scrollTop = body.scrollHeight;
  }

  async function openSupportChat(kind, id) {
    if (!kind || !id) return;
    const entry = supportRows().find((row) => row.kind === kind && row.id === id);
    const item = entry?.item;
    const sameTarget = supportKind === kind && supportPeer && supportPeer.id === id;
    supportKind = kind;
    supportPeer = item
      ? { ...(kind === 'guest' ? item.guest : item.user) }
      : sameTarget
        ? supportPeer
        : {
            id,
            username: kind === 'guest' ? `guest_${id}` : '',
            display_name: `${kind === 'guest' ? '未登录访客' : '玩家'} #${id}`,
            avatar: '',
            last_seen_at: 0,
            online: false,
          };
    supportMessages = [];
    supportHasMore = false;
    renderSupport();
    const body = document.getElementById('supportChatBody');
    if (body) body.innerHTML = '<div class="empty">正在加载消息…</div>';

    try {
      const data =
        kind === 'guest'
          ? await BB.api(`/api/admin/support/guests/${id}`)
          : await BB.api(`/api/admin/support/conversations/${id}`);
      supportPeer = { ...supportPeer, ...(kind === 'guest' ? data.guest : data.user) };
      supportMessages = data.messages || [];
      supportHasMore = !!data.has_more;
      // 本地把这位玩家 / 访客的未读清掉，不用等下一轮轮询
      if (item) {
        supportData.unread_total = Math.max(0, Number(supportData.unread_total || 0) - Number(item.unread || 0));
        item.unread = 0;
      }
      renderSupport();
      scrollSupportBottom();
      document.getElementById('supportInput')?.focus();
    } catch (error) {
      const host = document.getElementById('supportChatBody');
      if (host) host.innerHTML = `<div class="empty">${BB.esc(error.message || '加载失败')}</div>`;
    }
  }

  async function sendSupportReply() {
    const input = document.getElementById('supportInput');
    const button = document.getElementById('supportSendBtn');
    if (!input || !button || !supportPeer || supportSending) return;
    const content = input.value.trim();
    if (!content) return;

    supportSending = true;
    button.disabled = true;
    try {
      const endpoint =
        supportKind === 'guest'
          ? `/api/admin/support/guests/${supportPeer.id}`
          : `/api/admin/support/conversations/${supportPeer.id}`;
      const data = await BB.api(endpoint, {
        method: 'POST',
        body: { body: content },
      });
      input.value = '';
      supportMessages.push(data.message);
      renderSupport();
      scrollSupportBottom();
      input.focus();
      // 会话列表里的「最后一条」和排序跟着更新；刷新失败也不影响已发出的回复
      try {
        supportData = await BB.api('/api/admin/support/overview');
        renderSupport();
        scrollSupportBottom();
      } catch {
        /* ignore */
      }
    } catch (error) {
      BB.toast(error.message || '发送失败，稍后再试', 'error');
    } finally {
      supportSending = false;
      button.disabled = false;
    }
  }

  async function pollSupport() {
    if (document.hidden || !document.getElementById('supportList')) return;
    try {
      supportData = await BB.api('/api/admin/support/overview');
      if (supportPeer) {
        const kind = supportKind;
        const data =
          kind === 'guest'
            ? await BB.api(`/api/admin/support/guests/${supportPeer.id}?limit=60`)
            : await BB.api(`/api/admin/support/conversations/${supportPeer.id}?limit=60`);
        supportPeer = { ...supportPeer, ...(kind === 'guest' ? data.guest : data.user) };
        supportMessages = data.messages || [];
        supportHasMore = !!data.has_more;
        const row = supportRows().find((entry) => entry.kind === kind && entry.id === supportPeer.id);
        if (row) row.item.unread = 0;
      }
      renderSupport();
      const body = document.getElementById('supportChatBody');
      if (body && body.scrollHeight - body.scrollTop - body.clientHeight < 80) scrollSupportBottom();
    } catch {
      /* 网络抖动忽略，等下一轮 */
    }
  }

  // ---------------- 用户管理 ----------------

  async function bootUsers() {
    host.innerHTML = `
      <section class="card admin-section">
        <h2>用户管理</h2>
        <div style="display: flex; gap: 8px; margin-bottom: 12px">
          <input class="input" id="userSearch" placeholder="搜用户名或昵称" style="max-width: 260px" value="${BB.esc(userQuery)}">
          <button class="btn btn-ghost btn-sm" id="userSearchBtn">搜索</button>
        </div>
        <table class="table">
          <thead><tr><th>用户</th><th>角色</th><th>状态</th><th>主题 / 回复</th><th>注册时间</th><th>操作</th></tr></thead>
          <tbody id="userRows"></tbody>
        </table>
      </section>`;

    await renderUsers();

    document.getElementById('userSearchBtn').addEventListener('click', () => {
      userQuery = document.getElementById('userSearch').value.trim();
      renderUsers();
    });
    document.getElementById('userSearch').addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        userQuery = event.target.value.trim();
        renderUsers();
      }
    });
  }

  /** 已禁言的用户打开弹窗时，默认选中和剩余时间最接近的一档 */
  function guessHours(user) {
    if (user.status !== 'muted') return 24;
    if (!user.muted_until) return 0;
    const left = (Number(user.muted_until) * 1000 - Date.now()) / 3600000;
    let best = 24;
    MUTE_HOURS.forEach(([hours]) => {
      if (hours === 0) return;
      if (Math.abs(hours - left) < Math.abs(best - left)) best = hours;
    });
    return best;
  }

  /** 回复用户弹窗：内容以系统通知送达对方的账号通知列表（启动器账号页 / 网页通知页） */
  function openNotifyDialog(user, { title = '来自管理团队的消息', context = '' } = {}) {
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" aria-label="回复 ${BB.esc(user.username)}">
        <h3>回复 @${BB.esc(user.display_name || user.username)}</h3>
        <p class="muted small">${context ? `${BB.esc(context)}<br>` : ''}内容将以系统通知发送到对方的账号通知列表。</p>
        <div class="field">
          <label>内容</label>
          <textarea class="textarea" id="notifyBody" maxlength="500"
                    placeholder="写清楚处理结果或想说明的内容（最多 500 字）"></textarea>
        </div>
        <div class="modal-error" id="notifyError"></div>
        <div class="modal-actions">
          <button class="btn btn-ghost btn-sm" data-act="cancel">取消</button>
          <button class="btn btn-primary btn-sm" data-act="ok">发送</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    document.body.classList.add('modal-open');

    const errorHost = mask.querySelector('#notifyError');
    const close = () => {
      mask.remove();
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };

    const submit = async (button) => {
      const body = mask.querySelector('#notifyBody').value.trim();
      if (!body) {
        errorHost.textContent = '先写点内容再发送';
        return;
      }
      button.disabled = true;
      errorHost.textContent = '';
      try {
        await BB.api(`/api/admin/users/${user.id}/notify`, { method: 'POST', body: { title, body } });
        close();
        BB.toast('已发送，对方会在通知里看到', 'ok');
      } catch (error) {
        button.disabled = false;
        errorHost.textContent = error.message || '发送失败，稍后再试';
      }
    };

    mask.addEventListener('click', (event) => {
      if (event.target === mask) {
        close();
        return;
      }
      const button = event.target.closest('[data-act]');
      if (!button) return;
      if (button.dataset.act === 'cancel') close();
      if (button.dataset.act === 'ok') submit(button);
    });
    document.addEventListener('keydown', onKey);
    mask.querySelector('#notifyBody').focus();
  }

  /** 禁言弹窗：禁止内容 + 理由 + 时间都在这里设，行里只留一颗「禁言」按钮 */
  function openMuteDialog(user) {
    const isMuted = user.status === 'muted';
    const isBanned = user.status === 'banned';
    const scope = BB.muteScopeList(user.mute_scope);
    const hours = guessHours(user);

    const nowText = isMuted
      ? `当前已禁言：禁止${BB.muteScopeLabel(user.mute_scope)} · ${BB.muteUntilText(user.muted_until)}${
          user.mute_reason ? ` · 理由：${BB.esc(user.mute_reason)}` : ''
        }`
      : isBanned
        ? '当前已被封禁。确认禁言后会改为禁言状态，账号可以重新登录。'
        : '禁言后，下面勾选的操作会立刻不能使用，到时间自动恢复。';

    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `
      <div class="modal-card" role="dialog" aria-modal="true" aria-label="禁言 ${BB.esc(user.username)}">
        <h3>禁言 @${BB.esc(user.username)}</h3>
        <p class="muted small">${nowText}</p>
        <div class="field">
          <label>禁止内容</label>
          <div class="check-row">
            ${BB.MUTE_SCOPES.map(
              ([key, label]) =>
                `<label><input type="checkbox" value="${key}"${scope.includes(key) ? ' checked' : ''}>${label}</label>`,
            ).join('')}
          </div>
          <div class="input-hint">至少选一项；三项全选等于禁止全部发言。</div>
        </div>
        <div class="field">
          <label>理由</label>
          <input class="input" id="muteReason" maxlength="100" placeholder="例如：连续发广告，提醒后仍在刷屏"
                 value="${BB.esc(user.mute_reason || '')}">
          <div class="input-hint">理由会显示给被禁言的人，写清楚一点能减少误会。</div>
        </div>
        <div class="field">
          <label>时间</label>
          <select class="select" id="muteHours">
            ${MUTE_HOURS.map(
              ([value, label]) => `<option value="${value}"${value === hours ? ' selected' : ''}>${label}</option>`,
            ).join('')}
          </select>
        </div>
        <div class="modal-error" id="muteError"></div>
        <div class="modal-actions">
          ${isMuted || isBanned ? `<button class="btn btn-ghost btn-sm" data-act="clear">${isBanned ? '解除封禁' : '解除禁言'}</button>` : ''}
          <button class="btn btn-ghost btn-sm" data-act="cancel">取消</button>
          <button class="btn btn-primary btn-sm" data-act="ok">${isMuted ? '更新禁言' : '确认禁言'}</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    document.body.classList.add('modal-open');

    const errorHost = mask.querySelector('#muteError');
    const checkboxes = [...mask.querySelectorAll('.check-row input')];
    const close = () => {
      mask.remove();
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };

    const fail = (message) => {
      errorHost.textContent = message;
    };

    const submit = async (button) => {
      const picked = checkboxes.filter((box) => box.checked).map((box) => box.value);
      if (!picked.length) {
        fail('至少要选一项禁止内容');
        return;
      }
      button.disabled = true;
      fail('');
      try {
        await BB.api(`/api/admin/users/${user.id}`, {
          method: 'PATCH',
          body: {
            status: 'muted',
            mute_scope: picked.join(','),
            mute_reason: mask.querySelector('#muteReason').value.trim(),
            mute_hours: Number(mask.querySelector('#muteHours').value),
          },
        });
        close();
        BB.toast(`已禁言 ${user.display_name || user.username}`, 'ok');
        renderUsers();
      } catch (error) {
        button.disabled = false;
        fail(error.message || '操作失败，稍后再试');
      }
    };

    mask.addEventListener('click', async (event) => {
      if (event.target === mask) {
        close();
        return;
      }
      const button = event.target.closest('[data-act]');
      if (!button) return;
      const act = button.dataset.act;
      if (act === 'cancel') {
        close();
        return;
      }
      if (act === 'ok') {
        submit(button);
        return;
      }
      if (act === 'clear') {
        button.disabled = true;
        try {
          await BB.api(`/api/admin/users/${user.id}`, { method: 'PATCH', body: { status: 'active' } });
          close();
          BB.toast('已恢复正常', 'ok');
          renderUsers();
        } catch (error) {
          button.disabled = false;
          fail(error.message || '操作失败，稍后再试');
        }
      }
    });

    document.addEventListener('keydown', onKey);
    const first = checkboxes.find((box) => box.checked) || checkboxes[0];
    if (first) first.focus();
  }

  /** 设为管理员前的确认弹窗：列清楚这个身份能做什么，确认后才真正生效 */
  function openGrantAdminDialog(user) {
    const name = user.display_name || user.username;
    const mask = document.createElement('div');
    mask.className = 'modal-mask';
    mask.innerHTML = `
      <div class="modal-card modal-wide" role="dialog" aria-modal="true" aria-label="设为管理员">
        <h3>把 ${BB.esc(name)} 设为管理员？</h3>
        <p class="muted small">设为管理员后，TA 马上就能在管理后台做这些事：</p>
        <ul class="power-list">
          ${ADMIN_POWERS.map(
            ([label, text]) => `<li><b>${label}</b><span>${text}</span></li>`,
          ).join('')}
        </ul>
        <p class="power-note">管理员权限覆盖整个论坛，几乎什么都能改；只授予完全信任的人，设错了也可以随时在这里取消。</p>
        <div class="modal-error"></div>
        <div class="modal-actions">
          <button class="btn btn-ghost btn-sm" data-act="cancel">取消</button>
          <button class="btn btn-primary btn-sm" data-act="ok">确认设为管理员</button>
        </div>
      </div>`;
    document.body.appendChild(mask);
    document.body.classList.add('modal-open');

    const errorHost = mask.querySelector('.modal-error');
    const close = () => {
      mask.remove();
      document.body.classList.remove('modal-open');
      document.removeEventListener('keydown', onKey);
    };
    const onKey = (event) => {
      if (event.key === 'Escape') close();
    };

    mask.addEventListener('click', async (event) => {
      if (event.target === mask) {
        close();
        return;
      }
      const button = event.target.closest('[data-act]');
      if (!button) return;
      if (button.dataset.act === 'cancel') {
        close();
        return;
      }
      if (button.dataset.act !== 'ok') return;
      button.disabled = true;
      errorHost.textContent = '';
      try {
        await BB.api(`/api/admin/users/${user.id}`, { method: 'PATCH', body: { role: 'admin' } });
        close();
        BB.toast(`已把 ${name} 设为管理员`, 'ok');
        renderUsers();
      } catch (error) {
        button.disabled = false;
        errorHost.textContent = error.message || '操作失败，稍后再试';
      }
    });

    document.addEventListener('keydown', onKey);
    mask.querySelector('[data-act="ok"]').focus();
  }

  async function renderUsers() {
    const body = document.getElementById('userRows');
    const data = await BB.api(`/api/admin/users?q=${encodeURIComponent(userQuery)}&per_page=50`);
    adminUsers = data.users;
    body.innerHTML = data.users
      .map((user) => {
        const muteTitle = user.status === 'muted'
          ? ` title="禁止${BB.esc(BB.muteScopeLabel(user.mute_scope))} · ${BB.muteUntilText(user.muted_until)}${
              user.mute_reason ? ` · 理由：${BB.esc(user.mute_reason)}` : ''
            }${user.mute_by ? ` · 由 ${BB.esc(user.mute_by)} 操作` : ''}"`
          : '';
        const statusLabel =
          user.status === 'banned'
            ? '<span class="chip chip-danger">封禁</span>'
            : user.status === 'muted'
              ? `<span class="chip chip-warn"${muteTitle}>禁言</span>
                 <div class="small muted">禁止${BB.esc(BB.muteScopeLabel(user.mute_scope))} · ${BB.muteUntilText(user.muted_until)}</div>`
              : '<span class="chip chip-grey">正常</span>';
        const roleLabel =
          user.role === 'admin'
            ? '<span class="chip">管理员</span>'
            : user.role === 'moderator'
              ? '<span class="chip">次级管理员</span>'
              : '<span class="chip chip-grey">成员</span>';
        // 不能改自己的管理权限，自己的行就不给这些按钮
        const selfRow = BB.state.me && BB.state.me.id === user.id;
        // 旧版本设过的次级管理员按管理员处理：只保留「取消」这条路，不再新增
        const isManager = user.role === 'admin' || user.role === 'moderator';
        const roleButtons = BB.isHeadAdmin() && !selfRow
          ? `<button class="btn btn-ghost btn-sm" data-user="${user.id}" data-act="role">${
              isManager ? '取消管理员' : '设为管理员'
            }</button>`
          : '';
        const muteButton = selfRow
          ? ''
          : `<button class="btn ${user.status === 'muted' ? 'btn-primary' : 'btn-ghost'} btn-sm" data-user="${user.id}" data-act="mute">禁言</button>`;
        const notifyButton = selfRow
          ? ''
          : `<button class="btn btn-ghost btn-sm" data-user="${user.id}" data-act="notify">发消息</button>`;
        // 重置为默认密码：不能对自己用；次级管理员不能重置管理账号的密码
        const resetButton = selfRow || (!BB.isHeadAdmin() && isManager)
          ? ''
          : `<button class="btn btn-ghost btn-sm" data-user="${user.id}" data-act="reset-password">重置密码</button>`;
        // 注销账号：同样不能对自己用；次级管理员不能注销管理账号
        const closeButton = selfRow || (!BB.isHeadAdmin() && isManager)
          ? ''
          : `<button class="btn btn-danger btn-sm" data-user="${user.id}" data-act="close-account">注销账号</button>`;
        return `
        <tr>
          <td>
            <a href="/user.html?id=${user.id}" style="display: flex; align-items: center; gap: 8px">
              ${BB.avatar(user, 'avatar-sm')}
              <span>${BB.esc(user.display_name || user.username)}<br><span class="small muted">@${BB.esc(user.username)}</span></span>
            </a>
          </td>
          <td>${roleLabel}</td>
          <td>${statusLabel}</td>
          <td class="small">${BB.num(user.thread_count)} / ${BB.num(user.post_count)}</td>
          <td class="small">${BB.datetime(user.created_at).slice(0, 10)}</td>
          <td class="row-actions">${
            roleButtons || muteButton || notifyButton || resetButton || closeButton
              ? `${roleButtons}${muteButton}${notifyButton}${resetButton}${closeButton}`
              : '<span class="muted small">—</span>'
          }</td>
        </tr>`;
      })
      .join('');

    body.querySelectorAll('[data-user]').forEach((button) => {
      button.addEventListener('click', async () => {
        const userId = Number(button.dataset.user);
        const target = adminUsers.find((u) => u.id === userId);
        if (button.dataset.act === 'mute') {
          openMuteDialog(target || { id: userId, username: '', status: 'active' });
          return;
        }
        if (button.dataset.act === 'notify') {
          openNotifyDialog(target || { id: userId, username: '' });
          return;
        }
        if (button.dataset.act === 'reset-password') {
          const who = (target && (target.display_name || target.username)) || '该用户';
          if (
            !confirm(
              `把 ${who} 的密码重置为默认密码 123456？\n\n重置后 TA 会被退出登录，需要用 123456 重新登录，并尽快到个人中心修改密码。`,
            )
          )
            return;
          try {
            await BB.api(`/api/admin/users/${userId}/reset-password`, { method: 'POST' });
            BB.toast(`已把 ${who} 的密码重置为 123456`, 'ok');
          } catch (error) {
            BB.toast(error.message, 'error');
          }
          return;
        }
        if (button.dataset.act === 'close-account') {
          const who = (target && (target.display_name || target.username)) || '该用户';
          if (
            !confirm(
              `注销 ${who} 的账号？\n\n注销后该账号无法再登录，TA 发过的主题、回复、评论和私信会一并删除，` +
                `相关记录会显示为「已注销用户」，操作不可恢复。`,
            )
          )
            return;
          try {
            await BB.api(`/api/admin/users/${userId}`, { method: 'DELETE' });
            BB.toast(`已注销 ${who} 的账号`, 'ok');
            renderUsers();
          } catch (error) {
            BB.toast(error.message, 'error');
          }
          return;
        }
        if (!target) return;
        // 升管理员：先弹窗把权限一条条摊开，确认后才动手
        if (target.role !== 'admin' && target.role !== 'moderator') {
          openGrantAdminDialog(target);
          return;
        }
        if (!confirm(`取消 ${target.display_name || target.username} 的管理员权限？取消后 TA 将无法再进入管理后台。`)) return;
        try {
          await BB.api(`/api/admin/users/${userId}`, { method: 'PATCH', body: { role: 'user' } });
          BB.toast('已取消管理员权限', 'ok');
          renderUsers();
        } catch (error) {
          BB.toast(error.message, 'error');
        }
      });
    });
  }
});
