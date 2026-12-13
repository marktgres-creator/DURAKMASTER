import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { Room, REACTIONS } from '../server/src/room.js';
import { DatabaseSync } from 'node:sqlite';
import { Matchmaker } from '../server/src/match.js';
import { Bank } from '../server/src/bank.js';

const TOKEN = '123:test';
function sign(id) {
  const data = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: `u${id}` }) };
  const check = Object.entries(data).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  return new URLSearchParams({ ...data, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

// Банк на настоящем SQL (node:sqlite): комнаты общаются с ним так же, как с Durable Object.
function makeBank() {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setAlarm() {},
  };
  return new Bank({ storage }, { PAY_MOCK: '1' });
}

function harness(withBank = false) {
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
  const bank = withBank ? makeBank() : null;
  if (bank) env.BANK = { idFromName: () => 'main', get: () => ({ fetch: (url, init) => bank.fetch(new Request(url, init)) }) };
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
  const out = (ws, type) => ws.out.filter((m) => m.type === type);
  const give = (id, usd, adult = 1) => { bank.touch({ id, name: `u${id}`, photo: '' }); bank.run('UPDATE users SET balance = balance + ?, adult = ? WHERE id = ?', Math.round(usd * 1e6), adult, id); };
  const money = (id) => ({ ...bank.one('SELECT balance, held FROM users WHERE id = ?', id) });
  return { room, store, alarms, sockets, calls, join, say, last, out, bank, give, money, env };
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
  assert.deepEqual(calls.at(-1), ['/set', { id: 'room12345', host: 'u1', opts: { seats: 2, deckSize: 36, transfer: false, stake: 0 }, players: 1 }]);
  await join(2);
  assert.equal(calls.at(-1)[0], '/del');
  const closed = harness();
  await closed.join(1, { seats: 2 });
  assert.equal(closed.calls.length, 0, 'закрытый стол не должен попадать в список');
});

// Хелперы времени: сдвигаем сохранённые сроки в прошлое и вызываем будильник.
async function due(h, patch) {
  const r = h.store.get('room');
  patch(r);
  h.store.set('room', r);
  await h.room.alarm();
}
const stored = (h) => h.store.get('room');

test('выход из лобби освобождает место', async () => {
  const { join, say, last, calls } = harness();
  const a = await join(1, { seats: 3, public: true });
  const b = await join(2);
  await say(b, { type: 'leave' });
  assert.equal(last(a, 'lobby').players.length, 1);
  assert.equal(calls.at(-1)[1].players, 1);
  await say(b, { type: 'chat', text: 'я ушёл' });
  assert.equal(last(b, 'error').message, 'Нет авторизации', 'вышедший не должен писать в комнату');
});

test('выход посреди партии: поражение, вылет, 15 секунд на согласие остальным', async () => {
  const h = harness();
  const [a, c, d] = [await h.join(1, { seats: 3 }), await h.join(2), await h.join(3)];
  assert.equal(h.last(d, 'state').n, 3);
  await h.say(c, { type: 'leave' });
  const g = h.last(a, 'state');
  assert.ok(g.over && g.left && g.loser === 1);
  assert.equal(g.players[1].gone, true);
  assert.ok(g.readyLeft > 14000 && g.readyLeft <= 15000);
  assert.deepEqual(g.ready, [false, false, false]);
  await h.say(c, { type: 'ready' });
  assert.equal(h.last(c, 'error').message, 'Нет авторизации');
  await h.say(a, { type: 'ready' });
  assert.deepEqual(h.last(a, 'state').ready, [true, false, false]);
  await h.say(d, { type: 'ready' }); // согласились все, кто остался, — ждать нечего
  const next = h.last(a, 'state');
  assert.equal(next.n, 2, 'вышедший в новую партию не попадает');
  assert.equal(next.over, false);
  assert.equal(next.players.length, 2);
});

test('обычный финал: оба соглашаются — стартует новая партия, проигравший остаётся за столом', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 2 });
  const b = await h.join(2);
  const round = h.last(a, 'state').round;
  const room = await h.room.load();
  room.game.over = true; // партия доиграна как обычно, без таймаута и выхода
  room.game.loser = 1;
  await h.room.commit(room);
  const over = h.last(a, 'state');
  assert.ok(over.over && !over.timedOut && !over.left);
  assert.equal(over.players[1].gone, false, 'проигравший обычной партии не вылетает');
  await h.say(a, { type: 'ready' });
  assert.equal(h.last(a, 'state').over, true, 'пока согласился один, ждём второго');
  assert.deepEqual(h.last(a, 'state').ready, [true, false]);
  await h.say(b, { type: 'ready' });
  const next = h.last(b, 'state');
  assert.equal(next.over, false);
  assert.equal(next.round, round + 1);
  assert.equal(next.n, 2);
});

