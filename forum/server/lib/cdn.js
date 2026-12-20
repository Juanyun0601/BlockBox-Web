import { config } from '../config.js';

/**
 * CDN：论坛的公开资源（/assets/ 下的页面脚本样式、/uploads/ 下的图片）
 * 换成 CDN 域名去加载，论坛进程只管接口和页面本身。
 * 没配 CDN_BASE 时这里的函数都是空操作，行为和原来完全一样。
 *
 * 注意接口和数据库里一律保留站内相对路径，只在发 HTML 时改写，
 * 这样换 CDN 域名、以后把图片挪去对象存储，都不用动老内容。
 */

export const cdnBase = config.cdnBase;

/**
 * 给页面里所有内联 <script> 补上本次请求的 CSP nonce（外链 src= 的原样不动）。
 * 页面里已经写死 nonce 的跳过，避免重复。
 */
function addScriptNonce(html, nonce) {
  if (!nonce) return html;
  return html.replace(/<script(?![^>]*\bsrc\s*=)(?![^>]*\bnonce\s*=)([^>]*)>/gi, (match, attrs) => {
    // 防止属性里带奇怪的换行把 nonce 拼坏：nonce 本身是 base64，安全
    return `<script nonce="${nonce}"${attrs}>`;
  });
}

/**
 * 页面 HTML 发出前改写：
 * 1. <link href="/assets/…">、<script src="/assets/…">、图片地址等改走 CDN；
 * 2. 把 CDN 域名注入给前端，core.js 拿它拼正文图片、头像这些地址；
 * 3. 把登录回跳 allowlist 注入给前端（LOGIN_NEXT_ALLOW），登录页据此放行外部 next；
 * 4. 给内联脚本补 CSP nonce（强制 CSP 靠它放行页面自己的主题 / 页面脚本）。
 * 改写只发生在内存里，磁盘上的 HTML 不动；没配 CDN 时只做第 3、4 步。
 */
export function rewritePageHtml(html, nonce = '') {
  const source = String(html == null ? '' : html);
  const allow = Array.isArray(config.loginNextAllow) ? config.loginNextAllow : [];
  // JSON 里的 < 转义掉：配置里就算有人塞了 </script> 也提前闭合不了脚本块
  const safeJson = (value) => JSON.stringify(value).replace(/</g, '\\u003c');
  const bootParts = [`window.__BBF_LOGIN_NEXT_ALLOW__=${safeJson(allow)};`];
  if (cdnBase) bootParts.push(`window.__BBF_CDN__=${safeJson(cdnBase)};`);
  const nonceAttr = nonce ? ` nonce="${nonce}"` : '';
  const boot = `<script${nonceAttr}>${bootParts.join('')}</script>`;
  const original = cdnBase
    ? source.replace(/(\s(?:href|src)=["'])\/(assets|uploads)\//g, `$1${cdnBase}/$2/`)
    : source;
  const rewritten = addScriptNonce(original, nonce);
  if (rewritten.includes('</head>')) return rewritten.replace('</head>', `  ${boot}\n</head>`);
  return boot + rewritten;
}
