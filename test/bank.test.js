import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { Bank } from '../server/src/bank.js';
import { DEFAULTS, MICRO, splitPot, validStake, validPayouts, calcFee, boostPrices, tierOf, dailyBoostCap, validBoosts } from '../server/src/money.js';

// Настоящий SQL на node:sqlite под интерфейсом Durable Object; кошельки — заглушка PAY_MOCK.
function makeBank(env = {}) {
  const db = new DatabaseSync(':memory:');
  const storage = {
    sql: { exec(q, ...b) { const st = db.prepare(q); const rows = /^\s*(select|with)/i.test(q) ? st.all(...b) : (st.run(...b), []); return { toArray: () => rows }; } },
    transactionSync(fn) { db.exec('BEGIN'); try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; } },
    setAlarm() {},
  };
  const bank = new Bank({ storage }, { PAY_MOCK: '1', ...env });
  // эти тесты про деньги, а не про антифрод: задержку новых аккаунтов и суточный порог тревоги отключаем
  bank.saveSettings({ newAccountWithdrawHours: 0, fraud: { withdrawDay: 100_000 * MICRO } });
  const rpc = (op, args = {}) => bank.rpc({ op, ...args });
  return { bank, rpc, db };
}
const U = (id, name = `u${id}`) => ({ id, name, photo: '' });
const $ = (x) => Math.round(x * MICRO);
const bal = (b, id) => b.one('SELECT * FROM users WHERE id = ?', id);
// выдать игроку деньги и 18+ напрямую в базе (пополнение проверяется отдельно)
function give(b, id, usd, adult = 1) {
  b.touch(U(id));
  b.run('UPDATE users SET balance = balance + ?, adult = ? WHERE id = ?', $(usd), adult, id);
}
async function rejects(p, re) {
  await assert.rejects(Promise.resolve().then(() => p), (e) => (re.test(e.message) ? true : assert.fail(`ждали ${re}, получили: ${e.message}`)));
}

test('деление банка: таблицы владельца и копейки округления уходят владельцу', () => {
  assert.deepEqual(splitPot($(2), 2), { prizes: [0, $(1.9)], rake: $(0.1) });
  assert.deepEqual(splitPot($(3), 3), { prizes: [0, $(0.9), $(1.8)], rake: $(0.3) });
  assert.deepEqual(splitPot($(4), 4), { prizes: [0, $(0.8), $(1.2), $(1.6)], rake: $(0.4) });
  const odd = splitPot($(0.75), 3); // 30% от 0.75 — это 0.225: призы кратны центу, 0.005 уходит владельцу
  assert.deepEqual(odd, { prizes: [0, $(0.22), $(0.45)], rake: $(0.08) });
  assert.equal(odd.prizes.reduce((a, b) => a + b, 0) + odd.rake, $(0.75), 'банк делится без потерь и без создания денег');
  assert.equal(calcFee($(3), { feePct: 1.5, feeFixed: $(0.2) }), $(0.25), 'комиссия 0.245 округляется вверх до цента');
  assert.ok(validStake(0) && validStake($(0.25)) && validStake($(10)));
  assert.ok(!validStake($(0.2)) && !validStake($(0.251)) && !validStake($(501)) && !validStake(-1) && !validStake(1.5));
  assert.ok(validPayouts(DEFAULTS.payouts));
  assert.ok(!validPayouts({ ...DEFAULTS.payouts, 2: [0, 101] }) && !validPayouts({ ...DEFAULTS.payouts, 3: [0, 60, 30] }) && !validPayouts({ ...DEFAULTS.payouts, 4: [50, 40, 30, 20] }));
  assert.equal(calcFee($(100), { feePct: 2, feeFixed: $(0.2) }), $(2.2));
});

test('ставка: нужно принять соглашение, хватать денег должно, повтор не задваивает, снятие возвращает', async () => {
  const { bank, rpc } = makeBank();
  await rejects(rpc('hold', { user: U(1), amount: $(1), ref: 'r1' }), /соглашение/);
  give(bank, 1, 0.5);
  await rejects(rpc('hold', { user: U(1), amount: $(1), ref: 'r1' }), /Недостаточно средств/);
  await rejects(rpc('hold', { user: U(1), amount: $(0.1), ref: 'r1' }), /Неверная ставка/);
  give(bank, 1, 5);
  await rpc('hold', { user: U(1), amount: $(1), ref: 'r1' });
  assert.deepEqual([bal(bank, 1).balance, bal(bank, 1).held], [$(4.5), $(1)]);
  assert.equal((await rpc('hold', { user: U(1), amount: $(1), ref: 'r1' })).already, true);
  assert.equal(bal(bank, 1).held, $(1), 'повторная заморозка той же ставки не списывает второй раз');
  await rpc('release', { ref: 'r1', user: 1 });
  assert.deepEqual([bal(bank, 1).balance, bal(bank, 1).held], [$(5.5), 0]);
  assert.equal((await rpc('release', { ref: 'r1', user: 1 })).released, 0, 'повторное снятие ничего не возвращает');
});

