import { newGame, apply, viewFor, timeout, cleanOpts, forfeit, playableCards, finishOrder, actor } from './engine.js';
import { verifyInitData } from './auth.js';
import { missingChannels, sendMessage, appButton, maskBad } from './tg.js';
import { fairDeck, newSeed, sha256hex } from './fair.js';
import { FREE_EMOTES } from './shop.js';
import { fmt } from './money.js';

// В соединении храним только самое нужное: у вложения WebSocket предел 2 КБ.
const slim = (u) => ({ id: u.id, name: u.name, photo: u.photo || '' });

// Ошибка «сначала подпишитесь»: клиент покажет экран с каналами.
class NeedSub extends Error {
  constructor(channels) {
    super('Чтобы играть, подпишитесь на наш канал');
    this.channels = channels;
  }
}

export const TURN_MS = 30000;
export const READY_MS = 15000; // сколько у игроков на согласие сыграть ещё раз
export const GRACE_MS = 20000; // сколько ждём вернувшегося игрока, прежде чем выкинуть его из-за стола
export const REACTIONS = ['lol', 'cool', 'angry', 'cry', 'hmm', 'wow', 'crown', 'tomato'];
// Бусты из нижней панели платные (цены и лимиты на партию задаёт банк), бесплатных нет. Здесь считаем, сколько уже куплено в партии.
const fresh = () => ({ undo: 0, hint: 0, peek: 0, hintOn: false });
const BOOST_LABEL = { undo: 'Откат хода', hint: 'Подсветка ходов', peek: 'Подсмотр карт' };
const SNAPS_KEEP = 40; // сколько последних своих бросков можно откатить
export const PEEK_MS = 6000; // сколько секунд видно подсмотренные карты
// Снимок относится к той же раздаче, что и текущая партия. Старые снимки без номера раздачи сверяем по картам в колоде:
// после добора колода короче, а внутри раздачи она не меняется.
const sameBout = (snap, g) => (snap.bout || 0) === (g.bout || 0) && snap.deck.length === g.deck.length && snap.discarded === g.discarded;
const CHAT_KEEP = 40;
const CHAT_MAX = 200;
const COOLDOWN = { chat: 700, react: 120 }; // реакциями можно спамить, мы лишь отсекаем автокликеры

