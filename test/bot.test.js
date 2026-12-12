import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { handleUpdate, webhookSecret } from '../server/src/bot.js';

const env = { BOT_TOKEN: '123:test', APP_URL: 'https://example.github.io/DURAKMASTER/' };
const secret = await webhookSecret(env.BOT_TOKEN);

// Подменяем fetch, чтобы смотреть, что бот отправил в Telegram.
async function run(update, { headers = { 'x-telegram-bot-api-secret-token': secret }, fail = false } = {}) {
  const sent = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    sent.push({ url, body: JSON.parse(init.body) });
    return new Response('{}', { status: fail ? 500 : 200 });
  };
  try {
    const res = await handleUpdate(new Request('https://worker/bot', { method: 'POST', headers, body: JSON.stringify(update) }), env);
    return { res, sent };
  } finally {
    globalThis.fetch = real;
  }
}
const message = (text, extra = {}) => ({ message: { chat: { id: 77, type: 'private' }, from: { first_name: 'Марк' }, text, ...extra } });

test('секрет webhook совпадает с тем, что считает деплой: sha256("<токен>:webhook")', async () => {
  assert.equal(secret, createHash('sha256').update('123:test:webhook').digest('hex'));
  assert.match(secret, /^[0-9a-f]{64}$/);
});

test('запрос без верного секрета отклоняется и ничего не отправляет', async () => {
  for (const headers of [{}, { 'x-telegram-bot-api-secret-token': 'wrong' }]) {
    const { res, sent } = await run(message('/start'), { headers });
    assert.equal(res.status, 403);
    assert.equal(sent.length, 0);
  }
});

test('/start присылает кнопку, открывающую мини-приложение', async () => {
  const { res, sent } = await run(message('/start'));
  assert.equal(res.status, 200);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, 'https://api.telegram.org/bot123:test/sendMessage');
  assert.equal(sent[0].body.chat_id, 77);
  assert.match(sent[0].body.text, /^Привет, Марк!/);
  assert.deepEqual(sent[0].body.reply_markup.inline_keyboard, [[{ text: 'Играть в дурака', web_app: { url: 'https://example.github.io/DURAKMASTER/' } }]]);
});

test('/start с кодом стола открывает именно этот стол; мусорный код игнорируется', async () => {
  const ok = await run(message('/start abc123def456'));
  assert.equal(ok.sent[0].body.reply_markup.inline_keyboard[0][0].web_app.url, 'https://example.github.io/DURAKMASTER/?room=abc123def456');
  const bad = await run(message('/start <script>'));
  assert.equal(bad.sent[0].body.reply_markup.inline_keyboard[0][0].web_app.url, 'https://example.github.io/DURAKMASTER/');
  const named = await run(message('/start@durak_bot'));
  assert.equal(named.sent.length, 1);
});

test('остальное бот не трогает: обычный текст, другие команды, группы, не-сообщения', async () => {
  for (const update of [message('привет'), message('/startfoo'), message('/help'), message('/start', { chat: { id: -5, type: 'group' } }), { edited_message: {} }, {}]) {
    const { res, sent } = await run(update);
    assert.equal(res.status, 200);
    assert.equal(sent.length, 0);
  }
});

test('сбой Telegram не превращается в ошибку webhook (иначе Telegram будет присылать /start повторно)', async () => {
  const { res } = await run(message('/start'), { fail: true });
  assert.equal(res.status, 200);
});
