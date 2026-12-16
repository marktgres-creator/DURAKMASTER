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

test('xRocket, новый Pay API: Bearer-ключ, суммы строками, счёт, статус, выплата, баланс', async () => {
  let r = { status: 201, body: { id: 'inv1', status: 'active', links: { telegramBotLink: 'https://t.me/xRocket?start=inv_1' } } };
  const { p, calls } = mk({ XROCKET_TOKEN: TOKEN_B }, () => r);
  assert.deepEqual(await p.xrocket.createInvoice({ amount: 3 * MICRO, ref: 'dREF', description: 'x' }), { extId: 'inv1', url: 'https://t.me/xRocket?start=inv_1' });
  const c = calls[0];
  assert.equal(c.url, 'https://pay.api.xrocket.exchange/api/v1/invoices');
  assert.equal(c.method, 'POST');
  assert.equal(c.headers.Authorization, `Bearer ${TOKEN_B}`);
  assert.equal(c.headers['Rocket-Pay-Key'], undefined);
  assert.deepEqual([c.body.priceAmount, c.body.priceCurrency, c.body.numPayments, c.body.clientInvoiceId, c.body.expiresIn], ['3', 'USDT', 1, 'dREF', 3600000]);
  assert.equal(p.xrocket.mode, 'current');

  r = { body: { id: 'inv1', status: 'paid' } };
  assert.equal(await p.xrocket.invoiceStatus('inv1'), 'paid');
  assert.equal(calls.at(-1).url, 'https://pay.api.xrocket.exchange/api/v1/invoice?invoiceId=inv1');
  for (const [st, want] of [['active', 'active'], ['partially_paid', 'active'], ['expired', 'expired'], ['cancelled', 'expired']]) {
    r = { body: { id: 'inv1', status: st } };
    assert.equal(await p.xrocket.invoiceStatus('inv1'), want, st);
  }

  r = { status: 201, body: { payoutId: 'p1', status: 'finished' } };
  await p.xrocket.transfer({ tgUserId: 42, amount: 2_500_000, ref: 'wREF' });
  assert.equal(calls.at(-1).url, 'https://pay.api.xrocket.exchange/api/v1/payouts');
  assert.deepEqual(calls.at(-1).body, { target: '42', targetType: 'telegram_user_id', asset: 'USDT', amount: '2.5', clientPayoutId: 'wREF', description: 'Вывод из Durak Master' });
  r = { status: 201, body: { payoutId: 'p1', status: 'pending' } };
  await assert.rejects(p.xrocket.transfer({ tgUserId: 42, amount: MICRO, ref: 'w2' }), (e) => e.definitive === false, 'в обработке — исход неизвестен');
  r = { status: 201, body: { payoutId: 'p1', status: 'failed' } };
  await assert.rejects(p.xrocket.transfer({ tgUserId: 42, amount: MICRO, ref: 'w3' }), (e) => e.definitive === true);

  r = { body: { balances: [{ asset: 'USDT', balance: '9', available: '7.25', holds: '1.75' }] } };
  assert.deepEqual(await p.xrocket.balances(), [{ asset: 'USDT', available: 7.25, onhold: 1.75 }]);
  assert.equal(calls.at(-1).url, 'https://pay.api.xrocket.exchange/api/v1/balances');
});

test('xRocket: повтор того же вывода не платит дважды — смотрим статус по нашему id', async () => {
  const { p, calls } = mk({ XROCKET_TOKEN: TOKEN_B }, (url) => (url.endsWith('/payouts')
    ? { status: 400, body: { type: '/api/problems/payout_client_id_duplicate', title: 'dup', status: 400, detail: 'The specified client payout ID is already in use' } }
    : { body: { payoutId: 'p1', clientPayoutId: 'wREF', status: 'finished' } }));
  await p.xrocket.transfer({ tgUserId: 42, amount: MICRO, ref: 'wREF' });
  assert.equal(calls.at(-1).url, 'https://pay.api.xrocket.exchange/api/v1/payout?clientPayoutId=wREF');
  assert.equal(calls.filter((c) => c.method === 'POST').length, 1);
});

