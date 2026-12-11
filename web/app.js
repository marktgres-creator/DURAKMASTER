const tg = window.Telegram.WebApp;
tg.ready();
tg.expand();
tg.disableVerticalSwipes?.(); // иначе свайп по карте сворачивает приложение

const $ = (id) => document.getElementById(id);
const SYMBOLS = { S: '♠', H: '♥', D: '♦', C: '♣' };
const RANKS = '23456789TJQKA';
const rankText = (c) => (c[0] === 'T' ? '10' : c[0]);
const PIPS = {
  2: [[50, 24], [50, 76]],
  3: [[50, 24], [50, 50], [50, 76]],
  4: [[34, 24], [66, 24], [34, 76], [66, 76]],
  5: [[34, 24], [66, 24], [50, 50], [34, 76], [66, 76]],
  6: [[34, 24], [66, 24], [34, 50], [66, 50], [34, 76], [66, 76]],
  7: [[34, 24], [66, 24], [50, 37], [34, 50], [66, 50], [34, 76], [66, 76]],
  8: [[34, 24], [66, 24], [50, 37], [34, 50], [66, 50], [50, 63], [34, 76], [66, 76]],
  9: [[34, 22], [66, 22], [34, 41], [66, 41], [50, 50], [34, 59], [66, 59], [34, 78], [66, 78]],
  T: [[34, 22], [66, 22], [50, 31], [34, 41], [66, 41], [34, 59], [66, 59], [50, 69], [34, 78], [66, 78]],
};

const me = tg.initDataUnsafe?.user || {};
let roomId = tg.initDataUnsafe?.start_param || null;
let createOpts = null; // правила, с которыми создаём новое лобби
let lobby = null;
const form = { seats: 2, deckSize: 36, transfer: false };
const nodes = new Map(); // ключ карты -> элемент; элементы живут между ходами, поэтому карты плавно перелетают
let socket;
let state;
let prev;
let selected = null;
let handOrder = [];
let manual = false;
let deadlineAt = 0;

const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const photoOf = (p) => (p?.photo ? `<img src="${esc(p.photo)}" alt="" referrerpolicy="no-referrer">` : `<div class="ph">${esc((p?.name || '?')[0])}</div>`);

// Сортировка: козыри слева, затем масти, внутри масти — от младших к старшим.
const sortKey = (c) => (c[1] === state.trump ? 0 : 20 * (1 + 'SHCD'.indexOf(c[1]))) + RANKS.indexOf(c[0]);
function syncOrder() {
  const have = new Set(state.hand);
  const kept = manual ? handOrder.filter((c) => have.has(c)) : [];
  const fresh = state.hand.filter((c) => !kept.includes(c)).sort((x, y) => sortKey(x) - sortKey(y));
  handOrder = manual ? [...kept, ...fresh] : fresh;
  if (!kept.length) manual = false;
}

function send(msg) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function connect() {
  if (!window.CONFIG.SERVER_URL) return void showMessage('Сервер не настроен');
  socket = new WebSocket(`${window.CONFIG.SERVER_URL.replace(/^http/, 'ws')}/room/${roomId}`);
  socket.onopen = () => send({ type: 'hello', initData: tg.initData, opts: createOpts });
  socket.onclose = () => {
    if (!state) showMessage('Подключение…');
    $('status').textContent = 'Переподключение…';
    setTimeout(connect, 2000);
  };
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'error') return onError(msg.message);
    createOpts = null;
    if (msg.type === 'lobby') {
      lobby = msg;
      return showLobby();
    }
    prev = state;
    state = msg;
    selected = null;
    deadlineAt = Date.now() + (msg.timeLeft || 0);
    $('screen').classList.remove('show');
    syncOrder();
    render();
  };
}

function onError(message) {
  tg.HapticFeedback?.notificationOccurred('error');
  if ($('screen').classList.contains('show')) {
    const box = document.querySelector('#screen .err');
    if (box) return void (box.textContent = message);
    return showMessage(message, true);
  }
  $('status').textContent = message;
  setTimeout(() => state && render(), 1500);
}

function button(text, onClick) {
  const b = document.createElement('button');
  b.className = 'action';
  b.textContent = text;
  b.onclick = onClick;
  return b;
}


