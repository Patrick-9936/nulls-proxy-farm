# nulls-proxy-farm

GitHub Actions-ферма для прокси-пула: регулярный сбор публичных SOCKS5/SOCKS4/HTTP
списков, TCP-проверка, публикация живого пула в ветку `data` и короткие набеги на
клуб с раннеров (нагрузка не только с VPS).

## Что внутри

| Файл | Что делает |
|---|---|
| `scripts/harvest.mjs` | Скачивает ~60 публичных списков (GitHub raw + API), нормализует `proto://host:port`, дедуплицирует, проверяет TCP (40 потоков, таймаут 3 с), пишет `out/proxies.txt` и `out/proxies.json`. |
| `scripts/check.mjs` | Перепроверяет готовый пул: TCP-connect, а при заданных `GAME_HOST`/`GAME_PORT` — туннель через прокси и TLS ClientHello на игровой сервер. |
| `scripts/raid.mjs` | Разворачивает окно аккаунтов из `ACCOUNTS_B64` в каталог клиента, готовит пул и запускает `tools/club-rush.js attack`. |
| `scripts/accounts.mjs` | Общий разбор `ACCOUNTS_B64`: распаковка, проверка `passToken`/`hi`/`lo`, раскладка `bot-N.json`. |
| `scripts/fetch-clubs.mjs` | Клонирует клиент, ставит зависимости и пишет `out/clubs.json` из `club-rush.js clubs --open-only=1 --json=1`. |
| `.github/workflows/proxy-harvest.yml` | Cron `*/30 * * * *` + ручной запуск: harvest, clubs.json и коммит `out/` в ветку `data`. |
| `.github/workflows/proxy-check.yml` | Cron раз в 6 часов: перепроверка пула из `data` и обновление `out/`. |
| `.github/workflows/raid.yml` | Ручной запуск: матрица из 4 шардов, каждый берёт клуб (или один общий) и своё окно аккаунтов. |
| `.github/workflows/raid-watch.yml` | Cron раз в 2 часа: берёт `out/clubs.json` из `data` (fallback — `DEFAULT_CLUBS`) и запускает `raid.yml` на 4 клуба. |

Ветка `data` — только данные (`out/proxies.txt`, `out/proxies.json`, `out/clubs.json`),
без кода. Пуш в неё идёт через `GITHUB_TOKEN` (permissions: `contents: write`).

## Как включить

1. Создать приватный репозиторий и запушить этот каталог в `main`.
2. Settings → Actions → General → Workflow permissions: **Read and write**.
3. Добавить секреты (Settings → Secrets and variables → Actions → Secrets):

   | Секрет | Обязателен | Что это |
   |---|---|---|
   | `GH_PAT` | для raid и clubs | PAT с доступом к приватному репозиторию клиента (clone) и scope `workflow` (dispatch из `raid-watch`). |
   | `ACCOUNTS_B64` | для raid и clubs | `base64 -w0` от `tar.gz` каталога `accounts` с `*.json` аккаунтами. |
   | `GAME_HOST` | нет | Хост игрового сервера для ClientHello-проверки в `proxy-check`. |
   | `GAME_PORT` | нет | Порт игрового сервера (включает ClientHello-режим). |

4. Добавить переменные репозитория (Settings → Variables → Actions → Variables):

   | Переменная | По умолчанию | Что это |
   |---|---|---|
   | `CLIENT_REPO` | `Patrick-9936/nulls-headless-client-private` | `owner/repo` клиента, который клонирует raid. |
   | `DEFAULT_CLUBS` | — | Список тегов через запятую, если `out/clubs.json` ещё нет: `#ABC123,#DEF456`.

5. Первый прогон harvest: Actions → `proxy-harvest` → Run workflow. Он создаст
   ветку `data` с первым пулом.

Секретов в репозитории нет и быть не должно — только имена переменных.

### Собрать ACCOUNTS_B64

```sh
tar -czf - -C accounts . | base64 -w0 > accounts.b64
gh secret set ACCOUNTS_B64 --repo Patrick-9936/nulls-proxy-farm < accounts.b64
rm -f accounts.b64
```

