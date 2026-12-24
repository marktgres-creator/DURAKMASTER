import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bank } from '../server/src/bank.js';
import { MICRO } from '../server/src/money.js';

function makeBank() {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setAlarm() {},
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', TRON_WALLET: `T${'a'.repeat(33)}` });
  bank.saveSettings({ newAccountWithdrawHours: 0 });
  bank.touch({ id: 1, name: 'u1', photo: '' });
  bank.run('UPDATE users SET balance = ?, adult = 1 WHERE id = 1', 50 * MICRO);
  return bank;
}
const user = { id: 1, name: 'u1', photo: '' };
const actor = { id: 9, name: 'owner', roles: ['owner'] };
const to = `T${'b'.repeat(33)}`;
const ask = (bank, extra = {}) => bank.rpc({ op: 'withdraw', user, provider: 'trc20', amount: 20 * MICRO, address: to, ...extra });
const balance = (bank) => bank.one('SELECT balance, withdrawn FROM users WHERE id = 1');

test('ончейн-вывод всегда ждёт администрацию и закрывается только с хешем, один раз', async () => {
  const bank = makeBank();
  const w = await ask(bank);
  assert.equal(w.status, 'review');
  assert.equal(balance(bank).balance, 50 * MICRO - 20 * MICRO - w.fee);
  const act = (action, extra) => bank.withdrawalAction({ id: w.id, action, actor, ...extra });
  await assert.rejects(act('approve'), /вручную/);
  await assert.rejects(act('paid', { txid: ' ' }), /хеш/);
  assert.equal((await act('paid', { txid: 'abc' })).status, 'done');
  assert.equal(balance(bank).withdrawn, 20 * MICRO);
  await assert.rejects(act('paid', { txid: 'abc' }), /не ждёт/);
  await assert.rejects(act('reject'), /на подтверждении/);
});

test('ончейн-вывод: отказ возвращает деньги, неверный адрес и малая сумма не списывают', async () => {
  const bank = makeBank();
  await assert.rejects(ask(bank, { address: '0x123' }), /адрес/);
  await assert.rejects(ask(bank, { amount: 5 * MICRO }), /Минимальный/);
  assert.equal(balance(bank).balance, 50 * MICRO);
  const w = await ask(bank);
  await bank.withdrawalAction({ id: w.id, action: 'reject', actor });
  assert.equal(balance(bank).balance, 50 * MICRO);
});
