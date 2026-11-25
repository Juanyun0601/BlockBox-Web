import { Buffer } from 'node:buffer';

/**
 * 最小 MIME 邮件解析（零第三方依赖）。
 *
 * 只做「收信」需要的部分：解码 RFC 2047 标题、multipart、base64 / quoted-printable、
 * 常见字符集（UTF-8 / GBK / Big5 …），抽出纯文本、HTML 与附件清单。
 * 不试图还原邮件的每一个细节（内嵌图片、加密签名等一律当附件或忽略），
 * 用户发来什么都能落到后台，解析不了也不会丢信。
 */

/** 按第一个空行拆头部与正文：兼容 CRLF / LF 两种换行 */
export function splitHeaders(raw) {
  let index = raw.indexOf('\r\n\r\n');
  let sep = 4;
  if (index < 0) {
    index = raw.indexOf('\n\n');
    sep = 2;
  }
  if (index < 0) return { headerText: raw.toString('utf8'), body: Buffer.alloc(0) };
  return { headerText: raw.subarray(0, index).toString('utf8'), body: raw.subarray(index + sep) };
}

/** 头部折叠行还原后按「第一个冒号」拆成对象（同名头只留第一个） */
export function parseHeaders(text) {
  const headers = Object.create(null);
  const unfolded = String(text || '').replace(/\r?\n[ \t]+/g, ' ');
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const name = line.slice(0, colon).trim().toLowerCase();
    if (!name || name in headers) continue;
    headers[name] = line.slice(colon + 1).trim();
  }
  return headers;
}

