import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Room, REACTIONS } from '../server/src/room.js';
import { Matchmaker } from '../server/src/match.js';

const TOKEN = '123:test';
function sign(id) {
  const data = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: `u${id}` }) };
  const check = Object.entries(data).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  return new URLSearchParams({ ...data, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

function harness() {
  const sockets = [];
  const store = new Map();
  const alarms = [];
  const ctx = {
    getWebSockets: () => sockets,
    storage: {
      get: async (k) => structuredClone(store.get(k)),
      put: async (k, v) => store.set(k, structuredClone(v)),
      setAlarm: async (t) => alarms.push(t),
    },
  };
  const calls = [];
  const env = { BOT_TOKEN: TOKEN, MATCH: { idFromName: () => 'main', get: () => ({ fetch: async (url, init) => calls.push([new URL(url).pathname, JSON.parse(init.body)]) }) } };
  const room = new Room(ctx, env);
  room.roomId = 'room12345';
  const join = async (id, opts, extra = {}) => {
    const ws = { out: [], send(m) { this.out.push(JSON.parse(m)); }, serializeAttachment(u) { this.user = u; }, deserializeAttachment() { return this.user; } };
    sockets.push(ws);
    await room.webSocketMessage(ws, JSON.stringify({ type: 'hello', initData: sign(id), opts, ...extra }));
    return ws;
  };
  const say = (ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
  const last = (ws, type) => ws.out.findLast((m) => m.type === type);
  return { room, store, alarms, sockets, calls, join, say, last };
}

test('чат: сообщения доходят всем, новичок получает историю, таймер хода не трогается', async () => {
  const { store, join, say, last } = harness();
  const a = await join(1, { seats: 3 });
  const b = await join(2);
  await say(a, { type: 'chat', text: '  привет   всем  ' });
  assert.equal(last(a, 'chat').msg.text, 'привет всем');
  assert.equal(last(a, 'chat').msg.mine, true);
  assert.equal(last(b, 'chat').msg.mine, false);
  assert.equal(last(b, 'chat').msg.name, 'u1');
  const c = await join(3); // игра стартует, но история чата приходит
  assert.equal(last(c, 'chatlog').messages.length, 1);

  const before = store.get('room').deadline;
  assert.ok(before);
  await say(b, { type: 'chat', text: 'x'.repeat(500) });
  assert.equal(last(a, 'chat').msg.text.length, 200);
  assert.equal(store.get('room').deadline, before, 'чат сбросил таймер хода');
});

test('чат и реакции: частые сообщения пропускаются, лишнее отклоняется', async () => {
  const { join, say, last } = harness();
  const a = await join(1, { seats: 2 });
  await join(2);
  await say(a, { type: 'chat', text: 'раз' });
  await say(a, { type: 'chat', text: 'два' });
  assert.equal(a.out.filter((m) => m.type === 'chat').length, 1);
  await say(a, { type: 'chat', text: '   ' });
  assert.equal(a.out.filter((m) => m.type === 'chat').length, 1);

  await say(a, { type: 'react', id: REACTIONS[0] });
  assert.deepEqual(last(a, 'reaction'), { type: 'reaction', seat: 0, id: REACTIONS[0] });
  await say(a, { type: 'react', id: 'crown' });
  assert.equal(a.out.filter((m) => m.type === 'reaction').length, 1, 'вторая реакция подряд должна пропускаться');
  const b = a; // эта же комната, другой id реакции — отклоняется списком
  await say(b, { type: 'react', id: '💩' });
  assert.equal(last(a, 'error').message, 'Неизвестная реакция');
});

test('открытый стол появляется в списке, пока есть места, и пропадает, когда заполнен', async () => {
  const { calls, join } = harness();
  await join(1, { seats: 2, public: true });
  assert.deepEqual(calls.at(-1), ['/set', { id: 'room12345', host: 'u1', opts: { seats: 2, deckSize: 36, transfer: false }, players: 1 }]);
  await join(2);
  assert.equal(calls.at(-1)[0], '/del');
  const closed = harness();
  await closed.join(1, { seats: 2 });
  assert.equal(closed.calls.length, 0, 'закрытый стол не должен попадать в список');
});

test('выход из лобби освобождает место, из партии — засчитывает поражение', async () => {
  const { join, say, last, store, calls } = harness();
  const a = await join(1, { seats: 3, public: true });
  const b = await join(2);
  await say(b, { type: 'leave' });
  assert.equal(last(a, 'lobby').players.length, 1);
  assert.equal(calls.at(-1)[1].players, 1);
  await say(b, { type: 'chat', text: 'я ушёл' });
  assert.equal(last(b, 'error').message, 'Нет авторизации', 'вышедший не должен писать в комнату');

  const c = await join(3);
  const d = await join(4); // стол из трёх: a, c, d — партия началась
  assert.equal(last(d, 'state').n, 3);
  await say(c, { type: 'leave' });
  const g = last(a, 'state');
  assert.ok(g.over && g.left);
  assert.equal(g.loser, 1);
  assert.equal(store.get('room').players[1].left, true);
  await say(a, { type: 'rematch' });
  assert.equal(last(a, 'state').n, 2, 'вышедший в новую партию не попадает');
});

test('реванш, когда соперник вышел, возвращает в лобби', async () => {
  const { join, say, last, calls } = harness();
  const a = await join(1, { seats: 2, public: true });
  const b = await join(2);
  await say(b, { type: 'leave' });
  await say(a, { type: 'rematch' });
  assert.equal(last(a, 'lobby').players.length, 1);
  assert.equal(calls.at(-1)[0], '/set', 'стол снова открыт для поиска');
});

test('лобби чистится от тех, кто закрыл приложение', async () => {
  const { room, join, last, sockets, store } = harness();
  const a = await join(1, { seats: 3 });
  const b = await join(2);
  sockets.splice(sockets.indexOf(b), 1); // b закрыл приложение и не вернулся
  await room.webSocketClose();
  await room.alarm();
  assert.equal(last(a, 'lobby').players.length, 1);
  assert.equal(store.get('room').players.length, 1);
});

test('список столов: добавление, удаление и срок жизни', async () => {
  const store = new Map();
  const mm = new Matchmaker({ storage: { get: async (k) => structuredClone(store.get(k)), put: async (k, v) => store.set(k, structuredClone(v)) } });
  const call = async (path, body) => (await mm.fetch(new Request(`https://match${path}`, body ? { method: 'POST', body: JSON.stringify(body) } : {}))).json();
  const opts = { seats: 2, deckSize: 36, transfer: false };
  await call('/set', { id: 'a', host: 'Анна', opts, players: 1 });
  await call('/set', { id: 'b', host: 'Боря', opts, players: 1 });
  assert.deepEqual((await call('/list')).map((t) => t.id), ['a', 'b']);
  await call('/del', { id: 'a' });
  assert.deepEqual((await call('/list')).map((t) => t.id), ['b']);
  const old = store.get('tables');
  old.b.t -= 21 * 60 * 1000;
  store.set('tables', old);
  assert.deepEqual(await call('/list'), []);
  assert.equal((await mm.fetch(new Request('https://match/nope'))).status, 404);
});
