/**
 * 订单详情通知：付款到账后给买家发一份「订单详情」。
 *
 * 两条通道，内容来自同一份订单数据：
 *   - 站内信：进通知中心（顶栏铃铛 / 通知页 / 聊天页的系统通知），点开去账单或会员中心；
 *   - 邮件：发到账号绑定的邮箱，当成一份能留底的购买凭证。
 *
 * 邮件是「发了更好、发不出去不影响到账」：SMTP 没配或投递失败只记日志，
 * 绝不因为发信把已经付过钱的订单卡住。
 */
import { config } from '../config.js';
import { db } from '../db.js';
import { timeText } from './datetime.js';
import { sendMailQuiet } from './mail.js';
import { notifyAdminMessage } from './notify.js';

/** 支付方式的中文名：结算渠道优先，其次看第三方支付方式 */
function payMethodText(order) {
  const channel = String(order.pay_channel || '').toLowerCase();
  if (channel === 'balance') return '余额支付';
  if (channel === 'wechat') return '微信支付';
  if (channel === 'alipay') return '支付宝';
  const type = String(order.pay_type || '').toLowerCase();
  if (type === 'wxpay' || type === 'wechat') return '微信支付';
  if (type === 'alipay') return '支付宝';
  return '在线支付';
}

/** 到账内容：会员 / 方块包 / 余额各不相同 */
export function grantText(order, granted) {
  const bits = [];
  if (order.product_kind === 'member' || order.product_kind === 'member_upgrade') {
    if (granted && granted.points) bits.push(`赠送 ${granted.points} 方块`);
    if (granted && granted.cards) bits.push(`${granted.cards} 张补签卡`);
    if (granted && granted.until) bits.push(`会员有效期到 ${timeText(granted.until)}`);
    else if (granted && granted.permanent) bits.push('支持者身份永久有效');
  } else if (order.product_kind === 'balance') {
    bits.push(`余额增加 ¥${order.money}`);
  } else if (Number(order.points) > 0) {
    bits.push(`${order.points} 方块`);
  }
  return bits.join('，');
}

/** 站内信的摘要：一行写完，放得进通知列表 */
function noticeExcerpt(order, granted) {
  const bits = [`¥${order.money}`, payMethodText(order), `订单 ${order.out_trade_no}`];
  const grant = grantText(order, granted);
  if (grant) bits.push(grant);
  return bits.join(' · ');
}

/** 通知标题：保持「一句话说清发生了什么」 */
function noticeTitle(order) {
  if (order.product_kind === 'member_upgrade') return '会员已升级';
  if (order.product_kind === 'member') return '会员已开通';
  if (order.product_kind === 'balance') return '余额已到账';
  return '方块已到账';
}

/** 邮件正文：像一张收据，订单号 / 商品 / 金额 / 支付方式 / 到账内容都能对上 */
export function orderMailText({ order, granted, title, name = '' }) {
  const origin = config.publicOrigin || '';
  const lines = [
    `你好，${name || '玩家'}：`,
    '',
    `你购买的「${title || order.package_name}」已经支付成功，订单详情如下：`,
    '',
    `订单号：${order.out_trade_no}`,
    `商品：${title || order.package_name}`,
    `金额：¥${order.money}`,
    `支付方式：${payMethodText(order)}`,
    `下单时间：${timeText(order.created_at)}`,
    `支付时间：${timeText(order.paid_at) || timeText(order.created_at)}`,
  ];
  const grant = grantText(order, granted);
  if (grant) lines.push(`到账内容：${grant}`);
  if (origin) {
    lines.push('');
    lines.push(`账单和这笔订单的记录：${origin}/bills.html`);
    if (order.product_kind === 'member' || order.product_kind === 'member_upgrade') {
      lines.push(`会员中心（可查看到期时间、续费）：${origin}/member.html`);
    }
  }
  lines.push('');
  lines.push('这封邮件由系统自动发出，不需要回复。');
  return lines.join('\n');
}

function mailSubject(order, title) {
  return `方块盒子订单详情：${title || order.package_name}（¥${order.money}）`;
}

/**
 * 发一封订单详情邮件。
 * 账号没填邮箱就跳过（站内信已经说清楚了），投递失败也不抛错。
 */
export async function sendOrderMail({ order, granted, title }) {
  const buyer = db
    .prepare('SELECT username, display_name, email FROM users WHERE id = ?')
    .get(order.user_id);
  if (!buyer || !buyer.email) return false;
  return sendMailQuiet({
    kind: 'order',
    to: buyer.email,
    subject: mailSubject(order, title),
    text: orderMailText({
      order,
      granted,
      title,
      name: buyer.display_name || buyer.username,
    }),
  });
}

/**
 * 订单到账后的统一入口：先写站内信，再把邮件放到后台发。
 * 调用它的地方（支付回调 / 主动查单 / 余额支付）都是同步流程，不能等 SMTP。
 */
export function notifyOrderPaid({ order, granted, title }) {
  const isMember = order.product_kind === 'member' || order.product_kind === 'member_upgrade';
  let created = false;
  try {
    created = notifyAdminMessage(order.user_id, noticeTitle(order), noticeExcerpt(order, granted), {
      targetKind: isMember ? 'member' : 'order',
    });
  } catch (error) {
    console.error('[支付] 订单站内信写入失败：', error.message);
  }
  sendOrderMail({ order, granted, title }).catch((error) => {
    console.error('[支付] 订单详情邮件发送失败：', error.message);
  });
  return created;
}
