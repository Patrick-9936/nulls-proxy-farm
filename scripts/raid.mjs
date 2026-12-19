#!/usr/bin/env node
// raid.mjs — набег на клуб с раннера GitHub Actions.
//
// Аккаунты берутся из ACCOUNTS_B64 (base64 от tar.gz каталога accounts),
// пул — из out/proxies.txt (если не включён DIRECT). Шард матрицы получает
// своё окно аккаунтов: SHARD=2 при PER=5 берёт индексы 6..10, поэтому четыре
// параллельных job'а не дерутся за одни и те же сессии.
//
// Env:
//   ACCOUNTS_B64   — base64(tar.gz с *.json аккаунтами)   [обязателен]
//   CLUB           — тег клуба, например #ABC123          [обязателен]
//   SHARD          — номер шарда матрицы, с 1 (default: 1)
//   PER / BOTS     — ботов на клуб (default: 5)
//   DIRECT         — 1/true: без прокси, --direct=1 (default: 0)
//   CLIENT_DIR     — каталог клиента (default: client)
//   POOL_FILE      — пул прокси (default: out/proxies.txt)
//   CONCURRENCY    — параллельных воркеров (default: 5)
//   MAX_RATE       — пакетов/с (default: 20)
//   BURST_DELAY    — мс между циклами (default: 600)
//   MESSAGE_CYCLE  — сообщений в цикле (default: 30)
//   TEXT           — текст сообщения (default: t.me/PrivateGear)
//   EXIT_MODE      — cycle|end|never (default: never)
//   MINUTES        — длительность прогона (default: 5)

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { restoreAccounts } from './accounts.mjs';

const CLIENT_DIR = path.resolve(process.env.CLIENT_DIR || 'client');
const POOL_FILE = path.resolve(process.env.POOL_FILE || path.join('out', 'proxies.txt'));
const ENTRY = path.join(CLIENT_DIR, 'tools', 'club-rush.js');

const config = {
  club: String(process.env.CLUB || '').trim(),
  shard: Math.max(1, Number(process.env.SHARD || 1)),
  bots: Number(process.env.PER || process.env.BOTS || 5),
  direct: /^(1|true|yes)$/i.test(String(process.env.DIRECT || '')),
  concurrency: Number(process.env.CONCURRENCY || 5),
  maxRate: Number(process.env.MAX_RATE || 20),
  burstDelay: Number(process.env.BURST_DELAY || 600),
  messageCycle: Number(process.env.MESSAGE_CYCLE || 30),
  text: String(process.env.TEXT || 't.me/PrivateGear'),
  exitMode: String(process.env.EXIT_MODE || 'never'),
  minutes: Number(process.env.MINUTES || 5),
};

function stop(message) {
  console.log(`[raid] ${message}`);
  process.exitCode = 0; // отсутствие входных данных — не падение job
}

function log(scope, message) {
  console.log(new Date().toISOString(), `[${scope}]`, message);
}

function preparePool() {
  if (!fs.existsSync(POOL_FILE)) {
    log('raid', `пул ${POOL_FILE} не найден — работаю напрямую (--direct=1)`);
    return false;
  }
  const lines = fs.readFileSync(POOL_FILE, 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^(socks5|socks4|http):\/\/\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(line));
  if (!lines.length) {
    log('raid', `пул ${POOL_FILE} пуст — работаю напрямую (--direct=1)`);
    return false;
  }
  const poolJson = path.join(CLIENT_DIR, 'working-proxies.json');
  fs.writeFileSync(poolJson, JSON.stringify({
    checkedAt: new Date().toISOString(),
    valid: lines.length,
    source: 'gh-proxy-farm/out/proxies.txt',
    proxies: lines,
  }, null, 2) + '\n');
  fs.writeFileSync(path.join(CLIENT_DIR, 'working-proxies.txt'), lines.join('\n') + '\n');
  log('raid', `пул: ${lines.length} прокси -> ${poolJson}`);
  return true;
}

function main() {
  if (!config.club) {
    stop('CLUB не задан — укажи тег клуба, например #ABC123');
    return;
  }
  if (!fs.existsSync(ENTRY)) {
    stop(`клиент не найден: ${ENTRY} (клон не удался или неверный CLIENT_DIR)`);
    return;
  }

  log('raid', `шард ${config.shard}: клуб ${config.club}, ботов ${config.bots}, поток ${config.concurrency}, лимит ${config.maxRate} пакетов/с, цикл ${config.messageCycle}, ${config.minutes} мин, ${config.direct ? 'direct' : 'прокси'}`);

  const offset = (config.shard - 1) * config.bots;
  const accounts = restoreAccounts({
    clientDir: CLIENT_DIR,
    base64: process.env.ACCOUNTS_B64,
    offset,
    max: config.bots,
    log: message => log('raid', message),
  });
  if (!accounts.ok) {
    stop(`${accounts.reason} — шард ${config.shard} пропущен`);
    return;
  }
  log('raid', `аккаунтов разложено: ${accounts.indexes.length} из ${accounts.totalValid} (индексы ${accounts.indexes.join(',')})`);

  let usePool = false;
  if (!config.direct) usePool = preparePool();

  const args = [
    ENTRY,
    'attack',
    '--club', config.club,
    '--accounts', accounts.indexes.join(','),
    '--bots', String(config.bots),
    '--concurrency', String(config.concurrency),
    '--max-rate', String(config.maxRate),
    '--burst-delay', String(config.burstDelay),
    '--message-cycle', String(config.messageCycle),
    '--text', config.text,
    '--exit-mode', config.exitMode,
    '--minutes', String(config.minutes),
  ];
  if (config.direct || !usePool) args.push('--direct=1');

  log('raid', `node ${args.slice(1).join(' ')}`);
  const run = spawnSync('node', args, {
    cwd: CLIENT_DIR,
    stdio: 'inherit',
    env: process.env,
    timeout: config.minutes > 0 ? (config.minutes + 3) * 60_000 : 0,
  });

  if (run.error && run.error.code === 'ETIMEDOUT') {
    log('raid', 'прогон остановлен по таймауту — job завершён');
  } else if (run.status !== 0) {
    log('raid', `club-rush завершился с кодом ${run.status ?? run.signal}`);
  } else {
    log('raid', 'прогон завершён');
  }
}

main();