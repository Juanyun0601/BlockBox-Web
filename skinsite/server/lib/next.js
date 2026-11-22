import { config } from '../config.js';

/**
 * 允许的登录回跳：只接受本站相对路径 / 配置白名单，防止被拿来做开放重定向。
 * 放在独立模块里，避免 auth.js ↔ oauth.js 互相 import 形成环。
 */
export function safeNext(value, fallback = '/') {
  const raw = String(value || '').trim();
  if (!raw) return fallback;
  if (raw.startsWith('/') && !raw.startsWith('//') && !raw.includes('\\')) return raw;
  if (config.loginNextAllow.some((origin) => raw === origin || raw.startsWith(`${origin}/`))) return raw;
  return fallback;
}
