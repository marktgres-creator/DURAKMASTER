// Турниры: создаёт администрация, игроки платят взнос при регистрации. Сетка на выбывание, матчи один на один.
// Матч играется на обычном столе (Room) без ставки; итог стол сообщает сюда, банк ведёт сетку и в конце платит призы.
// Методы подмешиваются в Bank (this.one/all/run/tx/cfg/audit/wake оттуда).
import { fail } from './errors.js';
import { CUP_REWARDS } from './shop.js';
import { MICRO, fmt } from './money.js';
import { sendMessage, appButton } from './tg.js';

const MIN = 60_000;
const clip = (s, n) => String(s ?? '').slice(0, n);

export const CUP_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS cups (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, buyin INTEGER NOT NULL, fee_pct REAL NOT NULL DEFAULT 10, max_players INTEGER NOT NULL,
    min_players INTEGER NOT NULL, start_at INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'reg', opts TEXT NOT NULL DEFAULT '{}', payouts TEXT NOT NULL DEFAULT '[]', pool INTEGER NOT NULL DEFAULT 0,
    fee INTEGER NOT NULL DEFAULT 0, round INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, finished INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS cup_players (cup INTEGER NOT NULL, user INTEGER NOT NULL, name TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL, paid INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'in', place INTEGER NOT NULL DEFAULT 0, prize INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (cup, user))`,
  `CREATE TABLE IF NOT EXISTS cup_matches (cup INTEGER NOT NULL, id INTEGER NOT NULL, round INTEGER NOT NULL, a INTEGER NOT NULL DEFAULT 0, b INTEGER NOT NULL DEFAULT 0, room TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'live', winner INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', PRIMARY KEY (cup, id))`,
];

// Доли призового фонда: 1 место, 2 место, каждому из 3–4, каждому из 5–8 (в сумме 100%).
export const DEFAULT_CUP_PAYOUTS = [50, 25, 12.5, 0];
const SIZES = [4, 8, 16, 32, 64];
const pow2 = (n) => { let s = 2; while (s < n) s *= 2; return s; };
const randInt = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;

export const cups = {
  cupInit() {
    for (const q of CUP_SCHEMA) this.ctx.storage.sql.exec(q);
  },

  cupRow(id) {
    const c = this.one('SELECT * FROM cups WHERE id = ?', Number(id));
    if (!c) fail('Турнир не найден');
    return { ...c, opts: JSON.parse(c.opts), payouts: JSON.parse(c.payouts) };
  },

  // ---- админка ----
  async cupCreate({ title, buyin, feePct = 10, maxPlayers = 8, minPlayers = 4, startAt, deckSize = 36, transfer = false, cheat = false, payouts = DEFAULT_CUP_PAYOUTS, prizes = [], actor }) {
    const t = clip(String(title || '').trim(), 60);
    if (!t) fail('Назовите турнир');
    if (!Number.isInteger(buyin) || buyin < 0 || buyin > 1000 * MICRO || buyin % 10_000) fail('Взнос от 0 до 1000 $, кратно центу');
    if (!SIZES.includes(Number(maxPlayers))) fail('Мест в сетке: 4, 8, 16, 32 или 64');
    const min = Number(minPlayers);
    if (!(min >= 2 && min <= maxPlayers)) fail('Минимум участников — от 2 до размера сетки');
    const fee = Number(feePct);
    if (!(fee >= 0 && fee <= 30)) fail('Комиссия от 0 до 30%');
    const at = Number(startAt);
    if (!(at > Date.now() + MIN)) fail('Старт — не раньше чем через минуту');
    const p = (Array.isArray(payouts) ? payouts : []).map(Number);
    if (p.length !== 4 || p.some((x) => !(x >= 0)) || Math.abs(p[0] + p[1] + 2 * p[2] + 4 * p[3] - 100) > 0.01) fail('Призы: 1 место + 2 место + 2×(3–4) + 4×(5–8) = 100%');
    const items = [0, 1, 2, 3].map((i) => String(prizes?.[i] || '')); // косметика: 1, 2, 3–4 и 5–8 места
    if (items.some((x) => x && !Object.hasOwn(CUP_REWARDS, x))) fail('Неизвестный приз');
    const opts = { prizes: items, deckSize: [24, 36, 52].includes(Number(deckSize)) ? Number(deckSize) : 36, transfer: !!transfer, cheat: !!cheat };
    this.run('INSERT INTO cups (title, buyin, fee_pct, max_players, min_players, start_at, opts, payouts, created) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      t, buyin, fee, Number(maxPlayers), min, at, JSON.stringify(opts), JSON.stringify(p), Date.now());
    const id = this.one('SELECT MAX(id) AS id FROM cups').id;
    this.audit(actor, 'cup.create', String(id), null, { title: t, buyin, maxPlayers, startAt: at });
    await this.wake(at);
    return { id };
  },

  cupAdminList() {
    return {
      rewards: Object.entries(CUP_REWARDS).map(([id, r]) => ({ id, title: r.title })),
      items: this.all(`SELECT c.*, (SELECT COUNT(*) FROM cup_players p WHERE p.cup = c.id) AS players FROM cups c ORDER BY CASE WHEN c.status IN ('reg', 'running') THEN 0 ELSE 1 END, c.start_at DESC LIMIT 60`)
        .map((c) => ({ ...c, opts: JSON.parse(c.opts), payouts: JSON.parse(c.payouts) })),
    };
  },

  // Отмена: всем участникам взнос возвращается целиком, живые матчи закрываются.
  async cupCancel({ id, reason = '', actor }) {
    const c = this.cupRow(id);
    if (!['reg', 'running'].includes(c.status)) fail('Турнир уже завершён');
    const players = this.all('SELECT * FROM cup_players WHERE cup = ?', c.id);
    this.tx(() => {
      for (const p of players) {
        if (p.paid > 0) {
          this.run('UPDATE users SET balance = balance + ? WHERE id = ?', p.paid, p.user);
          this.logTx(p.user, 'cup_refund', p.paid, `cup:${c.id}`);
        }
      }
      if (c.fee > 0) this.run("INSERT INTO revenue (ts, kind, amount, ref) VALUES (?, 'cup_fee', ?, ?)", Date.now(), -c.fee, `cup:${c.id}`);
      this.run("UPDATE cups SET status = 'cancelled', finished = ?, note = ? WHERE id = ?", Date.now(), clip(reason, 200), c.id);
    });
    for (const m of this.all("SELECT * FROM cup_matches WHERE cup = ? AND status = 'live'", c.id)) await this.cupRoom(m.room, { action: 'close', setup: { reason: 'Турнир отменён, взнос вернулся на баланс' } }).catch(() => {});
    this.run("UPDATE cup_matches SET status = 'done', note = 'отмена' WHERE cup = ? AND status = 'live'", c.id);
    for (const p of players) this.cupTell(p.user, `🏆 Турнир «${c.title}» отменён${reason ? `: ${reason}` : ''}. Взнос ${fmt(p.paid)} $ вернулся на баланс.`);
    this.audit(actor, 'cup.cancel', String(c.id), { status: c.status }, { refunded: players.length }, reason);
    return { ok: true, refunded: players.length };
  },

  // ---- игроки ----
  cupList(user) {
    const rows = this.all(`SELECT c.*, (SELECT COUNT(*) FROM cup_players p WHERE p.cup = c.id) AS players FROM cups c
      WHERE c.status IN ('reg', 'running') OR c.finished > ? ORDER BY CASE c.status WHEN 'running' THEN 0 WHEN 'reg' THEN 1 ELSE 2 END, c.start_at LIMIT 30`, Date.now() - 3 * 86_400_000);
    const mine = new Set(this.all('SELECT cup FROM cup_players WHERE user = ?', user.id).map((r) => r.cup));
    return { items: rows.map((c) => this.cupPublic(c, mine.has(c.id))) };
  },

  cupPublic(c, joined) {
    const opts = typeof c.opts === 'string' ? JSON.parse(c.opts) : c.opts;
    const payouts = typeof c.payouts === 'string' ? JSON.parse(c.payouts) : c.payouts;
    const pool = c.status === 'reg' ? Math.floor(c.buyin * c.players * (1 - c.fee_pct / 100)) : c.pool;
    return { id: c.id, title: c.title, buyin: c.buyin, feePct: c.fee_pct, max: c.max_players, min: c.min_players, startAt: c.start_at, status: c.status, players: c.players, opts, payouts, pool, gifts: (opts.prizes || []).map((x) => CUP_REWARDS[x]?.title || ''), round: c.round, joined: !!joined };
  },

  cupJoin({ user, id }) {
    this.touch(user);
    const c = this.cupRow(id);
    return this.tx(() => {
      if (c.status !== 'reg') fail('Регистрация закрыта');
      const n = this.one('SELECT COUNT(*) AS c FROM cup_players WHERE cup = ?', c.id).c;
      if (n >= c.max_players) fail('Все места заняты');
      if (this.one('SELECT 1 AS x FROM cup_players WHERE cup = ? AND user = ?', c.id, user.id)) fail('Вы уже участвуете');
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      const why = this.blockReason(u, 'play');
      if (why) fail(why);
      if (c.buyin > 0 && !u.adult) fail('Сначала примите пользовательское соглашение', 'terms');
      if (u.balance < c.buyin) fail(`Недостаточно средств: взнос ${fmt(c.buyin)} $, на балансе ${fmt(u.balance)} $`, 'funds');
      if (c.buyin > 0) {
        this.run('UPDATE users SET balance = balance - ? WHERE id = ?', c.buyin, user.id);
        this.logTx(user.id, 'cup_buyin', -c.buyin, `cup:${c.id}`);
      }
      this.run('INSERT INTO cup_players (cup, user, name, ts, paid) VALUES (?, ?, ?, ?, ?)', c.id, user.id, clip(user.name, 40), Date.now(), c.buyin);
      return { ok: true, balance: this.one('SELECT balance FROM users WHERE id = ?', user.id).balance };
    });
  },

  cupLeave({ user, id }) {
    const c = this.cupRow(id);
    return this.tx(() => {
      if (c.status !== 'reg') fail('Турнир уже начался — выйти нельзя');
      const p = this.one('SELECT * FROM cup_players WHERE cup = ? AND user = ?', c.id, user.id);
      if (!p) fail('Вы не участвуете');
      if (p.paid > 0) {
        this.run('UPDATE users SET balance = balance + ? WHERE id = ?', p.paid, user.id);
        this.logTx(user.id, 'cup_refund', p.paid, `cup:${c.id}`);
      }
      this.run('DELETE FROM cup_players WHERE cup = ? AND user = ?', c.id, user.id);
      return { ok: true };
    });
  },

  cupView({ id, user }) {
    const c = this.cupRow(id);
    const players = this.all('SELECT user, name, status, place, prize FROM cup_players WHERE cup = ? ORDER BY place = 0, place, ts', c.id);
    const name = Object.fromEntries(players.map((p) => [p.user, p.name]));
    const matches = this.all('SELECT * FROM cup_matches WHERE cup = ? ORDER BY round, id', c.id);
    const my = user ? matches.find((m) => m.status === 'live' && (m.a === user.id || m.b === user.id)) : null;
    return {
      cup: this.cupPublic({ ...c, players: players.length }, user && players.some((p) => p.user === user.id)),
      players: players.map((p) => ({ name: p.name, status: p.status, place: p.place, prize: p.prize, me: user ? p.user === user.id : false })),
      rounds: [...new Set(matches.map((m) => m.round))].map((r) => matches.filter((m) => m.round === r).map((m) => ({
        a: name[m.a] || (m.a ? 'Игрок' : '—'), b: name[m.b] || (m.b ? 'Игрок' : '—'), status: m.status, winner: m.winner ? (m.winner === m.a ? 'a' : 'b') : '', note: m.note,
        mine: user ? m.a === user.id || m.b === user.id : false,
      }))),
      myRoom: my?.room || null,
      size: c.size,
    };
  },

  // ---- ход турнира (будильник банка) ----
  async cupTick() {
    const now = Date.now();
    for (const c of this.all("SELECT id FROM cups WHERE status = 'reg' AND start_at <= ?", now)) await this.cupStart(c.id).catch((e) => console.error('cup start', e?.message));
    const wait = (this.cfg().cups?.noShowMin || 3) * MIN;
    for (const m of this.all("SELECT * FROM cup_matches WHERE status = 'live' AND created < ?", now - wait)) {
      const st = await this.cupRoom(m.room, { action: 'status' }).catch(() => null);
      if (!st || st.started || st.done) continue;
      const seated = st.seated || [];
      let winner;
      let note;
      if (seated.includes(m.a) && !seated.includes(m.b)) { winner = m.a; note = 'соперник не пришёл'; }
      else if (seated.includes(m.b) && !seated.includes(m.a)) { winner = m.b; note = 'соперник не пришёл'; }
      else { winner = randInt(2) ? m.a : m.b; note = 'оба не пришли — жребий'; }
      await this.cupRoom(m.room, { action: 'close', setup: { reason: winner && seated.includes(winner) ? 'Соперник не пришёл — вам засчитана победа' : 'Матч решён без игры' } }).catch(() => {});
      await this.cupResult({ cup: m.cup, match: m.id, winner, loser: winner === m.a ? m.b : m.a, note });
    }
    return this.one("SELECT MIN(CASE WHEN status = 'reg' THEN start_at ELSE ? END) AS t FROM cups WHERE status IN ('reg', 'running')", now + 30_000).t;
  },

  async cupStart(id) {
    const c = this.cupRow(id);
    if (c.status !== 'reg') return;
    const players = this.all('SELECT * FROM cup_players WHERE cup = ?', c.id);
    if (players.length < c.min_players) {
      await this.cupCancel({ id: c.id, reason: `не набралось участников (${players.length} из ${c.min_players})`, actor: { id: 0, name: 'система' } });
      return;
    }
    const total = players.reduce((a, p) => a + p.paid, 0);
    const fee = Math.round((total * c.fee_pct) / 100 / 10_000) * 10_000;
    const size = pow2(players.length);
    // случайная сетка; «пустые» места (проход без игры) раскладываем так, чтобы два пустых не встретились
    const shuffled = [...players];
    for (let i = shuffled.length - 1; i > 0; i--) { const j = randInt(i + 1); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
    const slots = new Array(size).fill(null);
    const byes = size - players.length;
    let k = 0;
    for (let i = 0; i < size / 2; i++) {
      slots[i * 2] = shuffled[k++];
      slots[i * 2 + 1] = i < byes ? null : shuffled[k++];
    }
    this.tx(() => {
      this.run("UPDATE cups SET status = 'running', pool = ?, fee = ?, round = 1, size = ? WHERE id = ?", total - fee, fee, size, c.id);
      this.income('cup_fee', fee, `cup:${c.id}`);
    });
    const pairs = [];
    for (let i = 0; i < size / 2; i++) pairs.push([slots[i * 2]?.user || 0, slots[i * 2 + 1]?.user || 0]);
    await this.cupRound(c.id, 1, pairs);
    for (const p of players) this.cupTell(p.user, `🏆 Турнир «${c.title}» начался! Призовой фонд ${fmt(total - fee)} $. Ждите кнопку своего матча.`);
  },

  // Матчи раунда: пары с проходом без игры сразу закрываются, остальным — свой стол и кнопка в боте.
  async cupRound(cupId, round, pairs) {
    const c = this.cupRow(cupId);
    let next = (this.one('SELECT MAX(id) AS m FROM cup_matches WHERE cup = ?', cupId).m || 0) + 1;
    const name = Object.fromEntries(this.all('SELECT user, name FROM cup_players WHERE cup = ?', cupId).map((p) => [p.user, p.name]));
    for (const [a, b] of pairs) {
      const id = next++;
      if (!a || !b) {
        this.run("INSERT INTO cup_matches (cup, id, round, a, b, status, winner, created, note) VALUES (?, ?, ?, ?, ?, 'done', ?, ?, 'проход без игры')", cupId, id, round, a, b, a || b, Date.now());
        continue;
      }
      const room = `c${cupId}r${round}m${id}`;
      this.run("INSERT INTO cup_matches (cup, id, round, a, b, room, status, created) VALUES (?, ?, ?, ?, ?, ?, 'live', ?)", cupId, id, round, a, b, room, Date.now());
      await this.cupRoom(room, { action: 'setup', setup: { room, cup: cupId, match: id, round, title: c.title, opts: c.opts, players: [{ id: a, name: name[a] }, { id: b, name: name[b] }] } }).catch((e) => console.error('cup room', e?.message));
      const wait = this.cfg().cups?.noShowMin || 3;
      for (const [me, vs] of [[a, b], [b, a]]) this.cupTell(me, `🏆 «${c.title}», раунд ${round}: ваш матч против ${name[vs] || 'соперника'}. Заходите за стол — на явку ${wait} мин.`, room);
    }
    this.run('UPDATE cups SET round = ? WHERE id = ?', round, cupId);
    await this.wake(Date.now() + (this.cfg().cups?.noShowMin || 3) * MIN + 5000);
    await this.cupAdvance(cupId);
  },

  async cupRoom(room, body) {
    if (!this.env.ROOMS) return null;
    const res = await this.env.ROOMS.get(this.env.ROOMS.idFromName(room)).fetch('https://room/__cup', { method: 'POST', body: JSON.stringify(body) });
    const j = await res.json();
    if (j.error) throw new Error(j.error);
    return j;
  },

  cupTell(user, text, room = '') {
    const kb = appButton(this.env, room ? '🃏 К матчу' : '🏆 Турниры', room);
    const job = sendMessage(this.env, user, text, kb ? { reply_markup: kb } : {}).catch(() => {});
    this.ctx.waitUntil?.(job);
  },

  // Итог матча (от стола или по неявке): проигравший выбывает с местом по раунду, раунд закончился — следующий.
  async cupResult({ cup, match, winner, loser, note = '' }) {
    const m = this.one('SELECT * FROM cup_matches WHERE cup = ? AND id = ?', Number(cup), Number(match));
    if (!m || m.status === 'done') return { ok: true, already: true };
    if (![m.a, m.b].includes(Number(winner))) fail('Победитель не из этой пары');
    const c = this.cupRow(cup);
    const place = c.size / 2 ** m.round + 1; // проигравший в финале — 2, в полуфинале — 3, в четвертьфинале — 5…
    this.run("UPDATE cup_matches SET status = 'done', winner = ?, note = ? WHERE cup = ? AND id = ?", Number(winner), clip(note, 80), m.cup, m.id);
    if (loser) this.run("UPDATE cup_players SET status = 'out', place = ? WHERE cup = ? AND user = ?", place, m.cup, Number(loser));
    await this.cupAdvance(m.cup);
    return { ok: true };
  },

  async cupAdvance(cupId) {
    const c = this.cupRow(cupId);
    if (c.status !== 'running') return;
    const ms = this.all('SELECT * FROM cup_matches WHERE cup = ? AND round = ? ORDER BY id', cupId, c.round);
    if (!ms.length || ms.some((m) => m.status !== 'done')) return;
    const winners = ms.map((m) => m.winner);
    if (winners.length === 1) return this.cupFinish(cupId, winners[0]);
    const pairs = [];
    for (let i = 0; i < winners.length; i += 2) pairs.push([winners[i], winners[i + 1] || 0]);
    await this.cupRound(cupId, c.round + 1, pairs);
  },

  // Призы: по долям из настроек турнира; невостребованные доли (мало участников) — победителю.
  cupFinish(cupId, champion) {
    const c = this.cupRow(cupId);
    const [p1, p2, p34, p58] = c.payouts;
    this.run("UPDATE cup_players SET status = 'won', place = 1 WHERE cup = ? AND user = ?", cupId, champion);
    const players = this.all('SELECT * FROM cup_players WHERE cup = ?', cupId);
    const pctOf = (place) => (place === 1 ? p1 : place === 2 ? p2 : place === 3 ? p34 : place === 5 ? p58 : 0);
    const prizes = new Map();
    let used = 0;
    for (const p of players) {
      const pct = pctOf(p.place);
      if (!pct || p.place === 1) continue;
      const v = Math.floor((c.pool * pct) / 100 / 10_000) * 10_000;
      prizes.set(p.user, v);
      used += v;
    }
    prizes.set(champion, c.pool - used); // победителю — остаток, включая доли пустых мест и округления
    // косметика по местам; выдаётся и тогда, когда денежный приз равен нулю
    const giftOf = (place) => CUP_REWARDS[c.opts.prizes?.[[1, 2, 3, 5].indexOf(place)]];
    this.tx(() => {
      for (const p of players) {
        for (const it of giftOf(p.place)?.items || []) this.run("INSERT OR IGNORE INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'cup')", p.user, it, Date.now());
      }
      for (const [user, v] of prizes) {
        if (v <= 0) continue;
        this.run('UPDATE users SET balance = balance + ?, won = won + ? WHERE id = ?', v, v, user);
        this.logTx(user, 'cup_prize', v, `cup:${cupId}`);
        this.run('UPDATE cup_players SET prize = ? WHERE cup = ? AND user = ?', v, cupId, user);
      }
      this.run("UPDATE cups SET status = 'done', finished = ? WHERE id = ?", Date.now(), cupId);
    });
    for (const p of players) {
      const v = prizes.get(p.user) || 0;
      const gift = giftOf(p.place);
      if (gift) this.cupTell(p.user, `🎁 Приз турнира «${c.title}»: ${gift.title}. Наденьте в магазине.`);
      this.cupTell(p.user, p.user === champion ? `🏆 Вы выиграли турнир «${c.title}»! Приз ${fmt(v)} $ уже на балансе.` : v ? `🏆 Турнир «${c.title}» завершён: ваше место ${p.place}, приз ${fmt(v)} $ на балансе.` : `🏆 Турнир «${c.title}» завершён. Спасибо за игру!`);
    }
    return { ok: true };
  },
};
