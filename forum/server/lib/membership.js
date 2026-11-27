/**
 * 方块盒子会员：支持者 / 体验会员 / 标准会员
 *
 * 三档的卖法：
 *   - 支持者 ¥3：一次性买断，永久身份，只有勋章 + 赠送；
 *   - 体验会员 / 标准会员：按月、按季、按年三种周期，到期自动失效。
 *
 * 会员身份和「方块」是两套东西：
 *   - users.support_at        买了支持者的时间（0 = 没有），永久有效；
 *   - users.member_tier       体验 / 标准会员的档位（空 = 没买过或已到期）；
 *   - users.member_until      到期时间（秒）；到期后档位字段还留着，靠时间判断是否生效。
 * 同一账号可以既是永久支持者又是当期标准会员，展示时取「当前生效的最高档」。
 *
 * 赠送的方块和补签卡按天数折算：月 = 基础值，季 = 3 倍，年 = 12 倍（按 30 天/月算）。
 */
import { db, now } from '../db.js';

/** 档位权重：数字越大越高，续费 / 升级时按它决定保留哪个档 */
const TIER_RANK = { supporter: 1, trial: 2, standard: 3 };

/**
 * 会员档位（月价为基准）。想调价格 / 赠送内容改这里即可，前后端和支付金额都会跟着变：
 *   monthly        月价（元）
 *   monthlyPoints  按月买送多少方块
 *   monthlyCards   按月买送几张补签卡
 */
export const MEMBER_TIERS = [
  {
    id: 'supporter',
    name: '支持者',
    price: '3.00',
    days: 0, // 0 表示永久
    points: 300,
    cards: 1,
    badge: '支持者',
    color: '#4a7fd4',
    desc: '一次购买，永久保留支持者身份',
    fastlane: false,
    perks: ['永久「支持者」勋章', '300 方块', '1 张补签卡'],
  },
  {
    id: 'trial',
    name: '体验会员',
    monthly: '9.90',
    monthlyPoints: 1200,
    monthlyCards: 3,
    badge: '体验会员',
    color: '#22a06b',
    desc: '会员身份，先试试手感',
    fastlane: false,
    perks: ['「体验会员」勋章', '赠送方块', '赠送补签卡'],
  },
  {
    id: 'standard',
    name: '标准会员',
    monthly: '19.90',
    monthlyPoints: 2600,
    monthlyCards: 6,
    badge: '标准会员',
    color: '#c08a1e',
    desc: '会员身份，含联机快速通道资格',
    fastlane: true,
    perks: ['「标准会员」勋章', '赠送方块', '赠送补签卡', '联机快速通道（即将上线）'],
  },
].map((item) => ({ ...item, cents: item.price ? Math.round(Number(item.price) * 100) : 0 }));

/**
 * 购买周期。价格按档位单独定，不用折扣公式，免得出现 26.73 这种数字。
 * days 是实际加的天数（月 30 / 季 90 / 年 365）。
 */
export const MEMBER_CYCLES = [
  {
    id: 'month',
    name: '按月',
    days: 30,
    prices: { trial: '9.90', standard: '19.90' },
  },
  {
    id: 'quarter',
    name: '按季',
    days: 90,
    prices: { trial: '26.90', standard: '53.90' },
  },
  {
    id: 'year',
    name: '按年',
    days: 365,
    prices: { trial: '89.00', standard: '179.00' },
  },
];

/** 按档位 id 取配置，找不到返回 null */
export function findTier(id) {
  const key = String(id || '').trim().toLowerCase();
  return MEMBER_TIERS.find((item) => item.id === key) || null;
}

/** 档位权重（未知档位按最低算） */
export const tierRank = (id) => TIER_RANK[String(id || '')] || 0;

/**
 * 可购买的会员商品（档位 × 周期展开）。
 * 商品 id：支持者 = supporter；会员月 = trial / standard；
 * 季 / 年 = trial-quarter / trial-year / standard-quarter / standard-year。
 */
