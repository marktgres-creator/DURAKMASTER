import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bank } from '../server/src/bank.js';
import { MICRO } from '../server/src/money.js';
import { setTgFetch } from '../server/src/tg.js';
import { PACKS, ITEMS, ACHIEVEMENTS, FREE_EMOTES, DEFAULT_EQUIP } from '../server/src/shop.js';

setTgFetch(async () => Response.json({ ok: true, result: {} }));
function makeBank() {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setAlarm() {},
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1' });
  return { bank, p: (op, args = {}) => bank.rpc({ op, ...args }) };
}
const $ = (x) => Math.round(x * MICRO);
const U = (id) => ({ id, name: `u${id}`, photo: '' });
const give = (b, id, usd) => { b.touch(U(id)); b.run('UPDATE users SET balance = balance + ?, adult = 1 WHERE id = ?', $(usd), id); };
const play = async (p, ref, order, stake = 0) => {
  if (stake) for (const id of order) await p('hold', { user: U(id), amount: stake, ref });
  return p('settle', { ref, order, players: order.map(U), opts: { seats: order.length, deckSize: 36, transfer: false } });
};

test('каталог: id предметов и эмоций уникальны, награды достижений существуют', () => {
  const ids = ITEMS.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
  const emotes = Object.values(PACKS).flatMap((p) => p.emotes);
  assert.equal(new Set(emotes).size, emotes.length);
  for (const a of ACHIEVEMENTS.filter((x) => x.reward)) assert.ok(a.reward.startsWith('emo:') ? emotes.includes(a.reward.slice(4)) : ids.includes(a.reward), a.reward);
  for (const i of ITEMS.filter((x) => x.ach)) assert.ok(ACHIEVEMENTS.some((a) => a.id === i.ach && a.reward === i.id), `${i.id} выдаётся своим достижением`);
  assert.ok(Object.values(DEFAULT_EQUIP).every((id) => ids.includes(id)));
});

test('магазин: покупка с баланса, повтор нельзя, надеть можно только своё, доход владельца', async () => {
  const { bank, p } = makeBank();
  give(bank, 1, 1);
  let s = await p('shop', { user: U(1) });
  assert.deepEqual(s.equip, DEFAULT_EQUIP);
  assert.equal(s.items.find((i) => i.id === 'felt_red').owned, false);
  await assert.rejects(p('equip', { user: U(1), kind: 'felt', item: 'felt_red' }), /Сначала получите/);
  const r = await p('buy', { user: U(1), item: 'felt_red' });
  assert.equal(r.balance, $(0.7));
  await assert.rejects(p('buy', { user: U(1), item: 'felt_red' }), /Уже куплено/);
  await assert.rejects(p('buy', { user: U(1), item: 'felt_marble' }), /достижением/);
  await assert.rejects(p('buy', { user: U(1), item: 'frame_rainbow' }), /выпадает/);
  await assert.rejects(p('buy', { user: U(1), item: 'felt_gold' }), /Недостаточно средств/);
  await p('equip', { user: U(1), kind: 'felt', item: 'felt_red' });
  assert.equal((await p('shop', { user: U(1) })).equip.felt, 'felt_red');
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'shop'").s, $(0.3));
  assert.equal(bank.one("SELECT kind FROM tx WHERE user = 1").kind, 'shop');
});

test('эмоции: бесплатные паки у всех, купленный пак открывает набор, личный набор до 8 из доступных', async () => {
  const { bank, p } = makeBank();
  give(bank, 1, 1);
  let c = await p('cosmetics', { id: 1 });
  assert.deepEqual([...c.allowed].sort(), [...FREE_EMOTES].sort());
  await assert.rejects(p('emoset', { user: U(1), list: ['z_frog'] }), /хотя бы одну/);
  await p('buy', { user: U(1), item: 'pack:zoo' });
  const set = ['z_frog', 'c_joy', 'k_joker', 'lol', 'z_cat', 'nope'];
  assert.deepEqual((await p('emoset', { user: U(1), list: set })).emoset, ['z_frog', 'c_joy', 'k_joker', 'lol', 'z_cat']);
  c = await p('cosmetics', { id: 1 });
  assert.ok(c.allowed.includes('z_unicorn'));
  assert.deepEqual(c.emoset.slice(0, 2), ['z_frog', 'c_joy']);
});

