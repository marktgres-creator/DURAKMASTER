import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bank } from '../server/src/bank.js';
import { MICRO } from '../server/src/money.js';
import { setTgFetch } from '../server/src/tg.js';

// Поддельный Telegram: записываем, кому что ушло; tg.reply решает, что ответить.
const tg = { sent: [], reply: () => ({ ok: true, result: {} }) };
setTgFetch(async (url, init) => {
  const body = JSON.parse(init.body);
  if (url.endsWith('/sendMessage')) tg.sent.push(body);
  return Response.json(tg.reply(body));
});

function makeBank(env = {}) {
  const db = new DatabaseSync(':memory:');
  const alarms = [];
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setAlarm(t) { alarms.push(t); },
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', BOT_TOKEN: '1:t', ADMIN_ID: '7', APP_URL: 'https://app.example/', ...env });
  const rpc = (op, args = {}) => bank.rpc({ op, admin: true, ...args });
  return { bank, rpc, alarms };
}
const $ = (x) => Math.round(x * MICRO);
const give = (b, id, usd) => { b.touch({ id, name: `u${id}`, photo: '' }); b.run('UPDATE users SET balance = balance + ? WHERE id = ?', $(usd), id); };
const user = (b, id) => b.one('SELECT * FROM users WHERE id = ?', id);

test('владелец списывает с баланса игрока часть или всё, может и начислить; ставки не трогаются', async () => {
  const { bank, rpc } = makeBank();
  give(bank, 1, 10);
  bank.run('UPDATE users SET held = ? WHERE id = 1', $(2));
  await assert.rejects(rpc('a.adjust', { id: 1, dir: 'debit', amount: $(1) }), /Укажите причину/);
  assert.equal((await rpc('a.adjust', { id: 1, dir: 'debit', amount: $(3.5), note: 'возврат по жалобе' })).balance, $(6.5));
  await assert.rejects(rpc('a.adjust', { id: 1, dir: 'debit', amount: $(7), note: 'x' }), /только 6\.50 \$/);
  assert.equal((await rpc('a.adjust', { id: 1, dir: 'debit', all: true, note: 'обнуление' })).amount, $(6.5));
  assert.equal(user(bank, 1).balance, 0);
  assert.equal(user(bank, 1).held, $(2), 'замороженное под ставку не списывается');
  await assert.rejects(rpc('a.adjust', { id: 1, dir: 'debit', all: true, note: 'x' }), /Баланс игрока пуст/);
  await rpc('a.adjust', { id: 1, dir: 'credit', amount: $(1.25), note: 'компенсация' });
  assert.equal(user(bank, 1).balance, $(1.25));
  const tx = bank.all('SELECT kind, amount, ref FROM tx WHERE user = 1 ORDER BY id');
  assert.deepEqual(tx.map((t) => [t.kind, t.amount]), [['admin_debit', -$(3.5)], ['admin_debit', -$(6.5)], ['admin_credit', $(1.25)]]);
  assert.equal(tx[0].ref, 'возврат по жалобе');
  await assert.rejects(rpc('a.adjust', { id: 404, dir: 'debit', amount: $(1), note: 'x' }), /не найден/);
  await assert.rejects(bank.rpc({ op: 'a.adjust', id: 1, dir: 'debit', all: true, note: 'x' }), /Нет доступа/);
});

