// Магазин, косметика, личный набор эмоций, достижения с наградами и топ игроков. Методы подмешиваются в Bank.
import { fail } from './errors.js';
import { MICRO, fmt } from './money.js';
import { PACKS, FREE_PACKS, FREE_EMOTES, DEFAULT_SET, SET_SIZE, KINDS, DEFAULT_EQUIP, ITEMS, ITEM, ACHIEVEMENTS, ACH, DROP_CHANCE, COINS } from './shop.js';

const DAY = 86_400_000;
const MSK = 3 * 3_600_000;

export const SOCIAL_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS inventory (user INTEGER NOT NULL, item TEXT NOT NULL, ts INTEGER NOT NULL, src TEXT NOT NULL DEFAULT 'buy', PRIMARY KEY (user, item))`,
  `CREATE TABLE IF NOT EXISTS user_ach (user INTEGER NOT NULL, id TEXT NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (user, id))`,
];
export const SOCIAL_COLUMNS = [
  ['users', "equip TEXT NOT NULL DEFAULT '{}'"], ['users', "emoset TEXT NOT NULL DEFAULT '[]'"], ['users', "pin TEXT NOT NULL DEFAULT ''"], ['users', 'top_hide INTEGER NOT NULL DEFAULT 0'],
  ['users', 'streak INTEGER NOT NULL DEFAULT 0'], ['users', 'best_streak INTEGER NOT NULL DEFAULT 0'], ['users', 'paid_wins INTEGER NOT NULL DEFAULT 0'],
  ['users', 'transfer_wins INTEGER NOT NULL DEFAULT 0'], ['users', 'four_wins INTEGER NOT NULL DEFAULT 0'], ['users', 'deck52_wins INTEGER NOT NULL DEFAULT 0'],
];

const parse = (s, d) => {
  try {
    return JSON.parse(s) ?? d;
  } catch {
    return d;
  }
};
// Предмет есть у игрока даром: бесплатный, не за достижение и не из дропа.
const freeItem = (it) => it && it.price === 0 && !it.ach && !it.drop;

export const social = {
  socialInit() {
    for (const q of SOCIAL_SCHEMA) this.ctx.storage.sql.exec(q);
    for (const [t, col] of SOCIAL_COLUMNS) {
      try {
        this.ctx.storage.sql.exec(`ALTER TABLE ${t} ADD COLUMN ${col}`);
      } catch {
        // колонка уже есть
      }
    }
  },

  owned(userId) {
    // владельцу и операторам доступно всё из магазина
    if (this.isStaff(userId)) return new Set([...ITEMS.map((i) => i.id), ...Object.keys(PACKS).map((k) => `pack:${k}`), ...PACKS.rare.emotes.map((e) => `emo:${e}`)]);
    return new Set(this.all('SELECT item FROM inventory WHERE user = ?', userId).map((r) => r.item));
  },

  // Какие эмоции игрок может слать: бесплатные паки, купленные паки и отдельные редкие.
  allowedEmotes(userId, inv = this.owned(userId)) {
    const out = new Set(FREE_EMOTES);
    for (const [k, p] of Object.entries(PACKS)) if (inv.has(`pack:${k}`)) p.emotes.forEach((e) => out.add(e));
    for (const it of inv) if (it.startsWith('emo:')) out.add(it.slice(4));
    return out;
  },

  // Что надето: из сохранённого берём только то, что у игрока действительно есть.
  equipOf(u, inv = this.owned(u.id)) {
    const saved = parse(u.equip, {});
    const out = { ...DEFAULT_EQUIP };
    for (const k of KINDS) if (saved[k] && ITEM[saved[k]]?.kind === k && (freeItem(ITEM[saved[k]]) || inv.has(saved[k]))) out[k] = saved[k];
    return out;
  },

  emosetOf(u, allowed = this.allowedEmotes(u.id)) {
    const set = parse(u.emoset, []).filter((e) => allowed.has(e)).slice(0, SET_SIZE);
    return set.length ? set : DEFAULT_SET;
  },

  // Внешний вид игрока для стола: рамка, пин, набор и все доступные эмоции.
  cosmetics(id) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) return { frame: DEFAULT_EQUIP.frame, pin: '', emoset: DEFAULT_SET, allowed: FREE_EMOTES };
    const inv = this.owned(id);
    const allowed = this.allowedEmotes(id, inv);
    return { frame: this.equipOf(u, inv).frame, pin: u.pin && this.one('SELECT 1 AS x FROM user_ach WHERE user = ? AND id = ?', id, u.pin) ? u.pin : '', emoset: this.emosetOf(u, allowed), allowed: [...allowed], muteUntil: u.mute_until || 0 };
  },

  // ---- магазин ----
  shop(user) {
    this.touch(user);
    this.grantStatus(user.id);
    const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
    const inv = this.owned(u.id);
    const allowed = this.allowedEmotes(u.id, inv);
    const got = new Set(this.all('SELECT id FROM user_ach WHERE user = ?', u.id).map((r) => r.id));
    return {
      balance: u.balance, coins: u.coins, status: this.statusInfo(u.id).id,
      items: ITEMS.filter((it) => !it.hidden || inv.has(it.id)).map((it) => ({ ...it, owned: freeItem(it) || inv.has(it.id), achDone: it.ach ? got.has(it.ach) : undefined, achTitle: it.ach ? ACH[it.ach]?.title : undefined })),
      packs: Object.entries(PACKS).filter(([id, p]) => !p.hidden || inv.has(`pack:${id}`)).map(([id, p]) => ({ id, title: p.title, price: p.price, coins: p.coins || null, vip: p.vip || null, emotes: p.emotes, fx: !!p.fx, owned: p.price === 0 || inv.has(`pack:${id}`), have: p.emotes.filter((e) => allowed.has(e)) })),
      equip: this.equipOf(u, inv), emoset: this.emosetOf(u, allowed), allowed: [...allowed], pin: u.pin, topHide: !!u.top_hide,
    };
  },

  buy({ user, item, currency = 'usd' }) {
    const pack = String(item).startsWith('pack:') ? PACKS[String(item).slice(5)] : null;
    const it = pack ? { id: item, price: pack.price, coins: pack.coins, vip: pack.vip, title: pack.title } : ITEM[item];
    if (!it) fail('Такого товара нет');
    if (it.vip) fail('Этот предмет выдаётся за статус');
    if (currency === 'coins') return this.buyCoins(user, it);
    if (!(it.price > 0) || it.ach || it.drop) fail(it.ach ? 'Этот предмет открывается достижением' : it.drop ? 'Этот предмет только выпадает за победы' : it.coins ? 'Этот предмет покупается за фишки' : 'Этот предмет и так бесплатный');
    this.touch(user);
    const r = this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      const why = this.blockReason(u, 'play');
      if (why) fail(why);
      if (!u.adult) fail('Сначала примите пользовательское соглашение', 'terms');
      if (this.one('SELECT 1 AS x FROM inventory WHERE user = ? AND item = ?', user.id, it.id)) fail('Уже куплено');
      if (u.balance < it.price) fail(`Недостаточно средств: стоит ${fmt(it.price)} $, на балансе ${fmt(u.balance)} $`, 'funds');
      this.run('UPDATE users SET balance = balance - ? WHERE id = ?', it.price, user.id);
      this.run("INSERT INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'buy')", user.id, it.id, Date.now());
      this.logTx(user.id, 'shop', -it.price, it.id);
      this.income('shop', it.price, it.id);
      return { ok: true, price: it.price, balance: this.one('SELECT balance FROM users WHERE id = ?', user.id).balance };
    });
    return { ...r, achievements: this.checkAch(user.id) };
  },

  buyCoins(user, it) {
    if (!(it.coins > 0)) fail('Этот предмет не продаётся за фишки');
    this.touch(user);
    const r = this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      if (u.banned) fail('Аккаунт заблокирован');
      if (this.one('SELECT 1 AS x FROM inventory WHERE user = ? AND item = ?', user.id, it.id)) fail('Уже куплено');
      if (u.coins < it.coins) fail(`Не хватает фишек: нужно ${it.coins}, у вас ${u.coins}`, 'coins');
      this.run('UPDATE users SET coins = coins - ? WHERE id = ?', it.coins, user.id);
      this.run("INSERT INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'coins')", user.id, it.id, Date.now());
      return { ok: true, coins: this.one('SELECT coins FROM users WHERE id = ?', user.id).coins, balance: u.balance };
    });
    return { ...r, achievements: this.checkAch(user.id) };
  },

  equip({ user, kind, item }) {
    if (!KINDS.includes(kind)) fail('Неизвестный слот');
    const it = ITEM[item];
    if (!it || it.kind !== kind) fail('Неподходящий предмет');
    const u = this.touch(user);
    if (!freeItem(it) && !this.owned(u.id).has(item)) fail('Сначала получите этот предмет');
    const eq = { ...parse(u.equip, {}), [kind]: item };
    this.run('UPDATE users SET equip = ? WHERE id = ?', JSON.stringify(eq), u.id);
    return { equip: this.equipOf({ ...u, equip: JSON.stringify(eq) }) };
  },

  setEmoset({ user, list }) {
    const u = this.touch(user);
    const allowed = this.allowedEmotes(u.id);
    const set = [...new Set((Array.isArray(list) ? list : []).map(String))].filter((e) => allowed.has(e)).slice(0, SET_SIZE);
    if (!set.length) fail('Выберите хотя бы одну эмоцию');
    this.run('UPDATE users SET emoset = ? WHERE id = ?', JSON.stringify(set), u.id);
    return { emoset: set };
  },

  setPin({ user, id }) {
    const u = this.touch(user);
    if (id && !this.one('SELECT 1 AS x FROM user_ach WHERE user = ? AND id = ?', u.id, id)) fail('Это достижение ещё не получено');
    this.run('UPDATE users SET pin = ? WHERE id = ?', id ? String(id) : '', u.id);
    return { pin: id || '' };
  },

  setTopHide({ user, hide }) {
    const u = this.touch(user);
    this.run('UPDATE users SET top_hide = ? WHERE id = ?', hide ? 1 : 0, u.id);
    return { topHide: !!hide };
  },

  // ---- достижения ----
  metrics(id) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) return null;
    return {
      games: u.games, wins: u.wins, losses: u.losses, draws: u.draws, best_streak: u.best_streak, paid_wins: u.paid_wins,
      best_usd: u.best / MICRO, turnover_usd: u.turnover / MICRO, transfer_wins: u.transfer_wins, four_wins: u.four_wins, deck52_wins: u.deck52_wins,
      days: this.one('SELECT COUNT(*) AS c FROM activity WHERE user = ?', id).c,
      items: this.one("SELECT COUNT(*) AS c FROM inventory WHERE user = ? AND item NOT LIKE 'emo:%'", id).c,
      boosts: this.one('SELECT COUNT(*) AS c FROM boosts WHERE user = ?', id).c,
    };
  },

  // Выдаёт новые достижения и награды за них; возвращает выданные.
  checkAch(id) {
    const m = this.metrics(id);
    if (!m) return [];
    const have = new Set(this.all('SELECT id FROM user_ach WHERE user = ?', id).map((r) => r.id));
    const fresh = ACHIEVEMENTS.filter((a) => !have.has(a.id) && m[a.metric] >= a.goal);
    for (const a of fresh) {
      this.run('INSERT OR IGNORE INTO user_ach (user, id, ts) VALUES (?, ?, ?)', id, a.id, Date.now());
      this.run('UPDATE users SET coins = coins + ? WHERE id = ?', COINS.ach, id);
      if (a.reward) this.run("INSERT OR IGNORE INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'ach')", id, a.reward, Date.now());
    }
    return fresh.map((a) => ({ id: a.id, title: a.title, icon: a.icon, reward: a.reward }));
  },

  achievements(user) {
    const u = this.touch(user);
    const m = this.metrics(u.id);
    const got = Object.fromEntries(this.all('SELECT id, ts FROM user_ach WHERE user = ?', u.id).map((r) => [r.id, r.ts]));
    return {
      pin: u.pin,
      items: ACHIEVEMENTS.map((a) => ({ id: a.id, title: a.title, desc: a.desc, icon: a.icon, goal: a.goal, value: Math.min(Math.floor(m[a.metric] * 100) / 100, a.goal), reward: a.reward, done: !!got[a.id], ts: got[a.id] || null })),
    };
  },

  // Редкая награда за победу: случайная редкая эмоция или радужная рамка, которых у игрока ещё нет.
  rollDrop(id, paid) {
    if (Math.random() >= (paid ? DROP_CHANCE.paid : DROP_CHANCE.free)) return null;
    const inv = this.owned(id);
    const pool = [...PACKS.rare.emotes.map((e) => `emo:${e}`), ...ITEMS.filter((i) => i.drop).map((i) => i.id)].filter((x) => !inv.has(x));
    if (!pool.length) return null;
    const pick = pool[Math.floor(Math.random() * pool.length)];
    this.run("INSERT OR IGNORE INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'drop')", id, pick, Date.now());
    return pick;
  },

  // После партии: серии, особые победы, достижения и дроп. Вызывается внутри транзакции итога.
  afterGameSocial({ order, draw, pot, opts = {} }) {
    const out = {};
    order.forEach((id, i) => {
      const win = !draw && i === 0;
      if (win) {
        this.run(`UPDATE users SET streak = streak + 1, best_streak = MAX(best_streak, streak + 1), paid_wins = paid_wins + ?, transfer_wins = transfer_wins + ?,
          four_wins = four_wins + ?, deck52_wins = deck52_wins + ? WHERE id = ?`, pot > 0 ? 1 : 0, opts.transfer ? 1 : 0, order.length === 4 ? 1 : 0, opts.deckSize === 52 ? 1 : 0, id);
      } else this.run('UPDATE users SET streak = 0 WHERE id = ?', id);
      const ach = this.checkAch(id);
      const drop = win ? this.rollDrop(id, pot > 0) : null;
      const coins = this.gameCoins(id, pot > 0, win);
      if (ach.length || drop || coins) out[id] = { ach, drop, coins };
    });
    this.seasonAfterGame?.({ order, draw, opts });
    return out;
  },

  // ---- топ ----
  top({ kind = 'won', period = 'week', viewer = 0 }) {
    const kinds = ['balance', 'turnover', 'won', 'wins'];
    const periods = { day: DAY, week: 7 * DAY, month: 30 * DAY, all: 0 };
    if (!kinds.includes(kind) || !(period in periods)) fail('Неизвестный рейтинг');
    const key = `${kind}:${kind === 'balance' ? 'all' : period}`;
    this.topCache ||= new Map();
    let hit = this.topCache.get(key);
    if (!hit || Date.now() - hit.at > 60_000) {
      const since = periods[period] ? Date.now() - periods[period] : 0;
      let rows;
      if (kind === 'balance') rows = this.all('SELECT id AS user, balance + held AS v FROM users WHERE banned = 0 AND top_hide = 0 AND staff = 0 AND balance + held > 0 ORDER BY v DESC LIMIT 100');
      else {
        const expr = { turnover: 'SUM(g.stake)', won: 'SUM(g.prize - g.stake)', wins: 'SUM(CASE WHEN g.place = 0 THEN 1 ELSE 0 END)' }[kind];
        rows = this.all(`SELECT g.user, ${expr} AS v FROM game_players g JOIN users u ON u.id = g.user  WHERE g.ts > ? AND u.banned = 0 AND u.top_hide = 0 AND u.staff = 0 ${kind === 'wins' ? '' : 'AND g.stake > 0'} GROUP BY g.user HAVING v > 0 ORDER BY v DESC LIMIT 100`, since);
      }
      const ids = rows.map((r) => r.user);
      const info = ids.length ? Object.fromEntries(this.all(`SELECT id, name, photo, pin, equip FROM users WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids).map((u) => [u.id, u])) : {};
      hit = { at: Date.now(), rows: rows.map((r, i) => ({ rank: i + 1, user: r.user, name: info[r.user]?.name || 'Игрок', photo: info[r.user]?.photo || '', pin: info[r.user]?.pin || '', frame: parse(info[r.user]?.equip, {}).frame || '', v: r.v })) };
      this.topCache.set(key, hit);
    }
    const mine = hit.rows.find((r) => r.user === viewer);
    return { kind, period: kind === 'balance' ? 'all' : period, money: kind !== 'wins', rows: hit.rows.slice(0, 50).map(({ user, ...r }) => ({ ...r, me: user === viewer })), me: mine ? mine.rank : null };
  },
};

export { FREE_PACKS, MSK };