test('не успел сходить: поражение и вылет; остальные подтверждают новую партию', async () => {
  const h = harness();
  const ws = [await h.join(1, { seats: 3 }), await h.join(2), await h.join(3)];
  await due(h, (r) => { r.deadline = Date.now() - 1; });
  const g = h.last(ws[0], 'state');
  assert.ok(g.over && g.timedOut);
  assert.equal(g.players[g.loser].gone, true);
  const left = ws.filter((_, i) => i !== g.loser);
  for (const w of left) await h.say(w, { type: 'ready' });
  const next = h.last(left[0], 'state');
  assert.equal(next.n, 2);
  assert.equal(next.over, false);
  assert.ok(h.last(ws[g.loser], 'kicked'));
  assert.match(h.last(ws[g.loser], 'kicked').reason, /вылетели/);
});

test('окно согласия истекло: кто не нажал «Играть», вылетает', async () => {
  const h = harness();
  const [a, b, c] = [await h.join(1, { seats: 3 }), await h.join(2), await h.join(3)];
  await h.say(a, { type: 'leave' }); // партия закончилась, a вылетел
  await h.say(b, { type: 'ready' });
  await due(h, (r) => { r.readyUntil = Date.now() - 1; }); // c так и не нажал
  assert.equal(stored(h).players.length, 1, 'остался один согласившийся');
  assert.equal(h.last(b, 'lobby').players.length, 1, 'стол снова ждёт игроков');
  assert.match(h.last(c, 'kicked').reason, /не подтвердили/);
  assert.equal(stored(h).readyUntil, null);
  assert.equal(stored(h).game, null);
});

test('двое согласились — партия стартует сразу; третий, кто промолчал, вылетает', async () => {
  const h = harness();
  const [a, b, c] = [await h.join(1, { seats: 3 }), await h.join(2), await h.join(3)];
  await due(h, (r) => { r.deadline = Date.now() - 1; });
  const g = h.last(a, 'state');
  const quitter = g.loser; // вылетел за таймаут
  const stay = [a, b, c].filter((_, i) => i !== quitter);
  await h.say(stay[0], { type: 'ready' });
  await due(h, (r) => { r.readyUntil = Date.now() - 1; });
  // согласился один из двух оставшихся: партии не будет
  assert.equal(stored(h).players.length, 1);
  assert.ok(h.last(stay[1], 'kicked'));
});

test('отключившегося выкидывают, если он не вернулся; вернувшегося — нет', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 3 });
  const b = await h.join(2);
  const c = await h.join(3); // стол из трёх, партия идёт
  h.sockets.splice(h.sockets.indexOf(b), 1);
  await h.room.webSocketClose(b);
  assert.equal(stored(h).dropAt.length, 1);
  assert.equal(stored(h).dropAt[0].id, 2);
  const back = await h.join(2); // вернулся вовремя
  assert.equal(stored(h).dropAt.length, 0);
  assert.ok(h.last(back, 'state'));

  h.sockets.splice(h.sockets.indexOf(c), 1);
  await h.room.webSocketClose(c);
  await due(h, (r) => { r.dropAt[0].at = Date.now() - 1; });
  const g = h.last(a, 'state');
  assert.ok(g.over && g.left, 'отключившийся не вернулся: поражение');
  assert.equal(g.loser, 2);
  assert.equal(g.players[2].gone, true);
});

test('отключившийся из лобби освобождает место', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 3 });
  const b = await h.join(2);
  h.sockets.splice(h.sockets.indexOf(b), 1);
  await h.room.webSocketClose(b);
  await due(h, (r) => { r.dropAt[0].at = Date.now() - 1; });
  assert.equal(h.last(a, 'lobby').players.length, 1);
  assert.equal(stored(h).players.length, 1);
});

test('переподключение не сбрасывает таймер хода', async () => {
  const h = harness();
  await h.join(1, { seats: 2 });
  await h.join(2);
  const before = stored(h).deadline;
  await new Promise((r) => setTimeout(r, 15));
  await h.join(1); // тот же игрок открыл приложение заново
  assert.equal(stored(h).deadline, before);
});

