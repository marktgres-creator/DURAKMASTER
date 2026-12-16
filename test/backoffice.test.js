import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bank } from '../server/src/bank.js';
import { MICRO } from '../server/src/money.js';
import { setTgFetch } from '../server/src/tg.js';
import { fairDeck, sha256hex, chiSquare } from '../server/src/fair.js';

const tg = { sent: [], files: [] };
setTgFetch(async (url, init) => {
  if (url.endsWith('/sendDocument')) { tg.files.push(init.body); return Response.json({ ok: true, result: {} }); }
  const body = JSON.parse(init.body);
  if (url.endsWith('/sendMessage')) tg.sent.push(body);
  return Response.json({ ok: true, result: {} });
});
const lastCode = () => tg.sent.findLast((m) => /Код подтверждения/.test(m.text)).text.match(/(\d{6})/)[1];

function makeBank() {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setAlarm() {},
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', BOT_TOKEN: '1:t', ADMIN_ID: '7', APP_URL: 'https://app/' });
  const boss = { id: 7, name: 'Босс' };
  const a = (op, args = {}) => bank.rpc({ op, admin: true, actor: boss, ...args });
  const p = (op, args = {}) => bank.rpc({ op, ...args });
  return { bank, a, p };
}
const $ = (x) => Math.round(x * MICRO);
const U = (id) => ({ id, name: `u${id}`, photo: '' });
const give = (b, id, usd, extra = '') => { b.touch(U(id)); b.run(`UPDATE users SET balance = balance + ?, adult = 1 ${extra} WHERE id = ?`, $(usd), id); };
const old = (b, id) => b.run('UPDATE users SET created = ? WHERE id = ?', Date.now() - 30 * 86_400_000, id);

test('аудит: правки баланса, бан и настройки пишутся с «было/стало» и автором', async () => {
  const { bank, a } = makeBank();
  give(bank, 1, 10);
  await a('a.adjust', { id: 1, dir: 'debit', amount: $(2), note: 'ошибка начисления' });
  await a('a.ban', { id: 1, banned: true });
  await a('a.settings', { patch: { promoWager: 2 } });
  const log = (await a('a.audit', {})).items;
  assert.deepEqual(log.map((l) => l.op), ['settings', 'user.ban', 'balance.debit']);
  assert.equal(log[2].actor_name, 'Босс');
  assert.deepEqual([JSON.parse(log[2].before).balance, JSON.parse(log[2].after).balance, log[2].note], [$(10), $(8), 'ошибка начисления']);
  assert.equal((await a('a.audit', { q: '1' })).items.length, 2, 'поиск по игроку');
});

test('код из бота: крупное начисление и одобрение вывода только с кодом', async () => {
  const { bank, a, p } = makeBank();
  give(bank, 1, 0);
  tg.sent.length = 0;
  await assert.rejects(a('a.adjust', { id: 1, dir: 'credit', amount: $(150), note: 'бонус' }), (e) => e.code === 'need_code');
  assert.equal(tg.sent.at(-1).chat_id, 7, 'код ушёл оператору в бота');
  await assert.rejects(a('a.adjust', { id: 1, dir: 'credit', amount: $(150), note: 'бонус', code: '000000' }), /Неверный код/);
  await a('a.adjust', { id: 1, dir: 'credit', amount: $(150), note: 'бонус', code: lastCode() });
  assert.equal(bank.one('SELECT balance FROM users WHERE id = 1').balance, $(150));
  await assert.rejects(a('a.adjust', { id: 1, dir: 'credit', amount: $(150), note: 'бонус', code: lastCode() }), (e) => e.code === 'need_code', 'код одноразовый');
  old(bank, 1);
  const w = await p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(120) });
  assert.equal(w.status, 'review');
  await assert.rejects(a('a.withdrawal', { id: w.id, action: 'approve' }), (e) => e.code === 'need_code');
  assert.equal((await a('a.withdrawal', { id: w.id, action: 'approve', code: lastCode() })).status, 'done');
});

