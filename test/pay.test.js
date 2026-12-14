import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { makeProviders, signatureOk, ProviderError } from '../server/src/pay.js';

const TOKEN_A = 'tok-cryptobot-secret';
const TOKEN_B = 'tok-xrocket-secret';
const MICRO = 1_000_000;

// Фальшивый fetch: записывает запросы и отвечает заготовкой.
function fake(reply) {
  const calls = [];
  const f = async (url, init = {}) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    const r = typeof reply === 'function' ? reply(url, init) : reply;
    if (r instanceof Error) throw r;
    return new Response(typeof r.body === 'string' ? r.body : JSON.stringify(r.body), { status: r.status || 200 });
  };
  return { f, calls };
}
const logs = [];
const mk = (env, reply) => {
  const { f, calls } = fake(reply);
  return { p: makeProviders(env, { fetch: f, log: (...a) => logs.push(a) }), calls };
};

test('без токенов кошельки не подключены (заглушка только при PAY_MOCK=1)', () => {
  const none = makeProviders({}, {});
  assert.equal(none.cryptobot, null); assert.equal(none.xrocket, null);
  assert.ok(makeProviders({ PAY_MOCK: '1' }, { store: new Map() }).cryptobot);
});

test('CryptoBot: счёт на USDT с нашим ref в payload, ссылка для оплаты', async () => {
  const { p, calls } = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, { body: { ok: true, result: { invoice_id: 55, bot_invoice_url: 'https://t.me/CryptoBot?start=IVabc' } } });
  const inv = await p.cryptobot.createInvoice({ amount: 10_500_000, ref: 'dREF', description: 'x' });
  assert.deepEqual(inv, { extId: '55', url: 'https://t.me/CryptoBot?start=IVabc' });
  const c = calls[0];
  assert.equal(c.url, 'https://pay.crypt.bot/api/createInvoice');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers['Crypto-Pay-API-Token'], TOKEN_A);
  assert.deepEqual([c.body.asset, c.body.amount, c.body.payload, c.body.currency_type], ['USDT', '10.5', 'dREF', 'crypto']);
});

test('CryptoBot: статус счёта в обоих форматах ответа, выплата с ключом идемпотентности, баланс', async () => {
  let r = { ok: true, result: { items: [{ status: 'paid' }] } };
  const { p, calls } = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, () => ({ body: r }));
  assert.equal(await p.cryptobot.invoiceStatus('55'), 'paid');
  assert.equal(calls[0].url, 'https://pay.crypt.bot/api/getInvoices?invoice_ids=55');
  assert.equal(calls[0].method, 'GET');
  r = { ok: true, result: [{ status: 'active' }] };
  assert.equal(await p.cryptobot.invoiceStatus('55'), 'active');
  r = { ok: true, result: { items: [{ status: 'expired' }] } };
  assert.equal(await p.cryptobot.invoiceStatus('55'), 'expired');
  r = { ok: true, result: {} };
  await p.cryptobot.transfer({ tgUserId: 42, amount: 5 * MICRO, ref: 'wREF' });
  const t = calls.at(-1);
  assert.equal(t.url, 'https://pay.crypt.bot/api/transfer');
  assert.deepEqual([t.body.user_id, t.body.asset, t.body.amount, t.body.spend_id], [42, 'USDT', '5', 'wREF']);
  r = { ok: true, result: [{ currency_code: 'USDT', available: '12.5', onhold: '1' }, { currency_code: 'TON', available: '3' }] };
  assert.deepEqual((await p.cryptobot.balances())[0], { asset: 'USDT', available: 12.5, onhold: 1 });
});

test('CryptoBot: отказ кошелька — «точно не ушло», сбой сети — «исход неизвестен»', async () => {
  const a = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, { status: 400, body: { ok: false, error: { code: 400, name: 'USER_NOT_FOUND' } } });
  await assert.rejects(a.p.cryptobot.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' }), (e) => e instanceof ProviderError && e.definitive === true && /USER_NOT_FOUND/.test(e.message));
  const b = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, new Error('timeout'));
  await assert.rejects(b.p.cryptobot.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' }), (e) => e instanceof ProviderError && e.definitive === false);
  const c = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, { status: 502, body: 'Bad gateway' });
  await assert.rejects(c.p.cryptobot.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' }), (e) => e.definitive === false, 'ответ не JSON от шлюза — исход неизвестен');
});

