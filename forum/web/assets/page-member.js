/* 会员页 —— 档位 × 月 / 季 / 年，点购买进结算页选支付方式 */
BB.boot(async () => {
  if (!BB.state.me) {
    location.replace(BB.loginLink('/member.html'));
    return;
  }

  const plansEl = document.getElementById('memberPlans');
  const cyclesEl = document.getElementById('memberCycles');
  const statusCard = document.getElementById('memberStatus');
  const titleEl = document.getElementById('memberTitle');
  const subEl = document.getElementById('memberSub');

  let plans = null;
  let cycle = 'month';

  const exact = (value) => Number(value || 0).toLocaleString('zh-CN');

  function renderStatus(member) {
    if (!statusCard) return;
    if (member && member.active) {
      const until = member.permanent
        ? '永久有效'
        : `${new Date(member.until * 1000).toLocaleDateString('zh-CN')} 到期`;
      // 会员页把「到期会提醒」这件事写出来，不用用户自己盯着日期
      const remind = !member.permanent && plans && Number(plans.remind_days) > 0
        ? `<p class="member-feature">到期前 ${Number(plans.remind_days)} 天会发站内信和邮件提醒你</p>`
        : '';
      statusCard.innerHTML = `<b style="color:${BB.esc(member.color || 'var(--brand)')}">${BB.esc(member.badge || member.name)}</b>
        <p>${until}</p>
        <p class="member-feature">${member.fastlane ? '已具备联机快速通道资格' : '会员勋章已点亮'}</p>${remind}`;
      if (titleEl) titleEl.textContent = `你当前是${member.name}`;
      if (subEl) subEl.textContent = member.fastlane
        ? '续费会在现有到期时间上顺延，不会浪费剩余时长。'
        : '升级到标准会员可以拿到联机快速通道资格。';
    } else {
      statusCard.innerHTML = '<b>当前身份</b><p>还不是会员</p><p class="member-feature">支持者 ¥3 起</p>';
      if (titleEl) titleEl.textContent = '开通会员，解锁身份与权益';
    }
  }

  /** 升级补差价：只列比当前档更高的商品，按钮直接进结算页 */
  function renderUpgrades(upgrades) {
    const card = document.getElementById('memberUpgrade');
    const host = document.getElementById('memberUpgrades');
    if (!card || !host) return;
    if (!upgrades || upgrades.length === 0) {
      card.hidden = true;
      return;
    }
    card.hidden = false;
    host.innerHTML = upgrades
      .map(
        (item) => `<a class="member-upgrade" href="/checkout.html?item=${encodeURIComponent(
          item.product_id,
        )}&upgrade=1">
          <div class="member-upgrade-main">
            <b>升级到 ${BB.esc(item.to_name)}</b>
            <span>原价 ¥${(item.price_cents / 100).toFixed(2)} − 剩余价值 ¥${(
              item.credit_cents / 100
            ).toFixed(2)}（剩 ${item.days_left} 天）</span>
          </div>
          <div class="member-upgrade-pay">
            <b>¥${(item.pay_cents / 100).toFixed(2)}</b>
            <span>补差价</span>
          </div>
        </a>`,
      )
      .join('');
  }

  function renderPlans() {
    if (!plansEl) return;
    const tiers = (plans && plans.tiers) || [];
    plansEl.innerHTML = tiers
      .map((tier) => {
        const priceItem =
          (tier.prices || []).find((item) => (tier.permanent ? item.cycle === 'month' : item.cycle === cycle)) ||
          (tier.prices || [])[0] ||
          {};
        const isCurrent = plans.member && plans.member.active && plans.member.tier === tier.id;
        const duration = tier.permanent ? '永久' : `${priceItem.days || ''} 天`;
        const perks = (priceItem.points ? [`${exact(priceItem.points)} 方块`, `${priceItem.cards} 张补签卡`] : [])
          .concat(tier.fastlane ? ['联机快速通道'] : [])
          .concat(['专属勋章']);
        return `<div class="member-plan${isCurrent ? ' is-current' : ''}">
          <div class="member-plan-head">
            <span class="member-plan-name" style="color:${BB.esc(tier.color)}">${BB.esc(tier.name)}</span>
            ${isCurrent ? '<span class="member-tag">当前</span>' : ''}
          </div>
          <div class="member-plan-price"><b>¥${BB.esc(priceItem.price || tier.monthly)}</b><span>${duration}</span></div>
          <ul class="member-perks">${perks.map((item) => `<li>${BB.esc(item)}</li>`).join('')}</ul>
          <a class="btn btn-primary member-plan-buy"
             href="/checkout.html?item=${encodeURIComponent(priceItem.product_id || tier.id)}">
            ${isCurrent ? '续费' : '购买'}
          </a>
        </div>`;
      })
      .join('');
  }

  async function load() {
    try {
      plans = await BB.api('/api/member/plans');
      renderStatus(plans.member);
      renderUpgrades(plans.upgrades || []);
      renderPlans();
    } catch (error) {
      plansEl.innerHTML = `<div class="empty">${BB.esc(error.message || '会员信息加载失败')}</div>`;
    }
  }

  if (cyclesEl) {
    cyclesEl.querySelectorAll('[data-cycle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        cycle = btn.dataset.cycle;
        cyclesEl.querySelectorAll('[data-cycle]').forEach((item) => {
          item.classList.toggle('is-active', item === btn);
        });
        renderPlans();
      });
    });
  }

  await load();
});
