import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { Room } from '../server/src/room.js';
import { Bank } from '../server/src/bank.js';
import { MICRO } from '../server/src/money.js';
import { setTgFetch } from '../server/src/tg.js';
import { newGame, apply, viewFor, botMove, actor, godView } from '../server/src/engine.js';
import { eloDeltas } from '../server/src/season.js';

const sent = [];
setTgFetch(async (url, init) => {
  const body = JSON.parse(init.body);
  if (url.endsWith('/sendMessage')) sent.push(body);
  if (url.endsWith('/getChatMember')) return Response.json({ ok: true, result: { status: 'member' } });
  return Response.json({ ok: true, result: {} });
});

const TOKEN = '123:test';
function sign(id) {
  const data = { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: `u${id}` }) };
  const check = Object.entries(data).map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = createHmac('sha256', 'WebAppData').update(TOKEN).digest();
  return new URLSearchParams({ ...data, hash: createHmac('sha256', secret).update(check).digest('hex') }).toString();
}

function makeBank(env = {}) {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setAlarm() {}, getAlarm() { return null; },
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', ADMIN_ID: '999', APP_URL: 'https://app.example/', BOT_TOKEN: TOKEN, ...env });
  return { bank, p: (op, args = {}) => bank.rpc({ op, ...args }) };
}
const $ = (x) => Math.round(x * MICRO);
const U = (id) => ({ id, name: `u${id}`, photo: '' });
const give = (b, id, usd) => { b.touch(U(id)); b.run('UPDATE users SET balance = balance + ?, adult = 1 WHERE id = ?', $(usd), id); };
const play = async (p, ref, order, stake = 0, draw = false) => {
  if (stake) for (const id of order) await p('hold', { user: U(id), amount: stake, ref });
  return p('settle', { ref, order, draw, players: order.map(U), opts: { seats: order.length, deckSize: 36, transfer: false } });
};

// Колода, где у игрока 0 карты A: 6♠ 7♠ 8♠ 9♠ T♠ J♠, у игрока 1: 6♥ 7♥ 8♥ 9♥ T♥ J♥, козырь ♣.
const DECK = ['6S', '7S', '8S', '9S', 'TS', 'JS', '6H', '7H', '8H', '9H', 'TH', 'JH', 'QS', 'KS', 'AS', 'QH', 'KH', 'AH', '6D', '7D', '8D', '9D', 'TD', 'JD', 'QD', 'KD', 'AD', '6C', '7C', '8C', '9C', 'TC', 'JC', 'QC', 'KC', 'AC'];

test('шулерный режим: неправильный ход проходит, отметка скрыта от игроков, пойманный забирает карты', () => {
  let g = newGame(2, { cheat: true, deckSize: 36 }, DECK);
  g.attacker = 0; g.defender = 1;
  assert.throws(() => apply(newGame(2, {}, DECK), 0, { type: 'attack', card: '6S' }) && apply(apply(newGame(2, {}, DECK), 0, { type: 'attack', card: '6S' }), 0, { type: 'attack', card: '7S' }), /достоинства/);
  g = apply(g, 0, { type: 'attack', card: '6S' });
  g = apply(g, 0, { type: 'attack', card: '7S' }); // другое достоинство — шулерство
  assert.equal(g.table[1].x, 1);
  assert.equal(viewFor(g, 1).table[1].x, undefined, 'игрок не видит отметку');
  g = apply(g, 1, { type: 'defend', card: '6H', target: '6S' }); // черви не бьют пики — тоже шулерство
  assert.equal(g.table[0].y, 1);
  // защитник ловит атакующего на 7♠: атакующий забирает всё со стола, защитник ходит следующим
  const before = g.hands[0].length;
  const caught = apply(g, 1, { type: 'catch', target: '7S' });
  assert.equal(caught.lastCatch.ok, true);
  assert.equal(caught.lastCatch.who, 0);
  assert.equal(caught.table.length, 0);
  assert.ok(caught.hands[0].length >= before + 3);
  assert.equal(caught.attacker, 1);
  // атакующий ловит защитника на 6♥: защитник берёт
  const c2 = apply(g, 0, { type: 'catch', target: '6S' });
  assert.equal(c2.lastCatch.who, 1);
  assert.equal(c2.attacker, 0, 'взявший пропускает ход');
  // ложное обвинение: обвинитель тянет карту и до конца раздачи больше не ловит
  let h = newGame(2, { cheat: true }, DECK);
  h.attacker = 0; h.defender = 1;
  h = apply(h, 0, { type: 'attack', card: '6S' });
  const wrong = apply(h, 1, { type: 'catch', target: '6S' });
  assert.equal(wrong.lastCatch.ok, false);
  assert.equal(wrong.hands[1].length, 7);
  assert.throws(() => apply(wrong, 1, { type: 'catch', target: '6S' }), /ошиблись/);
  assert.throws(() => apply(newGame(2, {}, DECK), 1, { type: 'catch', target: '6S' }), /не шулерный/);
  assert.equal(godView(g).table[1].x, 1, 'админ видит отметки');
});

