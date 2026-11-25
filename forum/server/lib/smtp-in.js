import net from 'node:net';
import { config } from '../config.js';
import { storeIncomingMail } from './mail-store.js';

/**
 * 内置收信 SMTP 服务器：直接监听 25 端口，按 MX 记录收下发给
 * support@mcblockbox.top 的邮件，投递即入库，管理员在「管理后台 → 邮件」查看。
 *
 * 只做「收下来」这一件事：
 * - 只接受配置里的收件地址（默认 support@mcblockbox.top，支持 +tag 别名），
 *   不是发给我们的 RCPT 一律 550，防止被人当开放中继；
 * - 单封上限 SMTP_IN_MAX_BYTES，超了直接 552，不往数据库里灌；
 * - 不做垃圾邮件过滤、不做发信认证（MX 收信本来就没有登录）；
 *   垃圾邮件多的话，按 docs/部署.md 用 Postfix 在前面挡一层再转发进来。
 *
 * 这一层用明文 SMTP（25 端口最常见的入站方式），不提供 STARTTLS。
 */

const state = {
  enabled: false,
  listening: false,
  host: '',
  port: 0,
  addresses: [],
  started_at: 0,
  accepted: 0,
  last_error: '',
};

/** 收件地址归一：去空白、去尖括号、小写 */
function normalizeAddress(value) {
  return String(value || '')
    .trim()
    .replace(/^<|>$/g, '')
    .toLowerCase();
}

/** 收件地址白名单：逗号分隔，默认 support@mcblockbox.top */
function configuredAddresses() {
  const raw = String(config.smtpInAddresses || '')
    .split(',')
    .map(normalizeAddress)
    .filter(Boolean);
  return raw.length ? raw : ['support@mcblockbox.top'];
}

/** support+任意后缀@域名 也认作 support@域名 */
function isForUs(address, allowed) {
  const target = normalizeAddress(address);
  if (allowed.includes(target)) return true;
  const at = target.lastIndexOf('@');
  if (at <= 0) return false;
  const local = target.slice(0, at);
  const plus = local.indexOf('+');
  if (plus > 0) return allowed.includes(`${local.slice(0, plus)}${target.slice(at)}`);
  return false;
}

/** 从 MAIL FROM / RCPT TO 里抠出 <> 中的地址 */
function parsePath(line, keyword) {
  const text = String(line || '').trim();
  const match = new RegExp(`^${keyword}\\s*:\\s*<([^>]*)>`, 'i').exec(text);
  if (!match) return null;
  return match[1].trim();
}

/** DATA 里按行去掉 SMTP 的点号转义 */
function unstuffData(body) {
  const text = body.toString('latin1');
  return Buffer.from(text.replace(/\r\n\.\./g, '\r\n.').replace(/^\.\./, '.'), 'latin1');
}

/** 在已收到的 DATA 字节里找结束标记：\r\n.\r\n，或空正文的 .\r\n */
function findDataEnd(buffer) {
  const index = buffer.indexOf('\r\n.\r\n');
  if (index >= 0) return { bodyEnd: index, restStart: index + 5 };
  if (buffer.length >= 3 && buffer[0] === 0x2e && buffer[1] === 0x0d && buffer[2] === 0x0a) {
    return { bodyEnd: 0, restStart: 3 };
  }
  return null;
}

class Session {
  constructor(socket, options) {
    this.socket = socket;
    this.options = options;
    this.buffer = Buffer.alloc(0);
    this.mode = 'command';
    this.data = Buffer.alloc(0);
    this.mailFrom = '';
    this.mailSeen = false;
    this.recipients = [];
    this.messages = 0;
    this.greeted = false;
    this.closed = false;

    socket.setTimeout(options.timeoutMs, () => {
      this.reply('421 4.4.2 连接超时，请稍后重试');
      this.endGracefully();
    });
    socket.on('data', (chunk) => {
      if (this.closed) return;
      this.buffer = Buffer.concat([this.buffer, chunk]);
      this.drain();
    });
    socket.on('error', () => this.close());
    socket.on('close', () => {
      this.closed = true;
    });
  }

  start() {
    this.reply(`220 ${this.options.banner} ESMTP BlockBox`);
  }

  reply(line) {
    if (this.closed || this.socket.destroyed) return;
    this.socket.write(`${line}\r\n`);
  }

  multi(lines) {
    if (this.closed || this.socket.destroyed) return;
    this.socket.write(`${lines.join('\r\n')}\r\n`);
  }

  close() {
    this.closed = true;
    try {
      this.socket.destroy();
    } catch {
      /* ignore */
    }
  }

  /** 说完最后一句话再正常关闭：让 421 / 552 的响应先发出去 */
  endGracefully() {
    this.closed = true;
    try {
      this.socket.end();
    } catch {
      /* ignore */
    }
  }

