// Банк: единственный Durable Object с балансами игроков. Все операции с деньгами идут через него и выполняются
// атомарно (одна транзакция SQLite, без await внутри), поэтому баланс не уйдёт в минус и деньги не задвоятся.
import { CENT, DEFAULTS, MICRO, BOOST_KINDS, boostPrices, calcFee, dailyBoostCap, fmt, splitPot, validBoosts, validPayouts, validSubscribe, validNotify } from './money.js';
import { sendMessage, appButton } from './tg.js';
import { backoffice, ROLES } from './backoffice.js';
import { social } from './social.js';
import { growth } from './growth.js';
import { cups } from './cup.js';
import { season } from './season.js';
import { ProviderError, secretNames } from './pay.js';
const ONCHAIN = ['ton', 'toncoin', 'trc20', 'erc20']; // включаются адресом в админке
// Ончейн-вывод: сервер ничего не отправляет и ключей не хранит, заявку выполняет администрация вручную.
const ADDRESS = { ton: /^[EU]Q[A-Za-z0-9_-]{46}$/, trc20: /^T[1-9A-HJ-NP-Za-km-z]{33}$/, erc20: /^0x[0-9a-fA-F]{40}$/ };
import { secretsAdmin, SECRET_SCHEMA } from './secrets.js';

import { Fail, fail } from './errors.js';