test('бот: доигрывает партию сам с собой без ошибок при любых правилах', () => {
  for (const [n, deckSize, transfer] of [[2, 36, false], [3, 36, true], [4, 24, false], [2, 52, true], [4, 52, true]]) {
    for (let k = 0; k < 6; k++) {
      let g = newGame(n, { deckSize, transfer });
      let steps = 0;
      while (!g.over && steps < 1000) {
        const s = actor(g);
        const m = botMove(g, s);
        g = apply(g, s, m, true);
        steps += 1;
      }
      assert.ok(g.over, `партия ${n}/${deckSize}/${transfer} закончилась`);
    }
  }
});

function roomHarness(withBank = true) {
  const sockets = [];
  const store = new Map();
  const ctx = { getWebSockets: () => sockets, storage: { get: async (k) => structuredClone(store.get(k)), put: async (k, v) => store.set(k, structuredClone(v)), setAlarm: async () => {} } };
  const env = { BOT_TOKEN: TOKEN, APP_URL: 'https://app.example/', ADMIN_ID: '999', MATCH: { idFromName: () => 'main', get: () => ({ fetch: async () => Response.json({ ok: true }) }) } };
  const { bank } = withBank ? makeBank() : { bank: null };
  if (bank) env.BANK = { idFromName: () => 'main', get: () => ({ fetch: (url, init) => bank.fetch(new Request(url, init)) }) };
  const room = new Room(ctx, env);
  room.roomId = 'room12345';
  const ws = () => ({ out: [], send(m) { this.out.push(JSON.parse(m)); }, serializeAttachment(u) { this.user = u; }, deserializeAttachment() { return this.user; } });
  const join = async (id, opts) => {
    const w = ws();
    sockets.push(w);
    await room.webSocketMessage(w, JSON.stringify({ type: 'hello', initData: sign(id), opts }));
    return w;
  };
  const say = (w, msg) => room.webSocketMessage(w, JSON.stringify(msg));
  return { room, store, sockets, join, say, bank, ws, env };
}

test('тренировка с ботом: стол закрытый и бесплатный, бот ходит сам, партия не попадает в статистику', async () => {
  const { room, store, join, say, bank } = roomHarness();
  const me = await join(1, { bots: 2, stake: 1_000_000, public: true });
  let r = store.get('room');
  assert.equal(r.players.length, 3);
  assert.deepEqual([r.opts.seats, r.opts.stake, r.opts.public], [3, 0, false]);
  assert.ok(r.game);
  for (let i = 0; i < 2000 && !store.get('room').game.over; i++) {
    r = store.get('room');
    const s = actor(r.game);
    if (r.players[s].bot) {
      r.botAt = Date.now();
      store.set('room', r);
      await room.alarm();
    } else await say(me, botMove(r.game, s));
  }
  r = store.get('room');
  assert.ok(r.game.over);
  assert.equal(bank.one('SELECT COUNT(*) AS c FROM games').c, 0);
  assert.deepEqual(r.ready.sort((x, y) => x - y), [-2, -1], 'боты сразу согласны на новую партию');
  const other = await join(2).catch(() => null);
  assert.match(other.out.at(-1).message, /тренировочный/);
});

