import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Hall, HALL_KEEP } from '../server/src/hall.js';
import { setTgFetch, clearTgCache } from '../server/src/tg.js';

const TOKEN = '123:test';
function sign(id) {
  const data = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: `u${id}` }) };
  const check = Object.entries(data).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  return new URLSearchParams({ ...data, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

let members = () => 'member';
setTgFetch(async (url, init) => Response.json({ ok: true, result: { status: members(JSON.parse(init.body).user_id) } }));

function harness({ banned = [], subscribe = { required: true, channels: [{ chat: '@chan', url: 'https://t.me/chan', title: 'c' }] } } = {}) {
  const sockets = [];
  const store = new Map();
  const ctx = { getWebSockets: () => sockets, storage: { get: async (k) => structuredClone(store.get(k)), put: async (k, v) => store.set(k, structuredClone(v)) } };
  const bankStub = { idFromName: () => 'main', get: () => ({ fetch: async (url, init) => { const b = JSON.parse(init.body); return Response.json({ banned: banned.includes(b.user.id), subscribe }); } }) };
  const hall = new Hall(ctx, { BOT_TOKEN: TOKEN, ADMIN_ID: '9', BANK: bankStub });
  const join = async (id) => {
    const ws = { out: [], send(m) { this.out.push(JSON.parse(m)); }, serializeAttachment(u) { this.user = u; }, deserializeAttachment() { return this.user; } };
    sockets.push(ws);
    await hall.webSocketMessage(ws, JSON.stringify({ type: 'hello', initData: sign(id) }));
    return ws;
  };
  const say = (ws, msg) => hall.webSocketMessage(ws, JSON.stringify(msg));
  const last = (ws, type) => ws.out.findLast((m) => m.type === type);
  return { hall, store, join, say, last, sockets };
}

test('общий чат: история, сообщения всем, «мои» помечены, id игроков не раскрываются', async () => {
  const h = harness();
  const a = await h.join(1);
  assert.deepEqual(h.last(a, 'hist'), { type: 'hist', messages: [], admin: false, online: 1 });
  const b = await h.join(2);
  assert.equal(h.last(a, 'online').n, 2);
  await h.say(a, { type: 'say', text: '  всем   привет ' });
  const got = h.last(b, 'msg').m;
  assert.deepEqual([got.text, got.name, got.mine, got.admin], ['всем привет', 'u1', false, false]);
  assert.equal(h.last(a, 'msg').m.mine, true);
  assert.ok(!JSON.stringify(b.out).includes('"by"'), 'Telegram-id автора другим не уходит');
  const c = await h.join(3);
  assert.equal(h.last(c, 'hist').messages.length, 1, 'новичок видит историю');
  await h.say(b, { type: 'say', text: 'x'.repeat(1000) });
  assert.equal(h.last(a, 'msg').m.text.length, 300);
});

test('общий чат: защита от спама и ссылок, лента ограничена', async () => {
  const h = harness();
  const a = await h.join(1);
  await h.say(a, { type: 'say', text: 'раз' });
  await h.say(a, { type: 'say', text: 'два' });
  assert.equal(h.last(a, 'error').message, 'Не так быстро');
  h.hall.last.clear();
  for (const t of ['заходи на https://scam.example', 'пиши @scammer_bot', 't.me/joinchat']) {
    await h.say(a, { type: 'say', text: t });
    assert.equal(h.last(a, 'error').message, 'Ссылки и упоминания в общем чате запрещены');
    h.hall.last.clear();
  }
  const boss = await h.join(9);
  for (let i = 0; i < HALL_KEEP + 5; i++) await h.say(boss, { type: 'say', text: `новости ${i} t.me/chan` });
  assert.equal(h.store.get('log').length, HALL_KEEP, 'владельцу можно ссылки и без паузы, лента обрезается');
});

test('общий чат: без подписки и заблокированным писать нельзя', async () => {
  clearTgCache();
  members = (id) => (id === 4 ? 'left' : 'member');
  const h = harness({ banned: [5] });
  const x = await h.join(4);
  assert.deepEqual([h.last(x, 'error').message, h.last(x, 'error').needSub[0].chat], ['Чтобы писать в общий чат, подпишитесь на наш канал', '@chan']);
  await h.say(x, { type: 'say', text: 'hi' });
  assert.equal(h.last(x, 'error').message, 'Нет авторизации');
  const y = await h.join(5);
  assert.equal(h.last(y, 'error').message, 'Аккаунт заблокирован');
  members = () => 'member';
  clearTgCache();
});

test('модерация: только владелец удаляет, глушит и чистит ленту', async () => {
  const h = harness();
  const a = await h.join(1);
  const boss = await h.join(9);
  assert.equal(h.last(boss, 'hist').admin, true);
  await h.say(a, { type: 'say', text: 'плохое' });
  const id = h.last(boss, 'msg').m.id;
  await h.say(a, { type: 'del', id });
  assert.equal(h.last(a, 'error').message, 'Нет доступа');
  await h.say(boss, { type: 'mute', id, minutes: 60 });
  assert.equal(h.last(a, 'del').id, id, 'сообщения заглушённого убраны у всех');
  assert.match(h.last(boss, 'toast').text, /u1 не сможет писать 60 мин/);
  h.hall.last.clear();
  await h.say(a, { type: 'say', text: 'снова' });
  assert.match(h.last(a, 'error').message, /не можете писать в чат до/);
  await h.say(boss, { type: 'say', text: 'правила чата' });
  await h.say(boss, { type: 'del', id: h.last(boss, 'msg').m.id });
  assert.equal(h.store.get('log').length, 0);
  await h.say(boss, { type: 'say', text: 'ещё' });
  await h.say(boss, { type: 'clear' });
  assert.deepEqual(h.last(a, 'hist').messages, []);
});
