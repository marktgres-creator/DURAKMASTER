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
// Язык бота — по языку Telegram (русский для России и соседних стран, иначе английский).
const isEn = (from) => !!from?.language_code && !['ru', 'uk', 'be', 'kk', 'uz', 'ky', 'tg', 'hy', 'az'].includes(String(from.language_code).slice(0, 2));
const legalEn = (env, name) => new URL(`legal/en/${name}.html`, env.APP_URL).toString();
const TERMS_EN = (env) => `Before you play, please read our documents:\n\n• Terms of Service: ${legalEn(env, 'terms')}\n• License Agreement: ${legalEn(env, 'license')}\n• Privacy Policy: ${legalEn(env, 'privacy')}\n• Game & Paid Table Rules: ${legalEn(env, 'rules')}\n\nBy tapping “I accept” you confirm that you are at least 18 years old and that you have read and agree to these documents.`;
const TERMS_TEXT = (env) => `Прежде чем играть, ознакомьтесь с документами:\n\n• Пользовательское соглашение: ${legalUrl(env, 'terms')}\n• Лицензионное соглашение: ${legalUrl(env, 'license')}\n• Политика конфиденциальности: ${legalUrl(env, 'privacy')}\n• Правила игры и платных столов: ${legalUrl(env, 'rules')}\n\nНажимая «Принимаю», вы подтверждаете, что вам исполнилось 18 лет, вы прочитали документы и согласны с ними.`;

// Кнопка «Принимаю» под документами.
async function acceptFromBot(update, env) {
  const q = update.callback_query;
  const en = isEn(q.from);
  await call(env, 'answerCallbackQuery', { callback_query_id: q.id, text: en ? 'Thank you! Enjoy the game' : 'Спасибо! Приятной игры' }).catch(() => {});
  if (!env.BANK) return;
  await bankRpc(env, { op: 'terms', user: { id: q.from.id, name: q.from.first_name || 'Игрок', photo: '' } });
  if (q.message) await call(env, 'editMessageReplyMarkup', { chat_id: q.message.chat.id, message_id: q.message.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
  await call(env, 'sendMessage', { chat_id: q.from.id, text: en ? '✅ Terms accepted. Tap the button to start.' : '✅ Условия приняты. Нажмите кнопку, чтобы начать.', reply_markup: { inline_keyboard: [[{ text: en ? 'Play Durak' : 'Играть в дурака', web_app: { url: env.APP_URL } }]] } }).catch(() => {});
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
    const en = isEn(msg.from);
    if (match[1]?.startsWith('ref_')) { // реферальная ссылка: привязываем к пригласившему (только новый игрок)
      if (env.BANK && msg.from) await bankRpc(env, { op: 'refBind', user: { id: msg.from.id, name: msg.from.first_name || 'Игрок', photo: '' }, code: match[1] }).catch(() => {});
    } else if (match[1] && ROOM.test(match[1])) url.searchParams.set('room', match[1]);
    const name = msg.from?.first_name ? `${en ? 'Hi' : 'Привет'}, ${msg.from.first_name}! ` : en ? 'Hi! ' : 'Привет! ';
    const keyboard = [[{ text: en ? 'Play Durak' : 'Играть в дурака', web_app: { url: url.toString() } }]];
    let channels = [];
    if (env.BANK && msg.from) { // первый визит: сначала соглашения
      const st = await bankRpc(env, { op: 'termsState', id: msg.from.id }).catch(() => ({ accepted: true }));
      if (!st.accepted) {
        await call(env, 'sendMessage', { chat_id: msg.chat.id, text: `${name}${en ? TERMS_EN(env) : TERMS_TEXT(env)}`, disable_web_page_preview: true, reply_markup: { inline_keyboard: [[{ text: en ? '✅ I accept' : '✅ Принимаю', callback_data: 'terms_ok' }]] } }).catch(() => {});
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
    for (const c of channels) keyboard.push([{ text: `📢 ${c.title || (en ? 'Our channel' : 'Наш канал')}`, url: c.url }]);
    try {
      await call(env, 'sendMessage', {
        chat_id: msg.chat.id,
        text: en ? `${name}This is Durak online: find opponents or invite friends to your table — for free or for stakes.${channels.length ? '\n\nTo play, subscribe to our news channel.' : ''}\n\nTap the button to start.`
          : `${name}Это Дурак онлайн: ищите соперников или зовите друзей за свой стол — бесплатно или на ставки.${channels.length ? '\n\nЧтобы играть, подпишитесь на наш канал с новостями.' : ''}\n\nНажмите кнопку, чтобы начать.`,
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
    await call(env, 'sendMessage', { chat_id: msg.chat.id, text: isEn(msg.from) ? 'Write your question here in one message — support will reply here. You can also open Profile → Support in the app.' : 'Напишите сюда свой вопрос одним сообщением — поддержка ответит здесь же. Ещё можно открыть в игре Профиль → Поддержка.' });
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
  const en = isEn(msg.from);
  if (r.isNew) await call(env, 'sendMessage', { chat_id: msg.chat.id, text: en ? `Request #${r.ticket} received. We will reply here, usually within a few hours.` : `Обращение №${r.ticket} принято. Ответим здесь же, обычно в течение нескольких часов.` });
  else if (file) await call(env, 'sendMessage', { chat_id: msg.chat.id, text: en ? 'File received and passed to support.' : 'Файл получен, передали в поддержку.' });
}
