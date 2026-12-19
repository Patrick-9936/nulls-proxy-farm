#!/usr/bin/env node
// raid.mjs — короткий набег на клуб с раннера GitHub Actions.
//
// Берёт аккаунты из ACCOUNTS_B64 (base64 от tar.gz каталога accounts),
// пул прокси из out/proxies.txt, раскладывает всё в каталог клиента и
// запускает tools/club-rush.js attack. Если чего-то не хватает — пишет
// понятное сообщение и выходит с кодом 0, не роняя job.
//
// Env:
//   ACCOUNTS_B64   — base64(tar.gz с *.json аккаунтами)   [обязателен]
//   CLUB           — тег клуба, например #ABC123          [обязателен]
//   CLIENT_DIR     — каталог клиента (default: client)
//   POOL_FILE      — пул прокси (default: out/proxies.txt)
//   BOTS           — сколько ботов (default: 5)
//   CONCURRENCY    — параллельных воркеров (default: 5)
//   MAX_RATE       — пакетов/с (default: 20)
//   BURST_DELAY    — мс между циклами (default: 600)
//   TEXT           — текст сообщения (default: t.me/PrivateGear)
//   EXIT_MODE      — cycle|end|never (default: never)
//   MINUTES        — длительность прогона (default: 5)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const CLIENT_DIR = path.resolve(process.env.CLIENT_DIR || 'client');
const POOL_FILE = path.resolve(process.env.POOL_FILE || path.join('out', 'proxies.txt'));
const ENTRY = path.join(CLIENT_DIR, 'tools', 'club-rush.js');
const ACCOUNTS_DIR = path.join(CLIENT_DIR, 'accounts');

const config = {
  club: String(process.env.CLUB || '').trim(),
  bots: Number(process.env.BOTS || 5),
  concurrency: Number(process.env.CONCURRENCY || 5),
  maxRate: Number(process.env.MAX_RATE || 20),
  burstDelay: Number(process.env.BURST_DELAY || 600),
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

function decodeAccounts() {
  const b64 = process.env.ACCOUNTS_B64 || '';
  if (!b64.trim()) {
    stop('ACCOUNTS_B64 не задан — нечего запускать. Добавь секрет с base64(tar.gz accounts).');
    return null;
  }
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'raid-accounts-'));
  const archive = path.join(staging, 'accounts.tgz');
  try {
    fs.writeFileSync(archive, Buffer.from(b64, 'base64'));
  } catch (error) {
    stop(`ACCOUNTS_B64 не декодируется: ${error.message}`);
    return null;
  }
  const extracted = path.join(staging, 'unpacked');
  fs.mkdirSync(extracted, { recursive: true });
  const tar = spawnSync('tar', ['-xzf', archive, '-C', extracted], { encoding: 'utf8' });
  if (tar.status !== 0) {
    stop(`tar не распаковал архив аккаунтов: ${(tar.stderr || '').trim() || `код ${tar.status}`}`);
    return null;
  }
  const files = listJson(extracted);
  if (!files.length) {
    stop('в архиве аккаунтов нет ни одного .json');
    return null;
  }
  if (!fs.existsSync(ACCOUNTS_DIR)) fs.mkdirSync(ACCOUNTS_DIR, { recursive: true });

  const valid = [];
  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      // club-rush берёт только аккаунты с passToken и меткой (hi/lo).
      if (!data || typeof data !== 'object') continue;
      if (!data.passToken || !(data.hi || data.lo)) {
        log('raid', `${path.basename(file)}: пропуск — нет passToken/hi/lo`);
        continue;
      }
      valid.push(file);
    } catch (error) {
      log('raid', `${path.basename(file)}: пропуск — ${error.message}`);
    }
  }
  if (!valid.length) {
    stop('в архиве нет валидных аккаунтов (passToken + hi/lo)');
    return null;
  }

  const take = valid.slice(0, Math.max(1, Math.min(config.bots, valid.length)));
  const indexes = [];
  take.forEach((file, position) => {
    const index = position + 1;
    fs.copyFileSync(file, path.join(ACCOUNTS_DIR, `bot-${index}.json`));
    indexes.push(index);
  });
  fs.rmSync(staging, { recursive: true, force: true });
  log('raid', `аккаунтов разложено: ${indexes.length} (индексы ${indexes.join(',')})`);
  return indexes;
}

function listJson(dir) {
  const result = [];
  const walk = current => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.endsWith('.json')) result.push(full);
    }
  };
  walk(dir);
  return result.sort();
}

function preparePool() {
  if (!fs.existsSync(POOL_FILE)) {
    log('raid', `пул ${POOL_FILE} не найден — работаю напрямую (--direct)`);
    return false;
  }
  const lines = fs.readFileSync(POOL_FILE, 'utf8')
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => /^(socks5|socks4|http):\/\/\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(line));
  if (!lines.length) {
    log('raid', `пул ${POOL_FILE} пуст — работаю напрямую (--direct)`);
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

  log('raid', `клуб ${config.club}, ботов ${config.bots}, поток ${config.concurrency}, лимит ${config.maxRate} пакетов/с, ${config.minutes} мин`);

  const indexes = decodeAccounts();
  if (!indexes) return;

  const hasPool = preparePool();

  const args = [
    ENTRY,
    'attack',
    '--club', config.club,
    '--accounts', indexes.join(','),
    '--bots', String(config.bots),
    '--concurrency', String(config.concurrency),
    '--max-rate', String(config.maxRate),
    '--burst-delay', String(config.burstDelay),
    '--text', config.text,
    '--exit-mode', config.exitMode,
    '--minutes', String(config.minutes),
  ];
  if (!hasPool) args.push('--direct');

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