test('ограничения: заморозка, временный бан, лимит ставки, запрет бустов, пауза всего', async () => {
  const { bank, a, p } = makeBank();
  give(bank, 1, 50);
  old(bank, 1);
  await a('a.userEdit', { id: 1, patch: { frozen: true } });
  await assert.rejects(p('hold', { user: U(1), amount: $(1), ref: 'r:1' }), /заморожен/);
  await assert.rejects(p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(5) }), /заморожен/);
  await a('a.userEdit', { id: 1, patch: { frozen: false } });
  await a('a.sanction', { id: 1, kind: 'limit', value: $(2) });
  await assert.rejects(p('hold', { user: U(1), amount: $(5), ref: 'r:1' }), /не больше 2\.00 \$/);
  await p('hold', { user: U(1), amount: $(1), ref: 'r:1' });
  await a('a.sanction', { id: 1, kind: 'tempban', value: 2, note: 'оскорбления' });
  assert.match(tg.sent.at(-1).text, /заблокирован на 2 ч: оскорбления/);
  await assert.rejects(p('hold', { user: U(1), amount: $(1), ref: 'r:2' }), /заблокирован до/);
  await a('a.sanction', { id: 1, kind: 'clear' });
  await a('a.kill', { on: true, reason: 'обновление' });
  for (const call of [() => p('hold', { user: U(1), amount: $(1), ref: 'r:3' }), () => p('deposit', { user: U(1), provider: 'cryptobot', amount: $(5) }), () => p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(5) })]) {
    await assert.rejects(call(), /остановлена: обновление/);
  }
  assert.equal(p('pubCfg').then ? (await p('pubCfg')).kill.on : null, true);
  await a('a.kill', { on: false });
  await p('hold', { user: U(1), amount: $(1), ref: 'r:3' });
  assert.deepEqual((await a('a.user', { id: 1 })).sanctions.map((s) => s.kind), ['clear', 'tempban', 'limit']);
});

test('KYC: фото боту → на проверке; крупный вывод только после одобрения', async () => {
  const { bank, a, p } = makeBank();
  give(bank, 1, 500);
  old(bank, 1);
  await a('a.settings', { patch: { kyc: { withdrawOver: $(100) } } });
  await assert.rejects(p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(150) }), /после верификации/);
  assert.equal((await p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(20) })).status, 'done', 'мелкий вывод без проверки');
  const t = await p('ticketIn', { user: U(1), text: 'паспорт', file: 'FILE1', kind: 'photo' });
  assert.equal(t.isNew, true);
  assert.equal(bank.one('SELECT kyc FROM users WHERE id = 1').kyc, 'pending');
  assert.equal((await a('a.users', { filter: 'kyc' })).items.length, 1);
  await a('a.kyc', { id: 1, status: 'approved' });
  assert.match(tg.sent.at(-1).text, /Верификация пройдена/);
  assert.equal((await p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(150) })).status, 'review', 'больше автолимита — на ручную проверку, но уже можно');
});

test('антифрод: IP, вывод сразу после пополнения, новые аккаунты, серия побед, связанные аккаунты', async () => {
  const { bank, a, p } = makeBank();
  for (const id of [1, 2, 3]) p('me', { user: U(id), ip: '1.1.1.1' });
  let alerts = (await a('a.alerts', {})).items;
  assert.ok(alerts.some((x) => x.rule === 'ip_shared' && x.user === 3), 'третий аккаунт с одного IP');
  for (let i = 0; i < 12; i++) p('me', { user: U(4), ip: `9.9.9.${i}` });
  assert.ok((await a('a.alerts', {})).items.some((x) => x.rule === 'ip_many' && x.user === 4));

  give(bank, 5, 0);
  const d = await p('deposit', { user: U(5), provider: 'cryptobot', amount: $(50) });
  await p('mockPay', { extId: `mock_${d.id}` });
  await p('depositCheck', { user: U(5), id: d.id });
  bank.run('UPDATE users SET adult = 1 WHERE id = 5');
  const w = await p('withdraw', { user: U(5), provider: 'cryptobot', amount: $(30) });
  assert.equal(w.status, 'review');
  assert.match(w.note, /аккаунту меньше 24 ч.*вывод сразу после пополнения/);
  assert.ok((await a('a.alerts', {})).items.some((x) => x.rule === 'quick_out' && x.user === 5));

  // серия побед и связанные аккаунты (1 и 2 делят IP)
  await a('a.settings', { patch: { fraud: { winStreak: 3, autoFreeze: { win_streak: true } } } });
  give(bank, 1, 100); give(bank, 2, 100);
  for (let i = 0; i < 3; i++) {
    await p('hold', { user: U(1), amount: $(1), ref: `t:${i}` });
    await p('hold', { user: U(2), amount: $(1), ref: `t:${i}` });
    await p('settle', { ref: `t:${i}`, order: [1, 2], players: [U(1), U(2)], seed: 'ab', commit: 'cd', deckSize: 36 });
  }
  alerts = (await a('a.alerts', {})).items;
  assert.ok(alerts.some((x) => x.rule === 'win_streak' && x.user === 1));
  assert.ok(alerts.some((x) => x.rule === 'linked_match' && x.user === 2));
  assert.equal(bank.one('SELECT frozen FROM users WHERE id = 1').frozen, 1, 'автозаморозка по правилу');
  const id = alerts.find((x) => x.rule === 'win_streak').id;
  await a('a.alertResolve', { id, note: 'проверил, честно', unfreeze: true });
  assert.equal(bank.one('SELECT frozen FROM users WHERE id = 1').frozen, 0);
  const games = (await a('a.games', { user: 1 })).items;
  assert.equal(games.length, 3);
  assert.equal(games[0].players.length, 2);
  assert.ok(games.some((g) => g.ref === 't:0' && g.suspicious), 'партия связанных аккаунтов помечена');
});

