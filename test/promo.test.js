import test from 'node:test';
import assert from 'node:assert/strict';
import { PROMO_REWARDS, ITEMS } from '../server/src/shop.js';

test('новогодние награды скрыты и не продаются', () => {
  for (const id of PROMO_REWARDS.ny_all.items.filter((i) => !i.startsWith('pack:'))) {
    const it = ITEMS.find((i) => i.id === id);
    assert.ok(it.hidden && !it.price && !it.coins);
  }
});

test('промокод выдаёт набор; админ получает всё, остальные не видят скрытое', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { Bank } = await import('../server/src/bank.js');
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { return fn(); }, setAlarm() {}, getAlarm() { return null; },
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', ADMIN_ID: '999', BOT_TOKEN: 't' });
  const user = { id: 5, name: 'u' };
  bank.touch(user);
  const hidden = (id) => bank.owned(id).has('bg_ny1');
  assert.equal(hidden(5), false);
  assert.equal(bank.owned(999).has('back_s13'), true);
  const { code } = bank.promoCreate({ amount: 0, reward: 'ny_all', actor: { id: 999, roles: ['owner'] } });
  assert.ok(bank.promoList().items[0].reward);
  assert.equal(bank.redeem({ user, code }).amount, 0);
  assert.equal(hidden(5), true);
});