test('повтор партии: журнал ходов сохраняется, кадры восстанавливаются до конца, смотреть могут только участники', async () => {
  const { store, join, say, bank } = roomHarness();
  const a = await join(1, { seats: 2 });
  const b = await join(2);
  const socks = { 0: a, 1: b };
  for (let i = 0; i < 2000 && !store.get('room').game.over; i++) {
    const r = store.get('room');
    const s = actor(r.game);
    await say(socks[s], botMove(r.game, s));
  }
  const ref = 'room12345:1';
  const rp = await bank.rpc({ op: 'replay', ref, user: U(1) });
  assert.equal(rp.frames.length, store.get('room').log.length + 1);
  assert.equal(rp.frames.at(-1).o, true);
  assert.equal(rp.frames[0].h.flat().length, 12);
  await assert.rejects(bank.rpc({ op: 'replay', ref, user: U(3) }), /только свои/);
  assert.equal((await bank.rpc({ op: 'replays', user: U(2) })).items.length, 1);
});

test('наблюдение из админки: видит все карты и отметки, пишет в чат стола, игроки — нет', async () => {
  const { room, store, join, say, sockets, ws } = roomHarness(false);
  const a = await join(1, { seats: 2, cheat: true });
  const b = await join(2);
  const spec = ws();
  spec.serializeAttachment({ spec: true, id: 999, name: 'Админ', roles: ['owner'] });
  sockets.push(spec);
  await room.specHello(spec);
  const v = spec.out.findLast((m) => m.type === 'spec');
  assert.equal(v.game.hands.length, 2);
  assert.equal(v.game.hands[0].length, 6);
  await say(spec, { type: 'chat', text: 'Играйте честно' });
  assert.equal(a.out.findLast((m) => m.type === 'chat').msg.admin, true);
  await say(spec, { type: 'mute', user: 2, minutes: 10 });
  await say(b, { type: 'chat', text: 'а я?' });
  assert.match(b.out.findLast((m) => m.type === 'error').message, /запрещено/);
  assert.ok(!a.out.some((m) => m.type === 'spec'), 'игрокам полный вид не уходит');
  assert.ok(store.get('room').mutes[2] > Date.now());
});

test('рефералка: 20% от комиссии, принесённой другом; за общим столом и с одного IP — ничего; забрать на баланс', async () => {
  const { bank, p } = makeBank();
  give(bank, 1, 10); give(bank, 2, 10); give(bank, 3, 10);
  const code = (await p('refInfo', { user: U(1) })).code;
  assert.equal((await p('refBind', { user: U(2), code: `ref_${code}` })).ok, true);
  assert.equal((await p('refBind', { user: U(1), code: `ref_${(await p('refInfo', { user: U(2) })).code}` })).ok, false, 'по кругу нельзя');
  await play(p, 'g1', [2, 3], $(1)); // банк 2 $, комиссия 5% = 0.10 $, доля друга 0.05 $, рефералу 20% = 0.01 $
  assert.equal(bank.one('SELECT ref_pending FROM users WHERE id = 1').ref_pending, $(0.01));
  await play(p, 'g2', [1, 2], $(1)); // пригласивший за тем же столом — без награды
  assert.equal(bank.one('SELECT ref_pending FROM users WHERE id = 1').ref_pending, $(0.01));
  await assert.rejects(p('refClaim', { user: U(1) }), /от 0.10/);
  bank.run('UPDATE users SET ref_pending = ? WHERE id = 1', $(0.2));
  const r = await p('refClaim', { user: U(1) });
  assert.equal(r.amount, $(0.2));
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'ref'").s, -$(0.2));
  // один IP с другом — награды нет
  bank.trackVisit(U(1), '1.1.1.1'); bank.trackVisit(U(2), '1.1.1.1');
  await play(p, 'g3', [2, 3], $(1));
  assert.equal(bank.one('SELECT ref_pending FROM users WHERE id = 1').ref_pending, 0);
  const info = await p('refInfo', { user: U(1) });
  assert.equal(info.invited, 1);
});