  resetEnvelope() {
    this.mailFrom = '';
    this.mailSeen = false;
    this.recipients = [];
  }

  /** 命令阶段：按行读，碰到 DATA 切到正文阶段 */
  drain() {
    if (this.mode === 'data') {
      this.drainData();
      return;
    }
    for (;;) {
      const index = this.buffer.indexOf('\r\n');
      if (index < 0) {
        // 单行命令也不能无限长，避免恶意连接把内存撑爆
        if (this.buffer.length > 4096) {
          this.reply('500 5.5.2 命令行过长');
          this.close();
        }
        return;
      }
      const line = this.buffer.subarray(0, index).toString('utf8');
      this.buffer = this.buffer.subarray(index + 2);
      this.handleCommand(line);
      if (this.closed) return;
      if (this.mode === 'data') {
        if (this.buffer.length) this.drainData();
        return;
      }
    }
  }

  handleCommand(rawLine) {
    const line = String(rawLine || '').trim();
    if (!line) {
      this.reply('500 5.5.2 空命令');
      return;
    }
    const space = line.indexOf(' ');
    const verb = (space >= 0 ? line.slice(0, space) : line).toUpperCase();
    const rest = space >= 0 ? line.slice(space + 1).trim() : '';

    if (verb === 'EHLO' || verb === 'HELO') {
      this.greeted = true;
      this.resetEnvelope();
      if (verb === 'HELO') {
        this.reply(`250 ${this.options.banner}`);
        return;
      }
      this.multi([
        `250-${this.options.banner}`,
        `250-SIZE ${this.options.maxBytes}`,
        '250-8BITMIME',
        '250 HELP',
      ]);
      return;
    }

    if (verb === 'MAIL') {
      if (!this.greeted) {
        this.reply('503 5.5.1 请先 EHLO / HELO');
        return;
      }
      const path = parsePath(line, 'MAIL\\s+FROM');
      if (path === null) {
        this.reply('501 5.5.2 发件人格式应为 MAIL FROM:<地址>');
        return;
      }
      const sizeMatch = /\bSIZE=(\d+)/i.exec(line);
      if (sizeMatch && Number(sizeMatch[1]) > this.options.maxBytes) {
        this.reply(`552 5.3.4 邮件超过大小上限（${this.options.maxBytes} 字节）`);
        return;
      }
      this.resetEnvelope();
      this.mailFrom = path;
      this.mailSeen = true;
      this.reply('250 2.1.0 发件人已接受');
      return;
    }

    if (verb === 'RCPT') {
      if (!this.mailSeen) {
        this.reply('503 5.5.1 请先 MAIL FROM');
        return;
      }
      const path = parsePath(line, 'RCPT\\s+TO');
      if (path === null || !path) {
        this.reply('501 5.5.2 收件人格式应为 RCPT TO:<地址>');
        return;
      }
      if (this.recipients.length >= 50) {
        this.reply('452 4.5.3 收件人太多');
        return;
      }
      if (!isForUs(path, this.options.addresses)) {
        this.reply('550 5.1.1 这里不收这个地址的邮件');
        return;
      }
      this.recipients.push(normalizeAddress(path));
      this.reply('250 2.1.5 收件人已接受');
      return;
    }

    if (verb === 'DATA') {
      if (!this.mailSeen) {
        this.reply('503 5.5.1 请先 MAIL FROM');
        return;
      }
      if (!this.recipients.length) {
        this.reply('503 5.5.1 请先 RCPT TO');
        return;
      }
      this.mode = 'data';
      this.data = Buffer.alloc(0);
      this.reply('354 请开始发送邮件正文，以 <CRLF>.<CRLF> 结束');
      return;
    }

    if (verb === 'RSET') {
      this.resetEnvelope();
      this.mode = 'command';
      this.data = Buffer.alloc(0);
      this.reply('250 2.0.0 已重置');
      return;
    }

    if (verb === 'NOOP') {
      this.reply('250 2.0.0 OK');
      return;
    }

    if (verb === 'QUIT') {
      this.reply('221 2.0.0 Bye');
      this.close();
      return;
    }

    if (verb === 'VRFY') {
      this.reply('252 2.0.0 无法验证地址，但会尝试投递');
      return;
    }

    if (verb === 'HELP') {
      this.reply('214 2.0.0 只支持收信：EHLO / MAIL / RCPT / DATA / RSET / NOOP / QUIT');
      return;
    }

    if (verb === 'STARTTLS' || verb === 'AUTH') {
      this.reply('502 5.5.1 这台收信服务器不支持该命令');
      return;
    }

    this.reply('500 5.5.2 不认识这条命令');
  }

