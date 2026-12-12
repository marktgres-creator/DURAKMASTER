import { newGame, apply, viewFor, timeout, cleanOpts, forfeit } from './engine.js';
import { verifyInitData } from './auth.js';

export const TURN_MS = 30000;
export const READY_MS = 15000; // сколько у игроков на согласие сыграть ещё раз
export const GRACE_MS = 20000; // сколько ждём вернувшегося игрока, прежде чем выкинуть его из-за стола
export const REACTIONS = ['lol', 'cool', 'angry', 'cry', 'hmm', 'wow', 'crown', 'tomato'];
const CHAT_KEEP = 40;
const CHAT_MAX = 200;
const COOLDOWN = { chat: 700, react: 1200 };

// Одна комната = один Durable Object: лобби, затем игра.
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.last = new Map(); // когда игрок в последний раз писал в чат / слал реакцию
    this.roomId = null; // имя комнаты из адреса; нужно для списка открытых столов
  }

  async fetch(request) {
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
    return room;
  }

  // Сохраняет комнату, сбрасывает таймер хода и обновляет запись в списке открытых столов.
  async save(room) {
    room.deadline = room.game && !room.game.over ? Date.now() + TURN_MS : null;
    await this.ctx.storage.put('room', room);
    await this.schedule(room);
    await this.announce(room);
  }

  // У Durable Object один будильник: ставим его на ближайшее событие (ход, согласие на новую партию, возвращение).
  async schedule(room) {
    const times = [room.deadline, room.readyUntil, ...room.dropAt.map((d) => d.at)].filter(Boolean);
    if (times.length) await this.ctx.storage.setAlarm?.(Math.min(...times));
  }

  // Открытый стол со свободными местами показываем в «Найти игру»; заполненный или начатый убираем.
  async announce(room) {
    const match = this.env.MATCH;
    if (!match || !room.id || !room.opts?.public) return;
    const open = !room.game && room.players.length > 0 && room.players.length < room.opts.seats;
    const sig = `${open}:${room.players.length}`;
    if (sig === this.listed) return;
    this.listed = sig;
    const { seats, deckSize, transfer } = room.opts;
    const body = open ? { id: room.id, host: room.players[0].name, opts: { seats, deckSize, transfer }, players: room.players.length } : { id: room.id };
    try {
      await match.get(match.idFromName('main')).fetch(`https://match/${open ? 'set' : 'del'}`, { method: 'POST', body: JSON.stringify(body) });
    } catch {
      this.listed = null; // не вышло — попробуем при следующем изменении
    }
  }

  isOnline(id) {
    return this.ctx.getWebSockets().some((ws) => ws.deserializeAttachment()?.id === id);
  }

  // Игрок покидает стол: без партии место освобождается; в партии ему засчитывается поражение, и он вылетает;
  // после партии он просто не попадёт в следующую. Номера мест в уже сыгранной партии не сдвигаем.
  drop(room, id) {
    const seat = room.players.findIndex((p) => p.id === id);
    if (seat < 0) return;
    if (!room.game) room.players.splice(seat, 1);
    else {
      if (!room.game.over) room.game = forfeit(room.game, seat);
      room.players[seat].gone = true;
    }
  }

  // Партия закончилась: открываем 15 секунд на согласие. Кто не успел сходить, отключился или вышел — вылетает.
  advance(room) {
    const g = room.game;
    if (!g?.over || room.readyUntil) return;
    if ((g.timedOut || g.left) && room.players[g.loser]) room.players[g.loser].gone = true;
    room.readyUntil = Date.now() + READY_MS;
    room.ready = [];
  }

  startGame(room) {
    room.round += 1;
    room.ready = [];
    room.readyUntil = null;
    room.game = newGame(room.players.length, room.opts);
  }

  // Окно согласия закрылось: за столом остаются только согласившиеся. Двое и больше — новая партия, иначе ждём игроков.
  resolveReady(room) {
    const keep = room.players.filter((p) => !p.gone && room.ready.includes(p.id));
    const out = room.players.filter((p) => !keep.includes(p));
    room.players = keep;
    room.dropAt = room.dropAt.filter((d) => keep.some((p) => p.id === d.id));
    room.ready = [];
    room.readyUntil = null;
    if (keep.length >= 2) this.startGame(room);
    else room.game = null;
    return out;
  }

  // Сохранить изменения и разослать их. force — окно согласия истекло, не дожидаясь всех.
  async commit(room, force = false) {
    this.advance(room);
    const alive = room.players.filter((p) => !p.gone);
    const out = room.game?.over && (force || alive.every((p) => room.ready.includes(p.id))) ? this.resolveReady(room) : [];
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

  async alarm() {
    const room = await this.load();
    const now = Date.now();
    let touched = false;
    for (const d of [...room.dropAt]) {
      if (d.at > now + 50) continue;
      room.dropAt = room.dropAt.filter((x) => x.id !== d.id);
      touched = true;
      if (!this.isOnline(d.id)) this.drop(room, d.id);
    }
    if (room.game && !room.game.over && room.deadline && now >= room.deadline - 100) {
      room.game = timeout(room.game);
      touched = true;
    }
    const expired = room.game?.over && room.readyUntil && now >= room.readyUntil - 100;
    if (touched || expired) return this.commit(room, !!expired);
    await this.schedule(room);
  }

  // Закрытое соединение: даём время вернуться (мобильная сеть любит моргать), потом выкидываем.
  async webSocketClose(ws) {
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

  async webSocketMessage(ws, raw) {
    try {
      if (typeof raw !== 'string' || raw.length > 8192) throw new Error('Неверное сообщение');
      const msg = JSON.parse(raw);
      if (msg.type === 'hello') return await this.hello(ws, msg);

      const user = ws.deserializeAttachment();
      if (!user) throw new Error('Нет авторизации');
      const room = await this.load();
      const seat = room.players.findIndex((p) => p.id === user.id);
      if (seat < 0) throw new Error('Вы не в этой комнате');

      if (msg.type === 'chat') return await this.chat(room, user, msg.text);
      if (msg.type === 'react') return this.react(user, seat, msg.id);

      if (msg.type === 'leave') {
        this.drop(room, user.id);
        ws.serializeAttachment(null);
        return await this.commit(room);
      } else if (msg.type === 'start') {
        if (room.game) throw new Error('Игра уже идёт');
        if (seat !== 0) throw new Error('Начать может только создатель');
        if (room.players.length < 2) throw new Error('Нужно минимум два игрока');
        this.startGame(room);
      } else if (msg.type === 'ready') {
        if (!room.game?.over || !room.readyUntil) throw new Error('Сейчас не нужно');
        if (room.players[seat].gone) throw new Error('Вы вылетели со стола');
        if (!room.ready.includes(user.id)) room.ready.push(user.id);
      } else {
        if (!room.game) throw new Error('Игра ещё не началась');
        room.game = apply(room.game, seat, msg);
      }
      await this.commit(room);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: e.message }));
    }
  }

  async hello(ws, msg) {
    const user = await verifyInitData(msg.initData, this.env.BOT_TOKEN);
    if (!user) throw new Error('Откройте игру через Telegram');
    const room = await this.load();
    room.id ||= this.roomId;
    room.dropAt = room.dropAt.filter((d) => d.id !== user.id); // вернулся вовремя
    if (room.players.some((p) => p.id === user.id)) {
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
      room.players.push(user);
      if (room.players.length === room.opts.seats) this.startGame(room);
      await this.save(room);
    }
    ws.serializeAttachment(user);
    const log = (await this.ctx.storage.get('chat')) || [];
    ws.send(JSON.stringify({ type: 'chatlog', messages: log.map((e) => this.chatView(room, e, user.id)) }));
    this.broadcast(room);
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
    text = text.replace(/\s+/g, ' ').trim().slice(0, CHAT_MAX);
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

  react(user, seat, id) {
    if (!REACTIONS.includes(id)) throw new Error('Неизвестная реакция');
    if (!this.throttle(user.id, 'react')) return;
    this.sendEach(() => ({ type: 'reaction', seat, id }));
  }

  // Рассылка всем подключённым; make получает id игрока и возвращает сообщение.
  sendEach(make) {
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      if (!user) continue;
      try {
        ws.send(JSON.stringify(make(user.id)));
      } catch {
        // соединение уже закрыто
      }
    }
  }

  broadcast(room) {
    const people = room.players.map((p) => ({ name: p.name, photo: p.photo, gone: !!p.gone }));
    const over = !!room.game?.over;
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      const seat = room.players.findIndex((p) => p.id === user?.id);
      if (seat < 0) continue;
      const payload = room.game
        ? {
            type: 'state', ...viewFor(room.game, seat), players: people,
            timeLeft: room.deadline ? Math.max(0, room.deadline - Date.now()) : 0, turnMs: TURN_MS, round: room.round,
            ready: over ? room.players.map((p) => room.ready.includes(p.id)) : [],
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