// Партия с заранее заданными руками: удобно проверять возможности без случайных раздач.
async function rig(h, hands, extra = {}) {
  const room = await h.room.load();
  Object.assign(room.game, { hands, trump: 'H', attacker: 0, defender: 1, table: [], taking: false, passed: [], ...extra });
  await h.room.commit(room);
}

test('отмена хода: откат к состоянию перед последним своим броском, один раз за партию', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 2 });
  const b = await h.join(2);
  await rig(h, [['6S', '9C', 'KD'], ['7S', 'AC', '8D']]);
  await h.say(a, { type: 'attack', card: '6S' });
  await h.say(b, { type: 'defend', card: '7S', target: '6S' });
  assert.equal(h.last(a, 'state').table[0].d, '7S');
  await h.say(a, { type: 'perk', name: 'undo' });
  const g = h.last(a, 'state');
  assert.deepEqual(g.table, [], 'стол очищен');
  assert.deepEqual(g.hand, ['6S', '9C', 'KD'], 'карта вернулась в руку');
  assert.deepEqual(h.last(b, 'state').hand, ['7S', 'AC', '8D'], 'и отбивающая карта соперника вернулась');
  assert.equal(g.perks.undo, 0);
  assert.equal(g.actor, 0, 'ход снова за тем, кто отменял');
  assert.equal(h.last(a, 'toast').text, 'Отмена хода: u1');
  assert.equal(h.last(b, 'toast').text, 'Отмена хода: u1');
  await h.say(a, { type: 'perk', name: 'undo' });
  assert.equal(h.last(a, 'error').message, 'Уже использовано');
  await h.say(b, { type: 'perk', name: 'undo' });
  assert.equal(h.last(b, 'error').message, 'Нечего отменять', 'у соперника после отката своих бросков нет');
});

test('подглядеть: карты видит только тот, кто подглядывает, один раз за партию', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 2 });
  const b = await h.join(2);
  await rig(h, [['6S', '9C'], ['7S', 'AC', '8D']]);
  await h.say(a, { type: 'perk', name: 'peek' });
  assert.deepEqual(h.last(a, 'peek'), { type: 'peek', seat: 1, cards: ['7S', 'AC', '8D'], ms: 6000 });
  assert.equal(h.out(b, 'peek').length, 0, 'соперник ничего не получает');
  assert.equal(h.last(a, 'state').perks.peek, 0);
  await h.say(a, { type: 'perk', name: 'peek' });
  assert.equal(h.last(a, 'error').message, 'Уже использовано');

  const t = harness();
  const [x, y, z] = [await t.join(1, { seats: 3 }), await t.join(2), await t.join(3)];
  await t.say(x, { type: 'perk', name: 'peek', seat: 0 });
  assert.equal(t.last(x, 'error').message, 'Некого подглядывать', 'себя подглядывать нельзя');
  await t.say(x, { type: 'perk', name: 'peek', seat: 2 });
  assert.equal(t.last(x, 'peek').seat, 2);
  assert.equal(t.out(y, 'peek').length + t.out(z, 'peek').length, 0);
});

test('подсветка: включается один раз, действует всю партию, только на своём ходу и только для себя', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 2 });
  const b = await h.join(2);
  await rig(h, [['6S', '9C', 'KD'], ['7S', 'AC', '8D']]);
  assert.equal(h.last(a, 'state').playable, undefined, 'без включения подсветки нет');
  await h.say(a, { type: 'perk', name: 'hint' });
  let g = h.last(a, 'state');
  assert.deepEqual([...g.playable].sort(), ['6S', '9C', 'KD']);
  assert.equal(g.perks.hint, 0);
  assert.equal(g.perks.hintOn, true);
  assert.equal(h.last(b, 'state').playable, undefined, 'у соперника подсветки нет');
  await h.say(a, { type: 'perk', name: 'hint' });
  assert.equal(h.last(a, 'error').message, 'Уже использовано');
  await h.say(a, { type: 'attack', card: '9C' });
  g = h.last(a, 'state');
  assert.deepEqual(g.playable, [], 'ход соперника — подсвечивать нечего');
  assert.equal(g.perks.hintOn, true, 'но подсветка остаётся включённой');
  await h.say(b, { type: 'defend', card: 'AC', target: '9C' });
  g = h.last(a, 'state');
  assert.deepEqual(g.playable, [], 'подкидывать можно только 9 и A: у Марка их нет, значит нечем');
});

