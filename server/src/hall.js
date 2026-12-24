// Общий чат вне столов: один Durable Object на всех, соединения через WebSocket (с гибернацией).
// Telegram-идентификаторы другим игрокам не отдаём; владелец модерирует по номеру сообщения.
import { verifyInitData } from './auth.js';
import { missingChannels, maskBad } from './tg.js';
import { liveEnv } from './secrets.js';

export const HALL_KEEP = 100; // сколько последних сообщений помним
export const HALL_MAX = 300; // длина сообщения
const COOLDOWN = 1500; // не чаще одного сообщения в полторы секунды
const LINK = /(https?:\/\/|www\.|t\.me\/|telegram\.me\/|@[a-z0-9_]{4,})/i;

export class Hall {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.baseEnv = env;
    this.env = env;
    this.last = new Map();
    this.queue = Promise.resolve();
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  lock(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  async bank(op, args = {}) {
    const b = this.env.BANK;
    if (!b) return null;
    const res = await b.get(b.idFromName('main')).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op, ...args }) });
    return res.json();
  }

  // Запрещённые слова и флаг чата: из банка не чаще раза в 30 секунд.
  async live() {
    if (this.cfgCache && Date.now() - this.cfgCache.at < 30_000) return this.cfgCache.data;
    const data = (await this.bank('pubCfg').catch(() => null)) || this.cfgCache?.data || {};
    this.cfgCache = { at: Date.now(), data };
    return data;
  }

  isAdmin(user) {
    return !!user && String(user.id) === String(this.env.ADMIN_ID);
  }

  people() {
    return this.ctx.getWebSockets().filter((ws) => ws.deserializeAttachment()).length;
  }

  send(ws, msg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // соединение уже закрыто
    }
  }

  everyone(make) {
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      if (user) this.send(ws, make(user));
    }
  }

  // Для владельца в сообщении есть номер автора — чтобы заглушить; остальным он не нужен.
  view(m, viewer) {
    return { id: m.id, name: m.name, photo: m.photo, text: m.text, t: m.t, admin: !!m.admin, mine: m.by === viewer.id };
  }

  webSocketMessage(ws, raw) {
    return this.lock(async () => {
      this.env = await liveEnv(this.baseEnv);
      return this.handle(ws, raw);
    });
  }

  webSocketClose(ws) {
    try {
      ws.serializeAttachment(null);
    } catch {
      // уже закрыто
    }
    this.everyone(() => ({ type: 'online', n: this.people() }));
  }

  webSocketError(ws) {
    return this.webSocketClose(ws);
  }

  async handle(ws, raw) {
    let unsent;
    try {
      if (typeof raw !== 'string' || raw.length > 4096) throw new Error('Неверное сообщение');
      const msg = JSON.parse(raw);
      if (msg.type === 'hello') return await this.hello(ws, msg);
      const user = ws.deserializeAttachment();
      if (!user) throw new Error('Нет авторизации');
      if (msg.type === 'say') {
        unsent = typeof msg.text === 'string' ? msg.text : undefined;
        return await this.say(ws, user, msg.text);
      }
      if (msg.type === 'report') return await this.report(ws, user, msg);
      if (!this.isAdmin(user)) throw new Error('Нет доступа');
      if (msg.type === 'del') return await this.remove(msg.id);
      if (msg.type === 'mute') return await this.mute(ws, msg.id, msg.minutes);
      if (msg.type === 'clear') return await this.clear();
      throw new Error('Неизвестная команда');
    } catch (e) {
      this.send(ws, { type: 'error', message: e.message, ...(unsent ? { unsent } : {}), ...(e.channels ? { needSub: e.channels } : {}) });
    }
  }

  async hello(ws, msg) {
    const user = await verifyInitData(msg.initData, this.env.BOT_TOKEN);
    if (!user) throw new Error('Откройте игру через Telegram');
    if (!this.isAdmin(user)) {
      const gate = await this.bank('gate', { user }).catch(() => null);
      if (gate?.banned) throw new Error(gate.block || 'Аккаунт заблокирован');
      if (gate?.features?.chat === false) throw new Error('Общий чат временно выключен');
      const sub = gate?.subscribe;
      if (sub?.required && sub.channels?.length) {
        const missing = await missingChannels(this.env, user.id, sub.channels);
        if (missing.length) throw Object.assign(new Error('Чтобы писать в общий чат, подпишитесь на наш канал'), { channels: missing });
      }
    }
    ws.serializeAttachment(user);
    const log = (await this.ctx.storage.get('log')) || [];
    this.send(ws, { type: 'hist', messages: log.map((m) => this.view(m, user)), admin: this.isAdmin(user), online: this.people() });
    this.everyone(() => ({ type: 'online', n: this.people() }));
  }

  async say(ws, user, text) {
    if (typeof text !== 'string') throw new Error('Пустое сообщение');
    const admin = this.isAdmin(user);
    const cfg = await this.live();
    if (!admin && cfg.features?.chat === false) throw new Error('Общий чат временно выключен');
    const clean = maskBad(text.replace(/\s+/g, ' ').trim().slice(0, HALL_MAX), cfg.badWords);
    if (!clean) return;
    if (!admin) {
      const mutes = (await this.ctx.storage.get('mutes')) || {};
      if (mutes[user.id] > Date.now()) throw new Error(`Вы не можете писать в чат до ${new Date(mutes[user.id]).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} (МСК)`);
      if (LINK.test(clean)) throw new Error('Ссылки и упоминания в общем чате запрещены');
      const now = Date.now();
      if (now - (this.last.get(user.id) || 0) < COOLDOWN) throw new Error('Не так быстро');
      this.last.set(user.id, now);
    }
    const log = (await this.ctx.storage.get('log')) || [];
    const seq = ((await this.ctx.storage.get('seq')) || 0) + 1;
    const m = { id: seq, by: user.id, name: user.name, photo: user.photo || '', text: clean, t: Date.now(), admin };
    log.push(m);
    await this.ctx.storage.put('seq', seq);
    await this.ctx.storage.put('log', log.slice(-HALL_KEEP));
    this.everyone((viewer) => ({ type: 'msg', m: this.view(m, viewer) }));
  }

  // Жалоба на сообщение: в админку вместе с текстом.
  async report(ws, user, msg) {
    const log = (await this.ctx.storage.get('log')) || [];
    const m = log.find((x) => x.id === msg.id);
    if (!m || m.by === user.id) throw new Error('Сообщение не найдено');
    await this.bank('complain', { author: { id: user.id, name: user.name, photo: user.photo || '' }, user: m.by, reason: ['abuse', 'spam', 'cheat', 'other'].includes(msg.reason) ? msg.reason : 'abuse', text: m.text, ref: 'чат' });
    this.send(ws, { type: 'toast', text: 'Жалоба отправлена, спасибо' });
  }

  async remove(id) {
    const log = (await this.ctx.storage.get('log')) || [];
    await this.ctx.storage.put('log', log.filter((m) => m.id !== id));
    this.everyone(() => ({ type: 'del', id }));
  }

  // Заглушить автора сообщения на N минут (0 — снять) и убрать его сообщения из ленты.
  async mute(ws, id, minutes) {
    const log = (await this.ctx.storage.get('log')) || [];
    const m = log.find((x) => x.id === id);
    if (!m) throw new Error('Сообщение уже удалено');
    const mins = Math.max(0, Math.min(Number(minutes) || 0, 525_600));
    const mutes = (await this.ctx.storage.get('mutes')) || {};
    if (mins) mutes[m.by] = Date.now() + mins * 60_000;
    else delete mutes[m.by];
    for (const [k, until] of Object.entries(mutes)) if (until < Date.now()) delete mutes[k];
    await this.ctx.storage.put('mutes', mutes);
    if (mins) {
      const gone = log.filter((x) => x.by === m.by).map((x) => x.id);
      await this.ctx.storage.put('log', log.filter((x) => x.by !== m.by));
      for (const g of gone) this.everyone(() => ({ type: 'del', id: g }));
    }
    this.send(ws, { type: 'toast', text: mins ? `${m.name} не сможет писать ${mins >= 1440 ? `${Math.round(mins / 1440)} дн.` : `${mins} мин.`}` : `${m.name} снова может писать` });
  }

  async clear() {
    await this.ctx.storage.put('log', []);
    this.everyone((u) => ({ type: 'hist', messages: [], online: this.people(), admin: this.isAdmin(u) }));
  }
}
