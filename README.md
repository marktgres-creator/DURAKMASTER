# DURAKMASTER

Telegram mini app: подкидной дурак онлайн на двоих. Игра бесплатная, без ставок.

- `web/` — интерфейс (GitHub Pages)
- `server/` — сервер (Cloudflare Workers + Durable Objects)
- `test/` — тесты (`npm test`, нужен Node 20+)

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
