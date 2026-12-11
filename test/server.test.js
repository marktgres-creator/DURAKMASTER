import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { verifyInitData } from '../server/src/auth.js';
import { Room } from '../server/src/room.js';

const TOKEN = '123:test';
function sign(id) {
  const data = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: `u${id}` }) };
  const check = Object.entries(data).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  return new URLSearchParams({ ...data, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

test('подпись Telegram проверяется', async () => {
  assert.equal((await verifyInitData(sign(1), TOKEN)).id, 1);
  assert.equal(await verifyInitData(sign(1), 'other'), null);
  assert.equal(await verifyInitData(sign(1).replace('u1', 'u2'), TOKEN), null);
  assert.equal(await verifyInitData(sign(1), TOKEN, 60, Date.now() + 120000), null);
});

test('лобби: создатель задаёт правила, игра стартует когда все в сборе', async () => {
  const sockets = [];
  const store = new Map();
  const ctx = {
    getWebSockets: () => sockets,
    storage: { get: async (k) => structuredClone(store.get(k)), put: async (k, v) => store.set(k, structuredClone(v)) },
  };
  const room = new Room(ctx, { BOT_TOKEN: TOKEN });
  const join = async (id, opts) => {
    const ws = { out: [], send(m) { this.out.push(JSON.parse(m)); }, serializeAttachment(u) { this.user = u; }, deserializeAttachment() { return this.user; } };
    sockets.push(ws);
    await room.webSocketMessage(ws, JSON.stringify({ type: 'hello', initData: sign(id), opts }));
    return ws;
  };
  assert.equal((await join(9)).out.at(-1).message, 'Лобби не найдено');
  const a = await join(1, { seats: 3, deckSize: 52, transfer: true });
  assert.equal(a.out.at(-1).type, 'lobby');
  assert.equal(a.out.at(-1).opts.deckSize, 52);
  const b = await join(2);
  assert.equal(b.out.at(-1).type, 'lobby');
  assert.equal(a.out.at(-1).players.length, 2);
  const c = await join(3);
  assert.equal(c.out.at(-1).type, 'state');
  assert.equal(c.out.at(-1).hand.length, 6);
  assert.equal(a.out.at(-1).counts.length, 3);
  assert.equal((await join(4)).out.at(-1).message, 'Игра уже идёт');
});
