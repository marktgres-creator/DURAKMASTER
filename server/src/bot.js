// Telegram-бот: принимает обновления через webhook (/bot) и на /start присылает кнопку, открывающую мини-приложение.
// Webhook подписывается секретом, который выводится из BOT_TOKEN, поэтому отдельный секрет заводить не нужно;
// тот же вывод повторён в .github/workflows/server.yml, где webhook регистрируется при деплое.
const enc = new TextEncoder();

export async function webhookSecret(botToken) {
  const hash = await crypto.subtle.digest('SHA-256', enc.encode(`${botToken}:webhook`));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const START = /^\/start(?:@\w+)?(?:\s+(\S+))?\s*$/;
const ROOM = /^[A-Za-z0-9_-]{6,32}$/;

async function call(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method}: ${res.status}`);
}

export async function handleUpdate(request, env) {
  if (!env.BOT_TOKEN || request.headers.get('x-telegram-bot-api-secret-token') !== (await webhookSecret(env.BOT_TOKEN))) {
    return new Response('forbidden', { status: 403 });
  }
  const msg = (await request.json().catch(() => null))?.message;
  const match = msg?.chat?.type === 'private' && typeof msg.text === 'string' ? msg.text.match(START) : null;
  if (match) {
    // /start <код стола> — приглашение: открываем сразу этот стол
    const url = new URL(env.APP_URL);
    if (match[1] && ROOM.test(match[1])) url.searchParams.set('room', match[1]);
    const name = msg.from?.first_name ? `Привет, ${msg.from.first_name}! ` : 'Привет! ';
    try {
      await call(env, 'sendMessage', {
        chat_id: msg.chat.id,
        text: `${name}Это Дурак онлайн: ищите соперников или зовите друзей за свой стол. Бесплатно, без ставок.\n\nНажмите кнопку, чтобы начать.`,
        reply_markup: { inline_keyboard: [[{ text: 'Играть в дурака', web_app: { url: url.toString() } }]] },
      });
    } catch {
      // Telegram повторяет доставку при ошибке, а отвечать на /start дважды не нужно
    }
  }
  return new Response('ok');
}