// ---------- меню, настройки, лобби ----------
const screenEl = $('screen');
const SCREEN_HEAD = '<h1>Durak Master<small>Дурак онлайн с друзьями</small></h1>';

function showMessage(text, withMenu = false) {
  screenEl.classList.add('show');
  screenEl.innerHTML = `${SCREEN_HEAD}<div class="err">${esc(text)}</div>${withMenu ? '<button class="big" id="toMenu">В меню</button>' : ''}`;
  if (withMenu) $('toMenu').onclick = () => { roomId = null; showMenu(); };
}

function profileHTML() {
  const p = { name: me.first_name || 'Игрок', photo: me.photo_url };
  return `<div class="panel"><div class="me-row">${photoOf(p)}<div><b>${esc(p.name)}</b></div></div></div>`;
}

function showMenu() {
  screenEl.classList.add('show');
  screenEl.innerHTML = `${SCREEN_HEAD}${profileHTML()}<button class="big" id="create">Создать игру</button><div class="err"></div>`;
  $('create').onclick = showSettings;
}

const modeLabel = (o) => (o.transfer ? 'Переводной' : 'Подкидной');

function seg(key, items) {
  return `<div class="seg" data-key="${key}">${items.map(([v, t, off]) => `<button data-v="${v}" class="${form[key] === v ? 'on' : ''}" ${off ? 'disabled' : ''}>${t}</button>`).join('')}</div>`;
}

function showSettings() {
  screenEl.classList.add('show');
  screenEl.innerHTML = `${SCREEN_HEAD}
    <div class="panel"><h3>Игроков</h3>${seg('seats', [[2, '2'], [3, '3'], [4, '4']])}
      <h3>Колода</h3>${seg('deckSize', [[24, '24 карты'], [36, '36 карт'], [52, '52 карты']])}
      <h3>Вид игры</h3>${seg('transfer', [[false, 'Подкидной'], [true, 'Переводной']])}
      <h3>Честность</h3>${seg('fair', [[true, 'Честная'], [false, 'Шулерская · скоро', true]])}</div>
    <button class="big" id="go">Создать лобби</button><button class="big ghost" id="back">Назад</button><div class="err"></div>`;
  screenEl.querySelectorAll('.seg button').forEach((b) => {
    b.onclick = () => {
      const key = b.parentElement.dataset.key;
      if (key === 'fair') return;
      form[key] = key === 'transfer' ? b.dataset.v === 'true' : Number(b.dataset.v);
      showSettings();
    };
  });
  $('back').onclick = showMenu;
  $('go').onclick = () => {
    roomId = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
    createOpts = { ...form };
    showMessage('Создаём лобби…');
    connect();
  };
}

function showLobby() {
  const { opts, players, you } = lobby;
  const slots = Array.from({ length: opts.seats }, (_, i) => {
    const p = players[i];
    return p
      ? `<div class="slot">${photoOf(p)}<b>${esc(p.name)}</b>${i === 0 ? ' <span style="opacity:.6">· создатель</span>' : ''}${i === you ? ' <span style="opacity:.6">· вы</span>' : ''}</div>`
      : '<div class="slot empty">Ждём игрока…</div>';
  }).join('');
  const host = you === 0;
  screenEl.classList.add('show');
  screenEl.innerHTML = `${SCREEN_HEAD}
    <div class="panel"><div class="chips"><span>${modeLabel(opts)}</span><span>${opts.deckSize} карт</span><span>до ${opts.seats} игроков</span><span>Честная</span></div></div>
    <div class="panel"><h3>Игроки ${players.length}/${opts.seats}</h3><div class="slots">${slots}</div></div>
    <button class="big ghost" id="invite">Пригласить друзей</button>
    ${host ? `<button class="big" id="start" ${players.length < 2 ? 'disabled style="opacity:.5"' : ''}>Начать игру</button>` : '<div class="err" style="color:#fff9">Ждём, пока создатель начнёт игру</div>'}
    <div class="err"></div>`;
  $('invite').onclick = () => {
    const link = `${window.CONFIG.APP_LINK}?startapp=${roomId}`;
    tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Сыграем в дурака?')}`);
  };
  if (host) $('start').onclick = () => send({ type: 'start' });
}
function faceHTML(c) {
  const s = SYMBOLS[c[1]];
  const corner = `${rankText(c)}<small>${s}</small>`;
  let middle;
  if (PIPS[c[0]]) middle = PIPS[c[0]].map(([x, y]) => `<span class="pip${y > 50 ? ' flip' : ''}" style="left:${x}%;top:${y}%">${s}</span>`).join('');
  else if (c[0] === 'A') middle = `<span class="pip ace" style="left:50%;top:50%">${s}</span>`;
  else middle = `<div class="court"><span>${c[0]}</span><span>${s}</span></div>`;
  return `<div class="face"><div class="corner">${corner}</div>${middle}<div class="corner bottom">${corner}</div></div>`;
}


