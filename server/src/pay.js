import { chainProviders } from './chains.js';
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

async function hmacHex(keyBytes, text) {
  const key = await crypto.subtle.importKey('raw', keyBytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return [...new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(text)))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Понятные подсказки к частым отказам кошельков: попадают в журнал, админку и заметку к выводу.
const CRYPTOBOT_HINTS = {
  METHOD_DISABLED: 'метод выключен в настройках приложения Crypto Pay: включите переводы (Transfers) в @CryptoBot → Crypto Pay → ваше приложение',
  INSUFFICIENT_FUNDS: 'на балансе приложения CryptoBot не хватает USDT: пополните его в админке, раздел «Касса»',
  USER_NOT_FOUND: 'получатель ещё не запускал @CryptoBot',
  COMMENTS_NOT_ALLOWED: 'комментарии недоступны новому приложению',
};
const XROCKET_HINTS = {
  amount_more_than_app_balance: 'на балансе приложения xRocket не хватает средств: пополните его в админке, раздел «Касса»',
  payout_user_not_found: 'получатель ещё не запускал @xRocket',
  payout_user_blocked: 'получатель заблокирован в xRocket',
  operation_disabled: 'переводы выключены в настройках приложения xRocket',
  amount_less_than_minimum: 'сумма меньше минимальной у xRocket',
  unauthorized: 'ключ API не подходит: выпустите токен в @xRocket → Pay API → приложение → Settings → API Token',
};

function cryptobot(env, f, log) {
  const token = findToken(env, CRYPTOBOT_NAMES, /crypto(?!.*webhook).*(token|key|secret)/i);
  if (!token) return null;
  const base = (env.CRYPTOBOT_API || 'https://pay.crypt.bot/api').replace(/\/$/, '');
  async function call(method, body, query) {
    const url = `${base}/${method}${query ? `?${new URLSearchParams(query)}` : ''}`;
    const { res, json, text } = await request(f, url, { method: query ? 'GET' : 'POST', headers: { 'Crypto-Pay-API-Token': token, 'content-type': 'application/json' }, body: query ? undefined : JSON.stringify(body) }, log, method);
    if (!json || json.ok !== true) {
      const name = json?.error?.name || (typeof json?.error === 'string' ? json.error : '');
      const why = name ? `${name}${CRYPTOBOT_HINTS[name] ? ` (${CRYPTOBOT_HINTS[name]})` : ''}` : `HTTP ${res.status} ${text.slice(0, 120)}`;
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
    // Комментарии к счетам и переводам новым приложениям Crypto Pay недоступны, поэтому их не используем вовсе.
    async createInvoice({ amount, ref, description }) {
      const r = await call('createInvoice', { currency_type: 'crypto', asset: 'USDT', amount: dec(amount), description, payload: ref, expires_in: 3600, allow_comments: false, allow_anonymous: true });
      return { extId: String(r.invoice_id), url: r.bot_invoice_url || r.mini_app_invoice_url || r.pay_url };
    },
    async invoiceInfo(extId) {
      const r = await call('getInvoices', null, { invoice_ids: String(extId) });
      const item = (Array.isArray(r) ? r : r?.items || [])[0];
      const status = item?.status === 'paid' ? 'paid' : item?.status === 'expired' ? 'expired' : 'active';
      const got = item?.paid_amount ?? item?.amount;
      return { status, amount: status === 'paid' && got != null && (item?.paid_asset || item?.asset || 'USDT') === 'USDT' ? Math.round(Number(got) * 1e6) : null };
    },
    async invoiceStatus(extId) {
      return (await this.invoiceInfo(extId)).status;
    },
    async transfer({ tgUserId, amount, ref }) {
      await call('transfer', { user_id: tgUserId, asset: 'USDT', amount: dec(amount), spend_id: ref, disable_send_notification: false });
    },
    async balances() {
      const r = await call('getBalance', null, {});
      return (Array.isArray(r) ? r : []).map((b) => ({ asset: b.currency_code, available: Number(b.available), onhold: Number(b.onhold || 0) }));
    },
    verify: (raw, sig) => signatureOk(token, raw, sig),
    webhookRefs: (j) => [String(j?.payload?.invoice_id ?? ''), String(j?.payload?.payload ?? '')].filter(Boolean),
  };
}

// xRocket перевёл Pay API на новый адрес (pay.api.xrocket.exchange, ключ в Authorization: Bearer, суммы строками).
// Старый API (Legacy, заголовок Rocket-Pay-Key) ещё работает для старых приложений, поэтому: сначала новый,
// а если ключ ему не подходит (401) — старый; что сработало, запоминаем. XROCKET_MODE=current|legacy задаёт режим явно.
function xrocket(env, f, log) {
  const token = findToken(env, XROCKET_NAMES, /rocket(?!.*webhook).*(token|key|secret)/i);
  if (!token) return null;
  const currentBase = (env.XROCKET_API || 'https://pay.api.xrocket.exchange').replace(/\/$/, '');
  const legacyBase = (env.XROCKET_LEGACY_API || 'https://pay.xrocket.exchange').replace(/\/$/, '');
  let mode = ['current', 'legacy'].includes(env.XROCKET_MODE) ? env.XROCKET_MODE : null;

  async function current(method, path, { query, body } = {}) {
    const url = `${currentBase}${path}${query ? `?${new URLSearchParams(query)}` : ''}`;
    const { res, json, text } = await request(f, url, { method, headers: { Authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, log, path);
    if (res.status < 200 || res.status >= 300) {
      const kind = String(json?.type || '').split('/').pop();
      const hint = XROCKET_HINTS[kind] || (res.status === 401 ? XROCKET_HINTS.unauthorized : '');
      const why = `${json?.detail || json?.title || `HTTP ${res.status} ${text.slice(0, 120)}`}${hint ? ` (${hint})` : ''}`;
      log?.(path, false, why);
      const e = new ProviderError(`xRocket ${path}: ${why}`, res.status < 500 && res.status !== 429 && !!json);
      e.status = res.status;
      e.kind = kind;
      throw e;
    }
    log?.(path, true, '');
    return json;
  }

  async function legacy(path, body) {
    const { res, json, text } = await request(f, `${legacyBase}${path}`, { method: body ? 'POST' : 'GET', headers: { 'Rocket-Pay-Key': token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }, log, `legacy ${path}`);
    if (!json || json.success !== true) {
      const why = json?.message || (json?.errors ? JSON.stringify(json.errors) : `HTTP ${res.status} ${text.slice(0, 120)}`);
      log?.(`legacy ${path}`, false, String(why));
      const e = new ProviderError(`xRocket (старый API) ${path}: ${why}`, res.status < 500 && !!json);
      e.status = res.status;
      throw e;
    }
    log?.(`legacy ${path}`, true, '');
    return json.data;
  }

  // Новый API, а при отказе ключа — старый. Деньги при 401 точно не двигались, поэтому повтор безопасен.
  async function either(onCurrent, onLegacy) {
    if (mode === 'legacy') return onLegacy();
    try {
      const r = await onCurrent();
      mode = 'current';
      return r;
    } catch (e) {
      if (mode || e.status !== 401) throw e;
      const r = await onLegacy();
      mode = 'legacy';
      return r;
    }
  }

  // Счета старого API помечаем префиксом L:, чтобы статус спрашивать там же, где счёт создан.
  const legacyInfo = async (id) => {
    const d = await legacy(`/tg-invoices/${encodeURIComponent(id)}`);
    const paid = d?.status === 'paid' || Number(d?.paid) > 0 || (Array.isArray(d?.payments) && d.payments.length > 0) || Number(d?.paymentsCount) > 0;
    return { status: paid ? 'paid' : d?.status === 'expired' ? 'expired' : 'active', amount: paid && d?.amount != null ? Math.round(Number(d.amount) * 1e6) : null };
  };

  return {
    id: 'xrocket',
    enabled: true,
    token,
    get mode() { return mode; },
    async createInvoice({ amount, ref, description }) {
      return either(async () => {
        const d = await current('POST', '/api/v1/invoices', { body: { priceAmount: dec(amount), priceCurrency: 'USDT', payCurrencies: ['USDT'], numPayments: 1, clientInvoiceId: ref, description, expiresIn: 3600_000, callback: { payload: { ref } } } });
        return { extId: String(d.id), url: d.links?.telegramBotLink || d.links?.telegramMiniAppLink || d.links?.webLink };
      }, async () => {
        const d = await legacy('/tg-invoices', { amount: Number(dec(amount)), numPayments: 1, currency: 'USDT', description, payload: ref, expiredIn: 3600 });
        return { extId: `L:${d.id}`, url: d.link };
      });
    },
    async invoiceInfo(extId) {
      const id = String(extId);
      if (id.startsWith('L:')) return legacyInfo(id.slice(2));
      try {
        const d = await current('GET', '/api/v1/invoice', { query: { invoiceId: id } });
        const status = d?.status === 'paid' ? 'paid' : ['expired', 'cancelled'].includes(d?.status) ? 'expired' : 'active';
        return { status, amount: status === 'paid' && d?.priceAmount != null ? Math.round(Number(d.priceAmount) * 1e6) : null };
      } catch (e) {
        if (e.status === 401 || e.status === 404) return legacyInfo(id); // счёт мог быть создан старым API
        throw e;
      }
    },
    async invoiceStatus(extId) {
      return (await this.invoiceInfo(extId)).status;
    },
    async transfer({ tgUserId, amount, ref }) {
      return either(async () => {
        let d;
        try {
          d = await current('POST', '/api/v1/payouts', { body: { target: String(tgUserId), targetType: 'telegram_user_id', asset: 'USDT', amount: dec(amount), clientPayoutId: ref, description: 'Вывод из Durak Master' } });
        } catch (e) {
          // повтор того же вывода: кошелёк его уже принял — смотрим, чем закончился
          if (e.kind !== 'payout_client_id_duplicate') throw e;
          d = await current('GET', '/api/v1/payout', { query: { clientPayoutId: ref } });
        }
        if (d?.status === 'finished') return;
        if (d?.status === 'failed') throw new ProviderError('xRocket: кошелёк отклонил выплату', true);
        throw new ProviderError('xRocket: выплата ещё в обработке у кошелька, нажмите «Повторить» чуть позже', false);
      }, async () => {
        await legacy('/app/transfer', { tgUserId: Number(tgUserId), currency: 'USDT', amount: Number(dec(amount)), transferId: ref, description: 'Вывод из Durak Master' });
      });
    },
    async balances() {
      return either(async () => {
        const d = await current('GET', '/api/v1/balances');
        return (d?.balances || []).map((b) => ({ asset: b.asset, available: Number(b.available ?? b.balance ?? 0), onhold: Number(b.holds || 0) }));
      }, async () => {
        const d = await legacy('/app/info');
        return (d?.balances || []).map((b) => ({ asset: b.currency, available: Number(b.balance), onhold: 0 }));
      });
    },
    // Новый API подписывает webhook секретом вебхуков (не ключом API): HMAC-SHA256 от «время.тело». Старый — как CryptoBot.
    async verify(raw, sig, ts) {
      const secret = env.XROCKET_WEBHOOK_SECRET;
      if (ts && secret) return !!sig && (await hmacHex(enc.encode(secret), `${ts}.${raw}`)) === String(sig).toLowerCase();
      return signatureOk(token, raw, sig);
    },
    webhookRefs: (j) => {
      const inv = j?.data?.invoice;
      if (inv) return [String(inv.id ?? ''), String(inv.clientInvoiceId ?? ''), String(inv.callback?.payload?.ref ?? '')].filter(Boolean);
      const legacyId = String(j?.data?.id ?? j?.id ?? j?.invoiceId ?? '');
      return [legacyId && `L:${legacyId}`, legacyId, String(j?.data?.payload ?? j?.payload ?? '')].filter(Boolean);
    },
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
    async invoiceInfo(extId) {
      return { status: await this.invoiceStatus(extId), amount: null };
    },
    async transfer({ ref }) {
      if (store.get('mock:fail') === 'definitive') throw new ProviderError('mock: отказ', true);
      if (store.get('mock:fail') === 'network') throw new ProviderError('mock: сеть', false);
      store.set(`mock:out:${ref}`, 'sent');
    },
    async balances() {
      return [{ asset: 'USDT', available: 1000, onhold: 0 }];
    },
    verify: async () => false,
    webhookRefs: (j) => [String(j?.extId ?? ''), String(j?.ref ?? '')].filter(Boolean),
  };
}

export function makeProviders(env, { fetch: f = (...a) => fetch(...a), store, log } = {}) {
  const wrap = (name) => (op, ok, info) => log?.(name, op, ok, info);
  const useMock = env.PAY_MOCK === '1';
  return {
    cryptobot: cryptobot(env, f, wrap('cryptobot')) || (useMock ? mock('cryptobot', store) : null),
    ...chainProviders(env, f || ((...a) => fetch(...a)), log || (() => {}), ProviderError),
    xrocket: xrocket(env, f, wrap('xrocket')) || (useMock ? mock('xrocket', store) : null),
  };
}