// Версия соглашений: поменяете тексты в web/legal — увеличьте её, и игроки примут их заново.
export const TERMS_VERSION = '2026-12-16.2';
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
    this.baseEnv = env;
    this.env = env;
    for (const q of SCHEMA) ctx.storage.sql.exec(q);
    this.boInit();
    this.socialInit();
    this.cupInit();
    this.seasonInit();
    this.growthInit();
    ctx.storage.sql.exec(SECRET_SCHEMA);
    this.applySecrets();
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
    if (request.url === 'https://bank/secrets') return Response.json({ secrets: this.storedSecrets() });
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
      case 'me': return this.me(b.user, b.ip);
      case 'refBind': return this.refBind(b.user, b.code);
      case 'refInfo': return this.refInfo(b.user);
      case 'refClaim': return this.refClaim(b.user);
      case 'daily': return this.dailyClaim(b.user);
      case 'status': return this.statusInfo(b.user.id);
      case 'friends': return this.friends(b.user);
      case 'friendAdd': if (this.cfg().features.friends === false) fail('Эта функция сейчас выключена'); return this.friendAdd(b);
      case 'friendAccept': return this.friendAccept(b);
      case 'friendRemove': return this.friendRemove(b);
      case 'friendInvite': if (this.cfg().features.friends === false) fail('Эта функция сейчас выключена'); return this.friendInvite(b);
      case 'myTickets': return this.myTickets(b.user);
      case 'ticketOpen': return this.ticketOpen(b);
      case 'ticketThread': return this.ticketThread(b);
      case 'ticketSend': return this.ticketSend(b);
      case 'replays': return this.myReplays(b.user);
      case 'replay': return this.replayGet({ ref: String(b.ref || ''), user: b.user });
      case 'cups': return this.cupList(b.user);
      case 'cup': return this.cupView({ id: b.id, user: b.user });
      case 'cupJoin': if (this.cfg().features.cups === false) fail('Эта функция сейчас выключена'); return this.cupJoin(b);
      case 'cupLeave': return this.cupLeave(b);
      case 'cupResult': return this.cupResult(b);
      case 'setLang': this.touch(b.user); this.run('UPDATE users SET lang = ? WHERE id = ?', b.lang === 'en' ? 'en' : 'ru', b.user.id); return { ok: true };
      case 'adult': case 'terms': return this.acceptTerms(b.user);
      case 'termsState': { const u = this.one('SELECT terms_v FROM users WHERE id = ?', b.id); return { accepted: u?.terms_v === TERMS_VERSION, version: TERMS_VERSION }; }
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
      case 'pubCfg': { const c = this.cfg(); return { subscribe: c.subscribe, notify: c.notify, kill: c.kill, features: c.features, badWords: c.chat.badWords }; }
      case 'roles': return this.rolesOf(b.id);
      case 'promo': return this.redeem(b);
      case 'shop': return this.shop(b.user);
      case 'buy': return this.buy(b);
      case 'equip': return this.equip(b);
      case 'emoset': return this.setEmoset(b);
      case 'pin': return this.setPin(b);
      case 'topHide': return this.setTopHide(b);
      case 'achievements': return this.achievements(b.user);
      case 'cosmetics': return this.cosmetics(b.id);
      case 'top': return this.top(b);
      case 'complain': return this.complain(b);
      case 'ticketIn': return this.ticketIn(b);
      case 'cancelGame': return this.cancelGame(b);
      case 'auditTable': this.audit(b.actor, `table.${b.action}`, b.id, null, { ok: !!b.ok }, b.reason); return { ok: true };
      case 'gate': return this.gate(b.user);
      case 'a.secrets': return this.secretList(b);
      case 'a.secretSet': return this.secretSet(b);
      case 'a.summary': return this.summary();
      case 'a.users': return this.users(b);
      case 'a.user': return this.userDetail(b.id);
      case 'a.withdrawals': return this.withdrawalList(b.status);
      case 'a.withdrawal': return this.withdrawalAction(b);
      case 'a.settings': return this.saveSettings(b.patch, b.actor);
      case 'a.ban': return this.ban(b);
      case 'a.probe': return this.probe(b.provider);
      case 'a.plog': return { log: this.all('SELECT ts, provider, op, ok, info FROM plog ORDER BY id DESC LIMIT 60') };
      case 'a.credit': return this.manualCredit(b.id, b.actor);
      case 'a.adjust': return this.adjust(b);
      case 'a.topup': return this.topup(b);
      case 'a.topups': return this.topups();
      case 'a.topupCheck': return this.topupCheck(b.id);
      case 'a.broadcast': return this.broadcast(b);
      case 'a.broadcastStatus': return { job: this.job() };
      case 'a.broadcastCancel': return this.broadcastCancel();
      case 'a.audit': return this.auditList(b);
      case 'a.alerts': return this.alertList(b);
      case 'a.alertResolve': return this.alertResolve(b);
      case 'a.flag': return { added: this.flag(Number(b.id), 'manual', String(b.note || 'отмечен вручную').slice(0, 300), { notify: false }) };
      case 'a.userEdit': return this.userEdit(b);
      case 'a.sanction': return this.sanction(b);
      case 'a.complaints': return this.complaintList(b);
      case 'a.complaintResolve': return this.complaintResolve(b);
      case 'a.tickets': return this.ticketList(b);
      case 'a.ticket': return this.ticketView(b);
      case 'a.ticketReply': return this.ticketReply(b);
      case 'a.ticketClose': return this.ticketClose(b);
      case 'a.promos': return this.promoList();
      case 'a.promoCreate': return this.promoCreate(b);
      case 'a.promoToggle': return this.promoToggle(b);
      case 'a.pnl': return this.pnl(b);
      case 'a.dash': return this.dash();
      case 'a.boostEcon': return this.boostEcon();
      case 'a.games': return this.gamesList(b);
      case 'a.rng': return this.rng();
      case 'a.recon': return this.recon();
      case 'a.kill': return this.kill(b);
      case 'a.counts': return { counts: this.counts() };
      case 'a.badges': return {
        alerts: this.one("SELECT COUNT(*) AS c FROM alerts WHERE status = 'open'").c, review: this.one("SELECT COUNT(*) AS c FROM withdrawals WHERE status IN ('review', 'processing')").c,
        tickets: this.one("SELECT COUNT(*) AS c FROM tickets WHERE status = 'open'").c, complaints: this.one("SELECT COUNT(*) AS c FROM complaints WHERE status = 'open'").c,
        kill: this.cfg().kill,
      };
      case 'a.chart': return this.chart(b);
      case 'a.cups': return this.cupAdminList();
      case 'a.cupCreate': return this.cupCreate(b);
      case 'a.cupCancel': return this.cupCancel(b);
      case 'a.cup': return this.cupView({ id: b.id });
      case 'a.replay': return this.replayGet({ ref: String(b.ref || ''), admin: true });
      case 'a.ticketAssign': return this.ticketAssign(b);
      case 'a.refs': return this.refAdmin();
      case 'a.wipe': return this.wipe(b);
      case 'a.userWipe': return this.userWipe(b);
      case 'a.export': return this.exportData(b);
      case 'a.sendCsv': return this.sendCsv(b);
      case 'a.restore': return this.restore(b);
      default: return fail('Неизвестная операция');
    }
  }

  publicCfg(cfg = this.cfg()) {
    return {
      minStake: cfg.minStake, maxStake: cfg.maxStake, payouts: cfg.payouts, maintenance: !!cfg.maintenance,
      deposit: cfg.deposit, chainOut: cfg.chainOut, withdraw: { min: cfg.withdraw.min, feePct: cfg.withdraw.feePct, feeFixed: cfg.withdraw.feeFixed },
      providers: { cryptobot: !!this.pay.cryptobot && cfg.providers.cryptobot.enabled, xrocket: !!this.pay.xrocket && cfg.providers.xrocket.enabled, ...Object.fromEntries(ONCHAIN.map((k) => [k, !!this.pay[k]])) },
      subscribe: cfg.subscribe, kill: cfg.kill, features: cfg.features, terms: TERMS_VERSION,
    };
  }

  // Роли оператора (владелец проверяется в Worker по ADMIN_ID).
  rolesOf(id) {
    const op = this.cfg().operators.find((o) => String(o.id) === String(id));
    return { roles: op ? op.roles.filter((r) => ROLES.includes(r)) : [], name: op?.name || '' };
  }

  // ---- игрок ----
  // Для карточки профиля: рамка, закреплённое достижение и последние полученные.
  cosmeticsBrief(u) {
    const achs = this.all('SELECT id FROM user_ach WHERE user = ? ORDER BY ts DESC', u.id).map((r) => r.id);
    return { frame: this.equipOf(u).frame, pin: achs.includes(u.pin) ? u.pin : '', achs: achs.slice(0, 12), achCount: achs.length };
  }

  me(user, ip = '') {
    this.touch(user);
    if (user.start?.startsWith('ref_')) this.refBind(user, user.start);
    this.trackVisit(user, ip);
    this.checkAch(user.id);
    this.grantStatus(user.id);
    const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
    if (!u.fcode) this.fcodeOf(u.id);
    const st = this.statusInfo(u.id);
    return {
      coins: u.coins, daily: this.dailyState(u), status: { id: st.id, title: st.title, coinsX: st.coinsX }, refPending: u.ref_pending + u.rb_pending, code: this.fcodeOf(u.id),
      tickets: this.one('SELECT COALESCE(SUM(unread), 0) AS c FROM tickets WHERE user = ?', u.id).c, friendReq: this.one("SELECT COUNT(*) AS c FROM friends WHERE b = ? AND status = 'pending'", u.id).c,
      balance: u.balance, held: u.held, terms: u.terms_v === TERMS_VERSION, termsAny: !!u.adult, banned: !!u.banned, frozen: !!u.frozen, bonus: u.bonus,
      block: this.blockReason(u, 'play'), equip: this.equipOf(u), emoset: this.emosetOf(u), pin: u.pin, topHide: !!u.top_hide,
      stats: { games: u.games, wins: u.wins, losses: u.losses, draws: u.draws, turnover: u.turnover, best: u.best },
      cfg: this.publicCfg(),
      pending: this.all("SELECT id, provider, amount, fee, url, ts FROM deposits WHERE user = ? AND status = 'pending' ORDER BY ts DESC LIMIT 5", user.id),
    };
  }

  // Вход в общий чат: заблокированным нельзя; заодно отдаём настройки подписки.
  gate(user) {
    const u = this.touch(user);
    const c = this.cfg();
    return { banned: !!u.banned || u.ban_until > Date.now(), block: this.blockReason(u, 'chat'), play: this.blockReason(u, 'play'), subscribe: c.subscribe, kill: c.kill, features: c.features, badWords: c.chat.badWords };
  }

  // Игрок принял пользовательское соглашение, лицензию и политику конфиденциальности (в них же — подтверждение 18+).
  acceptTerms(user) {
    this.touch(user);
    this.run('UPDATE users SET adult = 1, terms_v = ?, terms_at = ? WHERE id = ?', TERMS_VERSION, Date.now(), user.id);
    return { ok: true, version: TERMS_VERSION };
  }

  profile(id) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) return { name: '', photo: '', games: 0, wins: 0, losses: 0, draws: 0, winRate: 0, best: 0, since: Date.now() };
    return {
      name: u.name, photo: u.photo, games: u.games, wins: u.wins, losses: u.losses, draws: u.draws, best: u.best, since: u.created,
      winRate: u.games ? Math.round((u.wins / u.games) * 100) : 0, bestStreak: u.best_streak, ...this.cosmeticsBrief(u),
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
    if (!Number.isInteger(amount) || amount < cfg.minStake || amount > cfg.maxStake || amount % CENT !== 0) fail(`Неверная ставка: от ${fmt(cfg.minStake)} до ${fmt(cfg.maxStake)} $, в долларах и центах`, 'stake');
    this.touch(user);
    return this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      const why = this.blockReason(u, 'play');
      if (why) fail(why, 'blocked');
      if (u.max_stake && amount > u.max_stake) fail(`Для вашего аккаунта ставка не больше ${fmt(u.max_stake)} $`, 'limit');
      if (!u.adult) fail('Сначала примите пользовательское соглашение', 'terms');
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
  settle({ ref, order, draw = false, players = [], seed = '', commit = '', deckSize = 0, opts = {}, replay = null }) {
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
      this.refAccrue({ ref, order, held, rake, pot, draw });
      if (replay && this.cfg().features.replays !== false) this.replaySave(ref, replay);
      const rewards = this.afterGameSocial({ order, draw, pot, opts: { ...opts, deckSize: deckSize || opts.deckSize } });
      const result = { pot, rake, payouts: prize, rewards };
      this.run('INSERT INTO games (ref, ts, n, stake, pot, rake, result, seed, commit_hash, deck_size) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', ref, Date.now(), n, n ? Math.round(pot / n) : 0, pot, rake, JSON.stringify(result), String(seed), String(commit), Number(deckSize) || 0);
      this.afterSettle({ ref, order, held, prize, draw, pot });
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
    const feat = this.cfg().features;
    for (const k of BOOST_KINDS) if (feat[k] === false && q.prices[k]) q.prices[k] = []; // выключенный флагом буст на этой партии недоступен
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
      const why = this.blockReason(u, 'boost');
      if (why) fail(why, 'blocked');
      if (cfg.features[kind] === false) fail('Этот буст сейчас выключен', 'boosts');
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
    if (!p || (!ONCHAIN.includes(provider) && !cfg.providers[provider]?.enabled)) fail('Этот способ пополнения сейчас недоступен');
    if (!Number.isInteger(amount) || amount < cfg.deposit.min || amount > cfg.deposit.max) fail(`Сумма пополнения от ${fmt(cfg.deposit.min)} до ${fmt(cfg.deposit.max)} $`);
    const u = this.touch(user);
    const why = this.blockReason(u, 'deposit');
    if (why) fail(why, 'blocked');
    const id = `d${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
    const fee = calcFee(amount, cfg.deposit);
    if (fee >= amount) fail('Слишком маленькая сумма');
    const inv = await p.createInvoice({ amount, ref: id, description: 'Пополнение баланса Durak Master', taken: this.all('SELECT ext_id FROM deposits WHERE provider = ? AND ts > ?', provider, Date.now() - DAY).map((r) => r.ext_id) });
    this.run('INSERT INTO deposits (id, ts, user, provider, ext_id, amount, fee, status, url) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, Date.now(), user.id, provider, inv.extId, amount, fee, 'pending', inv.url || '');
    await this.wake(Date.now() + 20_000);
    return { id, url: inv.url, pay: inv.pay, amount, fee, credit: amount - fee };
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
    try {
      const t = await this.cupTick();
      if (t) later(Math.max(now + 5000, t));
    } catch (e) {
      console.error('cups', e?.message);
    }
    if (next) await this.ctx.storage.setAlarm?.(next);
  }

  manualCredit(id, actor) {
    const d = this.one('SELECT user, amount, status FROM deposits WHERE id = ?', id);
    const credited = this.creditDeposit(id);
    if (d) this.audit(actor, 'deposit.manualCredit', d.user, { id, status: d.status }, { credited }, `${fmt(d.amount)} $`);
    return { credited };
  }

  // ---- ручная правка баланса игрока владельцем: списать (в том числе весь баланс) или начислить ----
  async adjust({ id, amount, dir, note = '', all = false, actor, code }) {
    if (!['debit', 'credit'].includes(dir)) fail('Неизвестное действие');
    const why = String(note || '').trim().slice(0, 120);
    if (!why) fail('Укажите причину: без комментария правка баланса не проводится');
    if (dir === 'credit' && Number(amount) >= this.cfg().sec.confirmOver) await this.needCode(actor, 'a.adjust', code);
    const before = this.one('SELECT balance FROM users WHERE id = ?', id);
    const r = this.tx(() => {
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
    this.audit(actor, `balance.${dir}`, id, { balance: before?.balance }, { balance: r.balance, amount: r.amount }, why);
    return r;
  }

  // Партию отменили (админ закрыл стол): ставки возвращаются целиком, комиссии нет.
  cancelGame({ ref, reason = '', actor }) {
    if (this.one('SELECT 1 AS x FROM games WHERE ref = ?', ref)) return { ok: true, already: true };
    return this.tx(() => {
      const holds = this.all('SELECT user, amount FROM holds WHERE ref = ?', ref);
      for (const h of holds) {
        this.run('UPDATE users SET held = held - ?, balance = balance + ? WHERE id = ?', h.amount, h.amount, h.user);
        this.logTx(h.user, 'release', h.amount, ref);
      }
      this.run('DELETE FROM holds WHERE ref = ?', ref);
      const pot = holds.reduce((a, h) => a + h.amount, 0);
      this.run("INSERT INTO games (ref, ts, n, stake, pot, rake, result, status) VALUES (?, ?, ?, ?, ?, 0, ?, 'cancelled')", ref, Date.now(), holds.length, holds.length ? Math.round(pot / holds.length) : 0, pot, JSON.stringify({ pot, rake: 0, payouts: {}, cancelled: true, reason }));
      this.audit(actor, 'game.cancel', ref, { pot }, { refunded: holds.length }, reason);
      return { ok: true, refunded: pot };
    });
  }

  // ---- касса: владелец пополняет баланс приложения в кошельке (из него идут выплаты игрокам) ----
  async topup({ provider, amount }) {
    const p = this.pay[provider];
    if (!p || ONCHAIN.includes(provider)) fail('Этот кошелёк не подключён');
    if (!Number.isInteger(amount) || amount < 10_000 || amount > 1_000_000 * MICRO) fail('Сумма от 0.01 $');
    const id = `t${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
    const inv = await p.createInvoice({ amount, ref: id, description: 'Пополнение баланса приложения Durak Master' });
    this.run('INSERT INTO topups (id, ts, provider, ext_id, amount, status, url) VALUES (?, ?, ?, ?, ?, ?, ?)', id, Date.now(), provider, inv.extId, amount, 'pending', inv.url || '');
    this.audit(arguments[0].actor, 'topup.create', provider, null, { id, amount });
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
    this.audit(arguments[0].actor, 'broadcast', '', null, { total }, msg.slice(0, 200));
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
  async withdraw({ user, provider, amount, address = '' }) {
    const cfg = this.cfg();
    const p = this.pay[provider];
    const chain = Object.hasOwn(ADDRESS, provider);
    if (!p || (!chain && !cfg.providers[provider]?.enabled)) fail('Этот способ вывода сейчас недоступен');
    const min = chain ? cfg.chainOut[provider].min : cfg.withdraw.min;
    if (!Number.isInteger(amount) || amount < min) fail(`Минимальный вывод ${fmt(min)} $`);
    const to = chain ? String(address).trim() : '';
    if (chain && !ADDRESS[provider].test(to)) fail('Неверный адрес кошелька для этой сети');
    this.touch(user);
    const fee = calcFee(amount, chain ? { feePct: cfg.withdraw.feePct, feeFixed: cfg.chainOut[provider].feeFixed } : cfg.withdraw);
    if (!chain && !(await this.walletCovers(provider, amount))) {
      this.tellOwner(`⚠️ Не хватает средств в кошельке ${provider} для вывода ${fmt(amount)} $ (${user.name}, ${user.id}). Пополните кошелёк.`);
      fail('Сейчас в кошельке сервиса недостаточно средств для этого вывода. Деньги остались на вашем балансе: попробуйте меньшую сумму, другой способ или позже', 'reserve');
    }
    const id = `w${Date.now().toString(36)}${crypto.randomUUID().slice(0, 8)}`;
    const status = this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      const why = this.blockReason(u, 'withdraw');
      if (why) fail(why, 'blocked');
      if (cfg.promoWager > 0 && u.bonus > 0 && u.turnover < u.bonus * cfg.promoWager) fail(`Бонусы по промокодам выводятся после игры: сыграйте ставками ещё на ${fmt(u.bonus * cfg.promoWager - u.turnover)} $`, 'wager');
      if (u.balance < amount + fee) fail(`Недостаточно средств: нужно ${fmt(amount + fee)} $ (вывод ${fmt(amount)} $ и комиссия ${fmt(fee)} $)`, 'funds');
      if (cfg.turnoverRatio > 0 && u.turnover < u.deposited * cfg.turnoverRatio) fail(`Сначала сыграйте на сумму пополнений: оборот ${fmt(u.turnover)} из ${fmt(u.deposited * cfg.turnoverRatio)} $`, 'turnover');
      const day = this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE user = ? AND ts > ? AND status != 'failed' AND status != 'rejected'", user.id, Date.now() - DAY).s;
      if (day + amount > cfg.withdraw.dailyLimit) fail(`Суточный лимит вывода ${fmt(cfg.withdraw.dailyLimit)} $`, 'limit');
      const risk = this.withdrawRisk(u, amount);
      const st = chain || amount > cfg.withdraw.autoLimit || risk ? 'review' : 'processing'; // крупные и подозрительные выводы подтверждает владелец
      this.run('UPDATE users SET balance = balance - ? WHERE id = ?', amount + fee, user.id);
      this.run('INSERT INTO withdrawals (id, ts, user, provider, amount, fee, status, note, address) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, Date.now(), user.id, provider, amount, fee, st, risk ? `проверка: ${risk}`.slice(0, 200) : '', to);
      this.logTx(user.id, 'withdraw', -(amount + fee), id);
      return st;
    });
    if (status === 'processing') await this.payout(id);
    else this.tellOwner(`💸 Вывод на проверке: ${fmt(amount)} $ от ${user.name} (${user.id})${chain ? `\nОтправить вручную, ${provider.toUpperCase()}: ${to}` : ''}. Админка → Выводы`);
    const w = this.one('SELECT status, note FROM withdrawals WHERE id = ?', id);
    return { id, amount, fee, status: w.status, note: w.note };
  }

  // Хватает ли USDT в кошельке с учётом выводов, что уже в пути. Если баланс узнать не удалось, не мешаем:
  // отказ самого кошелька вернёт деньги игроку.
  async walletCovers(provider, amount) {
    let list;
    try {
      list = await this.pay[provider].balances();
    } catch {
      return true;
    }
    const usdt = list.find((b) => String(b.asset).toUpperCase() === 'USDT');
    const busy = this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE provider = ? AND status = 'processing'", provider).s;
    return Math.round((usdt?.available || 0) * 1e6) - busy >= amount;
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

  async withdrawalAction({ id, action, reason = '', txid = '', actor, code }) {
    const w = this.one('SELECT * FROM withdrawals WHERE id = ?', id);
    if (!w) fail('Вывод не найден');
    if (this.cfg().kill.on && ['approve', 'retry'].includes(action)) fail('Включена «пауза всего»: выплаты остановлены');
    const chain = Object.hasOwn(ADDRESS, w.provider);
    if (['approve', 'paid'].includes(action) && w.amount >= this.cfg().sec.confirmOver) await this.needCode(actor, 'a.withdrawal', code);
    this.audit(actor, `withdrawal.${action}`, w.user, { id, status: w.status, amount: w.amount }, null, reason);
    if (action === 'paid') { // разрешено и при «паузе всего»: деньги уже отправлены, это только запись
      const hash = String(txid).trim().slice(0, 120);
      if (!chain) fail('Отмечать вручную можно только ончейн-вывод');
      if (!hash) fail('Укажите хеш транзакции');
      this.tx(() => {
        const cur = this.one("SELECT * FROM withdrawals WHERE id = ? AND status = 'review'", id);
        if (!cur) fail('Вывод не ждёт подтверждения');
        this.run("UPDATE withdrawals SET status = 'done', done = ?, note = ? WHERE id = ?", Date.now(), `tx: ${hash}`, id);
        this.run('UPDATE users SET withdrawn = withdrawn + ? WHERE id = ?', cur.amount, cur.user);
        this.income('withdraw_fee', cur.fee, id);
      });
      await sendMessage(this.env, w.user, `Вывод ${fmt(w.amount)} $ отправлен на ${w.address}\nТранзакция: ${hash}`);
    } else if (action === 'approve') {
      if (chain) fail('Ончейн-вывод отправляется вручную: отправьте и отметьте с хешем транзакции');
      if (w.status !== 'review') fail('Вывод не ждёт подтверждения');
      if (this.pay[w.provider] && !(await this.walletCovers(w.provider, w.amount))) fail('В кошельке не хватает USDT: сначала пополните его');
      this.run("UPDATE withdrawals SET status = 'processing' WHERE id = ?", id);
      await this.payout(id);
    } else if (action === 'retry') {
      if (w.status !== 'processing') fail('Повторять можно только вывод в обработке');
      await this.payout(id);
    } else if (action === 'reject') {
      if (w.status !== 'review') fail('Отклонить можно только вывод на подтверждении');
      this.refundWithdrawal(id, reason ? `отклонено: ${reason}` : 'отклонено владельцем', 'rejected');
      if (reason) await sendMessage(this.env, w.user, `Вывод ${fmt(w.amount)} $ отклонён: ${reason}. Деньги вернулись на баланс.`);
    } else if (action === 'refund') {
      if (w.status !== 'processing') fail('Вернуть можно только вывод в обработке');
      this.refundWithdrawal(id, 'возвращено владельцем');
    } else fail('Неизвестное действие');
    return { status: this.one('SELECT status FROM withdrawals WHERE id = ?', id).status };
  }

  withdrawalList(status) {
    const rows = status
      ? this.all('SELECT w.*, u.name, u.created AS user_created, u.frozen, u.watch FROM withdrawals w LEFT JOIN users u ON u.id = w.user WHERE w.status = ? ORDER BY w.ts DESC LIMIT 100', status)
      : this.all("SELECT w.*, u.name, u.created AS user_created, u.frozen, u.watch FROM withdrawals w LEFT JOIN users u ON u.id = w.user ORDER BY CASE WHEN w.status IN ('review', 'processing') THEN 0 ELSE 1 END, w.ts DESC LIMIT 100");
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
      users: { total: this.one('SELECT COUNT(*) AS c FROM users WHERE staff = 0').c, adults: liab.adults, banned: liab.banned, staff: this.one('SELECT COUNT(*) AS c FROM users WHERE staff = 1').c,
        active24h: this.one('SELECT COUNT(*) AS c FROM users WHERE last_seen > ? AND staff = 0', now - DAY).c, new24h: this.one('SELECT COUNT(*) AS c FROM users WHERE created > ? AND staff = 0', now - DAY).c },
      games: { ...g, free: g.total - g.paid, avgPot: g.paid ? Math.round(g.turnover / g.paid) : 0 },
      deposits: dep, withdrawals: wd,
      boosts: this.boostStats(revenue.rake?.total || 0),
      series: Object.values(series).sort((a, b) => a.day.localeCompare(b.day)),
      top: this.all('SELECT id, name, games, wins, turnover, won, deposited, withdrawn, balance FROM users WHERE games > 0 AND staff = 0 ORDER BY turnover DESC LIMIT 10'),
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

  users({ q = '', limit = 50, filter = 'all' }) {
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const term = String(q).trim();
    const where = {
      all: '1', banned: '(banned = 1 OR ban_until > ?)', frozen: 'frozen = 1', watch: 'watch = 1', flagged: "id IN (SELECT user FROM alerts WHERE status = 'open')", balance: 'balance + held > 0', new: 'created > ?',
    }[filter] || '1';
    const args = filter === 'banned' || filter === 'new' ? [filter === 'new' ? Date.now() - 86_400_000 : Date.now()] : [];
    const rows = term
      ? this.all(`SELECT * FROM users WHERE (id = ? OR name LIKE ?) AND ${where} ORDER BY last_seen DESC LIMIT ?`, Number(term) || -1, `%${term}%`, ...args, lim)
      : this.all(`SELECT * FROM users WHERE ${where} ORDER BY last_seen DESC LIMIT ?`, ...args, lim);
    const flagged = new Set(this.all("SELECT DISTINCT user FROM alerts WHERE status = 'open'").map((r) => r.user));
    return {
      items: rows.map((u) => ({
        id: u.id, name: u.name, staff: !!u.staff, balance: u.balance, held: u.held, games: u.games, wins: u.wins, turnover: u.turnover, net: u.won - u.turnover, deposited: u.deposited, withdrawn: u.withdrawn,
        banned: !!u.banned || u.ban_until > Date.now(), frozen: !!u.frozen, watch: !!u.watch, terms: !!u.adult, lastSeen: u.last_seen, created: u.created, flagged: flagged.has(u.id),
      })),
    };
  }

  userDetail(id) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) fail('Игрок не найден');
    return {
      user: { ...u, net: u.won - u.turnover },
      tx: this.all('SELECT ts, kind, amount, balance, ref FROM tx WHERE user = ? ORDER BY id DESC LIMIT 60', id),
      deposits: this.all('SELECT id, ts, provider, amount, fee, status, paid_amount FROM deposits WHERE user = ? ORDER BY ts DESC LIMIT 20', id),
      withdrawals: this.all('SELECT id, ts, provider, amount, fee, status, note FROM withdrawals WHERE user = ? ORDER BY ts DESC LIMIT 20', id),
      games: this.all('SELECT gp.ref, gp.ts, gp.place, gp.n, gp.stake, gp.prize, g.status FROM game_players gp LEFT JOIN games g ON g.ref = gp.ref WHERE gp.user = ? ORDER BY gp.ts DESC LIMIT 30', id),
      boosts: this.all('SELECT ts, ref, kind, price FROM boosts WHERE user = ? ORDER BY id DESC LIMIT 30', id),
      ips: this.all('SELECT ip, first, last, hits, (SELECT COUNT(DISTINCT user) - 1 FROM ips x WHERE x.ip = i.ip) AS others FROM ips i WHERE user = ? ORDER BY last DESC LIMIT 20', id),
      linked: this.all('SELECT DISTINCT b.user AS id, u.name, b.ip FROM ips a JOIN ips b ON a.ip = b.ip AND b.user != a.user LEFT JOIN users u ON u.id = b.user WHERE a.user = ? LIMIT 20', id),
      alerts: this.all('SELECT * FROM alerts WHERE user = ? ORDER BY id DESC LIMIT 20', id),
      complaints: this.all('SELECT c.*, a.name AS author_name FROM complaints c LEFT JOIN users a ON a.id = c.author WHERE c.user = ? ORDER BY c.id DESC LIMIT 20', id),
      sanctions: this.all('SELECT * FROM sanctions WHERE user = ? ORDER BY id DESC LIMIT 20', id),
      tickets: this.all('SELECT id, status, ts, updated, last FROM tickets WHERE user = ? ORDER BY id DESC LIMIT 10', id),
      audit: this.all("SELECT ts, actor_name, op, before, after, note FROM audit WHERE target = ? ORDER BY id DESC LIMIT 30", String(id)),
      promos: this.all('SELECT code, ts FROM promo_uses WHERE user = ? ORDER BY ts DESC LIMIT 10', id),
    };
  }

  ban({ id, banned, actor, note = '' }) {
    const u = this.one('SELECT banned FROM users WHERE id = ?', id);
    this.run('UPDATE users SET banned = ? WHERE id = ?', banned ? 1 : 0, id);
    this.audit(actor, banned ? 'user.ban' : 'user.unban', id, { banned: u?.banned }, { banned: banned ? 1 : 0 }, note);
    return { ok: true };
  }

  saveSettings(patch, actor) {
    const cur = this.cfg();
    const next = merge(cur, patch || {});
    const num = (x, lo = 0) => typeof x === 'number' && Number.isFinite(x) && x >= lo;
    if (!validPayouts(next.payouts)) fail('Таблица выплат неверна: суммы не больше 100%, места не убывают к победителю');
    if (!validBoosts(next.boosts)) fail('Цены бустов неверны: границы банка растут, последняя пустая, цены и шаги не отрицательные');
    if (!validSubscribe(next.subscribe)) fail('Каналы для подписки: @username или -100…, не больше 10');
    if (!validNotify(next.notify)) fail('Неверные настройки уведомлений');
    const n = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
    if (!Array.isArray(next.operators) || next.operators.length > 20 || !next.operators.every((o) => /^\d{3,15}$/.test(String(o.id)) && Array.isArray(o.roles) && o.roles.every((r) => ROLES.includes(r)))) fail('Операторы: Telegram-id цифрами и роли из списка');
    if (!['ipPerHour', 'accountsPerIp', 'withdrawDay', 'quickOutMinutes', 'winStreak', 'bigPot', 'newAccountHours'].every((k) => n(next.fraud?.[k]))) fail('Пороги антифрода — неотрицательные числа');
    if (!n(next.promoWager) || !n(next.newAccountWithdrawHours) || !n(next.sec?.confirmOver)) fail('Некорректные числа в настройках');
    if (!Array.isArray(next.chat?.badWords) || next.chat.badWords.length > 500 || !Array.isArray(next.replies) || next.replies.length > 30) fail('Слишком длинные списки');
    next.chat.badWords = next.chat.badWords.map((w) => String(w).trim().toLowerCase().slice(0, 40)).filter(Boolean);
    next.replies = next.replies.map((r) => String(r).trim().slice(0, 1000)).filter(Boolean);
    const ok = num(next.minStake, 10_000) && num(next.maxStake, next.minStake) && num(next.turnoverRatio)
      && num(next.deposit.min, 1) && num(next.deposit.max, next.deposit.min) && num(next.deposit.feePct) && next.deposit.feePct < 50 && num(next.deposit.feeFixed)
      && num(next.withdraw.min, 1) && num(next.withdraw.feePct) && next.withdraw.feePct < 50 && num(next.withdraw.feeFixed) && num(next.withdraw.autoLimit) && num(next.withdraw.dailyLimit);
    if (!ok) fail('Некорректные числа в настройках');
    const R = next.referral;
    if (!R || typeof R.enabled !== 'boolean' || !n(R.pct) || R.pct > 50 || !n(R.days) || !n(R.capPerFriend) || !n(R.minClaim) || !n(R.coins)) fail('Рефералка: доля 0–50%, остальные — неотрицательные числа');
    if (!Array.isArray(next.vip?.rakeback) || next.vip.rakeback.length !== 6 || next.vip.rakeback.some((x) => !n(x) || x > 30)) fail('Рейкбек статусов: 6 чисел от 0 до 30%');
    if (!n(next.cups?.noShowMin) || !n(next.replayDays) || next.replayDays > 90) fail('Некорректные числа в настройках');
    this.setSetting('cfg', JSON.stringify(next));
    if ('operators' in (patch || {})) this.syncStaff();
    const changed = Object.keys(next).filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(next[k]));
    if (changed.length) this.audit(actor, 'settings', changed.join(','), Object.fromEntries(changed.map((k) => [k, cur[k]])), Object.fromEntries(changed.map((k) => [k, next[k]])));
    return { cfg: next };
  }

  // Только для локальных проверок с PAY_MOCK=1: «оплатить» счёт заглушки.
  mockPay({ extId, fail: mode }) {
    if (this.env.PAY_MOCK !== '1') fail('Недоступно');
    if (mode !== undefined) this.setSetting('mock:fail', mode);
    if (extId) this.setSetting(`mock:${extId}`, 'paid');
    return { ok: true };
  }

  // Сводка рефералки для админки: кто сколько привёл и сколько выплачено.
  refAdmin() {
    const top = this.all(`SELECT l.referrer AS id, u.name, COUNT(DISTINCT l.referee) AS friends, SUM(l.amount) AS earned FROM referral_log l LEFT JOIN users u ON u.id = l.referrer
      WHERE l.kind = 'ref' GROUP BY l.referrer ORDER BY earned DESC LIMIT 30`);
    const sum = (k) => this.one('SELECT COALESCE(SUM(amount), 0) AS s FROM referral_log WHERE kind = ?', k).s;
    return { top, invited: this.one('SELECT COUNT(*) AS c FROM users WHERE ref_by != 0').c, refAccrued: sum('ref'), rbAccrued: sum('rakeback'),
      paid: -this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM revenue WHERE kind IN ('ref', 'rakeback')").s, pending: this.one('SELECT COALESCE(SUM(ref_pending + rb_pending), 0) AS s FROM users').s };
  }
}

Object.assign(Bank.prototype, backoffice, social, growth, cups, season, secretsAdmin);