test('возможности работают только в идущей партии, а новая партия возвращает их', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 2 });
  await h.say(a, { type: 'perk', name: 'hint' });
  assert.equal(h.last(a, 'error').message, 'Сейчас нельзя', 'пока стол ждёт игроков, партии нет');
  const b = await h.join(2);
  await h.say(a, { type: 'perk', name: 'hint' });
  assert.equal(h.last(a, 'state').perks.hintOn, true);
  await h.say(a, { type: 'perk', name: 'teleport' });
  assert.equal(h.last(a, 'error').message, 'Неизвестная возможность');
  // партия окончена: возможности недоступны, а в новой раздаются заново
  const room = await h.room.load();
  room.game.over = true;
  room.game.loser = 1;
  await h.room.commit(room);
  await h.say(a, { type: 'perk', name: 'undo' });
  assert.equal(h.last(a, 'error').message, 'Сейчас нельзя');
  await h.say(a, { type: 'ready' });
  await h.say(b, { type: 'ready' });
  const g = h.last(a, 'state');
  assert.deepEqual(g.perks, { undo: 1, peek: 1, hint: 1, hintOn: false });
});

test('отбивающий в переводном видит, какими картами можно перевести', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 2, transfer: true });
  const b = await h.join(2);
  await rig(h, [['7H', '6S', '9C'], ['7S', 'AC', '8D']]);
  assert.deepEqual(h.last(b, 'state').transfer, [], 'пока стола нет, переводить нечего');
  await h.say(a, { type: 'attack', card: '7H' });
  assert.deepEqual(h.last(b, 'state').transfer, ['7S']);
  assert.deepEqual(h.last(a, 'state').transfer, [], 'атакующему маркер не нужен');
  const c = harness();
  await c.join(1, { seats: 2 });
  const d = await c.join(2);
  await rig(c, [['7H', '6S'], ['7S', 'AC']]);
  await c.say(c.sockets[0], { type: 'attack', card: '7H' });
  assert.deepEqual(c.last(d, 'state').transfer, [], 'в подкидном маркера нет');
});