`raid.mjs` сам распакует архив, проверит `passToken`/`hi`/`lo` и разложит
аккаунты как `accounts/bot-N.json`. Шард матрицы получает своё окно: `SHARD=2`
при `PER=5` берёт индексы 6–10, поэтому четыре параллельных job'а не дерутся
за одни сессии. Если аккаунтов на окно не хватает — шард пишет причину и
завершается без набега, job не краснеет.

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
CLIENT_DIR=../nulls-nonce SHARD=1 PER=5 \
CLUB='#ABC123' ACCOUNTS_B64="$(base64 -w0 accounts.tgz)" \
node scripts/raid.mjs
```

Без нужных входных данных (`ACCOUNTS_B64`, `CLUB`, каталог клиента) скрипт
печатает причину и завершается с кодом 0 — job не краснеет.

## Набеги с раннеров

`raid.yml` — матрица из четырёх шардов (`shard: [1,2,3,4]`, `max-parallel: 4`).
Каждый шард независимо клонирует клиент, ставит зависимости и запускает
`club-rush.js attack` со своим окном аккаунтов. `timeout-minutes: 15`,
`concurrency: raid-${{ github.ref }}` — набеги не наслаиваются.

Входные данные `workflow_dispatch`:

| Input | По умолчанию | Что делает |
|---|---|---|
| `club` | — | Один тег, например `#ABC123`. |
| `clubs` | — | Список через запятую; переопределяет `club`. Шард N берёт `clubs[(N-1) % len]`. |
| `per` | `5` | Ботов на клуб (1–10). |
| `minutes` | `5` | Минуты на прогон (1–10). |
| `direct` | `true` | Раннеры ходят напрямую: их IP не забанены, прокси не нужны. `false` — брать пул из `data`. |

Если задан один клуб, все четыре шарда идут в него, но с разными аккаунтами
(окна 1–5, 6–10, 11–15, 16–20). Если список из четырёх — у каждого шарда свой.

Запуск вручную:

```sh
gh workflow run raid.yml -f club='#ABC123' -f per=5 -f minutes=5 -f direct=true
gh workflow run raid.yml -f clubs='#ABC123,#DEF456,#GHI789,#JKL012' -f per=5
```

`raid-watch.yml` — cron `0 */2 * * *`: читает `out/clubs.json` из ветки `data`
(его обновляет `fetch-clubs.mjs` в `proxy-harvest` каждые 30 минут, если заданы
`GH_PAT`, `CLIENT_REPO` и `ACCOUNTS_B64`) и запускает `raid.yml` на 4 клуба.
Если файла нет — берёт `DEFAULT_CLUBS` из переменной репозитория. Dispatch идёт
через `GH_PAT`, потому что `GITHUB_TOKEN` не создаёт workflow-события.

### Лимиты

- Потолок GitHub на job — 6 часов; у нас `timeout-minutes: 15`, прогон 5 минут.
- Приватный репозиторий на бесплатном плане: 2000 минут Actions в месяц.
  Арифметика: 4 шарда × ~5 минут = ~20 минут за запуск, cron раз в 2 часа —
  12 запусков в день, ~240 минут в день. Это ~8 дней квоты, дальше job'ы
  встанут с биллинг-ошибкой. Варианты: сделать репозиторий публичным
  (стандартные раннеры бесплатны без лимита минут), уменьшить `shards`
  до 2 или разредить cron.
- `proxy-harvest` каждые 30 минут тоже ест квоту (~5 минут на прогон):
  на приватном плане это основная статья расхода, не raid.

## Набег: что именно запускается

```
node tools/club-rush.js attack --club "$CLUB" --accounts <окно> --bots "$PER" \
  --concurrency 5 --max-rate 20 --burst-delay 600 --message-cycle 30 \
  --text "t.me/PrivateGear" --exit-mode never --minutes "$MINUTES" --direct=1
```

Параметры переопределяются env: `SHARD`, `PER` (или `BOTS`), `DIRECT`,
`CONCURRENCY`, `MAX_RATE`, `BURST_DELAY`, `MESSAGE_CYCLE`, `TEXT`, `EXIT_MODE`,
`MINUTES`. При `DIRECT=0` пул берётся из `out/proxies.txt`; если он пуст,
набег всё равно идёт с `--direct=1` и пишет об этом в лог.

## Ограничения

- Публичные прокси живут недолго: пул обновляется каждые 30 минут, поэтому
  raid всегда тянет свежую ветку `data`.
- `proxy-check` и `proxy-harvest` пишут в одну ветку — они сериализованы
  общей concurrency-группой `proxy-data`.
- Cron на GitHub Actions может задерживаться на 5–15 минут — это нормально.
- Раннеру нужен исходящий TCP; корпоративные блокировки на github-hosted
  раннерах не применяются.