  /** 正文阶段：一直收到 <CRLF>.<CRLF>，超限直接断开，不污染数据库 */
  drainData() {
    this.data = Buffer.concat([this.data, this.buffer]);
    this.buffer = Buffer.alloc(0);

    const end = findDataEnd(this.data);
    if (!end) {
      if (this.data.length > this.options.maxBytes) {
        this.reply(`552 5.3.4 邮件超过大小上限（${this.options.maxBytes} 字节）`);
        this.endGracefully();
      }
      return;
    }

    const body = this.data.subarray(0, end.bodyEnd);
    const rest = this.data.subarray(end.restStart);
    this.data = Buffer.alloc(0);
    this.mode = 'command';

    if (body.length > this.options.maxBytes) {
      this.reply(`552 5.3.4 邮件超过大小上限（${this.options.maxBytes} 字节）`);
      this.resetEnvelope();
    } else {
      this.finishMessage(body);
    }

    // 同一个连接里客户端可能接着发下一封（流水线），剩下的命令继续处理
    this.buffer = Buffer.from(rest);
    if (this.buffer.length) this.drain();
  }

  finishMessage(body) {
    // 一个连接最多收 100 封，避免被当成批量投递通道
    this.messages += 1;
    if (this.messages > 100) {
      this.reply('421 4.7.0 同一个连接的邮件太多，请分开连接投递');
      this.endGracefully();
      return;
    }
    const to = this.recipients[0] || '';
    try {
      const result = storeIncomingMail(unstuffData(body), {
        mailbox: 'smtp',
        envelopeFrom: this.mailFrom,
        envelopeTo: to,
        maxBodyBytes: this.options.maxBodyBytes,
      });
      state.accepted += 1;
      this.reply(`250 2.0.0 Ok: queued as ${result.id}`);
      console.log(
        `[论坛] 收到邮件：${this.mailFrom || '(空发件人)'} → ${to}，${body.length} 字节` +
          (result.duplicate ? '（重复邮件，已忽略）' : ''),
      );
    } catch (error) {
      console.error('[论坛] 邮件入库失败：', error instanceof Error ? error.message : error);
      this.reply('451 4.3.0 服务器暂时无法处理，请稍后再试');
    } finally {
      this.resetEnvelope();
    }
  }
}

/** 收信服务状态：后台「邮件」页展示是否在监听 */
export function smtpInStatus() {
  return { ...state, addresses: [...state.addresses] };
}

/**
 * 启动收信 SMTP 服务。SMTP_IN_ENABLED=1 才启动；端口被 Postfix 占用、
 * 或非 root 监听 25 端口时，会在日志里给出明确提示。
 * @returns {import('node:net').Server|null}
 */
export function startSmtpInbound() {
  state.enabled = Boolean(config.smtpInEnabled);
  if (!config.smtpInEnabled) return null;

  const addresses = configuredAddresses();
  const options = {
    addresses,
    banner: config.smtpInBanner || 'mcblockbox.top',
    maxBytes: Math.max(65536, Number(config.smtpInMaxBytes) || 20 * 1024 * 1024),
    maxBodyBytes: config.mailInboxMaxBodyBytes,
    timeoutMs: Math.max(30, Number(config.smtpInTimeoutSeconds) || 300) * 1000,
  };

  state.addresses = addresses;
  state.host = config.smtpInHost;
  state.port = config.smtpInPort;

  const server = net.createServer((socket) => {
    const session = new Session(socket, options);
    session.start();
  });
  server.maxConnections = Math.max(1, Number(config.smtpInMaxConnections) || 50);

  server.on('error', (error) => {
    state.listening = false;
    state.last_error = error instanceof Error ? error.message : String(error);
    if (error && error.code === 'EADDRINUSE') {
      console.error(
        `[论坛] 收信服务没能启动：${config.smtpInPort} 端口被占用（可能已经装了 Postfix）。` +
          '停掉占用端口的服务，或把 SMTP_IN_PORT 改成别的端口再让 Postfix 转发过来。',
      );
    } else if (error && error.code === 'EACCES') {
      console.error(
        `[论坛] 收信服务没能启动：没有权限监听 ${config.smtpInPort} 端口。` +
          '25 端口需要 root 或 CAP_NET_BIND_SERVICE，具体见 docs/部署.md「服务器直接收信」。',
      );
    } else {
      console.error('[论坛] 收信服务出错：', state.last_error);
    }
  });

  server.listen(config.smtpInPort, config.smtpInHost, () => {
    state.listening = true;
    state.started_at = Math.floor(Date.now() / 1000);
    state.last_error = '';
    console.log(
      `[论坛] 收信服务已启动：smtp://${config.smtpInHost}:${config.smtpInPort}，` +
        `接收 ${addresses.join('、')} 的来信`,
    );
  });

  return server;
}