test('xRocket: счёт, статус, выплата, баланс', async () => {
  let r = { success: true, data: { id: 'inv1', link: 'https://t.me/xrocket?start=inv_1' } };
  const { p, calls } = mk({ XROCKET_TOKEN: TOKEN_B }, () => ({ body: r }));
  assert.deepEqual(await p.xrocket.createInvoice({ amount: 3 * MICRO, ref: 'dREF', description: 'x' }), { extId: 'inv1', url: 'https://t.me/xrocket?start=inv_1' });
  const c = calls[0];
  assert.equal(c.url, 'https://pay.xrocket.tg/tg-invoices');
  assert.equal(c.headers['Rocket-Pay-Key'], TOKEN_B);
  assert.deepEqual([c.body.amount, c.body.currency, c.body.numPayments, c.body.payload], [3, 'USDT', 1, 'dREF']);
  r = { success: true, data: { status: 'inactive', paid: 3 } };
  assert.equal(await p.xrocket.invoiceStatus('inv1'), 'paid');
  assert.equal(calls.at(-1).url, 'https://pay.xrocket.tg/tg-invoices/inv1');
  r = { success: true, data: { status: 'active', paid: 0 } };
  assert.equal(await p.xrocket.invoiceStatus('inv1'), 'active');
  r = { success: true, data: {} };
  await p.xrocket.transfer({ tgUserId: 42, amount: 2_500_000, ref: 'wREF' });
  assert.equal(calls.at(-1).url, 'https://pay.xrocket.tg/app/transfer');
  assert.deepEqual(calls.at(-1).body, { tgUserId: 42, currency: 'USDT', amount: 2.5, transferId: 'wREF', description: 'Вывод из Durak Master' });
  r = { success: true, data: { balances: [{ currency: 'USDT', balance: 7.25 }] } };
  assert.deepEqual(await p.xrocket.balances(), [{ asset: 'USDT', available: 7.25, onhold: 0 }]);
  const bad = mk({ XROCKET_TOKEN: TOKEN_B }, { status: 400, body: { success: false, message: 'Insufficient funds' } });
  await assert.rejects(bad.p.xrocket.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' }), (e) => e.definitive === true);
});

test('подпись webhook: HMAC-SHA256 тела ключом SHA256(токен)', async () => {
  const raw = JSON.stringify({ update_type: 'invoice_paid', payload: { invoice_id: 1 } });
  const good = createHmac('sha256', createHash('sha256').update(TOKEN_A).digest()).update(raw).digest('hex');
  assert.equal(await signatureOk(TOKEN_A, raw, good), true);
  assert.equal(await signatureOk(TOKEN_A, raw, good.toUpperCase()), true);
  assert.equal(await signatureOk(TOKEN_A, raw + ' ', good), false);
  assert.equal(await signatureOk(TOKEN_B, raw, good), false);
  assert.equal(await signatureOk(TOKEN_A, raw, ''), false);
});

test('токены не попадают в журнал вызовов', async () => {
  logs.length = 0;
  const a = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, { status: 401, body: { ok: false, error: { name: 'UNAUTHORIZED' } } });
  await a.p.cryptobot.balances().catch(() => {});
  const b = mk({ XROCKET_TOKEN: TOKEN_B }, new Error('boom'));
  await b.p.xrocket.balances().catch(() => {});
  assert.ok(logs.length >= 2);
  assert.ok(!JSON.stringify(logs).includes('tok-'), 'в журнале нет ни одного токена');
});

test('токен находится и под другим именем секрета, но чужие переменные не подхватываются', async () => {
  const env = { BOT_TOKEN: 'telegram-token', CRYPTOBOT_API: 'https://example.test', XROCKET_API_KEY: TOKEN_B, CRYPTO_PAY_TOKEN: TOKEN_A, ADMIN_ID: '1' };
  const p = makeProviders(env, { fetch: async () => new Response('{"ok":true,"result":[]}') });
  assert.equal(p.cryptobot.token, TOKEN_A, 'CRYPTO_PAY_TOKEN подходит под CryptoBot');
  assert.equal(p.xrocket.token, TOKEN_B, 'XROCKET_API_KEY подходит под xRocket');
  const lone = makeProviders({ BOT_TOKEN: 'telegram-token', CRYPTOBOT_API: 'https://x' }, {});
  assert.equal(lone.cryptobot, null, 'токен Telegram-бота и адрес API не принимаются за токен кошелька');
  assert.equal(lone.xrocket, null);
  const exactWins = makeProviders({ CRYPTOBOT_TOKEN: 'exact', CRYPTO_PAY_TOKEN: 'alias' }, {});
  assert.equal(exactWins.cryptobot.token, 'exact', 'точное имя важнее похожих');
  const { secretNames } = await import('../server/src/pay.js');
  assert.deepEqual(secretNames(env), ['BOT_TOKEN', 'CRYPTOBOT_API', 'CRYPTO_PAY_TOKEN', 'XROCKET_API_KEY'].sort());
});