test('реакциями можно спамить: подряд идущие доходят, отсекаем только автокликер', async () => {
  const h = harness();
  const a = await h.join(1, { seats: 2 });
  await h.join(2);
  for (let i = 0; i < 4; i++) {
    await h.say(a, { type: 'react', id: 'lol' });
    await new Promise((r) => setTimeout(r, 130));
  }
  assert.equal(a.out.filter((m) => m.type === 'reaction').length, 4);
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

// ---------- ставки ----------
const $$ = (x) => Math.round(x * 1e6);

test('платный стол: вход только с деньгами и подтверждённым возрастом, ставка замораживается, выход возвращает', async () => {
  const h = harness(true);
  const none = await h.join(1, { seats: 2, stake: $$(1) });
  assert.match(h.last(none, 'error').message, /18 лет/);
  h.give(1, 0.5);
  const poor = await h.join(1, { seats: 2, stake: $$(1) });
  assert.match(h.last(poor, 'error').message, /Недостаточно средств/);
  assert.equal(h.store.get('room')?.players?.length ?? 0, 0, 'стол без оплаты не создаётся');
  h.give(1, 5); h.give(2, 5);
  const a = await h.join(1, { seats: 3, stake: $$(1), public: true });
  assert.deepEqual(h.money(1), { balance: $$(4.5), held: $$(1) });
  assert.equal(h.calls.at(-1)[1].opts.stake, $$(1), 'в списке столов видна ставка');
  const b = await h.join(2);
  assert.deepEqual(h.money(2), { balance: $$(4), held: $$(1) });
  await h.say(b, { type: 'leave' });
  assert.deepEqual(h.money(2), { balance: $$(5), held: 0 }, 'ушёл из лобби — ставка вернулась');
  assert.equal(h.last(a, 'lobby').players.length, 1);
  const free = harness(false);
  const f = await free.join(1, { seats: 2, stake: $$(1) });
  assert.match(free.last(f, 'error').message, /недоступны/);
});

test('итог платной партии: банк делится по месту, результат виден за столом, статистика обновляется', async () => {
  const h = harness(true);
  h.give(1, 5); h.give(2, 5);
  const a = await h.join(1, { seats: 2, stake: $$(1) });
  const b = await h.join(2);
  assert.equal(h.last(a, 'state').opts.stake, $$(1));
  const room = await h.room.load();
  room.game.over = true; room.game.loser = 1; room.game.out = [0]; // 1 вышел первым, 2 остался дураком
  await h.room.commit(room);
  const g = h.last(a, 'state');
  assert.deepEqual(g.money, { stake: $$(1), pot: $$(2), rake: $$(0.1), prizes: [$$(1.9), 0] });
  assert.deepEqual(h.money(1), { balance: $$(5.9), held: 0 });
  assert.deepEqual(h.money(2), { balance: $$(4), held: 0 });
  assert.equal(h.bank.one('SELECT wins FROM users WHERE id = 1').wins, 1);
  await h.say(b, { type: 'profile', seat: 0 });
  const p = h.last(b, 'profile');
  assert.deepEqual([p.seat, p.name, p.games, p.wins, p.winRate], [0, 'u1', 1, 1, 100]);
  assert.equal(p.id, undefined, 'Telegram-идентификатор игрокам не отдаём');
  // следующая партия: каждому нужна новая ставка
  await h.say(a, { type: 'ready' });
  assert.deepEqual(h.money(1), { balance: $$(4.9), held: $$(1) });
  await h.say(b, { type: 'ready' });
  assert.equal(h.last(a, 'state').over, false);
  assert.equal(h.last(a, 'state').money, undefined, 'у новой партии итога ещё нет');
  assert.deepEqual(h.money(2), { balance: $$(3), held: $$(1) });
});

test('не хватает денег на следующую партию — согласиться нельзя, а ставка согласившегося, кто потом ушёл, возвращается', async () => {
  const h = harness(true);
  h.give(1, 1.2); h.give(2, 1);
  const a = await h.join(1, { seats: 2, stake: $$(1) });
  const b = await h.join(2);
  const room = await h.room.load();
  room.game.over = true; room.game.loser = 1; room.game.out = [0];
  await h.room.commit(room);
  assert.equal(h.money(2).balance, 0);
  await h.say(b, { type: 'ready' });
  assert.match(h.last(b, 'error').message, /Недостаточно средств/);
  await h.say(a, { type: 'ready' }); // у первого после выигрыша хватает
  assert.deepEqual(h.money(1), { balance: $$(1.1), held: $$(1) });
  await h.say(a, { type: 'leave' }); // согласился и передумал
  assert.deepEqual(h.money(1), { balance: $$(2.1), held: 0 });
  await due(h, (r) => { r.readyUntil = Date.now() - 1; });
  assert.equal(h.last(b, 'kicked').reason, 'Вы не подтвердили новую игру');
});

test('вылет за таймаут: ставка проиграна, владелец получает комиссию, остальные забирают банк', async () => {
  const h = harness(true);
  for (const id of [1, 2, 3]) h.give(id, 10);
  const ws = [await h.join(1, { seats: 3, stake: $$(2) }), await h.join(2), await h.join(3)];
  await due(h, (r) => { r.deadline = Date.now() - 1; });
  const g = h.last(ws[0], 'state');
  assert.ok(g.over && g.timedOut);
  const loser = g.loser + 1; // id игрока, не успевшего сходить
  assert.equal(g.money.prizes[g.loser], 0);
  assert.equal(g.money.rake, $$(0.6));
  assert.equal(h.money(loser).balance, $$(8), 'проигравший теряет ставку');
  const total = [1, 2, 3].reduce((a, id) => a + h.money(id).balance + h.money(id).held, 0);
  assert.equal(total, $$(30) - $$(0.6), 'всё, кроме комиссии владельца, осталось у игроков');
});

test('если банк временно недоступен, итог партии не теряется, а повторяется', async () => {
  const h = harness(true);
  h.give(1, 5); h.give(2, 5);
  const a = await h.join(1, { seats: 2, stake: $$(1) });
  await h.join(2);
  const real = h.env.BANK.get;
  let broken = true;
  h.env.BANK.get = () => ({ fetch: (url, init) => (broken ? Promise.reject(new Error('банк недоступен')) : real().fetch(url, init)) });
  const room = await h.room.load();
  room.game.over = true; room.game.loser = 1; room.game.out = [0];
  await h.room.commit(room);
  assert.equal(h.last(a, 'state').money, undefined);
  assert.equal(h.store.get('room').settleRetry, true);
  assert.deepEqual(h.money(1), { balance: $$(4), held: $$(1) }, 'пока банк молчит, ставка остаётся замороженной');
  broken = false;
  await due(h, (r) => { r.retryAt = Date.now() - 1; });
  assert.deepEqual(h.money(1), { balance: $$(5.9), held: 0 });
  assert.equal(h.last(a, 'state').money.rake, $$(0.1));
});
