// Адаптеры кошельков Crypto Pay (CryptoBot) и xRocket Pay. Написаны по публичной документации, без доступа к боевым API
// из среды разработки, поэтому зачисление не верит webhook на слово: пришедшее уведомление только повод спросить
// у кошелька статус счёта (см. Bank.confirmDeposit). Токены читаются из секретов Worker и нигде не логируются.
const enc = new TextEncoder();

export class ProviderError extends Error {
  // definitive: кошелёк ответил отказом, деньги точно не ушли; иначе (сеть, таймаут) исход неизвестен.
  constructor(message, definitive) {
    super(message);
    this.definitive = definitive;
  }
}

// Токен ищем по точному имени, затем по похожим: в панели Cloudflare имя секрета могли задать немного иначе.
// Значения нигде не показываются и не логируются.
export function findToken(env, exact, pattern) {
  for (const name of exact) if (typeof env[name] === 'string' && env[name]) return env[name];
  const key = Object.keys(env).find((k) => pattern.test(k) && typeof env[k] === 'string' && env[k]);
  return key ? env[key] : undefined;
}
const CRYPTOBOT_NAMES = ['CRYPTOBOT_TOKEN', 'CRYPTO_BOT_TOKEN', 'CRYPTOPAY_TOKEN', 'CRYPTO_PAY_TOKEN', 'CRYPTOBOT_API_TOKEN', 'CRYPTO_PAY_API_TOKEN'];
const XROCKET_NAMES = ['XROCKET_TOKEN', 'XROCKET_API_KEY', 'XROCKET_API_TOKEN', 'XROCKET_KEY', 'XROCKET_PAY_TOKEN', 'ROCKET_PAY_KEY', 'ROCKET_TOKEN'];

// Только имена переменных окружения, похожие на ключи, нужны админке для диагностики, когда кошелёк «не подключён».
export const secretNames = (env) => Object.keys(env).filter((k) => /token|key|secret|rocket|crypto/i.test(k) && typeof env[k] === 'string').sort();

const dec = (micros) => String(Number((micros / 1e6).toFixed(6))); // 1500000 -> '1.5'

async function sha256(text) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(text)));
}

// Подпись webhook обоих кошельков: HMAC-SHA256 тела ключом SHA256(токен). Используется для журнала, а не для зачисления.
export async function signatureOk(token, raw, sig) {
  if (!token || !sig) return false;
  const key = await crypto.subtle.importKey('raw', await sha256(token), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(raw)))].map((b) => b.toString(16).padStart(2, '0')).join('');
  return mac === String(sig).toLowerCase();
}

async function request(f, url, init, log, op) {
  let res;
  try {
    res = await f(url, init);
  } catch (e) {
    log?.(op, false, `сеть: ${e.message}`);
    throw new ProviderError(`сеть: ${e.message}`, false);
  }
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // ответ не JSON
  }
  return { res, json, text };
}

function cryptobot(env, f, log) {
  const token = findToken(env, CRYPTOBOT_NAMES, /crypto.*(token|key|secret)/i);
  if (!token) return null;
  const base = (env.CRYPTOBOT_API || 'https://pay.crypt.bot/api').replace(/\/$/, '');
  async function call(method, body, query) {
    const url = `${base}/${method}${query ? `?${new URLSearchParams(query)}` : ''}`;
    const { res, json, text } = await request(f, url, { method: query ? 'GET' : 'POST', headers: { 'Crypto-Pay-API-Token': token, 'content-type': 'application/json' }, body: query ? undefined : JSON.stringify(body) }, log, method);
    if (!json || json.ok !== true) {
      const why = json?.error?.name || json?.error || `HTTP ${res.status} ${text.slice(0, 120)}`;
      log?.(method, false, String(why));
      throw new ProviderError(`CryptoBot ${method}: ${why}`, res.status < 500 && !!json);
    }
    log?.(method, true, '');
    return json.result;
  }
  return {
    id: 'cryptobot',
    enabled: true,
    token,
    async createInvoice({ amount, ref, description }) {
      const r = await call('createInvoice', { currency_type: 'crypto', asset: 'USDT', amount: dec(amount), description, payload: ref, expires_in: 3600 });
      return { extId: String(r.invoice_id), url: r.bot_invoice_url || r.mini_app_invoice_url || r.pay_url };
    },
    async invoiceStatus(extId) {
      const r = await call('getInvoices', null, { invoice_ids: String(extId) });
      const item = (Array.isArray(r) ? r : r?.items || [])[0];
      return item?.status === 'paid' ? 'paid' : item?.status === 'expired' ? 'expired' : 'active';
    },
    async transfer({ tgUserId, amount, ref }) {
      await call('transfer', { user_id: tgUserId, asset: 'USDT', amount: dec(amount), spend_id: ref, comment: 'Вывод из Durak Master', disable_send_notification: false });
    },
    async balances() {
      const r = await call('getBalance', null, {});
      return (Array.isArray(r) ? r : []).map((b) => ({ asset: b.currency_code, available: Number(b.available), onhold: Number(b.onhold || 0) }));
    },
    webhookRefs: (j) => [String(j?.payload?.invoice_id ?? ''), String(j?.payload?.payload ?? '')].filter(Boolean),
  };
}

