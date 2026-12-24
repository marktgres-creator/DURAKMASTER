// Ключи, которые владелец меняет из админки. Значение из админки перекрывает секрет Cloudflare.
// Лежат в отдельной таблице банка: не уходят в браузер, в резервную копию и в журнал.
import { fail } from './errors.js';
import { WALLETS } from './extwallets.js';
import { makeProviders, findToken } from './pay.js';
import { tgCall } from './tg.js';
import { webhookSecret } from './bot.js';

export const SECRET_FIELDS = {
  BOT_TOKEN: { title: 'Токен Telegram-бота', re: /^\d{5,}:[A-Za-z0-9_-]{30,}$/ },
  CRYPTOBOT_TOKEN: { title: 'CryptoBot: токен Crypto Pay', re: /^\S{10,200}$/, wallet: 'cryptobot' },
  XROCKET_TOKEN: { title: 'xRocket: API-ключ', re: /^\S{10,200}$/, wallet: 'xrocket' },
  XROCKET_WEBHOOK_SECRET: { title: 'xRocket: секрет вебхуков', re: /^\S{6,200}$/ },
  TON_WALLET: { title: 'Ончейн: TON-адрес для приёма USDT', re: /^[EU]Q[A-Za-z0-9_-]{46}$/, wallet: ['ton', 'toncoin'], open: true },
  TRON_WALLET: { title: 'Ончейн: Tron-адрес (USDT TRC20)', re: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, wallet: ['trc20'], open: true },
  ETH_WALLET: { title: 'Ончейн: Ethereum-адрес (USDT ERC20)', re: /^0x[0-9a-fA-F]{40}$/, wallet: ['erc20'], open: true },
  ETHERSCAN_KEY: { title: 'Ончейн: ключ Etherscan (нужен для ERC20)', re: /^\S{10,200}$/ },
  TONCENTER_KEY: { title: 'Ончейн: ключ toncenter (необязательно)', re: /^\S{10,200}$/ },
  APP_URL: { title: 'Адрес мини-приложения', re: /^https:\/\/\S{4,200}$/, open: true },
};

// IGNORE_STORED_SECRETS=1 в панели Cloudflare — аварийный выход, если сохранённый ключ перестал работать.
export function overlay(base, stored) {
  const env = withAddresses(base);
  if (base.IGNORE_STORED_SECRETS === '1') return env;
  const known = Object.entries(stored || {}).filter(([k, v]) => SECRET_FIELDS[k] && v);
  return known.length ? { ...env, ...Object.fromEntries(known) } : env;
}

// Адреса приёма депозитов по умолчанию — кошельки проекта. Значение из Cloudflare или админки их перекрывает.
const ADDRESS_KEY = { TON: 'TON_WALLET', TRC20: 'TRON_WALLET', ERC20: 'ETH_WALLET' };
export const DEFAULT_ADDRESSES = Object.fromEntries(WALLETS.map((w) => [ADDRESS_KEY[w.net], w.address]));
function withAddresses(base) {
  const missing = Object.entries(DEFAULT_ADDRESSES).filter(([k]) => !base[k]);
  return missing.length ? { ...base, ...Object.fromEntries(missing) } : base;
}

// Для Worker и комнат: спрашиваем у банка не чаще раза в 10 секунд.
const cache = new WeakMap();
export async function liveEnv(base) {
  if (!base.BANK) return base;
  const hit = cache.get(base);
  if (hit && Date.now() - hit.at < 10_000) return hit.env;
  let env = hit?.env || overlay(base, null);
  try {
    // путь /secrets доступен только изнутри: внешние запросы в банк идут через Worker, а он такой путь не вызывает
    const res = await base.BANK.get(base.BANK.idFromName('main')).fetch('https://bank/secrets');
    const { secrets } = await res.json();
    if (secrets) env = overlay(base, secrets);
  } catch {
    // банк не ответил — работаем с тем, что было
  }
  cache.set(base, { at: Date.now(), env });
  return env;
}

export const SECRET_SCHEMA = 'CREATE TABLE IF NOT EXISTS secrets (name TEXT PRIMARY KEY, value TEXT NOT NULL, ts INTEGER NOT NULL)';

