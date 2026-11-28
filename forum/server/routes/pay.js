/**
 * 充值 / 会员 / 余额 / 账单接口
 *
 *   GET  /api/points/shop                  方块档位 + 会员档位 + 支付方式
 *   POST /api/points/shop/order            下单（channel=wechat/alipay 走第三方，channel=balance 当场扣余额）
 *   GET  /api/points/shop/order/:no        查订单状态（顺带主动向支付方查一次单）
 *   GET  /api/member/plans                 会员页：档位 × 周期 × 价格 + 当前身份
 *   GET  /api/wallet                       余额页：余额 + 充值档位 + 最近流水
 *   GET  /api/wallet/transactions          账单页：余额流水分页
 *   GET  /api/bills                        账单页：订单 + 流水 + 创作分成汇总
 *   GET  /api/pay/notify                   支付方异步通知（验签后发货，回 success）
 *
 * 客户端（启动器 / 网页）只拿支付地址和结算页地址，商户密钥始终留在服务端。
 */
import { enforce } from '../lib/rate-limit.js';
import { requireUser } from '../lib/auth.js';
import { badRequest, notFound } from '../lib/http.js';
import { getPointsState } from '../lib/points.js';
import {
  createOrder,
  handleNotify,
  orderStatus,
  payReady,
  publicBase,
  recentOrders,
  shopState,
} from '../lib/pay.js';
import { memberInfo, memberPlans, upgradeOptions } from '../lib/membership.js';
import { config } from '../config.js';
import { db } from '../db.js';
import {
  WALLET_KIND_LABELS,
  balanceCents,
  countTransactions,
  listTransactions,
  money as moneyText,
  walletState,
} from '../lib/wallet.js';
import { myPoolIncome, poolOverview } from '../lib/creator-pool.js';

export default function register(router) {
  // 购买页：方块档位 + 会员商品 + 当前会员身份（没配置商户号时 enabled=false，两端会自动隐藏入口）
  router.get('/api/points/shop', async (ctx) => {
    const user = requireUser(ctx.user);
    return {
      ...shopState(user),
      recent: recentOrders(user.id, 5),
      points: getPointsState(user.id).points,
      balance: moneyText(balanceCents(user.id)),
    };
  });

  // 下单：半小时内同一账号最多下 20 单，防止脚本刷单
  router.post('/api/points/shop/order', async (ctx) => {
    const user = requireUser(ctx.user);
    enforce(`points-recharge:${user.id}`, 20, 30 * 60 * 1000, '下单太频繁，稍后再试');
    const body = await ctx.json();
    const channel = String(body.channel || '').trim().toLowerCase();
    if (channel !== 'balance' && !payReady()) {
      throw badRequest('充值通道还没开通，先参加每日签到领方块吧', 'pay_disabled');
    }
    const result = createOrder(user.id, {
      packageId: body.package || body.package_id || body.id,
      channel,
      type: body.type || '',
      intent: body.intent || '',
      topupAmount: body.amount || body.topup || '',
      ip: ctx.ip,
      base: publicBase(ctx.req),
    });
    return {
      ...result,
      points: getPointsState(user.id).points,
      balance: moneyText(balanceCents(user.id)),
    };
  });

  // 查订单：付完款后两端都靠它确认到账
  router.get('/api/points/shop/order/:outTradeNo', async (ctx) => {
    const user = requireUser(ctx.user);
    const order = await orderStatus(user.id, ctx.params.outTradeNo, publicBase(ctx.req));
    return {
      order,
      points: getPointsState(user.id).points,
      balance: moneyText(balanceCents(user.id)),
    };
  });

  // 会员页：三档 × 月/季/年，各自的价格和赠送；顺带告诉前端当前身份和可升级的差价
  router.get('/api/member/plans', async (ctx) => {
    const user = requireUser(ctx.user);
    const account = db
      .prepare('SELECT supporter_at, member_tier, member_until FROM users WHERE id = ?')
      .get(user.id);
    return {
      enabled: payReady(),
      member: memberInfo(user),
      balance: moneyText(balanceCents(user.id)),
      upgrades: account ? upgradeOptions(account) : [],
      // 到期前多少天会发站内信 + 邮件提醒（0 = 站点关了提醒），会员页据此写提示文案
      remind_days: config.memberRemindDays,
      ...memberPlans(),
    };
  });

  // 余额页：余额、充值档位、最近流水
  router.get('/api/wallet', async (ctx) => {
    const user = requireUser(ctx.user);
    return {
      enabled: payReady(),
      ...walletState(user.id, { limit: 10 }),
      member: memberInfo(user),
    };
  });

  // 账单页：余额流水分页（充值 / 消费 / 创作分成）
  router.get('/api/wallet/transactions', async (ctx) => {
    const user = requireUser(ctx.user);
    const limit = Math.max(1, Math.min(100, Number(ctx.url.searchParams.get('limit') || 20)));
    const page = Math.max(1, Number(ctx.url.searchParams.get('page') || 1));
    const offset = (page - 1) * limit;
    return {
      items: listTransactions(user.id, { limit, offset }).map((item) => ({
        ...item,
        kind_label: WALLET_KIND_LABELS[item.kind] || item.kind,
      })),
      total: countTransactions(user.id),
      page,
      limit,
      balance: moneyText(balanceCents(user.id)),
    };
  });

  // 账单页顶部汇总：余额、累计充值、累计消费、创作分成
  router.get('/api/bills', async (ctx) => {
    const user = requireUser(ctx.user);
    const items = listTransactions(user.id, { limit: 20 });
    const sum = (kind) =>
      items
        .filter((item) => item.kind === kind)
        .reduce((acc, item) => acc + Math.abs(item.amount_cents), 0);
    const pool = myPoolIncome(user.id, 20);
    return {
      balance: moneyText(balanceCents(user.id)),
      total_recharge: moneyText(sum('recharge')),
      total_purchase: moneyText(sum('purchase')),
      total_pool: moneyText(pool.reduce((acc, item) => acc + Math.round(Number(item.amount) * 100), 0)),
      transactions: items.map((item) => ({
        ...item,
        kind_label: WALLET_KIND_LABELS[item.kind] || item.kind,
      })),
      // 最近订单：站内信里的「订单详情」点开就落到账单页这一块
      orders: recentOrders(user.id, 20),
      pool_income: pool,
      pool: poolOverview(),
      member: memberInfo(user),
    };
  });

  // 支付方异步通知：必须是纯文本 success，所以这里自己写响应，不走统一的 JSON 包装。
  // 订单号不存在 / 验签失败回 fail，让支付方知道没处理成功。
  router.get('/api/pay/notify', async (ctx) => {
    let ok = false;
    try {
      ok = handleNotify(Object.fromEntries(ctx.url.searchParams.entries()));
    } catch (error) {
      console.error('[支付] 处理回调出错：', error.message);
      ok = false;
    }
    const body = ok ? 'success' : 'fail';
    ctx.res.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-length': Buffer.byteLength(body),
      'cache-control': 'no-store',
    });
    ctx.res.end(body);
  });
}