test('итог партии на двоих: победитель 1.90, проигравший 0, владельцу 0.10, статистика обновлена, повтор безопасен', async () => {
  const { bank, rpc } = makeBank();
  give(bank, 1, 5); give(bank, 2, 5);
  await rpc('hold', { user: U(1), amount: $(1), ref: 'g1' });
  await rpc('hold', { user: U(2), amount: $(1), ref: 'g1' });
  const r = await rpc('settle', { ref: 'g1', order: [1, 2], players: [U(1), U(2)] });
  assert.deepEqual([r.pot, r.rake, r.payouts[1], r.payouts[2]], [$(2), $(0.1), $(1.9), 0]);
  assert.deepEqual([bal(bank, 1).balance, bal(bank, 2).balance, bal(bank, 1).held], [$(5.9), $(4), 0]);
  const w = bal(bank, 1);
  assert.deepEqual([w.games, w.wins, w.losses, w.turnover, w.won, w.best], [1, 1, 0, $(1), $(1.9), $(0.9)]);
  const l = bal(bank, 2);
  assert.deepEqual([l.games, l.wins, l.losses], [1, 0, 1]);
  assert.equal((await rpc('settle', { ref: 'g1', order: [1, 2], players: [U(1), U(2)] })).already, true);
  assert.equal(bal(bank, 1).balance, $(5.9), 'повторный итог не платит второй раз');
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'rake'").s, $(0.1));
});

test('итог на троих и четверых: места 0/30/60 и 0/20/30/40, ничья возвращает ставки, лишняя заморозка не теряется', async () => {
  const { bank, rpc } = makeBank();
  for (const id of [1, 2, 3, 4, 5]) give(bank, id, 10);
  for (const id of [1, 2, 3]) await rpc('hold', { user: U(id), amount: $(2), ref: 'g3' });
  const r3 = await rpc('settle', { ref: 'g3', order: [3, 1, 2], players: [U(1), U(2), U(3)] }); // 3 — победитель, 2 — дурак
  assert.deepEqual([r3.payouts[3], r3.payouts[1], r3.payouts[2], r3.rake], [$(3.6), $(1.8), 0, $(0.6)]);
  for (const id of [1, 2, 3, 4]) await rpc('hold', { user: U(id), amount: $(1), ref: 'g4' });
  const r4 = await rpc('settle', { ref: 'g4', order: [4, 3, 2, 1], players: [U(1), U(2), U(3), U(4)] });
  assert.deepEqual([r4.payouts[4], r4.payouts[3], r4.payouts[2], r4.payouts[1], r4.rake], [$(1.6), $(1.2), $(0.8), 0, $(0.4)]);
  for (const id of [1, 2]) await rpc('hold', { user: U(id), amount: $(1), ref: 'gd' });
  const rd = await rpc('settle', { ref: 'gd', order: [1, 2], draw: true, players: [U(1), U(2)] });
  assert.deepEqual([rd.payouts[1], rd.payouts[2], rd.rake], [$(1), $(1), 0]);
  assert.equal(bal(bank, 1).draws, 1);
  await rpc('hold', { user: U(5), amount: $(1), ref: 'gx' }); // 5 не попал в партию
  await rpc('hold', { user: U(1), amount: $(1), ref: 'gx' });
  await rpc('hold', { user: U(2), amount: $(1), ref: 'gx' });
  await rpc('settle', { ref: 'gx', order: [1, 2], players: [U(1), U(2)] });
  assert.deepEqual([bal(bank, 5).balance, bal(bank, 5).held], [$(10), 0], 'заморозка того, кто не играл, возвращена целиком');
});

