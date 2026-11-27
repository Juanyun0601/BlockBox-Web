/* 余额页 —— 余额、充值档位（进结算页选支付方式）、最近账单 */
BB.boot(async () => {
  if (!BB.state.me) {
    location.replace(BB.loginLink('/wallet.html'));
    return;
  }

  const balanceEl = document.getElementById('walletBalance');
  const memberEl = document.getElementById('walletMember');
  const gridEl = document.getElementById('walletGrid');
  const recentEl = document.getElementById('walletRecent');
  const hintEl = document.getElementById('walletHint');
  const customInput = document.getElementById('walletCustom');
  const customGo = document.getElementById('walletCustomGo');

  /** 自定义充值：校验范围后带金额进结算页 */
  function goCustom() {
    const value = Number(customInput && customInput.value);
    if (!Number.isFinite(value) || value < 0.1 || value > 20000) {
      BB.toast('金额要在 ¥0.10 ~ ¥20000 之间', 'error');
      return;
    }
    location.href = `/checkout.html?topup=${encodeURIComponent(value.toFixed(2))}`;
  }
  if (customGo) customGo.addEventListener('click', goCustom);
  if (customInput) {
    customInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') goCustom();
    });
  }

  const KIND_ICON = { recharge: '＋', purchase: '－', creator_pool: '🎁', admin: '·' };

  function renderRecent(items) {
    if (!items || items.length === 0) {
      recentEl.innerHTML = '<div class="empty">还没有账单记录，先充一笔试试。</div>';
      return;
    }
    recentEl.innerHTML = `<div class="wallet-rows">${items
      .map((item) => {
        const positive = item.amount_cents > 0;
        return `<div class="wallet-row">
          <span class="wallet-row-icon">${KIND_ICON[item.kind] || '·'}</span>
          <div class="wallet-row-main">
            <b>${BB.esc(item.note || item.kind_label || '')}</b>
            <span>${new Date(item.created_at * 1000).toLocaleString('zh-CN', { hour12: false })}</span>
          </div>
          <b class="wallet-row-amount${positive ? ' is-plus' : ''}">${positive ? '+' : '-'}¥${BB.esc(Math.abs(Number(item.amount)).toFixed(2))}</b>
        </div>`;
      })
      .join('')}</div>`;
  }

  async function load() {
    try {
      const data = await BB.api('/api/wallet');
      balanceEl.textContent = data.balance;
      if (memberEl) {
        const member = data.member || {};
        memberEl.textContent = member.active
          ? `当前身份：${member.name}${member.permanent ? '（永久）' : `（${new Date(member.until * 1000).toLocaleDateString('zh-CN')} 到期）`}`
          : '还不是会员，余额可以直接用来开会员';
      }
      if (hintEl) hintEl.textContent = data.enabled ? '支持微信 / 支付宝' : '充值通道还没开通';

      gridEl.innerHTML = (data.packages || [])
        .map(
          (item) => `<a class="wallet-card" href="/checkout.html?item=${encodeURIComponent(item.id)}">
            <span class="wallet-card-amount">¥${BB.esc(item.amount)}</span>
            <span class="wallet-card-note">充值到余额</span>
          </a>`,
        )
        .join('');

      // 余额页只带最近 10 条，账单页有完整列表和分页
      const txns = await BB.api('/api/wallet/transactions?limit=6');
      renderRecent((txns.items || []).map((item) => ({ ...item, kind_label: item.kind_label })));
    } catch (error) {
      gridEl.innerHTML = `<div class="empty">${BB.esc(error.message || '余额加载失败')}</div>`;
    }
  }

  await load();
});
