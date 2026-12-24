export { Room } from './room.js';
export { Matchmaker } from './match.js';
export { Bank } from './bank.js';
export { Hall } from './hall.js';
import { handleUpdate } from './bot.js';
import { missingChannels, probeChannel, normChannel, tgCall, tgFile } from './tg.js';
import { ROLES, OP_ROLE } from './backoffice.js';
import { verifyInitData } from './auth.js';
import { MICRO } from './money.js';
import { liveEnv } from './secrets.js';
import { extBalances } from './extwallets.js';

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

// Имя бота — для кнопки «Поддержка» (запоминаем на время жизни Worker).
let botName = null;
let botToken = null;
async function botUsername(env) {
  if (botName !== null && botToken === env.BOT_TOKEN) return botName;
  botToken = env.BOT_TOKEN;
  const r = await tgCall(env, 'getMe', {});
  botName = r.ok ? r.result.username || '' : '';
  return botName;
}

// Права в админке: владелец (ADMIN_ID) может всё, операторы — по ролям из настроек.
const roleCache = new Map();
async function staffOf(env, user) {
  if (isAdmin(env, user)) return { owner: true, roles: [...ROLES] };
  const hit = roleCache.get(user.id);
  if (hit && Date.now() - hit.at < 30_000) return hit.v;
  const r = await (await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'roles', id: user.id }) })).json().catch(() => ({ roles: [] }));
  const v = { owner: false, roles: r.roles || [] };
  roleCache.set(user.id, { at: Date.now(), v });
  return v;
}
// need: null — любой сотрудник, 'owner' — только владелец, строка или список ролей — хотя бы одна из них.
const allowed = (staff, need) => staff.owner || (need !== 'owner' && (need === null ? staff.roles.length > 0 : [].concat(need).some((r) => staff.roles.includes(r))));

