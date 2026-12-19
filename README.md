# nulls-proxy-farm

GitHub Actions-ферма для прокси-пула: регулярный сбор публичных SOCKS5/SOCKS4/HTTP
списков, TCP-проверка, публикация живого пула в ветку `data` и короткие набеги на
клуб с раннеров (нагрузка не только с VPS).

## Что внутри

| Файл | Что делает |
|---|---|
| `scripts/harvest.mjs` | Скачивает ~60 публичных списков (GitHub raw + API), нормализует `proto://host:port`, дедуплицирует, проверяет TCP (40 потоков, таймаут 3 с), пишет `out/proxies.txt` и `out/proxies.json`. |
| `scripts/check.mjs` | Перепроверяет готовый пул: TCP-connect, а при заданных `GAME_HOST`/`GAME_PORT` — туннель через прокси и TLS ClientHello на игровой сервер. |
| `scripts/raid.mjs` | Разворачивает аккаунты из `ACCOUNTS_B64` в каталог клиента, раскладывает пул и запускает `tools/club-rush.js attack`. |
| `.github/workflows/proxy-harvest.yml` | Cron `*/30 * * * *` + ручной запуск: harvest и коммит `out/` в ветку `data`. |
| `.github/workflows/proxy-check.yml` | Cron раз в 6 часов: перепроверка пула из `data` и обновление `out/`. |
| `.github/workflows/raid.yml` | Ручной запуск: клонирует клиент, берёт пул из `data`, делает набег 5 ботами. |

Ветка `data` — только данные (`out/proxies.txt`, `out/proxies.json`), без кода.
Пуш в неё идёт через `GITHUB_TOKEN` (permissions: `contents: write`).

## Как включить

1. Создать приватный репозиторий и запушить этот каталог в `main`.
2. Settings → Actions → General → Workflow permissions: **Read and write**.
3. Добавить секреты (Settings → Secrets and variables → Actions → Secrets):

   | Секрет | Обязателен | Что это |
   |---|---|---|
   | `GH_PAT` | для raid | PAT с доступом к приватному репозиторию клиента (clone). |
   | `ACCOUNTS_B64` | для raid | `base64 -w0` от `tar.gz` каталога `accounts` с `*.json` аккаунтами. |
   | `GAME_HOST` | нет | Хост игрового сервера для ClientHello-проверки в `proxy-check`. |
   | `GAME_PORT` | нет | Порт игрового сервера (включает ClientHello-режим). |

4. Добавить переменную репозитория (Settings → Variables → Actions → Variables):

   | Переменная | По умолчанию | Что это |
   |---|---|---|
   | `CLIENT_REPO` | `Patrick-9936/nulls-headless-client-private` | `owner/repo` клиента, который клонирует raid. |

5. Первый прогон harvest: Actions → `proxy-harvest` → Run workflow. Он создаст
   ветку `data` с первым пулом.

Секретов в репозитории нет и быть не должно — только имена переменных.

### Собрать ACCOUNTS_B64

```sh
tar -czf - -C accounts . | base64 -w0 > accounts.b64
gh secret set ACCOUNTS_B64 --repo Patrick-9936/nulls-proxy-farm < accounts.b64
rm -f accounts.b64
```

`raid.mjs` сам распакует архив, проверит `passToken`/`hi`/`lo`, разложит первые
N аккаунтов как `accounts/bot-1.json … bot-N.json` и передаст индексы в
`--accounts`.

## Локальный запуск

```sh
node scripts/harvest.mjs --limit 200        # быстрый прогон: 200 кандидатов
node scripts/harvest.mjs                    # боевой прогон: срез 4000 кандидатов
node scripts/harvest.mjs --max-candidates 0 # проверить вообще все (долго)
node scripts/check.mjs --file out/proxies.txt --out out
GAME_HOST=... GAME_PORT=... node scripts/check.mjs
```

Публичные списки дают сотни тысяч адресов; за один job столько не проверить,
поэтому harvest берёт первые `--max-candidates` (default 4000) уникальных
кандидатов вперемешку по источникам и протоколам. `--limit N` — жёсткий
потолок для тестов.

`raid.mjs` локально:

```sh
CLIENT_DIR=../nulls-nonce \
CLUB='#ABC123' ACCOUNTS_B64="$(base64 -w0 accounts.tgz)" \
node scripts/raid.mjs
```

Без нужных входных данных (`ACCOUNTS_B64`, `CLUB`, каталог клиента) скрипт
печатает причину и завершается с кодом 0 — job не краснеет.

## Набег: что именно запускается

```
node tools/club-rush.js attack --club "$CLUB" --accounts <индексы> --bots 5 \
  --concurrency 5 --max-rate 20 --burst-delay 600 \
  --text "t.me/PrivateGear" --exit-mode never --minutes 5
```

Параметры переопределяются env: `BOTS`, `CONCURRENCY`, `MAX_RATE`,
`BURST_DELAY`, `TEXT`, `EXIT_MODE`, `MINUTES`. Пул — `out/proxies.txt`;
если он пуст, набег идёт с `--direct` и пишет об этом в лог.

## Ограничения

- Публичные прокси живут недолго: пул обновляется каждые 30 минут, поэтому
  raid всегда тянет свежую ветку `data`.
- `proxy-check` и `proxy-harvest` пишут в одну ветку — они сериализованы
  общей concurrency-группой `proxy-data`.
- Cron на GitHub Actions может задерживаться на 5–15 минут — это нормально.
- Раннеру нужен исходящий TCP; корпоративные блокировки на github-hosted
  раннерах не применяются.