/**
 * 方块充值冒烟测试：临时库起一个服务，跑下单签名 → 回调到账 → 重复回调幂等 → 金额/签名拒绝
 * 用法：npm run pay:smoke
 *
 * 用的是假的商户号（PAY_PID / PAY_KEY），所以不会真的联网下单：
 * 只验证拼出来的收银台地址、签名规则和「回调加方块」这条主链路。
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'bbf-pay-'));

const PID = '1001';
const KEY = 'pay-smoke-test-key';

const results = [];
function check(name, condition, detail = '') {
  results.push({ name, ok: !!condition, detail });
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${name}${condition ? '' : `  <- ${detail}`}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

/** 按文档规则独立算一遍签名：参数名升序、值不编码、末尾接密钥、小写 MD5 */
function sign(params) {
  const text = Object.keys(params)
    .filter((key) => key !== 'sign' && key !== 'sign_type')
    .filter((key) => params[key] !== undefined && params[key] !== null && String(params[key]) !== '')
    .sort()
    .map((key) => `${key}=${params[key]}`)
    .join('&');
  return crypto.createHash('md5').update(`${text}${KEY}`, 'utf8').digest('hex');
}

async function main() {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', 'server/index.js'], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(port),
      DB_PATH: path.join(tempRoot, 'forum.db'),
      UPLOAD_DIR: path.join(tempRoot, 'uploads'),
      ANNOUNCEMENT_FILE: path.join(tempRoot, 'announcement.json'),
      PUBLIC_ORIGIN: 'https://forum.example.com',
      LOG_REQUESTS: '0',
      SESSION_DAYS: '1',
      // 这条用例只关心支付，注册流程从简
      REGISTER_EMAIL_REQUIRED: '0',
      HUMAN_CHECK: '0',
      PAY_PID: PID,
      PAY_KEY: KEY,
      PAY_TYPES: '',
    },
    stdio: ['ignore', 'ignore', 'ignore'],
  });

  const cleanup = () => {
    try {
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
      } else {
        child.kill('SIGTERM');
      }
    } catch {
      /* ignore */
    }
    try {
      fs.rmSync(tempRoot, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  };
  process.on('exit', cleanup);

  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    try {
      const res = await fetch(`${base}/api/health`);
      if (res.ok) {
        ready = true;
        break;
      }
    } catch {
      /* 还没起来 */
    }
    await sleep(200);
  }
  check('服务启动', ready, '10 秒内没有响应 /api/health');
  if (!ready) return;

  let cookie = '';
  /** 结算当天创作池：单独起一个进程（同一份临时库）造作者 + 结算，避免污染主进程 */
  async function runPoolSettlement() {
    const day = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Shanghai',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(new Date());
    return new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        ['--disable-warning=ExperimentalWarning', 'scripts/pool-settle.js', day],
        {
          cwd: ROOT,
          env: { ...process.env, DB_PATH: path.join(tempRoot, 'forum.db'), UPLOAD_DIR: path.join(tempRoot, 'uploads') },
          stdio: ['ignore', 'pipe', 'ignore'],
        },
      );
      let out = '';
      child.stdout.on('data', (chunk) => {
        out += chunk.toString();
      });
      child.on('close', () => {
        try {
          resolve(JSON.parse(out.trim().split('\n').pop()));
        } catch {
          resolve({ pool_cents: 0, creators: 0, balances: [] });
        }
      });
    });
  }
  async function request(method, urlPath, body) {    const headers = {};
    if (cookie) headers.cookie = cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(`${base}${urlPath}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const setCookie = res.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* 非 JSON */
    }
    return { status: res.status, json, text };
  }

  // 注册一个账号（首个账号自动是管理员）
  const registered = await request('POST', '/api/auth/register', {
    username: 'paysmoke',
    password: 'Passw0rd!',
    email: '',
  });
  check('注册账号并登录', registered.status === 200, JSON.stringify(registered.json));

  // 档位
  const shop = await request('GET', '/api/points/shop');
  check('充值通道已开通', shop.json?.enabled === true, JSON.stringify(shop.json));
  const packages = shop.json?.packages || [];
  check('四个档位都在', packages.length === 4, JSON.stringify(packages.map((item) => item.id)));
  check(
    '小额包 600 方块 ¥6.00',
    packages.some((item) => item.id === 'p600' && item.points === 600 && item.price === '6.00'),
    JSON.stringify(packages),
  );
  check(
    '常用包 3300 方块 ¥30.00',
    packages.some((item) => item.id === 'p3300' && item.points === 3300 && item.price === '30.00'),
    JSON.stringify(packages),
  );
  check(
    '高频包 8000 方块 ¥68.00',
    packages.some((item) => item.id === 'p8000' && item.points === 8000 && item.price === '68.00'),
    JSON.stringify(packages),
  );
  check(
    '重度包 16000 方块 ¥128.00',
    packages.some((item) => item.id === 'p16000' && item.points === 16000 && item.price === '128.00'),
    JSON.stringify(packages),
  );

  // 下单
  const created = await request('POST', '/api/points/shop/order', { package: 'p600' });
  check('下单成功', created.status === 200, JSON.stringify(created.json));
  const order = created.json?.order || {};
  const payUrl = created.json?.pay_url || '';
  check('拿到收银台地址', payUrl.startsWith('https://pay.ykmcn.com/submit.php?'), payUrl);
  const query = Object.fromEntries(new URL(payUrl).searchParams.entries());
  check('地址带商户号', query.pid === PID, JSON.stringify(query));
  check('商品名带档位和数量', query.name === '小额包 600 方块', String(query.name));
  check('金额是两位小数', query.money === '6.00', String(query.money));
  check(
    '回调地址指向本站',
    query.notify_url === 'https://forum.example.com/api/pay/notify',
    String(query.notify_url),
  );
  check(
    '回跳地址是账单页并带订单号',
    String(query.return_url || '').includes('/bills.html?order=') &&
      String(query.return_url || '').includes(order.out_trade_no),
    String(query.return_url),
  );
  check('签名可以复算', sign(query) === query.sign, `${sign(query)} / ${query.sign}`);

  // 结算页选好微信 / 支付宝后才下单：收银台地址要直接带对应通道，不能到了收银台再选一次
  for (const [channel, payType] of [
    ['wechat', 'wxpay'],
    ['alipay', 'alipay'],
  ]) {
    const picked = await request('POST', '/api/points/shop/order', { package: 'p600', channel });
    const pickedQuery = Object.fromEntries(new URL(picked.json?.pay_url || 'https://x.invalid/').searchParams.entries());
    check(`选了 ${channel} 后收银台直达`, pickedQuery.type === payType, String(pickedQuery.type));
    check(`选了 ${channel} 后订单记下支付方式`, picked.json?.order?.pay_type === payType, String(picked.json?.order?.pay_type));
  }

  const pending = await request('GET', `/api/points/shop/order/${order.out_trade_no}`);
  check('刚下单是待支付', pending.json?.order?.status === 'pending', JSON.stringify(pending.json?.order));
  check('付款前方块为 0', pending.json?.points === 0, String(pending.json?.points));

  // 回调到账
  const notifyParams = {
    pid: PID,
    trade_no: 'T-SMOKE-1',
    out_trade_no: order.out_trade_no,
    type: 'alipay',
    name: '小额包 600 方块',
    money: '6.00',
    trade_status: 'TRADE_SUCCESS',
  };
  notifyParams.sign = sign(notifyParams);
  notifyParams.sign_type = 'MD5';
  const notifyRes = await fetch(`${base}/api/pay/notify?${new URLSearchParams(notifyParams).toString()}`);
  check('回调返回 success', (await notifyRes.text()).trim() === 'success');

  const afterPay = await request('GET', '/api/points');
  check('方块到账 600', afterPay.json?.points === 600, String(afterPay.json?.points));

  const againRes = await fetch(`${base}/api/pay/notify?${new URLSearchParams(notifyParams).toString()}`);
  check('重复回调仍回 success', (await againRes.text()).trim() === 'success');
  const afterAgain = await request('GET', '/api/points');
  check('重复回调不重复加方块', afterAgain.json?.points === 600, String(afterAgain.json?.points));

  // 到账同时进站内信：摘要里要能对上订单号、金额和支付方式，点开去账单页
  const notices = await request('GET', '/api/notifications');
  const orderNotice = (notices.json?.items || []).find((item) => item.target_kind === 'order');
  check('到账后生成了订单通知', !!orderNotice, JSON.stringify(notices.json?.items));
  check('订单通知带订单号', String(orderNotice?.excerpt || '').includes(order.out_trade_no), String(orderNotice?.excerpt));
  check('订单通知写了金额', String(orderNotice?.excerpt || '').includes('¥6.00'), String(orderNotice?.excerpt));
  check('订单通知写了支付方式', String(orderNotice?.excerpt || '').includes('支付宝'), String(orderNotice?.excerpt));

  const paid = await request('GET', `/api/points/shop/order/${order.out_trade_no}`);
  check('订单变成已支付', paid.json?.order?.status === 'paid', JSON.stringify(paid.json?.order));

  // 拒绝伪造 / 篡改
  const forged = { ...notifyParams, sign: 'deadbeefdeadbeefdeadbeefdeadbeef' };
  const forgedRes = await fetch(`${base}/api/pay/notify?${new URLSearchParams(forged).toString()}`);
  check('签名不对被拒绝', (await forgedRes.text()).trim() === 'fail');

  const second = await request('POST', '/api/points/shop/order', { package: 'p3300' });
  const secondNo = second.json?.order?.out_trade_no || '';
  check('常用包下单成功', !!secondNo, JSON.stringify(second.json));
  const wrongMoney = {
    pid: PID,
    trade_no: 'T-SMOKE-2',
    out_trade_no: secondNo,
    type: 'wxpay',
    name: '常用包 3300 方块',
    money: '0.01',
    trade_status: 'TRADE_SUCCESS',
  };
  wrongMoney.sign = sign(wrongMoney);
  const wrongRes = await fetch(`${base}/api/pay/notify?${new URLSearchParams(wrongMoney).toString()}`);
  check('金额不符被拒绝', (await wrongRes.text()).trim() === 'fail');
  const afterWrong = await request('GET', '/api/points');
  check('被拒的回调不影响余额', afterWrong.json?.points === 600, String(afterWrong.json?.points));

  const goodSecond = { ...wrongMoney, money: '30.00' };
  delete goodSecond.sign;
  goodSecond.sign = sign(goodSecond);
  const goodRes = await fetch(`${base}/api/pay/notify?${new URLSearchParams(goodSecond).toString()}`);
  check('常用包回调 success', (await goodRes.text()).trim() === 'success');
  const afterSecond = await request('GET', '/api/points');
  check('再 +3300 方块', afterSecond.json?.points === 3900, String(afterSecond.json?.points));

  // ── 会员：支持者 / 体验 / 标准，买完要有身份、方块、补签卡、勋章 ──
  const members = shop.json?.members || [];
  check('会员商品按月 / 季 / 年都有', members.length === 7, JSON.stringify(members.map((item) => item.id)));
  check(
    '三档价格对得上',
    members.some((item) => item.id === 'supporter' && item.price === '3.00') &&
      members.some((item) => item.id === 'trial' && item.price === '9.90') &&
      members.some((item) => item.id === 'standard' && item.price === '19.90'),
    JSON.stringify(members.map((item) => `${item.id}:${item.price}`)),
  );

  /** 走一遍会员下单 + 回调，返回回调后的积分状态 */
  async function buyMember(id, tradeSuffix, money) {
    const created = await request('POST', '/api/points/shop/order', { package: id });
    const no = created.json?.order?.out_trade_no || '';
    const params = {
      pid: PID,
      trade_no: `T-MEMBER-${tradeSuffix}`,
      out_trade_no: no,
      type: 'alipay',
      name: created.json?.order?.package_name || id,
      money,
      trade_status: 'TRADE_SUCCESS',
    };
    params.sign = sign(params);
    const res = await fetch(`${base}/api/pay/notify?${new URLSearchParams(params).toString()}`);
    const ok = (await res.text()).trim() === 'success';
    return { ok, no, created };
  }

  const cardsBefore = afterSecond.json?.makeup_cards ?? 0;
  const supporter = await buyMember('supporter', 'S', '3.00');
  check('支持者下单并回调成功', supporter.ok && !!supporter.no, JSON.stringify(supporter.created.json));
  const afterSupporter = await request('GET', '/api/points');
  check('支持者送 300 方块', afterSupporter.json?.points === 4200, String(afterSupporter.json?.points));
  check(
    '支持者送 1 张补签卡',
    afterSupporter.json?.makeup_cards === cardsBefore + 1,
    `${cardsBefore} -> ${afterSupporter.json?.makeup_cards}`,
  );
  check('支持者身份永久生效', afterSupporter.json?.member?.tier === 'supporter' && afterSupporter.json?.member?.permanent === true, JSON.stringify(afterSupporter.json?.member));

  const trial = await buyMember('trial', 'T', '9.90');
  check('体验会员回调成功', trial.ok, String(trial.ok));
  const afterTrial = await request('GET', '/api/points');
  check('体验会员送 1200 方块', afterTrial.json?.points === 5400, String(afterTrial.json?.points));
  check('体验会员身份生效', afterTrial.json?.member?.tier === 'trial' && afterTrial.json?.member?.active === true, JSON.stringify(afterTrial.json?.member));
  const trialUntil = afterTrial.json?.member?.until || 0;
  check('体验会员到期时间在 30 天左右', Math.abs(trialUntil - (Date.now() / 1000 + 30 * 86400)) < 120, String(trialUntil));

  const standard = await buyMember('standard', 'D', '19.90');
  check('标准会员回调成功', standard.ok, String(standard.ok));
  const afterStandard = await request('GET', '/api/points');
  check('标准会员送 2600 方块', afterStandard.json?.points === 8000, String(afterStandard.json?.points));
  check('档位升级到标准会员', afterStandard.json?.member?.tier === 'standard', JSON.stringify(afterStandard.json?.member));
  check(
    '会员时长在原到期时间上顺延',
    (afterStandard.json?.member?.until || 0) - trialUntil > 29 * 86400,
    `${trialUntil} -> ${afterStandard.json?.member?.until}`,
  );
  check('标准会员有快速通道资格', afterStandard.json?.member?.fastlane === true, JSON.stringify(afterStandard.json?.member));

  const medals = await request('GET', '/api/medals');
  const earnedIds = new Set((medals.json?.medals || []).filter((item) => item.earned).map((item) => item.id));
  check('点亮支持者勋章', earnedIds.has('member_supporter'), JSON.stringify([...earnedIds]));
  check('点亮体验会员勋章', earnedIds.has('member_trial'), JSON.stringify([...earnedIds]));
  check('点亮标准会员勋章', earnedIds.has('member_standard'), JSON.stringify([...earnedIds]));

  const meAfter = await request('GET', '/api/me');
  check('账号资料里带会员身份', meAfter.json?.user?.member?.tier === 'standard', JSON.stringify(meAfter.json?.user?.member));

  // ── 会员：按季 / 按年 ──
  const plans = await request('GET', '/api/member/plans');
  const planCycles = (plans.json?.cycles || []).map((item) => item.id);
  check('会员周期有月 / 季 / 年', ['month', 'quarter', 'year'].every((id) => planCycles.includes(id)), JSON.stringify(planCycles));
  const standardPlans = (plans.json?.tiers || []).find((item) => item.id === 'standard');
  check(
    '标准会员三档价格齐全',
    standardPlans?.prices?.length === 3 &&
      standardPlans.prices.some((item) => item.cycle === 'quarter' && item.price === '53.90') &&
      standardPlans.prices.some((item) => item.cycle === 'year' && item.price === '179.00'),
    JSON.stringify(standardPlans?.prices),
  );

  // ── 余额：充值 → 用余额买会员 ──
  const wallet0 = await request('GET', '/api/wallet');
  check('钱包初始为空', wallet0.json?.balance === '0.00', String(wallet0.json?.balance));
  check('充值档位带金额', (wallet0.json?.packages || []).length >= 3, JSON.stringify(wallet0.json?.packages));

  // 余额充值走第三方回调：钱进余额，不送方块
  const topup = await request('POST', '/api/points/shop/order', { package: 't128' });
  check('余额充值下单成功', topup.json?.order?.product_kind === 'balance', JSON.stringify(topup.json?.order));
  const topupNo = topup.json?.order?.out_trade_no || '';
  const topupParams = {
    pid: PID,
    trade_no: 'T-TOPUP-1',
    out_trade_no: topupNo,
    type: 'alipay',
    name: '余额充值 ¥128.00',
    money: '128.00',
    trade_status: 'TRADE_SUCCESS',
  };
  topupParams.sign = sign(topupParams);
  const topupRes = await fetch(`${base}/api/pay/notify?${new URLSearchParams(topupParams).toString()}`);
  check('余额充值回调 success', (await topupRes.text()).trim() === 'success');
  const wallet1 = await request('GET', '/api/wallet');
  check('余额到账 128.00', wallet1.json?.balance === '128.00', String(wallet1.json?.balance));
  const pointsAfterTopup = await request('GET', '/api/points');
  check('余额充值不送方块', pointsAfterTopup.json?.points === 8000, String(pointsAfterTopup.json?.points));

  // 用余额买按季标准会员：当场扣款、当场开通
  const beforeQuarter = await request('GET', '/api/points');
  const beforeQuarterUntil = beforeQuarter.json?.member?.until || 0;
  const buyByBalance = await request('POST', '/api/points/shop/order', {
    package: 'standard-quarter',
    channel: 'balance',
  });
  check('余额支付当场完成', buyByBalance.json?.paid === true, JSON.stringify(buyByBalance.json));
  const wallet2 = await request('GET', '/api/wallet');
  check('余额扣掉 53.90', wallet2.json?.balance === '74.10', String(wallet2.json?.balance));
  const afterQuarter = await request('GET', '/api/points');
  const quarterDelta = (afterQuarter.json?.member?.until || 0) - beforeQuarterUntil;
  check('季卡在原到期时间上加 90 天', quarterDelta >= 89 * 86400 && quarterDelta <= 91 * 86400, String(quarterDelta / 86400));
  check('季卡赠送方块按 3 倍发', (afterQuarter.json?.points || 0) > 8000, String(afterQuarter.json?.points));

  // 余额不够时不能付款
  const poorTopup = await request('POST', '/api/points/shop/order', { package: 'standard-year', channel: 'balance' });
  check('余额不足被拒绝', poorTopup.json?.code === 'not_enough_balance', JSON.stringify(poorTopup.json));

  // 账单：能看到充值、消费、创作分成三类流水
  const bills = await request('GET', '/api/bills');
  const kinds = new Set((bills.json?.transactions || []).map((item) => item.kind));
  check('账单里有充值和消费', kinds.has('recharge') && kinds.has('purchase'), JSON.stringify([...kinds]));
  check('账单带余额与会员信息', bills.json?.balance === '74.10' && bills.json?.member?.tier === 'standard', JSON.stringify(bills.json?.balance));
  check(
    '账单带最近订单',
    Array.isArray(bills.json?.orders) &&
      bills.json.orders.some((item) => item.out_trade_no === order.out_trade_no && item.status === 'paid'),
    JSON.stringify(bills.json?.orders),
  );

  const txns = await request('GET', '/api/wallet/transactions?limit=5');
  check('流水分页返回条数', (txns.json?.items || []).length > 0, JSON.stringify(txns.json?.total));

  // ── 自定义充值 ──
  const customTopup = await request('POST', '/api/points/shop/order', { amount: '55.55' });
  check(
    '自定义充值下单成功',
    customTopup.json?.order?.product_kind === 'balance',
    JSON.stringify(customTopup.json?.order),
  );
  const customNo = customTopup.json?.order?.out_trade_no || '';
  const customParams = {
    pid: PID,
    trade_no: 'T-CUSTOM-1',
    out_trade_no: customNo,
    type: 'alipay',
    name: '余额充值',
    money: '55.55',
    trade_status: 'TRADE_SUCCESS',
  };
  customParams.sign = sign(customParams);
  const customRes = await fetch(`${base}/api/pay/notify?${new URLSearchParams(customParams).toString()}`);
  check('自定义充值回调 success', (await customRes.text()).trim() === 'success');
  const walletCustom = await request('GET', '/api/wallet');
  check('自定义金额到账', walletCustom.json?.balance === '129.65', String(walletCustom.json?.balance));

  const tooSmall = await request('POST', '/api/points/shop/order', { amount: '0.01' });
  check('小于 0.1 元的充值被拒', tooSmall.json?.code === 'bad_topup_amount', JSON.stringify(tooSmall.json));

  // ── 升级补差价：换一个「只有体验会员」的新账号来测 ──
  const mainCookie = cookie;
  cookie = '';
  const upUser = `upg${Date.now().toString(36).slice(-6)}`;
  const upReg = await request('POST', '/api/auth/register', {
    username: upUser,
    password: 'Passw0rd!',
    email: '',
  });
  check('升级测试账号注册成功', upReg.status === 200, JSON.stringify(upReg.json?.error));

  /** 给某个账号下单并伪造回调，返回订单 */
  async function orderAndPay(pkg, money, tradeSuffix, intent = '') {
    const body = { package: pkg };
    if (intent) body.intent = intent;
    const created = await request('POST', '/api/points/shop/order', body);
    const no = created.json?.order?.out_trade_no || '';
    const params = {
      pid: PID,
      trade_no: `T-UP-${tradeSuffix}`,
      out_trade_no: no,
      type: 'alipay',
      name: created.json?.order?.package_name || pkg,
      money,
      trade_status: 'TRADE_SUCCESS',
    };
    params.sign = sign(params);
    const res = await fetch(`${base}/api/pay/notify?${new URLSearchParams(params).toString()}`);
    await res.text();
    return created.json?.order || {};
  }

  await orderAndPay('trial', '9.90', 'TRIAL');
  const trialPlans = await request('GET', '/api/member/plans');
  const yearUpgrade = (trialPlans.json?.upgrades || []).find((item) => item.product_id === 'standard-year');
  check('体验会员能看到升级项', !!yearUpgrade, JSON.stringify(trialPlans.json?.upgrades));
  check(
    '升级差价 = 原价 − 剩余价值',
    !!yearUpgrade && yearUpgrade.pay_cents > 0 && yearUpgrade.pay_cents < yearUpgrade.price_cents,
    JSON.stringify(yearUpgrade),
  );

  const upgradeOrder = await orderAndPay('standard-year', (yearUpgrade?.pay_cents / 100).toFixed(2) || '169.10', 'YEAR', 'upgrade');
  const upgraded = await request('GET', '/api/points/shop/order/' + (upgradeOrder.out_trade_no || ''));
  check(
    '升级订单类型正确',
    upgraded.json?.order?.product_kind === 'member_upgrade',
    JSON.stringify(upgraded.json?.order),
  );
  const afterUpgrade = await request('GET', '/api/points');
  check('升级到标准会员', afterUpgrade.json?.member?.tier === 'standard', JSON.stringify(afterUpgrade.json?.member));
  check(
    '升级后到期时间是一年后',
    (afterUpgrade.json?.member?.until || 0) - Date.now() / 1000 > 360 * 86400,
    String(afterUpgrade.json?.member?.until),
  );

  const downgrade = await request('POST', '/api/points/shop/order', {
    package: 'trial',
    intent: 'upgrade',
    channel: 'balance',
  });
  check('不能升级到更低档', downgrade.json?.code === 'upgrade_unavailable', JSON.stringify(downgrade.json));
  cookie = mainCookie;


  // ── 创作者流量池：造一个作者，结算某一天，钱应进他的余额 ──
  // 当天会员费：支持者 3.00 + 体验 9.90 + 标准 19.90 + 余额买季卡 53.90
  //          + 升级测试账号的体验 9.90 + 升级补的差价
  const memberCentsToday = 300 + 990 + 1990 + 5390 + 990 + (yearUpgrade?.pay_cents || 0);
  const poolResult = await runPoolSettlement();
  check('创作池结算出了金额', poolResult.pool_cents > 0, JSON.stringify(poolResult));
  check(
    '创作池按会员费（含升级差价）的三分之一结算',
    poolResult.pool_cents === Math.round(memberCentsToday / 3),
    `池子 ${poolResult.pool_cents}，期望 ${Math.round(memberCentsToday / 3)}（会员费 ${memberCentsToday} 分）`,
  );
  check('创作池分给了作者', poolResult.balances.some((item) => item.balance_cents > 0), JSON.stringify(poolResult.balances));

  // 未登录不能下单
  const savedCookie = cookie;
  cookie = '';
  const anonymous = await request('POST', '/api/points/shop/order', { package: 'p600' });
  cookie = savedCookie;
  check('未登录下单被拒绝', anonymous.status === 401, String(anonymous.status));

  const failed = results.filter((item) => !item.ok).length;
  console.log(`\n共 ${results.length} 项，失败 ${failed} 项`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    setTimeout(() => process.exit(process.exitCode || 0), 200);
  });
