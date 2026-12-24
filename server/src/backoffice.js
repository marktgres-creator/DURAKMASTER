// Бэк-офис банка: аудит, антифрод, санкции, поддержка, жалобы, промокоды, отчёты, честность раздач,
// kill switch и очистка данных. Методы подмешиваются в класс Bank (this.one/all/run/tx/cfg — оттуда).
import { PROMO_REWARDS } from './shop.js';
import { fail } from './errors.js';
import { MICRO, fmt } from './money.js';
import { sendMessage, tgCall, tgUpload } from './tg.js';
import { fairDeck, newSeed, chiSquare, sha256hex } from './fair.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MSK = 3 * HOUR; // отчёты по дням — по московскому времени
export const dayOf = (ts) => new Date(ts + MSK).toISOString().slice(0, 10);
const sqlDay = (col) => `strftime('%Y-%m-%d', (${col} + ${MSK}) / 1000, 'unixepoch')`;

export const BO_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS audit (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, actor INTEGER NOT NULL, actor_name TEXT NOT NULL DEFAULT '', op TEXT NOT NULL,
    target TEXT NOT NULL DEFAULT '', before TEXT NOT NULL DEFAULT '', after TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '')`,
  `CREATE INDEX IF NOT EXISTS audit_target ON audit (target, id)`,
  `CREATE TABLE IF NOT EXISTS game_players (ref TEXT NOT NULL, user INTEGER NOT NULL, place INTEGER NOT NULL, n INTEGER NOT NULL, stake INTEGER NOT NULL, prize INTEGER NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (ref, user))`,
  `CREATE INDEX IF NOT EXISTS gp_user ON game_players (user, ts)`,
  `CREATE TABLE IF NOT EXISTS ips (user INTEGER NOT NULL, ip TEXT NOT NULL, first INTEGER NOT NULL, last INTEGER NOT NULL, hits INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (user, ip))`,
  `CREATE INDEX IF NOT EXISTS ips_ip ON ips (ip)`,
  `CREATE TABLE IF NOT EXISTS activity (day TEXT NOT NULL, user INTEGER NOT NULL, PRIMARY KEY (day, user))`,
  `CREATE TABLE IF NOT EXISTS alerts (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user INTEGER NOT NULL, rule TEXT NOT NULL, info TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open', resolved INTEGER, note TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS promos (code TEXT PRIMARY KEY, amount INTEGER NOT NULL, max_uses INTEGER NOT NULL, uses INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL DEFAULT 0,
    created INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1)`,
  `CREATE TABLE IF NOT EXISTS promo_items (code TEXT PRIMARY KEY, reward TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS promo_uses (code TEXT NOT NULL, user INTEGER NOT NULL, ts INTEGER NOT NULL, PRIMARY KEY (code, user))`,
  `CREATE TABLE IF NOT EXISTS tickets (id INTEGER PRIMARY KEY AUTOINCREMENT, user INTEGER NOT NULL, status TEXT NOT NULL DEFAULT 'open', ts INTEGER NOT NULL, updated INTEGER NOT NULL,
    last TEXT NOT NULL DEFAULT '', kyc INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS ticket_msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, ticket INTEGER NOT NULL, ts INTEGER NOT NULL, admin INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '',
    file TEXT NOT NULL DEFAULT '', kind TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS complaints (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, author INTEGER NOT NULL, user INTEGER NOT NULL, reason TEXT NOT NULL, text TEXT NOT NULL DEFAULT '',
    ref TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', resolution TEXT NOT NULL DEFAULT '')`,
  `CREATE TABLE IF NOT EXISTS sanctions (id INTEGER PRIMARY KEY AUTOINCREMENT, ts INTEGER NOT NULL, user INTEGER NOT NULL, kind TEXT NOT NULL, value INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '', actor INTEGER NOT NULL DEFAULT 0)`,
  `CREATE TABLE IF NOT EXISTS codes (actor INTEGER NOT NULL, op TEXT NOT NULL, hash TEXT NOT NULL, expires INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (actor, op))`,
];

// Новые колонки старых таблиц (ALTER TABLE без IF NOT EXISTS — ошибку «колонка уже есть» пропускаем).
export const BO_COLUMNS = [
  ['users', 'frozen INTEGER NOT NULL DEFAULT 0'], ['users', "kyc TEXT NOT NULL DEFAULT 'none'"], ['users', "kyc_note TEXT NOT NULL DEFAULT ''"],
  ['users', 'watch INTEGER NOT NULL DEFAULT 0'], ['users', "note TEXT NOT NULL DEFAULT ''"], ['users', 'max_stake INTEGER NOT NULL DEFAULT 0'],
  ['users', 'no_boosts INTEGER NOT NULL DEFAULT 0'], ['users', 'ban_until INTEGER NOT NULL DEFAULT 0'], ['users', 'warns INTEGER NOT NULL DEFAULT 0'],
  ['users', 'bonus INTEGER NOT NULL DEFAULT 0'], ['users', "terms_v TEXT NOT NULL DEFAULT ''"], ['users', 'terms_at INTEGER NOT NULL DEFAULT 0'],
  ['games', "seed TEXT NOT NULL DEFAULT ''"], ['games', "commit_hash TEXT NOT NULL DEFAULT ''"], ['games', "status TEXT NOT NULL DEFAULT 'done'"], ['games', 'deck_size INTEGER NOT NULL DEFAULT 0'],
  ['deposits', 'paid_amount INTEGER NOT NULL DEFAULT -1'],
  ['withdrawals', "address TEXT NOT NULL DEFAULT ''"],
];

export const ROLES = ['money', 'withdrawals', 'players', 'tables', 'support', 'settings', 'moderation'];
const RULE_NAMES = {
  ip_many: 'Много IP за час', ip_shared: 'Несколько аккаунтов с одного IP', withdraw_day: 'Крупные выводы за сутки', quick_out: 'Пополнил и сразу выводит',
  win_streak: 'Серия побед подряд', big_win_new: 'Новый аккаунт выиграл крупный банк', linked_match: 'Связанные аккаунты за одним столом', manual: 'Отмечен вручную',
};

// Какие роли нужны для операций админки (владелец может всё).
export const OP_ROLE = {
  'a.summary': null, 'a.badges': null, 'a.users': ['players', 'moderation', 'support'], 'a.user': ['players', 'moderation', 'support'], 'a.withdrawals': 'withdrawals', 'a.withdrawal': 'withdrawals', 'a.settings': 'settings', 'a.ban': 'players',
  'a.probe': 'money', 'a.plog': 'money', 'a.credit': 'money', 'a.adjust': 'money', 'a.topup': 'money', 'a.topups': 'money', 'a.topupCheck': 'money',
  'a.broadcast': 'settings', 'a.broadcastStatus': 'settings', 'a.broadcastCancel': 'settings',
  'a.audit': 'settings', 'a.alerts': 'players', 'a.alertResolve': 'players', 'a.userEdit': 'players', 'a.sanction': ['players', 'moderation'], 'a.flag': 'players',
  'a.complaints': ['support', 'moderation'], 'a.complaintResolve': ['support', 'moderation'], 'a.ticketAssign': 'support',
  'a.chart': null, 'a.cups': 'tables', 'a.cupCreate': 'tables', 'a.cupCancel': 'tables', 'a.cup': 'tables', 'a.replay': ['tables', 'moderation'], 'a.refs': 'money', 'a.tickets': 'support', 'a.ticket': 'support', 'a.ticketReply': 'support', 'a.ticketClose': 'support',
  'a.promos': 'money', 'a.promoCreate': 'money', 'a.promoToggle': 'money', 'a.pnl': 'money', 'a.dash': null, 'a.boostEcon': 'money', 'a.games': ['tables', 'moderation'], 'a.rng': 'tables',
  'a.recon': 'money', 'a.secrets': 'owner', 'a.secretSet': 'owner', 'a.kill': 'tables', 'a.wipe': 'owner', 'a.userWipe': 'owner', 'a.export': 'owner', 'a.restore': 'owner', 'a.counts': 'owner', 'a.sendCsv': 'money',
};

const json = (x) => JSON.stringify(x ?? null);
const clip = (s, n) => String(s ?? '').slice(0, n);

export const backoffice = {
  boInit() {
    for (const q of BO_SCHEMA) this.ctx.storage.sql.exec(q);
    for (const [t, col] of BO_COLUMNS) {
      try {
        this.ctx.storage.sql.exec(`ALTER TABLE ${t} ADD COLUMN ${col}`);
      } catch {
        // колонка уже есть
      }
    }
  },

  // ---- аудит: кто, когда, что, было и стало ----
  audit(actor, op, target, before, after, note = '') {
    this.run('INSERT INTO audit (ts, actor, actor_name, op, target, before, after, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      Date.now(), Number(actor?.id || 0), clip(actor?.name, 64), op, String(target ?? ''), clip(json(before), 4000), clip(json(after), 4000), clip(note, 300));
  },

  auditList({ q = '', limit = 100 }) {
    const lim = Math.min(Math.max(Number(limit) || 100, 1), 500);
    const t = String(q).trim();
    const rows = t ? this.all('SELECT * FROM audit WHERE target = ? OR op LIKE ? OR actor_name LIKE ? OR note LIKE ? ORDER BY id DESC LIMIT ?', t, `%${t}%`, `%${t}%`, `%${t}%`, lim)
      : this.all('SELECT * FROM audit ORDER BY id DESC LIMIT ?', lim);
    return { items: rows };
  },

  // ---- уведомления владельцу ----
  tellOwner(text) {
    if (!this.cfg().alerts || !this.env.ADMIN_ID) return;
    const job = sendMessage(this.env, Number(this.env.ADMIN_ID), text).catch(() => {});
    this.ctx.waitUntil?.(job);
    return job;
  },

  // ---- код подтверждения из бота для опасных операций ----
  async needCode(actor, op, code, env = this.env) {
    const id = Number(actor?.id || 0);
    if (!id) fail('Нет оператора');
    const row = this.one('SELECT * FROM codes WHERE actor = ? AND op = ?', id, op);
    if (code) {
      if (!row || row.expires < Date.now()) fail('Код устарел — запросите новый', 'need_code');
      if (row.tries >= 5) fail('Слишком много попыток — запросите новый код', 'need_code');
      if (row.hash !== (await sha256hex(`${id}:${op}:${String(code).trim()}`))) {
        this.run('UPDATE codes SET tries = tries + 1 WHERE actor = ? AND op = ?', id, op);
        fail('Неверный код', 'bad_code');
      }
      this.run('DELETE FROM codes WHERE actor = ? AND op = ?', id, op);
      return;
    }
    const digits = String(100000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 900000));
    this.run('INSERT INTO codes (actor, op, hash, expires, tries) VALUES (?, ?, ?, ?, 0) ON CONFLICT(actor, op) DO UPDATE SET hash = excluded.hash, expires = excluded.expires, tries = 0',
      id, op, await sha256hex(`${id}:${op}:${digits}`), Date.now() + 5 * 60_000);
    const r = await sendMessage(env, id, `🔐 Код подтверждения: ${digits}\nДействует 5 минут. Если это не вы — срочно включите «пауза всего» и смените доступы.`);
    if (!r.ok) fail(`Не удалось отправить код в бота: ${r.description || 'ошибка'}. Напишите боту /start`);
    fail('Мы прислали код в бота — введите его', 'need_code');
  },

  // ---- игрок: визиты, IP, ограничения ----
  trackVisit(user, ip) {
    const now = Date.now();
    this.run('INSERT OR IGNORE INTO activity (day, user) VALUES (?, ?)', dayOf(now), user.id);
    if (!ip) return;
    const known = this.one('SELECT 1 AS x FROM ips WHERE user = ? AND ip = ?', user.id, ip);
    this.run('INSERT INTO ips (user, ip, first, last) VALUES (?, ?, ?, ?) ON CONFLICT(user, ip) DO UPDATE SET last = excluded.last, hits = hits + 1', user.id, ip, now, now);
    if (known || this.isStaff(user.id)) return;
    const f = this.cfg().fraud;
    const hour = this.one('SELECT COUNT(*) AS c FROM ips WHERE user = ? AND last > ?', user.id, now - HOUR).c;
    if (hour > f.ipPerHour) this.flag(user.id, 'ip_many', `${hour} разных IP за час`);
    const others = this.all('SELECT DISTINCT user FROM ips WHERE ip = ? AND user != ? AND last > ?', ip, user.id, now - 30 * DAY).map((r) => r.user);
    if (others.length + 1 >= f.accountsPerIp) this.flag(user.id, 'ip_shared', `IP ${ip}: ещё аккаунты ${others.slice(0, 8).join(', ')}`);
  },

  // Почему игроку нельзя действовать (или пусто): what — play | withdraw | boost | chat | deposit.
  blockReason(u, what) {
    if (!u) return '';
    const cfg = this.cfg();
    if (cfg.kill.on && what !== 'chat') return `Игра временно остановлена${cfg.kill.reason ? `: ${cfg.kill.reason}` : ''}`;
    if (u.banned) return 'Аккаунт заблокирован';
    if (u.ban_until > Date.now()) return `Аккаунт заблокирован до ${new Date(u.ban_until).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} (МСК)`;
    if (u.frozen && what !== 'chat') return 'Аккаунт заморожен до проверки. Напишите в поддержку (боту)';
    if (what === 'boost' && u.no_boosts) return 'Бусты для вашего аккаунта отключены';
    if (what === 'chat' && u.mute_until > Date.now()) return `Вам запрещено писать в чат до ${new Date(u.mute_until).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })} (МСК)`;
    return '';
  },

  // ---- антифрод ----
  flag(user, rule, info = '', { notify = true } = {}) {
    const open = this.one("SELECT id FROM alerts WHERE user = ? AND rule = ? AND status = 'open' AND ts > ?", user, rule, Date.now() - DAY);
    if (open) return false;
    this.run('INSERT INTO alerts (ts, user, rule, info) VALUES (?, ?, ?, ?)', Date.now(), user, rule, clip(info, 300));
    const freeze = !!this.cfg().fraud.autoFreeze?.[rule];
    if (freeze) this.run('UPDATE users SET frozen = 1 WHERE id = ?', user);
    const u = this.one('SELECT name FROM users WHERE id = ?', user);
    if (notify) this.tellOwner(`🚩 Антифрод: ${RULE_NAMES[rule] || rule}\nИгрок: ${u?.name || ''} (${user})\n${info}${freeze ? '\nАккаунт заморожен автоматически.' : ''}`);
    return true;
  },

  alertList({ status = 'open' }) {
    const rows = this.all(`SELECT a.*, u.name, u.frozen, u.watch FROM alerts a LEFT JOIN users u ON u.id = a.user ${status === 'all' ? '' : 'WHERE a.status = ?'} ORDER BY a.id DESC LIMIT 200`, ...(status === 'all' ? [] : [status]));
    const top = this.all(`SELECT g.user, u.name, COUNT(*) AS games, SUM(CASE WHEN g.place = 0 THEN 1 ELSE 0 END) AS wins, SUM(g.prize - g.stake) AS net
      FROM game_players g LEFT JOIN users u ON u.id = g.user WHERE g.stake > 0 AND COALESCE(u.staff, 0) = 0 GROUP BY g.user HAVING games >= 20 AND wins * 100 >= games * 75 ORDER BY wins * 1.0 / games DESC LIMIT 20`);
    const sharedIps = this.all(`SELECT ip, COUNT(DISTINCT user) AS users, GROUP_CONCAT(user) AS ids FROM ips WHERE last > ? GROUP BY ip HAVING users >= 2 ORDER BY users DESC LIMIT 30`, Date.now() - 30 * DAY);
    return { items: rows.map((r) => ({ ...r, ruleName: RULE_NAMES[r.rule] || r.rule })), winners: top, sharedIps };
  },

  alertResolve({ id, note = '', actor, unfreeze = false }) {
    const a = this.one('SELECT * FROM alerts WHERE id = ?', id);
    if (!a) fail('Тревога не найдена');
    this.run("UPDATE alerts SET status = 'resolved', resolved = ?, note = ? WHERE id = ?", Date.now(), clip(note, 200), id);
    if (unfreeze) this.run('UPDATE users SET frozen = 0 WHERE id = ?', a.user);
    this.audit(actor, 'alert.resolve', a.user, { alert: id, rule: a.rule }, { unfreeze }, note);
    return { ok: true };
  },

  // Вывод: правила антифрода и автозадержка. Возвращает причину ручной проверки или ''.
  withdrawRisk(u, amount) {
    const cfg = this.cfg();
    const f = cfg.fraud;
    const now = Date.now();
    const reasons = [];
    if (cfg.newAccountWithdrawHours > 0 && now - u.created < cfg.newAccountWithdrawHours * HOUR) reasons.push(`аккаунту меньше ${cfg.newAccountWithdrawHours} ч`);
    const day = this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM withdrawals WHERE user = ? AND ts > ? AND status NOT IN ('failed', 'rejected')", u.id, now - DAY).s;
    if (day + amount > f.withdrawDay) {
      reasons.push(`выводы за сутки ${fmt(day + amount)} $`);
      this.flag(u.id, 'withdraw_day', `за сутки ${fmt(day + amount)} $ (порог ${fmt(f.withdrawDay)} $)`);
    }
    const dep = this.one("SELECT ts, amount FROM deposits WHERE user = ? AND status = 'paid' ORDER BY ts DESC LIMIT 1", u.id);
    if (dep && now - dep.ts < f.quickOutMinutes * 60_000) {
      const played = this.one('SELECT COALESCE(SUM(stake), 0) AS s FROM game_players WHERE user = ? AND ts > ?', u.id, dep.ts).s;
      if (played < dep.amount) {
        reasons.push('вывод сразу после пополнения');
        this.flag(u.id, 'quick_out', `пополнил ${fmt(dep.amount)} $, через ${Math.round((now - dep.ts) / 60_000)} мин выводит ${fmt(amount)} $, сыграл на ${fmt(played)} $`);
      }
    }
    if (u.watch) reasons.push('игрок под наблюдением');
    if (this.one("SELECT 1 AS x FROM alerts WHERE user = ? AND status = 'open'", u.id)) reasons.push('есть открытые тревоги антифрода');
    return reasons.join('; ');
  },

  // После партии: записи игроков, честность, правила антифрода.
  afterSettle({ ref, order, held, prize, draw, pot }) {
    const now = Date.now();
    const n = order.length;
    order.forEach((id, i) => this.run('INSERT OR IGNORE INTO game_players (ref, user, place, n, stake, prize, ts) VALUES (?, ?, ?, ?, ?, ?, ?)', ref, id, draw ? -1 : i, n, held[id] ?? 0, prize[id] ?? 0, now));
    if (!(pot > 0) || order.some((id) => this.isStaff(id))) return; // игры администрации антифрод не проверяет
    const f = this.cfg().fraud;
    const winner = draw ? null : order[0];
    if (winner != null) {
      const last = this.all('SELECT place FROM game_players WHERE user = ? AND stake > 0 ORDER BY ts DESC LIMIT ?', winner, f.winStreak);
      if (last.length >= f.winStreak && last.every((g) => g.place === 0)) this.flag(winner, 'win_streak', `${f.winStreak} платных побед подряд`);
      const w = this.one('SELECT created FROM users WHERE id = ?', winner);
      if (w && now - w.created < f.newAccountHours * HOUR && pot >= f.bigPot) this.flag(winner, 'big_win_new', `аккаунту ${Math.round((now - w.created) / HOUR)} ч, выиграл банк ${fmt(pot)} $`);
    }
    // связанные аккаунты: общий IP у игроков одного стола
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const both = this.one('SELECT a.ip FROM ips a JOIN ips b ON a.ip = b.ip WHERE a.user = ? AND b.user = ? LIMIT 1', order[i], order[j]);
        if (both) {
          this.flag(order[i], 'linked_match', `за одним столом с ${order[j]}, общий IP ${both.ip}, партия ${ref}`);
          this.flag(order[j], 'linked_match', `за одним столом с ${order[i]}, общий IP ${both.ip}, партия ${ref}`);
        }
      }
    }
  },

  // ---- карточка игрока: правки и санкции ----
  userEdit({ id, patch = {}, actor }) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) fail('Игрок не найден');
    const next = {};
    if ('watch' in patch) next.watch = patch.watch ? 1 : 0;
    if ('frozen' in patch) next.frozen = patch.frozen ? 1 : 0;
    if ('note' in patch) next.note = clip(patch.note, 500);
    const keys = Object.keys(next);
    if (!keys.length) return { ok: true };
    this.run(`UPDATE users SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...keys.map((k) => next[k]), id);
    this.audit(actor, 'user.edit', id, Object.fromEntries(keys.map((k) => [k, u[k]])), next, patch.reason || '');
    return { ok: true };
  },

  // Лестница санкций: предупреждение → лимит ставок → запрет бустов → временный бан → бан. clear — снять всё.
  async sanction({ id, kind, value = 0, note = '', actor }) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) fail('Игрок не найден');
    const before = { warns: u.warns, max_stake: u.max_stake, no_boosts: u.no_boosts, ban_until: u.ban_until, banned: u.banned, mute_until: u.mute_until };
    const roles = actor?.roles;
    if (Array.isArray(roles) && !roles.includes('owner') && !roles.includes('players')) { // модератор: только мягкие меры
      if (!['warn', 'mute', 'unmute', 'tempban'].includes(kind)) fail('Модератору доступны предупреждение, запрет чата и бан до 72 часов');
      if (kind === 'tempban' && Number(value) > 72) fail('Модератор может забанить не больше чем на 72 часа');
    }
    if (this.isStaff(id) && !roles?.includes('owner')) fail('Санкции к администрации — только у владельца');
    let msg = '';
    if (kind === 'warn') {
      this.run('UPDATE users SET warns = warns + 1 WHERE id = ?', id);
      msg = `⚠️ Предупреждение от администрации${note ? `: ${note}` : ''}. Повторное нарушение приведёт к ограничениям.`;
    } else if (kind === 'limit') {
      const v = Number(value);
      if (!Number.isInteger(v) || v < 0) fail('Укажите лимит ставки');
      this.run('UPDATE users SET max_stake = ? WHERE id = ?', v, id);
      msg = v ? `Для вашего аккаунта установлен лимит ставки ${fmt(v)} $.` : '';
    } else if (kind === 'noboost') {
      this.run('UPDATE users SET no_boosts = 1 WHERE id = ?', id);
      msg = 'Бусты для вашего аккаунта отключены администрацией.';
    } else if (kind === 'tempban') {
      const hours = Number(value);
      if (!(hours > 0)) fail('Укажите срок в часах');
      this.run('UPDATE users SET ban_until = ? WHERE id = ?', Date.now() + hours * HOUR, id);
      msg = `⛔ Аккаунт заблокирован на ${hours} ч${note ? `: ${note}` : ''}.`;
    } else if (kind === 'ban') {
      this.run('UPDATE users SET banned = 1 WHERE id = ?', id);
      msg = `⛔ Аккаунт заблокирован${note ? `: ${note}` : ''}.`;
    } else if (kind === 'mute') {
      const hours = Number(value);
      if (!(hours > 0)) fail('Укажите срок в часах');
      this.run('UPDATE users SET mute_until = ? WHERE id = ?', Date.now() + hours * HOUR, id);
      msg = `🔇 Вам запрещено писать в чаты на ${hours} ч${note ? `: ${note}` : ''}.`;
    } else if (kind === 'unmute') {
      this.run('UPDATE users SET mute_until = 0 WHERE id = ?', id);
      msg = 'Запрет на чат снят.';
    } else if (kind === 'clear') {
      this.run('UPDATE users SET max_stake = 0, no_boosts = 0, ban_until = 0, banned = 0, mute_until = 0 WHERE id = ?', id);
      msg = 'Ограничения с вашего аккаунта сняты.';
    } else fail('Неизвестная санкция');
    this.run('INSERT INTO sanctions (ts, user, kind, value, note, actor) VALUES (?, ?, ?, ?, ?, ?)', Date.now(), id, kind, Number(value) || 0, clip(note, 300), Number(actor?.id || 0));
    const a = this.one('SELECT warns, max_stake, no_boosts, ban_until, banned, mute_until FROM users WHERE id = ?', id);
    this.audit(actor, `sanction.${kind}`, id, before, a, note);
    if (msg) await sendMessage(this.env, id, msg);
    return { ok: true };
  },

  // ---- жалобы ----
  complain({ author, user, reason, text = '', ref = '' }) {
    if (!author?.id || !user || author.id === user) fail('Некорректная жалоба');
    if (this.one('SELECT 1 AS x FROM complaints WHERE author = ? AND user = ? AND ts > ?', author.id, user, Date.now() - HOUR)) return { ok: true, already: true };
    this.touch(author);
    this.run('INSERT INTO complaints (ts, author, user, reason, text, ref) VALUES (?, ?, ?, ?, ?, ?)', Date.now(), author.id, user, clip(reason, 40), clip(text, 500), clip(ref, 80));
    return { ok: true };
  },

  complaintList({ status = 'open' }) {
    return {
      items: this.all(`SELECT c.*, a.name AS author_name, u.name AS user_name, (SELECT COUNT(*) FROM complaints x WHERE x.user = c.user) AS total
        FROM complaints c LEFT JOIN users a ON a.id = c.author LEFT JOIN users u ON u.id = c.user ${status === 'all' ? '' : 'WHERE c.status = ?'} ORDER BY c.id DESC LIMIT 200`, ...(status === 'all' ? [] : [status])),
    };
  },

  complaintResolve({ id, resolution = '', actor }) {
    const c = this.one('SELECT * FROM complaints WHERE id = ?', id);
    if (!c) fail('Жалоба не найдена');
    this.run("UPDATE complaints SET status = 'closed', resolution = ? WHERE id = ?", clip(resolution, 300), id);
    this.audit(actor, 'complaint.close', c.user, { complaint: id }, { status: 'closed' }, resolution);
    return { ok: true };
  },

  // ---- поддержка: сообщения боту превращаются в обращения ----
  ticketIn({ user, text = '', file = '', kind = '' }) {
    this.touch(user);
    const now = Date.now();
    let t = this.one("SELECT * FROM tickets WHERE user = ? AND status != 'closed' ORDER BY id DESC LIMIT 1", user.id);
    const isNew = !t;
    if (!t) {
      this.run('INSERT INTO tickets (user, status, ts, updated, last) VALUES (?, ?, ?, ?, ?)', user.id, 'open', now, now, '');
      t = this.one('SELECT * FROM tickets WHERE user = ? ORDER BY id DESC LIMIT 1', user.id);
    }
    const docs = !!file && ['photo', 'document'].includes(kind);
    this.run('INSERT INTO ticket_msgs (ticket, ts, admin, text, file, kind) VALUES (?, ?, 0, ?, ?, ?)', t.id, now, clip(text, 2000), clip(file, 300), clip(kind, 20));
    this.run("UPDATE tickets SET status = 'open', updated = ?, last = ?, kyc = MAX(kyc, ?) WHERE id = ?", now, clip(text || (docs ? '📎 файл' : ''), 200), docs ? 1 : 0, t.id);
    if (isNew) this.tellOwner(`💬 Новое обращение #${t.id} от ${user.name} (${user.id}): ${clip(text || (docs ? 'файл' : ''), 200)}`);
    return { ok: true, ticket: t.id, isNew };
  },

  ticketList({ status = 'open', category = '', mine = false, actor }) {
    const where = [];
    const args = [];
    if (status !== 'all') { where.push('t.status = ?'); args.push(status); }
    if (category) { where.push('t.category = ?'); args.push(String(category)); }
    if (mine) { where.push('t.assignee = ?'); args.push(Number(actor?.id || 0)); }
    return {
      items: this.all(`SELECT t.*, u.name FROM tickets t LEFT JOIN users u ON u.id = t.user ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY t.updated DESC LIMIT 200`, ...args),
      counts: Object.fromEntries(this.all("SELECT category, COUNT(*) AS c FROM tickets WHERE status = 'open' GROUP BY category").map((r) => [r.category, r.c])),
      replies: this.cfg().replies,
    };
  },

  ticketView({ id }) {
    const t = this.one('SELECT t.*, u.name, u.balance FROM tickets t LEFT JOIN users u ON u.id = t.user WHERE t.id = ?', id);
    if (!t) fail('Обращение не найдено');
    return { ticket: t, messages: this.all('SELECT * FROM ticket_msgs WHERE ticket = ? ORDER BY id', id), replies: this.cfg().replies };
  },

  async ticketReply({ id, text, actor, close = false }) {
    const t = this.one('SELECT * FROM tickets WHERE id = ?', id);
    if (!t) fail('Обращение не найдено');
    const msg = String(text || '').trim();
    if (!msg) fail('Напишите ответ');
    const r = await sendMessage(this.env, t.user, `💬 Поддержка Durak Master${t.src === 'app' ? ` (обращение №${t.id})` : ''}:\n${msg}`);
    if (!r.ok && t.src !== 'app') fail(`Telegram не доставил ответ: ${r.description || 'ошибка'}`); // из приложения ответ увидят и там
    this.run('UPDATE tickets SET unread = unread + 1 WHERE id = ?', id);
    if (!t.assignee) this.run('UPDATE tickets SET assignee = ?, assignee_name = ? WHERE id = ?', Number(actor?.id || 0), clip(actor?.name, 40), id);
    this.run('INSERT INTO ticket_msgs (ticket, ts, admin, text) VALUES (?, ?, 1, ?)', id, Date.now(), clip(msg, 2000));
    this.run('UPDATE tickets SET status = ?, updated = ? WHERE id = ?', close ? 'closed' : 'answered', Date.now(), id);
    this.audit(actor, 'ticket.reply', t.user, null, { ticket: id }, clip(msg, 200));
    return { ok: true };
  },

  ticketClose({ id, actor }) {
    this.run("UPDATE tickets SET status = 'closed', updated = ? WHERE id = ?", Date.now(), id);
    this.audit(actor, 'ticket.close', '', null, { ticket: id });
    return { ok: true };
  },

  // ---- промокоды ----
  promoCreate({ code, amount, maxUses = 1, days = 0, note = '', reward = '', actor }) {
    const c = String(code || '').trim().toUpperCase() || [...crypto.getRandomValues(new Uint8Array(6))].map((b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
    if (!/^[A-Z0-9_-]{3,24}$/.test(c)) fail('Код: 3–24 символа, латиница, цифры, - и _');
    if (reward && !PROMO_REWARDS[reward]) fail('Неизвестная награда');
    if (!(reward && amount === 0) && (!Number.isInteger(amount) || amount < 10_000 || amount > 1000 * MICRO)) fail('Бонус от 0.01 до 1000 $');
    const uses = Math.max(1, Math.min(Number(maxUses) || 1, 1_000_000));
    if (this.one('SELECT 1 AS x FROM promos WHERE code = ?', c)) fail('Такой код уже есть');
    const expires = Number(days) > 0 ? Date.now() + Number(days) * DAY : 0;
    this.run('INSERT INTO promos (code, amount, max_uses, expires, created, note) VALUES (?, ?, ?, ?, ?, ?)', c, amount, uses, expires, Date.now(), clip(note, 120));
    if (reward) this.run('INSERT INTO promo_items (code, reward) VALUES (?, ?)', c, reward);
    this.audit(actor, 'promo.create', c, null, { reward, amount, maxUses: uses, expires }, note);
    return { code: c };
  },

  promoList() {
    return { rewards: Object.entries(PROMO_REWARDS).map(([id, r]) => ({ id, title: r.title })), items: this.all(`SELECT p.*, (SELECT reward FROM promo_items i WHERE i.code = p.code) AS reward, (SELECT COUNT(DISTINCT pu.user) FROM promo_uses pu JOIN game_players g ON g.user = pu.user AND g.ts > pu.ts AND g.stake > 0 WHERE pu.code = p.code) AS played
      FROM promos p ORDER BY created DESC LIMIT 200`) };
  },

  promoToggle({ code, active, actor }) {
    this.run('UPDATE promos SET active = ? WHERE code = ?', active ? 1 : 0, code);
    this.audit(actor, 'promo.toggle', code, null, { active: !!active });
    return { ok: true };
  },

  redeem({ user, code }) {
    const cfg = this.cfg();
    if (!cfg.features.promo) fail('Промокоды сейчас недоступны');
    const c = String(code || '').trim().toUpperCase();
    this.touch(user);
    return this.tx(() => {
      const u = this.one('SELECT * FROM users WHERE id = ?', user.id);
      const why = this.blockReason(u, 'play');
      if (why) fail(why);
      const p = this.one('SELECT * FROM promos WHERE code = ?', c);
      if (!p || !p.active) fail('Такого промокода нет');
      if (p.expires && p.expires < Date.now()) fail('Срок промокода истёк');
      if (p.uses >= p.max_uses) fail('Промокод закончился');
      if (this.one('SELECT 1 AS x FROM promo_uses WHERE code = ? AND user = ?', c, user.id)) fail('Вы уже использовали этот промокод');
      this.run('INSERT INTO promo_uses (code, user, ts) VALUES (?, ?, ?)', c, user.id, Date.now());
      this.run('UPDATE promos SET uses = uses + 1 WHERE code = ?', c);
      const reward = PROMO_REWARDS[this.one('SELECT reward FROM promo_items WHERE code = ?', c)?.reward];
      for (const it of reward?.items || []) this.run("INSERT OR IGNORE INTO inventory (user, item, ts, src) VALUES (?, ?, ?, 'promo')", user.id, it, Date.now());
      this.run('UPDATE users SET balance = balance + ?, bonus = bonus + ? WHERE id = ?', p.amount, p.amount, user.id);
      if (p.amount) {
        this.logTx(user.id, 'promo', p.amount, c);
        this.run('INSERT INTO revenue (ts, kind, amount, ref) VALUES (?, ?, ?, ?)', Date.now(), 'promo', -p.amount, c); // расход на бонусы — минус в P&L
      }
      return { ok: true, amount: p.amount, reward: reward?.title || '', balance: this.one('SELECT balance FROM users WHERE id = ?', user.id).balance };
    });
  },

  // ---- отчёты ----
  providerCostByDay(since) {
    const cfg = this.cfg();
    const out = {};
    for (const prov of ['cryptobot', 'xrocket']) {
      const c = cfg.providerCost[prov] || {};
      for (const r of this.all(`SELECT ${sqlDay('ts')} AS day, SUM(amount) AS s FROM deposits WHERE provider = ? AND status = 'paid' AND ts > ? GROUP BY day`, prov, since)) out[r.day] = (out[r.day] || 0) + Math.round((r.s * (c.depositPct || 0)) / 100);
      for (const r of this.all(`SELECT ${sqlDay('done')} AS day, COUNT(*) AS c FROM withdrawals WHERE provider = ? AND status = 'done' AND done > ? GROUP BY day`, prov, since)) out[r.day] = (out[r.day] || 0) + r.c * (c.withdrawFixed || 0);
    }
    return out;
  },

  pnl({ days = 30 }) {
    const d = Math.min(Math.max(Number(days) || 30, 1), 366);
    const since = Date.now() - d * DAY;
    const rows = {};
    for (const r of this.all(`SELECT ${sqlDay('ts')} AS day, kind, SUM(amount) AS s FROM revenue WHERE ts > ? GROUP BY day, kind`, since)) (rows[r.day] ||= { day: r.day })[r.kind] = r.s;
    const cost = this.providerCostByDay(since);
    for (const [day, v] of Object.entries(cost)) (rows[day] ||= { day }).cost = v;
    for (const r of this.all(`SELECT ${sqlDay('ts')} AS day, SUM(amount) AS s FROM deposits WHERE status = 'paid' AND ts > ? GROUP BY day`, since)) (rows[r.day] ||= { day: r.day }).deposits = r.s;
    for (const r of this.all(`SELECT ${sqlDay('done')} AS day, SUM(amount) AS s FROM withdrawals WHERE status = 'done' AND done > ? GROUP BY day`, since)) (rows[r.day] ||= { day: r.day }).withdrawals = r.s;
    const list = Object.values(rows).map((r) => {
      const x = { day: r.day, rake: r.rake || 0, boost: r.boost || 0, shop: r.shop || 0, deposit_fee: r.deposit_fee || 0, withdraw_fee: r.withdraw_fee || 0, promo: r.promo || 0, cost: r.cost || 0, deposits: r.deposits || 0, withdrawals: r.withdrawals || 0 };
      x.net = x.rake + x.boost + x.shop + x.deposit_fee + x.withdraw_fee + x.promo - x.cost;
      return x;
    }).sort((a, b) => b.day.localeCompare(a.day));
    const sum = (k) => list.reduce((a, r) => a + r[k], 0);
    return { days: list, total: Object.fromEntries(['rake', 'boost', 'shop', 'deposit_fee', 'withdraw_fee', 'promo', 'cost', 'net', 'deposits', 'withdrawals'].map((k) => [k, sum(k)])) };
  },

  // Главный экран: заработали, играют, уходят, платят, ломают.
  dash() {
    const now = Date.now();
    const today = dayOf(now);
    const daysAgo = (n) => dayOf(now - n * DAY);
    const rev = (since) => this.one('SELECT COALESCE(SUM(amount), 0) AS s FROM revenue WHERE ts > ?', since).s;
    const cost = (since) => Object.values(this.providerCostByDay(since)).reduce((a, b) => a + b, 0);
    const money = Object.fromEntries([['day', DAY], ['week', 7 * DAY], ['month', 30 * DAY]].map(([k, ms]) => [k, { revenue: rev(now - ms), net: rev(now - ms) - cost(now - ms) }]));
    const NS = 'user NOT IN (SELECT id FROM users WHERE staff = 1)'; // администрация в статистике не учитывается
    const dau = this.one(`SELECT COUNT(*) AS c FROM activity WHERE day = ? AND ${NS}`, today).c;
    const wau = this.one(`SELECT COUNT(DISTINCT user) AS c FROM activity WHERE day >= ? AND ${NS}`, daysAgo(6)).c;
    const mau = this.one(`SELECT COUNT(DISTINCT user) AS c FROM activity WHERE day >= ? AND ${NS}`, daysAgo(29)).c;
    const dauSeries = this.all(`SELECT day, COUNT(*) AS v FROM activity WHERE day >= ? AND ${NS} GROUP BY day ORDER BY day`, daysAgo(13));
    const g24 = this.one("SELECT COUNT(*) AS games, COALESCE(AVG(n), 0) AS players, COALESCE(AVG(CASE WHEN stake > 0 THEN stake END), 0) AS stake, COALESCE(SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END), 0) AS cancelled FROM games WHERE ts > ?", now - DAY);
    // удержание: доля зарегистрировавшихся в день D, кто заходил в день D+k
    const users = this.all('SELECT id, created FROM users WHERE created > ? AND staff = 0', now - 60 * DAY);
    const seen = new Set(this.all('SELECT day, user FROM activity WHERE day >= ?', daysAgo(61)).map((r) => `${r.user}:${r.day}`));
    const retention = {};
    for (const k of [1, 7, 30]) {
      const base = users.filter((u) => now - u.created >= k * DAY);
      const back = base.filter((u) => seen.has(`${u.id}:${dayOf(u.created + k * DAY)}`)).length;
      retention[`d${k}`] = { base: base.length, pct: base.length ? Math.round((back / base.length) * 1000) / 10 : null };
    }
    // отток после победы или поражения: у ушедших (неделю нет визитов) — чем кончилась последняя партия
    const churn = this.one(`SELECT SUM(CASE WHEN g.place = 0 THEN 1 ELSE 0 END) AS afterWin, SUM(CASE WHEN g.place = g.n - 1 THEN 1 ELSE 0 END) AS afterLoss, COUNT(*) AS total
      FROM game_players g JOIN (SELECT user, MAX(ts) AS ts FROM game_players GROUP BY user) l ON l.user = g.user AND l.ts = g.ts JOIN users u ON u.id = g.user WHERE u.last_seen < ? AND u.staff = 0`, now - 7 * DAY);
    const totalUsers = this.one('SELECT COUNT(*) AS c FROM users WHERE staff = 0').c;
    const payers = this.one(`SELECT COUNT(DISTINCT user) AS c, COALESCE(AVG(amount), 0) AS avg FROM deposits WHERE status = 'paid' AND ${NS}`);
    const payersPlayed = this.one(`SELECT COUNT(DISTINCT d.user) AS c FROM deposits d JOIN game_players g ON g.user = d.user AND g.stake > 0 WHERE d.status = 'paid' AND d.${NS}`).c;
    const dau7 = this.one(`SELECT COUNT(*) * 1.0 / 7 AS v FROM activity WHERE day >= ? AND ${NS}`, daysAgo(6)).v || 0;
    const revTotal = this.one('SELECT COALESCE(SUM(amount), 0) AS s FROM revenue').s;
    return {
      money, dau, wau, mau, dauSeries,
      games24: { games: g24.games, perHour: Math.round((g24.games / 24) * 10) / 10, avgPlayers: Math.round(g24.players * 10) / 10, avgStake: Math.round(g24.stake), cancelledPct: g24.games ? Math.round((g24.cancelled / g24.games) * 1000) / 10 : 0 },
      retention, churn: { afterWin: churn.afterWin || 0, afterLoss: churn.afterLoss || 0, total: churn.total || 0 },
      pay: { users: totalUsers, payers: payers.c, conversion: totalUsers ? Math.round((payers.c / totalUsers) * 1000) / 10 : 0, avgDeposit: Math.round(payers.avg),
        depositToPlay: payers.c ? Math.round((payersPlayed / payers.c) * 1000) / 10 : 0, arpdau: dau7 ? Math.round(rev(now - 7 * DAY) / 7 / dau7) : 0, ltv: totalUsers ? Math.round(revTotal / totalUsers) : 0 },
      cohorts: this.cohorts(),
    };
  },

  // Когорты по неделе регистрации: сколько пришло, сколько возвращалось в следующие недели, сколько принесли.
  cohorts() {
    const now = Date.now();
    const WEEK = 7 * DAY;
    const users = this.all('SELECT id, created FROM users WHERE created > ? AND staff = 0', now - 8 * WEEK);
    const act = this.all('SELECT day, user FROM activity WHERE day >= ?', dayOf(now - 9 * WEEK));
    const byUser = new Map();
    for (const a of act) (byUser.get(a.user) || byUser.set(a.user, []).get(a.user)).push(Date.parse(`${a.day}T00:00:00Z`) - MSK);
    const revenue = new Map();
    for (const r of this.all(`SELECT user, SUM(v) AS v FROM (
        SELECT user, price AS v FROM boosts UNION ALL
        SELECT user, fee AS v FROM deposits WHERE status = 'paid' UNION ALL
        SELECT user, fee AS v FROM withdrawals WHERE status = 'done' UNION ALL
        SELECT gp.user AS user, g.rake / g.n AS v FROM game_players gp JOIN games g ON g.ref = gp.ref WHERE g.rake > 0
      ) GROUP BY user`)) revenue.set(r.user, r.v);
    const weeks = [];
    for (let w = 7; w >= 0; w--) {
      const start = now - (w + 1) * WEEK;
      const members = users.filter((u) => u.created > start && u.created <= start + WEEK);
      const back = [1, 2, 3, 4].map((k) => {
        if (start + (k + 1) * WEEK > now + WEEK) return null;
        const n = members.filter((u) => (byUser.get(u.id) || []).some((t) => t >= u.created + k * WEEK && t < u.created + (k + 1) * WEEK)).length;
        return members.length ? Math.round((n / members.length) * 100) : 0;
      });
      weeks.push({ week: dayOf(start), users: members.length, back, revenue: members.reduce((a, u) => a + (revenue.get(u.id) || 0), 0) });
    }
    return weeks;
  },

  // Экономика бустов и проверка отката: помогают ли купленные откаты выигрывать больше, чем стоят.
  boostEcon() {
    const now = Date.now();
    const kinds = this.all(`SELECT kind, COUNT(*) AS count, COALESCE(SUM(price), 0) AS sum, COALESCE(AVG(price), 0) AS avg,
      COALESCE(SUM(CASE WHEN ts > ? THEN price ELSE 0 END), 0) AS day, COALESCE(SUM(CASE WHEN ts > ? THEN price ELSE 0 END), 0) AS week FROM boosts GROUP BY kind`, now - DAY, now - 7 * DAY);
    const rake = this.one("SELECT COALESCE(SUM(amount), 0) AS s FROM revenue WHERE kind = 'rake'").s;
    const total = kinds.reduce((a, k) => a + k.sum, 0);
    const paidPlayers = this.one('SELECT COUNT(DISTINCT user) AS c FROM game_players WHERE stake > 0').c;
    const buyers = this.one('SELECT COUNT(DISTINCT user) AS c FROM boosts').c;
    const byTier = this.all('SELECT g.stake * g.n AS pot, b.kind, COUNT(*) AS c, AVG(b.price) AS avg FROM boosts b JOIN games g ON g.ref = b.ref GROUP BY pot, b.kind ORDER BY pot');
    // откат: победы и итог у игроков в партиях с купленным откатом против партий без него
    const undo = this.one(`SELECT COUNT(*) AS games, SUM(CASE WHEN gp.place = 0 THEN 1 ELSE 0 END) AS wins, SUM(gp.prize - gp.stake) AS net,
        (SELECT COALESCE(SUM(price), 0) FROM boosts b2 WHERE b2.kind = 'undo') AS paid
      FROM game_players gp WHERE gp.stake > 0 AND EXISTS (SELECT 1 FROM boosts b WHERE b.ref = gp.ref AND b.user = gp.user AND b.kind = 'undo')`);
    const base = this.one(`SELECT COUNT(*) AS games, SUM(CASE WHEN gp.place = 0 THEN 1 ELSE 0 END) AS wins, AVG(gp.n) AS n
      FROM game_players gp WHERE gp.stake > 0 AND NOT EXISTS (SELECT 1 FROM boosts b WHERE b.ref = gp.ref AND b.user = gp.user AND b.kind = 'undo')`);
    const rate = (r) => (r.games ? Math.round((r.wins / r.games) * 1000) / 10 : null);
    return {
      kinds, total, shareOfRake: rake ? Math.round((total / rake) * 1000) / 10 : null, buyersPct: paidPlayers ? Math.round((buyers / paidPlayers) * 1000) / 10 : null, buyers, paidPlayers, byTier,
      undo: { games: undo.games || 0, winRate: rate(undo), net: undo.net || 0, paid: undo.paid || 0, baseGames: base.games || 0, baseWinRate: rate(base) },
    };
  },

  gamesList({ user = 0, limit = 50, ref = '' }) {
    const lim = Math.min(Math.max(Number(limit) || 50, 1), 200);
    const games = ref ? this.all('SELECT * FROM games WHERE ref = ?', ref)
      : user ? this.all('SELECT g.* FROM games g JOIN game_players p ON p.ref = g.ref WHERE p.user = ? ORDER BY g.ts DESC LIMIT ?', user, lim)
        : this.all('SELECT * FROM games ORDER BY ts DESC LIMIT ?', lim);
    if (!games.length) return { items: [] };
    const refs = games.map((g) => g.ref);
    const ph = refs.map(() => '?').join(',');
    const players = this.all(`SELECT gp.*, u.name FROM game_players gp LEFT JOIN users u ON u.id = gp.user WHERE gp.ref IN (${ph}) ORDER BY gp.place`, ...refs);
    const boosts = this.all(`SELECT ref, user, kind, price FROM boosts WHERE ref IN (${ph})`, ...refs);
    const flags = this.all(`SELECT * FROM alerts WHERE info LIKE '%партия %' ORDER BY id DESC LIMIT 500`);
    return {
      items: games.map((g) => ({
        ...g, players: players.filter((p) => p.ref === g.ref), boosts: boosts.filter((b) => b.ref === g.ref),
        suspicious: flags.some((f) => f.info.includes(g.ref)),
      })),
    };
  },

  // ---- честность раздач ----
  async rng() {
    // 1) синтетика: 3000 колод по 36 карт — на каждой позиции каждая карта должна встречаться одинаково часто
    const N = 3000;
    const firstCard = new Array(36).fill(0);
    const trumpSuit = [0, 0, 0, 0];
    const SUITS = ['S', 'H', 'D', 'C'];
    const order = await fairDeck('reference', 36);
    for (let i = 0; i < N; i++) {
      const d = await fairDeck(newSeed(), 36);
      firstCard[order.indexOf(d[0])] += 1;
      trumpSuit[SUITS.indexOf(d[35][1])] += 1;
    }
    // 2) настоящие партии: колоды восстанавливаются из раскрытых зёрен
    const real = this.all("SELECT ref, seed, commit_hash, deck_size FROM games WHERE seed != '' ORDER BY ts DESC LIMIT 400");
    const realTrump = [0, 0, 0, 0];
    let bad = 0;
    for (const g of real) {
      const d = await fairDeck(g.seed, g.deck_size || 36);
      realTrump[SUITS.indexOf(d.at(-1)[1])] += 1;
      if ((await sha256hex(g.seed)) !== g.commit_hash) bad += 1;
    }
    return {
      synthetic: { decks: N, firstCard: chiSquare(firstCard), trumpSuit: { ...chiSquare(trumpSuit), counts: trumpSuit } },
      real: { games: real.length, trumpSuit: { ...chiSquare(realTrump), counts: realTrump }, commitMismatch: bad },
      note: 'p-значение ниже 0.01 — повод насторожиться; при честной тасовке оно обычно между 0.05 и 1.',
    };
  },

  // ---- сверка пополнений с кошельками ----
  async recon() {
    const rows = this.all('SELECT * FROM deposits WHERE ts > ? ORDER BY ts DESC LIMIT 60', Date.now() - 7 * DAY);
    const out = [];
    for (const d of rows) {
      const p = this.pay[d.provider];
      if (!p?.invoiceInfo) continue;
      let info;
      try {
        info = await p.invoiceInfo(d.ext_id);
      } catch (e) {
        out.push({ ...d, problem: 'error', info: e.message });
        continue;
      }
      if (info.amount != null) this.run('UPDATE deposits SET paid_amount = ? WHERE id = ?', info.status === 'paid' ? info.amount : -1, d.id);
      let problem = '';
      if (info.status === 'paid' && d.status !== 'paid') problem = 'not_credited';
      else if (info.status !== 'paid' && d.status === 'paid') problem = 'credited_unpaid';
      else if (info.status === 'paid' && info.amount != null && info.amount !== d.amount) problem = 'amount';
      out.push({ id: d.id, ts: d.ts, user: d.user, provider: d.provider, amount: d.amount, credited: d.status === 'paid' ? d.amount - d.fee : 0, status: d.status, provider_status: info.status, provider_amount: info.amount, problem });
    }
    return { items: out, problems: out.filter((x) => x.problem).length };
  },

  // ---- kill switch ----
  kill({ on, reason = '', actor }) {
    const cfg = this.cfg();
    const next = { on: !!on, reason: clip(reason, 200) };
    const stored = JSON.parse(this.setting('cfg') || '{}');
    this.setSetting('cfg', JSON.stringify({ ...stored, kill: next }));
    this.audit(actor, 'kill', '', cfg.kill, next, reason);
    this.tellOwner(next.on ? `🛑 Включена «пауза всего»${next.reason ? `: ${next.reason}` : ''} (${actor?.name || ''})` : `▶️ «Пауза всего» снята (${actor?.name || ''})`);
    return { kill: next };
  },

  // ---- очистка данных, экспорт, откат базы ----
  counts() {
    const c = (q) => this.one(q).c;
    return {
      plog: c('SELECT COUNT(*) AS c FROM plog'), audit: c('SELECT COUNT(*) AS c FROM audit'), alerts: c("SELECT COUNT(*) AS c FROM alerts WHERE status = 'resolved'"),
      tickets: c("SELECT COUNT(*) AS c FROM tickets WHERE status = 'closed'"), complaints: c("SELECT COUNT(*) AS c FROM complaints WHERE status = 'closed'"),
      games: c('SELECT COUNT(*) AS c FROM games'), revenue: c('SELECT COUNT(*) AS c FROM revenue'), tx: c('SELECT COUNT(*) AS c FROM tx'),
      deposits: c("SELECT COUNT(*) AS c FROM deposits WHERE status != 'pending'"), withdrawals: c("SELECT COUNT(*) AS c FROM withdrawals WHERE status IN ('done', 'failed', 'rejected')"),
      topups: c("SELECT COUNT(*) AS c FROM topups WHERE status != 'pending'"), activity: c('SELECT COUNT(*) AS c FROM activity') + c('SELECT COUNT(*) AS c FROM ips'),
      promos: c('SELECT COUNT(*) AS c FROM promos WHERE active = 0 OR (expires > 0 AND expires < strftime(\'%s\',\'now\') * 1000) OR uses >= max_uses'),
      broadcast: this.job() ? 1 : 0, sanctions: c('SELECT COUNT(*) AS c FROM sanctions'),
      replays: c('SELECT COUNT(*) AS c FROM replays'), cups: c("SELECT COUNT(*) AS c FROM cups WHERE status IN ('done', 'cancelled')"), reflog: c('SELECT COUNT(*) AS c FROM referral_log'),
      ratings: c('SELECT COUNT(*) AS c FROM ratings'), chartsOnly: 0,
    };
  },

  // Удаляет выбранные категории. Балансы, заморозки ставок и незавершённые операции не трогаются никогда.
  async wipe({ what = [], confirm, actor, code }) {
    if (confirm !== 'ОЧИСТИТЬ') fail('Для очистки введите слово ОЧИСТИТЬ');
    const list = [...new Set(what)].filter((w) => WIPE[w]);
    if (!list.length) fail('Выберите, что очистить');
    await this.needCode(actor, 'a.wipe', code);
    const before = this.counts();
    this.tx(() => { for (const w of list) for (const q of WIPE[w]) this.run(q); });
    if (list.includes('broadcast')) this.run("DELETE FROM settings WHERE key = 'bcast'");
    this.audit(actor, 'data.wipe', '', Object.fromEntries(list.map((w) => [w, before[w]])), Object.fromEntries(list.map((w) => [w, 0])), list.join(', '));
    return { ok: true, counts: this.counts() };
  },

  // Игрок: сбросить статистику, очистить историю или удалить совсем (только с нулевым балансом).
  async userWipe({ id, what, actor, code }) {
    const u = this.one('SELECT * FROM users WHERE id = ?', id);
    if (!u) fail('Игрок не найден');
    await this.needCode(actor, 'a.userWipe', code);
    if (what === 'stats') {
      this.run('UPDATE users SET games = 0, wins = 0, losses = 0, draws = 0, turnover = 0, won = 0, best = 0 WHERE id = ?', id);
      this.run('DELETE FROM game_players WHERE user = ?', id);
    } else if (what === 'history') {
      this.run('DELETE FROM tx WHERE user = ?', id);
      this.run("DELETE FROM deposits WHERE user = ? AND status != 'pending'", id);
      this.run("DELETE FROM withdrawals WHERE user = ? AND status IN ('done', 'failed', 'rejected')", id);
    } else if (what === 'flags') {
      this.run('DELETE FROM alerts WHERE user = ?', id);
      this.run('DELETE FROM complaints WHERE user = ?', id);
      this.run('UPDATE users SET warns = 0, frozen = 0, watch = 0 WHERE id = ?', id);
    } else if (what === 'delete') {
      if (u.balance || u.held) fail('Сначала обнулите баланс игрока: удалить можно только пустой аккаунт');
      if (this.one("SELECT 1 AS x FROM withdrawals WHERE user = ? AND status IN ('processing', 'review')", id)) fail('У игрока есть незавершённый вывод');
      for (const t of ['tx', 'game_players', 'ips', 'activity', 'alerts', 'complaints', 'sanctions', 'promo_uses']) this.run(`DELETE FROM ${t} WHERE user = ?`, id);
      this.run("DELETE FROM deposits WHERE user = ? AND status != 'pending'", id);
      this.run('DELETE FROM users WHERE id = ?', id);
    } else fail('Неизвестное действие');
    this.audit(actor, `user.wipe.${what}`, id, { balance: u.balance, games: u.games }, null);
    return { ok: true };
  },

  // Резервная копия всей базы (или выбранной таблицы) — файлом владельцу в бота.
  async exportData({ actor, table = '' }) {
    const tables = this.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT IN ('codes', 'secrets')").map((r) => r.name);
    const pick = table ? tables.filter((t) => t === table) : tables;
    if (!pick.length) fail('Нет такой таблицы');
    const data = { exported: new Date().toISOString(), tables: {} };
    for (const t of pick) data.tables[t] = this.all(`SELECT * FROM ${t} LIMIT 100000`);
    const name = `durakmaster-${table || 'backup'}-${dayOf(Date.now())}.json`;
    const r = await tgUpload(this.env, Number(actor?.id || this.env.ADMIN_ID), name, JSON.stringify(data), 'application/json', `Резервная копия: ${pick.length} таблиц`);
    if (!r.ok) fail(`Telegram не принял файл: ${r.description || 'ошибка'}`);
    this.audit(actor, 'data.export', table || 'all', null, { tables: pick.length });
    return { ok: true, tables: pick.length };
  },

  // CSV в бота: P&L по дням или все операции.
  async sendCsv({ actor, kind = 'pnl', days = 90 }) {
    let rows;
    if (kind === 'pnl') rows = this.pnl({ days }).days.map((r) => ({ ...r, ...Object.fromEntries(Object.entries(r).filter(([k]) => k !== 'day').map(([k, v]) => [k, fmt(v)])) }));
    else if (kind === 'tx') rows = this.all('SELECT t.id, datetime(t.ts / 1000, \'unixepoch\') AS time_utc, t.user, u.name, t.kind, t.amount, t.balance, t.ref FROM tx t LEFT JOIN users u ON u.id = t.user WHERE t.ts > ? ORDER BY t.id', Date.now() - days * DAY)
      .map((r) => ({ ...r, amount: fmt(r.amount), balance: fmt(r.balance) }));
    else fail('Неизвестный отчёт');
    if (!rows.length) fail('За этот период данных нет');
    const head = Object.keys(rows[0]);
    const cell = (v) => (/[",;\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? ''));
    const csv = `﻿${[head.join(';'), ...rows.map((r) => head.map((h) => cell(r[h])).join(';'))].join('\n')}`;
    const r = await tgUpload(this.env, Number(actor?.id || this.env.ADMIN_ID), `durakmaster-${kind}-${dayOf(Date.now())}.csv`, csv, 'text/csv', kind === 'pnl' ? 'P&L по дням' : 'Все операции');
    if (!r.ok) fail(`Telegram не принял файл: ${r.description || 'ошибка'}`);
    return { ok: true, rows: rows.length };
  },

  // Откат всей базы банка на момент в прошлом (Cloudflare хранит историю 30 дней). Текущее состояние тоже сохраняется:
  // откат можно отменить, вернувшись к моменту перед ним.
  async restore({ minutes, actor, code }) {
    const m = Number(minutes);
    if (!(m > 0 && m <= 30 * 24 * 60)) fail('Укажите, на сколько минут назад (до 30 дней)');
    const s = this.ctx.storage;
    if (!s.getBookmarkForTime || !s.onNextSessionRestoreBookmark) fail('Откат базы недоступен в этой среде');
    await this.needCode(actor, 'a.restore', code);
    this.audit(actor, 'data.restore', '', null, { minutesAgo: m });
    const target = await s.getBookmarkForTime(Date.now() - m * 60_000);
    const undo = await s.getCurrentBookmark?.();
    await s.onNextSessionRestoreBookmark(target);
    this.tellOwner(`⏪ База откатывается на ${m} мин назад (${actor?.name || ''}).${undo ? `\nЧтобы отменить откат, восстановите момент: ${new Date().toISOString()}` : ''}`);
    setTimeout(() => this.ctx.abort?.('restore'), 50); // перезапуск объекта применяет откат
    return { ok: true };
  },
};

const WIPE = {
  plog: ['DELETE FROM plog'],
  audit: ['DELETE FROM audit'],
  alerts: ["DELETE FROM alerts WHERE status = 'resolved'"],
  tickets: ["DELETE FROM ticket_msgs WHERE ticket IN (SELECT id FROM tickets WHERE status = 'closed')", "DELETE FROM tickets WHERE status = 'closed'"],
  complaints: ["DELETE FROM complaints WHERE status = 'closed'"],
  games: ['DELETE FROM games', 'DELETE FROM game_players', 'DELETE FROM quotes WHERE ref NOT IN (SELECT DISTINCT ref FROM holds)',
    'UPDATE users SET games = 0, wins = 0, losses = 0, draws = 0, turnover = 0, won = 0, best = 0, streak = 0, best_streak = 0, paid_wins = 0, transfer_wins = 0, four_wins = 0, deck52_wins = 0'],
  replays: ['DELETE FROM replays'],
  cups: ["DELETE FROM cup_players WHERE cup IN (SELECT id FROM cups WHERE status IN ('done', 'cancelled'))", "DELETE FROM cup_matches WHERE cup IN (SELECT id FROM cups WHERE status IN ('done', 'cancelled'))", "DELETE FROM cups WHERE status IN ('done', 'cancelled')"],
  reflog: ['DELETE FROM referral_log'],
  ratings: ['DELETE FROM ratings'],
  revenue: ['DELETE FROM revenue', 'DELETE FROM boosts'],
  tx: ['DELETE FROM tx'],
  deposits: ["DELETE FROM deposits WHERE status != 'pending'"],
  withdrawals: ["DELETE FROM withdrawals WHERE status IN ('done', 'failed', 'rejected')"],
  topups: ["DELETE FROM topups WHERE status != 'pending'"],
  activity: ['DELETE FROM activity', 'DELETE FROM ips'],
  promos: ["DELETE FROM promos WHERE active = 0 OR (expires > 0 AND expires < strftime('%s','now') * 1000) OR uses >= max_uses"],
  sanctions: ['DELETE FROM sanctions'],
  broadcast: [],
};
export const WIPE_KEYS = Object.keys(WIPE);
export { RULE_NAMES };
