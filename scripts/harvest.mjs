#!/usr/bin/env node
// harvest.mjs — сбор публичных прокси-списков, нормализация, дедупликация и
// TCP-проверка. Node 20+, внешних зависимостей нет.
//
//   node scripts/harvest.mjs [--limit 200] [--concurrency 40] [--timeout 3000]
//                            [--out out] [--download-concurrency 8]
//
// Пишет out/proxies.txt (proto://host:port, только живые) и out/proxies.json
// (timestamp, статистика по источникам и протоколам).

import net from 'node:net';
import fs from 'node:fs/promises';
import path from 'node:path';

const SOURCES = [
  // --- socks5 ---
  ['proxifly-socks5', 'socks5', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks5/data.txt'],
  ['monosans-socks5', 'socks5', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt'],
  ['monosans-all', 'socks5', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/all.txt'],
  ['proxifly-all', 'socks5', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt'],
  ['speedx-socks5', 'socks5', 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt'],
  ['hookzof-socks5', 'socks5', 'https://raw.githubusercontent.com/hookzof/socks5_list/master/proxy.txt'],
  ['jetkai-socks5', 'socks5', 'https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-socks5.txt'],
  ['roosterkid-socks5', 'socks5', 'https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS5_RAW.txt'],
  ['mmpx12-socks5', 'socks5', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/socks5.txt'],
  ['elliott-socks5', 'socks5', 'https://raw.githubusercontent.com/elliottophellia/proxylist/master/results/socks5/global/socks5_checked.txt'],
  ['zloi-socks5', 'socks5', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks5.txt'],
  ['shiftytr-socks5', 'socks5', 'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/socks5.txt'],
  ['prxchk-socks5', 'socks5', 'https://raw.githubusercontent.com/prxchk/proxy-list/main/socks5.txt'],
  ['vakhov-socks5', 'socks5', 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks5.txt'],
  ['aliilapro-socks5', 'socks5', 'https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/socks5.txt'],
  ['murongpig-socks5', 'socks5', 'https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/socks5.txt'],
  ['rdavydov-socks5', 'socks5', 'https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/socks5.txt'],
  ['b4rc0de-socks5', 'socks5', 'https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/SOCKS5.txt'],
  ['zevtyardt-socks5', 'socks5', 'https://raw.githubusercontent.com/zevtyardt/proxy-list/main/socks5.txt'],
  ['zaeem20-socks5', 'socks5', 'https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/socks5.txt'],
  ['openproxylist-socks5', 'socks5', 'https://api.openproxylist.xyz/socks5.txt'],
  ['proxyscrape-github-socks5', 'socks5', 'https://raw.githubusercontent.com/proxyscrape/free-proxy-list/main/proxies/protocols/socks5/data.txt'],
  ['iplocate-socks5', 'socks5', 'https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/socks5.txt'],
  ['anonym0us-socks5', 'socks5', 'https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/socks5_proxies.txt'],
  ['proxyspace-socks5', 'socks5', 'https://proxyspace.pro/socks5.txt'],
  ['proxyscrape-socks5', 'socks5', 'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=socks5&proxy_format=ipport&format=text'],
  ['geonode-socks5', 'socks5', 'https://proxylist.geonode.com/api/proxy-list?limit=500&page=1&sort_by=lastChecked&sort_type=desc&protocols=socks5'],
  ['databay-socks5', 'socks5', 'https://raw.githubusercontent.com/databay-labs/free-proxy-list/master/socks5.txt'],

  // --- socks4 ---
  ['proxifly-socks4', 'socks4', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/socks4/data.txt'],
  ['monosans-socks4', 'socks4', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks4.txt'],
  ['speedx-socks4', 'socks4', 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks4.txt'],
  ['jetkai-socks4', 'socks4', 'https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-socks4.txt'],
  ['roosterkid-socks4', 'socks4', 'https://raw.githubusercontent.com/roosterkid/openproxylist/main/SOCKS4_RAW.txt'],
  ['mmpx12-socks4', 'socks4', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/socks4.txt'],
  ['elliott-socks4', 'socks4', 'https://raw.githubusercontent.com/elliottophellia/proxylist/master/results/socks4/global/socks4_checked.txt'],
  ['zloi-socks4', 'socks4', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/socks4.txt'],
  ['shiftytr-socks4', 'socks4', 'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/socks4.txt'],
  ['prxchk-socks4', 'socks4', 'https://raw.githubusercontent.com/prxchk/proxy-list/main/socks4.txt'],
  ['vakhov-socks4', 'socks4', 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/socks4.txt'],
  ['aliilapro-socks4', 'socks4', 'https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/socks4.txt'],
  ['murongpig-socks4', 'socks4', 'https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/socks4.txt'],
  ['rdavydov-socks4', 'socks4', 'https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/socks4.txt'],
  ['b4rc0de-socks4', 'socks4', 'https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/SOCKS4.txt'],
  ['zevtyardt-socks4', 'socks4', 'https://raw.githubusercontent.com/zevtyardt/proxy-list/main/socks4.txt'],
  ['openproxylist-socks4', 'socks4', 'https://api.openproxylist.xyz/socks4.txt'],
  ['iplocate-socks4', 'socks4', 'https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/socks4.txt'],
  ['anonym0us-socks4', 'socks4', 'https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/socks4_proxies.txt'],
  ['proxyspace-socks4', 'socks4', 'https://proxyspace.pro/socks4.txt'],
  ['proxyscrape-socks4', 'socks4', 'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=socks4&proxy_format=ipport&format=text'],
  ['geonode-socks4', 'socks4', 'https://proxylist.geonode.com/api/proxy-list?limit=500&page=1&sort_by=lastChecked&sort_type=desc&protocols=socks4'],
  ['databay-socks4', 'socks4', 'https://raw.githubusercontent.com/databay-labs/free-proxy-list/master/socks4.txt'],

  // --- http ---
  ['proxifly-http', 'http', 'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt'],
  ['monosans-http', 'http', 'https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt'],
  ['speedx-http', 'http', 'https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt'],
  ['jetkai-http', 'http', 'https://raw.githubusercontent.com/jetkai/proxy-list/main/online-proxies/txt/proxies-http.txt'],
  ['roosterkid-https', 'http', 'https://raw.githubusercontent.com/roosterkid/openproxylist/main/HTTPS_RAW.txt'],
  ['mmpx12-http', 'http', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/http.txt'],
  ['elliott-http', 'http', 'https://raw.githubusercontent.com/elliottophellia/proxylist/master/results/http/global/http_checked.txt'],
  ['zloi-http', 'http', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/http.txt'],
  ['zloi-https', 'http', 'https://raw.githubusercontent.com/zloi-user/hideip.me/main/https.txt'],
  ['mmpx12-https', 'http', 'https://raw.githubusercontent.com/mmpx12/proxy-list/master/https.txt'],
  ['clarketm', 'http', 'https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt'],
  ['shiftytr-http', 'http', 'https://raw.githubusercontent.com/ShiftyTR/Proxy-List/master/http.txt'],
  ['prxchk-http', 'http', 'https://raw.githubusercontent.com/prxchk/proxy-list/main/http.txt'],
  ['vakhov-http', 'http', 'https://raw.githubusercontent.com/vakhov/fresh-proxy-list/master/http.txt'],
  ['aliilapro-http', 'http', 'https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/http.txt'],
  ['murongpig-http', 'http', 'https://raw.githubusercontent.com/MuRongPIG/Proxy-Master/main/http.txt'],
  ['rdavydov-http', 'http', 'https://raw.githubusercontent.com/rdavydov/proxy-list/main/proxies/http.txt'],
  ['b4rc0de-http', 'http', 'https://raw.githubusercontent.com/B4RC0DE-TM/proxy-list/main/HTTP.txt'],
  ['zevtyardt-http', 'http', 'https://raw.githubusercontent.com/zevtyardt/proxy-list/main/http.txt'],
  ['zaeem20-http', 'http', 'https://raw.githubusercontent.com/Zaeem20/FREE_PROXIES_LIST/master/http.txt'],
  ['saisuiu-http', 'http', 'https://raw.githubusercontent.com/saisuiu/Lionkings-Http-Proxys-Proxies/main/cnfree.txt'],
  ['openproxylist-http', 'http', 'https://api.openproxylist.xyz/http.txt'],
  ['proxy4parsing-http', 'http', 'https://raw.githubusercontent.com/proxy4parsing/proxy-list/main/http.txt'],
  ['iplocate-http', 'http', 'https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/http.txt'],
  ['anonym0us-http', 'http', 'https://raw.githubusercontent.com/Anonym0usWork1221/Free-Proxies/main/proxy_files/http_proxies.txt'],
  ['proxyspace-http', 'http', 'https://proxyspace.pro/http.txt'],
  ['proxyscrape-http', 'http', 'https://api.proxyscrape.com/v4/free-proxy-list/get?request=display_proxies&protocol=http&proxy_format=ipport&format=text'],
  ['geonode-http', 'http', 'https://proxylist.geonode.com/api/proxy-list?limit=500&page=1&sort_by=lastChecked&sort_type=desc&protocols=http'],
  ['databay-http', 'http', 'https://raw.githubusercontent.com/databay-labs/free-proxy-list/master/http.txt'],
].map(([name, proto, url]) => ({ name, proto, url }));

const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;

function parseArgs(argv) {
  const opts = {
    limit: Infinity,
    maxCandidates: 4000,
    concurrency: 40,
    timeout: 3000,
    downloadConcurrency: 8,
    downloadTimeout: 15000,
    out: 'out',
  };
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i];
    const value = argv[i + 1];
    const num = v => {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new Error(`плохое число: ${v}`);
      return n;
    };
    switch (key) {
      case '--limit': opts.limit = num(value); i++; break;
      case '--max-candidates': opts.maxCandidates = num(value); i++; break;
      case '--concurrency': opts.concurrency = num(value); i++; break;
      case '--timeout': opts.timeout = num(value); i++; break;
      case '--download-concurrency': opts.downloadConcurrency = num(value); i++; break;
      case '--out': opts.out = String(value || 'out'); i++; break;
      case '--help': case '-h':
        console.log('node scripts/harvest.mjs [--limit N] [--max-candidates 4000] [--concurrency 40] [--timeout 3000] [--out out]');
        process.exit(0);
      default:
        throw new Error(`неизвестный аргумент: ${key}`);
    }
  }
  return opts;
}

function isPrivate(host) {
  const o = host.split('.').map(Number);
  if (o.length !== 4 || o.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  return (
    o[0] === 0 || o[0] === 10 || o[0] === 127 ||
    o[0] >= 224 ||
    (o[0] === 169 && o[1] === 254) ||
    (o[0] === 172 && o[1] >= 16 && o[1] <= 31) ||
    (o[0] === 192 && o[1] === 168) ||
    (o[0] === 100 && o[1] >= 64 && o[1] <= 127)
  );
}

function normalize(protoHint, rawHost, rawPort) {
  const host = String(rawHost || '').trim();
  const port = Number(rawPort);
  if (!IPV4.test(host) || isPrivate(host)) return null;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  const proto = protoHint === 'socks4a' ? 'socks4' : protoHint;
  if (!['socks4', 'socks5', 'http'].includes(proto)) return null;
  return `${proto}://${host}:${port}`;
}

// JSON-источники (geonode, proxyscrape) и обычный текст. Возвращает Map key->url.
function extract(text, protoHint) {
  const found = new Map();
  const add = (proto, host, port) => {
    const url = normalize(proto, host, port);
    if (url && !found.has(url)) found.set(url, url);
  };

  const trimmed = text.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      collectJson(JSON.parse(trimmed), protoHint, add);
      if (found.size) return found;
    } catch {
      // не JSON — парсим как текст ниже
    }
  }

  // socks5://1.2.3.4:1080, http://..., и строки с мусором: 1.2.3.4:8080,US
  const schemeRe = /\b(socks5h?|socks4a?|https?):\/\/(?:[^@\s/]+@)?((?:\d{1,3}\.){3}\d{1,3}):(\d{2,5})\b/gi;
  for (const m of text.matchAll(schemeRe)) {
    const proto = m[1].toLowerCase().startsWith('socks5') ? 'socks5'
      : m[1].toLowerCase().startsWith('socks4') ? 'socks4'
      : 'http';
    add(proto, m[2], m[3]);
  }
  const plainRe = /(?:^|[\s,;'"|([{])((?:\d{1,3}\.){3}\d{1,3}):(\d{2,5})(?=$|[\s,;'"|\])}])/gm;
  for (const m of text.matchAll(plainRe)) add(protoHint, m[1], m[2]);
  return found;
}

function collectJson(node, protoHint, add) {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) collectJson(item, protoHint, add);
    return;
  }
  const ip = node.ip || node.host || node.address || node.ipAddress;
  const port = node.port ?? node.proxy_port;
  if (ip && port) {
    const protocols = Array.isArray(node.protocols) ? node.protocols
      : Array.isArray(node.protocol) ? node.protocol
      : null;
    let proto = protoHint;
    if (protocols && protocols.length) {
      const p = String(protocols[0]).toLowerCase();
      proto = p.startsWith('socks5') ? 'socks5' : p.startsWith('socks4') ? 'socks4' : 'http';
    }
    add(proto, ip, port);
  }
  if (typeof node.proxy === 'string') {
    const m = node.proxy.match(/^([a-z0-9]+):\/\/([\d.]+):(\d+)$/i);
    if (m) add(m[1].toLowerCase(), m[2], m[3]);
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'ip' || key === 'port' || key === 'host' || key === 'address') continue;
    if (value && typeof value === 'object') collectJson(value, protoHint, add);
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

async function downloadSource(source, timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(source.url, {
      signal: controller.signal,
      redirect: 'follow',
      headers: {
        'user-agent': 'nulls-proxy-farm/1.0 (+github actions harvest)',
        accept: 'text/plain, application/json, */*',
      },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    return { text, status: res.status };
  } finally {
    clearTimeout(timer);
  }
}

function interleave(groups) {
  // Раунд-робин по источникам: тест на --limit видит все протоколы, а не
  // только первый алфавитно.
  const out = [];
  const cursors = new Array(groups.length).fill(0);
  let remaining = groups.reduce((sum, g) => sum + g.length, 0);
  while (remaining > 0) {
    for (let i = 0; i < groups.length; i++) {
      const group = groups[i];
      if (cursors[i] < group.length) {
        out.push(group[cursors[i]++]);
        remaining--;
      }
    }
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const startedAt = new Date();
  const t0 = Date.now();
  const outDir = path.resolve(opts.out);
  await fs.mkdir(outDir, { recursive: true });

  console.log(`[harvest] источников: ${SOURCES.length}, проверка: ${opts.concurrency} потоков, таймаут ${opts.timeout} мс`);

  const perSource = new Map();
  const groups = [];
  await mapPool(SOURCES, opts.downloadConcurrency, async source => {
    try {
      const { text, status } = await downloadSource(source, opts.downloadTimeout);
      const found = extract(text, source.proto);
      const list = [...found.values()];
      groups.push(list);
      perSource.set(source.name, {
        name: source.name,
        protocol: source.proto,
        url: source.url,
        status: 'ok',
        httpStatus: status,
        bytes: text.length,
        candidates: list.length,
      });
      console.log(`[harvest] ${source.name}: ${list.length} кандидатов (${status}, ${(text.length / 1024).toFixed(0)} KiB)`);
    } catch (error) {
      perSource.set(source.name, {
        name: source.name,
        protocol: source.proto,
        url: source.url,
        status: 'failed',
        candidates: 0,
        error: String(error?.message || error),
      });
      console.log(`[harvest] ${source.name}: ошибка — ${error?.message || error}`);
    }
  });

  const ordered = interleave(groups.filter(g => g.length));
  const unique = [...new Set(ordered)];
  // Полный пул — сотни тысяч адресов; проверяем срез, иначе job не успевает.
  // --limit задаёт жёсткий потолок (тесты), --max-candidates — боевой срез.
  const cap = Number.isFinite(opts.limit)
    ? Math.min(opts.limit, opts.maxCandidates || Infinity)
    : (opts.maxCandidates > 0 ? opts.maxCandidates : unique.length);
  const candidates = unique.slice(0, cap);
  console.log(`[harvest] уникальных кандидатов: ${unique.length}, к проверке: ${candidates.length}`);

  const alive = [];
  const byProtocol = { socks5: 0, socks4: 0, http: 0 };
  let checked = 0;
  let done = 0;
  await mapPool(candidates, opts.concurrency, async url => {
    const [proto, address] = url.split('://');
    const [host, port] = address.split(':');
    const ok = await tcpCheck(host, Number(port), opts.timeout);
    checked++;
    done++;
    if (ok) {
      alive.push(url);
      byProtocol[proto] = (byProtocol[proto] || 0) + 1;
    }
    if (done % 200 === 0 || done === candidates.length) {
      console.log(`[harvest] проверено ${done}/${candidates.length}, живых ${alive.length}`);
    }
  });

  alive.sort((a, b) => {
    const [pa, ha, pta] = a.replace('://', ':').split(':');
    const [pb, hb, ptb] = b.replace('://', ':').split(':');
    return pa.localeCompare(pb) || ha.localeCompare(hb) || Number(pta) - Number(ptb);
  });

  const durationMs = Date.now() - t0;
  const sourceList = [...perSource.values()].sort((a, b) => a.name.localeCompare(b.name));
  const report = {
    generatedAt: startedAt.toISOString(),
    durationMs,
    options: {
      limit: Number.isFinite(opts.limit) ? opts.limit : null,
      maxCandidates: opts.maxCandidates,
      concurrency: opts.concurrency,
      timeout: opts.timeout,
    },
    sources: {
      total: SOURCES.length,
      responded: sourceList.filter(s => s.status === 'ok').length,
      failed: sourceList.filter(s => s.status !== 'ok').length,
    },
    candidates: unique.length,
    checked,
    alive: alive.length,
    byProtocol,
    sourceList,
    proxies: alive,
  };

  const txt = alive.join('\n') + (alive.length ? '\n' : '');
  await fs.writeFile(path.join(outDir, 'proxies.txt'), txt);
  await fs.writeFile(path.join(outDir, 'proxies.json'), JSON.stringify(report, null, 2) + '\n');

  console.log('');
  console.log(`[harvest] готово за ${(durationMs / 1000).toFixed(1)} с`);
  console.log(`[harvest] источников ответило: ${report.sources.responded}/${report.sources.total}`);
  console.log(`[harvest] кандидатов: ${unique.length}, проверено: ${checked}, живых: ${alive.length}`);
  console.log(`[harvest] по протоколам: socks5 ${byProtocol.socks5}, socks4 ${byProtocol.socks4}, http ${byProtocol.http}`);
  console.log(`[harvest] файлы: ${path.join(outDir, 'proxies.txt')}, ${path.join(outDir, 'proxies.json')}`);
}

main().catch(error => {
  console.error(`[harvest] fatal: ${error?.stack || error}`);
  process.exitCode = 1;
});