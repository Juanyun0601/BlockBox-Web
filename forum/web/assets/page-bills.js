/* 账单页 —— 余额明细（充值 / 消费 / 创作分成）+ 创作池说明 */
BB.boot(async () => {
  if (!BB.state.me) {
    location.replace(BB.loginLink('/bills.html'));
    return;
  }

  const balanceEl = document.getElementById('billsBalance');
  const memberEl = document.getElementById('billsMember');
  const rechargeEl = document.getElementById('billsRecharge');
  const purchaseEl = document.getElementById('billsPurchase');
  const poolEl = document.getElementById('billsPool');
  const poolListEl = document.getElementById('billsPoolList');
  const poolTextEl = document.getElementById('billsPoolText');
  const listEl = document.getElementById('billsList');
  const hintEl = document.getElementById('billsHint');
  const pagerEl = document.getElementById('billsPager');
  const pageInfoEl = document.getElementById('billsPageInfo');
  const prevBtn = document.getElementById('billsPrev');
  const nextBtn = document.getElementById('billsNext');

  const KIND_LABEL = { recharge: '充值', purchase: '消费', creator_pool: '创作分成', admin: '调整' };
  const KIND_ICON = { recharge: '＋', purchase: '－', creator_pool: '🎁', admin: '·' };

  let page = 1;
  let total = 0;
  const limit = 20;

  function renderTransactions(items) {
    if (!items || items.length === 0) {
      listEl.innerHTML = '<div class="empty">还没有余额记录。充值、买会员、收到创作分成都会出现在这里。</div>';
      pagerEl.hidden = true;
      return;
    }
    listEl.innerHTML = `<div class="bills-rows">${items
      .map((item) => {
        const positive = item.amount_cents > 0;
        return `<div class="bills-row">
          <span class="bills-row-icon">${KIND_ICON[item.kind] || '·'}</span>
          <div class="bills-row-main">
            <b>${BB.esc(item.note || KIND_LABEL[item.kind] || '')}</b>
            <span>${new Date(item.created_at * 1000).toLocaleString('zh-CN', { hour12: false })}</span>
          </div>
          <span class="bills-row-kind">${BB.esc(item.kind_label || KIND_LABEL[item.kind] || item.kind)}</span>
          <b class="bills-row-amount${positive ? ' is-plus' : ''}">${positive ? '+' : '-'}¥${BB.esc(Math.abs(Number(item.amount)).toFixed(2))}</b>
        </div>`;
      })
      .join('')}</div>`;

    const pages = Math.max(1, Math.ceil(total / limit));
    pagerEl.hidden = pages <= 1;
    pageInfoEl.textContent = `第 ${page} / ${pages} 页 · 共 ${total} 条`;
    prevBtn.disabled = page <= 1;
    nextBtn.disabled = page >= pages;
  }

  async function loadPage(target) {
    page = Math.max(1, target || 1);
    const data = await BB.api(`/api/wallet/transactions?limit=${limit}&page=${page}`);
    total = data.total || 0;
    renderTransactions(data.items || []);
  }

  async function load() {
    try {
      const data = await BB.api('/api/bills');
      balanceEl.textContent = data.balance;
      if (memberEl) {
        memberEl.textContent = data.member && data.member.active
          ? `当前身份：${data.member.name}`
          : '还不是会员';
      }
      rechargeEl.textContent = `¥${data.total_recharge}`;
      purchaseEl.textContent = `¥${data.total_purchase}`;
      poolEl.textContent = `¥${data.total_pool}`;

      if (data.pool) {
        if (poolTextEl) {
          const last = data.pool.last;
          poolTextEl.textContent = last
            ? `会员收入的三分之一进入创作者流量池，按作品比例分给所有创作者。最近一次（${last.day}）池子共 ¥${(
                last.pool_cents / 100
              ).toFixed(2)}，${last.creators} 位作者、${last.works} 份作品参与。`
            : '会员收入的三分之一会进入创作者流量池，按作品比例分给所有创作者；有了第一笔会员收入后，次日开始每天结算。';
        }
        const income = data.pool_income || [];
        poolListEl.innerHTML = income.length
          ? `<div class="bills-rows">${income
              .map(
                (item) => `<div class="bills-row">
                  <span class="bills-row-icon">🎁</span>
                  <div class="bills-row-main"><b>${BB.esc(item.note)}</b>
                    <span>${new Date(item.created_at * 1000).toLocaleDateString('zh-CN')}</span></div>
                  <b class="bills-row-amount is-plus">+¥${BB.esc(item.amount)}</b>
                </div>`,
              )
              .join('')}</div>`
          : '<div class="empty">还没收到创作分成。发布插件、投影或教程作品后，会员收入的池子会按作品比例分给你。</div>';
      }

      await loadPage(1);
      if (hintEl) hintEl.textContent = `共 ${data.transactions.length ? '' : ''}${total || 0} 条`;
    } catch (error) {
      listEl.innerHTML = `<div class="empty">${BB.esc(error.message || '账单加载失败')}</div>`;
    }
  }

  prevBtn.addEventListener('click', () => loadPage(page - 1));
  nextBtn.addEventListener('click', () => loadPage(page + 1));

  await load();
});