test('фишки: за партии с суточным пределом, ежедневный бонус раз в день, покупка за фишки', async () => {
  const { bank, p } = makeBank();
  give(bank, 1, 0); give(bank, 2, 0);
  await play(p, 'f1', [1, 2]);
  assert.equal(bank.one('SELECT coins FROM users WHERE id = 1').coins, 3 + 5 + 50 * 2, 'партия, победа, два достижения');
  for (let i = 0; i < 40; i++) await play(p, `f${i + 2}`, [2, 1]);
  assert.ok(bank.one('SELECT coins_today FROM users WHERE id = 1').coins_today <= 150);
  const d = await p('daily', { user: U(1) });
  assert.equal(d.got, 20);
  await assert.rejects(p('daily', { user: U(1) }), /уже получен/);
  bank.run('UPDATE users SET coins = 500 WHERE id = 1');
  const r = await p('buy', { user: U(1), item: 'bg_forest', currency: 'coins' });
  assert.equal(r.coins, 0);
  await assert.rejects(p('buy', { user: U(1), item: 'frame_emerald', currency: 'coins' }), /Не хватает фишек/);
  await assert.rejects(p('buy', { user: U(1), item: 'frame_vip' }), /за статус/);
});

test('друзья: заявка по коду, встречная делает друзьями, позвать за стол только друга', async () => {
  const { bank, p } = makeBank();
  give(bank, 1, 0); give(bank, 2, 0);
  const c2 = (await p('friends', { user: U(2) })).code;
  const c1 = (await p('friends', { user: U(1) })).code;
  await assert.rejects(p('friendAdd', { user: U(1), code: c1 }), /собственный/);
  await assert.rejects(p('friendInvite', { user: U(1), fid: c2, room: 'abcdef12' }), /только друзей/);
  assert.equal((await p('friendAdd', { user: U(1), code: c2 })).pending, true);
  assert.equal((await p('friends', { user: U(2) })).incoming.length, 1);
  await p('friendAccept', { user: U(2), fid: c1 });
  assert.equal((await p('friends', { user: U(1) })).friends.length, 1);
  sent.length = 0;
  await p('friendInvite', { user: U(1), fid: c2, room: 'abcdef12' });
  assert.equal(sent.at(-1).chat_id, 2);
  await assert.rejects(p('friendInvite', { user: U(1), fid: c2, room: 'abcdef12' }), /минуту/);
  await p('friendRemove', { user: U(2), fid: c1 });
  assert.equal((await p('friends', { user: U(1) })).friends.length, 0);
});

test('поддержка из приложения: обращение, ответ администрации отмечается непрочитанным, переписка продолжается', async () => {
  const { bank, p } = makeBank();
  give(bank, 5, 0);
  const { id } = await p('ticketOpen', { user: U(5), category: 'payments', subject: 'Вывод', text: 'Не пришёл вывод' });
  await bank.rpc({ op: 'a.ticketReply', admin: true, id, text: 'Проверяем', actor: { id: 999, name: 'Админ' } });
  assert.equal((await p('me', { user: U(5) })).tickets, 1);
  const th = await p('ticketThread', { user: U(5), id });
  assert.equal(th.messages.length, 2);
  assert.equal((await p('me', { user: U(5) })).tickets, 0);
  await p('ticketSend', { user: U(5), id, text: 'Спасибо' });
  const list = await bank.rpc({ op: 'a.tickets', admin: true, status: 'open', category: 'payments' });
  assert.equal(list.items[0].assignee_name, 'Админ');
  await assert.rejects(p('ticketThread', { user: U(6), id }), /не найдено/);
});