// Админские пути → операции банка (+ перевод сумм из долларов в микродоллары).
const ADMIN = {
  secrets: ['a.secrets'], 'secrets/set': ['a.secretSet', (b) => ({ name: String(b.name || ''), value: String(b.value || '') })],
  summary: ['a.summary'], badges: ['a.badges'], users: ['a.users'], user: ['a.user', (b) => ({ id: Number(b.id) })], withdrawals: ['a.withdrawals'],
  withdrawal: ['a.withdrawal', (b) => ({ id: String(b.id), action: String(b.action), reason: String(b.reason || ''), txid: String(b.txid || '') })],
  settings: ['a.settings'], ban: ['a.ban', (b) => ({ id: Number(b.id), banned: !!b.banned })], probe: ['a.probe'], plog: ['a.plog'], credit: ['a.credit', (b) => ({ id: String(b.id) })],
  adjust: ['a.adjust', (b) => ({ id: Number(b.id), dir: String(b.dir), amount: money(b.amount), all: b.all === true, note: String(b.note || '') })],
  topup: ['a.topup', (b) => ({ provider: String(b.provider), amount: money(b.amount) })], topups: ['a.topups'], 'topup/check': ['a.topupCheck', (b) => ({ id: String(b.id) })],
  broadcast: ['a.broadcast', (b) => ({ text: String(b.text || ''), button: b.button !== false, test: b.test === true })], 'broadcast/status': ['a.broadcastStatus'], 'broadcast/cancel': ['a.broadcastCancel'],
  audit: ['a.audit'], alerts: ['a.alerts'], 'alert/resolve': ['a.alertResolve', (b) => ({ id: Number(b.id), note: String(b.note || ''), unfreeze: b.unfreeze === true })],
  flag: ['a.flag', (b) => ({ id: Number(b.id), note: String(b.note || '') })],
  'user/edit': ['a.userEdit', (b) => ({ id: Number(b.id), patch: b.patch || {} })], sanction: ['a.sanction', (b) => ({ id: Number(b.id), kind: String(b.kind), value: b.kind === 'limit' ? money(b.value) : Number(b.value) || 0, note: String(b.note || '') })],
  complaints: ['a.complaints'], 'complaint/resolve': ['a.complaintResolve', (b) => ({ id: Number(b.id), resolution: String(b.resolution || '') })],
  tickets: ['a.tickets', (b) => ({ status: String(b.status || 'open'), category: String(b.category || ''), mine: b.mine === true })], 'ticket/assign': ['a.ticketAssign', (b) => ({ id: Number(b.id), unassign: b.unassign === true })], ticket: ['a.ticket', (b) => ({ id: Number(b.id) })], 'ticket/reply': ['a.ticketReply', (b) => ({ id: Number(b.id), text: String(b.text || ''), close: b.close === true })],
  'ticket/close': ['a.ticketClose', (b) => ({ id: Number(b.id) })],
  promos: ['a.promos'], 'promo/create': ['a.promoCreate', (b) => ({ code: String(b.code || ''), amount: money(b.amount), maxUses: Number(b.maxUses) || 1, days: Number(b.days) || 0, note: String(b.note || ''), reward: String(b.reward || '') })],
  'promo/toggle': ['a.promoToggle', (b) => ({ code: String(b.code), active: !!b.active })],
  pnl: ['a.pnl'], dash: ['a.dash'], boosts: ['a.boostEcon'], games: ['a.games', (b) => ({ user: Number(b.user) || 0, ref: String(b.ref || ''), limit: b.limit })], rng: ['a.rng'], recon: ['a.recon'],
  chart: ['a.chart', (b) => ({ metric: String(b.metric || 'revenue'), range: String(b.range || 'month') })], refs: ['a.refs'],
  cups: ['a.cups'], cup: ['a.cup', (b) => ({ id: Number(b.id) })], 'cup/cancel': ['a.cupCancel', (b) => ({ id: Number(b.id), reason: String(b.reason || '') })],
  'cup/create': ['a.cupCreate', (b) => ({ title: String(b.title || ''), buyin: b.buyin === 0 || b.buyin === '0' ? 0 : money(b.buyin), feePct: Number(b.feePct), maxPlayers: Number(b.maxPlayers), minPlayers: Number(b.minPlayers),
    startAt: Number(b.startAt), deckSize: Number(b.deckSize), transfer: b.transfer === true, cheat: b.cheat === true, payouts: Array.isArray(b.payouts) ? b.payouts.slice(0, 4) : undefined, prizes: Array.isArray(b.prizes) ? b.prizes.slice(0, 4).map(String) : [] })],
  replay: ['a.replay', (b) => ({ ref: String(b.ref || '') })],
  kill: ['a.kill', (b) => ({ on: !!b.on, reason: String(b.reason || '') })], counts: ['a.counts'],
  wipe: ['a.wipe', (b) => ({ what: Array.isArray(b.what) ? b.what.map(String) : [], confirm: String(b.confirm || '') })],
  'user/wipe': ['a.userWipe', (b) => ({ id: Number(b.id), what: String(b.what) })], export: ['a.export', (b) => ({ table: String(b.table || '') })],
  csv: ['a.sendCsv', (b) => ({ kind: String(b.kind || 'pnl'), days: Number(b.days) || 90 })], restore: ['a.restore', (b) => ({ minutes: Number(b.minutes) })],
};