test('бесплатная партия: только статистика, денег нет', async () => {
  const { bank, rpc } = makeBank();
  const r = await rpc('settle', { ref: 'f1', order: [1, 2], players: [U(1), U(2)] });
  assert.deepEqual([r.pot, r.rake], [0, 0]);
  assert.deepEqual([bal(bank, 1).games, bal(bank, 1).wins, bal(bank, 2).losses, bal(bank, 1).turnover], [1, 1, 1, 0]);
  const p = await rpc('profile', { id: 1 });
  assert.deepEqual([p.games, p.wins, p.winRate, p.name], [1, 1, 100, 'u1']);
  const { since, ...nobody } = await rpc('profile', { id: 999 }); // время «с какого числа» берётся текущее, сравниваем без него
  assert.ok(Math.abs(since - Date.now()) < 5000);
  assert.deepEqual(nobody, { name: '', photo: '', games: 0, wins: 0, losses: 0, draws: 0, winRate: 0, best: 0 });
});

test('пополнение: счёт, подтверждение через API кошелька, комиссия сервиса, без двойного зачисления', async () => {
  const { bank, rpc } = makeBank();
  const d = await rpc('deposit', { user: U(1), provider: 'cryptobot', amount: $(10) });
  assert.equal(d.fee, $(0.2)); assert.equal(d.credit, $(9.8));
  assert.equal(bal(bank, 1).balance, 0);
  assert.equal((await rpc('depositCheck', { user: U(1), id: d.id })).status, 'pending', 'пока кошелёк не подтвердил, не зачисляем');
  await rpc('webhook', { provider: 'cryptobot', raw: JSON.stringify({ extId: `mock_${d.id}` }), sig: '' });
  assert.equal(bal(bank, 1).balance, 0, 'webhook без оплаты ничего не даёт: зачисление только после статуса «оплачен» из API');
  await rpc('mockPay', { extId: `mock_${d.id}` });
  await rpc('webhook', { provider: 'cryptobot', raw: JSON.stringify({ extId: `mock_${d.id}` }), sig: 'левая-подпись' });
  assert.equal(bal(bank, 1).balance, $(9.8));
  await rpc('depositCheck', { user: U(1), id: d.id });
  await rpc('webhook', { provider: 'cryptobot', raw: JSON.stringify({ ref: d.id }), sig: '' });
  assert.equal(bal(bank, 1).balance, $(9.8), 'повторные проверки не задваивают');
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'deposit_fee'").s, $(0.2));
  assert.equal(bal(bank, 1).deposited, $(10));
  await rejects(rpc('deposit', { user: U(1), provider: 'cryptobot', amount: $(0.5) }), /Сумма пополнения/);
  await rejects(rpc('deposit', { user: U(1), provider: 'nope', amount: $(5) }), /недоступен/);
  const other = await rpc('deposit', { user: U(2), provider: 'xrocket', amount: $(5) });
  await rejects(rpc('depositCheck', { user: U(1), id: other.id }), /не найден/);
});

test('вывод: комиссия, списание, выплата, прибыль после успеха; отказ кошелька возвращает деньги', async () => {
  const { bank, rpc } = makeBank();
  give(bank, 1, 100);
  const w = await rpc('withdraw', { user: U(1), provider: 'xrocket', amount: $(10) });
  assert.equal(w.fee, $(0.35)); assert.equal(w.status, 'done');
  assert.equal(bal(bank, 1).balance, $(100 - 10 - 0.35));
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'withdraw_fee'").s, $(0.35));
  assert.equal(bal(bank, 1).withdrawn, $(10));
  assert.equal(bank.setting(`mock:out:${w.id}`), 'sent');

  await rpc('mockPay', { fail: 'definitive' });
  const f = await rpc('withdraw', { user: U(1), provider: 'cryptobot', amount: $(5) });
  assert.equal(f.status, 'failed');
  assert.equal(bal(bank, 1).balance, $(100 - 10 - 0.35), 'кошелёк отказал — деньги вернулись, комиссия не взята');
  assert.equal(bank.one("SELECT COUNT(*) AS c FROM revenue WHERE kind = 'withdraw_fee'").c, 1);

  await rpc('mockPay', { fail: 'network' });
  const n = await rpc('withdraw', { user: U(1), provider: 'cryptobot', amount: $(5) });
  assert.equal(n.status, 'processing');
  assert.match(n.note, /исход неизвестен/);
  assert.equal(bal(bank, 1).balance, $(100 - 10 - 0.35 - 5 - 0.28), 'при неизвестном исходе деньги остаются списанными, пока владелец не разберётся');
  await rpc('mockPay', { fail: '' });
  assert.equal((await rpc('a.withdrawal', { id: n.id, action: 'retry', admin: true })).status, 'done');

  await rejects(rpc('withdraw', { user: U(1), provider: 'xrocket', amount: $(1) }), /Минимальный вывод/);
  await rejects(rpc('withdraw', { user: U(1), provider: 'xrocket', amount: $(500) }), /Недостаточно средств/);
});

