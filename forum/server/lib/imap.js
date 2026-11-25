import net from 'node:net';
import tls from 'node:tls';

/**
 * 最小 IMAP 收信客户端（node:net / node:tls，零第三方依赖）。
 *
 * 只实现收信需要的几条命令：LOGIN / SELECT / UID SEARCH / UID FETCH / UID STORE / LOGOUT。
 * 默认隐式 TLS（993）；端口 143 的明文连接会尝试 STARTTLS 升级，
 * 连本机回环地址时自动信任自签名证书。
 *
 * 返回给调用方的只有每封邮件的原始 MIME 字节，解析交给 mime.js。
 */

export class ImapError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImapError';
  }
}

const CRLF_BUFFER = Buffer.from('\r\n');

/** 把命令参数包成 IMAP 引号字符串 */
function quote(value) {
  return `"${String(value ?? '').replace(/([\\"])/g, '\\$1')}"`;
}

/**
 * 顺序读取 IMAP 响应：按行读，遇到行尾的 {N} 就接着读 N 字节字面量。
 * 全部命令都是串行发起的，所以这里只需要一个消费者。
 */
class Reader {
  constructor(socket) {
    this.socket = socket;
    this.buffer = Buffer.alloc(0);
    this.error = null;
    this.waiter = null;
    this.onData = (chunk) => {
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.wake();
    };
    this.onError = (error) => this.fail(error);
    this.onClose = () => this.fail(new ImapError('IMAP 连接已关闭'));
    socket.on('data', this.onData);
    socket.on('error', this.onError);
    socket.on('close', this.onClose);
  }

  detach() {
    this.socket.removeListener('data', this.onData);
    this.socket.removeListener('error', this.onError);
    this.socket.removeListener('close', this.onClose);
  }

  wake() {
    if (!this.waiter) return;
    const waiter = this.waiter;
    this.waiter = null;
    waiter.resolve();
  }

  fail(error) {
    this.error = error;
    if (!this.waiter) return;
    const waiter = this.waiter;
    this.waiter = null;
    waiter.reject(error);
  }

  more() {
    if (this.error) return Promise.reject(this.error);
    return new Promise((resolve, reject) => {
      this.waiter = { resolve, reject };
    });
  }

  async readLine() {
    for (;;) {
      const index = this.buffer.indexOf(CRLF_BUFFER);
      if (index >= 0) {
        const line = this.buffer.subarray(0, index).toString('latin1');
        this.buffer = this.buffer.subarray(index + 2);
        return line;
      }
      await this.more();
    }
  }

  async readExact(size) {
    while (this.buffer.length < size) await this.more();
    const data = this.buffer.subarray(0, size);
    this.buffer = this.buffer.subarray(size);
    return data;
  }
}

/** 等套接字连上（TLS 用 secureConnect，明文用 connect） */
function waitConnected(socket, event) {
  return new Promise((resolve, reject) => {
    if (event === 'connect' && socket.connecting === false) {
      resolve();
      return;
    }
    const onReady = () => {
      socket.removeListener('error', onError);
      resolve();
    };
    const onError = (error) => {
      socket.removeListener(event, onReady);
      reject(error);
    };
    socket.once(event, onReady);
    socket.once('error', onError);
  });
}

class ImapClient {
  constructor(socket, options) {
    this.socket = socket;
    this.options = options;
    this.reader = new Reader(socket);
    this.tagSeq = 0;
  }

  attach(socket) {
    this.socket = socket;
    this.reader = new Reader(socket);
  }

  nextTag() {
    this.tagSeq += 1;
    return `A${String(this.tagSeq).padStart(4, '0')}`;
  }

  /** 发一条命令，读到同名 tagged 响应为止；字面量随响应返回。label 用于报错，默认就是命令本身 */
  async command(text, label = text) {
    const tag = this.nextTag();
    this.socket.write(`${tag} ${text}\r\n`);
    const lines = [];
    let literal = null;
    for (;;) {
      const line = await this.reader.readLine();
      lines.push(line);
      const literalMatch = /\{(\d+)\}$/.exec(line);
      if (literalMatch) {
        literal = await this.reader.readExact(Number(literalMatch[1]));
        continue;
      }
      if (line.startsWith(`${tag} `)) {
        const status = line
          .slice(tag.length + 1)
          .trim()
          .split(/\s+/)[0]
          .toUpperCase();
        if (status !== 'OK' && status !== 'PREAUTH') {
          throw new ImapError(`${label} 被服务器拒绝：${line.slice(tag.length + 1)}`);
        }
        return { lines, literal };
      }
    }
  }