test('промокоды: один раз на игрока, лимит, срок, вывод бонуса после оборота, расход в P&L', async () => {
  const { bank, a, p } = makeBank();
  const { code } = await a('a.promoCreate', { code: 'start5', amount: $(5), maxUses: 2 });
  assert.equal(code, 'START5');
  give(bank, 1, 0); give(bank, 2, 0); give(bank, 3, 0);
  assert.equal((await p('promo', { user: U(1), code: 'start5' })).balance, $(5));
  await assert.rejects(p('promo', { user: U(1), code: 'START5' }), /уже использовали/);
  await p('promo', { user: U(2), code: 'START5' });
  await assert.rejects(p('promo', { user: U(3), code: 'START5' }), /закончился/);
  await assert.rejects(p('promo', { user: U(3), code: 'NOPE' }), /нет/);
  old(bank, 1);
  await assert.rejects(p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(2) }), /после игры/);
  bank.run('UPDATE users SET turnover = ? WHERE id = 1', $(5));
  assert.equal((await p('withdraw', { user: U(1), provider: 'cryptobot', amount: $(2) })).status, 'done', 'отыграл бонус — вывод доступен');
  const pnl = await a('a.pnl', { days: 7 });
  assert.equal(pnl.total.promo, -$(10));
  assert.equal(pnl.total.net, -$(10) + $(0.23), 'минус бонусы, плюс комиссия вывода');
  assert.equal((await a('a.promos', {})).items[0].uses, 2);
});

test('отмена партии админом: ставки возвращаются целиком, без комиссии, повторный итог не платит', async () => {
  const { bank, a, p } = makeBank();
  give(bank, 1, 10); give(bank, 2, 10);
  await p('hold', { user: U(1), amount: $(2), ref: 'g:1' });
  await p('hold', { user: U(2), amount: $(2), ref: 'g:1' });
  const r = await p('cancelGame', { ref: 'g:1', reason: 'сбой', actor: { id: 7, name: 'Босс' } });
  assert.equal(r.refunded, $(4));
  assert.deepEqual([1, 2].map((id) => ({ ...bank.one('SELECT balance, held FROM users WHERE id = ?', id) })), [{ balance: $(10), held: 0 }, { balance: $(10), held: 0 }]);
  const s = await p('settle', { ref: 'g:1', order: [1, 2], players: [U(1), U(2)] });
  assert.equal(s.cancelled, true);
  assert.equal(bank.one('SELECT balance FROM users WHERE id = 1').balance, $(10));
});

test('отчёты: дашборд, когорты, экономика бустов и откат против побед, сверка с кошельком', async () => {
  const { bank, a, p } = makeBank();
  for (const id of [1, 2]) p('me', { user: U(id) });
  give(bank, 1, 20); give(bank, 2, 20);
  await p('hold', { user: U(1), amount: $(1), ref: 'x:1' });
  await p('hold', { user: U(2), amount: $(1), ref: 'x:1' });
  await p('boostQuote', { ref: 'x:1', pot: $(2) });
  await p('boost', { ref: 'x:1', user: U(1), kind: 'undo' });
  await p('settle', { ref: 'x:1', order: [1, 2], players: [U(1), U(2)] });
  const d = await a('a.dash', {});
  assert.equal(d.dau, 2);
  assert.equal(d.games24.games, 1);
  assert.equal(d.cohorts.length, 8);
  assert.equal(d.cohorts.at(-1).users, 2);
  const e = await a('a.boostEcon', {});
  assert.deepEqual([e.undo.games, e.undo.winRate, e.undo.baseWinRate, e.buyersPct], [1, 100, 0, 50]);
  const dep = await p('deposit', { user: U(1), provider: 'cryptobot', amount: $(5) });
  await p('mockPay', { extId: `mock_${dep.id}` }); // кошелёк получил, а мы ещё не зачислили
  const rec = await a('a.recon', {});
  assert.equal(rec.items.find((x) => x.id === dep.id).problem, 'not_credited');
});