test('вывод: крупный ждёт владельца, суточный лимит, правило оборота, блокировка', async () => {
  const { bank, rpc } = makeBank();
  give(bank, 1, 1000);
  const big = await rpc('withdraw', { user: U(1), provider: 'cryptobot', amount: $(60) });
  assert.equal(big.status, 'review');
  assert.equal(bal(bank, 1).balance, $(1000 - 60 - (60 * 0.015 + 0.2)), 'сумма с комиссией уже списана');
  await rejects(rpc('a.withdrawal', { id: big.id, action: 'approve' }), /Нет доступа/);
  assert.equal((await rpc('a.withdrawal', { id: big.id, action: 'reject', admin: true })).status, 'rejected');
  assert.equal(bal(bank, 1).balance, $(1000), 'отклонённый вывод вернул всё');
  const again = await rpc('withdraw', { user: U(1), provider: 'cryptobot', amount: $(60) });
  assert.equal((await rpc('a.withdrawal', { id: again.id, action: 'approve', admin: true })).status, 'done');
  for (let i = 0; i < 8; i++) assert.equal((await rpc('withdraw', { user: U(1), provider: 'cryptobot', amount: $(49) })).status, 'done');
  await rejects(rpc('withdraw', { user: U(1), provider: 'cryptobot', amount: $(49) }), /Суточный лимит/); // 60 + 8×49 уже 452 из 500
  await rpc('a.settings', { admin: true, patch: { turnoverRatio: 2 } });
  give(bank, 2, 50);
  bank.run('UPDATE users SET deposited = ? WHERE id = 2', $(50));
  await rejects(rpc('withdraw', { user: U(2), provider: 'cryptobot', amount: $(5) }), /Сначала сыграйте/);
  await rpc('a.ban', { admin: true, id: 2, banned: true });
  await rejects(rpc('withdraw', { user: U(2), provider: 'cryptobot', amount: $(5) }), /заблокирован/);
});

test('админка: только владельцу, сводка сходится с базой, настройки проверяются и применяются', async () => {
  const { bank, rpc } = makeBank();
  await rejects(rpc('a.summary'), /Нет доступа/);
  await rejects(rpc('a.settings', { patch: {} }), /Нет доступа/);
  give(bank, 1, 20); give(bank, 2, 20);
  await rpc('hold', { user: U(1), amount: $(1), ref: 'g' });
  await rpc('hold', { user: U(2), amount: $(1), ref: 'g' });
  await rpc('settle', { ref: 'g', order: [1, 2], players: [U(1), U(2)] });
  await rpc('hold', { user: U(1), amount: $(2), ref: 'open' });
  const s = await rpc('a.summary', { admin: true });
  assert.equal(s.liabilities.total, $(40) - $(0.1), 'обязательства перед игроками = всё, что внесено, минус комиссия владельца');
  assert.equal(s.liabilities.held, $(2));
  assert.equal(s.revenue.rake.total, $(0.1));
  assert.equal(s.games.total, 1); assert.equal(s.games.paid, 1); assert.equal(s.games.turnover, $(2)); assert.equal(s.games.avgPot, $(2));
  assert.equal(s.users.total, 2);
  assert.ok(s.wallets.cryptobot.ok && s.walletUsdt === $(2000), 'балансы кошельков из заглушки: по 1000 USDT');
  assert.equal(s.coverage, $(2000) - s.liabilities.total);
  assert.equal(s.top[0].turnover, $(1));
  assert.equal((await rpc('a.users', { admin: true, q: 'u1' })).items[0].id, 1);
  await rejects(rpc('a.settings', { admin: true, patch: { payouts: { 2: [0, 120] } } }), /Таблица выплат/);
  await rejects(rpc('a.settings', { admin: true, patch: { deposit: { feePct: -1 } } }), /Некорректные/);
  await rpc('a.settings', { admin: true, patch: { payouts: { 2: [0, 92] }, deposit: { feePct: 3 } } });
  assert.equal((await rpc('me', { user: U(1) })).cfg.payouts[2][1], 92);
  assert.equal((await rpc('me', { user: U(1) })).cfg.deposit.feePct, 3);
  await rpc('a.settings', { admin: true, patch: { maintenance: true } });
  await rejects(rpc('hold', { user: U(1), amount: $(1), ref: 'm' }), /технические работы/);
});