  async login(user, pass) {
    // 失败信息里绝不能带出密码：label 固定写「登录」，不回显 LOGIN 命令原文
    await this.command(`LOGIN ${quote(user)} ${quote(pass)}`, '登录');
    // 163 / 126 等国内邮箱要求客户端报上身份，不认就直接拒绝登录；
    // 不支持 ID 的服务器会回 BAD，忽略即可（tagged 响应已消费，协议不会乱）
    try {
      await this.command(
        'ID ("name" "BlockBox" "version" "1.0" "vendor" "BlockBox" "support-email" "support@mcblockbox.top")',
        '客户端标识（ID）',
      );
    } catch {
      /* 服务器不支持 ID：没关系 */
    }
  }

  async select(mailbox) {
    await this.command(`SELECT ${quote(mailbox)}`);
  }

  /** 收件箱里所有邮件的 UID（升序） */
  async searchAll() {
    const { lines } = await this.command('UID SEARCH ALL');
    const uids = [];
    for (const line of lines) {
      if (!/^\*\s+SEARCH\b/i.test(line)) continue;
      for (const token of line.slice(line.indexOf('SEARCH') + 6).trim().split(/\s+/)) {
        const uid = Number(token);
        if (Number.isInteger(uid) && uid > 0) uids.push(uid);
      }
    }
    uids.sort((a, b) => a - b);
    return uids;
  }

  /** 取一封邮件的原始 MIME 内容（BODY.PEEK[] 不改动已读标记） */
  async fetchRaw(uid) {
    const { literal } = await this.command(`UID FETCH ${uid} (UID BODY.PEEK[])`);
    if (!literal) throw new ImapError(`没有取到第 ${uid} 封邮件的内容`);
    return literal;
  }

  /** 标记已读：后台已经收下了，邮箱里就不用再挂着未读 */
  async markSeen(uid) {
    await this.command(`UID STORE ${uid} +FLAGS (\\Seen)`);
  }

  async logout() {
    try {
      await this.command('LOGOUT');
    } catch {
      /* 服务器已经断开就算了 */
    } finally {
      this.close();
    }
  }

  close() {
    this.reader.detach();
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
  }

  /** 明文连接（143）：按 RFC 2595 升级到 TLS，升级后重建读取器 */
  async startTls(tlsOptions) {
    await this.command('STARTTLS');
    const raw = this.socket;
    this.reader.detach();
    const secureSocket = tls.connect({ socket: raw, ...tlsOptions });
    await waitConnected(secureSocket, 'secureConnect');
    secureSocket.setTimeout(this.options.timeoutMs, () => {
      secureSocket.destroy(new ImapError('IMAP 服务器响应超时'));
    });
    this.attach(secureSocket);
  }
}

/**
 * 连上 IMAP 服务器（不登录）。
 * @param {{host:string, port:number, secure:boolean, allowSelfSigned:boolean,
 *          servername?:string, timeoutMs?:number}} options
 */
export async function openImap(options) {
  const host = options.host;
  const port = options.port || (options.secure ? 993 : 143);
  const timeoutMs = options.timeoutMs || 20_000;
  const loopback = ['127.0.0.1', '::1', 'localhost'].includes(host);
  const rejectUnauthorized = !(loopback || options.allowSelfSigned);
  const tlsOptions = {
    host,
    servername: options.servername || host,
    rejectUnauthorized,
  };

  const socket = options.secure
    ? tls.connect({ ...tlsOptions, port })
    : net.connect({ host, port });
  socket.setTimeout(timeoutMs, () => {
    socket.destroy(new ImapError('IMAP 服务器响应超时'));
  });

  await waitConnected(socket, options.secure ? 'secureConnect' : 'connect');

  const client = new ImapClient(socket, { timeoutMs });
  const greeting = await client.reader.readLine();
  if (!/^\*\s+(OK|PREAUTH)/i.test(greeting)) {
    client.close();
    throw new ImapError(`IMAP 服务器问候异常：${greeting.slice(0, 120)}`);
  }
  if (!options.secure) {
    // 143 端口先看服务器支不支持 STARTTLS：支持就升级，不支持才继续明文
    // （只在管理员显式把 IMAP_SECURE 设成 0 时才会走到这里，本机自测常用）
    const capabilities = await client.command('CAPABILITY').catch(() => null);
    const supportsStartTls =
      capabilities &&
      capabilities.lines.some((line) => /^\*\s+CAPABILITY\b/i.test(line) && /\bSTARTTLS\b/i.test(line));
    if (supportsStartTls) {
      try {
        await client.startTls(tlsOptions);
      } catch (error) {
        client.close();
        throw error;
      }
    }
  }
  return client;
}