test('касса: счёт на пополнение баланса приложения, игрокам ничего не зачисляется', async () => {
  const { bank, rpc } = makeBank();
  const t = await rpc('a.topup', { provider: 'cryptobot', amount: $(50) });
  assert.match(t.url, /^https:\/\//);
  let list = await rpc('a.topups');
  assert.equal(list.items[0].status, 'pending');
  assert.ok(list.wallets.cryptobot.connected);
  await rpc('mockPay', { extId: `mock_${t.id}` });
  assert.equal((await rpc('a.topupCheck', { id: t.id })).status, 'paid');
  list = await rpc('a.topups');
  assert.equal(list.items[0].status, 'paid');
  assert.equal(bank.one('SELECT COUNT(*) AS c FROM tx').c, 0, 'ни один игрок ничего не получил');
  assert.equal(bank.one('SELECT COALESCE(SUM(amount), 0) AS s FROM revenue').s, 0, 'и в доход это не записано');
  await assert.rejects(rpc('a.topup', { provider: 'nope', amount: $(1) }), /не подключён/);
});

test('рассылка: тест себе, пачки по 25, остановка, повтор после «подождите» от Telegram', async () => {
  const { bank, rpc, alarms } = makeBank();
  for (let id = 1; id <= 60; id++) give(bank, id, 0);
  bank.run('UPDATE users SET banned = 1 WHERE id = 60');
  tg.sent.length = 0;
  await rpc('a.broadcast', { text: 'Привет!', test: true });
  assert.deepEqual(tg.sent.map((m) => m.chat_id), [7], 'тест уходит только владельцу');
  assert.equal(tg.sent[0].reply_markup.inline_keyboard[0][0].web_app.url, 'https://app.example/');

  tg.sent.length = 0;
  const { job } = await rpc('a.broadcast', { text: 'Турнир в 20:00', button: false });
  assert.equal(job.total, 59, 'заблокированным не пишем');
  assert.ok(alarms.length);
  await assert.rejects(rpc('a.broadcast', { text: 'ещё' }), /ещё идёт/);
  tg.reply = (b) => (b.chat_id === 5 ? { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } : { ok: true, result: {} });
  await bank.alarm();
  let j = (await rpc('a.broadcastStatus')).job;
  assert.deepEqual([j.sent, j.failed, j.status], [24, 1, 'running']);
  assert.equal(tg.sent[0].reply_markup, undefined, 'без кнопки');
  let calls = 0; // на второй пачке Telegram просит подождать с 10-го сообщения
  tg.reply = () => (++calls >= 10 ? { ok: false, error_code: 429, parameters: { retry_after: 2 } } : { ok: true, result: {} });
  await bank.alarm();
  j = (await rpc('a.broadcastStatus')).job;
  assert.equal(j.sent, 33);
  assert.ok(j.wait > Date.now(), 'ждём, сколько попросил Telegram');
  tg.reply = () => ({ ok: true, result: {} });
  bank.saveJob({ ...j, wait: 0 });
  await bank.alarm();
  await bank.alarm();
  j = (await rpc('a.broadcastStatus')).job;
  assert.deepEqual([j.sent + j.failed >= 59, j.status], [true, 'done']);
  assert.ok(!tg.sent.some((m) => m.chat_id === 60));

  await rpc('a.broadcast', { text: 'стоп' });
  assert.equal((await rpc('a.broadcastCancel')).job.status, 'cancelled');
  const before = tg.sent.length;
  await bank.alarm();
  assert.equal(tg.sent.length, before, 'после остановки ничего не уходит');
});

test('настройки подписки и уведомлений: проверяются и попадают игрокам', async () => {
  const { bank, rpc } = makeBank();
  const me = bank.me({ id: 1, name: 'u1', photo: '' });
  assert.deepEqual(me.cfg.subscribe.channels.map((c) => c.chat), ['@DurakNMaster_INFO']);
  await rpc('a.settings', { patch: { subscribe: { required: false, channels: [] }, notify: { join: false, start: true, again: true } } });
  const pub = await rpc('pubCfg');
  assert.deepEqual([pub.subscribe, pub.notify], [{ required: false, channels: [] }, { join: false, start: true, again: true }]);
  await assert.rejects(rpc('a.settings', { patch: { subscribe: { required: true, channels: [{ chat: 'bad name', url: '', title: '' }] } } }), /Каналы/);
  assert.equal((await bank.rpc({ op: 'gate', user: { id: 2, name: 'x' } })).banned, false);
});