test('турнир: регистрация со взносом, сетка с проходом, неявка, финал и призы ровно на призовой фонд', async () => {
  const rooms = [];
  const ROOMS = { idFromName: (n) => n, get: (n) => ({ fetch: async (url, init) => { const b = JSON.parse(init.body); rooms.push([n, b.action]); return Response.json(b.action === 'status' ? { seated: [], started: false } : { ok: true }); } }) };
  const { bank, p } = makeBank({ ROOMS });
  for (const id of [1, 2, 3]) give(bank, id, 10);
  const { id } = await bank.rpc({ op: 'a.cupCreate', admin: true, title: 'Кубок', buyin: $(2), feePct: 10, maxPlayers: 4, minPlayers: 3, startAt: Date.now() + 120_000, actor: { id: 999 } });
  for (const u of [1, 2, 3]) await p('cupJoin', { user: U(u), id });
  await assert.rejects(p('cupJoin', { user: U(1), id }), /уже участвуете/);
  assert.equal(bank.one('SELECT balance FROM users WHERE id = 1').balance, $(8));
  await bank.cupStart(id);
  const c = bank.cupRow(id);
  assert.equal(c.pool, $(5.4)); // 6 $ − 10%
  const live = bank.all("SELECT * FROM cup_matches WHERE cup = ? AND status = 'live'", id);
  assert.equal(live.length, 1, 'один проходит без игры');
  assert.ok(rooms.some(([, a]) => a === 'setup'));
  const m = live[0];
  await p('cupResult', { cup: id, match: m.id, winner: m.a, loser: m.b });
  const final = bank.one("SELECT * FROM cup_matches WHERE cup = ? AND status = 'live'", id);
  assert.equal(final.round, 2);
  // неявка в финале: через 3 минуты жребий/победа явившегося
  bank.run('UPDATE cup_matches SET created = ? WHERE cup = ? AND id = ?', Date.now() - 4 * 60_000, id, final.id);
  await bank.cupTick();
  assert.equal(bank.cupRow(id).status, 'done');
  const prizes = bank.all('SELECT prize, place FROM cup_players WHERE cup = ? ORDER BY place', id);
  assert.equal(prizes.reduce((a, x) => a + x.prize, 0), $(5.4));
  assert.deepEqual(prizes.map((x) => x.place), [1, 2, 3]);
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'cup_fee'").s, $(0.6));
});

test('турнир: не набрался — отмена и возврат взносов; админ отменяет идущий — тоже возврат', async () => {
  const ROOMS = { idFromName: (n) => n, get: () => ({ fetch: async () => Response.json({ ok: true }) }) };
  const { bank, p } = makeBank({ ROOMS });
  give(bank, 1, 5); give(bank, 2, 5);
  const { id } = await bank.rpc({ op: 'a.cupCreate', admin: true, title: 'Пусто', buyin: $(1), maxPlayers: 8, minPlayers: 4, startAt: Date.now() + 120_000, actor: { id: 999 } });
  await p('cupJoin', { user: U(1), id });
  await bank.cupStart(id);
  assert.equal(bank.cupRow(id).status, 'cancelled');
  assert.equal(bank.one('SELECT balance FROM users WHERE id = 1').balance, $(5));
  const t2 = await bank.rpc({ op: 'a.cupCreate', admin: true, title: 'Идёт', buyin: $(1), feePct: 10, maxPlayers: 4, minPlayers: 2, startAt: Date.now() + 120_000, actor: { id: 999 } });
  await p('cupJoin', { user: U(1), id: t2.id }); await p('cupJoin', { user: U(2), id: t2.id });
  await bank.cupStart(t2.id);
  await bank.rpc({ op: 'a.cupCancel', admin: true, id: t2.id, reason: 'тест', actor: { id: 999 } });
  assert.equal(bank.one('SELECT balance FROM users WHERE id = 2').balance, $(5));
  assert.equal(bank.one("SELECT COALESCE(SUM(amount), 0) AS s FROM revenue WHERE kind = 'cup_fee'").s, 0);
  await assert.rejects(bank.rpc({ op: 'a.cupCreate', admin: true, title: 'x', buyin: $(1), maxPlayers: 5, minPlayers: 2, startAt: Date.now() + 120_000 }), /4, 8, 16/);
  await assert.rejects(bank.rpc({ op: 'a.cupCreate', admin: true, title: 'x', buyin: $(1), maxPlayers: 4, minPlayers: 2, startAt: Date.now() + 120_000, payouts: [60, 30, 10, 0] }), /100%/);
});