// Одна комната = один Durable Object: лобби, затем игра.
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.last = new Map(); // когда игрок в последний раз писал в чат / слал реакцию
    this.roomId = null; // имя комнаты из адреса; нужно для списка открытых столов
    this.queue = Promise.resolve(); // сообщения комнаты обрабатываем строго по очереди: между проверкой и записью бывают обращения к банку
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (path === '/__admin' && request.method === 'POST') { // только из Worker после проверки прав
      const body = await request.json().catch(() => ({}));
      return this.lock(() => this.adminAction(body)).then((r) => Response.json(r), (e) => Response.json({ error: e.message }, { status: 400 }));
    }
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
    this.roomId = new URL(request.url).pathname.split('/').pop();
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async load() {
    const room = (await this.ctx.storage.get('room')) || { players: [], opts: null, game: null, deadline: null };
    room.ready ||= []; // кто согласился на новую партию
    room.dropAt ||= []; // отключившиеся: когда их выкинуть, если не вернутся
    room.round ||= 0;
    room.perks ||= {}; // id игрока -> сколько осталось возможностей в этой партии
    room.snaps ||= []; // состояния партии перед бросками карт, для отмены хода
    room.releases ||= []; // снятия заморозок ставок, которые не удались сразу
    return room;
  }

  // Сохраняет комнату, сбрасывает таймер хода и обновляет запись в списке открытых столов.
  async save(room) {
    await this.ensureQuote(room);
    room.deadline = room.game && !room.game.over && !room.paused ? Date.now() + TURN_MS : null;
    await this.ctx.storage.put('room', room);
    await this.schedule(room);
    await this.announce(room);
  }

  // У Durable Object один будильник: ставим его на ближайшее событие (ход, согласие на новую партию, возвращение).
  async schedule(room) {
    const times = [room.deadline, room.readyUntil, room.retryAt, ...room.dropAt.map((d) => d.at)].filter(Boolean);
    if (times.length) await this.ctx.storage.setAlarm?.(Math.min(...times));
  }

  // Открытый стол со свободными местами показываем в «Найти игру»; заполненный или начатый убираем.
  async announce(room) {
    await this.report(room);
    const match = this.env.MATCH;
    if (!match || !room.id || !room.opts?.public) return;
    const open = !room.game && room.players.length > 0 && room.players.length < room.opts.seats;
    const sig = `${open}:${room.players.length}`;
    if (sig === this.listed) return;
    this.listed = sig;
    const { seats, deckSize, transfer, stake } = room.opts;
    const body = open ? { id: room.id, host: room.players[0].name, opts: { seats, deckSize, transfer, stake }, players: room.players.length } : { id: room.id };
    try {
      await match.get(match.idFromName('main')).fetch(`https://match/${open ? 'set' : 'del'}`, { method: 'POST', body: JSON.stringify(body) });
    } catch {
      this.listed = null; // не вышло — попробуем при следующем изменении
    }
  }

  // Живой стол для админки: кто сидит, что идёт, какой банк. Пишем только при изменениях.
  async report(room) {
    const match = this.env.MATCH;
    if (!match || !room.id) return;
    const g = room.game;
    const status = !room.players.length ? 'gone' : room.paused ? 'paused' : !g ? 'lobby' : g.over ? 'over' : 'playing';
    const entry = status === 'gone' ? { id: room.id } : {
      id: room.id, opts: room.opts, status, round: room.round, reason: room.paused?.reason || '',
      players: room.players.map((p) => ({ id: p.id, name: p.name, gone: !!p.gone })), pot: (room.opts?.stake || 0) * (g ? g.hands.length : room.players.length),
    };
    const sig = JSON.stringify(entry);
    if (sig === this.reported) return;
    this.reported = sig;
    try {
      await match.get(match.idFromName('main')).fetch(`https://match/${status === 'gone' ? 'unlive' : 'live'}`, { method: 'POST', body: sig });
    } catch {
      this.reported = null;
    }
  }

  // Настройки, нужные столу (подписка, пауза всего, флаги, запрещённые слова): спрашиваем банк не чаще раза в 5 секунд.
  async live() {
    if (!this.env.BANK) return {};
    if (this.cfgCache && Date.now() - this.cfgCache.at < 5000) return this.cfgCache.data;
    const data = await this.bank('pubCfg', {}).catch(() => this.cfgCache?.data || {});
    this.cfgCache = { at: Date.now(), data };
    return data;
  }

  async stopped() {
    const k = (await this.live()).kill;
    return k?.on ? `Игра временно остановлена${k.reason ? `: ${k.reason}` : ''}` : '';
  }

  // Действия админки: пауза, продолжение, закрытие стола с возвратом ставок.
  async adminAction({ action, reason = '', actor }) {
    const room = await this.load();
    if (!room.id || !room.players.length) throw new Error('Стол уже пуст');
    const why = String(reason || '').slice(0, 200);
    if (action === 'pause') {
      room.paused = { reason: why, at: Date.now() };
      await this.save(room);
      this.broadcast(room);
      this.sendEach(() => ({ type: 'toast', text: `⏸ Стол на паузе${why ? `: ${why}` : ''}` }));
    } else if (action === 'resume') {
      room.paused = null;
      await this.save(room);
      this.broadcast(room);
      this.sendEach(() => ({ type: 'toast', text: '▶️ Игра продолжается' }));
    } else if (action === 'close') {
      const staked = room.opts?.stake > 0;
      if (staked && room.game && !room.game.over) await this.bank('cancelGame', { ref: this.gameRef(room), reason: why, actor });
      if (staked) for (const p of room.players) await this.safeRelease(room, p.id, this.holdRef(room)); // заморозки под следующую партию или в лобби
      const out = room.players.map((p) => ({ ...p, closed: true }));
      for (const ws of this.ctx.getWebSockets()) {
        try {
          ws.send(JSON.stringify({ type: 'kicked', reason: `Стол закрыт администрацией${why ? `: ${why}` : ''}.${staked ? ' Ставки вернулись на баланс.' : ''}` }));
        } catch {
          // соединение уже закрыто
        }
        ws.serializeAttachment(null);
      }
      Object.assign(room, { players: [], game: null, ready: [], readyUntil: null, dropAt: [], snaps: [], paused: null, perks: {} });
      await this.save(room);
      return { ok: true, kicked: out.length };
    } else throw new Error('Неизвестное действие');
    return { ok: true };
  }

  // Обращение к банку (балансы и ставки живут в отдельном Durable Object).
  async bank(op, args) {
    const b = this.env.BANK;
    if (!b) throw new Error('Платные столы сейчас недоступны');
    const res = await b.get(b.idFromName('main')).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op, ...args }) });
    const json = await res.json();
    if (json.error) throw new Error(json.error);
    return json;
  }

  // Ставка под следующую партию замораживается за столом, поэтому ссылка — номер партии, которая ещё не началась.
  holdRef(room) {
    return `${room.id}:${room.round + 1}`;
  }

  // Вернуть заморозку; если банк не ответил, запомнить и повторить позже, чтобы деньги не зависли.
  async safeRelease(room, id, ref) {
    try {
      await this.bank('release', { ref, user: id });
    } catch {
      room.releases.push({ ref, user: id });
      room.retryAt = Date.now() + 5000;
    }
  }

  async flushReleases(room) {
    const todo = room.releases;
    room.releases = [];
    for (const r of todo) await this.safeRelease(room, r.user, r.ref);
  }

  gameRef(room) {
    return `${room.id}:${room.round}`;
  }

  // Цены бустов фиксируются на всю партию. На столе без ставки бусты недоступны.
  async ensureQuote(room) {
    if (room.quote || !room.game || room.game.over) return;
    if (!(room.opts?.stake > 0) || !this.env.BANK) {
      room.quote = { enabled: false, tier: -1, prices: { undo: [], hint: [], peek: [] } };
      return;
    }
    try {
      room.quote = await this.bank('boostQuote', { ref: this.gameRef(room), pot: room.opts.stake * room.game.hands.length });
    } catch {
      // банк не ответил — попробуем при следующем сохранении, пока бусты выключены
    }
  }

  // Что видит игрок про бусты: сколько осталось и сколько стоит следующий.
  perksView(room, id) {
    const q = room.quote;
    const used = room.perks[id] || fresh();
    const one = (k) => ({ left: Math.max(0, (q?.prices[k]?.length || 0) - used[k]), price: q?.prices[k]?.[used[k]] ?? null });
    return { enabled: !!q?.enabled && !!room.game && !room.game.over, undo: one('undo'), peek: one('peek'), hint: { ...one('hint'), on: used.hintOn } };
  }

  // Итог партии: банк делит ставки по местам и обновляет статистику игроков.
  async settle(room) {
    if (!this.env.BANK) return;
    const g = room.game;
    try {
      const r = await this.bank('settle', {
        ref: `${room.id}:${room.round}`, draw: g.loser === null, order: finishOrder(g).map((seat) => room.players[seat].id),
        players: room.players.map(({ id, name, photo }) => ({ id, name, photo })),
        seed: room.fair?.seed || '', commit: room.fair?.commit || '', deckSize: room.opts.deckSize,
        opts: { seats: room.opts.seats, deckSize: room.opts.deckSize, transfer: room.opts.transfer },
      });
      // достижения и редкие эмоции: каждому — своё сообщение, новые эмоции сразу доступны за столом
      for (const [id, rw] of Object.entries(r.rewards || {})) {
        const p = room.players.find((x) => String(x.id) === String(id));
        if (p && rw.drop?.startsWith('emo:')) p.emo = [...new Set([...(p.emo || FREE_EMOTES), rw.drop.slice(4)])];
        this.sendEach((uid) => (String(uid) === String(id) ? { type: 'reward', ...rw } : null));
      }
      room.result = { stake: room.opts.stake, pot: r.pot, rake: r.rake, prizes: room.players.map((p) => r.payouts[p.id] ?? 0) };
      room.settleRetry = false;
    } catch {
      room.settleRetry = true;
      room.retryAt = Date.now() + 5000;
    }
  }

  isOnline(id) {
    return this.ctx.getWebSockets().some((ws) => ws.deserializeAttachment()?.id === id);
  }

  // Игрок покидает стол: без партии место освобождается; в партии ему засчитывается поражение, и он вылетает;
  // после партии он просто не попадёт в следующую. Номера мест в уже сыгранной партии не сдвигаем.
  async drop(room, id) {
    const seat = room.players.findIndex((p) => p.id === id);
    if (seat < 0) return;
    const staked = room.opts?.stake > 0;
    if (!room.game) {
      room.players.splice(seat, 1);
      if (staked) await this.safeRelease(room, id, this.holdRef(room));
    } else {
      if (!room.game.over) room.game = forfeit(room.game, seat);
      room.players[seat].gone = true;
      if (room.game.over && room.ready.includes(id)) { // успел согласиться на новую партию и ушёл: возвращаем ставку
        room.ready = room.ready.filter((x) => x !== id);
        if (staked) await this.safeRelease(room, id, this.holdRef(room));
      }
    }
  }

  // Партия закончилась: открываем 15 секунд на согласие. Кто не успел сходить, отключился или вышел — вылетает.
  advance(room) {
    const g = room.game;
    if (!g?.over || room.readyUntil) return false;
    if ((g.timedOut || g.left) && room.players[g.loser]) room.players[g.loser].gone = true;
    room.readyUntil = Date.now() + READY_MS;
    room.ready = [];
    const stay = room.players.filter((p) => !p.gone).map((p) => p.id);
    this.notify(room, 'again', stay, `⏳ Партия окончена. Новая начнётся через ${READY_MS / 1000} секунд — нажмите «Играть», иначе вы выбываете из-за стола.`);
    return true; // партия только что закончилась
  }

  async startGame(room) {
    room.round += 1;
    room.result = null;
    room.ready = [];
    room.readyUntil = null;
    // честная раздача: колода из случайного зерна, игрокам сразу показываем его отпечаток, само зерно — после партии
    const seed = newSeed();
    room.fair = { seed, commit: await sha256hex(seed) };
    room.game = newGame(room.players.length, room.opts, await fairDeck(seed, room.opts.deckSize));
    room.perks = Object.fromEntries(room.players.map((p) => [p.id, fresh()]));
    room.quote = null; // цены бустов на эту партию запросим у банка при сохранении
    room.snaps = [];
    const o = room.opts;
    const desc = `${o.transfer ? 'переводной' : 'подкидной'}, ${o.deckSize} карт, игроков: ${room.players.length}${o.stake ? `, ставка ${fmt(o.stake)} $` : ''}`;
    this.notify(room, 'start', room.players.map((p) => p.id), `🃏 Игра началась! ${desc[0].toUpperCase()}${desc.slice(1)}.\nНа ход ${TURN_MS / 1000} секунд — возвращайтесь за стол.`);
  }

  // Смотрит ли игрок сейчас в игру: есть открытое соединение, и приложение не свёрнуто.
  watching(id) {
    return this.ctx.getWebSockets().some((ws) => {
      const a = ws.deserializeAttachment();
      return a?.id === id && !a.away;
    });
  }

  // Сообщение от бота тем, кто сейчас не смотрит в игру. Не ждём ответа Telegram: на ход это не влияет.
  notify(room, kind, ids, text) {
    const to = ids.filter((id) => !this.watching(id));
    if (!to.length || !this.env.BOT_TOKEN || !room.id) return;
    const job = (async () => {
      if ((await this.live()).notify?.[kind] === false) return;
      const keyboard = appButton(this.env, '🃏 Открыть стол', room.id);
      await Promise.all(to.map((id) => sendMessage(this.env, id, text, keyboard ? { reply_markup: keyboard } : {})));
    })().catch(() => {});
    this.ctx.waitUntil?.(job);
    this.sent = job; // для тестов
  }

  // Обязательная подписка проверяется при входе за стол (владельца не проверяем).
  async checkSub(user) {
    if (!this.env.BANK) return;
    const gate = await this.bank('gate', { user }).catch(() => null);
    if (gate?.play) throw new Error(gate.play); // бан, заморозка, пауза всего
    if (String(user.id) === String(this.env.ADMIN_ID)) return;
    const sub = gate?.subscribe;
    if (!sub?.required || !sub.channels?.length) return;
    const missing = await missingChannels(this.env, user.id, sub.channels);
    if (missing.length) throw new NeedSub(missing);
  }

  // Окно согласия закрылось: за столом остаются только согласившиеся. Двое и больше — новая партия, иначе ждём игроков.
  async resolveReady(room) {
    const keep = room.players.filter((p) => !p.gone && room.ready.includes(p.id));
    const out = room.players.filter((p) => !keep.includes(p));
    room.players = keep;
    room.dropAt = room.dropAt.filter((d) => keep.some((p) => p.id === d.id));
    room.ready = [];
    room.readyUntil = null;
    if (keep.length >= 2) await this.startGame(room);
    else room.game = null;
    return out;
  }

  // Сохранить изменения и разослать их. force — окно согласия истекло, не дожидаясь всех.
  async commit(room, force = false) {
    if (this.advance(room)) await this.settle(room);
    await this.flushReleases(room);
    const alive = room.players.filter((p) => !p.gone);
    const readied = [...room.ready];
    const upcoming = this.holdRef(room);
    const out = room.game?.over && (force || alive.every((p) => room.ready.includes(p.id))) ? await this.resolveReady(room) : [];
    // выбывшим, кто уже заморозил ставку под новую партию, возвращаем её
    if (room.opts?.stake > 0) for (const p of out) if (readied.includes(p.id)) await this.safeRelease(room, p.id, upcoming);
    await this.save(room);
    this.broadcast(room);
    this.kick(out);
  }

  // Выкинутым за стол сообщаем причину и отключаем от комнаты.
  kick(out) {
    for (const p of out) {
      for (const ws of this.ctx.getWebSockets()) {
        if (ws.deserializeAttachment()?.id !== p.id) continue;
        try {
          ws.send(JSON.stringify({ type: 'kicked', reason: p.gone ? 'Вы вылетели со стола' : 'Вы не подтвердили новую игру' }));
        } catch {
          // соединение уже закрыто
        }
        ws.serializeAttachment(null);
      }
    }
  }

  lock(fn) {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  alarm() {
    return this.lock(() => this.tick());
  }

  async tick() {
    const room = await this.load();
    const now = Date.now();
    let touched = false;
    for (const d of [...room.dropAt]) {
      if (d.at > now + 50) continue;
      room.dropAt = room.dropAt.filter((x) => x.id !== d.id);
      touched = true;
      if (!this.isOnline(d.id)) await this.drop(room, d.id);
    }
    if (room.game && !room.game.over && room.deadline && now >= room.deadline - 100) {
      if (await this.stopped()) { // пауза всего: время хода не сгорает
        room.deadline = now + TURN_MS;
        await this.ctx.storage.put('room', room);
      } else {
        room.game = timeout(room.game);
        touched = true;
      }
    }
    if (room.retryAt && now >= room.retryAt) {
      room.retryAt = null;
      if (room.settleRetry && room.game?.over) await this.settle(room);
      touched = true;
    }
    const expired = room.game?.over && room.readyUntil && now >= room.readyUntil - 100;
    if (touched || expired) return this.commit(room, !!expired);
    await this.schedule(room);
  }

  // Закрытое соединение: даём время вернуться (мобильная сеть любит моргать), потом выкидываем.
  webSocketClose(ws) {
    return this.lock(() => this.closed(ws));
  }

  async closed(ws) {
    const user = ws?.deserializeAttachment?.();
    if (!user) return;
    const room = await this.load();
    const online = this.ctx.getWebSockets().some((w) => w !== ws && w.deserializeAttachment()?.id === user.id);
    if (online || !room.players.some((p) => p.id === user.id) || room.dropAt.some((d) => d.id === user.id)) return;
    room.dropAt.push({ id: user.id, at: Date.now() + GRACE_MS });
    await this.ctx.storage.put('room', room);
    await this.schedule(room);
  }

  webSocketError(ws) {
    return this.webSocketClose(ws);
  }

  webSocketMessage(ws, raw) {
    return this.lock(() => this.handle(ws, raw));
  }

  async handle(ws, raw) {
    try {
      if (typeof raw !== 'string' || raw.length > 8192) throw new Error('Неверное сообщение');
      const msg = JSON.parse(raw);
      if (msg.type === 'hello') return await this.hello(ws, msg);

      const user = ws.deserializeAttachment();
      if (!user) throw new Error('Нет авторизации');
      if (msg.type === 'away') return void ws.serializeAttachment({ ...user, away: msg.on === true }); // приложение свёрнуто или снова открыто
      const room = await this.load();
      const seat = room.players.findIndex((p) => p.id === user.id);
      if (seat < 0) throw new Error('Вы не в этой комнате');

      if (msg.type === 'chat') return await this.chat(room, user, msg.text);
      if (msg.type === 'report') return await this.reportPlayer(ws, room, user, msg);
      if (['start', 'ready', 'perk', 'attack', 'defend', 'transfer', 'take', 'done'].includes(msg.type)) {
        if (room.paused) throw new Error(`Стол на паузе${room.paused.reason ? `: ${room.paused.reason}` : ''}`);
        const stop = await this.stopped();
        if (stop) throw new Error(stop);
      }
      if (msg.type === 'react') return this.react(user, seat, msg.id, room);
      if (msg.type === 'perk') return await this.perk(room, ws, user, seat, msg);
      if (msg.type === 'profile') return await this.profile(ws, room, msg.seat);

      if (msg.type === 'leave') {
        await this.drop(room, user.id);
        ws.serializeAttachment(null);
        return await this.commit(room);
      } else if (msg.type === 'start') {
        if (room.game) throw new Error('Игра уже идёт');
        if (seat !== 0) throw new Error('Начать может только создатель');
        if (room.players.length < 2) throw new Error('Нужно минимум два игрока');
        await this.startGame(room);
      } else if (msg.type === 'ready') {
        if (!room.game?.over || !room.readyUntil) throw new Error('Сейчас не нужно');
        if (room.players[seat].gone) throw new Error('Вы вылетели со стола');
        if (!room.ready.includes(user.id)) {
          if (room.opts.stake > 0) await this.bank('hold', { user, amount: room.opts.stake, ref: this.holdRef(room) });
          room.ready.push(user.id);
        }
      } else {
        if (!room.game) throw new Error('Игра ещё не началась');
        const next = apply(room.game, seat, msg);
        if (['attack', 'defend', 'transfer'].includes(msg.type)) room.snaps = [...room.snaps, { seat, game: room.game }].slice(-SNAPS_KEEP);
        room.game = next;
        // раздача закончилась (бито или взял, карты добраны): откатывать в прошлую раздачу нельзя
        room.snaps = room.snaps.filter((s) => sameBout(s.game, next));
      }
      await this.commit(room);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: e.message, ...(e instanceof NeedSub ? { needSub: e.channels } : {}) }));
    }
  }

  async hello(ws, msg) {
    const user = await verifyInitData(msg.initData, this.env.BOT_TOKEN);
    if (!user) throw new Error('Откройте игру через Telegram');
    const room = await this.load();
    room.id ||= this.roomId || crypto.randomUUID();
    room.dropAt = room.dropAt.filter((d) => d.id !== user.id); // вернулся вовремя
    const cos = this.env.BANK ? await this.bank('cosmetics', { id: user.id }).catch(() => null) : null;
    if (cos) Object.assign(user, { cos: { frame: cos.frame, pin: cos.pin }, emo: cos.allowed });
    const seated = room.players.find((p) => p.id === user.id);
    if (seated && cos) Object.assign(seated, { cos: user.cos, emo: user.emo });
    if (seated) {
      // уже за столом: ход и его таймер не трогаем
      await this.ctx.storage.put('room', room);
      await this.schedule(room);
    } else {
      const first = !room.players.length;
      if (first) {
        if (!msg.opts) throw new Error('Лобби не найдено');
        room.opts = cleanOpts(msg.opts);
      } else if (room.game) {
        throw new Error('Игра уже идёт');
      } else if (room.players.length >= room.opts.seats) {
        throw new Error('Лобби заполнено');
      }
      await this.checkSub(user);
      if (room.opts.stake > 0) await this.bank('hold', { user, amount: room.opts.stake, ref: this.holdRef(room) });
      const others = room.players.map((p) => p.id);
      room.players.push(user);
      ws.serializeAttachment(slim(user)); // уже за столом: уведомления ниже не должны прийти ему самому
      if (room.players.length === room.opts.seats) await this.startGame(room);
      else if (others.length) this.notify(room, 'join', others, `👤 ${user.name} сел за ваш стол — ${room.players.length} из ${room.opts.seats}. Игра начнётся, когда соберутся все${room.players.length >= 2 ? ' или создатель нажмёт «Начать»' : ''}.`);
      await this.save(room);
    }
    ws.serializeAttachment(slim(user));
    const log = (await this.ctx.storage.get('chat')) || [];
    ws.send(JSON.stringify({ type: 'chatlog', messages: log.map((e) => this.chatView(room, e, user.id)) }));
    this.broadcast(room);
  }

  // Профиль соперника: статистика по месту за столом (Telegram-идентификаторы игрокам не показываем).
  async profile(ws, room, seat) {
    const p = room.players[seat];
    if (!Number.isInteger(seat) || !p) throw new Error('Игрока нет за столом');
    let info = { name: p.name, photo: p.photo, games: 0, wins: 0, losses: 0, draws: 0, winRate: 0, best: 0, since: null };
    if (this.env.BANK) info = await this.bank('profile', { id: p.id }).catch(() => info);
    ws.send(JSON.stringify({ type: 'profile', seat, ...info, name: info.name || p.name, photo: info.photo || p.photo }));
  }

  // Платные бусты: откат хода, подсмотр карт соперника, подсветка ходов. Сначала проверяем, что эффект возможен, потом списываем деньги.
  async perk(room, ws, user, seat, msg) {
    const g = room.game;
    const kind = msg.name;
    if (!g || g.over) throw new Error('Сейчас нельзя');
    if (!(kind in BOOST_LABEL)) throw new Error('Неизвестный буст');
    const q = room.quote;
    if (!(room.opts.stake > 0) || !q?.enabled) throw new Error('Бусты доступны только на столах со ставкой');
    const mine = (room.perks[user.id] ||= fresh());
    if (mine[kind] >= q.prices[kind].length) throw new Error('Лимит этого буста в партии исчерпан');
    let target;
    let at;
    if (kind === 'peek') {
      if (actor(g) !== seat) throw new Error('Подглядывать можно только на своём ходу');
      if (!g.deck.length) throw new Error('В финале партии подглядывать нельзя');
      target = Number.isInteger(msg.seat) ? msg.seat : g.hands.length === 2 ? 1 - seat : -1;
      if (target < 0 || target >= g.hands.length || target === seat || !g.hands[target].length) throw new Error('Некого подглядывать');
    } else if (kind === 'undo') {
      room.snaps = room.snaps.filter((s) => sameBout(s.game, g)); // только текущая раздача
      at = room.snaps.map((x) => x.seat).lastIndexOf(seat); // откат к состоянию перед последним своим броском
      if (at < 0) throw new Error('Нечего отменять');
    }
    const paid = await this.bank('boost', { ref: this.gameRef(room), user: { id: user.id, name: user.name, photo: user.photo || '' }, kind });
    try {
      mine[kind] += 1;
      if (kind === 'hint') {
        mine.hintOn = true; // дальше действует до конца партии
      } else if (kind === 'peek') {
        ws.send(JSON.stringify({ type: 'peek', seat: target, cards: [...g.hands[target]], ms: PEEK_MS })); // карты видит только тот, кто подглядывает
      } else {
        room.game = room.snaps[at].game;
        room.snaps = room.snaps.slice(0, at);
        await this.commit(room);
        return this.sendEach(() => ({ type: 'toast', text: `Отмена хода: ${user.name}` }));
      }
    } catch (e) {
      mine[kind] -= 1;
      await this.bank('boostRefund', { ref: this.gameRef(room), user: user.id, kind }).catch(() => {});
      throw e;
    }
    ws.send(JSON.stringify({ type: 'toast', text: `${BOOST_LABEL[kind]}: −${(paid.price / 1e6).toFixed(2)} $` }));
    await this.ctx.storage.put('room', room); // без save(): таймер хода не сбрасываем
    this.broadcast(room);
  }

  // Жалоба на соперника: уходит в админку (не чаще раза в час на одного игрока).
  async reportPlayer(ws, room, user, msg) {
    const p = room.players[msg.seat];
    if (!Number.isInteger(msg.seat) || !p || p.id === user.id) throw new Error('Игрока нет за столом');
    const reason = ['abuse', 'cheat', 'spam', 'other'].includes(msg.reason) ? msg.reason : 'other';
    if (this.env.BANK) await this.bank('complain', { author: { id: user.id, name: user.name, photo: user.photo || '' }, user: p.id, reason, text: String(msg.text || '').slice(0, 300), ref: this.gameRef(room) });
    ws.send(JSON.stringify({ type: 'toast', text: 'Жалоба отправлена, спасибо' }));
  }

  // Слишком частые сообщения и реакции просто пропускаем.
  throttle(id, kind) {
    const key = `${kind}:${id}`;
    const now = Date.now();
    if (now - (this.last.get(key) || 0) < COOLDOWN[kind]) return false;
    this.last.set(key, now);
    return true;
  }

  // Чат лежит отдельно от комнаты: save() сбрасывает таймер хода, и спамом можно было бы тянуть время.
  async chat(room, user, text) {
    if (typeof text !== 'string') throw new Error('Пустое сообщение');
    text = maskBad(text.replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX), (await this.live()).badWords);
    if (!text || !this.throttle(user.id, 'chat')) return;
    const log = (await this.ctx.storage.get('chat')) || [];
    const entry = { by: user.id, name: user.name, text, t: Date.now() };
    log.push(entry);
    await this.ctx.storage.put('chat', log.slice(-CHAT_KEEP));
    this.sendEach((id) => ({ type: 'chat', msg: this.chatView(room, entry, id) }));
  }

  chatView(room, e, viewerId) {
    return { seat: room.players.findIndex((p) => p.id === e.by), name: e.name, text: e.text, t: e.t, mine: e.by === viewerId };
  }

  react(user, seat, id, room) {
    const mine = room?.players[seat]?.emo || FREE_EMOTES;
    if (!mine.includes(id)) throw new Error(REACTIONS.includes(id) || FREE_EMOTES.includes(id) ? 'Эта эмоция недоступна' : 'Неизвестная реакция');
    if (!this.throttle(user.id, 'react')) return;
    this.sendEach(() => ({ type: 'reaction', seat, id }));
  }

  // Рассылка всем подключённым; make получает id игрока и возвращает сообщение.
  sendEach(make) {
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      if (!user) continue;
      const msg = make(user.id);
      if (!msg) continue;
      try {
        ws.send(JSON.stringify(msg));
      } catch {
        // соединение уже закрыто
      }
    }
  }

  broadcast(room) {
    const people = room.players.map((p) => ({ name: p.name, photo: p.photo, gone: !!p.gone, frame: p.cos?.frame || '', pin: p.cos?.pin || '' }));
    const over = !!room.game?.over;
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      const seat = room.players.findIndex((p) => p.id === user?.id);
      if (seat < 0) continue;
      const payload = room.game
        ? {
            type: 'state', ...viewFor(room.game, seat), players: people,
            timeLeft: room.deadline ? Math.max(0, room.deadline - Date.now()) : 0, turnMs: TURN_MS, round: room.round,
            ...(over && room.result ? { money: room.result } : {}),
            perks: this.perksView(room, user.id),
            ...(room.perks[user.id]?.hintOn ? { playable: playableCards(room.game, seat) } : {}),
            ready: over ? room.players.map((p) => room.ready.includes(p.id)) : [],
            fair: room.fair ? { commit: room.fair.commit, ...(over ? { seed: room.fair.seed } : {}) } : null,
            paused: room.paused ? room.paused.reason || 'пауза' : null,
            readyLeft: over && room.readyUntil ? Math.max(0, room.readyUntil - Date.now()) : 0, readyMs: READY_MS,
          }
        : { type: 'lobby', opts: room.opts, players: people, you: seat };
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // соединение уже закрыто
      }
    }
  }
}