// Методы банка.
export const secretsAdmin = {
  storedSecrets() {
    return Object.fromEntries(this.all('SELECT name, value FROM secrets').map((r) => [r.name, r.value]));
  },

  applySecrets() {
    this.env = overlay(this.baseEnv, this.storedSecrets());
    const store = { get: (k) => this.setting(k), set: (k, v) => this.setSetting(k, v) };
    this.pay = makeProviders(this.env, { store, log: (p, op, ok, info) => this.plog(p, op, ok, info) });
    this.walletCache = null;
  },

  secretList({ actor }) {
    if (!actor?.roles?.includes('owner')) fail('Только для владельца');
    const stored = this.storedSecrets();
    return {
      ignored: this.baseEnv.IGNORE_STORED_SECRETS === '1',
      items: Object.entries(SECRET_FIELDS).map(([name, f]) => {
        const value = this.env[name] || '';
        return { name, title: f.title, set: !!value, source: stored[name] ? 'admin' : this.baseEnv[name] ? 'cloudflare' : value ? 'default' : '', hint: !value ? '' : f.open ? value : `…${value.slice(-4)}` };
      }),
    };
  },

  // Пустое value — убрать значение из админки и вернуться к секрету Cloudflare.
  async secretSet({ name, value = '', actor, code, origin }) {
    if (!actor?.roles?.includes('owner')) fail('Только для владельца');
    const f = SECRET_FIELDS[name];
    if (!f) fail('Неизвестный параметр');
    const v = String(value).trim();
    if (v && !f.re.test(v)) fail(`${f.title}: неверный формат`);
    if (!v && !this.storedSecrets()[name]) fail('Из админки это значение не задавалось');
    const next = v || this.baseEnv[name] || DEFAULT_ADDRESSES[name] || '';

    for (const w of [].concat(f.wallet || [])) { // чужие незавершённые операции нельзя переносить в другое приложение: выплата могла бы уйти дважды
      if (this.one("SELECT 1 AS x FROM withdrawals WHERE provider = ? AND status = 'processing'", w)) fail('Есть выводы в обработке через этот кошелёк: сначала завершите их');
      const since = Date.now() - 3_600_000;
      if (this.one("SELECT 1 AS x FROM deposits WHERE provider = ? AND status = 'pending' AND ts > ?", w, since)
        || this.one("SELECT 1 AS x FROM topups WHERE provider = ? AND status = 'pending' AND ts > ?", w, since)) {
        fail('Есть неоплаченные счета моложе часа: выключите кошелёк в «Настройках» и подождите, пока они истекут');
      }
    }

    // Проверяем новое значение до сохранения.
    if (name === 'BOT_TOKEN') {
      if (!next) fail('Без токена бота админка не откроется');
      const me = await tgCall({ BOT_TOKEN: next }, 'getMe', {});
      if (!me.ok) fail(`Telegram не принял токен: ${me.description || 'ошибка'}`);
    } else if (typeof f.wallet === 'string' && v) {
      // чистое окружение: иначе findToken мог бы подхватить другой токен
      const probe = makeProviders({ [name]: v, CRYPTOBOT_API: this.env.CRYPTOBOT_API, XROCKET_API: this.env.XROCKET_API, XROCKET_LEGACY_API: this.env.XROCKET_LEGACY_API, XROCKET_MODE: this.env.XROCKET_MODE }, {})[f.wallet];
      try {
        await probe.balances();
      } catch (e) {
        fail(`Кошелёк не принял ключ: ${String(e.message).slice(0, 160)}`);
      }
    }

    // при смене бота код присылает новый бот: заодно проверяется, что он сможет писать владельцу
    await this.needCode(actor, 'a.secretSet', code, name === 'BOT_TOKEN' ? { BOT_TOKEN: next } : this.env);

    if (name === 'BOT_TOKEN') {
      const env = { BOT_TOKEN: next };
      const hook = await tgCall(env, 'setWebhook', { url: `${origin}/bot`, secret_token: await webhookSecret(next), allowed_updates: ['message', 'callback_query'] });
      if (!hook.ok) fail(`Не удалось подключить webhook: ${hook.description || 'ошибка'}`);
      await tgCall(env, 'setMyCommands', { commands: [{ command: 'start', description: 'Открыть игру' }] });
    }

    if (v) this.run('INSERT INTO secrets (name, value, ts) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET value = excluded.value, ts = excluded.ts', name, v, Date.now());
    else this.run('DELETE FROM secrets WHERE name = ?', name);
    this.applySecrets();
    this.audit(actor, v ? 'secret.set' : 'secret.reset', name, null, null);
    if (name !== 'BOT_TOKEN') this.tellOwner(`🔑 Изменено: ${f.title} (${actor.name || ''})`);
    return { ok: true };
  },
};
