// Рост и удержание: администрация отдельно от игроков, рефералка, фишки и ежедневный бонус, статусы, друзья,
// обращения в поддержку из приложения, повторы партий и графики для админки. Методы подмешиваются в Bank.
import { fail } from './errors.js';
import { MICRO, fmt } from './money.js';
import { sendMessage, appButton } from './tg.js';
import { COINS, STATUSES, statusOf, ITEMS, PACKS } from './shop.js';
import { newGame, apply, timeout, forfeit } from './engine.js';
import { fairDeck } from './fair.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MSK = 3 * HOUR;
const dayOf = (ts) => new Date(ts + MSK).toISOString().slice(0, 10);
const clip = (s, n) => String(s ?? '').slice(0, n);

export const GROWTH_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS referral_log (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, referrer INTEGER NOT NULL, referee INTEGER NOT NULL, ref TEXT NOT NULL DEFAULT '', amount INTEGER NOT NULL, kind TEXT NOT NULL DEFAULT 'ref')`,
  `CREATE INDEX IF NOT EXISTS reflog_referrer ON referral_log (referrer, ts)`,
  `CREATE TABLE IF NOT EXISTS friends (a INTEGER NOT NULL, b INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'pending', ts INTEGER NOT NULL, PRIMARY KEY (a, b))`,
  `CREATE INDEX IF NOT EXISTS friends_b ON friends (b)`,
  `CREATE TABLE IF NOT EXISTS replays (ref TEXT PRIMARY KEY, ts INTEGER NOT NULL, data TEXT NOT NULL)`,
];
export const GROWTH_COLUMNS = [
  ['users', 'coins INTEGER NOT NULL DEFAULT 0'], ['users', 'ref_by INTEGER NOT NULL DEFAULT 0'], ['users', 'ref_pending INTEGER NOT NULL DEFAULT 0'],
  ['users', 'ref_earned INTEGER NOT NULL DEFAULT 0'], ['users', 'rb_pending INTEGER NOT NULL DEFAULT 0'], ['users', "fcode TEXT NOT NULL DEFAULT ''"],
  ['users', "lang TEXT NOT NULL DEFAULT 'ru'"], ['users', 'mute_until INTEGER NOT NULL DEFAULT 0'], ['users', 'staff INTEGER NOT NULL DEFAULT 0'],
  ['users', "daily_day TEXT NOT NULL DEFAULT ''"], ['users', 'daily_streak INTEGER NOT NULL DEFAULT 0'], ['users', "coins_day TEXT NOT NULL DEFAULT ''"],
  ['users', 'coins_today INTEGER NOT NULL DEFAULT 0'], ['users', 'vip INTEGER NOT NULL DEFAULT 0'],
  ['tickets', "subject TEXT NOT NULL DEFAULT ''"], ['tickets', "category TEXT NOT NULL DEFAULT 'other'"], ['tickets', "src TEXT NOT NULL DEFAULT 'bot'"],
  ['tickets', 'assignee INTEGER NOT NULL DEFAULT 0'], ['tickets', "assignee_name TEXT NOT NULL DEFAULT ''"], ['tickets', 'unread INTEGER NOT NULL DEFAULT 0'],
];
export const TICKET_CATS = ['payments', 'game', 'account', 'bug', 'other'];
const FCODE = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export const growth = {
  growthInit() {
    for (const q of GROWTH_SCHEMA) this.ctx.storage.sql.exec(q);
    for (const [t, col] of GROWTH_COLUMNS) {
      try {
        this.ctx.storage.sql.exec(`ALTER TABLE ${t} ADD COLUMN ${col}`);
      } catch {
        // колонка уже есть
      }
    }
    this.syncStaff();
  },

  // ---- администрация — отдельная группа: не попадает в топ, статистику и антифрод ----
  staffIds() {
    const ids = new Set(this.cfg().operators.map((o) => Number(o.id)));
    if (this.env.ADMIN_ID) ids.add(Number(this.env.ADMIN_ID));
    return ids;
  },

  syncStaff() {
    const ids = [...this.staffIds()].filter(Number.isFinite);
    this.run('UPDATE users SET staff = 0 WHERE staff = 1');
    if (ids.length) this.run(`UPDATE users SET staff = 1 WHERE id IN (${ids.map(() => '?').join(',')})`, ...ids);
  },

  isStaff(id) {
    return this.staffIds().has(Number(id));
  },

  // ---- фишки ----
  // За партию: немного фишек, с суточным пределом, чтобы их не фармили партиями друг с другом.
  gameCoins(id, paid, win) {
    const u = this.one('SELECT coins_day, coins_today, games, ref_by FROM users WHERE id = ?', id);
    if (!u) return 0;
    const today = dayOf(Date.now());
    const used = u.coins_day === today ? u.coins_today : 0;
    const x = statusOf(this.turnover30(id)).coinsX;
    const want = Math.round(((paid ? COINS.paidGame : COINS.game) + (win ? COINS.win : 0)) * x);
    const give = Math.max(0, Math.min(want, Math.round(COINS.dayCap * x) - used));
    this.run('UPDATE users SET coins = coins + ?, coins_day = ?, coins_today = ? WHERE id = ?', give, today, used + give, id);
    // приглашённый сыграл первую партию: фишки обоим
    if (u.games === 1 && u.ref_by) {
      const c = this.cfg().referral.coins;
      if (c > 0) this.run('UPDATE users SET coins = coins + ? WHERE id IN (?, ?)', c, id, u.ref_by);
    }
    return give;
  },

  // Ежедневный бонус: серия дней подряд (по Москве) даёт больше фишек; пропуск сбрасывает серию.
  dailyState(u) {
    const today = dayOf(Date.now());
    const yesterday = dayOf(Date.now() - DAY);
    const claimed = u.daily_day === today;
    const streak = claimed ? u.daily_streak : u.daily_day === yesterday ? u.daily_streak : 0;
    const next = COINS.daily[Math.min(streak, COINS.daily.length - 1)];
    return { claimed, streak, next: Math.round(next * statusOf(this.turnover30(u.id)).coinsX), table: COINS.daily };
  },

  dailyClaim(user) {
    const u = this.touch(user);
    const st = this.dailyState(u);
    if (st.claimed) fail('Бонус за сегодня уже получен — приходите завтра');
    this.run('UPDATE users SET coins = coins + ?, daily_day = ?, daily_streak = ? WHERE id = ?', st.next, dayOf(Date.now()), st.streak + 1, u.id);
    return { coins: this.one('SELECT coins FROM users WHERE id = ?', u.id).coins, got: st.next, streak: st.streak + 1 };
  },

  // ---- статусы ----
  turnover30(id) {
    return this.one('SELECT COALESCE(SUM(stake), 0) AS s FROM game_players WHERE user = ? AND ts > ?', id, Date.now() - 30 * DAY).s;
  },

  statusInfo(id) {
    const t = this.turnover30(id);
    const s = statusOf(t);
    const next = STATUSES[s.id + 1] || null;
    const rb = this.cfg().vip.rakeback[s.id] || 0;
    return { id: s.id, title: s.title, turnover30: t, coinsX: s.coinsX, rakeback: rb, next: next ? { id: next.id, title: next.title, need: next.from - t } : null, list: STATUSES.map((x) => ({ ...x, rakeback: this.cfg().vip.rakeback[x.id] || 0 })) };
  },

  // Предметы статуса выдаются навсегда, когда игрок впервые до него дорос.
  grantStatus(id) {
    const s = statusOf(this.turnover30(id));
    const u = this.one('SELECT vip FROM users WHERE id = ?', id);
    if (!u || s.id <= u.vip) return;
    this.run('UPDATE users SET vip = ? WHERE id = ?', s.id, id);
    const now = Date.now();
    for (const it of ITEMS.filter((i) => i.vip && i.vip <= s.id)) this.run("INSERT OR IGNORE INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'vip')", id, it.id, now);
    for (const [k, p] of Object.entries(PACKS)) if (p.vip && p.vip <= s.id) this.run("INSERT OR IGNORE INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'vip')", id, `pack:${k}`, now);
  },

  // ---- рефералка ----
  fcodeOf(id) {
    const u = this.one('SELECT fcode FROM users WHERE id = ?', id);
    if (!u) return '';
    if (u.fcode) return u.fcode;
    for (let i = 0; i < 20; i++) {
      const code = [...crypto.getRandomValues(new Uint8Array(6))].map((b) => FCODE[b % FCODE.length]).join('');
      if (this.one('SELECT 1 AS x FROM users WHERE fcode = ?', code)) continue;
      this.run('UPDATE users SET fcode = ? WHERE id = ?', code, id);
      return code;
    }
    return '';
  },

  // Привязка к пригласившему: только для нового аккаунта без партий, не к себе и не по кругу.
  refBind(user, code) {
    const c = String(code || '').replace(/^ref_/i, '').trim().toUpperCase();
    if (!c || !this.cfg().referral.enabled) return { ok: false };
    const u = this.touch(user);
    if (u.ref_by || u.games > 0 || Date.now() - u.created > 2 * DAY) return { ok: false };
    const r = this.one('SELECT id, ref_by FROM users WHERE fcode = ?', c);
    if (!r || r.id === u.id || r.ref_by === u.id) return { ok: false };
    this.run('UPDATE users SET ref_by = ? WHERE id = ? AND ref_by = 0', r.id, u.id);
    return { ok: true };
  },

  // После партии (внутри транзакции итога): пригласившему — доля комиссии, которую принёс его друг; игроку — рейкбек по статусу.
  // Платим только из фактической комиссии этой партии, поэтому в минус проект не уходит.
  refAccrue({ ref, order, held, rake, pot, draw }) {
    if (draw || !(rake > 0) || !(pot > 0)) return;
    const cfg = this.cfg();
    const R = cfg.referral;
    const now = Date.now();
    for (const id of order) {
      const share = Math.floor((rake * (held[id] || 0)) / pot); // часть комиссии, пришедшаяся на этого игрока
      if (share <= 0) continue;
      const u = this.one('SELECT id, ref_by, created, staff FROM users WHERE id = ?', id);
      if (!u || u.staff) continue;
      // рейкбек статуса (по умолчанию 0%)
      const rb = Math.floor((share * (cfg.vip.rakeback[statusOf(this.turnover30(id)).id] || 0)) / 100);
      if (rb > 0) {
        this.run('UPDATE users SET rb_pending = rb_pending + ? WHERE id = ?', rb, id);
        this.run("INSERT INTO referral_log (ts, referrer, referee, ref, amount, kind) VALUES (?, ?, ?, ?, ?, 'rakeback')", now, id, id, ref, rb);
      }
      if (!R.enabled || !u.ref_by || order.includes(u.ref_by)) continue; // за общим столом с пригласившим — без награды
      if (now - u.created > R.days * DAY) continue;
      if (this.one('SELECT 1 AS x FROM ips a JOIN ips b ON a.ip = b.ip WHERE a.user = ? AND b.user = ? LIMIT 1', id, u.ref_by)) continue; // один IP — похоже на свой же аккаунт
      const got = this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM referral_log WHERE referrer = ? AND referee = ? AND kind = 'ref'", u.ref_by, id).s;
      const amount = Math.min(Math.floor((share * R.pct) / 100), Math.max(0, R.capPerFriend - got));
      if (amount <= 0) continue;
      this.run('UPDATE users SET ref_pending = ref_pending + ?, ref_earned = ref_earned + ? WHERE id = ?', amount, amount, u.ref_by);
      this.run("INSERT INTO referral_log (ts, referrer, referee, ref, amount, kind) VALUES (?, ?, ?, ?, ?, 'ref')", now, u.ref_by, id, ref, amount);
    }
  },

  refInfo(user) {
    const u = this.touch(user);
    const R = this.cfg().referral;
    const friends = this.all(`SELECT u.name, u.photo, u.created, u.games, (SELECT COALESCE(SUM(amount), 0) FROM referral_log l WHERE l.referrer = ? AND l.referee = u.id AND l.kind = 'ref') AS earned
      FROM users u WHERE u.ref_by = ? ORDER BY u.created DESC LIMIT 100`, u.id, u.id);
    return {
      code: this.fcodeOf(u.id), enabled: R.enabled, pct: R.pct, days: R.days, cap: R.capPerFriend, minClaim: R.minClaim, coins: R.coins,
      pending: u.ref_pending + u.rb_pending, refPending: u.ref_pending, rbPending: u.rb_pending, earned: u.ref_earned,
      invited: friends.length, playing: friends.filter((f) => f.games > 0).length, friends: friends.map((f) => ({ name: f.name, photo: f.photo, since: f.created, games: f.games, earned: f.earned })),
    };
  },

  // Забрать накопленное на баланс.
  refClaim(user) {
    this.touch(user);
    const min = this.cfg().referral.minClaim;
    return this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      const why = this.blockReason(u, 'withdraw');
      if (why) fail(why);
      const total = u.ref_pending + u.rb_pending;
      if (total < min) fail(`Забрать можно от ${fmt(min)} $, накоплено ${fmt(total)} $`);
      this.run('UPDATE users SET balance = balance + ?, ref_pending = 0, rb_pending = 0 WHERE id = ?', total, u.id);
      if (u.ref_pending) { this.logTx(u.id, 'ref', u.ref_pending, 'referral'); this.run("INSERT INTO revenue (ts, kind, amount, ref) VALUES (?, 'ref', ?, ?)", Date.now(), -u.ref_pending, String(u.id)); }
      if (u.rb_pending) { this.logTx(u.id, 'rakeback', u.rb_pending, 'status'); this.run("INSERT INTO revenue (ts, kind, amount, ref) VALUES (?, 'rakeback', ?, ?)", Date.now(), -u.rb_pending, String(u.id)); }
      return { ok: true, amount: total, balance: this.one('SELECT balance FROM users WHERE id = ?', u.id).balance };
    });
  },

  // ---- друзья ----
  friendRows(id) {
    return this.all(`SELECT f.a, f.b, f.status, f.ts, u.id, u.name, u.photo, u.last_seen, u.fcode, u.pin, u.equip FROM friends f
      JOIN users u ON u.id = CASE WHEN f.a = ? THEN f.b ELSE f.a END WHERE f.a = ? OR f.b = ? ORDER BY u.last_seen DESC LIMIT 300`, id, id, id);
  },

  friends(user) {
    const u = this.touch(user);
    const now = Date.now();
    const rows = this.friendRows(u.id);
    const view = (r) => {
      let frame = '';
      try { frame = JSON.parse(r.equip || '{}').frame || ''; } catch { /* пусто */ }
      return { fid: r.fcode || this.fcodeOf(r.id), name: r.name, photo: r.photo, pin: r.pin, frame, online: now - r.last_seen < 5 * 60_000, seen: r.last_seen, since: r.ts };
    };
    return {
      code: this.fcodeOf(u.id),
      friends: rows.filter((r) => r.status === 'ok').map(view),
      incoming: rows.filter((r) => r.status === 'pending' && r.b === u.id).map(view),
      outgoing: rows.filter((r) => r.status === 'pending' && r.a === u.id).map(view),
    };
  },

  findByCode(code) {
    const c = String(code || '').trim().toUpperCase().replace(/^REF_/, '');
    return /^[A-Z0-9]{4,12}$/.test(c) ? this.one('SELECT id, name, lang FROM users WHERE fcode = ?', c) : null;
  },

  // Заявка в друзья по коду или (из-за стола, из чата) по id; встречная заявка сразу делает друзьями.
  async friendAdd({ user, code, id }) {
    const u = this.touch(user);
    const t = id ? this.one('SELECT id, name, lang FROM users WHERE id = ?', Number(id)) : this.findByCode(code);
    if (!t) fail('Игрок с таким кодом не найден');
    if (t.id === u.id) fail('Это ваш собственный код');
    const back = this.one('SELECT status FROM friends WHERE a = ? AND b = ?', t.id, u.id);
    const mine = this.one('SELECT status FROM friends WHERE a = ? AND b = ?', u.id, t.id);
    if (back?.status === 'ok' || mine?.status === 'ok') return { ok: true, already: true };
    if (back) {
      this.run("UPDATE friends SET status = 'ok', ts = ? WHERE a = ? AND b = ?", Date.now(), t.id, u.id);
      return { ok: true, friends: true };
    }
    if (mine) return { ok: true, pending: true };
    if (this.one('SELECT COUNT(*) AS c FROM friends WHERE a = ? AND ts > ?', u.id, Date.now() - DAY).c >= 50) fail('Слишком много заявок за сутки');
    this.run("INSERT INTO friends (a, b, status, ts) VALUES (?, ?, 'pending', ?)", u.id, t.id, Date.now());
    const en = t.lang === 'en';
    const kb = appButton(this.env, en ? '👥 Open friends' : '👥 Открыть друзей');
    await sendMessage(this.env, t.id, en ? `👥 ${u.name} wants to add you as a friend in Durak Master.` : `👥 ${u.name} хочет добавить вас в друзья в Durak Master.`, kb ? { reply_markup: kb } : {}).catch(() => {});
    return { ok: true, pending: true };
  },

  friendAccept({ user, fid }) {
    const u = this.touch(user);
    const t = this.findByCode(fid);
    if (!t) fail('Заявка не найдена');
    this.run("UPDATE friends SET status = 'ok', ts = ? WHERE a = ? AND b = ? AND status = 'pending'", Date.now(), t.id, u.id);
    return { ok: true };
  },

  friendRemove({ user, fid }) {
    const u = this.touch(user);
    const t = this.findByCode(fid);
    if (!t) fail('Игрок не найден');
    this.run('DELETE FROM friends WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)', u.id, t.id, t.id, u.id);
    return { ok: true };
  },

  // Позвать друга за свой стол: бот присылает ему кнопку, открывающую этот стол.
  async friendInvite({ user, fid, room }) {
    const u = this.touch(user);
    const t = this.findByCode(fid);
    if (!t || !/^[A-Za-z0-9_-]{6,32}$/.test(String(room || ''))) fail('Не получилось позвать');
    if (!this.one("SELECT 1 AS x FROM friends WHERE status = 'ok' AND ((a = ? AND b = ?) OR (a = ? AND b = ?))", u.id, t.id, t.id, u.id)) fail('Звать можно только друзей');
    this.inviteSent ||= new Map();
    const key = `${u.id}:${t.id}`;
    if (Date.now() - (this.inviteSent.get(key) || 0) < 60_000) fail('Приглашение уже отправлено — подождите минуту');
    this.inviteSent.set(key, Date.now());
    const en = t.lang === 'en';
    const kb = appButton(this.env, en ? '🃏 Join the table' : '🃏 Сесть за стол', room);
    const r = await sendMessage(this.env, t.id, en ? `🃏 ${u.name} invites you to play durak!` : `🃏 ${u.name} зовёт вас сыграть в дурака!`, kb ? { reply_markup: kb } : {});
    if (!r.ok) fail('Друг ещё не запускал бота — пусть напишет ему /start');
    return { ok: true };
  },

  // ---- поддержка из приложения ----
  myTickets(user) {
    const u = this.touch(user);
    return { items: this.all('SELECT id, status, ts, updated, last, subject, category, unread FROM tickets WHERE user = ? ORDER BY updated DESC LIMIT 30', u.id), cats: TICKET_CATS };
  },

  ticketOpen({ user, category, subject, text }) {
    const u = this.touch(user);
    const msg = clip(String(text || '').trim(), 2000);
    if (msg.length < 3) fail('Опишите вопрос подробнее');
    if (this.one("SELECT COUNT(*) AS c FROM tickets WHERE user = ? AND status != 'closed'", u.id).c >= 3) fail('У вас уже 3 открытых обращения — дождитесь ответа');
    const now = Date.now();
    const cat = TICKET_CATS.includes(category) ? category : 'other';
    this.run("INSERT INTO tickets (user, status, ts, updated, last, subject, category, src) VALUES (?, 'open', ?, ?, ?, ?, ?, 'app')", u.id, now, now, clip(msg, 200), clip(String(subject || '').trim(), 80), cat);
    const t = this.one('SELECT id FROM tickets WHERE user = ? ORDER BY id DESC LIMIT 1', u.id);
    this.run('INSERT INTO ticket_msgs (ticket, ts, admin, text) VALUES (?, ?, 0, ?)', t.id, now, msg);
    this.tellOwner(`💬 Новое обращение #${t.id} (${cat}) от ${u.name} (${u.id}): ${clip(msg, 200)}`);
    return { ok: true, id: t.id };
  },

  ticketThread({ user, id }) {
    const u = this.touch(user);
    const t = this.one('SELECT id, status, ts, updated, subject, category FROM tickets WHERE id = ? AND user = ?', Number(id), u.id);
    if (!t) fail('Обращение не найдено');
    this.run('UPDATE tickets SET unread = 0 WHERE id = ?', t.id);
    return { ticket: t, messages: this.all('SELECT ts, admin, text, kind FROM ticket_msgs WHERE ticket = ? ORDER BY id', t.id) };
  },

  ticketSend({ user, id, text }) {
    const u = this.touch(user);
    const t = this.one('SELECT * FROM tickets WHERE id = ? AND user = ?', Number(id), u.id);
    if (!t) fail('Обращение не найдено');
    const msg = clip(String(text || '').trim(), 2000);
    if (!msg) fail('Пустое сообщение');
    if (this.one('SELECT COUNT(*) AS c FROM ticket_msgs WHERE ticket = ? AND admin = 0 AND ts > ?', t.id, Date.now() - HOUR).c >= 20) fail('Слишком много сообщений — подождите ответа');
    this.run('INSERT INTO ticket_msgs (ticket, ts, admin, text) VALUES (?, ?, 0, ?)', t.id, Date.now(), msg);
    this.run("UPDATE tickets SET status = 'open', updated = ?, last = ? WHERE id = ?", Date.now(), clip(msg, 200), t.id);
    return { ok: true };
  },

  ticketAssign({ id, actor, unassign = false }) {
    const t = this.one('SELECT id FROM tickets WHERE id = ?', id);
    if (!t) fail('Обращение не найдено');
    this.run('UPDATE tickets SET assignee = ?, assignee_name = ? WHERE id = ?', unassign ? 0 : Number(actor?.id || 0), unassign ? '' : clip(actor?.name, 40), id);
    this.audit(actor, unassign ? 'ticket.unassign' : 'ticket.assign', '', null, { ticket: id });
    return { ok: true };
  },

  // ---- повторы партий ----
  replaySave(ref, rp) {
    if (!rp?.seed || !Array.isArray(rp.log)) return;
    this.run('INSERT OR REPLACE INTO replays (ref, ts, data) VALUES (?, ?, ?)', ref, Date.now(), JSON.stringify({ seed: rp.seed, opts: rp.opts, names: (rp.names || []).map((n) => clip(n, 40)), log: rp.log.slice(0, 800) }));
    this.run('DELETE FROM replays WHERE ts < ?', Date.now() - this.cfg().replayDays * DAY);
  },

  myReplays(user) {
    const u = this.touch(user);
    const rows = this.all(`SELECT gp.ref, gp.ts, gp.place, gp.n, gp.stake, gp.prize FROM game_players gp JOIN replays r ON r.ref = gp.ref WHERE gp.user = ? ORDER BY gp.ts DESC LIMIT 30`, u.id);
    return { items: rows.map((r) => ({ ...r, names: (() => { try { return JSON.parse(this.one('SELECT data FROM replays WHERE ref = ?', r.ref).data).names; } catch { return []; } })() })), days: this.cfg().replayDays };
  },

  // Партию восстанавливаем по зерну и журналу ходов: все кадры с открытыми картами (смотреть можно только после конца партии).
  async replayGet({ ref, user, admin = false }) {
    const row = this.one('SELECT data FROM replays WHERE ref = ?', ref);
    if (!row) fail('Повтор этой партии не сохранился');
    if (!admin && !this.one('SELECT 1 AS x FROM game_players WHERE ref = ? AND user = ?', ref, user.id)) fail('Смотреть можно только свои партии');
    const d = JSON.parse(row.data);
    const n = d.names.length;
    let g = newGame(n, { ...d.opts, seats: n }, await fairDeck(d.seed, d.opts.deckSize));
    const line = [g];
    const frame = (e, label = '') => ({
      s: e?.s ?? null, t: e?.t || 'deal', c: e?.c || null, x: e?.x || null, label,
      h: g.hands, tb: g.table, dk: g.deck.length, tc: g.deck.includes(g.trumpCard) ? g.trumpCard : null, tr: g.trump, a: g.attacker, df: g.defender, tk: g.taking, o: g.over, l: g.loser, lc: g.lastCatch || null, out: g.out,
    });
    const frames = [frame(null)];
    for (const e of d.log) {
      try {
        if (e.t === 'undo') {
          line.length = Math.min(line.length, (e.to || 0) + 1);
          g = line.at(-1);
          frames.push(frame(e, 'undo'));
        } else if (e.t === 'timeout') {
          g = timeout(g);
          frames.push(frame(e));
        } else if (e.t === 'left') {
          g = forfeit(g, e.s);
          frames.push(frame(e));
        } else {
          g = apply(g, e.s, { type: e.t, card: e.c, target: e.x });
          line.push(g);
          frames.push(frame(e));
        }
      } catch {
        break;
      }
      if (frames.length > 900) break;
    }
    return { ref, names: d.names, opts: d.opts, seed: d.seed, frames };
  },

  // ---- графики для админки: метрика по часам, дням или месяцам, без администрации ----
  chart({ metric = 'revenue', range = 'month' }) {
    const now = Date.now();
    const R = {
      day: { since: now - DAY, fmt: '%Y-%m-%d %H', step: 'hour', n: 24 },
      week: { since: now - 7 * DAY, fmt: '%Y-%m-%d', step: 'day', n: 7 },
      month: { since: now - 30 * DAY, fmt: '%Y-%m-%d', step: 'day', n: 30 },
      year: { since: now - 365 * DAY, fmt: '%Y-%m', step: 'month', n: 12 },
      all: { since: 0, fmt: '%Y-%m', step: 'month', n: 0 },
    }[range];
    if (!R) fail('Неизвестный период');
    const b = (col) => `strftime('${R.fmt}', (${col} + ${MSK}) / 1000, 'unixepoch')`;
    const noStaffGame = 'NOT EXISTS (SELECT 1 FROM game_players sp JOIN users su ON su.id = sp.user WHERE sp.ref = g.ref AND su.staff = 1)';
    const Q = {
      revenue: [`SELECT ${b('ts')} AS k, SUM(amount) AS v FROM revenue WHERE ts > ? GROUP BY k`, true],
      rake: [`SELECT ${b('ts')} AS k, SUM(amount) AS v FROM revenue WHERE kind = 'rake' AND ts > ? GROUP BY k`, true],
      boost: [`SELECT ${b('ts')} AS k, SUM(amount) AS v FROM revenue WHERE kind = 'boost' AND ts > ? GROUP BY k`, true],
      shop: [`SELECT ${b('ts')} AS k, SUM(amount) AS v FROM revenue WHERE kind = 'shop' AND ts > ? GROUP BY k`, true],
      turnover: [`SELECT ${b('g.ts')} AS k, SUM(g.pot) AS v FROM games g WHERE g.ts > ? AND ${noStaffGame} GROUP BY k`, true],
      games: [`SELECT ${b('g.ts')} AS k, COUNT(*) AS v FROM games g WHERE g.ts > ? AND ${noStaffGame} GROUP BY k`, false],
      players: [`SELECT ${b('gp.ts')} AS k, COUNT(DISTINCT gp.user) AS v FROM game_players gp JOIN users u ON u.id = gp.user WHERE gp.ts > ? AND u.staff = 0 GROUP BY k`, false],
      newUsers: [`SELECT ${b('created')} AS k, COUNT(*) AS v FROM users WHERE created > ? AND staff = 0 GROUP BY k`, false],
      deposits: [`SELECT ${b('d.ts')} AS k, SUM(d.amount) AS v FROM deposits d JOIN users u ON u.id = d.user WHERE d.status = 'paid' AND d.ts > ? AND u.staff = 0 GROUP BY k`, true],
      withdrawals: [`SELECT ${b('w.done')} AS k, SUM(w.amount) AS v FROM withdrawals w JOIN users u ON u.id = w.user WHERE w.status = 'done' AND w.done > ? AND u.staff = 0 GROUP BY k`, true],
    };
    const q = Q[metric];
    if (!q) fail('Неизвестная метрика');
    const got = Object.fromEntries(this.all(q[0], R.since).map((r) => [r.k, r.v || 0]));
    // непрерывная шкала: пустые промежутки — нулями
    const keys = [];
    const pad = (x) => String(x).padStart(2, '0');
    const key = (t) => {
      const d = new Date(t + MSK);
      const ymd = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}`;
      return R.step === 'month' ? ymd : R.step === 'day' ? `${ymd}-${pad(d.getUTCDate())}` : `${ymd}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}`;
    };
    if (R.step === 'month') {
      const first = range === 'all' ? Object.keys(got).sort()[0] || key(now) : key(now - 334 * DAY);
      let [y, m] = first.split('-').map(Number);
      const [y2, m2] = key(now).split('-').map(Number);
      while ((y < y2 || (y === y2 && m <= m2)) && keys.length < 120) {
        keys.push(`${y}-${pad(m)}`);
        m += 1;
        if (m > 12) { m = 1; y += 1; }
      }
    } else {
      const ms = R.step === 'hour' ? HOUR : DAY;
      for (let i = R.n - 1; i >= 0; i--) keys.push(key(now - i * ms));
    }
    const points = keys.map((k) => ({ k, v: got[k] || 0 }));
    return { metric, range, step: R.step, money: q[1], points, total: points.reduce((a, p) => a + p.v, 0) };
  },
};

export { MICRO };