export function memberProducts() {
  const list = [];
  for (const tier of MEMBER_TIERS) {
    if (!tier.price) continue;
    // 支持者：一次性买断
    list.push({
      id: tier.id,
      tierId: tier.id,
      cycleId: '',
      name: tier.name,
      title: `${tier.name}（永久）`,
      price: tier.price,
      cents: tier.cents,
      days: 0,
      points: tier.points,
      cards: tier.cards,
      badge: tier.badge,
      color: tier.color,
      desc: tier.desc,
      perks: tier.perks.slice(),
      fastlane: !!tier.fastlane,
    });
  }
  for (const tier of MEMBER_TIERS) {
    if (!tier.monthly) continue;
    for (const cycle of MEMBER_CYCLES) {
      const price = cycle.prices[tier.id];
      if (!price) continue;
      const months = Math.max(1, Math.round(cycle.days / 30));
      list.push({
        id: cycle.id === 'month' ? tier.id : `${tier.id}-${cycle.id}`,
        tierId: tier.id,
        cycleId: cycle.id,
        name: `${tier.name}·${cycle.name}`,
        title: `${tier.name} ${cycle.days} 天`,
        price,
        cents: Math.round(Number(price) * 100),
        days: cycle.days,
        points: Math.round(tier.monthlyPoints * months),
        cards: Math.round(tier.monthlyCards * months),
        badge: tier.badge,
        color: tier.color,
        desc: tier.desc,
        perks: tier.perks
          .map((perk) => {
            if (perk === '赠送方块') return `${Math.round(tier.monthlyPoints * months)} 方块`;
            if (perk === '赠送补签卡') return `${Math.round(tier.monthlyCards * months)} 张补签卡`;
            return `${cycle.days} 天${perk}`;
          })
          .concat(cycle.id === 'month' ? [] : []),
        fastlane: !!tier.fastlane,
      });
    }
  }
  return list;
}

/** 按商品 id 找会员商品 */
export function findMemberProduct(id) {
  const key = String(id || '').trim().toLowerCase();
  return memberProducts().find((item) => item.id === key) || null;
}

/** 商品名：给收银台和订单列表显示 */
export function tierTitle(product) {
  return product.title;
}

/**
 * 账号当前生效的会员信息（对外 JSON）。
 * - 体验 / 标准按到期时间判断，过期就只算「支持者」或普通用户；
 * - 支持者永久有效，可以和当期会员同时存在，展示时取高的那一档；
 * - fastlane 是「联机快速通道」资格，功能上线后联机大厅直接看这个字段。
 */
export function memberInfo(user) {
  if (!user) return emptyMember();
  const tierId = String(user.member_tier || '');
  const tierConfig = findTier(tierId);
  const until = Number(user.member_until) || 0;
  const memberActive = !!tierConfig && !!tierConfig.monthly && until > now();

  if (memberActive) {
    return {
      tier: tierConfig.id,
      name: tierConfig.name,
      badge: tierConfig.badge,
      color: tierConfig.color,
      until,
      permanent: false,
      active: true,
      fastlane: !!tierConfig.fastlane,
      perks: tierConfig.perks.slice(),
    };
  }
  if (Number(user.supporter_at) > 0) {
    const supporter = findTier('supporter');
    return {
      tier: 'supporter',
      name: supporter.name,
      badge: supporter.badge,
      color: supporter.color,
      until: 0,
      permanent: true,
      active: true,
      fastlane: false,
      perks: supporter.perks.slice(),
    };
  }
  return emptyMember();
}

function emptyMember() {
  return {
    tier: '',
    name: '',
    badge: '',
    color: '',
    until: 0,
    permanent: false,
    active: false,
    fastlane: false,
    perks: [],
  };
}

/**
 * 把一次会员购买的效果写进库里。
 *
 * 调用方（pay.js 的 creditOrder）已经在事务里，所以这里故意不开事务：
 * 订单置为已支付、加方块、加补签卡、续会员时间必须同进同退。
 *
 * @param {number} userId 账号 id
 * @param {object} product memberProducts() 里的一项
 * @returns {{points:number, cards:number, tier:string, until:number, permanent:boolean}}
 */
export function applyMembershipGrants(userId, product) {
  const account = db
    .prepare('SELECT supporter_at, member_tier, member_until FROM users WHERE id = ?')
    .get(userId);
  if (!account) return { points: 0, cards: 0, tier: '', until: 0, permanent: false };

  let tierOut = String(account.member_tier || '');
  let untilOut = Number(account.member_until) || 0;
  let permanent = false;

  if (!product.days) {
    // 支持者：永久身份，不影响已有的会员到期时间
    if (!Number(account.supporter_at)) {
      db.prepare('UPDATE users SET supporter_at = ? WHERE id = ?').run(now(), userId);
    }
    permanent = true;
    tierOut = tierRank(tierOut) > tierRank('supporter') ? tierOut : 'supporter';
  } else {
    // 会员：同一档或更高档都在原到期时间上顺延，不会把剩余的时长吞掉
    const timestamp = now();
    const base = Math.max(timestamp, untilOut);
    untilOut = base + product.days * 86400;
    tierOut = tierRank(product.tierId) >= tierRank(tierOut) ? product.tierId : tierOut;
    db.prepare('UPDATE users SET member_tier = ?, member_until = ? WHERE id = ?').run(
      tierOut,
      untilOut,
      userId,
    );
  }

  // 送方块 + 补签卡，并记一条流水（kind 仍算 recharge，备注写清是哪个会员）
  if (product.points > 0) {
    db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(product.points, userId);
    db.prepare(
      `INSERT INTO point_transactions (user_id, amount, kind, note, created_at)
       VALUES (?, ?, 'recharge', ?, ?)`,
    ).run(userId, product.points, `开通${product.title}`, now());
  }
  if (product.cards > 0) {
    db.prepare('UPDATE users SET makeup_cards = makeup_cards + ? WHERE id = ?').run(
      product.cards,
      userId,
    );
  }

  return { points: product.points, cards: product.cards, tier: tierOut, until: untilOut, permanent };
}

