import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bank } from '../server/src/bank.js';

test('турнир раздаёт косметику по местам', async () => {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { return fn(); }, setAlarm() {}, getAlarm() { return null; },
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', ADMIN_ID: '999', BOT_TOKEN: 't' });
  bank.cupTell = () => {};
  const actor = { id: 999, roles: ['owner'] };
  const { id } = await bank.cupCreate({ title: 'Ёлка', buyin: 0, maxPlayers: 4, minPlayers: 2, startAt: Date.now() + 120_000, prizes: ['back_ny1', 'pack:ny'], actor });
  for (const u of [1, 2]) { bank.touch({ id: u, name: `u${u}` }); bank.run('INSERT INTO cup_players (cup, user, name, ts) VALUES (?, ?, ?, 1)', id, u, `u${u}`); }
  bank.run("UPDATE cup_players SET place = 2, status = 'out' WHERE user = 2");
  bank.cupFinish(id, 1);
  assert.ok(bank.owned(1).has('back_ny1'));
  assert.ok(bank.owned(2).has('pack:ny'));
  assert.ok(!bank.owned(2).has('back_ny1'));
  assert.equal(bank.cupView({ id }).cup.gifts[0], 'Праздничная ёлка');
  await assert.rejects(async () => bank.cupCreate({ title: 'x', buyin: 0, startAt: Date.now() + 120_000, prizes: ['нет такого'], actor }), /приз/);
});