test('цены бустов по банку стола: таблица T1–T6, ступени цены, малые банки дешевле', () => {
  const at = (usd) => boostPrices($(usd));
  const row = (q) => [q.tier + 1, q.prices.undo.map((x) => x / MICRO), q.prices.hint.map((x) => x / MICRO), q.prices.peek.map((x) => x / MICRO)];
  assert.deepEqual(row(at(2)), [1, [0.15, 0.24, 0.36], [0.1], [0.4, 0.8]]);
  assert.deepEqual(row(at(4.99)), [1, [0.15, 0.24, 0.36], [0.1], [0.4, 0.8]]);
  assert.deepEqual(row(at(5)), [2, [0.75, 1.2, 1.8], [0.4], [2, 4]]);
  assert.deepEqual(row(at(39.99)), [2, [0.75, 1.2, 1.8], [0.4], [2, 4]]);
  assert.deepEqual(row(at(40)), [3, [3, 4.8, 7.2], [1.5], [8, 16]]);
  assert.deepEqual(row(at(200)), [4, [12, 19.2, 28.8], [6], [30, 60]]);
  assert.deepEqual(row(at(1000)), [5, [45, 72, 108], [22], [110, 220]]);
  assert.deepEqual(row(at(5000)), [6, [180, 288, 432], [90], [400, 800]]);
  assert.deepEqual(row(at(0.5)), [1, [0.08, 0.12, 0.18], [0.05], [0.2, 0.4]], 'банк меньше 1 $: цены пропорционально ниже, но не дешевле цента');
  assert.deepEqual([tierOf($(1)), tierOf($(4000)), tierOf($(9999))], [0, 4, 5]);
  assert.deepEqual([0, 1, 2, 3, 4, 5].map((t) => dailyBoostCap(t) / MICRO), [20, 20, 100, 100, 500, 500]);
  assert.ok(validBoosts(DEFAULTS.boosts));
  const bad = structuredClone(DEFAULTS.boosts);
  bad.tiers[1].upTo = 1;
  assert.ok(!validBoosts(bad), 'границы банка должны расти');
  assert.ok(!validBoosts({ ...DEFAULTS.boosts, daily: [1, 2] }));
});

test('покупка буста: цена по ступени, баланс и доход, лимиты, возврат, цены фиксируются на партию', async () => {
  const { bank, rpc } = makeBank();
  give(bank, 1, 10);
  await rejects(rpc('boost', { ref: 'p1', user: U(1), kind: 'undo' }), /недоступны/);
  const q = await rpc('boostQuote', { ref: 'p1', pot: $(2) });
  assert.equal(q.enabled, true);
  await rpc('a.settings', { admin: true, patch: { boosts: { tiers: DEFAULTS.boosts.tiers.map((t) => ({ ...t, undo: t.undo * 10 })) } } });
  assert.deepEqual((await rpc('boostQuote', { ref: 'p1', pot: $(2) })).prices.undo, q.prices.undo, 'прайс партии не меняется после старта');
  assert.equal((await rpc('boostQuote', { ref: 'p2', pot: $(2) })).prices.undo[0], $(1.5), 'а новая партия уже по новому прайсу');
  assert.equal((await rpc('boostQuote', { ref: 'free', pot: 0 })).enabled, false, 'без ставки бустов нет');
  await rejects(rpc('boost', { ref: 'free', user: U(1), kind: 'hint' }), /недоступны/);
  await rejects(rpc('boost', { ref: 'p1', user: U(1), kind: 'fly' }), /Неизвестный буст/);
  assert.deepEqual(await rpc('boost', { ref: 'p1', user: U(1), kind: 'undo' }), { price: $(0.15), used: 1 });
  assert.deepEqual(await rpc('boost', { ref: 'p1', user: U(1), kind: 'undo' }), { price: $(0.24), used: 2 });
  assert.equal((await rpc('boost', { ref: 'p1', user: U(1), kind: 'undo' })).price, $(0.36));
  await rejects(rpc('boost', { ref: 'p1', user: U(1), kind: 'undo' }), /Лимит/);
  assert.equal((await rpc('boost', { ref: 'p1', user: U(1), kind: 'peek' })).price, $(0.4));
  assert.equal(bal(bank, 1).balance, $(10 - 0.15 - 0.24 - 0.36 - 0.4));
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'boost'").s, $(1.15));
  assert.equal(bank.one("SELECT COUNT(*) AS c FROM tx WHERE kind = 'boost'").c, 4);
  assert.deepEqual(await rpc('boostRefund', { ref: 'p1', user: 1, kind: 'peek' }), { ok: true, refunded: $(0.4) });
  assert.equal(bank.one("SELECT SUM(amount) AS s FROM revenue WHERE kind = 'boost'").s, $(0.75), 'возврат вычитается из дохода');
  assert.equal(bal(bank, 1).balance, $(10 - 0.75));
  assert.equal((await rpc('boostRefund', { ref: 'p1', user: 1, kind: 'peek' })).refunded, 0, 'нечего возвращать — ничего не происходит');
  const s = await rpc('a.summary', { admin: true });
  assert.equal(s.boosts.byKind.undo.count, 3);
  assert.equal(s.boosts.total, $(0.75));
  assert.equal(s.boosts.shareOfRake, null, 'партий с комиссией ещё нет');
  await rejects(rpc('a.settings', { admin: true, patch: { boosts: { tiers: [{ upTo: 5, undo: 1, hint: 1, peek: 1 }] } } }), /Цены бустов неверны/);
  await rpc('a.settings', { admin: true, patch: { boosts: { enabled: false } } });
  assert.equal((await rpc('boostQuote', { ref: 'p3', pot: $(2) })).enabled, false, 'владелец может выключить бусты');
});