test('xRocket: отказы с подсказками, нехватка денег у приложения — «точно не ушло»', async () => {
  const bad = mk({ XROCKET_TOKEN: TOKEN_B }, { status: 400, body: { type: '/api/problems/amount_more_than_app_balance', title: 'x', status: 400, detail: 'Amount more than app balance' } });
  await assert.rejects(bad.p.xrocket.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' }), (e) => e.definitive === true && /Касса/.test(e.message));
  const down = mk({ XROCKET_TOKEN: TOKEN_B }, { status: 500, body: { type: '/api/problems/internal_error', detail: 'Internal exception' } });
  await assert.rejects(down.p.xrocket.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' }), (e) => e.definitive === false);
});

test('xRocket: ключ старого приложения (Legacy) — автоматически работаем через старый API', async () => {
  const { p, calls } = mk({ XROCKET_TOKEN: TOKEN_B }, (url) => {
    if (url.startsWith('https://pay.api.xrocket.exchange')) return { status: 401, body: { type: '/api/problems/unauthorized', status: 401, detail: 'Unknown API Key' } };
    if (url.endsWith('/tg-invoices')) return { body: { success: true, data: { id: 77, link: 'https://t.me/xrocket?start=inv_77' } } };
    if (url.includes('/tg-invoices/77')) return { body: { success: true, data: { status: 'paid' } } };
    if (url.endsWith('/app/info')) return { body: { success: true, data: { balances: [{ currency: 'USDT', balance: 5 }] } } };
    return { body: { success: true, data: {} } };
  });
  const inv = await p.xrocket.createInvoice({ amount: 3 * MICRO, ref: 'dREF', description: 'x' });
  assert.deepEqual(inv, { extId: 'L:77', url: 'https://t.me/xrocket?start=inv_77' });
  const legacy = calls.at(-1);
  assert.equal(legacy.url, 'https://pay.xrocket.exchange/tg-invoices');
  assert.equal(legacy.headers['Rocket-Pay-Key'], TOKEN_B);
  assert.deepEqual([legacy.body.amount, legacy.body.currency, legacy.body.payload], [3, 'USDT', 'dREF']);
  assert.equal(p.xrocket.mode, 'legacy');
  const n = calls.length;
  assert.equal(await p.xrocket.invoiceStatus('L:77'), 'paid');
  assert.deepEqual(await p.xrocket.balances(), [{ asset: 'USDT', available: 5, onhold: 0 }]);
  assert.ok(calls.slice(n).every((c) => c.url.startsWith('https://pay.xrocket.exchange')), 'режим запомнен: новый API больше не дёргаем');
  await p.xrocket.transfer({ tgUserId: 42, amount: 2_500_000, ref: 'wREF' });
  assert.deepEqual(calls.at(-1).body, { tgUserId: 42, currency: 'USDT', amount: 2.5, transferId: 'wREF', description: 'Вывод из Durak Master' });
});

test('xRocket: номера счёта из webhook нового и старого формата', () => {
  const p = makeProviders({ XROCKET_TOKEN: TOKEN_B }, {});
  assert.deepEqual(p.xrocket.webhookRefs({ id: 'h1', type: 'invoice', data: { event: 'invoice_status_changed', invoice: { id: 'inv1', clientInvoiceId: 'dREF', status: 'paid' } } }), ['inv1', 'dREF']);
  assert.deepEqual(p.xrocket.webhookRefs({ type: 'invoicePay', data: { id: 77, payload: 'dREF' } }), ['L:77', '77', 'dREF']);
});

test('xRocket: подпись webhook нового API — HMAC «время.тело» секретом вебхуков', async () => {
  const raw = '{"id":"1"}';
  const ts = '1700000000000';
  const sig = createHmac('sha256', 'whsec').update(`${ts}.${raw}`).digest('hex');
  const p = makeProviders({ XROCKET_TOKEN: TOKEN_B, XROCKET_WEBHOOK_SECRET: 'whsec' }, {});
  assert.equal(p.xrocket.token, TOKEN_B, 'секрет вебхуков не принимается за ключ API');
  assert.equal(await p.xrocket.verify(raw, sig, ts), true);
  assert.equal(await p.xrocket.verify(raw + ' ', sig, ts), false);
});

test('CryptoBot: без комментариев — новым приложениям они недоступны', async () => {
  const { p, calls } = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, { body: { ok: true, result: { invoice_id: 1, bot_invoice_url: 'https://t.me/CryptoBot?start=x' } } });
  await p.cryptobot.createInvoice({ amount: MICRO, ref: 'd', description: 'x' });
  assert.equal(calls[0].body.allow_comments, false);
  await p.cryptobot.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' });
  assert.equal('comment' in calls.at(-1).body, false);
  const off = mk({ CRYPTOBOT_TOKEN: TOKEN_A }, { status: 400, body: { ok: false, error: { code: 403, name: 'METHOD_DISABLED' } } });
  await assert.rejects(off.p.cryptobot.transfer({ tgUserId: 1, amount: MICRO, ref: 'w' }), (e) => e.definitive && /включите переводы/.test(e.message));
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