function xrocket(env, f, log) {
  const token = findToken(env, XROCKET_NAMES, /rocket.*(token|key|secret)/i);
  if (!token) return null;
  const base = (env.XROCKET_API || 'https://pay.xrocket.tg').replace(/\/$/, '');
  async function call(path, body) {
    const { res, json, text } = await request(f, `${base}${path}`, { method: body ? 'POST' : 'GET', headers: { 'Rocket-Pay-Key': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, log, path);
    if (!json || json.success !== true) {
      const why = json?.message || (json?.errors ? JSON.stringify(json.errors) : `HTTP ${res.status} ${text.slice(0, 120)}`);
      log?.(path, false, String(why));
      throw new ProviderError(`xRocket ${path}: ${why}`, res.status < 500 && !!json);
    }
    log?.(path, true, '');
    return json.data;
  }
  return {
    id: 'xrocket',
    enabled: true,
    token,
    async createInvoice({ amount, ref, description }) {
      const d = await call('/tg-invoices', { amount: Number(dec(amount)), numPayments: 1, currency: 'USDT', description, payload: ref, expiredIn: 3600 });
      return { extId: String(d.id), url: d.link };
    },
    async invoiceStatus(extId) {
      const d = await call(`/tg-invoices/${encodeURIComponent(extId)}`);
      const paid = d?.status === 'paid' || Number(d?.paid) > 0 || (Array.isArray(d?.payments) && d.payments.length > 0) || Number(d?.paymentsCount) > 0;
      return paid ? 'paid' : d?.status === 'expired' ? 'expired' : 'active';
    },
    async transfer({ tgUserId, amount, ref }) {
      await call('/app/transfer', { tgUserId: Number(tgUserId), currency: 'USDT', amount: Number(dec(amount)), transferId: ref, description: 'Вывод из Durak Master' });
    },
    async balances() {
      const d = await call('/app/info');
      return (d?.balances || []).map((b) => ({ asset: b.currency, available: Number(b.balance), onhold: 0 }));
    },
    webhookRefs: (j) => [String(j?.data?.id ?? j?.id ?? j?.invoiceId ?? ''), String(j?.data?.payload ?? j?.payload ?? '')].filter(Boolean),
  };
}

// Заглушка для локальных тестов (включается только переменной PAY_MOCK=1, в боевой конфигурации её нет).
function mock(id, store) {
  return {
    id,
    enabled: true,
    token: 'mock',
    async createInvoice({ ref }) {
      return { extId: `mock_${ref}`, url: `https://example.invalid/pay/${ref}` };
    },
    async invoiceStatus(extId) {
      return store.get(`mock:${extId}`) === 'paid' ? 'paid' : 'active';
    },
    async transfer({ ref }) {
      if (store.get('mock:fail') === 'definitive') throw new ProviderError('mock: отказ', true);
      if (store.get('mock:fail') === 'network') throw new ProviderError('mock: сеть', false);
      store.set(`mock:out:${ref}`, 'sent');
    },
    async balances() {
      return [{ asset: 'USDT', available: 1000, onhold: 0 }];
    },
    webhookRefs: (j) => [String(j?.extId ?? ''), String(j?.ref ?? '')].filter(Boolean),
  };
}

export function makeProviders(env, { fetch: f = (...a) => fetch(...a), store, log } = {}) {
  const wrap = (name) => (op, ok, info) => log?.(name, op, ok, info);
  const useMock = env.PAY_MOCK === '1';
  return {
    cryptobot: cryptobot(env, f, wrap('cryptobot')) || (useMock ? mock('cryptobot', store) : null),
    xrocket: xrocket(env, f, wrap('xrocket')) || (useMock ? mock('xrocket', store) : null),
  };
}