const pose = (p) => `translate3d(${p.x}px,${p.y}px,${p.z || 0}px) rotateX(${p.tilt || 0}deg) rotate(${p.r || 0}deg) scale(${p.s || 1})`;

function sizes() {
  const W = innerWidth;
  const H = innerHeight;
  const w = Math.round(Math.min(W * 0.18, H * 0.11, 90));
  const h = Math.round(w * 1.45);
  document.documentElement.style.setProperty('--w', `${w}px`);
  document.documentElement.style.setProperty('--h', `${h}px`);
  const handY = H - h - 24;
  return { W, H, w, h, handY, deck: { x: -w * 0.35, y: H * 0.46 - h / 2 }, discard: { x: W + w, y: H * 0.4, r: 80 } };
}

// Веер: n карт по центру, края чуть ниже и повёрнуты.
function fan(i, n, S, y, dir) {
  const step = Math.min(S.w * 0.82, (S.W - S.w - 28) / Math.max(n - 1, 1));
  const k = i - (n - 1) / 2;
  const spread = Math.min(5, 34 / Math.max(n, 1));
  return { x: S.W / 2 - S.w / 2 + k * step, y: y + dir * k * k * Math.min(2.2, 40 / (n * n || 1)), r: dir * k * spread, z: i };
}

// Где сидят соперники: центр аватарки, верх аватарки, центр и высота веера рубашек.
function seatSpots(S) {
  const n = state.n;
  const spots = {};
  for (let rel = 1; rel < n; rel++) {
    const seat = (state.you + rel) % n;
    if (n === 2) spots[seat] = { cx: 46, top: 10, fx: S.W / 2, fy: 100, s: 0.82 };
    else {
      const pos = n === 3 ? [[0.2, 10], [0.8, 10]][rel - 1] : [[0.14, S.H * 0.19], [0.5, 66], [0.86, S.H * 0.19]][rel - 1];
      const cx = n === 3 || rel === 2 ? S.W * pos[0] : S.W * pos[0];
      spots[seat] = { cx, top: pos[1], fx: cx, fy: pos[1] + 82, s: 0.6 };
    }
  }
  spots[state.you] = { cx: 46, top: S.handY - 86, fx: S.W / 2, fy: S.H + 40, s: 1 };
  return spots;
}