test('администрация отдельно: не в топе и не в статистике; модератор — только мягкие санкции', async () => {
  const { bank, p } = makeBank();
  give(bank, 999, 10); give(bank, 2, 10); give(bank, 3, 10);
  bank.syncStaff();
  await play(p, 'a1', [999, 2], 0);
  await play(p, 'a2', [2, 3], 0);
  const top = await p('top', { kind: 'wins', period: 'all', viewer: 999 });
  assert.ok(!top.rows.some((r) => r.name === 'u999'));
  const sum = await bank.rpc({ op: 'a.summary', admin: true });
  assert.equal(sum.users.total, 2);
  assert.equal(sum.users.staff, 1);
  const mod = { id: 50, name: 'mod', roles: ['moderation'] };
  await bank.rpc({ op: 'a.sanction', admin: true, id: 2, kind: 'mute', value: 2, actor: mod });
  assert.ok(bank.one('SELECT mute_until FROM users WHERE id = 2').mute_until > Date.now());
  assert.match(bank.blockReason(bank.one('SELECT * FROM users WHERE id = 2'), 'chat'), /запрещено писать/);
  await assert.rejects(bank.rpc({ op: 'a.sanction', admin: true, id: 2, kind: 'ban', actor: mod }), /Модератору/);
  await assert.rejects(bank.rpc({ op: 'a.sanction', admin: true, id: 2, kind: 'tempban', value: 100, actor: mod }), /72/);
  await assert.rejects(bank.rpc({ op: 'a.sanction', admin: true, id: 999, kind: 'warn', actor: mod }), /владельца/);
});

test('графики: непрерывная шкала по часам, дням и месяцам; итог равен сумме', async () => {
  const { bank } = makeBank();
  bank.income('rake', $(1));
  bank.income('boost', $(0.5));
  for (const [range, n] of [['day', 24], ['week', 7], ['month', 30], ['year', 12]]) {
    const c = await bank.rpc({ op: 'a.chart', admin: true, metric: 'revenue', range });
    assert.equal(c.points.length, n, range);
    assert.equal(c.total, $(1.5));
    assert.equal(c.points.at(-1).v, $(1.5));
  }
  assert.ok((await bank.rpc({ op: 'a.chart', admin: true, metric: 'newUsers', range: 'all' })).points.length >= 1);
  await assert.rejects(bank.rpc({ op: 'a.chart', admin: true, metric: 'nope' }), /метрика/);
});

test('сезоны: заготовка выключена по умолчанию, при включении считает Эло', async () => {
  const { bank, p } = makeBank();
  give(bank, 1, 0); give(bank, 2, 0);
  await play(p, 's1', [1, 2]);
  assert.equal(bank.one('SELECT COUNT(*) AS c FROM ratings').c, 0);
  await bank.rpc({ op: 'a.settings', admin: true, patch: { features: { seasons: true } }, actor: { id: 999 } });
  await play(p, 's2', [1, 2]);
  const r = bank.seasonTop();
  assert.equal(r.rows[0].rating, 1016);
  assert.equal(r.rows[1].rating, 984);
  const d = eloDeltas([1000, 1000, 1000]);
  assert.equal(d[0], -d[2]);
});

test('очистка статистики: партии, повторы, турниры — люди и балансы на месте', async () => {
  const { bank, p } = makeBank();
  give(bank, 1, 5); give(bank, 2, 5);
  await play(p, 'w1', [1, 2], $(1));
  bank.replaySave('w1', { seed: 'x', opts: { deckSize: 36 }, names: ['a', 'b'], log: [] });
  bank.needCode = async () => {};
  await bank.rpc({ op: 'a.wipe', admin: true, what: ['games', 'replays', 'reflog'], confirm: 'ОЧИСТИТЬ', actor: { id: 999 } });
  assert.equal(bank.one('SELECT COUNT(*) AS c FROM games').c, 0);
  assert.equal(bank.one('SELECT COUNT(*) AS c FROM replays').c, 0);
  assert.equal(bank.one('SELECT games, best_streak FROM users WHERE id = 1').games, 0);
  assert.equal(bank.one('SELECT COUNT(*) AS c FROM users').c, 2);
  assert.ok(bank.one('SELECT balance FROM users WHERE id = 1').balance > 0);
});
