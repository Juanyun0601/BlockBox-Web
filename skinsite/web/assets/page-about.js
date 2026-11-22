BB.boot(async (data) => {
  const site = data.site || BB.state.site || {};
  const address = `${location.origin}/api/yggdrasil`;
  document.getElementById('yggAddress').textContent = address;
  document.getElementById('yggFull').textContent = address;
  document.getElementById('aboutVersion').textContent = `v${site.version || '0.1.0'}`;

  if (site.forum) {
    document.getElementById('forumLink').href = site.forum;
    document.getElementById('feedbackLink').href = `${site.forum}/feedback.html`;
  }
  if (site.website) document.getElementById('siteLink').href = site.website;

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
});
