#!/usr/bin/env node
// fetch-clubs.mjs — рекомендации открытых клубов через клиент.
// Клонирует клиент (по GH_PAT), ставит прод-зависимости, разворачивает один
// аккаунт из ACCOUNTS_B64 и запускает `tools/club-rush.js clubs --open-only=1 --json=1`.
// Результат — out/clubs.json для raid-watch.
//
// Env:
//   GH_PAT        — токен для клона приватного клиента      [нужен]
//   CLIENT_REPO   — owner/repo клиента                      [нужен]
//   ACCOUNTS_B64  — base64(tar.gz accounts)                 [нужен]
//   CLIENT_DIR    — куда клонировать (default: .client-clubs)
//   OUT           — файл результата (default: out/clubs.json)
//   CLUB_LIMIT    — сколько клубов запрашивать (default: 12)
//
// Если входных данных нет — пишет причину и выходит с кодом 0.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { restoreAccounts } from './accounts.mjs';

const repos = {
  client: process.env.CLIENT_DIR || '.client-clubs',
  out: process.env.OUT || path.join('out', 'clubs.json'),
};
const CLIENT_DIR = path.resolve(repos.client);
const ENTRY = path.join(CLIENT_DIR, 'tools', 'club-rush.js');
const CLUB_LIMIT = Number(process.env.CLUB_LIMIT || 12);

function stop(message) {
  console.log(`[clubs] ${message}`);
  process.exitCode = 0;
}

function log(message) {
  console.log(`[clubs] ${message}`);
}

function cloneClient(repo, pat) {
  fs.rmSync(CLIENT_DIR, { recursive: true, force: true });
  const url = `https://x-access-token:${pat}@github.com/${repo}.git`;
  const clone = spawnSync('git', ['clone', '--depth', '1', url, CLIENT_DIR], {
    encoding: 'utf8',
    timeout: 180_000,
  });
  if (clone.status !== 0) {
    log(`git clone не удался: ${(clone.stderr || '').trim().split('\n').pop() || `код ${clone.status}`}`);
    return false;
  }
  return true;
}

function installDeps() {
  const hasLock = fs.existsSync(path.join(CLIENT_DIR, 'package-lock.json'));
  const args = hasLock
    ? ['ci', '--omit=dev', '--no-audit', '--no-fund']
    : ['install', '--omit=dev', '--no-audit', '--no-fund'];
  const npm = spawnSync('npm', args, { cwd: CLIENT_DIR, stdio: 'inherit', timeout: 300_000 });
  if (npm.status !== 0) {
    log(`npm ${args[0]} завершился с кодом ${npm.status ?? npm.signal}`);
    return false;
  }
  return true;
}

function parseClubs(stdout) {
  const text = String(stdout || '');
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const data = JSON.parse(text.slice(start, end + 1));
    return Array.isArray(data.clubs) ? data.clubs : null;
  } catch {
    return null;
  }
}

function main() {
  const pat = process.env.GH_PAT || '';
  const repo = process.env.CLIENT_REPO || '';
  if (!pat) return stop('GH_PAT не задан — клубы не собираю');
  if (!repo) return stop('CLIENT_REPO не задан — клубы не собираю');
  if (!String(process.env.ACCOUNTS_B64 || '').trim()) return stop('ACCOUNTS_B64 не задан — нечем запросить рекомендации');

  log(`клиент ${repo} -> ${CLIENT_DIR}`);
  if (!cloneClient(repo, pat)) return stop('клиент не склонирован — job продолжается без clubs.json');
  if (!installDeps()) return stop('зависимости не встали — job продолжается без clubs.json');

  const accounts = restoreAccounts({
    clientDir: CLIENT_DIR,
    base64: process.env.ACCOUNTS_B64,
    offset: 0,
    max: 1,
    log: message => log(message),
  });
  if (!accounts.ok) return stop(`${accounts.reason} — clubs.json не обновлён`);

  log(`запрашиваю рекомендации (лимит ${CLUB_LIMIT})`);
  const run = spawnSync('node', [
    ENTRY, 'clubs',
    '--open-only=1',
    '--json=1',
    '--club-limit', String(CLUB_LIMIT),
    '--accounts', String(accounts.indexes[0]),
  ], { cwd: CLIENT_DIR, encoding: 'utf8', timeout: 240_000 });

  if (run.status !== 0) {
    const tail = String(run.stderr || run.stdout || '').trim().split('\n').slice(-3).join(' | ');
    return stop(`club-rush clubs завершился с кодом ${run.status ?? run.signal}: ${tail}`);
  }

  const clubs = parseClubs(run.stdout);
  if (!clubs) return stop('в выводе club-rush clubs нет JSON — clubs.json не обновлён');

  const clean = clubs
    .map(club => ({
      tag: String(club.tag || '').trim(),
      name: club.name || null,
      members: Number(club.members ?? 0),
      free: Number(club.free ?? 0),
      required: Number(club.required ?? 0),
    }))
    .filter(club => /^#[0-9A-Z]{3,12}$/.test(club.tag));

  const outFile = path.resolve(repos.out);
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify({
    generatedAt: new Date().toISOString(),
    source: 'club-rush clubs --open-only=1 --json=1',
    count: clean.length,
    clubs: clean,
  }, null, 2) + '\n');

  log(`открытых клубов: ${clean.length} -> ${outFile}`);
  if (clean.length) log(clean.slice(0, 6).map(club => `${club.tag} ${club.members}/100`).join(', '));
}

main();