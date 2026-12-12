import { newGame, apply, viewFor, timeout, cleanOpts, forfeit } from './engine.js';
import { verifyInitData } from './auth.js';

export const TURN_MS = 30000;
export const REACTIONS = ['lol', 'cool', 'angry', 'cry', 'hmm', 'wow', 'crown', 'tomato'];
const CHAT_KEEP = 40;
const CHAT_MAX = 200;
const COOLDOWN = { chat: 700, react: 1200 };
const LOBBY_GRACE_MS = 20000; // сколько ждём переподключения игрока, прежде чем убрать его из лобби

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
    return (await this.ctx.storage.get('room')) || { players: [], opts: null, game: null, deadline: null };
  }

  // Сохраняет комнату, сбрасывает таймер хода и обновляет запись в списке открытых столов.
  async save(room) {
    room.deadline = room.game && !room.game.over ? Date.now() + TURN_MS : null;
    await this.ctx.storage.put('room', room);
    if (room.deadline) await this.ctx.storage.setAlarm?.(room.deadline);
    await this.announce(room);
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

  async alarm() {
    const room = await this.load();
    if (!room.game) return this.prune(room);
    if (room.game.over || !room.deadline) return;
    if (Date.now() < room.deadline - 100) return void (await this.ctx.storage.setAlarm?.(room.deadline));
    room.game = timeout(room.game);
    room.deadline = null;
    await this.ctx.storage.put('room', room);
    this.broadcast(room);
  }

  // Лобби: тех, кто закрыл приложение и не вернулся, убираем, чтобы стол не висел пустым.
  async prune(room) {
    const online = new Set(this.ctx.getWebSockets().map((ws) => ws.deserializeAttachment()?.id));
    const stay = room.players.filter((p) => online.has(p.id));
    if (stay.length === room.players.length) return;
    room.players = stay;
    await this.save(room);
    this.broadcast(room);
  }

  async webSocketClose() {
    const room = await this.load();
    if (!room.game && room.players.length) await this.ctx.storage.setAlarm?.(Date.now() + LOBBY_GRACE_MS);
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
        return await this.leave(room, ws, seat);
      } else if (msg.type === 'start') {
        if (room.game && !room.game.over) throw new Error('Игра уже идёт');
        if (!room.game && seat !== 0) throw new Error('Начать может только создатель');
        if (room.players.length < 2) throw new Error('Нужно минимум два игрока');
        room.game = newGame(room.players.length, room.opts);
      } else if (msg.type === 'rematch') {
        if (!room.game?.over) throw new Error('Партия ещё идёт');
        room.players = room.players.filter((p) => !p.left); // вышедшие в новую партию не попадают
        room.game = room.players.length >= 2 ? newGame(room.players.length, room.opts) : null; // иначе — снова лобби
      } else {
        if (!room.game) throw new Error('Игра ещё не началась');
        room.game = apply(room.game, seat, msg);
      }
      await this.save(room);
      this.broadcast(room);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: e.message }));
    }
  }

  async hello(ws, msg) {
    const user = await verifyInitData(msg.initData, this.env.BOT_TOKEN);
    if (!user) throw new Error('Откройте игру через Telegram');
    const room = await this.load();
    room.id ||= this.roomId;
    const back = room.players.find((p) => p.id === user.id);
    if (back?.left) delete back.left;
    if (!back) {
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
      if (room.players.length === room.opts.seats) room.game = newGame(room.players.length, room.opts);
      await this.save(room);
    }
    ws.serializeAttachment(user);
    const log = (await this.ctx.storage.get('chat')) || [];
    ws.send(JSON.stringify({ type: 'chatlog', messages: log.map((e) => this.chatView(room, e, user.id)) }));
    this.broadcast(room);
  }

  // Выход: в лобби — освобождаем место, посреди партии — засчитываем поражение, после партии — не зовём на реванш.
  async leave(room, ws, seat) {
    if (!room.game) room.players.splice(seat, 1);
    else {
      if (!room.game.over) room.game = forfeit(room.game, seat);
      room.players[seat].left = true;
    }
    ws.serializeAttachment(null);
    await this.save(room);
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
    const people = room.players.map((p) => ({ name: p.name, photo: p.photo, left: !!p.left }));
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      const seat = room.players.findIndex((p) => p.id === user?.id);
      if (seat < 0) continue;
      const payload = room.game
        ? {
            type: 'state', ...viewFor(room.game, seat), players: people,
            timeLeft: room.deadline ? Math.max(0, room.deadline - Date.now()) : 0, turnMs: TURN_MS,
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
