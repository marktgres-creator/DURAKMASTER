// Банк: единственный Durable Object с балансами игроков. Все операции с деньгами идут через него и выполняются
// атомарно (одна транзакция SQLite, без await внутри), поэтому баланс не уйдёт в минус и деньги не задвоятся.
import { DEFAULTS, MICRO, BOOST_KINDS, boostPrices, calcFee, dailyBoostCap, fmt, splitPot, validBoosts, validPayouts, validSubscribe, validNotify } from './money.js';
import { sendMessage, appButton } from './tg.js';
import { makeProviders, ProviderError, secretNames } from './pay.js';

class Fail extends Error {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}
const fail = (message, code) => {
  throw new Fail(message, code);
};
const DAY = 86_400_000;
const WEEK = 7 * DAY;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT '', photo TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL, last_seen INTEGER NOT NULL,
    adult INTEGER NOT NULL DEFAULT 0, banned INTEGER NOT NULL DEFAULT 0, balance INTEGER NOT NULL DEFAULT 0 CHECK (balance >= 0), held INTEGER NOT NULL DEFAULT 0 CHECK (held >= 0),
    games INTEGER NOT NULL DEFAULT 0, wins INTEGER NOT NULL DEFAULT 0, losses INTEGER NOT NULL DEFAULT 0, draws INTEGER NOT NULL DEFAULT 0,
    turnover INTEGER NOT NULL DEFAULT 0, won INTEGER NOT NULL DEFAULT 0, best INTEGER NOT NULL DEFAULT 0, deposited INTEGER NOT NULL DEFAULT 0, withdrawn INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS holds (ref TEXT NOT NULL, user INTEGER NOT NULL, amount INTEGER NOT NULL, PRIMARY KEY (ref, user))`,
  `CREATE TABLE IF NOT EXISTS tx (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user INTEGER NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, balance INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS tx_user ON tx (user, id)`,
  `CREATE TABLE IF NOT EXISTS deposits (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user INTEGER NOT NULL, provider TEXT NOT NULL, ext_id TEXT NOT NULL, amount INTEGER NOT NULL, fee INTEGER NOT NULL,
    status TEXT NOT NULL, url TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS withdrawals (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, user INTEGER NOT NULL, provider TEXT NOT NULL, amount INTEGER NOT NULL, fee INTEGER NOT NULL,
    status TEXT NOT NULL, note TEXT NOT NULL DEFAULT '', done INTEGER)`,
  `CREATE TABLE IF NOT EXISTS games (ref TEXT PRIMARY KEY, ts INTEGER NOT NULL, n INTEGER NOT NULL, stake INTEGER NOT NULL, pot INTEGER NOT NULL, rake INTEGER NOT NULL, result TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS revenue (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, kind TEXT NOT NULL, amount INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS quotes (ref TEXT PRIMARY KEY, data TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS boosts (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, ref TEXT NOT NULL, user INTEGER NOT NULL, kind TEXT NOT NULL, price INTEGER NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS boosts_user ON boosts (user, ts)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS topups (id TEXT PRIMARY KEY, ts INTEGER NOT NULL, provider TEXT NOT NULL, ext_id TEXT NOT NULL, amount INTEGER NOT NULL, status TEXT NOT NULL, url TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS plog (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, provider TEXT NOT NULL, op TEXT NOT NULL, ok INTEGER NOT NULL, info TEXT NOT NULL DEFAULT '')`,
];

const merge = (base, patch) => {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) return patch === undefined ? base : patch;
  const out = { ...base };
  for (const [k, v] of Object.entries(patch)) out[k] = k in base && base[k] && typeof base[k] === 'object' && !Array.isArray(base[k]) ? merge(base[k], v) : v;
  return out;
};

export class Bank {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    for (const q of SCHEMA) ctx.storage.sql.exec(q);
    const store = { get: (k) => this.setting(k), set: (k, v) => this.setSetting(k, v) };
    this.pay = makeProviders(env, { store, log: (p, op, ok, info) => this.plog(p, op, ok, info) });
    this.walletCache = null;
  }

  // ---- доступ к базе ----
  all(q, ...b) {
    return this.ctx.storage.sql.exec(q, ...b).toArray();
  }

  one(q, ...b) {
    return this.all(q, ...b)[0];
  }

  run(q, ...b) {
    this.ctx.storage.sql.exec(q, ...b);
  }

  tx(fn) {
    return this.ctx.storage.transactionSync(fn);
  }

  setting(key) {
    const row = this.one('SELECT value FROM settings WHERE key = ?', key);
    return row ? row.value : undefined;
  }

  setSetting(key, value) {
    this.run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
  }

  cfg() {
    let stored = {};
    try {
      stored = JSON.parse(this.setting('cfg') || '{}');
    } catch {
      // повреждённые настройки игнорируем
    }
    return merge(DEFAULTS, stored);
  }

  plog(provider, op, ok, info) {
    this.run('INSERT INTO plog (ts, provider, op, ok, info) VALUES (?, ?, ?, ?, ?)', Date.now(), provider, op, ok ? 1 : 0, String(info || '').slice(0, 300));
    this.run('DELETE FROM plog WHERE id < (SELECT MAX(id) FROM plog) - 200');
  }

  logTx(user, kind, amount, ref = '') {
    const u = this.one('SELECT balance FROM users WHERE id = ?', user);
    this.run('INSERT INTO tx (ts, user, kind, amount, balance, ref) VALUES (?, ?, ?, ?, ?, ?)', Date.now(), user, kind, amount, u.balance, ref);
  }

  income(kind, amount, ref = '') {
    if (amount > 0) this.run('INSERT INTO revenue (ts, kind, amount, ref) VALUES (?, ?, ?, ?)', Date.now(), kind, amount, ref);
  }

  touch(u) {
    const now = Date.now();
    this.run(
      `INSERT INTO users (id, name, photo, created, last_seen) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, photo = excluded.photo, last_seen = excluded.last_seen`,
      u.id, String(u.name || '').slice(0, 64), u.photo || '', now, now,
    );
    return this.one('SELECT * FROM users WHERE id = ?', u.id);
  }

  // ---- вход: JSON-запросы от комнат и от Worker ----
  async fetch(request) {
    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ error: 'bad request' }, { status: 400 });
    }
    try {
      return Response.json(await this.rpc(body));
    } catch (e) {
      if (e instanceof Fail) return Response.json({ error: e.message, code: e.code }, { status: 400 });
      console.error('bank', e?.message);
      return Response.json({ error: 'Внутренняя ошибка' }, { status: 500 });
    }
  }

  async rpc(b) {
    if (b.op.startsWith('a.') && b.admin !== true) fail('Нет доступа', 'forbidden');
    switch (b.op) {
      case 'me': return this.me(b.user);
      case 'adult': return this.adult(b.user);
      case 'hold': return this.hold(b);
      case 'release': return this.release(b);
      case 'settle': return this.settle(b);
      case 'profile': return this.profile(b.id);
      case 'boostQuote': return this.boostQuote(b);
      case 'boost': return this.boost(b);
      case 'boostRefund': return this.boostRefund(b);
      case 'deposit': return this.deposit(b);
      case 'depositCheck': return this.depositCheck(b);
      case 'withdraw': return this.withdraw(b);
      case 'history': return this.history(b.user);
      case 'webhook': return this.webhook(b);
      case 'mockPay': return this.mockPay(b);
      case 'pubCfg': { const c = this.cfg(); return { subscribe: c.subscribe, notify: c.notify }; }
      case 'gate': return this.gate(b.user);
      case 'a.summary': return this.summary();
      case 'a.users': return this.users(b);
      case 'a.user': return this.userDetail(b.id);
      case 'a.withdrawals': return this.withdrawalList(b.status);
      case 'a.withdrawal': return this.withdrawalAction(b);
      case 'a.settings': return this.saveSettings(b.patch);
      case 'a.ban': return this.ban(b);
      case 'a.probe': return this.probe(b.provider);
      case 'a.plog': return { log: this.all('SELECT ts, provider, op, ok, info FROM plog ORDER BY id DESC LIMIT 60') };
      case 'a.credit': return this.manualCredit(b.id);
      case 'a.adjust': return this.adjust(b);
      case 'a.topup': return this.topup(b);
      case 'a.topups': return this.topups();
      case 'a.topupCheck': return this.topupCheck(b.id);
      case 'a.broadcast': return this.broadcast(b);
      case 'a.broadcastStatus': return { job: this.job() };
      case 'a.broadcastCancel': return this.broadcastCancel();
      default: return fail('Неизвестная операция');
    }
  }

  publicCfg(cfg = this.cfg()) {
    return {
      minStake: cfg.minStake, maxStake: cfg.maxStake, payouts: cfg.payouts, maintenance: !!cfg.maintenance,
      deposit: cfg.deposit, withdraw: { min: cfg.withdraw.min, feePct: cfg.withdraw.feePct, feeFixed: cfg.withdraw.feeFixed },
      providers: { cryptobot: !!this.pay.cryptobot && cfg.providers.cryptobot.enabled, xrocket: !!this.pay.xrocket && cfg.providers.xrocket.enabled },
      subscribe: cfg.subscribe,
    };
  }

  // ---- игрок ----
  me(user) {
    const u = this.touch(user);
    return {
      balance: u.balance, held: u.held, adult: !!u.adult, banned: !!u.banned,
      stats: { games: u.games, wins: u.wins, losses: u.losses, draws: u.draws, turnover: u.turnover, best: u.best },
      cfg: this.publicCfg(),
      pending: this.all("SELECT id, provider, amount, fee, url, ts FROM deposits WHERE user = ? AND status = 'pending' ORDER BY ts DESC LIMIT 5", user.id),
    };
  }

  // Вход в общий чат: заблокированным нельзя; заодно отдаём настройки подписки.
  gate(user) {
    const u = this.touch(user);
    return { banned: !!u.banned, subscribe: this.cfg().subscribe };
  }

  adult(user) {
    this.touch(user);
    this.run('UPDATE users SET adult = 1 WHERE id = ?', user.id);
    return { ok: true };
  }

  profile(id) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) return { name: '', photo: '', games: 0, wins: 0, losses: 0, draws: 0, winRate: 0, best: 0, since: Date.now() };
    return {
      name: u.name, photo: u.photo, games: u.games, wins: u.wins, losses: u.losses, draws: u.draws, best: u.best, since: u.created,
      winRate: u.games ? Math.round((u.wins / u.games) * 100) : 0,
    };
  }

  history(user) {
    return {
      tx: this.all('SELECT ts, kind, amount, balance FROM tx WHERE user = ? ORDER BY id DESC LIMIT 40', user.id),
      deposits: this.all('SELECT id, ts, provider, amount, fee, status FROM deposits WHERE user = ? ORDER BY ts DESC LIMIT 10', user.id),
      withdrawals: this.all('SELECT id, ts, provider, amount, fee, status, note FROM withdrawals WHERE user = ? ORDER BY ts DESC LIMIT 10', user.id),
    };
  }

  // ---- ставки ----
  // Под ставку замораживаем деньги игрока: при входе за стол и при согласии на новую партию.
  hold({ user, amount, ref }) {
    const cfg = this.cfg();
    if (cfg.maintenance) fail('Платные столы закрыты на технические работы', 'maintenance');
    if (!Number.isInteger(amount) || amount < cfg.minStake || amount > cfg.maxStake) fail('Неверная ставка', 'stake');
    this.touch(user);
    return this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      if (u.banned) fail('Аккаунт заблокирован', 'banned');
      if (!u.adult) fail('Подтвердите, что вам исполнилось 18 лет: откройте «Кошелёк»', 'adult');
      if (this.one('SELECT 1 AS x FROM holds WHERE ref = ? AND user = ?', ref, user.id)) return { ok: true, already: true };
      if (u.balance < amount) fail(`Недостаточно средств: ставка ${fmt(amount)} $, на балансе ${fmt(u.balance)} $`, 'funds');
      this.run('UPDATE users SET balance = balance - ?, held = held + ? WHERE id = ?', amount, amount, user.id);
      this.run('INSERT INTO holds (ref, user, amount) VALUES (?, ?, ?)', ref, user.id, amount);
      this.logTx(user.id, 'hold', -amount, ref);
      return { ok: true };
    });
  }

  release({ ref, user }) {
    return this.tx(() => {
      const h = this.one('SELECT amount FROM holds WHERE ref = ? AND user = ?', ref, user);
      if (!h) return { ok: true, released: 0 };
      this.run('UPDATE users SET balance = balance + ?, held = held - ? WHERE id = ?', h.amount, h.amount, user);
      this.run('DELETE FROM holds WHERE ref = ? AND user = ?', ref, user);
      this.logTx(user, 'release', h.amount, ref);
      return { ok: true, released: h.amount };
    });
  }

  // Партия закончилась: делим банк по местам (order — от победителя к проигравшему). Повторный вызов с тем же ref ничего не меняет.
  settle({ ref, order, draw = false, players = [] }) {
    const cfg = this.cfg();
    for (const p of players) this.touch(p);
    const done = this.one('SELECT * FROM games WHERE ref = ?', ref);
    if (done) return { ...JSON.parse(done.result), already: true };
    return this.tx(() => {
      const n = order.length;
      const all = this.all('SELECT user, amount FROM holds WHERE ref = ?', ref);
      const holds = all.filter((h) => order.includes(h.user));
      for (const h of all.filter((x) => !order.includes(x.user))) { // заморозка без места в партии: возвращаем
        this.run('UPDATE users SET held = held - ?, balance = balance + ? WHERE id = ?', h.amount, h.amount, h.user);
        this.logTx(h.user, 'release', h.amount, ref);
      }
      const held = Object.fromEntries(holds.map((h) => [h.user, h.amount]));
      const pot = holds.reduce((a, h) => a + h.amount, 0);
      const prize = Object.fromEntries(order.map((id) => [id, 0]));
      let rake = 0;
      if (pot > 0 && draw) {
        for (const id of order) prize[id] = held[id] ?? 0; // ничья: ставки возвращаются целиком
      } else if (pot > 0) {
        const split = splitPot(pot, n, cfg.payouts);
        order.forEach((id, i) => { prize[id] = split.prizes[n - 1 - i]; });
        rake = split.rake;
      }
      for (const h of holds) {
        this.run('UPDATE users SET held = held - ?, balance = balance + ? WHERE id = ?', h.amount, prize[h.user] ?? 0, h.user);
        if (prize[h.user]) this.logTx(h.user, 'prize', prize[h.user], ref);
      }
      this.run('DELETE FROM holds WHERE ref = ?', ref);
      order.forEach((id, i) => {
        const stake = held[id] ?? 0;
        const p = prize[id];
        this.run('UPDATE users SET games = games + 1, wins = wins + ?, losses = losses + ?, draws = draws + ?, turnover = turnover + ?, won = won + ?, best = MAX(best, ?) WHERE id = ?',
          !draw && i === 0 ? 1 : 0, !draw && i === n - 1 ? 1 : 0, draw ? 1 : 0, stake, p, Math.max(0, p - stake), id);
      });
      this.income('rake', rake, ref);
      const result = { pot, rake, payouts: prize };
      this.run('INSERT INTO games (ref, ts, n, stake, pot, rake, result) VALUES (?, ?, ?, ?, ?, ?, ?)', ref, Date.now(), n, n ? Math.round(pot / n) : 0, pot, rake, JSON.stringify(result));
      return result;
    });
  }

  // ---- бусты ----
  // Цены на партию фиксируются один раз при её начале: игрок платит ровно то, что видел на кнопке, даже если владелец потом поменяет прайс.
  boostQuote({ ref, pot }) {
    const row = this.one('SELECT data FROM quotes WHERE ref = ?', ref);
    if (row) return JSON.parse(row.data);
    const cfg = this.cfg().boosts;
    const q = cfg.enabled && pot > 0 ? { enabled: true, ...boostPrices(pot, cfg) } : { enabled: false, tier: -1, prices: { undo: [], hint: [], peek: [] } };
    this.run('INSERT INTO quotes (ref, data) VALUES (?, ?)', ref, JSON.stringify(q));
    return q;
  }

  // Покупка буста: цена зависит от того, который раз за партию его берут; есть суточный предел трат. Деньги списываются с баланса и не возвращаются.
  boost({ ref, user, kind }) {
    if (!BOOST_KINDS.includes(kind)) fail('Неизвестный буст');
    const cfg = this.cfg();
    this.touch(user);
    return this.tx(() => {
      const qrow = this.one('SELECT data FROM quotes WHERE ref = ?', ref);
      const q = qrow ? JSON.parse(qrow.data) : null;
      if (!q?.enabled || !cfg.boosts.enabled) fail('Бусты сейчас недоступны', 'boosts');
      const used = this.one('SELECT COUNT(*) AS c FROM boosts WHERE ref = ? AND user = ? AND kind = ?', ref, user.id, kind).c;
      const price = q.prices[kind][used];
      if (price === undefined) fail('Лимит этого буста в партии исчерпан', 'limit');
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      if (u.banned) fail('Аккаунт заблокирован', 'banned');
      const spent = this.one('SELECT COALESCE(SUM(price), 0) AS s FROM boosts WHERE user = ? AND ts > ?', user.id, Date.now() - DAY).s;
      const cap = dailyBoostCap(q.tier, cfg.boosts);
      if (spent + price > cap) fail(`Суточный лимит трат на бусты ${fmt(cap)} $`, 'daily');
      if (u.balance < price) fail(`Недостаточно средств: буст стоит ${fmt(price)} $, на балансе ${fmt(u.balance)} $`, 'funds');
      this.run('UPDATE users SET balance = balance - ? WHERE id = ?', price, user.id);
      this.run('INSERT INTO boosts (ts, ref, user, kind, price) VALUES (?, ?, ?, ?, ?)', Date.now(), ref, user.id, kind, price);
      this.logTx(user.id, 'boost', -price, ref);
      this.income('boost', price, ref);
      return { price, used: used + 1 };
    });
  }

  // Только если после оплаты эффект не удалось применить: возвращаем последнюю покупку.
  boostRefund({ ref, user, kind }) {
    return this.tx(() => {
      const b = this.one('SELECT id, price FROM boosts WHERE ref = ? AND user = ? AND kind = ? ORDER BY id DESC LIMIT 1', ref, user, kind);
      if (!b) return { ok: true, refunded: 0 };
      this.run('DELETE FROM boosts WHERE id = ?', b.id);
      this.run('UPDATE users SET balance = balance + ? WHERE id = ?', b.price, user);
      this.run('INSERT INTO revenue (ts, kind, amount, ref) VALUES (?, ?, ?, ?)', Date.now(), 'boost', -b.price, ref);
      this.logTx(user, 'boost_refund', b.price, ref);
      return { ok: true, refunded: b.price };
    });
  }

  // ---- пополнение ----
  async deposit({ user, provider, amount }) {
    const cfg = this.cfg();
    const p = this.pay[provider];
    if (!p || !cfg.providers[provider]?.enabled) fail('Этот способ пополнения сейчас недоступен');
    if (!Number.isInteger(amount) || amount < cfg.deposit.min || amount > cfg.deposit.max) fail(`Сумма пополнения от ${fmt(cfg.deposit.min)} до ${fmt(cfg.deposit.max)} $`);
    const u = this.touch(user);
    if (u.banned) fail('Аккаунт заблокирован');
    const id = `d${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
    const fee = calcFee(amount, cfg.deposit);
    if (fee >= amount) fail('Слишком маленькая сумма');
    const inv = await p.createInvoice({ amount, ref: id, description: 'Пополнение баланса Durak Master' });
    this.run('INSERT INTO deposits (id, ts, user, provider, ext_id, amount, fee, status, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, Date.now(), user.id, provider, inv.extId, amount, fee, 'pending', inv.url || '');
    await this.wake(Date.now() + 20_000);
    return { id, url: inv.url, amount, fee, credit: amount - fee };
  }

  // Платёж считаем пришедшим только после того, как сам кошелёк подтвердил статус счёта по API.
  async confirmDeposit(d) {
    const p = this.pay[d.provider];
    if (!p) return d.status;
    const status = await p.invoiceStatus(d.ext_id);
    if (status === 'paid') this.creditDeposit(d.id);
    else if (status === 'expired') this.run("UPDATE deposits SET status = 'expired' WHERE id = ? AND status = 'pending'", d.id);
    return this.one('SELECT status FROM deposits WHERE id = ?', d.id).status;
  }

  creditDeposit(id) {
    return this.tx(() => {
      const d = this.one("SELECT * FROM deposits WHERE id = ? AND status IN ('pending', 'expired')", id);
      if (!d) return false;
      const credit = d.amount - d.fee;
      this.run("UPDATE deposits SET status = 'paid' WHERE id = ?", id);
      this.run('UPDATE users SET balance = balance + ?, deposited = deposited + ? WHERE id = ?', credit, d.amount, d.user);
      this.logTx(d.user, 'deposit', credit, id);
      this.income('deposit_fee', d.fee, id);
      return true;
    });
  }

  async depositCheck({ user, id }) {
    const d = this.one('SELECT * FROM deposits WHERE id = ?', id);
    if (!d || d.user !== user.id) fail('Платёж не найден');
    if (d.status === 'pending') await this.confirmDeposit(d);
    return { status: this.one('SELECT status FROM deposits WHERE id = ?', id).status, balance: this.one('SELECT balance FROM users WHERE id = ?', user.id).balance };
  }

  async webhook({ provider, raw, sig, ts }) {
    const p = this.pay[provider];
    if (!p) return { ok: true };
    const signed = await p.verify(raw, sig, ts).catch(() => false);
    this.plog(provider, 'webhook', signed, signed ? 'подпись верна' : 'подпись не сошлась, статус проверим через API');
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      return { ok: true };
    }
    for (const ref of p.webhookRefs(json)) {
      const t = this.one("SELECT id FROM topups WHERE provider = ? AND status = 'pending' AND (ext_id = ? OR id = ?)", provider, ref, ref);
      if (t) {
        await this.topupCheck(t.id).catch((e) => this.plog(provider, 'topup', false, e.message));
        break;
      }
      const d = this.one("SELECT * FROM deposits WHERE provider = ? AND status = 'pending' AND (ext_id = ? OR id = ?)", provider, ref, ref);
      if (d) {
        try {
          await this.confirmDeposit(d);
        } catch (e) {
          this.plog(provider, 'confirm', false, e.message);
        }
        break;
      }
    }
    return { ok: true };
  }

  // У Durable Object один будильник: ставим его на ближайшее из дел (проверка пополнений, следующая пачка рассылки).
  async wake(at) {
    const cur = await this.ctx.storage.getAlarm?.();
    if (!cur || at < cur) await this.ctx.storage.setAlarm?.(at);
  }

  // Будильник: пока есть неподтверждённые пополнения, раз в минуту спрашиваем кошельки (на случай потерянного webhook);
  // пока идёт рассылка, отправляем её пачками.
  async alarm() {
    const now = Date.now();
    let next = null;
    const later = (t) => { next = next ? Math.min(next, t) : t; };
    const job = this.job();
    if (job?.status === 'running') {
      if (now >= (job.wait || 0) - 50) await this.broadcastStep();
      const j = this.job();
      if (j?.status === 'running') later(Math.max(Date.now() + 1100, j.wait || 0));
    }
    if (now - (this.lastPoll || 0) >= 15_000) {
      this.lastPoll = now;
      this.run("UPDATE deposits SET status = 'expired' WHERE status = 'pending' AND ts < ?", now - 2 * 3600_000);
      for (const d of this.all("SELECT * FROM deposits WHERE status = 'pending' ORDER BY ts LIMIT 20")) {
        try {
          await this.confirmDeposit(d);
        } catch (e) {
          this.plog(d.provider, 'poll', false, e.message);
        }
      }
    }
    if (this.one("SELECT 1 AS x FROM deposits WHERE status = 'pending'")) later(now + 60_000);
    if (next) await this.ctx.storage.setAlarm?.(next);
  }

  manualCredit(id) {
    return { credited: this.creditDeposit(id) };
  }

  // ---- ручная правка баланса игрока владельцем: списать (в том числе весь баланс) или начислить ----
  adjust({ id, amount, dir, note = '', all = false }) {
    if (!['debit', 'credit'].includes(dir)) fail('Неизвестное действие');
    const why = String(note || '').slice(0, 120);
    return this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', id);
      if (!u) fail('Игрок не найден');
      const sum = dir === 'debit' && all ? u.balance : Number(amount);
      if (!Number.isInteger(sum) || sum <= 0) fail(dir === 'debit' && all ? 'Баланс игрока пуст' : 'Укажите сумму больше нуля');
      if (dir === 'debit' && sum > u.balance) fail(`На балансе игрока только ${fmt(u.balance)} $ (ещё ${fmt(u.held)} $ в ставках — их снять нельзя, пока идёт партия)`);
      if (dir === 'credit' && sum > 100_000 * MICRO) fail('Слишком большая сумма');
      this.run('UPDATE users SET balance = balance + ? WHERE id = ?', dir === 'debit' ? -sum : sum, id);
      this.logTx(id, dir === 'debit' ? 'admin_debit' : 'admin_credit', dir === 'debit' ? -sum : sum, why);
      return { ok: true, amount: sum, balance: this.one('SELECT balance FROM users WHERE id = ?', id).balance };
    });
  }

  // ---- касса: владелец пополняет баланс приложения в кошельке (из него идут выплаты игрокам) ----
  async topup({ provider, amount }) {
    const p = this.pay[provider];
    if (!p) fail('Этот кошелёк не подключён');
    if (!Number.isInteger(amount) || amount < 10_000 || amount > 1_000_000 * MICRO) fail('Сумма от 0.01 $');
    const id = `t${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
    const inv = await p.createInvoice({ amount, ref: id, description: 'Пополнение баланса приложения Durak Master' });
    this.run('INSERT INTO topups (id, ts, provider, ext_id, amount, status, url) VALUES (?, ?, ?, ?, ?, ?, ?)', id, Date.now(), provider, inv.extId, amount, 'pending', inv.url || '');
    this.walletCache = null;
    return { id, url: inv.url, amount };
  }

  async topupCheck(id) {
    const t = this.one('SELECT * FROM topups WHERE id = ?', id);
    if (!t) fail('Пополнение не найдено');
    if (t.status === 'pending' && this.pay[t.provider]) {
      const st = await this.pay[t.provider].invoiceStatus(t.ext_id);
      if (st !== 'active') {
        this.run("UPDATE topups SET status = ? WHERE id = ? AND status = 'pending'", st, id);
        this.walletCache = null;
      }
    }
    return { status: this.one('SELECT status FROM topups WHERE id = ?', id).status };
  }

  async topups() {
    // счета старше двух часов истекли у кошелька; свежие неоплаченные проверяем при открытии кассы
    this.run("UPDATE topups SET status = 'expired' WHERE status = 'pending' AND ts < ?", Date.now() - 2 * 3600_000);
    for (const t of this.all("SELECT id FROM topups WHERE status = 'pending' ORDER BY ts DESC LIMIT 5")) await this.topupCheck(t.id).catch(() => {});
    return {
      items: this.all('SELECT id, ts, provider, amount, status, url FROM topups ORDER BY ts DESC LIMIT 20'),
      wallets: await this.walletBalances(),
      liabilities: this.one('SELECT COALESCE(SUM(balance), 0) AS balance, COALESCE(SUM(held), 0) AS held FROM users'),
    };
  }

  // ---- рассылка от бота всем игрокам: пачками по 25 в секунду (лимит Telegram — около 30 сообщений в секунду) ----
  job() {
    try {
      return JSON.parse(this.setting('bcast') || 'null');
    } catch {
      return null;
    }
  }

  saveJob(j) {
    this.setSetting('bcast', JSON.stringify(j));
  }

  async broadcast({ text, button = true, test = false }) {
    const msg = String(text || '').trim();
    if (!msg) fail('Напишите текст рассылки');
    if (msg.length > 3500) fail('Текст длиннее 3500 символов');
    const extra = button ? { reply_markup: appButton(this.env) } : {};
    if (test) {
      const r = await sendMessage(this.env, Number(this.env.ADMIN_ID), msg, extra);
      if (!r.ok) fail(`Telegram не доставил: ${r.description || 'ошибка'}. Напишите боту /start и попробуйте ещё раз`);
      return { ok: true, test: true };
    }
    if (this.job()?.status === 'running') fail('Предыдущая рассылка ещё идёт');
    const total = this.one('SELECT COUNT(*) AS c FROM users WHERE banned = 0').c;
    const job = { id: Date.now(), text: msg, button: !!button, total, sent: 0, failed: 0, cursor: 0, status: 'running', started: Date.now(), wait: 0 };
    this.saveJob(job);
    await this.wake(Date.now() + 200);
    return { job };
  }

  broadcastCancel() {
    const j = this.job();
    if (j?.status === 'running') this.saveJob({ ...j, status: 'cancelled', finished: Date.now() });
    return { job: this.job() };
  }

  async broadcastStep() {
    const j = this.job();
    if (j?.status !== 'running') return;
    const batch = this.all('SELECT id FROM users WHERE id > ? AND banned = 0 ORDER BY id LIMIT 25', j.cursor);
    if (!batch.length) return this.saveJob({ ...j, status: 'done', finished: Date.now() });
    const extra = j.button ? { reply_markup: appButton(this.env) } : {};
    const results = await Promise.all(batch.map((u) => sendMessage(this.env, u.id, j.text, extra)));
    const flood = results.find((r) => r.error_code === 429);
    const cur = this.job();
    if (cur?.status !== 'running' || cur.id !== j.id) return; // пока отправляли, рассылку остановили
    if (flood) { // Telegram попросил подождать: эту пачку повторим целиком (дубли для уже получивших — меньшее зло, чем потерять)
      const okBefore = results.findIndex((r) => r.error_code === 429);
      const done = batch.slice(0, okBefore);
      this.saveJob({ ...cur, sent: cur.sent + done.length, cursor: done.length ? done.at(-1).id : cur.cursor, wait: Date.now() + (flood.parameters?.retry_after || 3) * 1000 });
      return;
    }
    const sent = results.filter((r) => r.ok).length;
    this.saveJob({ ...cur, sent: cur.sent + sent, failed: cur.failed + results.length - sent, cursor: batch.at(-1).id, wait: 0 });
  }

  // ---- вывод ----
  async withdraw({ user, provider, amount }) {
    const cfg = this.cfg();
    const p = this.pay[provider];
    if (!p || !cfg.providers[provider]?.enabled) fail('Этот способ вывода сейчас недоступен');
    if (!Number.isInteger(amount) || amount < cfg.withdraw.min) fail(`Минимальный вывод ${fmt(cfg.withdraw.min)} $`);
    this.touch(user);
    const fee = calcFee(amount, cfg.withdraw);
    const id = `w${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
    const status = this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      if (u.banned) fail('Аккаунт заблокирован', 'banned');
      if (u.balance < amount + fee) fail(`Недостаточно средств: нужно ${fmt(amount + fee)} $ (вывод ${fmt(amount)} $ и комиссия ${fmt(fee)} $)`, 'funds');
      if (cfg.turnoverRatio > 0 && u.turnover < u.deposited * cfg.turnoverRatio) fail(`Сначала сыграйте на сумму пополнений: оборот ${fmt(u.turnover)} из ${fmt(u.deposited * cfg.turnoverRatio)} $`, 'turnover');
      const day = this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE user = ? AND ts > ? AND status != 'failed' AND status != 'rejected'", user.id, Date.now() - DAY).s;
      if (day + amount > cfg.withdraw.dailyLimit) fail(`Суточный лимит вывода ${fmt(cfg.withdraw.dailyLimit)} $`, 'limit');
      const st = amount > cfg.withdraw.autoLimit ? 'review' : 'processing'; // крупные выводы подтверждает владелец
      this.run('UPDATE users SET balance = balance - ? WHERE id = ?', amount + fee, user.id);
      this.run('INSERT INTO withdrawals (id, ts, user, provider, amount, fee, status) VALUES (?, ?, ?, ?, ?, ?, ?)', id, Date.now(), user.id, provider, amount, fee, st);
      this.logTx(user.id, 'withdraw', -(amount + fee), id);
      return st;
    });
    if (status === 'processing') await this.payout(id);
    const w = this.one('SELECT status, note FROM withdrawals WHERE id = ?', id);
    return { id, amount, fee, status: w.status, note: w.note };
  }

  async payout(id) {
    const w = this.one("SELECT * FROM withdrawals WHERE id = ? AND status = 'processing'", id);
    if (!w) return;
    const p = this.pay[w.provider];
    if (!p) return void this.run('UPDATE withdrawals SET note = ? WHERE id = ?', 'кошелёк не подключён', id);
    try {
      await p.transfer({ tgUserId: w.user, amount: w.amount, ref: w.id }); // id вывода служит ключом идемпотентности у кошелька
    } catch (e) {
      if (e instanceof ProviderError && e.definitive) return this.refundWithdrawal(id, e.message);
      return void this.run('UPDATE withdrawals SET note = ? WHERE id = ?', `исход неизвестен, проверьте кошелёк: ${e.message}`.slice(0, 200), id);
    }
    this.tx(() => {
      const cur = this.one("SELECT * FROM withdrawals WHERE id = ? AND status = 'processing'", id);
      if (!cur) return;
      this.run("UPDATE withdrawals SET status = 'done', done = ?, note = '' WHERE id = ?", Date.now(), id);
      this.run('UPDATE users SET withdrawn = withdrawn + ? WHERE id = ?', cur.amount, cur.user);
      this.income('withdraw_fee', cur.fee, id);
    });
  }

  refundWithdrawal(id, note, status = 'failed') {
    this.tx(() => {
      const w = this.one("SELECT * FROM withdrawals WHERE id = ? AND status IN ('processing', 'review')", id);
      if (!w) return;
      this.run('UPDATE withdrawals SET status = ?, note = ? WHERE id = ?', status, String(note).slice(0, 200), id);
      this.run('UPDATE users SET balance = balance + ? WHERE id = ?', w.amount + w.fee, w.user);
      this.logTx(w.user, 'withdraw_refund', w.amount + w.fee, id);
    });
  }

  async withdrawalAction({ id, action }) {
    const w = this.one('SELECT * FROM withdrawals WHERE id = ?', id);
    if (!w) fail('Вывод не найден');
    if (action === 'approve') {
      if (w.status !== 'review') fail('Вывод не ждёт подтверждения');
      this.run("UPDATE withdrawals SET status = 'processing' WHERE id = ?", id);
      await this.payout(id);
    } else if (action === 'retry') {
      if (w.status !== 'processing') fail('Повторять можно только вывод в обработке');
      await this.payout(id);
    } else if (action === 'reject') {
      if (w.status !== 'review') fail('Отклонить можно только вывод на подтверждении');
      this.refundWithdrawal(id, 'отклонено владельцем', 'rejected');
    } else if (action === 'refund') {
      if (w.status !== 'processing') fail('Вернуть можно только вывод в обработке');
      this.refundWithdrawal(id, 'возвращено владельцем');
    } else fail('Неизвестное действие');
    return { status: this.one('SELECT status FROM withdrawals WHERE id = ?', id).status };
  }

  withdrawalList(status) {
    const rows = status
      ? this.all('SELECT w.*, u.name FROM withdrawals w LEFT JOIN users u ON u.id = w.user WHERE w.status = ? ORDER BY w.ts DESC LIMIT 100', status)
      : this.all('SELECT w.*, u.name FROM withdrawals w LEFT JOIN users u ON u.id = w.user ORDER BY w.ts DESC LIMIT 100');
    return { items: rows };
  }

  // ---- админка ----
  async walletBalances() {
    if (this.walletCache && Date.now() - this.walletCache.at < 20_000) return this.walletCache.data;
    const data = {};
    for (const [name, p] of Object.entries(this.pay)) {
      if (!p) { data[name] = { connected: false, seen: secretNames(this.env) }; continue; }
      try {
        data[name] = { connected: true, ok: true, balances: await p.balances(), mode: p.mode || undefined };
      } catch (e) {
        data[name] = { connected: true, ok: false, error: String(e.message).slice(0, 160) };
      }
    }
    this.walletCache = { at: Date.now(), data };
    return data;
  }

  async probe(provider) {
    this.walletCache = null;
    const w = (await this.walletBalances())[provider];
    return w || { connected: false };
  }

  async summary() {
    const cfg = this.cfg();
    const now = Date.now();
    const wallets = await this.walletBalances();
    const walletUsdt = Object.values(wallets).reduce((a, w) => a + (w.balances || []).filter((b) => b.asset === 'USDT').reduce((s, b) => s + Math.round((b.available || 0) * MICRO), 0), 0);
    const liab = this.one('SELECT COALESCE(SUM(balance), 0) AS balance, COALESCE(SUM(held), 0) AS held, COUNT(*) AS users, COALESCE(SUM(adult), 0) AS adults, COALESCE(SUM(banned), 0) AS banned FROM users');
    const revenue = {};
    for (const r of this.all('SELECT kind, COALESCE(SUM(amount), 0) AS total, COALESCE(SUM(CASE WHEN ts > ? THEN amount ELSE 0 END), 0) AS day, COALESCE(SUM(CASE WHEN ts > ? THEN amount ELSE 0 END), 0) AS week FROM revenue GROUP BY kind', now - DAY, now - WEEK)) revenue[r.kind] = r;
    const revTotal = Object.values(revenue).reduce((a, r) => a + r.total, 0);
    const g = this.one('SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN pot > 0 THEN 1 ELSE 0 END), 0) AS paid, COALESCE(SUM(pot), 0) AS turnover, COALESCE(SUM(rake), 0) AS rake FROM games');
    const dep = this.one("SELECT COALESCE(SUM(CASE WHEN status = 'paid' THEN 1 ELSE 0 END), 0) AS count, COALESCE(SUM(CASE WHEN status = 'paid' THEN amount ELSE 0 END), 0) AS sum, COALESCE(SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END), 0) AS pending, COALESCE(SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END), 0) AS pendingSum FROM deposits");
    const wd = this.one("SELECT COALESCE(SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END), 0) AS count, COALESCE(SUM(CASE WHEN status = 'done' THEN amount ELSE 0 END), 0) AS sum, COALESCE(SUM(CASE WHEN status = 'review' THEN 1 ELSE 0 END), 0) AS review, COALESCE(SUM(CASE WHEN status = 'review' THEN amount ELSE 0 END), 0) AS reviewSum, COALESCE(SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END), 0) AS processing FROM withdrawals");
    // расходы кошельков по вашим же оценкам из настроек
    let cost = 0;
    for (const prov of ['cryptobot', 'xrocket']) {
      const c = cfg.providerCost[prov] || {};
      cost += Math.round((this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM deposits WHERE provider = ? AND status = 'paid'", prov).s * (c.depositPct || 0)) / 100);
      cost += (this.one("SELECT COUNT(*) AS c FROM withdrawals WHERE provider = ? AND status = 'done'", prov).c) * (c.withdrawFixed || 0);
    }
    const since = now - 14 * DAY;
    const day = (col) => `strftime('%Y-%m-%d', ${col} / 1000, 'unixepoch')`;
    const series = {};
    const put = (rows, key) => rows.forEach((r) => { (series[r.day] ||= { day: r.day })[key] = r.v; });
    put(this.all(`SELECT ${day('ts')} AS day, SUM(pot) AS v FROM games WHERE ts > ? GROUP BY day`, since), 'turnover');
    put(this.all(`SELECT ${day('ts')} AS day, SUM(amount) AS v FROM revenue WHERE ts > ? GROUP BY day`, since), 'revenue');
    put(this.all(`SELECT ${day('ts')} AS day, SUM(amount) AS v FROM deposits WHERE status = 'paid' AND ts > ? GROUP BY day`, since), 'deposits');
    put(this.all(`SELECT ${day('ts')} AS day, SUM(amount) AS v FROM withdrawals WHERE status = 'done' AND ts > ? GROUP BY day`, since), 'withdrawals');
    put(this.all(`SELECT ${day('created')} AS day, COUNT(*) AS v FROM users WHERE created > ? GROUP BY day`, since), 'newUsers');
    put(this.all(`SELECT ${day('ts')} AS day, COUNT(*) AS v FROM games WHERE ts > ? GROUP BY day`, since), 'games');
    return {
      now, wallets, walletUsdt,
      liabilities: { balance: liab.balance, held: liab.held, total: liab.balance + liab.held },
      coverage: walletUsdt - (liab.balance + liab.held),
      revenue, revenueTotal: revTotal, estimatedCost: cost, netProfit: revTotal - cost,
      users: { total: liab.users, adults: liab.adults, banned: liab.banned, active24h: this.one('SELECT COUNT(*) AS c FROM users WHERE last_seen > ?', now - DAY).c, new24h: this.one('SELECT COUNT(*) AS c FROM users WHERE created > ?', now - DAY).c },
      games: { ...g, free: g.total - g.paid, avgPot: g.paid ? Math.round(g.turnover / g.paid) : 0 },
      deposits: dep, withdrawals: wd,
      boosts: this.boostStats(revenue.rake?.total || 0),
      series: Object.values(series).sort((a, b) => a.day.localeCompare(b.day)),
      top: this.all('SELECT id, name, games, wins, turnover, won, deposited, withdrawn, balance FROM users WHERE games > 0 ORDER BY turnover DESC LIMIT 10'),
      cfg,
    };
  }

  // Бусты: сколько продано и какую долю от комиссии с партий они составляют (по вашему плану — не больше 15–20%).
  boostStats(rake) {
    const byKind = {};
    for (const r of this.all('SELECT kind, COUNT(*) AS count, COALESCE(SUM(price), 0) AS sum FROM boosts GROUP BY kind')) byKind[r.kind] = { count: r.count, sum: r.sum };
    const total = Object.values(byKind).reduce((a, r) => a + r.sum, 0);
    const day = this.one('SELECT COALESCE(SUM(price), 0) AS s FROM boosts WHERE ts > ?', Date.now() - DAY).s;
    return { byKind, total, day, shareOfRake: rake ? Math.round((total / rake) * 1000) / 10 : null };
  }

  users({ q = '', limit = 30 }) {
    const lim = Math.min(Math.max(Number(limit) || 30, 1), 100);
    const term = String(q).trim();
    const rows = term
      ? this.all('SELECT * FROM users WHERE id = ? OR name LIKE ? ORDER BY turnover DESC LIMIT ?', Number(term) || -1, `%${term}%`, lim)
      : this.all('SELECT * FROM users ORDER BY turnover DESC, last_seen DESC LIMIT ?', lim);
    return { items: rows.map((u) => ({ id: u.id, name: u.name, balance: u.balance, held: u.held, games: u.games, wins: u.wins, turnover: u.turnover, net: u.won - u.turnover, deposited: u.deposited, withdrawn: u.withdrawn, banned: !!u.banned, adult: !!u.adult, lastSeen: u.last_seen })) };
  }

  userDetail(id) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) fail('Игрок не найден');
    return {
      user: { ...u, net: u.won - u.turnover },
      tx: this.all('SELECT ts, kind, amount, balance, ref FROM tx WHERE user = ? ORDER BY id DESC LIMIT 40', id),
      deposits: this.all('SELECT id, ts, provider, amount, fee, status FROM deposits WHERE user = ? ORDER BY ts DESC LIMIT 20', id),
      withdrawals: this.all('SELECT id, ts, provider, amount, fee, status, note FROM withdrawals WHERE user = ? ORDER BY ts DESC LIMIT 20', id),
    };
  }

  ban({ id, banned }) {
    this.run('UPDATE users SET banned = ? WHERE id = ?', banned ? 1 : 0, id);
    return { ok: true };
  }

  saveSettings(patch) {
    const cur = this.cfg();
    const next = merge(cur, patch || {});
    const num = (x, lo = 0) => typeof x === 'number' && Number.isFinite(x) && x >= lo;
    if (!validPayouts(next.payouts)) fail('Таблица выплат неверна: суммы не больше 100%, места не убывают к победителю');
    if (!validBoosts(next.boosts)) fail('Цены бустов неверны: границы банка растут, последняя пустая, цены и шаги не отрицательные');
    if (!validSubscribe(next.subscribe)) fail('Каналы для подписки: @username или -100…, не больше 10');
    if (!validNotify(next.notify)) fail('Неверные настройки уведомлений');
    const ok = num(next.minStake, 10_000) && num(next.maxStake, next.minStake) && num(next.turnoverRatio)
      && num(next.deposit.min, 1) && num(next.deposit.max, next.deposit.min) && num(next.deposit.feePct) && next.deposit.feePct < 50 && num(next.deposit.feeFixed)
      && num(next.withdraw.min, 1) && num(next.withdraw.feePct) && next.withdraw.feePct < 50 && num(next.withdraw.feeFixed) && num(next.withdraw.autoLimit) && num(next.withdraw.dailyLimit);
    if (!ok) fail('Некорректные числа в настройках');
    this.setSetting('cfg', JSON.stringify(next));
    return { cfg: next };
  }

  // Только для локальных проверок с PAY_MOCK=1: «оплатить» счёт заглушки.
  mockPay({ extId, fail: mode }) {
    if (this.env.PAY_MOCK !== '1') fail('Недоступно');
    if (mode !== undefined) this.setSetting('mock:fail', mode);
    if (extId) this.setSetting(`mock:${extId}`, 'paid');
    return { ok: true };
  }
}
