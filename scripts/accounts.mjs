// accounts.mjs — общий разбор ACCOUNTS_B64 для raid.mjs и fetch-clubs.mjs.
// Секрет — base64 от tar.gz каталога accounts с *.json аккаунтами.
// Модуль раскладывает выбранное окно аккаунтов в <clientDir>/accounts/bot-N.json
// и возвращает индексы для --accounts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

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

function extract(base64, log) {
  const staging = fs.mkdtempSync(path.join(os.tmpdir(), 'accounts-'));
  const archive = path.join(staging, 'accounts.tgz');
  try {
    fs.writeFileSync(archive, Buffer.from(base64, 'base64'));
  } catch (error) {
    fs.rmSync(staging, { recursive: true, force: true });
    return { error: `ACCOUNTS_B64 не декодируется: ${error.message}` };
  }
  const unpacked = path.join(staging, 'unpacked');
  fs.mkdirSync(unpacked, { recursive: true });
  const tar = spawnSync('tar', ['-xzf', archive, '-C', unpacked], { encoding: 'utf8' });
  if (tar.status !== 0) {
    fs.rmSync(staging, { recursive: true, force: true });
    return { error: `tar не распаковал архив аккаунтов: ${(tar.stderr || '').trim() || `код ${tar.status}`}` };
  }
  const files = listJson(unpacked);
  if (!files.length) {
    fs.rmSync(staging, { recursive: true, force: true });
    return { error: 'в архиве аккаунтов нет ни одного .json' };
  }
  const valid = [];
  for (const file of files) {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      // club-rush берёт только аккаунты с passToken и меткой (hi/lo).
      if (!data || typeof data !== 'object') continue;
      if (!data.passToken || !(data.hi || data.lo)) {
        log(`${path.basename(file)}: пропуск — нет passToken/hi/lo`);
        continue;
      }
      valid.push(file);
    } catch (error) {
      log(`${path.basename(file)}: пропуск — ${error.message}`);
    }
  }
  return { staging, valid };
}

// restoreAccounts({clientDir, base64, offset, max, log}) ->
//   {ok: true, indexes, totalValid} | {ok: false, reason}
export function restoreAccounts({ clientDir, base64, offset = 0, max = 5, log = () => {} } = {}) {
  if (!String(base64 || '').trim()) {
    return { ok: false, reason: 'ACCOUNTS_B64 не задан — нечего запускать' };
  }
  const extracted = extract(String(base64), log);
  if (extracted.error) return { ok: false, reason: extracted.error };
  try {
    const { valid } = extracted;
    const window = valid.slice(offset, offset + max);
    if (!window.length) {
      return {
        ok: false,
        reason: `аккаунтов не хватило: нужно окно с ${offset + 1}, валидных всего ${valid.length}`,
      };
    }
    const accountsDir = path.join(clientDir, 'accounts');
    fs.mkdirSync(accountsDir, { recursive: true });
    const indexes = [];
    window.forEach((file, position) => {
      const index = offset + position + 1;
      fs.copyFileSync(file, path.join(accountsDir, `bot-${index}.json`));
      indexes.push(index);
    });
    return { ok: true, indexes, totalValid: valid.length };
  } finally {
    fs.rmSync(extracted.staging, { recursive: true, force: true });
  }
}