/** 升级补差价的最低支付金额（分）：支付渠道最小 0.1 元 */
export const MIN_UPGRADE_CENTS = 10;

/**
 * 升级补差价报价。
 *
 * 规则：只有「当前在期内、且目标档位更高」才算升级。
 *   剩余价值 = 剩余天数 × 当前档月价 / 30；
 *   应付差价 = 目标商品价格 − 剩余价值（最低 ¥0.10，不够就按最低收）。
 * 升级成功后按目标档周期从今天重新起算，赠送按目标档全额发——相当于把剩余价值折成钱抵掉了。
 *
 * @param {object} user users 表里的一行（需要 member_tier / member_until / supporter_at）
 * @param {object} product memberProducts() 里的一项
 */
export function upgradeQuote(user, product) {
  const info = memberInfo(user);
  if (!info.active || info.permanent || !product.days) {
    return { available: false, reason: 'no_active_member' };
  }
  if (tierRank(product.tierId) <= tierRank(info.tier)) {
    return { available: false, reason: 'not_higher' };
  }
  const until = Number(user.member_until) || 0;
  const daysLeft = Math.max(0, (until - now()) / 86400);
  const fromTier = findTier(info.tier);
  const dailyCents = Math.round((Number(fromTier?.monthly || 0) * 100) / 30);
  const creditCents = Math.min(product.cents, Math.round(daysLeft * dailyCents));
  const payCents = Math.max(MIN_UPGRADE_CENTS, product.cents - creditCents);
  return {
    available: true,
    product_id: product.id,
    from_tier: info.tier,
    from_name: info.name,
    to_tier: product.tierId,
    to_name: product.name,
    days: product.days,
    price_cents: product.cents,
    credit_cents: creditCents,
    pay_cents: payCents,
    days_left: Math.floor(daysLeft),
    points: product.points,
    cards: product.cards,
  };
}

/** 当前账号可以升级到哪些商品（会员页用） */
export function upgradeOptions(user) {
  return memberProducts()
    .map((product) => upgradeQuote(user, product))
    .filter((quote) => quote.available);
}

/**
 * 升级：直接切到目标档，从今天起按目标周期重新算到期时间，并发放目标档赠送。
 * 调用方已在事务里。
 */
export function applyUpgrade(userId, product) {
  const timestamp = now();
  const until = timestamp + product.days * 86400;
  db.prepare('UPDATE users SET member_tier = ?, member_until = ? WHERE id = ?').run(
    product.tierId,
    until,
    userId,
  );
  if (product.points > 0) {
    db.prepare('UPDATE users SET points = points + ? WHERE id = ?').run(product.points, userId);
    db.prepare(
      `INSERT INTO point_transactions (user_id, amount, kind, note, created_at)
       VALUES (?, ?, 'recharge', ?, ?)`,
    ).run(userId, product.points, `升级开通${product.title}`, now());
  }
  if (product.cards > 0) {
    db.prepare('UPDATE users SET makeup_cards = makeup_cards + ? WHERE id = ?').run(
      product.cards,
      userId,
    );
  }
  return { points: product.points, cards: product.cards, tier: product.tierId, until, permanent: false };
}

/** 会员页展示用：档位 + 周期 + 每个周期卖什么价 */
export function memberPlans() {  return {
    tiers: MEMBER_TIERS.map((tier) => ({
      id: tier.id,
      name: tier.name,
      badge: tier.badge,
      color: tier.color,
      desc: tier.desc,
      permanent: !tier.monthly,
      monthly: tier.monthly || '',
      fastlane: !!tier.fastlane,
      perks: tier.perks.slice(),
      prices: MEMBER_CYCLES.map((cycle) => {
        if (!tier.monthly) {
          return cycle.id === 'month'
            ? { cycle: cycle.id, days: 0, price: tier.price, points: tier.points, cards: tier.cards }
            : null;
        }
        const price = cycle.prices[tier.id];
        if (!price) return null;
        const months = Math.max(1, Math.round(cycle.days / 30));
        return {
          cycle: cycle.id,
          days: cycle.days,
          price,
          points: Math.round(tier.monthlyPoints * months),
          cards: Math.round(tier.monthlyCards * months),
          product_id: cycle.id === 'month' ? tier.id : `${tier.id}-${cycle.id}`,
        };
      }).filter(Boolean),
    })),
    cycles: MEMBER_CYCLES.map((cycle) => ({ id: cycle.id, name: cycle.name, days: cycle.days })),
    products: memberProducts(),
  };
}
