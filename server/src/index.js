export { Room } from './room.js';
export { Matchmaker } from './match.js';
import { handleUpdate } from './bot.js';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET', 'access-control-allow-headers': '*' };

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/match/list') {
      if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
      const res = await env.MATCH.get(env.MATCH.idFromName('main')).fetch('https://match/list');
      return new Response(res.body, { headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/bot' && request.method === 'POST') return handleUpdate(request, env);
    const match = url.pathname.match(/^\/room\/([A-Za-z0-9_-]{6,32})$/);
    if (!match) return new Response('durak server ok');
    return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
  },
};