function layout(S, spots) {
  const list = [];
  const g = state;
  if (g.deckCount) {
    // козырь лежит поперёк под колодой, колода — стопкой
    if (g.trumpCard) list.push({ key: g.trumpCard, face: g.trumpCard, x: S.deck.x + S.w * 0.55, y: S.deck.y, r: 90, z: -2, zone: 'deck' });
    for (let i = 0; i < Math.min(Math.ceil((g.deckCount - 1) / 3), 8); i++) {
      list.push({ key: `d${i}`, x: S.deck.x + i * 1.2, y: S.deck.y - i * 1.6, z: i, zone: 'deck' });
    }
  }
  g.counts.forEach((cnt, seat) => {
    if (seat === g.you) return;
    const sp = spots[seat];
    for (let i = 0; i < cnt; i++) {
      const k = i - (cnt - 1) / 2;
      const step = Math.min(S.w * sp.s * 0.5, (S.W * 0.34) / Math.max(cnt, 1));
      const half = ((cnt - 1) * step) / 2 + (S.w * sp.s) / 2;
      const cx = sp.s === 1 ? sp.fx : Math.min(Math.max(sp.fx, half + 8), S.W - half - 8);
      list.push({ key: `o${seat}_${i}`, x: cx - S.w / 2 + k * step, y: sp.fy + k * k * 0.8, r: -k * 2.5, z: i, s: sp.s, zone: 'opponent' });
    }
  });
  const cols = Math.min(3, g.table.length);
  const rows = Math.ceil(g.table.length / 3);
  const areaX = S.W / 2 + S.w * 0.3; // правее колоды
  g.table.forEach((p, i) => {
    const row = Math.floor(i / 3);
    const inRow = row === rows - 1 ? g.table.length - row * 3 : cols;
    const x = areaX - S.w / 2 + ((i % 3) - (inRow - 1) / 2) * S.w * 1.2;
    const y = S.H * 0.47 - S.h / 2 + (row - (rows - 1) / 2) * S.h * 1.3;
    const lean = ((p.a.charCodeAt(0) * 7 + p.a.charCodeAt(1)) % 9) - 4;
    list.push({ key: p.a, face: p.a, x, y, r: lean, z: 1, tilt: 14, zone: 'table' });
    if (p.d) list.push({ key: p.d, face: p.d, x: x + S.w * 0.16, y: y + S.h * 0.22, r: lean + 11, z: 8, tilt: 14, zone: 'table' });
  });
  handOrder.forEach((c, i) => {
    const p = { key: c, face: c, ...fan(i, g.hand.length, S, S.handY, 1), zone: 'hand' };
    if (c === selected) p.y -= 22;
    list.push(p);
  });
  return list;
}

// Откуда прилетела чужая карта: у кого стало меньше карт.
function throwerSpot(spots) {
  if (!prev || prev.n !== state.n) return null;
  const seat = state.counts.findIndex((c, i) => i !== state.you && c < prev.counts[i]);
  return seat >= 0 ? spots[seat] : null;
}

function spawn(item, S, spots) {
  const el = document.createElement('div');
  const red = item.face && (item.face[1] === 'H' || item.face[1] === 'D');
  el.className = `card${item.face ? '' : ' back'}${red ? ' red' : ''}`;
  el.innerHTML = item.face ? faceHTML(item.face) : '<div class="face"></div>';
  let from = { ...S.deck, r: -20 };
  if (item.zone === 'table') {
    const sp = throwerSpot(spots) || Object.values(spots).find((s) => s.top < S.H / 2) || { fx: S.W / 2, fy: 100 };
    from = { x: sp.fx - S.w / 2, y: sp.fy, r: 180, z: 120 };
  }
  el.style.transform = pose(from);
  $('cards').append(el);
  el.getBoundingClientRect(); // зафиксировать старт, чтобы сработал переход
  el.addEventListener('pointerdown', (e) => grab(e, el));
  nodes.set(item.key, el);
  return el;
}

function draw() {
  const S = sizes();
  const spots = seatSpots(S);
  const list = layout(S, spots);
  const keys = new Set(list.map((i) => i.key));
  const taker = prev?.taking && prev.table.length && !state.table.length ? prev.defender : null;

  for (const [key, el] of nodes) {
    if (keys.has(key)) continue;
    nodes.delete(key);
    if (el.dataset.zone !== 'table') { el.remove(); continue; }
    el.dataset.zone = 'gone';
    el.style.zIndex = 40;
    const sp = taker !== null ? spots[taker] : null;
    el.style.transform = pose(sp ? { x: sp.fx - S.w / 2, y: sp.fy, r: 180, s: 0.8 } : S.discard);
    setTimeout(() => el.remove(), 500);
  }

  for (const item of list) {
    const el = nodes.get(item.key) || spawn(item, S, spots);
    if (el.classList.contains('drag')) continue; // эту карту ведёт палец
    el.dataset.zone = item.zone;
    el.dataset.card = item.face || '';
    el.classList.toggle('selected', item.key === selected);
    el.style.zIndex = { deck: 1, opponent: 10, table: 20, hand: 30 }[item.zone] + (item.z + 2);
    el.style.transform = pose(item);
  }

  $('deckCount').textContent = state.deckCount ? `${state.deckCount} · ${SYMBOLS[state.trump]}` : `козырь ${SYMBOLS[state.trump]}`;
  $('deckCount').style.cssText = `left:18px;top:${S.deck.y + S.h + 14}px`;
  $('actions').style.top = `${S.handY - 62}px`;
  for (const [seat, sp] of Object.entries(spots)) {
    const el = $(`av${seat}`);
    if (el) { el.style.left = `${sp.cx - 32}px`; el.style.top = typeof sp.top === 'number' && Number(seat) !== state.you ? `calc(${sp.top}px + env(safe-area-inset-top))` : `${sp.top}px`; }
  }
}