/** 字符集归一：Node 的 TextDecoder 不认 gb2312 这个名字，统一走 gb18030 超集 */
function charsetLabel(charset) {
  const value = String(charset || '')
    .trim()
    .replace(/^["']|["']$/g, '')
    .toLowerCase();
  if (!value) return 'utf-8';
  if (value === 'utf8' || value === 'utf-8') return 'utf-8';
  if (value === 'gb2312' || value === 'gbk' || value === 'gb18030') return 'gb18030';
  if (value === 'big5-hkscs') return 'big5';
  return value;
}

/** 按字符集把字节解成文本；解不了就退回 UTF-8，绝不抛错 */
export function decodeBuffer(buffer, charset = 'utf-8') {
  try {
    return new TextDecoder(charsetLabel(charset), { fatal: false }).decode(buffer);
  } catch {
    return Buffer.from(buffer).toString('utf8');
  }
}

/** RFC 2047 的 =?UTF-8?B?…?= / =?GBK?Q?…?= 编码字解码（可能一行里混着好几段） */
export function decodeWords(value) {
  const text = String(value || '');
  if (!text.includes('=?')) return text;
  return text.replace(/=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g, (whole, charset, encoding, data) => {
    try {
      const raw =
        encoding.toLowerCase() === 'b'
          ? Buffer.from(data, 'base64')
          : Buffer.from(
              data
                .replace(/_/g, ' ')
                .replace(/=([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16))),
              'latin1',
            );
      return decodeBuffer(raw, charset);
    } catch {
      return whole;
    }
  });
}

/** 解析 Content-Type：返回 { type, subtype, full, params } */
export function parseContentType(value) {
  const text = String(value || '');
  const [main, ...rest] = text.split(';');
  const full = main.trim().toLowerCase();
  const slash = full.indexOf('/');
  const params = Object.create(null);
  for (const item of rest) {
    const eq = item.indexOf('=');
    if (eq < 0) continue;
    let val = item.slice(eq + 1).trim();
    if (val.startsWith('"') && val.endsWith('"')) val = val.slice(1, -1).replace(/\\(.)/g, '$1');
    params[item.slice(0, eq).trim().toLowerCase()] = val;
  }
  return {
    full,
    type: slash >= 0 ? full.slice(0, slash) : full,
    subtype: slash >= 0 ? full.slice(slash + 1) : '',
    params,
  };
}

/** quoted-printable：软换行直接吃掉，=XX 还原成字节 */
function decodeQuotedPrintable(buffer) {
  const bytes = [];
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (byte === 0x3d /* = */) {
      if (buffer[i + 1] === 0x0d && buffer[i + 2] === 0x0a) {
        i += 2;
        continue;
      }
      if (buffer[i + 1] === 0x0a) {
        i += 1;
        continue;
      }
      const hex = String.fromCharCode(buffer[i + 1] || 0, buffer[i + 2] || 0);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        bytes.push(parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    bytes.push(byte);
  }
  return Buffer.from(bytes);
}

/** 按 Content-Transfer-Encoding 解开正文 */
export function decodeTransfer(buffer, transferEncoding) {
  const encoding = String(transferEncoding || '')
    .trim()
    .toLowerCase();
  if (encoding === 'base64') {
    const text = buffer.toString('latin1').replace(/[^A-Za-z0-9+/=]/g, '');
    try {
      return Buffer.from(text, 'base64');
    } catch {
      return buffer;
    }
  }
  if (encoding === 'quoted-printable') return decodeQuotedPrintable(buffer);
  return buffer;
}

/** 拆 multipart：按边界切成若干段（latin1 与字节一一对应，二进制附件也安全） */
function splitMultipart(body, boundary) {
  const text = body.toString('latin1');
  const marker = `--${boundary}`;
  const pieces = text.split(marker);
  const parts = [];
  for (let i = 1; i < pieces.length; i += 1) {
    let piece = pieces[i];
    // 结束边界：--boundary--
    if (piece.startsWith('--')) break;
    if (piece.startsWith('\r\n')) piece = piece.slice(2);
    else if (piece.startsWith('\n')) piece = piece.slice(1);
    // 去掉下一段边界前的换行
    if (piece.endsWith('\r\n')) piece = piece.slice(0, -2);
    else if (piece.endsWith('\n')) piece = piece.slice(0, -1);
    parts.push(Buffer.from(piece, 'latin1'));
  }
  return parts;
}

/** 邮件地址头：「名字 <a@b>」或裸地址 */
export function parseAddress(value) {
  const text = String(value || '').trim();
  const bracket = text.lastIndexOf('<');
  if (bracket >= 0) {
    const name = text
      .slice(0, bracket)
      .trim()
      .replace(/^["']|["']$/g, '');
    const address = text
      .slice(bracket + 1)
      .replace(/>[\s\S]*$/, '')
      .trim();
    return { name: decodeWords(name), address };
  }
  return { name: '', address: text };
}

/**
 * 解析整封邮件。
 * @param {Buffer} raw 原始 MIME 字节
 * @returns {{subject:string, from:{name:string,address:string}, to:string, date:number,
 *            messageId:string, text:string, html:string,
 *            attachments:Array<{name:string,size:number,type:string}>}}
 */
export function parseMessage(raw) {
  const { headerText, body } = splitHeaders(raw);
  const headers = parseHeaders(headerText);
  const result = {
    subject: decodeWords(headers.subject || '').trim() || '(无主题)',
    from: parseAddress(headers.from),
    to: decodeWords(headers.to || ''),
    date: 0,
    messageId: String(headers['message-id'] || '')
      .replace(/^\s*<|>\s*$/g, '')
      .trim(),
    text: '',
    html: '',
    attachments: [],
  };

  const timestamp = Date.parse(headers.date || '');
  if (Number.isFinite(timestamp)) result.date = Math.floor(timestamp / 1000);

  const textParts = [];
  const htmlParts = [];

  const walk = (partBuffer, contentTypeHeader, dispositionHeader, depth) => {
    if (depth > 10 || partBuffer.length === 0) return;
    const { headerText: partHeaderText, body: partBody } = splitHeaders(partBuffer);
    // 最外层已经拆过头部了：parts 里每一段都自带头部
    const partHeaders = parseHeaders(partHeaderText);
    const contentType = parseContentType(contentTypeHeader || partHeaders['content-type'] || 'text/plain');
    const disposition = parseContentType(dispositionHeader || partHeaders['content-disposition'] || '');
    const charset = contentType.params.charset || 'utf-8';
    const filename = decodeWords(contentType.params.name || disposition.params.filename || '').trim();
    const isAttachment =
      disposition.type === 'attachment' ||
      (!!filename && contentType.type !== 'text') ||
      (disposition.type === 'inline' && !!filename && contentType.type !== 'text');

    if (contentType.type === 'multipart') {
      const boundary = contentType.params.boundary;
      if (!boundary) return;
      for (const piece of splitMultipart(partBody, boundary)) {
        walk(piece, undefined, undefined, depth + 1);
      }
      return;
    }

    const decoded = decodeTransfer(partBody, partHeaders['content-transfer-encoding']);

    if (isAttachment || (filename && contentType.type === 'text' && disposition.type === 'attachment')) {
      result.attachments.push({
        name: filename || '附件',
        size: decoded.length,
        type: contentType.full || 'application/octet-stream',
      });
      return;
    }

    if (contentType.full === 'text/plain' || (contentType.type === 'text' && contentType.subtype === 'plain')) {
      textParts.push(decodeBuffer(decoded, charset));
      return;
    }
    if (contentType.full === 'text/html' || (contentType.type === 'text' && contentType.subtype === 'html')) {
      htmlParts.push(decodeBuffer(decoded, charset));
      return;
    }
    if (contentType.type === 'text') {
      // 其他 text/*（calendar 等）当正文文本收着，别丢
      textParts.push(decodeBuffer(decoded, charset));
      return;
    }
    // 图片、压缩包等：只有带文件名的才算附件；内嵌资源没有名字的忽略
    if (filename) {
      result.attachments.push({
        name: filename,
        size: decoded.length,
        type: contentType.full || 'application/octet-stream',
      });
    }
  };

  const rootType = parseContentType(headers['content-type'] || 'text/plain');
  if (rootType.type === 'multipart' && rootType.params.boundary) {
    for (const piece of splitMultipart(body, rootType.params.boundary)) {
      walk(piece, undefined, undefined, 1);
    }
  } else {
    const decoded = decodeTransfer(body, headers['content-transfer-encoding']);
    if (rootType.full === 'text/html') {
      htmlParts.push(decodeBuffer(decoded, rootType.params.charset || 'utf-8'));
    } else if (rootType.type === 'text' || !rootType.full) {
      textParts.push(decodeBuffer(decoded, rootType.params.charset || 'utf-8'));
    } else if (rootType.full) {
      result.attachments.push({
        name: decodeWords(rootType.params.name || '附件'),
        size: decoded.length,
        type: rootType.full,
      });
    }
  }

  result.text = textParts.join('\n\n').trim();
  result.html = htmlParts.join('\n').trim();
  // 只有 HTML 的邮件：纯文本给个截断版本，后台列表/搜索也能看到点内容
  if (!result.text && result.html) {
    result.text = result.html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&quot;/gi, '"')
      .replace(/\s+/g, ' ')
      .trim();
  }

  return result;
}
