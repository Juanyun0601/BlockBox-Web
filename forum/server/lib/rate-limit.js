import { HttpError } from './http.js';

/** key -> { count, resetAt } 的滑动窗口计数器，进程内即可，重启清零无妨 */
const buckets = new Map();
/** 计数器最多保留多少条：key 里带用户名 / 邮箱时，攻击者能换着花样造新 key */
const MAX_BUCKETS = 50_000;
/** key 最长多少字符：超长输入截断，避免拿超长用户名把内存撑大 */
const MAX_KEY_LENGTH = 200;

function keyOf(key) {
  const text = String(key == null ? '' : key);
  return text.length > MAX_KEY_LENGTH ? text.slice(0, MAX_KEY_LENGTH) : text;
}

/** 容量接近上限时先清过期桶；还满就按插入顺序丢掉最老的一批（Map 保持插入顺序） */
function makeRoom(current) {
  if (buckets.size < MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= current) buckets.delete(key);
  }
  while (buckets.size >= MAX_BUCKETS) {
    const oldest = buckets.keys().next();
    if (oldest.done) break;
    buckets.delete(oldest.value);
  }
}

/**
 * 记一次请求。返回 0 表示放行，否则返回需要等待的秒数。
 */
export function hit(key, limit, windowMs) {
  const current = Date.now();
  const id = keyOf(key);
  let bucket = buckets.get(id);
  if (!bucket || bucket.resetAt <= current) {
    if (!bucket) makeRoom(current);
    bucket = { count: 0, resetAt: current + windowMs };
    buckets.set(id, bucket);
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    return Math.max(1, Math.ceil((bucket.resetAt - current) / 1000));
  }
  return 0;
}

/** 超限直接抛 429 */
export function enforce(key, limit, windowMs, label = '操作太频繁') {
  const wait = hit(key, limit, windowMs);
  if (wait) throw new HttpError(429, `${label}，请 ${wait} 秒后再试`, 'rate_limited');
}

export function reset(key) {
  buckets.delete(key);
}

const cleanup = setInterval(() => {
  const current = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= current) buckets.delete(key);
  }
}, 60_000);
cleanup.unref();
