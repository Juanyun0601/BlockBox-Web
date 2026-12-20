/* 结算页 —— 显示商品和支付方式（微信 / 支付宝 / 余额），选定后本页出二维码或直接扣余额 */
BB.boot(async () => {
  if (!BB.state.me) {
    location.replace(BB.loginLink(location.pathname + location.search));
    return;
  }

  const params = new URLSearchParams(location.search);
  const itemId = params.get('item') || '';
  const topupAmount = params.get('topup') || '';
  const isUpgrade = params.get('upgrade') === '1';

  const itemEl = document.getElementById('checkoutItem');
  const methodsEl = document.getElementById('checkoutMethods');
  const titleEl = document.getElementById('checkoutTitle');
  const balanceBtn = document.getElementById('checkoutBalance');
  const balanceNote = document.getElementById('checkoutBalanceNote');
  const resultEl = document.getElementById('checkoutResult');
  const noteEl = document.getElementById('checkoutNote');

  // 「下一步」的扫码付款面板：二维码内容就是原本要跳转过去的支付地址
  const payEl = document.getElementById('checkoutPay');
  const payQrEl = document.getElementById('checkoutPayQr');
  const payIconEl = document.getElementById('checkoutPayIcon');
  const payTitleEl = document.getElementById('checkoutPayTitle');
  const payHeadNoteEl = document.getElementById('checkoutPayHeadNote');
  const payStatusEl = document.getElementById('checkoutPayStatus');
  const payOpenEl = document.getElementById('checkoutPayOpen');
  const payBackEl = document.getElementById('checkoutPayBack');

  // 手机上没有第二块屏幕可以扫码：选完直接跳收银台，由它唤起微信 / 支付宝
  const ua = navigator.userAgent || '';
  const isMobile =
    /Android|iPhone|iPad|iPod|Mobile|HarmonyOS|OpenHarmony|MicroMessenger|AlipayClient/i.test(ua) ||
    (navigator.maxTouchPoints > 1 && /Macintosh/i.test(ua));
  if (isMobile) {
    if (noteEl) noteEl.textContent = '选好支付方式后会跳转到微信 / 支付宝完成付款，付完自动进入账单页。';
    const wechatNote = methodsEl.querySelector('[data-channel="wechat"] .checkout-method-note');
    if (wechatNote) wechatNote.textContent = '跳转微信支付';
    const alipayNote = methodsEl.querySelector('[data-channel="alipay"] .checkout-method-note');
    if (alipayNote) alipayNote.textContent = '跳转支付宝支付';
  }

  // 支付方式图标（微信绿 / 支付宝蓝 / 余额钱包），官方配色，纯 SVG 不依赖图片
  const ICONS = {
    wechat:
      '<svg viewBox="0 0 48 48" width="28" height="28" aria-hidden="true"><rect width="48" height="48" rx="12" fill="#07C160"/><ellipse cx="19.5" cy="19" rx="10.4" ry="8.4" fill="#fff"/><path d="M10.4 24.4 8.6 29.8l5.8-2.4z" fill="#fff"/><ellipse cx="31.2" cy="28" rx="8.4" ry="6.9" fill="#fff"/><path d="M37.6 32.2 39.4 36.8l-5-2z" fill="#fff"/><circle cx="16.4" cy="18" r="1.8" fill="#07C160"/><circle cx="22.6" cy="18" r="1.8" fill="#07C160"/><circle cx="28.6" cy="27" r="1.5" fill="#07C160"/><circle cx="33.6" cy="27" r="1.5" fill="#07C160"/></svg>',
    alipay:
      '<svg viewBox="0 0 48 48" width="28" height="28" aria-hidden="true"><rect width="48" height="48" rx="12" fill="#1677FF"/><path d="M15 18.5h18M24 13.5v11" stroke="#fff" stroke-width="3.4" stroke-linecap="round" fill="none"/><path d="M15.5 24.5h17c-1.1 6.6-6.3 10.4-12.8 11.2" stroke="#fff" stroke-width="3.2" stroke-linecap="round" fill="none"/><path d="M19 29.6c3.6 2.7 8.4 4.2 13.4 4.4" stroke="#fff" stroke-width="3.2" stroke-linecap="round" fill="none"/></svg>',
    balance:
      '<svg viewBox="0 0 48 48" width="28" height="28" aria-hidden="true"><rect width="48" height="48" rx="12" fill="#3B82F6" opacity="0.14"/><rect x="9" y="15" width="30" height="20" rx="5" fill="none" stroke="#3B82F6" stroke-width="3"/><path d="M9 22h30" stroke="#3B82F6" stroke-width="3"/><circle cx="32" cy="28.5" r="2.2" fill="#3B82F6"/></svg>',
  };
  document.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = ICONS[el.dataset.icon] || '';
  });

  if (!itemId && !topupAmount) {
    itemEl.innerHTML = '<div class="empty">没有指定商品，请从「会员」「余额」或「我的方块」页重新进入。</div>';
    methodsEl.hidden = true;
    return;
  }

  const exact = (value) => Number(value || 0).toLocaleString('zh-CN');
  let product = null;
  let balance = 0;
  let busy = false;
  let payOrderNo = '';
  let payTimer = null;
  // 正在查的订单号：同时只查一笔，换了新订单也不会被旧请求串进来
  let payPollingOrder = '';
  let payPollFails = 0;

  /** 从方块包 / 会员商品里找这个 id 的价格和名称 */
  function resolveProduct(shop, plans) {
    const pkg = (shop.packages || []).find((item) => item.id === itemId);
    if (pkg) {
      return {
        id: pkg.id,
        title: `${pkg.name} ${exact(pkg.points)} 方块`,
        price: pkg.price,
        kind: 'points',
        extra: '付款后直接进账户余额（方块）',
      };
    }
    const member = (plans.products || []).find((item) => item.id === itemId);
    if (member) {
      return {
        id: member.id,
        title: member.title,
        price: member.price,
        kind: 'member',
        extra: `赠 ${exact(member.points)} 方块 + ${member.cards} 张补签卡`,
      };
    }
    return null;
  }

  function renderMethods() {
    if (!product || !balanceBtn) return;
    const canBalance = product.kind !== 'balance' && balance >= Number(product.price);
    balanceBtn.disabled = !canBalance;
    if (balanceNote) {
      balanceNote.textContent =
        product.kind === 'balance'
          ? '充值余额不能用余额付'
          : canBalance
            ? `当前余额 ¥${balance.toFixed(2)}`
            : `余额不足（¥${balance.toFixed(2)}）`;
    }
  }

  function showResult(html) {
    resultEl.hidden = false;
    resultEl.innerHTML = html;
  }

  function stopPayPolling() {
    if (payTimer) {
      clearTimeout(payTimer);
      payTimer = null;
    }
  }

  function schedulePayPoll(ms) {
    stopPayPolling();
    if (payOrderNo) payTimer = setTimeout(tickPay, ms);
  }

  /** 付完款（余额当场扣 / 扫码后轮询到已支付都走这里）：直接去账单页看这笔订单 */
  function showPaid(result, orderNo) {
    stopPayPolling();
    payOrderNo = '';
    if (payEl) payEl.hidden = true;
    if (result && result.points !== undefined) BB.setPoints(result.points);
    if (orderNo) {
      location.replace(`/bills.html?order=${encodeURIComponent(orderNo)}`);
      return;
    }
    const next =
      product.kind === 'member' ? '/member.html' : product.kind === 'balance' ? '/wallet.html' : '/points.html';
    showResult(`<b>支付成功</b>
      <p>${BB.esc(product.title)} 已到账${product.kind === 'member' ? '，会员身份已生效' : ''}
      当前余额 ¥${BB.esc(result.balance || '0.00')}。</p>
      <div class="checkout-result-actions">
        <a class="btn btn-primary" href="${next}">去看看</a>
        <a class="btn btn-ghost" href="/bills.html">账单明细</a>
      </div>`);
    if (noteEl) noteEl.hidden = true;
    methodsEl.hidden = true;
  }

  /** 轮询订单：用户在手机上扫完码，这里几秒内自动变成「支付成功」 */
  async function tickPay() {
    if (!payOrderNo || payPollingOrder === payOrderNo) return;
    const orderNo = payOrderNo;
    payPollingOrder = orderNo;
    payTimer = null;
    try {
      const data = await BB.api(`/api/points/shop/order/${encodeURIComponent(orderNo)}`);
      // 查的过程中用户点了「换一种支付方式」或重新下单，旧结果直接丢掉
      if (orderNo !== payOrderNo) return;
      const order = data.order || {};
      if (order.status === 'paid') {
        payPollFails = 0;
        showPaid(data, order.out_trade_no || orderNo);
        return;
      }
      if (order.status === 'closed') {
        if (payStatusEl) payStatusEl.textContent = '这笔订单已关闭，请换一种支付方式重新下单。';
        return;
      }
      payPollFails = 0;
      schedulePayPoll(3000);
    } catch (error) {
      if (orderNo !== payOrderNo) return;
      payPollFails += 1;
      if (payPollFails >= 3 && payStatusEl) payStatusEl.textContent = '暂时查不到订单状态，正在重试…';
      schedulePayPoll(Math.min(10000, 3000 * Math.max(1, payPollFails)));
    } finally {
      if (payPollingOrder === orderNo) payPollingOrder = '';
    }
  }

  /** 回到上一步：收起二维码，重新显示微信 / 支付宝 / 余额按钮 */
  function resetPayView() {
    stopPayPolling();
    payOrderNo = '';
    payPollFails = 0;
    if (payEl) payEl.hidden = true;
    if (resultEl) resultEl.hidden = true;
    if (noteEl) noteEl.hidden = false;
    methodsEl.hidden = false;
    methodsEl.querySelectorAll('button').forEach((btn) => {
      btn.disabled = false;
    });
    renderMethods();
  }

  /** 下单成功后停在结算页，出示支付地址对应的二维码 */
  function showPay(result, channel) {
    const order = result.order || {};
    const orderNo = order.out_trade_no || '';
    const payUrl = result.pay_url || '';
    if (!orderNo || !payUrl) {
      showResult('<b>下单没有返回支付地址</b><p>请回到上一页重试，或联系客服。</p>');
      return;
    }

    stopPayPolling();
    payOrderNo = orderNo;
    payPollFails = 0;

    const wechat = channel === 'wechat';
    if (payTitleEl) payTitleEl.textContent = wechat ? '微信支付' : '支付宝';
    if (payHeadNoteEl) payHeadNoteEl.textContent = wechat
      ? '请用手机上的微信扫码付款'
      : '请用手机上的支付宝扫码付款';
    if (payIconEl) payIconEl.innerHTML = ICONS[channel] || '';
    if (payOpenEl) payOpenEl.href = payUrl;
    if (payStatusEl) payStatusEl.textContent = '等待扫码付款…';

    methodsEl.hidden = true;
    if (noteEl) noteEl.hidden = true;
    if (resultEl) resultEl.hidden = true;
    if (payEl) payEl.hidden = false;

    // 二维码里就是原本要跳转过去的支付地址，扫到的手机也会走同一个收银台
    let qrReady = false;
    try {
      if (window.BBQR && payQrEl) {
        window.BBQR.draw(payQrEl, payUrl, { size: 280, ecc: 'M' });
        qrReady = true;
      }
    } catch (error) {
      qrReady = false;
    }
    if (payQrEl) payQrEl.hidden = !qrReady;
    if (!qrReady && payStatusEl) {
      payStatusEl.textContent = '二维码生成失败，点下面的按钮打开支付页付款。';
    }

    schedulePayPoll(2500);
  }

  async function load() {
    try {
      const [shop, plans, wallet] = await Promise.all([
        BB.api('/api/points/shop'),
        BB.api('/api/member/plans'),
        BB.api('/api/wallet'),
      ]);
      balance = Number(wallet.balance || 0);

      if (topupAmount) {
        product = {
          id: '',
          amount: topupAmount,
          title: `余额充值 ¥${topupAmount}`,
          price: Number(topupAmount).toFixed(2),
          kind: 'balance',
          extra: '充进余额，买会员和方块时可以直接用',
        };
      } else if (isUpgrade) {
        const quote = (plans.upgrades || []).find((item) => item.product_id === itemId);
        if (!quote) {
          itemEl.innerHTML = '<div class="empty">当前没有可升级的会员，或目标档位不比当前高。</div>';
          methodsEl.hidden = true;
          return;
        }
        product = {
          id: itemId,
          title: quote.to_name,
          price: (quote.pay_cents / 100).toFixed(2),
          kind: 'member',
          upgrade: true,
          extra: `原价 ¥${(quote.price_cents / 100).toFixed(2)} − 剩余价值 ¥${(
            quote.credit_cents / 100
          ).toFixed(2)}，赠 ${exact(quote.points)} 方块 + ${quote.cards} 张补签卡`,
        };
      } else {
        product = resolveProduct(shop, plans);
      }

      if (!product) {
        itemEl.innerHTML = '<div class="empty">这个商品下架了，回上一页重新选一个吧。</div>';
        methodsEl.hidden = true;
        return;
      }

      if (titleEl) titleEl.textContent = product.upgrade ? '升级补差价' : '确认订单';
      itemEl.innerHTML = `<div class="checkout-item-main">
        <b>${BB.esc(product.title)}${product.upgrade ? '（升级）' : ''}</b>
        <span>${BB.esc(product.extra)}</span>
      </div>
      <div class="checkout-item-price">¥${BB.esc(product.price)}</div>`;
      methodsEl.hidden = false;
      renderMethods();
    } catch (error) {
      itemEl.innerHTML = `<div class="empty">${BB.esc(error.message || '商品加载失败')}</div>`;
    }
  }

  async function pay(channel) {
    if (busy || !product) return;
    busy = true;
    methodsEl.querySelectorAll('button').forEach((btn) => {
      btn.disabled = true;
    });
    try {
      const body = { channel };
      if (product.id) body.package = product.id;
      if (product.amount) body.amount = product.amount;
      if (product.upgrade) body.intent = 'upgrade';
      const result = await BB.api('/api/points/shop/order', { method: 'POST', body });

      if (channel === 'balance' || result.paid) {
        showPaid(result, (result.order && result.order.out_trade_no) || '');
        return;
      }

      if (result.pay_url) {
        if (isMobile) {
          // 手机上直接带着支付地址离开，让收银台唤起微信 / 支付宝，不在本页产生一张扫不了的二维码
          showResult(`<b>正在跳转到支付页面…</b>
            <p>如果页面没有自动跳转，<a href="${BB.esc(result.pay_url)}">点这里继续付款</a>。</p>`);
          if (noteEl) noteEl.textContent = '正在跳转到微信 / 支付宝完成付款，付完自动进入账单页…';
          location.replace(result.pay_url);
          return;
        }
        showPay(result, channel);
        return;
      }
      showResult('<b>下单没有返回支付地址</b><p>请回到上一页重试，或联系客服。</p>');
    } catch (error) {
      showResult(`<b>${BB.esc(error.message || '支付失败')}</b>${
        error.code === 'not_enough_balance' ? '<p>可以先去「余额」页充一点，或改用微信 / 支付宝。</p>' : ''
      }`);
      methodsEl.querySelectorAll('button').forEach((btn) => {
        btn.disabled = false;
      });
      renderMethods();
    } finally {
      busy = false;
    }
  }

  methodsEl.querySelectorAll('[data-channel]').forEach((btn) => {
    btn.addEventListener('click', () => pay(btn.dataset.channel));
  });

  if (payBackEl) payBackEl.addEventListener('click', resetPayView);

  // 用户切去手机 / 别的标签页付完再切回来，立刻查一次，不用干等下一个轮询间隔
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !payOrderNo || payPollingOrder === payOrderNo) return;
    stopPayPolling();
    tickPay();
  });

  await load();
});