const beats = (d, a) => (d[1] === a[1] ? RANKS.indexOf(d[0]) > RANKS.indexOf(a[0]) : d[1] === state.trump);
const isDefender = () => state.defender === state.you;
const canTransfer = (c) => state.opts.transfer && isDefender() && !state.taking && state.table.length > 0 && state.table.every((p) => !p.d) && state.table[0].a[0] === c[0];

// Бросок карты: атака, подкидывание, отбой или перевод. target — карта, на которую её бросили.
function play(card, target) {
  if (!isDefender()) return send({ type: 'attack', card });
  const open = state.table.filter((p) => !p.d);
  const aim = open.find((p) => p.a === target);
  if (!aim && canTransfer(card)) return send({ type: 'transfer', card });
  const t = aim || open.find((p) => beats(card, p.a)) || open[0];
  if (t) send({ type: 'defend', card, target: t.a });
}

function grab(e, el) {
  if (!state || state.over) return;
  const { zone, card } = el.dataset;
  if (zone === 'table') {
    if (selected) play(selected, card);
    return;
  }
  if (zone !== 'hand' || el.classList.contains('drag')) return;
  const start = { x: e.clientX, y: e.clientY };
  const home = el.style.transform;
  const box = el.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  const S = sizes();
  let lastX = e.clientX;
  let mode = null; // 'throw' — бросок вверх, 'sort' — перетаскивание по руке
  el.setPointerCapture(e.pointerId);

  el.onpointermove = (m) => {
    const dx = m.clientX - start.x;
    const dy = m.clientY - start.y;
    if (!mode) {
      if (Math.hypot(dx, dy) < 8) return;
      mode = Math.abs(dx) > Math.abs(dy) ? 'sort' : 'throw';
      el.classList.add('drag');
      el.style.zIndex = 60;
    }
    const swing = Math.max(-35, Math.min(35, (m.clientX - lastX) * 2.5)); // наклон по скорости пальца
    lastX = m.clientX;
    const x = box.left + box.width / 2 - w / 2 + dx;
    if (mode === 'throw') {
      const y = box.top + box.height / 2 - h / 2 + dy;
      el.style.transform = `translate3d(${x}px,${y}px,60px) rotateX(12deg) rotateY(${swing}deg) rotate(${swing / 4}deg) scale(1.08)`;
      return;
    }
    // сортировка: карта едет за пальцем, соседи расходятся и меняются местами
    const y = S.handY - 14;
    el.style.transform = `translate3d(${x}px,${y}px,40px) rotate(${swing / 3}deg) scale(1.06)`;
    const n = handOrder.length;
    let target = 0;
    let best = Infinity;
    for (let k = 0; k < n; k++) {
      const d = Math.abs(fan(k, n, S, S.handY, 1).x + S.w / 2 - m.clientX);
      if (d < best) { best = d; target = k; }
    }
    const cur = handOrder.indexOf(card);
    if (target !== cur) {
      handOrder.splice(cur, 1);
      handOrder.splice(target, 0, card);
      manual = true;
      tg.HapticFeedback?.selectionChanged();
      draw();
    }
  };

  const finish = (u) => {
    el.onpointermove = el.onpointerup = el.onpointercancel = null;
    el.classList.remove('drag');
    if (mode === 'sort') return draw();
    if (mode === 'throw' && u.type === 'pointerup' && start.y - u.clientY > 70) {
      tg.HapticFeedback?.impactOccurred('medium');
      const under = document.elementsFromPoint(u.clientX, u.clientY).map((n) => n.closest('.card')).find((n) => n && n !== el && n.dataset.zone === 'table');
      play(card, under?.dataset.card);
      // если сервер не принял ход, карта вернётся в руку
      setTimeout(() => state.hand.includes(card) && draw(), 700);
    } else if (!mode && u.type === 'pointerup') {
      if (!isDefender()) play(card);
      else { selected = selected === card ? null : card; render(); }
    } else {
      el.style.transform = home;
    }
  };
  el.onpointerup = el.onpointercancel = finish;
}

