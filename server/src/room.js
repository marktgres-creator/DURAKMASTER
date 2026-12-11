import { newGame, apply, viewFor, timeout } from './engine.js';
import { verifyInitData } from './auth.js';

export const TURN_MS = 30000;

// Одна комната = один Durable Object.
export class Room {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }

  async fetch(request) {
    if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected websocket', { status: 426 });
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async load() {
    return (await this.ctx.storage.get('room')) || { players: [], game: null };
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
      if (seat < 0 || !room.game) throw new Error('Игра ещё не началась');
      room.game = msg.type === 'rematch' && room.game.over ? newGame() : apply(room.game, seat, msg);
      await this.save(room);
      this.broadcast(room);
    } catch (e) {
      ws.send(JSON.stringify({ type: 'error', message: e.message }));
    }
  }

  // Сохраняет комнату и сбрасывает таймер хода.
  async save(room) {
    room.deadline = room.game && !room.game.over ? Date.now() + TURN_MS : null;
    await this.ctx.storage.put('room', room);
    if (room.deadline) await this.ctx.storage.setAlarm?.(room.deadline);
  }

  async alarm() {
    const room = await this.load();
    if (!room.game || room.game.over || !room.deadline) return;
    if (Date.now() < room.deadline - 100) return void (await this.ctx.storage.setAlarm?.(room.deadline));
    room.game = timeout(room.game);
    room.deadline = null;
    await this.ctx.storage.put('room', room);
    this.broadcast(room);
  }

  async hello(ws, msg) {
    const user = await verifyInitData(msg.initData, this.env.BOT_TOKEN);
    if (!user) throw new Error('Откройте игру через Telegram');
    const room = await this.load();
    if (!room.players.some((p) => p.id === user.id)) {
      if (room.players.length >= 2) throw new Error('Комната занята');
      room.players.push(user);
      if (room.players.length === 2) room.game = newGame();
      await this.save(room);
    }
    ws.serializeAttachment(user);
    this.broadcast(room);
  }

  broadcast(room) {
    for (const ws of this.ctx.getWebSockets()) {
      const user = ws.deserializeAttachment();
      const seat = room.players.findIndex((p) => p.id === user?.id);
      if (seat < 0) continue;
      const payload = room.game
        ? { type: 'state', ...viewFor(room.game, seat), opponent: room.players[1 - seat].name, avatars: room.players.map((p) => p.photo), names: room.players.map((p) => p.name),
          timeLeft: room.deadline ? Math.max(0, room.deadline - Date.now()) : 0, turnMs: TURN_MS }
        : { type: 'waiting' };
      try {
        ws.send(JSON.stringify(payload));
      } catch {
        // соединение уже закрыто
      }
    }
  }
}
