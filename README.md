# DURAKMASTER

Telegram mini app: подкидной дурак онлайн на двоих. Игра бесплатная, без ставок.

- `web/` — интерфейс (GitHub Pages)
- `server/` — сервер (Cloudflare Workers + Durable Objects)
- `test/` — тесты (`npm test`, нужен Node 20+)

## Что внутри игры

- Меню: «Найти игру» (список открытых столов и «Быстрая игра») и «Создать игру» (игроков, колода, подкидной или переводной, стол открытый или по приглашению).
- Раскладка как в популярных мобильных «Дураках»: соперники сверху, колода с козырем слева, небрежная стопка сброса справа, рука и светлая панель внизу, синее сукно.
- Выход из лобби освобождает место, выход посреди партии засчитывает поражение.
- Чат живёт в лобби; в игре он прячется в шторку, а новые сообщения появляются короткой подсказкой у аватарки.
- Свои реакции (карточка-талисман, `web/stickers.js`); список идентификаторов должен совпадать с `REACTIONS` в `server/src/room.js`.
- Список открытых столов ведёт отдельный Durable Object `Matchmaker` (`server/src/match.js`); при первом деплое Cloudflare применит миграцию `v2`.

## Бот

Бот принимает обновления через webhook на `/bot` (`server/src/bot.js`). На `/start` он присылает кнопку «Играть в дурака», которая открывает мини-приложение; `/start <код стола>` открывает сразу этот стол. Webhook и список команд регистрируются автоматически шагом деплоя в `.github/workflows/server.yml` (нужны секрет `BOT_TOKEN` и переменная `SERVER_URL`), адрес мини-приложения лежит в `APP_URL` в `server/wrangler.toml`. Если бот уже работает через `getUpdates` где-то ещё, webhook его отключит.

## Запуск

1. Бот: в @BotFather выполнить `/newbot`, сохранить токен.
2. Cloudflare: создать бесплатный аккаунт, взять Account ID и API-токен по шаблону "Edit Cloudflare Workers".
3. GitHub → Settings → Secrets and variables → Actions → **Secrets**: `BOT_TOKEN`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
4. GitHub → Settings → Pages → Source: **GitHub Actions**.
5. Actions → *Deploy server* → Run workflow. Скопировать адрес `https://durakmaster.<поддомен>.workers.dev`.
6. В @BotFather: `/newapp`, Web App URL `https://marktgres-creator.github.io/DURAKMASTER/`. Получится ссылка `https://t.me/<бот>/<приложение>`.
7. GitHub → Actions → **Variables**: `SERVER_URL` (адрес из п.5), `APP_LINK` (ссылка из п.6).
8. Actions → *Deploy mini app* → Run workflow.

## Дальше

- матчмейкинг, рейтинг, таймер хода
- донаты и реферальные выплаты, не связанные с игровыми результатами
