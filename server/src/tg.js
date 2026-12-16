// Обращения к Telegram Bot API: сообщения от бота и проверка подписки на каналы.
// fetch можно подменить в тестах через setTgFetch.
let tgFetch = (...a) => fetch(...a);
export const setTgFetch = (f) => {
  tgFetch = f;
  memberCache.clear();
};
export const clearTgCache = () => memberCache.clear();

// Ответ Telegram как есть ({ ok, result } или { ok: false, description }); сетевой сбой тоже превращаем в { ok: false }.
export async function tgCall(env, method, body) {
  if (!env.BOT_TOKEN) return { ok: false, description: 'нет BOT_TOKEN' };
  try {
    const res = await tgFetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => null);
    return json || { ok: false, error_code: res.status, description: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, description: `сеть: ${e.message}` };
  }
}

// Файл в личку (резервные копии и отчёты): multipart, имя и подпись.
export async function tgUpload(env, chatId, filename, content, type, caption = '') {
  if (!env.BOT_TOKEN) return { ok: false, description: 'нет BOT_TOKEN' };
  const form = new FormData();
  form.append('chat_id', String(chatId));
  if (caption) form.append('caption', caption);
  form.append('document', new Blob([content], { type }), filename);
  try {
    const res = await tgFetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendDocument`, { method: 'POST', body: form });
    return (await res.json().catch(() => null)) || { ok: false, description: `HTTP ${res.status}` };
  } catch (e) {
    return { ok: false, description: `сеть: ${e.message}` };
  }
}

// Файл, который игрок прислал боту (документы для верификации): только для админки.
export async function tgFile(env, fileId) {
  const r = await tgCall(env, 'getFile', { file_id: fileId });
  if (!r.ok) return null;
  const res = await tgFetch(`https://api.telegram.org/file/bot${env.BOT_TOKEN}/${r.result.file_path}`, { method: 'GET' });
  return res.ok ? res : null;
}

export const sendMessage = (env, chatId, text, extra = {}) => tgCall(env, 'sendMessage', { chat_id: chatId, text, disable_web_page_preview: true, ...extra });

// Кнопка, открывающая мини-приложение (в личных сообщениях бота); room — сразу за этот стол.
export function appButton(env, text = '🃏 Играть', room = '') {
  if (!env.APP_URL) return undefined;
  const url = new URL(env.APP_URL);
  if (room) url.searchParams.set('room', room);
  return { inline_keyboard: [[{ text, web_app: { url: url.toString() } }]] };
}

// Канал задаётся как @username или числовой id; ссылку для кнопки строим из username, если её не дали.
export function normChannel(input) {
  const s = String(input || '').trim();
  const m = s.match(/^(?:https?:\/\/)?(?:t\.me|telegram\.me)\/([A-Za-z0-9_]{4,32})\/?$/i) || s.match(/^@?([A-Za-z][A-Za-z0-9_]{3,31})$/);
  if (m) return { chat: `@${m[1]}`, url: `https://t.me/${m[1]}` };
  if (/^-100\d{5,20}$/.test(s)) return { chat: s, url: '' };
  return null;
}

const memberCache = new Map(); // «канал:игрок» -> { ok, at }: подписанных помним 10 минут, неподписанных — 10 секунд
const IN = ['creator', 'administrator', 'member'];

// Каналы, на которые игрок не подписан. Если бот не может проверить канал (не админ, канал удалён, сеть),
// игрока не блокируем: из-за ошибки в настройках игра не должна вставать у всех.
export async function missingChannels(env, userId, channels = [], { fresh = false } = {}) {
  const out = [];
  for (const ch of channels) {
    const key = `${ch.chat}:${userId}`;
    const hit = memberCache.get(key);
    if (!fresh && hit && Date.now() - hit.at < (hit.ok ? 600_000 : 10_000)) {
      if (!hit.ok) out.push(ch);
      continue;
    }
    const r = await tgCall(env, 'getChatMember', { chat_id: ch.chat, user_id: Number(userId) });
    let ok = true;
    if (r.ok) ok = IN.includes(r.result?.status) || (r.result?.status === 'restricted' && r.result?.is_member === true);
    else if (/user not found|participant_id_invalid/i.test(r.description || '')) ok = false;
    memberCache.set(key, { ok, at: Date.now() });
    if (memberCache.size > 5000) memberCache.delete(memberCache.keys().next().value);
    if (!ok) out.push(ch);
  }
  return out;
}

// Для админки: видит ли бот канал и может ли проверять подписчиков (для этого бот должен быть админом канала).
export async function probeChannel(env, chat) {
  const info = await tgCall(env, 'getChat', { chat_id: chat });
  if (!info.ok) return { ok: false, error: info.description || 'канал не найден' };
  const botId = Number(String(env.BOT_TOKEN).split(':')[0]);
  const me = await tgCall(env, 'getChatMember', { chat_id: chat, user_id: botId });
  const admin = me.ok && ['administrator', 'creator'].includes(me.result?.status);
  return {
    ok: admin, title: info.result?.title || '', username: info.result?.username || '',
    error: admin ? '' : 'бот не админ канала: добавьте его в администраторы, иначе подписку проверить нельзя',
  };
}

// Запрещённые слова в чатах заменяются звёздочками (ищем и внутри слов, без учёта регистра).
export function maskBad(text, words = []) {
  if (!Array.isArray(words) || !words.length) return text;
  let out = text;
  for (const w of words) {
    if (!w) continue;
    const re = new RegExp(String(w).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    out = out.replace(re, (m) => '*'.repeat([...m].length));
  }
  return out;
}
