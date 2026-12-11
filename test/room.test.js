import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Room, REACTIONS } from '../server/src/room.js';
import { botMove } from '../server/src/bot.js';
import { actor } from '../server/src/engine.js';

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
  const room = new Room(ctx, { BOT_TOKEN: TOKEN });
  const join = async (id, opts, extra = {}) => {
    const ws = { out: [], send(m) { this.out.push(JSON.parse(m)); }, serializeAttachment(u) { this.user = u; }, deserializeAttachment() { return this.user; } };
    sockets.push(ws);
    await room.webSocketMessage(ws, JSON.stringify({ type: 'hello', initData: sign(id), opts, ...extra }));
    return ws;
  };
  const say = (ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
  const last = (ws, type) => ws.out.findLast((m) => m.type === type);
  return { room, store, alarms, join, say, last };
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

test('лобби: создатель добавляет и убирает ботов, игра по кнопке', async () => {
  const { join, say, last } = harness();
  const host = await join(1, { seats: 3 });
  const guest = await join(2);
  await say(guest, { type: 'addBot' });
  assert.match(last(guest, 'error').message, /создатель/);
  await say(host, { type: 'addBot' });
  const lobby = last(host, 'lobby');
  assert.equal(lobby.players.length, 3);
  assert.equal(lobby.players[2].bot, true);
  assert.equal(lobby.players[2].photo, '');
  await say(host, { type: 'addBot' });
  assert.equal(last(host, 'error').message, 'Лобби заполнено');
  assert.equal(last(host, 'lobby').players.length, 3, 'бот не должен запускать игру сам');
  await say(host, { type: 'kickBot', seat: 1 });
  assert.equal(last(host, 'error').message, 'Это не бот');
  await say(host, { type: 'kickBot', seat: 2 });
  assert.equal(last(host, 'lobby').players.length, 2);
  await say(host, { type: 'addBot' });
  await say(host, { type: 'start' });
  assert.equal(last(host, 'state').players.filter((p) => p.bot).length, 1);
});

test('игра с ботами: человек и боты доигрывают партию через сервер до конца', async () => {
  for (const [seats, transfer] of [[2, false], [3, true], [4, false]]) {
    const { room, store, join, say, last } = harness();
    const me = await join(1, { seats, deckSize: 36, transfer }, { solo: true });
    assert.equal(last(me, 'state').players.filter((p) => p.bot).length, seats - 1);
    for (let step = 0; !store.get('room').game.over; step++) {
      assert.ok(step < 3000, 'партия не заканчивается');
      const r = store.get('room');
      const seat = actor(r.game);
      if (r.players[seat].bot) {
        assert.ok(r.botAt, 'боту не назначен ход');
        r.botAt = Date.now() - 1;
        store.set('room', r);
        await room.alarm();
      } else {
        await say(me, botMove(r.game, seat)); // человека играем той же логикой
      }
    }
    assert.ok(!me.out.some((m) => m.type === 'error'), JSON.stringify(me.out.find((m) => m.type === 'error')));
    assert.ok(me.out.some((m) => m.type === 'reaction'), 'боты должны отреагировать на конец партии');
    await say(me, { type: 'rematch' });
    assert.equal(last(me, 'state').over, false);
  }
});
