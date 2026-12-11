export { Room } from './room.js';

export default {
  async fetch(request, env) {
    const match = new URL(request.url).pathname.match(/^\/room\/([A-Za-z0-9_-]{6,32})$/);
    if (!match) return new Response('durak server ok');
    return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
  },
};
