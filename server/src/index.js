export { Room } from './room.js';
export { Matchmaker } from './match.js';
export { Bank } from './bank.js';
export { Hall } from './hall.js';
import { handleUpdate } from './bot.js';
import { missingChannels, probeChannel, normChannel } from './tg.js';
import { verifyInitData } from './auth.js';
import { MICRO } from './money.js';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-methods': 'GET, POST, OPTIONS', 'access-control-allow-headers': 'content-type, x-init-data' };
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
const bank = (env) => env.BANK.get(env.BANK.idFromName('main'));

async function rpc(env, body) {
  const res = await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify(body) });
  return json(await res.json(), res.status);
}

// Сумма от клиента приходит в долларах; переводим в микро-доллары и отсекаем мусор.
const money = (x) => {
  const n = Math.round(Number(x) * MICRO);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const isAdmin = (env, user) => String(user.id) === String(env.ADMIN_ID);

// На какие обязательные каналы игрок не подписан (владельца не проверяем).
async function needSub(env, user, subscribe, fresh = false) {
  if (!subscribe?.required || !subscribe.channels?.length || isAdmin(env, user)) return [];
  return missingChannels(env, user.id, subscribe.channels, { fresh });
}

// Все запросы кошелька подписаны initData из Telegram; владелец определяется по ADMIN_ID, а не по словам клиента.
async function api(request, env, url) {
  if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
  if (!env.BANK) return json({ error: 'Кошелёк недоступен' }, 503);
  const user = await verifyInitData(request.headers.get('x-init-data'), env.BOT_TOKEN);
  if (!user) return json({ error: 'Откройте игру через Telegram' }, 401);
  const path = url.pathname.slice('/api/'.length);
  const body = request.method === 'POST' ? await request.json().catch(() => ({})) : {};
  const u = { id: user.id, name: user.name, photo: user.photo || '' };
  switch (path) {
    case 'me': {
      const res = await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'me', user: u }) });
      const me = await res.json();
      const missing = res.ok ? await needSub(env, user, me.cfg?.subscribe) : [];
      return json({ ...me, admin: isAdmin(env, user), needSub: missing }, res.status);
    }
    case 'subcheck': {
      const cfg = await (await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'pubCfg' }) })).json();
      return json({ needSub: await needSub(env, user, cfg.subscribe, true) });
    }
    case 'adult': return rpc(env, { op: 'adult', user: u });
    case 'history': return rpc(env, { op: 'history', user: u });
    case 'deposit': return rpc(env, { op: 'deposit', user: u, provider: String(body.provider), amount: money(body.amount) });
    case 'deposit/check': return rpc(env, { op: 'depositCheck', user: u, id: String(body.id) });
    case 'withdraw': return rpc(env, { op: 'withdraw', user: u, provider: String(body.provider), amount: money(body.amount) });
    default: break;
  }
  if (path.startsWith('admin/')) {
    if (String(user.id) !== String(env.ADMIN_ID)) return json({ error: 'Нет доступа' }, 403);
    const a = { admin: true };
    switch (path) {
      case 'admin/summary': return rpc(env, { op: 'a.summary', ...a });
      case 'admin/users': return rpc(env, { op: 'a.users', ...a, q: String(body.q || ''), limit: body.limit });
      case 'admin/user': return rpc(env, { op: 'a.user', ...a, id: Number(body.id) });
      case 'admin/withdrawals': return rpc(env, { op: 'a.withdrawals', ...a, status: body.status ? String(body.status) : '' });
      case 'admin/withdrawal': return rpc(env, { op: 'a.withdrawal', ...a, id: String(body.id), action: String(body.action) });
      case 'admin/settings': return rpc(env, { op: 'a.settings', ...a, patch: body.patch });
      case 'admin/ban': return rpc(env, { op: 'a.ban', ...a, id: Number(body.id), banned: !!body.banned });
      case 'admin/probe': return rpc(env, { op: 'a.probe', ...a, provider: String(body.provider) });
      case 'admin/plog': return rpc(env, { op: 'a.plog', ...a });
      case 'admin/credit': return rpc(env, { op: 'a.credit', ...a, id: String(body.id) });
      case 'admin/adjust': return rpc(env, { op: 'a.adjust', ...a, id: Number(body.id), dir: String(body.dir), amount: money(body.amount), all: body.all === true, note: String(body.note || '') });
      case 'admin/topup': return rpc(env, { op: 'a.topup', ...a, provider: String(body.provider), amount: money(body.amount) });
      case 'admin/topups': return rpc(env, { op: 'a.topups', ...a });
      case 'admin/topup/check': return rpc(env, { op: 'a.topupCheck', ...a, id: String(body.id) });
      case 'admin/broadcast': return rpc(env, { op: 'a.broadcast', ...a, text: String(body.text || ''), button: body.button !== false, test: body.test === true });
      case 'admin/broadcast/status': return rpc(env, { op: 'a.broadcastStatus', ...a });
      case 'admin/broadcast/cancel': return rpc(env, { op: 'a.broadcastCancel', ...a });
      case 'admin/channel/parse': {
        const ch = normChannel(body.input);
        if (!ch) return json({ error: 'Укажите канал как @username, ссылку t.me/… или id вида -100…' }, 400);
        return json({ channel: { ...ch, ...(await probeChannel(env, ch.chat)) } });
      }
      case 'admin/channel/probe': return json(await probeChannel(env, String(body.chat || '')));
      default: break;
    }
  }
  return json({ error: 'Не найдено' }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith('/api/')) return api(request, env, url);
    // Уведомления кошельков: только повод проверить счёт через API, поэтому подделка webhook ничего не зачисляет.
    const hook = url.pathname.match(/^\/pay\/(cryptobot|xrocket)$/);
    if (hook && request.method === 'POST' && env.BANK) {
      const h = (name) => request.headers.get(name) || '';
      const sig = hook[1] === 'cryptobot' ? h('crypto-pay-api-signature') : h('signature') || h('rocket-pay-signature');
      const ts = hook[1] === 'xrocket' ? h('signature-timestamp') : '';
      await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'webhook', provider: hook[1], raw: (await request.text()).slice(0, 20_000), sig, ts }) });
      return new Response('ok');
    }
    if (url.pathname === '/pay/mock' && request.method === 'POST' && env.PAY_MOCK === '1' && env.BANK) {
      return rpc(env, { op: 'mockPay', ...(await request.json().catch(() => ({}))) });
    }
    if (url.pathname === '/match/list') {
      if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
      const res = await env.MATCH.get(env.MATCH.idFromName('main')).fetch('https://match/list');
      return new Response(res.body, { headers: { ...CORS, 'content-type': 'application/json', 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/bot' && request.method === 'POST') return handleUpdate(request, env);
    if (url.pathname === '/hall') return env.HALL.get(env.HALL.idFromName('main')).fetch(request); // общий чат
    const match = url.pathname.match(/^\/room\/([A-Za-z0-9_-]{6,32})$/);
    if (!match) return new Response('durak server ok');
    return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(request);
  },
};
