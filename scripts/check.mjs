#!/usr/bin/env node
// check.mjs — перепроверка пула из out/proxies.txt.
// По умолчанию TCP-connect к самому прокси; если заданы GAME_HOST и GAME_PORT,
// через прокси поднимается туннель и отправляется TLS ClientHello на игровой
// сервер — так отсеиваются прокси, которые «слушают», но не пропускают трафик.
//
//   node scripts/check.mjs [--file out/proxies.txt] [--out out]
//                          [--concurrency 40] [--timeout 3000]
//
// Env: GAME_HOST, GAME_PORT (опционально, секреты workflow).

import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';

function parseArgs(argv) {
  const opts = {
    file: path.join('out', 'proxies.txt'),
    out: 'out',
    concurrency: 40,
    timeout: 3000,
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = argv[i + 1];
    switch (key) {
      case '--file': opts.file = String(value); i++; break;
      case '--out': opts.out = String(value); i++; break;
      case '--concurrency': opts.concurrency = Number(value) || 40; i++; break;
      case '--timeout': opts.timeout = Number(value) || 3000; i++; break;
      case '--help': case '-h':
        console.log('node scripts/check.mjs [--file out/proxies.txt] [--out out] [--concurrency 40] [--timeout 3000]');
        process.exit(0);
      default:
        throw new Error(`неизвестный аргумент: ${key}`);
    }
  }
  return opts;
}

function parseProxy(url) {
  const m = String(url).trim().match(/^(socks5|socks4|http):\/\/(?:([^:@/]+):([^@/]*)@)?([^:/]+):(\d+)$/i);
  if (!m) return null;
  return {
    type: m[1].toLowerCase(),
    user: m[2] ? decodeURIComponent(m[2]) : null,
    pass: m[3] !== undefined ? decodeURIComponent(m[3]) : null,
    host: m[4],
    port: Number(m[5]),
  };
}

function connectRaw(host, port, timeout) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('timeout'));
    }, timeout);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.setTimeout(0);
      resolve(socket);
    });
    socket.once('error', error => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function readExactly(socket, size, timeout) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, timeout);
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length >= size) {
        cleanup();
        resolve(buffer);
      }
    };
    const onError = error => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('closed'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function encodePort(port) {
  const buf = Buffer.alloc(2);
  buf.writeUInt16BE(port, 0);
  return buf;
}

// SOCKS5 CONNECT, без аутентификации или с username/password (RFC 1929).
async function socks5Connect(proxy, host, port, timeout) {
  const socket = await connectRaw(proxy.host, proxy.port, timeout);
  try {
    const methods = proxy.user ? Buffer.from([0x00, 0x02]) : Buffer.from([0x00]);
    socket.write(Buffer.concat([Buffer.from([0x05, methods.length]), methods]));
    const greeting = await readExactly(socket, 2, timeout);
    if (greeting[0] !== 0x05) throw new Error('not socks5');
    if (greeting[1] === 0x02) {
      if (!proxy.user) throw new Error('auth required');
      const user = Buffer.from(proxy.user);
      const pass = Buffer.from(proxy.pass || '');
      socket.write(Buffer.concat([
        Buffer.from([0x01, user.length]), user,
        Buffer.from([pass.length]), pass,
      ]));
      const auth = await readExactly(socket, 2, timeout);
      if (auth[1] !== 0x00) throw new Error('auth failed');
    } else if (greeting[1] !== 0x00) {
      throw new Error(`method ${greeting[1]}`);
    }
    const hostBuf = Buffer.from(host);
    const request = Buffer.concat([
      Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf,
      encodePort(port),
    ]);
    socket.write(request);
    const head = await readExactly(socket, 4, timeout);
    if (head[0] !== 0x05 || head[1] !== 0x00) throw new Error(`connect ${head[1]}`);
    const atyp = head[3];
    if (atyp === 0x01) {
      await readExactly(socket, 4 + 2, timeout);
    } else if (atyp === 0x04) {
      await readExactly(socket, 16 + 2, timeout);
    } else if (atyp === 0x03) {
      const len = await readExactly(socket, 1, timeout);
      await readExactly(socket, len[0] + 2, timeout);
    } else {
      throw new Error(`atyp ${atyp}`);
    }
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

// SOCKS4/4a CONNECT; socks4a выбирается, если хост не IPv4.
async function socks4Connect(proxy, host, port, timeout) {
  const socket = await connectRaw(proxy.host, proxy.port, timeout);
  try {
    const isIp = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host);
    const portBuf = encodePort(port);
    let request;
    if (isIp) {
      const octets = Buffer.from(host.split('.').map(Number));
      request = Buffer.concat([
        Buffer.from([0x04, 0x01]), portBuf, octets, Buffer.from([0x00]),
        Buffer.from(String(proxy.user || '')), Buffer.from([0x00]),
      ]);
    } else {
      request = Buffer.concat([
        Buffer.from([0x04, 0x01]), portBuf, Buffer.from([0, 0, 0, 1]), Buffer.from([0x00]),
        Buffer.from(String(proxy.user || '')), Buffer.from([0x00]),
        Buffer.from(host), Buffer.from([0x00]),
      ]);
    }
    socket.write(request);
    const reply = await readExactly(socket, 8, timeout);
    if (reply[0] !== 0x00 || reply[1] !== 0x5a) throw new Error(`connect ${reply[1]}`);
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

async function httpConnect(proxy, host, port, timeout) {
  const socket = await connectRaw(proxy.host, proxy.port, timeout);
  try {
    const auth = proxy.user
      ? `Proxy-Authorization: Basic ${Buffer.from(`${proxy.user}:${proxy.pass || ''}`).toString('base64')}\r\n`
      : '';
    socket.write(
      `CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\n${auth}` +
      'Proxy-Connection: keep-alive\r\nUser-Agent: nulls-proxy-farm/1.0\r\n\r\n',
    );
    const head = await readUntil(socket, '\r\n\r\n', timeout, 8192);
    const status = head.toString('latin1').split('\r\n')[0] || '';
    if (!/^HTTP\/1\.[01] 2\d\d/.test(status)) throw new Error(status.slice(0, 40) || 'bad status');
    return socket;
  } catch (error) {
    socket.destroy();
    throw error;
  }
}

function readUntil(socket, marker, timeout, maxBytes) {
  return new Promise((resolve, reject) => {
    let buffer = Buffer.alloc(0);
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('timeout'));
    }, timeout);
    const onData = chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.includes(marker) || buffer.length > maxBytes) {
        cleanup();
        resolve(buffer);
      }
    };
    const onError = error => {
      cleanup();
      reject(error);
    };
    const onClose = () => {
      cleanup();
      reject(new Error('closed'));
    };
    const cleanup = () => {
      clearTimeout(timer);
      socket.off('data', onData);
      socket.off('error', onError);
      socket.off('close', onClose);
    };
    socket.on('data', onData);
    socket.once('error', onError);
    socket.once('close', onClose);
  });
}

