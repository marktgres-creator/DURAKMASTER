// Список открытых столов для «Найти игру». Комнаты сами сообщают сюда, когда в них есть свободные места.
const TTL = 20 * 60 * 1000; // стол без изменений дольше 20 минут из списка пропадает

export class Matchmaker {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    const all = (await this.ctx.storage.get('tables')) || {};
    const now = Date.now();
    for (const [id, t] of Object.entries(all)) if (now - t.t > TTL) delete all[id];
    if (pathname === '/set' || pathname === '/del') {
      const e = await request.json();
      if (pathname === '/del') delete all[e.id];
      else all[e.id] = { id: e.id, host: String(e.host).slice(0, 40), opts: e.opts, players: e.players, t: all[e.id]?.t || now };
      await this.ctx.storage.put('tables', all);
    } else if (pathname !== '/list') return new Response('not found', { status: 404 });
    const list = Object.values(all).sort((a, b) => a.t - b.t).slice(0, 30).map(({ id, host, opts, players }) => ({ id, host, opts, players }));
    return Response.json(list);
  }
}
