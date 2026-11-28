/**
 * 站内信 / 邮件里的时间文案
 *
 * 统一按论坛时区 Asia/Shanghai 显示：服务器跑在 UTC 的机器上也不会差 8 小时。
 * 秒级时间戳进，格式化好的字符串出；0 或非法值返回空串，调用方自己决定要不要显示。
 */

const TIME_ZONE = 'Asia/Shanghai';

/** 2026-11-27 23:10 */
export function timeText(seconds) {
  const value = Number(seconds) || 0;
  if (value <= 0) return '';
  return new Date(value * 1000).toLocaleString('sv-SE', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
}

/** 2026-11-27 */
export function dateText(seconds) {
  const value = Number(seconds) || 0;
  if (value <= 0) return '';
  return new Date(value * 1000).toLocaleDateString('sv-SE', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
}