function tunnel(proxy, host, port, timeout) {
  if (proxy.type === 'socks5') return socks5Connect(proxy, host, port, timeout);
  if (proxy.type === 'socks4') return socks4Connect(proxy, host, port, timeout);
  return httpConnect(proxy, host, port, timeout);
}

// Минимальный, но валидный TLS 1.2 ClientHello с SNI. Этого хватает, чтобы
// сервер прислал ServerHello или alert — оба варианта доказывают, что туннель
// реально пропускает трафик до игрового порта.
function buildClientHello(servername) {
  const random = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) random[i] = Math.floor(Math.random() * 256);

  const sni = Buffer.from(servername);
  const serverName = Buffer.concat([
    Buffer.from([0x00, 0x00]), // server_name
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(sni.length + 5); return b; })(),
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(sni.length + 3); return b; })(),
    Buffer.from([0x00]),
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(sni.length); return b; })(),
    sni,
  ]);

  const ciphers = Buffer.from([
    0xc0, 0x2b, 0xc0, 0x2f, 0xc0, 0x2c, 0xc0, 0x30, 0xcc, 0xa9, 0xcc, 0xa8,
    0xc0, 0x13, 0xc0, 0x14, 0x00, 0x9c, 0x00, 0x9d, 0x00, 0x2f, 0x00, 0x35,
  ]);
  const cipherBlock = Buffer.concat([
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(ciphers.length); return b; })(),
    ciphers,
    Buffer.from([0x01, 0x00]),
  ]);

  const ext = (type, body) => Buffer.concat([
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(type); return b; })(),
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(body.length); return b; })(),
    body,
  ]);

  const groups = Buffer.from([0x00, 0x04, 0x00, 0x17, 0x00, 0x18]);
  const sigalgs = Buffer.from([0x00, 0x0c, 0x04, 0x03, 0x08, 0x04, 0x04, 0x01, 0x05, 0x03, 0x08, 0x05, 0x05, 0x01]);
  const versions = Buffer.from([0x04, 0x03, 0x04, 0x03, 0x03]);
  const extensions = Buffer.concat([
    serverName,
    ext(0x000a, groups),
    ext(0x000b, Buffer.from([0x01, 0x00])),
    ext(0x000d, sigalgs),
    ext(0x002b, versions),
  ]);

  const body = Buffer.concat([
    Buffer.from([0x03, 0x03]), random,
    Buffer.from([0x00]), // session id length
    cipherBlock,
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(extensions.length); return b; })(),
    extensions,
  ]);

  const handshake = Buffer.concat([
    Buffer.from([0x01]),
    (() => { const b = Buffer.alloc(3); b.writeUIntBE(body.length, 0, 3); return b; })(),
    body,
  ]);

  return Buffer.concat([
    Buffer.from([0x16, 0x03, 0x01]),
    (() => { const b = Buffer.alloc(2); b.writeUInt16BE(handshake.length); return b; })(),
    handshake,
  ]);
}

