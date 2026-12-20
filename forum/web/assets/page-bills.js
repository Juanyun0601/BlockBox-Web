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
  const orderHintEl = document.getElementById('billsOrderHint');
  const returnOrderNo = new URLSearchParams(location.search).get('order') || '';
  let returnOrderPaid = false;

  const KIND_LABEL = { recharge: '充值', purchase: '消费', creator_pool: '创作分成', admin: '调整' };
  const KIND_ICON = { recharge: '＋', purchase: '－', creator_pool: '🎁', admin: '·' };

  // 订单记录：站内信里的「订单详情」点开就落到这一块
  const ORDER_ICON = { points: '🧊', member: '👑', member_upgrade: '👑', balance: '💰' };
  const ORDER_STATUS = { paid: '已支付', pending: '待支付', closed: '已关闭' };

  let page = 1;
  let total = 0;
  const limit = 20;

  function renderOrders(items) {
    const host = document.getElementById('billsOrders');
    if (!host) return;
    if (!items || items.length === 0) {
      host.innerHTML = '<div class="empty">还没有订单。买方块、开通会员或充值余额后，会在这里留下记录。</div>';
      if (orderHintEl) orderHintEl.textContent = '';
      return;
    }
    const hit = returnOrderNo ? items.find((item) => item.out_trade_no === returnOrderNo) : null;
    host.innerHTML = `<div class="bills-rows">${items
      .map((item) => {
        const paid = item.status === 'paid';
        const when = paid ? item.paid_at || item.created_at : item.created_at;
        return `<div class="bills-row${item.out_trade_no === returnOrderNo ? ' is-current' : ''}">
          <span class="bills-row-icon">${ORDER_ICON[item.product_kind] || '🧊'}</span>
          <div class="bills-row-main">
            <b>${BB.esc(item.package_name || item.product_kind)}</b>
            <span>${new Date(when * 1000).toLocaleString('zh-CN', { hour12: false })} · 订单 ${BB.esc(item.out_trade_no)}</span>
          </div>
          <span class="bills-row-kind">${ORDER_STATUS[item.status] || item.status}</span>
          <b class="bills-row-amount">¥${BB.esc(Number(item.price || 0).toFixed(2))}</b>
        </div>`;
      })
      .join('')}</div>`;
    if (orderHintEl) {
      orderHintEl.textContent =
        hit && hit.status === 'paid'
          ? `本次支付已完成 · 最近 ${items.length} 笔`
          : hit && hit.status === 'pending'
            ? `正在确认支付结果… · 最近 ${items.length} 笔`
            : `最近 ${items.length} 笔`;
    }
  }

  /** 从支付页回来时确认这笔订单，付完了就把它滚到眼前 */
  async function confirmReturnedOrder() {
    if (!returnOrderNo) return;
    const orderHint = document.getElementById('billsOrderHint');
    const revealCurrent = () => {
      const current = document.querySelector('#billsOrders .bills-row.is-current');
      if (current) current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    };
    if (returnOrderPaid) {
      revealCurrent();
      return;
    }
    let tries = 0;
    const poll = async () => {
      tries += 1;
      try {
        const data = await BB.api(`/api/points/shop/order/${encodeURIComponent(returnOrderNo)}`);
        if (data.points !== undefined) BB.setPoints(data.points);
        const order = data.order || {};
        if (order.status === 'paid') {
          await load();
          revealCurrent();
          return;
        }
        if (order.status === 'closed') {
          if (orderHint) orderHint.textContent = '这笔订单已关闭';
          return;
        }
      } catch (error) {
        // 网络抖动或回调刚到，下一轮再查
      }
      if (tries < 30) setTimeout(poll, 2000);
      else if (orderHint) orderHint.textContent = '还没收到支付结果，稍后刷新账单看看';
    };
    await poll();
  }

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
      const orders = data.orders || [];
      const hit = returnOrderNo ? orders.find((item) => item.out_trade_no === returnOrderNo) : null;
      returnOrderPaid = !!(hit && hit.status === 'paid');
      renderOrders(orders);
      if (hintEl) hintEl.textContent = `共 ${total || 0} 条`;
    } catch (error) {
      listEl.innerHTML = `<div class="empty">${BB.esc(error.message || '账单加载失败')}</div>`;
      const ordersHost = document.getElementById('billsOrders');
      if (ordersHost) ordersHost.innerHTML = '<div class="empty">订单加载失败，刷新页面试试。</div>';
    }
  }

  prevBtn.addEventListener('click', () => loadPage(page - 1));
  nextBtn.addEventListener('click', () => loadPage(page + 1));

  await load();
  if (returnOrderNo) await confirmReturnedOrder();
});