test('сохранение денег: при любых операциях сумма на счетах = внесено − выведено − комиссия партий', async () => {
  const { bank, rpc } = makeBank();
  let seed = 7;
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n; };
  const ids = [1, 2, 3, 4];
  for (const id of ids) give(bank, id, 0);
  let game = 0;
  for (let step = 0; step < 300; step++) {
    const id = ids[rnd(4)];
    const op = rnd(7);
    try {
      if (op === 0) { const d = await rpc('deposit', { user: U(id), provider: rnd(2) ? 'cryptobot' : 'xrocket', amount: $(1 + rnd(30)) }); await rpc('mockPay', { extId: `mock_${d.id}` }); await rpc('depositCheck', { user: U(id), id: d.id }); }
      else if (op === 1) await rpc('withdraw', { user: U(id), provider: 'cryptobot', amount: $(2 + rnd(20)) });
      else if (op === 2) { bank.run('UPDATE users SET adult = 1 WHERE id = ?', id); await rpc('hold', { user: U(id), amount: $(0.25 * (1 + rnd(8))), ref: `t${game}` }); }
      else if (op === 3) await rpc('release', { ref: `t${game}`, user: id });
      else if (op === 4) { const h = bank.all('SELECT user FROM holds WHERE ref = ?', `t${game}`).map((x) => x.user); if (h.length >= 2) { await rpc('settle', { ref: `t${game}`, order: h.sort(() => rnd(3) - 1), draw: rnd(5) === 0, players: h.map(U) }); game++; } }
      else if (op === 5) await rpc('mockPay', { fail: ['', 'definitive', 'network'][rnd(3)] });
      else { await rpc('boostQuote', { ref: `t${game}`, pot: $(2) }); await rpc('boost', { user: U(id), ref: `t${game}`, kind: ['undo', 'hint', 'peek'][rnd(3)] }); }
    } catch (e) {
      if (!/Недостаточно|Неверная|Суточный|Сумма|Минимальный|Слишком|Лимит/.test(e.message)) throw e;
    }
    if (step % 25 === 0) {
      const sum = bank.one('SELECT COALESCE(SUM(balance + held), 0) AS s FROM users').s;
      const credited = bank.one("SELECT COALESCE(SUM(amount - fee), 0) AS s FROM deposits WHERE status = 'paid'").s;
      const out = bank.one("SELECT COALESCE(SUM(amount + fee), 0) AS s FROM withdrawals WHERE status IN ('done', 'processing', 'review')").s;
      const rake = bank.one("SELECT COALESCE(SUM(amount), 0) AS s FROM revenue WHERE kind = 'rake'").s;
      const boosts = bank.one('SELECT COALESCE(SUM(price), 0) AS s FROM boosts').s;
      assert.equal(sum, credited - out - rake - boosts, `баланс разошёлся на шаге ${step}`);
    }
  }
  assert.ok(bank.one('SELECT MIN(balance) AS m, MIN(held) AS h FROM users').m >= 0);
});
