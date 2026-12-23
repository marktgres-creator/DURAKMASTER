import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bank } from '../server/src/bank.js';
import { liveEnv } from '../server/src/secrets.js';
import { setTgFetch } from '../server/src/tg.js';

const OLD = '111111:' + 'a'.repeat(35);
const NEW = '222222:' + 'b'.repeat(35);
const owner = { id: 999, name: 'o', roles: ['owner'] };

function makeBank() {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { return fn(); }, setAlarm() {}, getAlarm() { return null; },
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', ADMIN_ID: '999', BOT_TOKEN: OLD });
  const p = (op, args = {}) => bank.rpc({ op, admin: true, actor: owner, origin: 'https://w.example', ...args });
  return { bank, p };
}

test('смена токена бота: только владелец, с кодом из нового бота, значение не раскрывается', async () => {
  const calls = [];
  let code = '';
  setTgFetch(async (url, init) => {
    calls.push(url);
    const text = JSON.parse(init.body || '{}').text || '';
    code = text.match(/\d{6}/)?.[0] || code;
    return Response.json({ ok: true, result: {} });
  });
  const { bank, p } = makeBank();
  await assert.rejects(p('a.secretSet', { name: 'BOT_TOKEN', value: NEW, actor: { id: 5, roles: ['settings'] } }), /владельца/);
  await assert.rejects(p('a.secretSet', { name: 'BOT_TOKEN', value: 'мусор' }), /формат/);
  await assert.rejects(p('a.secretSet', { name: 'BOT_TOKEN', value: NEW }), (e) => e.code === 'need_code');
  assert.ok(calls.at(-1).includes(`bot${NEW}/sendMessage`));
  assert.equal(bank.env.BOT_TOKEN, OLD);
  await p('a.secretSet', { name: 'BOT_TOKEN', value: NEW, code });
  assert.equal(bank.env.BOT_TOKEN, NEW);
  assert.ok(calls.some((u) => u.includes(`bot${NEW}/setWebhook`)));
  const list = await p('a.secrets');
  assert.ok(!JSON.stringify(list).includes(NEW));
  assert.ok(!JSON.stringify(bank.all('SELECT * FROM audit')).includes(NEW));

  const env = await liveEnv({ BOT_TOKEN: OLD, BANK: { idFromName: () => 'main', get: () => ({ fetch: (url, init) => bank.fetch(new Request(url, init)) }) } });
  assert.equal(env.BOT_TOKEN, NEW);
});

test('ключ кошелька не меняется, пока есть вывод в обработке', async () => {
  const { bank, p } = makeBank();
  bank.run("INSERT INTO withdrawals (id, ts, user, provider, amount, fee, status) VALUES ('w1', ?, 1, 'cryptobot', 1, 0, 'processing')", Date.now());
  await assert.rejects(p('a.secretSet', { name: 'CRYPTOBOT_TOKEN', value: 'x'.repeat(20) }), /в обработке/);
});