// Аватарка с зелёным кольцом: у того, чей ход, кольцо плавно убывает за время хода.
function avatar(el, name, photo, active, ms, total, count) {
  const R = 28;
  const C = 2 * Math.PI * R;
  const pic = photo ? `<img src="${esc(photo)}" alt="" referrerpolicy="no-referrer">` : `<div class="ph">${esc((name || '?')[0])}</div>`;
  const ring = active ? `<circle class="ring" cx="32" cy="32" r="${R}" stroke-dasharray="${C}" stroke-dashoffset="${C * (1 - ms / total)}"/>` : '';
  el.innerHTML = `<div class="pic">${pic}${count == null ? '' : `<b class="cnt">${count}</b>`}<svg viewBox="0 0 64 64"><circle class="track" cx="32" cy="32" r="${R}"/>${ring}</svg></div><div class="nm">${esc(name || '')}</div>`;
  const c = el.querySelector('.ring');
  if (c) {
    c.getBoundingClientRect();
    c.style.transition = `stroke-dashoffset ${ms}ms linear`;
    c.style.strokeDashoffset = C;
  }
}


function statusText() {
  const s = state;
  const name = (p) => s.players[p].name;
  if (s.over) {
    if (s.loser === null) return 'Ничья';
    if (s.loser === s.you) return s.timedOut ? 'Время вышло — вы проиграли' : 'Вы дурак';
    if (s.timedOut) return `${name(s.loser)} не успел${s.n === 2 ? ' — вы победили' : ''}`;
    return s.n === 2 ? 'Вы победили' : `Дурак — ${name(s.loser)}`;
  }
  if (isDefender()) return s.taking ? 'Вы берёте' : s.opts.transfer ? 'Отбивайтесь или переводите' : 'Отбивайтесь';
  if (s.taking) return `${name(s.defender)} берёт — подкидывайте`;
  if (!s.table.length) return s.attacker === s.you ? 'Ваша атака' : `Ходит ${name(s.attacker)}`;
  return 'Подкидывайте';
}

function renderAvatars() {
  const box = $('avatars');
  state.players.forEach((p, seat) => {
    let el = $(`av${seat}`);
    if (!el) {
      el = document.createElement('div');
      el.id = `av${seat}`;
      el.className = 'avatar';
      box.append(el);
    }
    const ms = Math.max(0, deadlineAt - Date.now());
    avatar(el, p.name, p.photo, state.actor === seat, ms, state.turnMs, seat === state.you ? null : state.counts[seat]);
  });
}

function render() {
  const s = state;
  $('status').textContent = statusText();
  $('info').textContent = s.n > 2 && !s.over ? `Отбивается: ${s.players[s.defender].name}` : '';
  $('actions').className = '';
  renderAvatars();

  const actions = [];
  const open = s.table.some((p) => !p.d);
  if (s.over) actions.push(button('Ещё раз', () => send({ type: 'rematch' })));
  else if (isDefender()) {
    if (selected && canTransfer(selected)) actions.push(button('Перевести', () => send({ type: 'transfer', card: selected })));
    if (!s.taking && open) actions.push(button('Беру', () => send({ type: 'take' })));
  } else if (s.table.length && (s.taking || !open) && !s.passed.includes(s.you) && s.counts[s.you] > 0) {
    actions.push(button(s.taking ? 'Отдать' : 'Бито', () => send({ type: 'done' })));
  }
  $('actions').replaceChildren(...actions);
  draw();
}

addEventListener('resize', () => state && draw());
if (roomId) {
  showMessage('Подключение…');
  connect();
} else showMenu();