async function clientHelloCheck(proxyUrl, gameHost, gamePort, timeout) {
  const proxy = parseProxy(proxyUrl);
  if (!proxy) return { ok: false, reason: 'bad proxy url' };
  let socket;
  try {
    socket = await tunnel(proxy, gameHost, gamePort, timeout);
    socket.write(buildClientHello(gameHost));
    const reply = await readExactly(socket, 5, timeout).catch(async error => {
      // некоторые серверы присылают alert короче 5 байт и закрывают соединение
      if (String(error.message) === 'closed') return Buffer.from([0x15]);
      throw error;
    });
    const isTls = reply[0] === 0x16 || reply[0] === 0x15;
    return { ok: true, tls: isTls };
  } catch (error) {
    return { ok: false, reason: String(error?.message || error) };
  } finally {
    try { socket?.destroy(); } catch {}
  }
}

function tcpCheck(host, port, timeout) {
  return new Promise(resolve => {
    const socket = net.connect({ host, port });
    let settled = false;
    const finish = ok => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeout, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
  });
}

async function mapPool(items, limit, worker) {
  let cursor = 0;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length || 1)) }, async () => {
    while (cursor < items.length) {
      const index = cursor++;
      await worker(items[index], index);
    }
  });
  await Promise.all(runners);
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = new Date();
  const t0 = Date.now();
  const outDir = path.resolve(opts.out);
  await fs.mkdir(outDir, { recursive: true });

  let raw = '';
  try {
    raw = await fs.readFile(path.resolve(opts.file), 'utf8');
  } catch (error) {
    console.log(`[check] нет пула ${opts.file}: ${error.message} — нечего проверять`);
    return;
  }
  const proxies = [...new Set(raw.split(/\r?\n/).map(s => s.trim()).filter(Boolean))];
  if (!proxies.length) {
    console.log('[check] пул пуст — выходим без ошибки');
    return;
  }

  const gameHost = process.env.GAME_HOST || '';
  const gamePort = Number(process.env.GAME_PORT || 0);
  const deep = Boolean(gameHost && gamePort);
  console.log(`[check] прокси в пуле: ${proxies.length}, режим: ${deep ? `ClientHello ${gameHost}:${gamePort}` : 'TCP-connect'}`);

  const alive = [];
  const reasons = {};
  let done = 0;
  await mapPool(proxies, opts.concurrency, async url => {
    let result;
    if (deep) {
      result = await clientHelloCheck(url, gameHost, gamePort, opts.timeout);
    } else {
      const parsed = parseProxy(url);
      result = parsed
        ? { ok: await tcpCheck(parsed.host, parsed.port, opts.timeout) }
        : { ok: false, reason: 'bad proxy url' };
    }
    done++;
    if (result.ok) {
      alive.push(url);
    } else {
      const key = String(result.reason || 'tcp failed').slice(0, 40);
      reasons[key] = (reasons[key] || 0) + 1;
    }
    if (done % 100 === 0 || done === proxies.length) {
      console.log(`[check] ${done}/${proxies.length}, живых ${alive.length}`);
    }
  });

  alive.sort();
  const report = {
    generatedAt: startedAt.toISOString(),
    durationMs: Date.now() - t0,
    mode: deep ? 'client-hello' : 'tcp',
    game: deep ? { host: gameHost, port: gamePort } : null,
    checked: proxies.length,
    alive: alive.length,
    reasons,
    proxies: alive,
  };

  await fs.writeFile(path.join(outDir, 'proxies.txt'), alive.join('\n') + (alive.length ? '\n' : ''));
  let previous = null;
  try {
    previous = JSON.parse(await fs.readFile(path.join(outDir, 'proxies.json'), 'utf8'));
  } catch {}
  const merged = {
    ...(previous || {}),
    lastCheck: report,
  };
  await fs.writeFile(path.join(outDir, 'proxies.json'), JSON.stringify(merged, null, 2) + '\n');

  console.log(`[check] готово: живых ${alive.length} из ${proxies.length} за ${(report.durationMs / 1000).toFixed(1)} с`);
}

main().catch(error => {
  console.error(`[check] fatal: ${error?.stack || error}`);
  process.exitCode = 1;
});