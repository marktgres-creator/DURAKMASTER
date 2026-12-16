// Список открытых столов для «Найти игру» и живые столы для админки. Комнаты сами сообщают сюда о своём состоянии.
const TTL = 20 * 60 * 1000; // стол без изменений дольше 20 минут из списков пропадает

export class Matchmaker {
  constructor(ctx) {
    this.ctx = ctx;
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    const now = Date.now();
    if (['/live', '/unlive', '/livelist'].includes(pathname)) {
      const live = (await this.ctx.storage.get('live')) || {};
      for (const [id, t] of Object.entries(live)) if (now - t.t > TTL) delete live[id];
      if (pathname !== '/livelist') {
        const e = await request.json();
        if (pathname === '/unlive') delete live[e.id];
        else live[e.id] = { ...e, t: now, since: live[e.id]?.since || now };
        await this.ctx.storage.put('live', live);
        return Response.json({ ok: true });
      }
      return Response.json(Object.values(live).sort((a, b) => b.t - a.t).slice(0, 200));
    }
    const all = (await this.ctx.storage.get('tables')) || {};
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
