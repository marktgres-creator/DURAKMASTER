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

const bankRpc = async (env, body) => (await env.BANK.get(env.BANK.idFromName('main')).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify(body) })).json();

// Документы лежат рядом с мини-приложением (web/legal).
const legalUrl = (env, name) => new URL(`legal/${name}.html`, env.APP_URL).toString();
const TERMS_TEXT = (env) => `Прежде чем играть, ознакомьтесь с документами:\n\n• Пользовательское соглашение: ${legalUrl(env, 'terms')}\n• Лицензионное соглашение: ${legalUrl(env, 'license')}\n• Политика конфиденциальности: ${legalUrl(env, 'privacy')}\n• Правила игры и платных столов: ${legalUrl(env, 'rules')}\n\nНажимая «Принимаю», вы подтверждаете, что вам исполнилось 18 лет, вы прочитали документы и согласны с ними.`;

// Кнопка «Принимаю» под документами.
async function acceptFromBot(update, env) {
  const q = update.callback_query;
  await call(env, 'answerCallbackQuery', { callback_query_id: q.id, text: 'Спасибо! Приятной игры' }).catch(() => {});
  if (!env.BANK) return;
  await bankRpc(env, { op: 'terms', user: { id: q.from.id, name: q.from.first_name || 'Игрок', photo: '' } });
  if (q.message) await call(env, 'editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
  await call(env, 'sendMessage', { chat_id: q.from.id, text: '✅ Условия приняты. Нажмите кнопку, чтобы начать.', reply_markup: { inline_keyboard: [[{ text: 'Играть в дурака', web_app: { url: env.APP_URL } }]] } }).catch(() => {});
}

export async function handleUpdate(request, env) {
  if (!env.BOT_TOKEN || request.headers.get('x-telegram-bot-api-secret-token') !== (await webhookSecret(env.BOT_TOKEN))) {
    return new Response('forbidden', { status: 403 });
  }
  const update = await request.json().catch(() => null);
  if (update?.callback_query?.data === 'terms_ok') {
    await acceptFromBot(update, env).catch(() => {});
    return new Response('ok');
  }
  const msg = update?.message;
  const match = msg?.chat?.type === 'private' && typeof msg.text === 'string' ? msg.text.match(START) : null;
  if (match) {
    // /start <код стола> — приглашение: открываем сразу этот стол
    const url = new URL(env.APP_URL);
    if (match[1] && ROOM.test(match[1])) url.searchParams.set('room', match[1]);
    const name = msg.from?.first_name ? `Привет, ${msg.from.first_name}! ` : 'Привет! ';
    const keyboard = [[{ text: 'Играть в дурака', web_app: { url: url.toString() } }]];
    let channels = [];
    if (env.BANK && msg.from) { // первый визит: сначала соглашения
      const st = await bankRpc(env, { op: 'termsState', id: msg.from.id }).catch(() => ({ accepted: true }));
      if (!st.accepted) {
        await call(env, 'sendMessage', { chat_id: msg.chat.id, text: `${name}${TERMS_TEXT(env)}`, disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: '✅ Принимаю', callback_data: 'terms_ok' }]] } }).catch(() => {});
        return new Response('ok');
      }
    }
    if (env.BANK) { // кнопки обязательных каналов: подписка нужна, чтобы играть
      try {
        const cfg = await (await env.BANK.get(env.BANK.idFromName('main')).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'pubCfg' }) })).json();
        if (cfg.subscribe?.required) channels = cfg.subscribe.channels.filter((c) => c.url);
      } catch {
        // без кнопок каналов
      }
    }
    for (const c of channels) keyboard.push([{ text: `📢 ${c.title || 'Наш канал'}`, url: c.url }]);
    try {
      await call(env, 'sendMessage', {
        chat_id: msg.chat.id,
        text: `${name}Это Дурак онлайн: ищите соперников или зовите друзей за свой стол — бесплатно или на ставки.${channels.length ? '\n\nЧтобы играть, подпишитесь на наш канал с новостями.' : ''}\n\nНажмите кнопку, чтобы начать.`,
        reply_markup: { inline_keyboard: keyboard },
      });
    } catch {
      // Telegram повторяет доставку при ошибке, а отвечать на /start дважды не нужно
    }
  } else if (msg?.chat?.type === 'private' && msg.from && env.BANK && String(msg.from.id) !== String(env.ADMIN_ID)) {
    await supportMessage(msg, env).catch(() => {});
  }
  return new Response('ok');
}

// Всё остальное, что игрок пишет боту, — обращение в поддержку (фото и документы — в том числе для верификации).
async function supportMessage(msg, env) {
  const text = String(msg.text || msg.caption || '').slice(0, 2000);
  if (/^\/(help|support)/.test(text) || (/^\//.test(text) && !msg.photo && !msg.document)) {
    await call(env, 'sendMessage', { chat_id: msg.chat.id, text: 'Напишите сюда свой вопрос одним сообщением — поддержка ответит здесь же.\nДля верификации пришлите фото паспорта (разворот с фото) и селфи с паспортом в руке.' });
    return;
  }
  const photo = Array.isArray(msg.photo) && msg.photo.length ? msg.photo.at(-1).file_id : '';
  const file = photo || msg.document?.file_id || '';
  if (!text && !file) return;
  const user = { id: msg.from.id, name: msg.from.first_name || 'Игрок', photo: '' };
  const res = await env.BANK.get(env.BANK.idFromName('main')).fetch('https://bank/rpc', {
    method: 'POST', body: JSON.stringify({ op: 'ticketIn', user, text, file, kind: photo ? 'photo' : msg.document ? 'document' : 'text' }),
  });
  const r = await res.json();
  if (r.isNew) await call(env, 'sendMessage', { chat_id: msg.chat.id, text: `Обращение №${r.ticket} принято. Ответим здесь же, обычно в течение нескольких часов.` });
  else if (file) await call(env, 'sendMessage', { chat_id: msg.chat.id, text: 'Файл получен, передали в поддержку.' });
}