test('достижения: выдаются после партий, дают награды, пин только полученного, серии считаются', async () => {
  const { bank, p } = makeBank();
  for (let i = 0; i < 5; i++) await play(p, `g${i}`, [1, 2]);
  const a = await p('achievements', { user: U(1) });
  const done = a.items.filter((x) => x.done).map((x) => x.id);
  assert.deepEqual(done.sort(), ['first_game', 'first_win', 'streak3', 'streak5'].sort());
  assert.ok((await p('shop', { user: U(1) })).items.find((i) => i.id === 'back_dragon').owned, 'награда за 5 побед подряд — рубашка «Дракон»');
  await p('equip', { user: U(1), kind: 'back', item: 'back_dragon' });
  assert.ok((await p('achievements', { user: U(2) })).items.find((x) => x.id === 'durak1').done);
  await assert.rejects(p('pin', { user: U(2), id: 'streak5' }), /не получено/);
  await p('pin', { user: U(1), id: 'streak5' });
  const prof = await p('profile', { id: 1 });
  assert.deepEqual([prof.pin, prof.bestStreak, prof.achCount], ['streak5', 5, 4]);
  await play(p, 'g9', [2, 1]);
  assert.equal(bank.one('SELECT streak FROM users WHERE id = 1').streak, 0, 'поражение обнуляет серию');
  assert.equal(bank.one('SELECT best_streak FROM users WHERE id = 1').best_streak, 5);
});

test('дроп: редкая эмоция за победу выпадает с маленьким шансом и только та, которой нет', async () => {
  const { bank, p } = makeBank();
  const real = Math.random;
  Math.random = () => 0.001;
  try {
    const r = await play(p, 'd1', [1, 2]);
    const drop = r.rewards['1'].drop;
    assert.ok(drop);
    assert.ok(!r.rewards['2']?.drop, 'проигравшему не выпадает');
    const c = await p('cosmetics', { id: 1 });
    if (drop.startsWith('emo:')) assert.ok(c.allowed.includes(drop.slice(4)));
    for (let i = 0; i < 20; i++) await play(p, `dd${i}`, [1, 2]);
    const inv = bank.all("SELECT item FROM inventory WHERE user = 1 AND src = 'drop'").map((x) => x.item);
    assert.equal(new Set(inv).size, inv.length, 'без повторов');
    assert.ok(inv.length <= 9);
  } finally {
    Math.random = real;
  }
});

test('топ: выигрыши и оборот по периодам, баланс, скрытые не показываются, своё место', async () => {
  const { bank, p } = makeBank();
  for (const id of [1, 2, 3]) give(bank, id, 10);
  await play(p, 't1', [1, 2], $(1));
  await play(p, 't2', [3, 1], $(2));
  const won = await p('top', { kind: 'won', period: 'day', viewer: 1 });
  assert.deepEqual(won.rows.map((r) => [r.name, r.v]), [['u3', $(1.8)]]);
  const turn = await p('top', { kind: 'turnover', period: 'all', viewer: 1 });
  assert.equal(turn.rows[0].name, 'u1');
  assert.equal(turn.me, 1);
  assert.equal(turn.rows[0].me, true);
  assert.ok(!('user' in turn.rows[0]), 'id игроков наружу не уходят');
  await p('topHide', { user: U(3), hide: true });
  bank.topCache.clear();
  assert.ok(!(await p('top', { kind: 'balance', period: 'all' })).rows.some((r) => r.name === 'u3'));
  const wins = await p('top', { kind: 'wins', period: 'week' });
  assert.equal(wins.money, false);
  await assert.rejects(p('top', { kind: 'x', period: 'week' }), /Неизвестный/);
});