// Все запросы подписаны initData из Telegram; владелец определяется по ADMIN_ID, а не по словам клиента.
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
      const ip = request.headers.get('cf-connecting-ip') || '';
      const res = await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'me', user: { ...u, start: user.start }, ip }) });
      const me = await res.json();
      const missing = res.ok ? await needSub(env, user, me.cfg?.subscribe) : [];
      const staff = await staffOf(env, user);
      return json({ ...me, admin: staff.owner || staff.roles.length > 0, staff, needSub: missing, bot: await botUsername(env) }, res.status);
    }
    case 'subcheck': {
      const cfg = await (await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'pubCfg' }) })).json();
      return json({ needSub: await needSub(env, user, cfg.subscribe, true) });
    }
    case 'adult': case 'terms': return rpc(env, { op: 'terms', user: u });
    case 'history': return rpc(env, { op: 'history', user: u });
    case 'deposit': return rpc(env, { op: 'deposit', user: u, provider: String(body.provider), amount: money(body.amount) });
    case 'deposit/check': return rpc(env, { op: 'depositCheck', user: u, id: String(body.id) });
    case 'withdraw': return rpc(env, { op: 'withdraw', user: u, provider: String(body.provider), amount: money(body.amount), address: String(body.address || '') });
    case 'promo': return rpc(env, { op: 'promo', user: u, code: String(body.code || '') });
    case 'shop': return rpc(env, { op: 'shop', user: u });
    case 'buy': return rpc(env, { op: 'buy', user: u, item: String(body.item || ''), currency: body.currency === 'coins' ? 'coins' : 'usd' });
    case 'equip': return rpc(env, { op: 'equip', user: u, kind: String(body.kind || ''), item: String(body.item || '') });
    case 'emoset': return rpc(env, { op: 'emoset', user: u, list: Array.isArray(body.list) ? body.list.slice(0, 20).map(String) : [] });
    case 'pin': return rpc(env, { op: 'pin', user: u, id: String(body.id || '') });
    case 'tophide': return rpc(env, { op: 'topHide', user: u, hide: body.hide === true });
    case 'achievements': return rpc(env, { op: 'achievements', user: u });
    case 'top': return rpc(env, { op: 'top', kind: String(body.kind || 'won'), period: String(body.period || 'week'), viewer: user.id });
    case 'ref': return rpc(env, { op: 'refInfo', user: u });
    case 'ref/claim': return rpc(env, { op: 'refClaim', user: u });
    case 'ref/bind': return rpc(env, { op: 'refBind', user: u, code: String(body.code || '') });
    case 'daily': return rpc(env, { op: 'daily', user: u });
    case 'status': return rpc(env, { op: 'status', user: u });
    case 'lang': return rpc(env, { op: 'setLang', user: u, lang: String(body.lang || 'ru') });
    case 'friends': return rpc(env, { op: 'friends', user: u });
    case 'friend/add': return rpc(env, { op: 'friendAdd', user: u, code: String(body.code || '') });
    case 'friend/accept': return rpc(env, { op: 'friendAccept', user: u, fid: String(body.fid || '') });
    case 'friend/remove': return rpc(env, { op: 'friendRemove', user: u, fid: String(body.fid || '') });
    case 'friend/invite': return rpc(env, { op: 'friendInvite', user: u, fid: String(body.fid || ''), room: String(body.room || '') });
    case 'tickets': return rpc(env, { op: 'myTickets', user: u });
    case 'ticket/open': return rpc(env, { op: 'ticketOpen', user: u, category: String(body.category || ''), subject: String(body.subject || ''), text: String(body.text || '') });
    case 'ticket': return rpc(env, { op: 'ticketThread', user: u, id: Number(body.id) });
    case 'ticket/send': return rpc(env, { op: 'ticketSend', user: u, id: Number(body.id), text: String(body.text || '') });
    case 'replays': return rpc(env, { op: 'replays', user: u });
    case 'replay': return rpc(env, { op: 'replay', user: u, ref: String(body.ref || '') });
    case 'cups': return rpc(env, { op: 'cups', user: u });
    case 'cup': return rpc(env, { op: 'cup', user: u, id: Number(body.id) });
    case 'cup/join': return rpc(env, { op: 'cupJoin', user: u, id: Number(body.id) });
    case 'cup/leave': return rpc(env, { op: 'cupLeave', user: u, id: Number(body.id) });
    // case 'season': return rpc(env, { op: 'seasonMe', user: u }); // сезоны: включить вместе с features.seasons
    default: break;
  }
  if (!path.startsWith('admin/')) return json({ error: 'Не найдено' }, 404);
  const staff = await staffOf(env, user);
  if (!staff.owner && !staff.roles.length) return json({ error: 'Нет доступа' }, 403);
  const name = path.slice('admin/'.length);
  const actor = { id: user.id, name: user.name, roles: staff.owner ? ['owner', ...staff.roles] : staff.roles };
  const deny = () => json({ error: 'Недостаточно прав для этого раздела' }, 403);

  // То, что делает сам Worker: каналы, живые столы, файлы из поддержки.
  if (name === 'channel/parse' || name === 'channel/probe') {
    if (!allowed(staff, 'settings')) return deny();
    if (name === 'channel/probe') return json(await probeChannel(env, String(body.chat || '')));
    const ch = normChannel(body.input);
    if (!ch) return json({ error: 'Укажите канал как @username, ссылку t.me/… или id вида -100…' }, 400);
    return json({ channel: { ...ch, ...(await probeChannel(env, ch.chat)) } });
  }
  if (name === 'extwallets') {
    if (!allowed(staff, 'money')) return deny();
    return json(await extBalances(env));
  }
  if (name === 'tables') {
    if (!allowed(staff, ['tables', 'moderation'])) return deny();
    const res = await env.MATCH.get(env.MATCH.idFromName('main')).fetch('https://match/livelist');
    return json({ items: await res.json() });
  }
  if (name === 'table') {
    const act = String(body.action);
    if (!allowed(staff, ['kick', 'mute', 'unmute'].includes(act) ? ['tables', 'moderation'] : 'tables')) return deny();
    const id = String(body.id || '');
    if (!/^[A-Za-z0-9_-]{6,32}$/.test(id)) return json({ error: 'Неверный стол' }, 400);
    const res = await env.ROOMS.get(env.ROOMS.idFromName(id)).fetch('https://room/__admin', { method: 'POST', body: JSON.stringify({ action: act, reason: String(body.reason || ''), actor, user: Number(body.user) || 0, minutes: Number(body.minutes) || 0 }) });
    const r = await res.json();
    await bank(env).fetch('https://bank/rpc', { method: 'POST', body: JSON.stringify({ op: 'auditTable', admin: true, actor, id, action: String(body.action), reason: String(body.reason || ''), ok: res.ok }) }).catch(() => {});
    return json(r, res.status);
  }
  if (name === 'file') {
    if (!allowed(staff, 'support') && !allowed(staff, 'players')) return deny();
    const f = await tgFile(env, String(body.id || ''));
    if (!f) return json({ error: 'Файл недоступен' }, 404);
    return new Response(f.body, { headers: { ...CORS, 'content-type': f.headers.get('content-type') || 'application/octet-stream', 'cache-control': 'no-store' } });
  }

  const def = ADMIN[name];
  if (!def) return json({ error: 'Не найдено' }, 404);
  const [op, prep] = def;
  if (!allowed(staff, OP_ROLE[op] ?? null)) return deny();
  const args = prep ? prep(body) : { ...body };
  if (op === 'a.settings' && !staff.owner && body.patch && 'operators' in body.patch) return json({ error: 'Операторов меняет только владелец' }, 403);
  return rpc(env, { ...args, op, admin: true, actor, origin: url.origin, code: body.code ? String(body.code) : undefined });
}