test('поддержка: обращение, ответ из админки уходит игроку в бота, жалобы', async () => {
  const { a, p } = makeBank();
  const t = await p('ticketIn', { user: U(3), text: 'Не пришёл вывод' });
  await p('ticketIn', { user: U(3), text: 'Уже час жду' });
  const v = await a('a.ticket', { id: t.ticket });
  assert.equal(v.messages.length, 2);
  await a('a.ticketReply', { id: t.ticket, text: 'Проверили, отправили повторно' });
  assert.equal(tg.sent.at(-1).chat_id, 3);
  assert.equal((await a('a.tickets', { status: 'answered' })).items.length, 1);
  await p('complain', { author: U(4), user: 3, reason: 'abuse', text: 'оскорбляет' });
  await p('complain', { author: U(4), user: 3, reason: 'abuse' });
  const c = (await a('a.complaints', {})).items;
  assert.equal(c.length, 1, 'повторная жалоба за час не дублируется');
  await a('a.complaintResolve', { id: c[0].id, resolution: 'предупреждение' });
  assert.equal((await a('a.complaints', {})).items.length, 0);
});

test('очистка данных: только с кодом и словом ОЧИСТИТЬ, балансы не трогаются; удаление игрока — только пустого', async () => {
  const { bank, a, p } = makeBank();
  give(bank, 1, 10); give(bank, 2, 10);
  await p('hold', { user: U(1), amount: $(1), ref: 'w:1' });
  await p('hold', { user: U(2), amount: $(1), ref: 'w:1' });
  await p('settle', { ref: 'w:1', order: [1, 2], players: [U(1), U(2)] });
  await assert.rejects(a('a.wipe', { what: ['games'], confirm: 'да' }), /ОЧИСТИТЬ/);
  await assert.rejects(a('a.wipe', { what: ['games', 'revenue', 'tx'], confirm: 'ОЧИСТИТЬ' }), (e) => e.code === 'need_code');
  const r = await a('a.wipe', { what: ['games', 'revenue', 'tx'], confirm: 'ОЧИСТИТЬ', code: lastCode() });
  assert.deepEqual([r.counts.games, r.counts.revenue, r.counts.tx], [0, 0, 0]);
  assert.equal(bank.one('SELECT balance FROM users WHERE id = 1').balance, $(10.9), 'выигрыш остался на балансе');
  assert.equal(bank.one('SELECT games FROM users WHERE id = 1').games, 0, 'статистика сброшена');
  assert.ok((await a('a.audit', {})).items.some((x) => x.op === 'data.wipe'), 'сама очистка записана в аудит');
  await assert.rejects(a('a.userWipe', { id: 1, what: 'delete' }), (e) => e.code === 'need_code');
  await assert.rejects(a('a.userWipe', { id: 1, what: 'delete', code: lastCode() }), /обнулите баланс/);
  give(bank, 9, 0);
  await a('a.userWipe', { id: 9, what: 'delete' }).catch(() => {});
  await a('a.userWipe', { id: 9, what: 'delete', code: lastCode() });
  assert.equal(bank.one('SELECT COUNT(*) AS c FROM users WHERE id = 9').c, 0);
  tg.files.length = 0;
  assert.ok((await a('a.export', {})).tables > 10);
  assert.equal(tg.files.length, 1, 'резервная копия ушла файлом в бота');
});

test('честная раздача: колода из зерна воспроизводима, отпечаток сходится, распределение ровное', async () => {
  const seed = 'f'.repeat(64);
  const d1 = await fairDeck(seed, 36);
  assert.deepEqual(d1, await fairDeck(seed, 36));
  assert.equal(new Set(d1).size, 36);
  assert.notDeepEqual(d1, await fairDeck('e'.repeat(64), 36));
  assert.equal((await fairDeck(seed, 52)).length, 52);
  assert.match(await sha256hex(seed), /^[0-9a-f]{64}$/);
  assert.ok(chiSquare([250, 250, 250, 250]).p > 0.99);
  assert.ok(chiSquare([400, 200, 200, 200]).p < 0.001);
  const { a } = makeBank();
  const r = await a('a.rng', {});
  assert.equal(r.synthetic.decks, 3000);
  assert.ok(r.synthetic.firstCard.p > 0.0001 && r.synthetic.trumpSuit.p > 0.0001, 'тасовка без перекоса');
});
