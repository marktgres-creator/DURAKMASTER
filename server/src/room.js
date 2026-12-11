import { newGame, apply, viewFor, timeout, cleanOpts, actor } from './engine.js';
import { botMove } from './bot.js';
import { verifyInitData } from './auth.js';

export const TURN_MS = 30000;
export const REACTIONS = ['lol', 'cool', 'angry', 'cry', 'hmm', 'wow', 'crown', 'tomato'];
const BOT_NAMES = ['Бот Миша', 'Бот Лена', 'Бот Гена'];
const CHAT_KEEP = 40;
const CHAT_MAX = 200;
const COOLDOWN = { chat: 700, react: 1200 };

// Одна комната = один Durable Object: лобби, затем игра.
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.last = new Map(); // когда игрок в последний раз писал в чат / слал реакцию
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async load() {
    return (await this.ctx.storage.get('room')) || { players: [], opts: null, game: null, deadline: null, botAt: null };
  }

  // Сохраняет комнату, сбрасывает таймер хода и назначает ход боту, если очередь за ним.
  async save(room) {
    const live = room.game && !room.game.over;
    room.deadline = live ? Date.now() + TURN_MS : null;
    room.botAt = live && room.players[actor(room.game)]?.bot ? Date.now() + 700 + Math.floor(Math.random() * 900) : null;
    await this.ctx.storage.put('room', room);
    await this.schedule(room);
  }

  // У Durable Object один будильник: ставим его на ближайшее из двух событий.
  async schedule(room) {
    const times = [room.deadline, room.botAt].filter(Boolean);
    if (times.length) await this.ctx.storage.setAlarm?.(Math.min(...times));
  }

  async alarm() {
    const room = await this.load();
    if (!room.game || room.game.over) return;
    const now = Date.now();
    if (room.botAt && now >= room.botAt - 50) return this.botTurn(room);
    if (room.deadline && now >= room.deadline - 100) {
      room.game = timeout(room.game);
      room.deadline = room.botAt = null;
      await this.ctx.storage.put('room', room);
      this.broadcast(room);
      return this.botsReact(room);
    }
    await this.schedule(room);
  }

  async botTurn(room) {
    const seat = actor(room.game);
    let next = null;
    if (room.players[seat]?.bot) {
      for (const action of [botMove(room.game, seat), { type: 'take' }, { type: 'done' }]) {
        if (!action) continue;
        try {
          next = apply(room.game, seat, action);
          break;
        } catch {
          // эвристика ошиблась — пробуем запасной ход
        }
      }
    }
    if (!next) { // ходить нечем: пусть решит таймер хода
      room.botAt = null;
      await this.ctx.storage.put('room', room);
      return this.schedule(room);
    }
    room.game = next;
    await this.save(room);
    this.broadcast(room);
    if (next.over) this.botsReact(room);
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

      const wasOver = !!room.game?.over;
      if (msg.type === 'addBot' || msg.type === 'kickBot') {
        if (room.game || seat !== 0) throw new Error('Менять игроков может создатель до начала игры');
        if (msg.type === 'addBot') {
          if (room.players.length >= room.opts.seats) throw new Error('Лобби заполнено');
          this.addBots(room, 1);
        } else {
          const at = Number(msg.seat);
          if (!room.players[at]?.bot) throw new Error('Это не бот');
          room.players.splice(at, 1);
        }
      } else if (msg.type === 'start') {
        if (room.game && !room.game.over) throw new Error('Игра уже идёт');
        if (!room.game && seat !== 0) throw new Error('Начать может только создатель');
        if (room.players.length < 2) throw new Error('Нужно минимум два игрока');
        room.game = newGame(room.players.length, room.opts);
      } else if (msg.type === 'rematch') {
        if (!room.game?.over) throw new Error('Партия ещё идёт');
        room.game = newGame(room.players.length, room.opts);
      } else {
        if (!room.game) throw new Error('Игра ещё не началась');
        room.game = apply(room.game, seat, msg);
      }
      await this.save(room);
      this.broadcast(room);
      if (room.game?.over && !wasOver) this.botsReact(room);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: e.message }));
    }
  }

  async hello(ws, msg) {
    const user = await verifyInitData(msg.initData, this.env.BOT_TOKEN);
    if (!user) throw new Error('Откройте игру через Telegram');
    const room = await this.load();
    if (!room.players.some((p) => p.id === user.id)) {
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
      if (first && msg.solo === true) this.addBots(room, room.opts.seats - 1); // игра с ботами: места занимают боты
      if (room.players.length === room.opts.seats) room.game = newGame(room.players.length, room.opts);
      await this.save(room);
    }
    ws.serializeAttachment(user);
    const log = (await this.ctx.storage.get('chat')) || [];
    ws.send(JSON.stringify({ type: 'chatlog', messages: log.map((e) => this.chatView(room, e, user.id)) }));
    this.broadcast(room);
  }

  addBots(room, count) {
    for (let i = 0; i < count && room.players.length < room.opts.seats; i++) {
      let id = -1;
      while (room.players.some((p) => p.id === id)) id--;
      room.players.push({ id, name: BOT_NAMES[(-id - 1) % BOT_NAMES.length], photo: '', bot: true });
    }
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

  // Боты реагируют на конец партии: победитель задирает нос, проигравший плачет.
  botsReact(room) {
    const g = room.game;
    room.players.forEach((p, seat) => {
      if (!p.bot) return;
      this.sendEach(() => ({ type: 'reaction', seat, id: g.loser === null ? 'hmm' : g.loser === seat ? 'cry' : 'cool' }));
    });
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
    const people = room.players.map((p) => ({ name: p.name, photo: p.photo, bot: !!p.bot }));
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