export default {
  async fetch(request, baseEnv) {
    const env = await liveEnv(baseEnv);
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
    // Наблюдение за столом из админки: initData в адресе (у WebSocket нет своих заголовков), права проверяем здесь.
    const spec = url.pathname.match(/^\/room\/([A-Za-z0-9_-]{6,32})\/spec$/);
    if (spec) {
      const user = await verifyInitData(url.searchParams.get('init') || '', env.BOT_TOKEN);
      if (!user) return new Response('forbidden', { status: 403 });
      const staff = await staffOf(env, user);
      if (!allowed(staff, ['tables', 'moderation'])) return new Response('forbidden', { status: 403 });
      const headers = new Headers(request.headers);
      headers.set('x-spec', JSON.stringify({ id: user.id, name: user.name, roles: staff.owner ? ['owner', ...staff.roles] : staff.roles }));
      return env.ROOMS.get(env.ROOMS.idFromName(spec[1])).fetch(new Request(request, { headers }));
    }
    const match = url.pathname.match(/^\/room\/([A-Za-z0-9_-]{6,32})$/);
    if (!match) return new Response('durak server ok');
    const clean = new Headers(request.headers);
    clean.delete('x-spec'); // этот заголовок ставит только сам Worker
    return env.ROOMS.get(env.ROOMS.idFromName(match[1])).fetch(new Request(request, { headers: clean }));
  },
};
