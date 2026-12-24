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
// стол можно открыть по ссылке мини-приложения (start_param) или по кнопке из бота (?room=)
const urlRoom = new URLSearchParams(location.search).get('room') || '';
let roomId = tg.initDataUnsafe?.start_param || (/^[A-Za-z0-9_-]{6,32}$/.test(urlRoom) ? urlRoom : null);
let createOpts = null; // правила, с которыми создаём новое лобби
const form = { seats: 2, deckSize: 36, transfer: false, public: true, stake: 0, cheat: false }; // stake — в долларах
let catchMode = false; // шулерный стол: ждём, на какую карту указать
const nodes = new Map(); // ключ карты -> элемент; элементы живут между ходами, поэтому карты плавно перелетают
let socket;
let state;
let prev;
let selected = null;
let handOrder = [];
let manual = false;
let deadlineAt = 0;
let readyAt = 0; // когда истекает окно согласия на новую партию
let crownRound = -1; // для какой партии корона уже упала
let ticker;
let chatOpen = false;
let unread = 0;

const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const photoOf = (p) => (p?.photo ? `<img src="${esc(p.photo)}" alt="" referrerpolicy="no-referrer">` : `<div class="ph">${esc((p?.name || '?')[0])}</div>`);

// Сортировка: козыри справа, левее остальные масти, внутри масти — от младших к старшим.
const sortKey = (c) => (c[1] === state.trump ? 200 : 20 * (1 + 'SHCD'.indexOf(c[1]))) + RANKS.indexOf(c[0]);
function syncOrder() {
  const have = new Set(state.hand);
  const kept = manual ? handOrder.filter((c) => have.has(c)) : [];
  const fresh = state.hand.filter((c) => !kept.includes(c)).sort((x, y) => sortKey(x) - sortKey(y));
  handOrder = manual ? [...kept, ...fresh] : fresh;
  if (!kept.length) manual = false;
}

function send(msg) {
  if (socket?.readyState !== WebSocket.OPEN) return false;
  socket.send(JSON.stringify(msg));
  return true;
}

let reconnect;
function connect() {
  if (!roomId) return;
  window.closeHall?.();
  if (!window.CONFIG.SERVER_URL) return void showMessage('Сервер не настроен');
  socket = new WebSocket(`${window.CONFIG.SERVER_URL.replace(/^http/, 'ws')}/room/${roomId}`);
  socket.onopen = () => {
    send({ type: 'hello', initData: tg.initData, opts: createOpts, lang: LANG });
    if (document.hidden) send({ type: 'away', on: true });
  };
  socket.onclose = () => {
    if (!state) showMessage('Подключение…');
    $('status').textContent = 'Переподключение…';
    reconnect = setTimeout(connect, 2000);
  };
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'error' && msg.needSub) return onNeedSub(msg.needSub);
    if (msg.type === 'error') {
      if (msg.unsent) restoreDraft(chatInput, 'table', msg.unsent);
      return onError(msg.message);
    }
    if (msg.type === 'chatlog') return loadChat(msg.messages);
    if (msg.type === 'chat') return onChat(msg.msg);
    if (msg.type === 'reaction') return showReaction(msg.seat, msg.id);
    if (msg.type === 'reward') return window.showReward?.(msg);
    if (msg.type === 'kicked') return onKicked(msg.reason);
    if (msg.type === 'peek') return showPeek(msg.seat, msg.cards, msg.ms);
    if (msg.type === 'toast') return flash(msg.text);
    if (msg.type === 'profile') return showProfileCard(msg);
    createOpts = null;
    if (msg.type === 'lobby' && window.pendingInvite && roomId) { // стол создан из списка друзей — зовём друга
      const fid = window.pendingInvite;
      window.pendingInvite = null;
      api('friend/invite', { fid, room: roomId }).then(() => flash('Друг получил приглашение от бота'), (e) => flash(e.message));
    }
    prev = state;
    state = msg.type === 'lobby' ? lobbyState(msg) : msg;
    if (state.lobby) state.cup = msg.cup || null;
    playDiff(prev, state);
    selected = null;
    deadlineAt = Date.now() + (msg.timeLeft || 0);
    readyAt = Date.now() + (msg.readyLeft || 0);
    screenEl.classList.remove('show');
    screenEl.dataset.view = '';
    screenEl.dataset.tab = '';
    $('nav').hidden = true;
    mountChat($('chatSheet').querySelector('.mount'));
    syncOrder();
    render();
    // prev пуст после переподключения — старое действие заново не показываем
    if (state.did && prev && !prev.lobby && state.did.n !== prev.did?.n) showAction(state.did);
  };
}

let flashTimer;
// Короткое сообщение в строке статуса (например «Отмена хода»).
function flash(text, ms = 2600) {
  $('status').textContent = text;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => state && render(), ms);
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

// Звуки по изменениям на столе: раздача, карта на стол, «беру», «бито», победа и поражение.
function playDiff(a, b) {
  if (!b || b.lobby) return;
  if (!a || a.lobby || a.round !== b.round) { sound.play('shuffle'); setTimeout(() => sound.play('deal'), 650); return; }
  if (b.over && !a.over) {
    const won = b.loser !== b.you && b.loser !== null && !b.players[b.you]?.gone;
    sound.play(b.loser === null ? 'bito' : won ? 'win' : 'lose');
    sound.buzz(won ? 'medium' : 'heavy');
    return;
  }
  const cards = (g) => g.table.reduce((n, p) => n + (p.d ? 2 : 1), 0);
  if (cards(b) > cards(a)) sound.play('card');
  else if (a.table.length && !b.table.length) sound.play(a.taking ? 'take' : 'bito');
  if (b.deckCount < a.deckCount) setTimeout(() => sound.play('deal'), 220);
}

function button(text, onClick, disabled = false) {
  const b = document.createElement('button');
  b.className = 'action';
  b.textContent = text;
  b.disabled = disabled;
  if (onClick) b.onclick = () => { sound.play('tap'); onClick(); };
  return b;
}


// ---------- чат ----------
// Одна панель чата на всё приложение: в лобби она стоит на экране, в игре переезжает в шторку.
const ICON_SEND = '<svg viewBox="0 0 24 24" fill="none" stroke="#3b2500" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h15M13 6l6 6-6 6"/></svg>';
const ICON_CHAT = '<svg viewBox="0 0 32 32"><path d="M6 6h20a3 3 0 0 1 3 3v11a3 3 0 0 1-3 3H16l-6 5v-5H6a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3Z" fill="#fffdf6" stroke="#1d2440" stroke-width="2.2" stroke-linejoin="round"/><circle cx="10.5" cy="14.5" r="1.8" fill="#1d2440"/><circle cx="16" cy="14.5" r="1.8" fill="#1d2440"/><circle cx="21.5" cy="14.5" r="1.8" fill="#1d2440"/></svg>';
const chatBox = document.createElement('div');
chatBox.className = 'chat';
chatBox.innerHTML = `<div class="log"></div><div class="say"><input maxlength="200" placeholder="Сообщение…" enterkeyhint="send" autocomplete="off"><button type="button" aria-label="Отправить">${ICON_SEND}</button></div>`;
const chatLog = chatBox.querySelector('.log');
const chatInput = chatBox.querySelector('input');

function sendChat() {
  const text = chatInput.value.trim();
  if (!text) return;
  if (!send({ type: 'chat', text })) return flash('Нет связи, сообщение осталось в поле');
  chatInput.value = '';
}
chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    sendChat();
  }
});
chatBox.querySelector('button').addEventListener('pointerdown', (e) => {
  e.preventDefault(); // клавиатура остаётся открытой
  sendChat();
});

const mountChat = (parent) => parent.contains(chatBox) || parent.append(chatBox);

function addChat(m) {
  const row = document.createElement('div');
  row.className = `msg${m.mine ? ' mine' : ''}${m.admin ? ' admin' : ''}`;
  const who = document.createElement('b');
  who.textContent = m.name;
  const text = document.createElement('span');
  text.textContent = m.text;
  row.append(who, text);
  chatLog.append(row);
  while (chatLog.children.length > 60) chatLog.firstChild.remove();
  chatLog.scrollTop = chatLog.scrollHeight;
}

function loadChat(messages) {
  chatLog.replaceChildren();
  messages.forEach(addChat);
}

function onChat(m) {
  addChat(m);
  if (!m.mine) sound.play('chat');
  const inGame = state && !screenEl.classList.contains('show');
  if (!inGame || chatOpen) return;
  showBubble(m.seat, m.text);
  if (!m.mine) setUnread(unread + 1);
}

function setUnread(n) {
  unread = n;
  $('unread').hidden = !n;
  $('unread').textContent = n > 9 ? '9+' : n;
}

function setChat(open) {
  chatOpen = open;
  $('chatSheet').classList.toggle('open', open);
  $('chatShade').classList.toggle('on', open);
  if (open) {
    setUnread(0);
    $('reactPanel').hidden = true;
    chatLog.scrollTop = chatLog.scrollHeight;
  } else {
    chatInput.blur();
    setTimeout(() => state && draw(), 350); // клавиатура могла изменить размер окна
  }
}
$('chatBtn').innerHTML += ICON_CHAT;
$('chatBtn').onclick = () => setChat(!chatOpen);
$('chatClose').onclick = $('chatShade').onclick = () => setChat(false);

// Шторка должна подниматься над экранной клавиатурой.
function fitSheet() {
  const vv = window.visualViewport;
  if (!vv) return;
  $('chatSheet').style.bottom = `${Math.max(0, innerHeight - vv.height - vv.offsetTop)}px`;
}
window.visualViewport?.addEventListener('resize', fitSheet);
window.visualViewport?.addEventListener('scroll', fitSheet);


// ---------- реакции ----------
// Панель реакций — личный набор эмоций игрока (меняется в профиле).
const mySet = () => (wallet?.emoset?.length ? wallet.emoset : Object.keys(window.STICKERS));
function paintReactPanel() {
  $('reactPanel').innerHTML = mySet().map((id) => `<button data-id="${id}" aria-label="${esc(window.STICKER_NAMES?.[id] || id)}">${emoHTML(id)}</button>`).join('');
}
paintReactPanel();
// Нажали на свою аватарку — открылась панель реакций. После выбора она остаётся открытой, чтобы можно было слать подряд.
function toggleReact() {
  if (!state || chatOpen) return;
  if ($('reactPanel').hidden) paintReactPanel();
  $('reactPanel').hidden = !$('reactPanel').hidden;
  $('reactPanel').style.bottom = `${$('bar').offsetHeight + 12}px`;
}
$('reactPanel').onclick = (e) => {
  const id = e.target.closest('button')?.dataset.id;
  if (id) send({ type: 'react', id });
};
$('board').addEventListener('pointerdown', (e) => {
  if (!$('reactPanel').hidden && !e.target.closest('#reactPanel, .avatar.me')) $('reactPanel').hidden = true;
});

// Где над аватаркой показывать всплывающее: у соперников — под плиткой, у себя — над ней.
function anchorFor(seat, width, height) {
  if (!state || screenEl.classList.contains('show')) return null;
  const S = sizes();
  const sp = seatSpots(S)[seat];
  if (!sp) return null;
  const left = Math.min(Math.max(sp.cx - width / 2, 8), S.W - width - 8);
  return { left, top: sp.me ? sp.top - height - 4 : sp.top + 70 };
}

function expire(el, ms) {
  if (document.body.classList.contains('noanim')) setTimeout(() => el.remove(), ms);
  else el.addEventListener('animationend', () => el.remove());
}

function showReaction(seat, id) {
  const html = emoHTML(id);
  if (!html) return;
  const a = anchorFor(seat, 64, 64);
  if (!a) return;
  sound.play('react');
  const el = document.createElement('div');
  el.className = 'react';
  el.innerHTML = html;
  // при спаме реакции не должны ложиться ровно друг на друга: чуть разбрасываем и держим не больше шести на игрока
  const jitter = () => (Math.random() - 0.5) * 30;
  el.dataset.seat = seat;
  el.style.cssText = `left:${a.left + jitter()}px;top:${a.top + jitter() / 2}px`;
  expire(el, 2500);
  const old = $('avatars').querySelectorAll(`.react[data-seat="${seat}"]`);
  if (old.length >= 6) old[0].remove();
  $('avatars').append(el);
}

function showBubble(seat, text) {
  const el = document.createElement('div');
  el.className = 'say-bubble';
  el.textContent = text;
  el.style.visibility = 'hidden';
  $('avatars').append(el);
  const a = anchorFor(seat, el.offsetWidth, el.offsetHeight);
  if (!a) return void el.remove();
  el.style.cssText = `left:${a.left}px;top:${a.top}px`;
  el.dataset.seat = seat;
  $('avatars').querySelectorAll(`.say-bubble[data-seat="${seat}"]`).forEach((old) => { if (old !== el) old.remove(); });
  expire(el, 3800);
  return el;
}

// Облачко с действием игрока: «Беру», «Бито» и т.п.
const ACTION_TEXT = { take: 'Беру', done: 'Бито', give: 'Бери', transfer: 'Перевожу', beaten: 'Отбился' };
function showAction({ seat, what }) {
  if (ACTION_TEXT[what]) showBubble(seat, tr(ACTION_TEXT[what]))?.classList.add('act');
}


// ---------- возможности: отмена хода, подглядеть карты, подсветка ходов ----------
// Пока бесплатные, но сервер даёт каждую ограниченное число раз за партию (в будущем будут платными).
const PERK_ICONS = {
  undo: '<svg viewBox="0 0 32 32" fill="none" stroke="#fff" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><path d="M11 9 6 14l5 5"/><path d="M6.5 14H19a7 7 0 0 1 0 14h-4"/></svg>',
  peek: '<svg viewBox="0 0 32 32" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M3 16C7.5 8.5 24.5 8.5 29 16C24.5 23.5 7.5 23.5 3 16Z"/><circle cx="16" cy="16" r="4.5" fill="#fff"/></svg>',
  hint: '<svg viewBox="0 0 32 32" fill="none" stroke="#fff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3.5a8.5 8.5 0 0 0-5 15.4V22h10v-3.1A8.5 8.5 0 0 0 16 3.5Z"/><path d="M12 26.5h8M13.5 30h5"/></svg>',
};
const PERK_NAMES = { undo: 'Undo', peek: 'Peek', hint: 'Hint' };
let peekPick = false; // ждём, чьи карты подсмотреть (в партии на троих и больше)
for (const name of Object.keys(PERK_ICONS)) $(`perk${PERK_NAMES[name]}`).innerHTML = `${PERK_ICONS[name]}<b class="uses"></b>`;

// Бусты платные: цену и остаток присылает сервер, деньги списываются с баланса только после подтверждения.
const PERK_TITLE = { undo: 'Откат хода', peek: 'Подсмотр карт соперника', hint: 'Подсветка ходов до конца партии' };

function buyBoost(name, extra = {}) {
  const info = state?.perks?.[name];
  if (!info?.price) return;
  const ask = `${PERK_TITLE[name]} за ${money(info.price)} $? Сумма спишется с баланса сразу и не возвращается.`;
  const go = (ok) => ok && send({ type: 'perk', name, ...extra });
  if (window.Telegram.WebApp.showConfirm) window.Telegram.WebApp.showConfirm(ask, go);
  else go(confirm(ask));
}

function perkTap(name) {
  if (!state?.perks?.enabled) return flash('Бусты доступны только на столах со ставкой');
  if (name !== 'peek' || state.n === 2) return buyBoost(name);
  peekPick = !peekPick; // партия на троих и больше: сначала выбираем, чьи карты смотреть
  render();
}
$('perkUndo').onclick = () => perkTap('undo');
$('perkHint').onclick = () => perkTap('hint');
$('perkPeek').onclick = () => perkTap('peek');

function renderPerks() {
  const live = state && !state.lobby && !state.over;
  const paid = !!state?.perks?.enabled;
  $('tools').classList.toggle('off', !live);
  for (const name of Object.keys(PERK_ICONS)) {
    const btn = $(`perk${PERK_NAMES[name]}`);
    const info = state?.perks?.[name];
    const done = name === 'hint' && info?.on;
    btn.querySelector('.uses').textContent = !paid ? '$' : done ? '✓' : info?.price ? money(info.price) : '—';
    btn.disabled = !live || (paid && !done && !info?.price);
    btn.classList.toggle('nopay', live && !paid);
    btn.classList.toggle('on', !!done);
    btn.title = !paid ? 'Только на столах со ставкой' : info?.price ? `${PERK_TITLE[name]}: ${money(info.price)} $` : '';
  }
}

// Подсмотренные карты соперника видны несколько секунд, потом прячутся.
function showPeek(seat, cards, ms) {
  if (!state) return;
  peekPick = false;
  const S = sizes();
  const sp = seatSpots(S)[seat];
  if (!sp) return;
  document.querySelector('#avatars .peek')?.remove();
  const el = document.createElement('div');
  el.className = 'peek';
  const w = Math.min(54, Math.floor((S.W - 40) / (0.38 + 0.62 * cards.length)));
  el.style.cssText = `--w:${w}px;--h:${Math.round(w * 1.45)}px;visibility:hidden`;
  el.innerHTML = cards.map((c) => `<div class="card s${c[1]}${c[1] === 'H' || c[1] === 'D' ? ' red' : ''}">${faceHTML(c)}</div>`).join('');
  $('avatars').append(el);
  const left = Math.min(Math.max(sp.cx - el.offsetWidth / 2, 8), S.W - el.offsetWidth - 8);
  el.style.cssText += `;left:${left}px;top:${sp.top + 72}px;visibility:visible`;
  setTimeout(() => el.classList.add('out'), Math.max(0, ms - 450));
  setTimeout(() => el.remove(), ms);
  render();
}


// ---------- меню, настройки, лобби ----------
const screenEl = $('screen');
const SCREEN_HEAD = '<h1>Durak Master<small>Дурак онлайн с друзьями</small></h1>';

// Нижняя панель вкладок на главных экранах: Играть, Чат, Кошелёк, Профиль.
const NAV_ICON = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const NAV = [
  ['home', 'Играть', NAV_ICON('<rect x="3.5" y="6.5" width="11" height="15" rx="2.2"/><path d="M8.5 3.5h10a2 2 0 0 1 2 2V18"/><path d="M9 11.5l-1.6 2.2L9 16l1.6-2.3z" fill="currentColor"/>'), () => showMenu()],
  ['top', 'Топ', NAV_ICON('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z"/><path d="M7 6H4v2a3 3 0 0 0 3 3M17 6h3v2a3 3 0 0 1-3 3"/>'), () => showTop()],
  ['shop', 'Магазин', NAV_ICON('<path d="M4 9h16l-1.2 10.2a2 2 0 0 1-2 1.8H7.2a2 2 0 0 1-2-1.8Z"/><path d="M8.5 9V7a3.5 3.5 0 0 1 7 0v2"/>'), () => showShop()],
  ['hall', 'Чат', NAV_ICON('<path d="M4 5.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H10l-5 4v-4H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1Z"/><path d="M8 11h.01M12 11h.01M16 11h.01" stroke-width="3"/>'), () => showHall()],
  ['me', 'Профиль', NAV_ICON('<circle cx="12" cy="8" r="4"/><path d="M4 21c1.4-4 4.4-6 8-6s6.6 2 8 6"/>'), () => showProfile()],
];

function setScreen(html, tab = '') {
  screenEl.classList.add('show');
  screenEl.classList.toggle('withnav', !!tab);
  screenEl.dataset.view = '';
  screenEl.dataset.tab = tab;
  screenEl.innerHTML = html;
  $('nav').hidden = !tab;
  if (tab) {
    $('nav').innerHTML = NAV.map(([k, t, icon]) => `<button data-nav="${k}" class="${k === tab ? 'on' : ''}">${icon}<span>${t}</span>${k === 'hall' ? '<b class="badge" id="hallUnread" hidden></b>' : ''}</button>`).join('');
    $('nav').querySelectorAll('[data-nav]').forEach((b) => { b.onclick = () => { tg.HapticFeedback?.selectionChanged(); NAV.find((n) => n[0] === b.dataset.nav)[3](); }; });
    window.paintHallUnread?.();
    window.hallBackground?.();
  }
  screenEl.scrollTop = 0;
}

function showMessage(text, withMenu = false) {
  $('nav').hidden = true;
  const wallet2 = withMenu && /средств|18 лет/.test(text);
  setScreen(`<div class="head"><h2>Durak Master</h2></div><div class="panel"><p class="note center">${esc(text)}</p></div>${wallet2 ? '<button class="big" id="toWallet">Кошелёк</button>' : ''}${withMenu ? `<button class="big ${wallet2 ? 'ghost' : ''}" id="toMenu">В меню</button>` : ''}`);
  if (withMenu) $('toMenu').onclick = () => { roomId = null; showMenu(); };
  if (wallet2) $('toWallet').onclick = () => { roomId = null; showWallet(); };
}

// Иконки меню
const IC = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
const ICON = {
  find: IC('<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5 21 21"/>'),
  plus: IC('<path d="M12 5v14M5 12h14"/>'),
  wallet: IC('<path d="M5 7V6a2 2 0 0 1 2-2h10v3"/><rect x="3" y="7" width="18" height="13" rx="2.5"/><circle cx="16.5" cy="13.5" r="1.4" fill="currentColor"/>'),
  stats: IC('<path d="M6 20v-7M12 20V5M18 20v-10"/>'),
  admin: IC('<path d="M12 3l7 3v5c0 4.5-3 8-7 10-4-2-7-5.5-7-10V6z"/><path d="m9 12 2 2 4-4"/>'),
  bolt: IC('<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12z"/>'),
  table: IC('<rect x="3" y="6" width="18" height="12" rx="6"/><path d="M8 12h8"/>'),
  news: IC('<path d="M4 10v4a1 1 0 0 0 1 1h2l5 4V5L7 9H5a1 1 0 0 0-1 1Z"/><path d="M16 9.5a3.5 3.5 0 0 1 0 5M18.5 7a7 7 0 0 1 0 10"/>'),
  history: IC('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>'),
  chevron: IC('<path d="m9 6 6 6-6 6"/>'),
};

// Логотип: веер из трёх карт.
const LOGO = `<svg class="logo" viewBox="0 0 170 108" aria-hidden="true">
  <g transform="rotate(-27 85 104)"><rect x="59" y="8" width="52" height="76" rx="8" fill="#fffdf6" stroke="#1d2440" stroke-width="3"/><text x="66" y="32" font-family="Georgia,serif" font-weight="700" font-size="21" fill="#c4162a">Q</text><text x="67" y="52" font-size="17" fill="#c4162a">♦</text><text x="85" y="70" font-size="30" fill="#c4162a" text-anchor="middle">♦</text></g>
  <g transform="rotate(27 85 104)"><rect x="59" y="8" width="52" height="76" rx="8" fill="#fffdf6" stroke="#1d2440" stroke-width="3"/><text x="66" y="32" font-family="Georgia,serif" font-weight="700" font-size="21" fill="#c4162a">K</text><text x="67" y="52" font-size="17" fill="#c4162a">♥</text><text x="85" y="70" font-size="30" fill="#c4162a" text-anchor="middle">♥</text></g>
  <g><rect x="59" y="2" width="52" height="76" rx="8" fill="#fffdf6" stroke="#1d2440" stroke-width="3"/><text x="66" y="26" font-family="Georgia,serif" font-weight="700" font-size="21" fill="#17181c">A</text><text x="67" y="46" font-size="17" fill="#17181c">♠</text><text x="85" y="64" font-size="34" fill="#17181c" text-anchor="middle">♠</text></g>
</svg>`;

const myName = () => me.first_name || 'Игрок';
const channelsOf = () => wallet?.cfg?.subscribe?.channels?.filter((c) => c.url) || [];

// Главная: кто вы и баланс, быстрая игра, поиск и создание стола, открытые столы, канал новостей.
function showMenu() {
  clearInterval(findTimer);
  if (wallet && !wallet.terms) return showTermsGate(showMenu);
  if (wallet?.needSub?.length) return showSubGate(wallet.needSub, showMenu);
  const name = myName();
  setScreen(`<div class="topbar"><button class="who" id="toMe">${photoOf({ name, photo: me.photo_url })}<div><b>${esc(name)}</b><span id="whoSub">Добро пожаловать за стол</span></div></button>
      <div class="tb-r"><button class="iconbtn" id="adm" hidden aria-label="Админка">${ICON.admin}</button><button class="coinchip" id="coinsChip" aria-label="Фишки"><span data-coins>${wallet?.coins ?? 0} 🪙</span></button><button class="balchip" id="bal" aria-label="Баланс"><i></i><span data-balance>${wallet ? `${money(wallet.balance)} $` : '— $'}</span></button></div></div>
    <div class="hero">${LOGO}<h1>Durak Master<small>Подкидной и переводной дурак онлайн</small></h1></div>
    <button class="big cta quick" id="quick">${ICON.bolt}<span><b>Быстрая игра</b><em>Подберём стол за секунды</em></span></button>
    <div class="duo"><button class="card2" id="find">${ICON.find}<b>Найти стол</b><em id="openCount">Открытые столы</em></button><button class="card2" id="create">${ICON.plus}<b>Создать стол</b><em>Свои правила и ставка</em></button></div>
    <div class="quad"><button id="qCups"><i>🏆</i><span>Турниры</span></button><button id="qFriends"><i>👥</i><span>Друзья</span><b class="badge" id="qFrB" hidden></b></button><button id="qRef"><i>🎁</i><span>Пригласить</span></button><button id="qDaily"><i>🪙</i><span>Бонус</span><b class="badge dot" id="qDayB" hidden></b></button></div>
    <div class="panel" id="preview" hidden><div class="ph3"><h3>Сейчас ждут игроков</h3><button class="link" id="allTables">Все ${ICON.chevron}</button></div><div id="previewList"></div></div>
    <div id="news"></div><div class="err"></div>`, 'home');
  const banner = () => {
    const why = wallet?.cfg?.kill?.on ? `⛔ Игра временно остановлена${wallet.cfg.kill.reason ? `: ${wallet.cfg.kill.reason}` : ''}` : wallet?.block || '';
    $('homeBanner')?.remove();
    if (why && $('quick')) $('quick').insertAdjacentHTML('beforebegin', `<div class="banner bad" id="homeBanner">${esc(why)}</div>`);
  };
  banner();
  $('find').onclick = showFind;
  $('create').onclick = showSettings;
  $('quick').onclick = quickGame;
  $('allTables').onclick = showFind;
  $('toMe').onclick = showProfile;
  $('bal').onclick = () => showWallet();
  $('adm').onclick = () => openAdmin();
  $('coinsChip').onclick = () => showCoins(showMenu);
  $('qCups').onclick = () => showCups(showMenu);
  $('qFriends').onclick = () => showFriends(showMenu);
  $('qRef').onclick = () => showRef(showMenu);
  $('qDaily').onclick = () => showCoins(showMenu);
  const paintNews = () => {
    const ch = channelsOf()[0];
    if (!ch || !$('news')) return;
    $('news').innerHTML = `<button class="newscard" id="chan">${ICON.news}<span><b>${esc(ch.title || 'Наш канал')}</b><em>Новости, турниры и бонусы</em></span>${ICON.chevron}</button>`;
    $('chan').onclick = () => tg.openTelegramLink(ch.url);
  };
  loadWallet().then(() => {
    if (screenEl.dataset.tab !== 'home') return;
    if (wallet && !wallet.terms) return showTermsGate(showMenu);
    if (wallet?.needSub?.length) return showSubGate(wallet.needSub, showMenu);
    if (wallet?.admin && $('adm')) $('adm').hidden = false;
    banner();
    screenEl.querySelectorAll('[data-coins]').forEach((x) => { x.textContent = `${wallet?.coins ?? 0} 🪙`; });
    if ($('qFrB') && wallet?.friendReq) { $('qFrB').hidden = false; $('qFrB').textContent = wallet.friendReq; }
    if ($('qDayB') && wallet?.daily && !wallet.daily.claimed) $('qDayB').hidden = false;
    const ft = wallet?.cfg?.features || {};
    if (ft.cups === false && $('qCups')) $('qCups').hidden = true;
    if (ft.friends === false && $('qFriends')) $('qFriends').hidden = true;
    if (wallet?.stats && $('whoSub')) $('whoSub').textContent = wallet.stats.games ? `Партий: ${wallet.stats.games} · побед: ${wallet.stats.wins}` : 'Первая партия впереди';
    paintNews();
  });
  paintNews();
  // живой список столов: сколько открыто и первые три
  fetchTables().then((list) => {
    if (screenEl.dataset.tab !== 'home') return;
    $('openCount').textContent = list.length ? `Открыто: ${list.length}` : 'Пока пусто — создайте свой';
    if (!list.length) return;
    $('preview').hidden = false;
    $('previewList').innerHTML = list.slice(0, 3).map(tableRow).join('');
    $('previewList').querySelectorAll('[data-join]').forEach((b) => { b.onclick = () => joinTable(b.dataset.join, Number(b.dataset.stake)); });
  }).catch(() => {});
}

// Быстрая игра: первый открытый стол под выбранный фильтр; если нет — свой открытый стол на двоих (бесплатный).
async function quickGame() {
  clearInterval(findTimer);
  try {
    const first = (await fetchTables()).find(passes);
    if (first) return joinTable(first.id, first.opts.stake || 0);
  } catch { /* список недоступен — создадим свой стол */ }
  create({ seats: 2, deckSize: 36, transfer: false, public: true, stake: 0 });
}

// Код админки скачивается только тогда, когда сотрудник её открывает.
let adminLoading = null;
function openAdmin() {
  adminLoading ||= new Promise((ok, fail) => {
    const script = document.createElement('script');
    script.src = 'admin.js?v=17';
    script.onload = ok;
    script.onerror = () => { adminLoading = null; script.remove(); fail(); };
    document.body.append(script);
  });
  adminLoading.then(() => showAdmin(), () => alert('Не удалось загрузить админку'));
}

// Профиль: статистика, достижения и пин, кошелёк, настройки, поддержка, канал, админка.
async function showProfile() {
  const name = myName();
  const draw = () => {
    const st = wallet?.stats || { games: 0, wins: 0, losses: 0, draws: 0, best: 0, turnover: 0 };
    const rate = st.games ? Math.round((st.wins / st.games) * 100) : 0;
    const ch = channelsOf()[0];
    const frame = wallet?.equip?.frame || 'frame_none';
    setScreen(`<div class="head"><h2>Профиль</h2></div>
      <div class="panel profile"><div class="bigpic ${frame}">${photoOf({ name, photo: me.photo_url })}</div><h2>${esc(name)} ${pinHTML(wallet?.pin, 'pin big')}</h2>${me.username ? `<div class="muted">@${esc(me.username)}</div>` : ''}
        <div class="stats3"><div><b>${st.games}</b><span>партий</span></div><div><b>${st.wins}</b><span>побед</span></div><div><b>${rate}%</b><span>доля побед</span></div></div>
        <div class="kv"><span>Был дураком</span><b>${st.losses}</b><span>Ничьих</span><b>${st.draws}</b><span>Лучший выигрыш</span><b>${st.best ? `+${money(st.best)} $` : '—'}</b><span>Оборот ставок</span><b>${money(st.turnover || 0)} $</b></div></div>
      <div class="panel menu">
        <button class="row" id="pAch">${IC('<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4Z"/>')}<span>Достижения<em>закрепите любимое — его увидят за столом</em></span>${ICON.chevron}</button>
        <button class="row" id="pStatus"><i class="rowico">${['🙂', '🥉', '🥈', '🥇', '💠', '💎'][wallet?.status?.id || 0]}</i><span>Статус: ${esc(wallet?.status?.title || 'Новичок')}<em>фишки ×${wallet?.status?.coinsX || 1}, предметы за статус</em></span>${ICON.chevron}</button>
        <button class="row" id="pCoins"><i class="rowico">🪙</i><span>Фишки<em>${wallet?.coins ?? 0} · ежедневный бонус${wallet?.daily && !wallet.daily.claimed ? ' ждёт' : ''}</em></span>${ICON.chevron}</button>
        <button class="row" id="pFriends"><i class="rowico">👥</i><span>Друзья${wallet?.friendReq ? ` <b class="badge">${wallet.friendReq}</b>` : ''}</span>${ICON.chevron}</button>
        <button class="row" id="pRef"><i class="rowico">🎁</i><span>Пригласить друга<em>${wallet?.refPending ? `к получению ${money(wallet.refPending)} $` : 'процент с комиссии за друзей'}</em></span>${ICON.chevron}</button>
        <button class="row" id="pGames"><i class="rowico">🎬</i><span>Мои партии<em>повторы с открытыми картами</em></span>${ICON.chevron}</button>
        <button class="row" id="pEmo">${IC('<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5a4 4 0 0 0 7 0M9 9.5h.01M15 9.5h.01" stroke-width="2.6"/>')}<span>Мой набор эмоций</span>${ICON.chevron}</button>
        <button class="row" id="pWal">${ICON.wallet}<span>Кошелёк<em>${wallet ? `${money(wallet.balance)} $` : ''}</em></span>${ICON.chevron}</button>
        <button class="row" id="pSet">${IC('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>')}<span>Настройки<em>звук, музыка, вибрация, топ</em></span>${ICON.chevron}</button>
        <button class="row" id="pHelp">${IC('<path d="M4 13a8 8 0 1 1 16 0v4a2 2 0 0 1-2 2h-2v-6h4M4 13v4a2 2 0 0 0 2 2h2v-6H4"/>')}<span>Поддержка${wallet?.tickets ? ` <b class="badge">${wallet.tickets}</b>` : ''}<em>обращения и ответы</em></span>${ICON.chevron}</button>
        ${ch ? `<button class="row" id="pChan">${ICON.news}<span>${esc(ch.title || 'Наш канал')}</span>${ICON.chevron}</button>` : ''}
        ${wallet?.admin ? `<button class="row" id="pAdm">${ICON.admin}<span>Админка</span>${ICON.chevron}</button>` : ''}
      </div><div class="err"></div>`, 'me');
    $('pAch').onclick = () => showAchievements();
    $('pEmo').onclick = () => showEmoSet();
    $('pWal').onclick = () => showWallet();
    $('pSet').onclick = () => showPrefs();
    $('pHelp').onclick = () => showTickets();
    $('pStatus').onclick = () => showStatus();
    $('pCoins').onclick = () => showCoins();
    $('pFriends').onclick = () => showFriends(showProfile);
    $('pRef').onclick = () => showRef();
    $('pGames').onclick = () => showReplays();
    if ($('pChan')) $('pChan').onclick = () => tg.openTelegramLink(ch.url);
    if ($('pAdm')) $('pAdm').onclick = () => openAdmin();
  };
  draw();
  if (await loadWallet()) { if (screenEl.dataset.tab === 'me') draw(); } else document.querySelector('#screen .err').textContent = 'Статистика пока недоступна';
}

// Обязательная подписка: пока игрок не подписан, дальше этого экрана не пускаем.
function showSubGate(channels, next) {
  clearInterval(findTimer);
  setScreen(`<div class="hero">${LOGO}</div><div class="head"><h2>Подпишитесь на канал</h2><p class="muted">Играть можно после подписки на наш канал: там новости, турниры и бонусы.</p></div>
    <div class="panel">${channels.map((c, i) => `<button class="row chanrow" data-ch="${i}">${ICON.news}<span><b>${esc(c.title || c.chat)}</b><em>${esc(c.chat)}</em></span><i class="go">Открыть</i></button>`).join('')}</div>
    <button class="big" id="subDone">Я подписался</button><div class="err"></div>`);
  screenEl.querySelectorAll('[data-ch]').forEach((b) => {
    const c = channels[Number(b.dataset.ch)];
    b.onclick = () => (c.url ? tg.openTelegramLink(c.url) : null);
  });
  $('subDone').onclick = async () => {
    $('subDone').disabled = true;
    try {
      const r = await api('subcheck', {});
      if (r.needSub.length) {
        document.querySelector('#screen .err').textContent = 'Подписка пока не видна. Подпишитесь и нажмите ещё раз.';
        tg.HapticFeedback?.notificationOccurred('error');
      } else {
        if (wallet) wallet.needSub = [];
        tg.HapticFeedback?.notificationOccurred('success');
        return next();
      }
    } catch (e) {
      document.querySelector('#screen .err').textContent = e.message;
    }
    $('subDone').disabled = false;
  };
}

// Карточка игрока: статистика (свои данные из меню и данные соперника за столом).
function showProfileCard(p) {
  $('pm')?.remove();
  const wrap = document.createElement('div');
  wrap.id = 'pm';
  wrap.className = 'modal';
  const since = p.since ? new Date(p.since).toLocaleDateString('ru-RU', { month: 'long', year: 'numeric' }) : '';
  wrap.innerHTML = `<div class="card"><button class="x" aria-label="Закрыть">×</button><div class="bigpic ${p.frame || ''}">${photoOf(p)}</div><h2>${esc(p.name || 'Игрок')} ${pinHTML(p.pin, 'pin big')}</h2>${since ? `<div class="muted">в игре с ${since}</div>` : ''}
    <div class="stats3"><div><b>${p.games}</b><span>партий</span></div><div><b>${p.wins}</b><span>побед</span></div><div><b>${p.winRate}%</b><span>доля побед</span></div></div>
    <div class="kv"><span>Проиграл (был дураком)</span><b>${p.losses}</b><span>Ничьих</span><b>${p.draws}</b><span>Лучший выигрыш</span><b>${p.best ? `+${money(p.best)} $` : '—'}</b>${p.bestStreak ? `<span>Лучшая серия побед</span><b>${p.bestStreak}</b>` : ''}</div>
    ${p.achs?.length ? `<div class="achrow"><span>Достижения · ${p.achCount}</span><div>${p.achs.map((a) => pinHTML(a, 'pin mid')).join('')}</div></div>` : ''}
    ${p.bot ? '<p class="note center">🤖 Бот для тренировки</p>' : ''}
    ${Number.isInteger(p.seat) && state && p.seat !== state.you && !p.bot ? '<div class="row2"><button class="big slim" id="friendBtn">Добавить в друзья</button><button class="big ghost slim" id="reportBtn">Пожаловаться</button></div>' : ''}</div>`;
  document.body.append(wrap);
  if ($('friendBtn')) $('friendBtn').onclick = () => { send({ type: 'friend', seat: p.seat }); $('friendBtn').disabled = true; $('friendBtn').textContent = 'Отправлено ✓'; };
  if ($('reportBtn')) {
    $('reportBtn').onclick = () => {
      const go = (reason) => { if (reason) { send({ type: 'report', seat: p.seat, reason }); wrap.remove(); } };
      if (tg.showPopup) tg.showPopup({ title: 'Жалоба', message: `На что пожаловаться (${p.name || 'игрок'})?`, buttons: [{ id: 'abuse', type: 'default', text: 'Оскорбления' }, { id: 'cheat', type: 'default', text: 'Нечестная игра' }, { id: 'spam', type: 'default', text: 'Спам' }] }, go);
      else go(confirm('Отправить жалобу на этого игрока?') ? 'abuse' : null);
    };
  }
  wrap.onclick = (e) => { if (e.target === wrap || e.target.closest('.x')) wrap.remove(); };
}

// Перед столом замеряем пинг; при плохой связи переспрашиваем.
const PING_LIMIT = 200;
let pinging = false;
async function measurePing() {
  const url = `${window.CONFIG.SERVER_URL.replace(/\/$/, '')}/match/list`;
  const once = async () => {
    const from = performance.now();
    const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout?.(3000) });
    await res.arrayBuffer();
    return performance.now() - from;
  };
  try {
    await once(); // первый запрос открывает соединение, в замер не идёт
    const times = [await once(), await once(), await once()].sort((a, b) => a - b);
    return Math.round(times[1]);
  } catch {
    return null;
  }
}

async function pingOk() {
  if (!window.CONFIG.SERVER_URL) return true;
  if (pinging) return false; // двойное нажатие
  pinging = true;
  const veil = document.createElement('div');
  veil.className = 'pinging';
  veil.textContent = 'Проверяем связь…';
  document.body.append(veil);
  try {
    const ms = await measurePing();
    veil.remove();
    if (ms !== null && ms <= PING_LIMIT) return true;
    const text = ms === null ? 'Не удалось проверить связь. Во время игры могут возникнуть проблемы. Всё равно играть?'
      : `Пинг ${ms} мс — связь медленная. Во время игры могут возникнуть проблемы. Всё равно играть?`;
    return await new Promise((done) => {
      try {
        tg.showConfirm(text, (ok) => done(!!ok));
      } catch {
        done(confirm(text));
      }
    });
  } finally {
    veil.remove();
    pinging = false;
  }
}

async function create(opts) {
  if (!(await pingOk())) return void (window.pendingInvite = null);
  roomId = crypto.randomUUID().replaceAll('-', '').slice(0, 12);
  createOpts = opts;
  showMessage('Создаём лобби…');
  connect();
}

async function join(id) {
  if (!(await pingOk())) return void (screenEl.dataset.view === 'find' && showFind());
  roomId = id;
  createOpts = null;
  showMessage('Подключаемся…');
  connect();
}

// Выход в меню: из лобби — освобождаем место, из партии — засчитывается поражение.
function leaveRoom() {
  clearTimeout(reconnect);
  if (socket) {
    socket.onclose = null;
    send({ type: 'leave' });
    socket.close();
  }
  resetLocal();
  showMenu();
}

function resetLocal() {
  clearInterval(ticker);
  catchMode = false;
  document.body.classList.remove('catching');
  peekPick = false;
  document.querySelector('#avatars .peek')?.remove();
  socket = state = prev = roomId = createOpts = null;
  selected = null;
  nodes.forEach((el) => el.remove());
  nodes.clear();
  $('avatars').replaceChildren();
  $('reactPanel').hidden = true;
  chatLog.replaceChildren();
  setUnread(0);
  setChat(false);
  $('hint').hidden = true;
}

function askLeave() {
  const text = 'Выйти из игры? Вам засчитается поражение.';
  const go = (ok) => ok && leaveRoom();
  if (!state || state.over || state.lobby) return leaveRoom();
  if (tg.showConfirm) tg.showConfirm(text, go);
  else go(confirm(text));
}
$('exitBtn').onclick = askLeave;

const modeLabel = (o) => `${o.transfer ? 'Переводной' : 'Подкидной'}${o.cheat ? ' · шулерный' : ''}`;

function seg(key, items) {
  return `<div class="seg" data-key="${key}">${items.map(([v, t, off]) => `<button data-v="${v}" class="${form[key] === v ? 'on' : ''}" ${off ? 'disabled' : ''}>${t}</button>`).join('')}</div>`;
}

// Что получит каждое место при выбранной ставке: тот же расчёт, что у сервера.
function prizePreview() {
  const cfg = wallet?.cfg;
  if (!cfg || !form.stake) return '<p class="note">Игра без денег: просто сыграть.</p>';
  const stake = Math.round(form.stake * 1e6);
  const pot = stake * form.seats;
  const pct = cfg.payouts[form.seats];
  const prizes = pct.map((x) => Math.floor((pot * x) / 100 / 10000) * 10000).reverse(); // от победителя, кратно центу, как на сервере
  const rake = pot - prizes.reduce((a, b) => a + b, 0);
  return `<div class="calc"><div class="pot"><span>Банк</span><b>${money(pot)} $</b></div>${prizes.map((a, i) => `<div><span>${i === 0 ? 'Победитель' : i === prizes.length - 1 ? 'Дурак' : `${i + 1} место`}</span><b>${money(a)} $</b></div>`).join('')}<div><span>Комиссия сервиса</span><b>${money(rake)} $</b></div></div>`;
}

// Ставка: если в поле «своя ставка» что-то введено, берём это, иначе выбранную кнопку. Неверный ввод никогда не превращаем молча в бесплатный стол.
function readStake() {
  const c = wallet?.cfg;
  const raw = $('own') ? String($('own').value).replace(/[\s$]/g, '').replace(',', '.') : '';
  if (!raw) return { ok: true, usd: form.stake, custom: false };
  if (!/^\d+(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) return { ok: false, error: 'Введите ставку в долларах и центах, например 1.50' };
  const usd = Math.round(Number(raw) * 100) / 100;
  if (c && (usd * 1e6 < c.minStake || usd * 1e6 > c.maxStake)) return { ok: false, error: `Ставка от ${money(c.minStake)} до ${money(c.maxStake)} $` };
  return { ok: true, usd, custom: true };
}

function stakeBlock() {
  const c = wallet?.cfg;
  return `${prizePreview()}${c && form.stake ? `<p class="note">Ваш баланс: ${money(wallet.balance)} $. Все игроки платят одинаковую ставку, ничья возвращает ставки.</p>` : ''}`;
}

// Подпись кнопки всегда говорит, какой стол будет создан.
function paintGo() {
  const go = $('go');
  if (go) go.textContent = form.stake > 0 ? `Создать стол · ставка ${money(Math.round(form.stake * 1e6))} $` : 'Создать стол · бесплатно';
}

async function showSettings() {
  await loadWallet();
  const c = wallet?.cfg;
  const stakes = c ? [0, ...[0.25, 0.5, 1, 2, 5, 10].filter((v) => v * 1e6 >= c.minStake && v * 1e6 <= c.maxStake)] : [0];
  if (!stakes.includes(form.stake) && form.stake !== 0 && !(c && form.stake * 1e6 >= c.minStake)) form.stake = 0;
  setScreen(`<div class="head"><h2>Новая игра</h2></div>
    <div class="panel"><h3>Игроков</h3>${seg('seats', [[2, '2'], [3, '3'], [4, '4']])}
      <h3>Колода</h3>${seg('deckSize', [[24, '24 карты'], [36, '36 карт'], [52, '52 карты']])}
      <h3>Вид игры</h3>${seg('transfer', [[false, 'Подкидной'], [true, 'Переводной']])}
      ${wallet?.cfg?.features?.cheat === false ? '' : `<h3>Шулерный режим</h3>${seg('cheat', [[false, 'Выкл'], [true, 'Вкл']])}`}${form.cheat ? '<p class="note">Можно ходить не по правилам. Заметили — нажмите «Поймать» и карту: пойманный шулер забирает карты со стола, ошибся с обвинением — тянете карту сами.</p>' : ''}
      <h3>Стол</h3>${seg('public', [[true, 'Открытый'], [false, 'По приглашению']])}</div>
    <div class="panel"><h3>Ставка с каждого игрока</h3>${seg('stake', stakes.map((v) => [v, v ? `${v} $` : 'Бесплатно']))}
      ${c ? `<input class="field" id="own" inputmode="decimal" autocomplete="off" placeholder="${form.stake && !stakes.includes(form.stake) ? `Сейчас ${money(Math.round(form.stake * 1e6))} $, введите другую` : `Своя ставка, от ${money(c.minStake)} $`}" value=""><div class="err" id="ownErr"></div>` : '<p class="note">Платные столы сейчас недоступны.</p>'}
      <div id="prize">${stakeBlock()}</div></div>
    <button class="big" id="go">Создать стол</button><button class="big ghost" id="back">Назад</button><div class="err" id="goErr"></div>`);
  paintGo();
  screenEl.querySelectorAll('.seg button').forEach((b) => {
    b.onclick = () => {
      const key = b.parentElement.dataset.key;
      form[key] = ['transfer', 'public', 'cheat'].includes(key) ? b.dataset.v === 'true' : Number(b.dataset.v);
      showSettings();
    };
  });
  if ($('own')) {
    // Своя ставка применяется сразу при вводе, без ожидания потери фокуса: иначе нажатие «Создать» сразу после ввода теряло сумму.
    $('own').oninput = () => {
      const r = readStake();
      $('ownErr').textContent = r.ok ? '' : r.error;
      if (r.ok && r.custom) {
        form.stake = r.usd;
        screenEl.querySelectorAll('[data-key=stake] button').forEach((x) => x.classList.remove('on'));
        $('prize').innerHTML = stakeBlock();
        paintGo();
      }
    };
  }
  $('back').onclick = showMenu;
  $('go').onclick = () => startCreate();
}

// Перед платным столом проверяем условия и баланс, чтобы не отправлять игрока в заведомую ошибку.
function startCreate() {
  const err = (t) => { document.querySelector('#goErr').textContent = t; };
  const r = readStake();
  if (!r.ok) return err(r.error);
  form.stake = r.usd;
  if (form.stake > 0) {
    if (!wallet?.terms) return showTermsGate(showSettings);
    if (wallet.balance < Math.round(form.stake * 1e6)) return err(`Не хватает денег на ставку: на балансе ${money(wallet.balance)} $. Пополните кошелёк.`);
  }
  create({ ...form, stake: Math.round(form.stake * 1e6) });
}

// Найти игру: список открытых столов с фильтром по ставке и «Быстрая игра».
async function fetchTables() {
  const res = await fetch(`${window.CONFIG.SERVER_URL}/match/list`, { cache: 'no-store' });
  if (!res.ok) throw new Error('list');
  return res.json();
}

const stakeLabel = (st) => (st ? `${money(st)} $` : 'Бесплатно');
let findFilter = 'free'; // free | paid | all
const passes = (t) => findFilter === 'all' || (findFilter === 'free' ? !t.opts.stake : !!t.opts.stake);

function tableRow(t) {
  return `<div class="li table"><div class="ph">${esc((t.host || '?')[0])}</div><div><b>${esc(t.host)}</b><span>${modeLabel(t.opts)} · ${t.opts.deckSize} карт · ${t.players}/${t.opts.seats}</span></div><span class="stake ${t.opts.stake ? 'paid' : ''}">${stakeLabel(t.opts.stake)}</span><button class="mini add" data-join="${esc(t.id)}" data-stake="${t.opts.stake || 0}">Играть</button></div>`;
}

// Войти за стол; если он платный, сначала проверяем возраст и деньги.
async function joinTable(id, stake) {
  if (stake > 0) {
    if (!wallet) await loadWallet();
    if (!wallet?.terms) return showTermsGate(() => joinTable(id, stake));
    if (wallet.balance < stake) return showMessage(`Недостаточно средств: ставка ${money(stake)} $, на балансе ${money(wallet.balance)} $`, true);
  }
  join(id);
}

let findTimer;
async function showFind() {
  clearInterval(findTimer);
  loadWallet();
  setScreen(`<div class="head"><h2>Найти игру</h2></div>
    <div class="tabs flt">${[['free', 'Бесплатные'], ['paid', 'На деньги'], ['all', 'Все']].map(([k, t]) => `<button data-f="${k}" class="${k === findFilter ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div class="panel"><div class="ph3"><h3>Открытые столы</h3><button class="mini" id="refresh">↻ Обновить</button></div><div id="tables"><div class="muted pad">Ищем столы…</div></div></div>
    <button class="big" id="quick">Быстрая игра</button><button class="big ghost" id="create">Создать свой стол</button><button class="big ghost" id="back">Назад</button><div class="err"></div>`);
  screenEl.dataset.view = 'find';
  $('back').onclick = () => { clearInterval(findTimer); showMenu(); };
  $('create').onclick = () => { clearInterval(findTimer); showSettings(); };
  document.querySelectorAll('[data-f]').forEach((b) => { b.onclick = () => { findFilter = b.dataset.f; showFind(); }; });
  $('quick').onclick = quickGame;
  const load = async () => {
    if (screenEl.dataset.view !== 'find') return clearInterval(findTimer);
    let html;
    try {
      const list = (await fetchTables()).filter(passes);
      html = list.length ? list.map(tableRow).join('') : '<div class="muted pad center">Подходящих столов пока нет. Создайте свой или нажмите «Быстрая игра».</div>';
    } catch {
      html = '<div class="err">Не удалось загрузить список</div>';
    }
    const box = $('tables');
    if (!box || screenEl.dataset.view !== 'find') return;
    box.innerHTML = html;
    box.querySelectorAll('[data-join]').forEach((b) => { b.onclick = () => { clearInterval(findTimer); joinTable(b.dataset.join, Number(b.dataset.stake)); }; });
  };
  $('refresh').onclick = async () => {
    const btn = $('refresh');
    btn.disabled = true;
    btn.textContent = 'Обновляем…';
    await Promise.all([load(), new Promise((ok) => setTimeout(ok, 400))]); // чтобы нажатие было заметно
    btn.disabled = false;
    btn.textContent = '↻ Обновить';
  };
  load();
  findTimer = setInterval(load, 4000);
}

// Лобби — это сам стол: места игроков и пустые круги на месте тех, кого ещё нет. Строим то же состояние, что у партии, только без карт.
function lobbyState(msg) {
  const n = msg.opts.seats;
  return { lobby: true, n, you: msg.you, opts: msg.opts, players: msg.players, hand: [], counts: Array(n).fill(0), table: [], deckCount: 0, discarded: 0, trump: 'S', trumpCard: null,
    attacker: 0, defender: 1, taking: false, passed: [], over: false, loser: null, out: [], actor: -1, turnMs: 0, timeLeft: 0, ready: [], readyLeft: 0 };
}

function invite() {
  // имя бота отдаёт сервер, поэтому после смены бота ссылка не остаётся старой
  const base = wallet?.bot ? `https://t.me/${wallet.bot}` : window.CONFIG.APP_LINK || 'https://t.me/Durak_and_Master_Bot';
  const link = `${base}?startapp=${roomId}`;
  tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Сыграем в дурака?')}`);
}

// За стол не пустили без подписки: показываем каналы, после подписки пробуем снова.
function onNeedSub(channels) {
  const id = roomId;
  const opts = createOpts;
  clearTimeout(reconnect);
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
  resetLocal();
  showSubGate(channels, () => {
    if (!id) return showMenu();
    roomId = id;
    createOpts = opts;
    showMessage('Подключаемся…');
    connect();
  });
}

// Нас выкинули из-за стола (не успел сходить, отключился, не подтвердил новую партию): сообщаем и уходим в меню.
function onKicked(reason) {
  clearTimeout(reconnect);
  if (socket) {
    socket.onclose = null;
    socket.close();
  }
  resetLocal();
  showMessage(reason, true);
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


// ---------- раскладка стола ----------
const pose = (p) => `translate3d(${Math.round(p.x)}px,${Math.round(p.y)}px,${p.z || 0}px) rotateX(${p.tilt || 0}deg) rotate(${p.r || 0}deg) scale(${p.s || 1})`;
const hash = (i) => (Math.imul(i + 1, 2654435761) >>> 0) % 1000 / 1000; // стабильный «случайный» разброс для стопки сброса

// Сверху соперники, слева колода с козырем, справа сброс, внизу рука и деревянная панель.
function sizes() {
  const W = innerWidth;
  const H = innerHeight;
  const w = Math.round(Math.min(W * 0.2, H * 0.12, 96));
  const h = Math.round(w * 1.45);
  document.documentElement.style.setProperty('--w', `${w}px`);
  document.documentElement.style.setProperty('--h', `${h}px`);
  const barH = $('bar').offsetHeight;
  const top = parseFloat(getComputedStyle($('safe')).paddingTop) || 0;
  const handY = H - barH - Math.round(h * 0.78); // нижняя часть карт уходит под панель
  const cy = (top + 126 + handY - 42) / 2; // середина стола между соперниками и рукой
  return { W, H, w, h, barH, top, handY, cy, deck: { x: -w * 0.5, y: cy - h / 2 }, pile: { x: W - w * 0.52, y: cy - h / 2 } };
}

// Веер: n карт по центру, края чуть ниже и повёрнуты.
function fan(i, n, S, y, dir) {
  const step = Math.min(S.w * 0.82, (S.W - S.w - 28) / Math.max(n - 1, 1));
  const k = i - (n - 1) / 2;
  const spread = Math.min(5, 34 / Math.max(n, 1));
  return { x: S.W / 2 - S.w / 2 + k * step, y: y + dir * k * k * Math.min(2.2, 40 / (n * n || 1)), r: dir * k * spread, z: i };
}

// Где сидят игроки: центр плитки, верх плитки, центр и верх веера рубашек, масштаб и ширина веера.
function seatSpots(S) {
  const n = state.n;
  const spots = {};
  for (let rel = 1; rel < n; rel++) {
    const seat = (state.you + rel) % n;
    const cx = (S.W * rel) / n;
    spots[seat] = { cx, top: S.top + 24, fx: cx, fy: S.top + 48, fw: (S.W / n) * 0.9, s: 0.58 };
  }
  spots[state.you] = { cx: S.W / 2, top: S.H - S.barH - 18, fx: S.W / 2, fy: S.H + 40, fw: 0, s: 1, me: true };
  return spots;
}

function layout(S, spots) {
  const list = [];
  const g = state;
  if (g.deckCount) {
    // козырь лежит поперёк под колодой, колода — стопкой у левого края
    if (g.trumpCard) list.push({ key: g.trumpCard, face: g.trumpCard, x: S.deck.x + S.w * 0.74, y: S.deck.y + S.h * 0.2, r: 90, z: -2, zone: 'deck' });
    for (let i = 0; i < Math.min(Math.ceil((g.deckCount - 1) / 3), 8); i++) {
      list.push({ key: `d${i}`, x: S.deck.x + i * 1.2, y: S.deck.y - i * 1.6, z: i, zone: 'deck' });
    }
  }
  // сброс: небрежная стопка рубашек у правого края
  for (let i = 0; i < Math.min(Math.ceil(g.discarded / 4), 7); i++) {
    list.push({ key: `x${i}`, x: S.pile.x + (hash(i) - 0.5) * 16, y: S.pile.y + (hash(i + 9) - 0.5) * 24, r: (hash(i + 3) - 0.5) * 70 + 8, z: i, zone: 'pile',
      from: { x: S.W / 2 - S.w / 2, y: S.cy - S.h / 2, r: 0 } });
  }
  g.counts.forEach((cnt, seat) => {
    if (seat === g.you) return;
    const sp = spots[seat];
    const cw = S.w * sp.s;
    const step = cnt > 1 ? Math.min(cw * 0.5, (sp.fw - cw) / (cnt - 1)) : 0;
    for (let i = 0; i < cnt; i++) {
      const k = i - (cnt - 1) / 2;
      // веер висит под плиткой: края повёрнуты наружу и чуть выше центра
      list.push({ key: `o${seat}_${i}`, x: sp.fx - S.w / 2 + k * step, y: sp.fy - (S.h * (1 - sp.s)) / 2 - k * k * 0.6, r: -k * Math.min(5, 30 / cnt), z: i, s: sp.s, zone: 'opponent' });
    }
  });
  // стол: пары по три в ряд между колодой и сбросом; отбивающая карта лежит поверх атакующей со смещением вправо-вниз
  const ts = 0.9; // карты на столе чуть меньше, чтобы три пары не наезжали на колоду и сброс
  const u = S.w * ts;
  const cell = u * 1.4;
  const gap = S.w * 0.12;
  // если можно перевести, в ряд добавляется пунктирное место «Перевод»
  const total = g.table.length + (g.transfer?.length ? 1 : 0);
  const rows = Math.ceil(total / 3);
  const slot = (i) => {
    const row = Math.floor(i / 3);
    const inRow = Math.min(3, total - row * 3);
    return {
      x: S.W / 2 - (inRow * cell + (inRow - 1) * gap) / 2 + (i % 3) * (cell + gap) + u / 2 - S.w / 2,
      y: S.cy - S.h / 2 + (row - (rows - 1) / 2) * S.h * ts * 1.16,
    };
  };
  g.table.forEach((p, i) => {
    const { x, y } = slot(i);
    const lean = ((p.a.charCodeAt(0) * 7 + p.a.charCodeAt(1)) % 9) - 4;
    list.push({ key: p.a, face: p.a, x, y, r: lean, z: 1, s: ts, zone: 'table' });
    if (p.d) list.push({ key: p.d, face: p.d, x: x + u * 0.4, y: y + S.h * ts * 0.14, r: lean + 9, z: 8, s: ts, zone: 'table' });
  });
  if (g.transfer?.length) list.push({ key: 'ghost', ghost: true, ...slot(g.table.length), r: 0, z: 0, s: ts, tilt: 10, zone: 'ghost' });
  handOrder.forEach((c, i) => {
    const p = { key: c, face: c, ...fan(i, g.hand.length, S, S.handY, 1), zone: 'hand' };
    if (c === selected) p.y -= 28;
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

const GHOST = '<div class="ghostface"><svg viewBox="0 0 32 32" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"><path d="M8 20c0-7 5-11 13-11h4M21 4l5 5-5 5"/></svg><span>Перевод</span></div>';

function spawn(item, S, spots) {
  const el = document.createElement('div');
  const red = item.face && (item.face[1] === 'H' || item.face[1] === 'D');
  el.className = `card${item.face ? ` s${item.face[1]}` : ' back'}${red ? ' red' : ''}${item.ghost ? ' ghost' : ''}`;
  el.innerHTML = item.ghost ? GHOST : item.face ? faceHTML(item.face) : '<div class="face"></div>';
  let from = item.ghost ? { x: item.x, y: item.y, s: 0.5 } : item.from || { ...S.deck, r: -20 };
  if (item.zone === 'table') {
    const sp = throwerSpot(spots) || Object.values(spots).find((s) => !s.me) || { fx: S.W / 2, fy: 100 };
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
    el.style.transform = pose(sp ? { x: sp.fx - S.w / 2, y: sp.fy, r: 180, s: 0.8 } : { x: S.pile.x, y: S.pile.y, r: 70, s: 0.92 });
    setTimeout(() => el.remove(), 500);
  }

  for (const item of list) {
    const el = nodes.get(item.key) || spawn(item, S, spots);
    if (el.classList.contains('drag')) continue; // эту карту ведёт палец
    el.dataset.zone = item.zone;
    el.dataset.card = item.face || '';
    el.classList.toggle('selected', item.key === selected);
    el.style.zIndex = { deck: 1, pile: 1, opponent: 10, ghost: 12, table: 20, hand: 30 }[item.zone] + (item.z + 2);
    // подсветка ходов (если включена): сыграть можно жёлтыми, остальные притушены
    const mark = item.zone === 'hand' && state.playable ? (state.playable.includes(item.key) ? 'ok' : state.actor === state.you ? 'no' : '') : '';
    el.classList.toggle('playable', mark === 'ok');
    el.classList.toggle('unplayable', mark === 'no');
    el.style.transform = pose(item);
  }

  const suit = SYMBOLS[state.trump];
  const red = state.trump === 'H' || state.trump === 'D' ? ' class="red"' : '';
  $('deckCount').hidden = !!state.lobby;
  $('deckCount').innerHTML = state.deckCount ? `${state.deckCount} · <span${red}>${suit}</span>` : `козырь <span${red}>${suit}</span>`;
  $('deckCount').style.top = `${S.deck.y + S.h + 12}px`;
  $('hint').style.top = `${S.cy}px`;
  $('status').style.top = `${S.handY - 40}px`;
  for (const [seat, sp] of Object.entries(spots)) {
    const el = $(`av${seat}`);
    if (el) { el.style.left = `${sp.cx - 32}px`; el.style.top = `${sp.top}px`; }
  }
}

const beats = (d, a) => (d[1] === a[1] ? RANKS.indexOf(d[0]) > RANKS.indexOf(a[0]) : d[1] === state.trump);
const isDefender = () => state.defender === state.you;
// Какие карты можно перевести, считает сервер: он знает и про число карт у следующего игрока.
const canTransfer = (c) => !!state.transfer?.includes(c);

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
  if (zone === 'ghost') {
    if (selected && canTransfer(selected)) send({ type: 'transfer', card: selected });
    return;
  }
  if (zone === 'table') {
    if (catchMode) {
      const pair = state.table.find((p) => p.a === card || p.d === card);
      catchMode = false;
      if (pair) { send({ type: 'catch', target: pair.a }); sound.play('tap'); }
      return render();
    }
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
      const over = document.elementsFromPoint(m.clientX, m.clientY).some((n) => n.classList?.contains('ghost'));
      nodes.get('ghost')?.classList.toggle('hot', over && canTransfer(card));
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
  el.onpointerup = el.onpointercancel = (u) => {
    nodes.get('ghost')?.classList.remove('hot');
    finish(u);
  };
}

// Плитка-аватарка: у того, чей ход, зелёное кольцо по контуру плавно убывает за время хода и краснеет к концу.
const ICON_SHIELD = '<svg class="role" viewBox="0 0 22 22"><path d="M11 1.5 19 4.5v6.4c0 4.7-3.4 8-8 9.6-4.6-1.6-8-4.9-8-9.6V4.5Z" fill="#4aa3ff" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/><path d="M11 5.5v11M6.5 10h9" stroke="#fff" stroke-width="1.6" stroke-linecap="round" opacity=".8"/></svg>';
const ICON_TICK = '<svg class="role" viewBox="0 0 22 22"><circle cx="11" cy="11" r="10" fill="#34c759" stroke="#fff" stroke-width="1.6"/><path d="M6.3 11.4l3.3 3.3 6-6.6" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
// Колпак дурака: падает на аватарку проигравшего.
const CROWN = `<svg viewBox="0 -2 64 50"><path d="M9 36C5 28 1 20 5 10C10 15 17 23 21 36Z" fill="#e8334a" stroke="#1d2440" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M55 36C59 28 63 20 59 10C54 15 47 23 43 36Z" fill="#3a7bd5" stroke="#1d2440" stroke-width="2.6" stroke-linejoin="round"/>
  <path d="M21 36C19 24 25 12 32 4C39 12 45 24 43 36Z" fill="#ffd23f" stroke="#1d2440" stroke-width="2.6" stroke-linejoin="round"/>
  <rect x="7" y="34" width="50" height="11" rx="5.5" fill="#f0a31a" stroke="#1d2440" stroke-width="2.6"/>
  <circle cx="19" cy="39.5" r="2.1" fill="#e8334a"/><circle cx="32" cy="39.5" r="2.1" fill="#3a7bd5"/><circle cx="45" cy="39.5" r="2.1" fill="#3fb950"/>
  <g fill="#ffd84a" stroke="#1d2440" stroke-width="2"><circle cx="5" cy="9" r="3.6"/><circle cx="32" cy="3.5" r="3.6"/><circle cx="59" cy="9" r="3.6"/></g></svg>`;
const EMPTY_SEAT = '<div class="pic"><div class="void"><span>+</span></div></div>';

function avatar(el, p, o) {
  const ring = o.active ? `<rect class="ring" x="2" y="2" width="60" height="60" rx="16" pathLength="100" stroke-dasharray="100" stroke-dashoffset="${100 * (1 - o.ms / o.total)}" style="animation:ringcolor ${o.total}ms linear -${o.total - o.ms}ms forwards"/>` : '';
  const badge = o.defending ? ICON_SHIELD : o.ready ? ICON_TICK : '';
  const net = o.net == null ? '' : `<i class="net ${o.net > 0 ? 'plus' : o.net < 0 ? 'minus' : ''}">${o.net > 0 ? '+' : o.net < 0 ? '−' : '±'}${money(Math.abs(o.net))}</i>`;
  const crown = o.crown ? `<div class="crown${o.drop ? ' drop' : ''}">${CROWN}</div>` : '';
  el.innerHTML = `<div class="pic ${p.frame || ''}">${photoOf(p)}${pinHTML(p.pin, 'pin av')}${o.count == null ? '' : `<b class="cnt">${o.count}</b>`}${badge}<svg class="ringsvg" viewBox="0 0 64 64"><rect class="track" x="2" y="2" width="60" height="60" rx="16"/>${ring}</svg><div class="nm">${esc(p.name || '')}</div>${net}${crown}</div>`;
  const c = el.querySelector('.ring');
  if (c) {
    c.getBoundingClientRect();
    c.style.transition = `stroke-dashoffset ${o.ms}ms linear`;
    c.style.strokeDashoffset = 100;
  }
}


function statusText() {
  const s = state;
  const name = (p) => s.players[p]?.name || '';
  if (s.lobby) return s.players.length < 2 ? 'Ждём игроков' : s.you === 0 ? 'Можно начинать' : 'Ждём начала игры';
  if (s.over) {
    if (s.players[s.you]?.gone) return 'Вы вылетели со стола';
    if (s.left) return s.loser === s.you ? 'Вы вышли из игры' : s.n === 2 ? 'Соперник вышел — вы победили' : `Игрок ${name(s.loser)} вышел и вылетает`;
    if (s.loser === null) return 'Ничья';
    if (s.timedOut) return s.loser === s.you ? 'Время вышло — вы вылетаете со стола' : s.n === 2 ? 'Соперник не успел — вы победили' : `Игрок ${name(s.loser)} не успел и вылетает`;
    if (s.loser === s.you) return 'Вы дурак';
    return s.n === 2 ? 'Вы победили' : `Дурак — ${name(s.loser)}`;
  }
  if (isDefender()) return s.taking ? 'Вы берёте' : s.opts.transfer ? 'Отбивайтесь или переводите' : 'Отбивайтесь';
  if (s.taking) return `${name(s.defender)} берёт — подкидывайте`;
  if (!s.table.length) return s.attacker === s.you ? 'Ваша атака' : `Ходит ${name(s.attacker)}`;
  return 'Подкидывайте';
}

function renderAvatars() {
  const box = $('avatars');
  box.querySelectorAll('.avatar').forEach((el) => { if (Number(el.id.slice(2)) >= state.n) el.remove(); });
  const drop = crownRound !== state.round; // корона падает один раз за партию, а не при каждом обновлении
  for (let seat = 0; seat < state.n; seat++) {
    let el = $(`av${seat}`);
    if (!el) {
      el = document.createElement('div');
      el.id = `av${seat}`;
      box.append(el);
    }
    const p = state.players[seat];
    if (!p) { // место свободно — пустой круг, по нажатию зовём друзей
      el.className = 'avatar empty';
      el.innerHTML = EMPTY_SEAT;
      el.onclick = invite;
      continue;
    }
    const picking = peekPick && seat !== state.you && !p.gone;
    el.onclick = seat === state.you ? toggleReact : picking ? () => { peekPick = false; buyBoost('peek', { seat }); render(); } : () => send({ type: 'profile', seat });
    el.className = `avatar ${seat === state.you ? 'me' : 'opp'}${p.gone ? ' gone' : ''}${picking ? ' pick' : ''}`;
    avatar(el, p, {
      active: state.actor === seat,
      ms: Math.max(0, deadlineAt - Date.now()),
      total: state.turnMs,
      count: seat === state.you || state.lobby ? null : state.counts[seat],
      defending: !state.over && !state.lobby && seat === state.defender,
      ready: state.over && !!state.ready[seat],
      crown: state.over && state.loser === seat,
      drop,
      net: state.over && state.money?.stake ? state.money.prizes[seat] - state.money.stake : null,
    });
  }
  if (state.over) crownRound = state.round;
}

// Надпись по центру стола: пока ждём игроков и пока идёт отсчёт согласия на новую партию.
function renderHint() {
  const s = state;
  const el = $('hint');
  let html = '';
  if (s.lobby) {
    html = `${s.cup ? `<span class="stakeline">🏆 ${esc(s.cup.title)} · раунд ${s.cup.round}</span>` : ''}<b>Игроки: ${s.players.length} из ${s.n}</b><span>${modeLabel(s.opts)} · ${s.opts.deckSize} карт · ${s.cup ? 'матч турнира' : s.opts.public ? 'открытый стол' : 'по приглашению'}</span>${s.opts.stake ? `<span class="stakeline">Ставка ${money(s.opts.stake)} $ · банк ${money(s.opts.stake * s.n)} $</span>` : ''}`;
  } else if (s.over && s.readyLeft) {
    const gone = s.players[s.you]?.gone;
    html = gone ? '<b>Вы вылетели со стола</b><span>Загляните в меню и найдите новую игру</span>'
      : `<b>${s.ready[s.you] ? 'Ждём остальных' : 'Играем ещё?'}</b><div class="count" id="count"></div><span>Кто не нажмёт «Играть», вылетает из-за стола</span>${s.opts.stake ? `<span class="stakeline">Новая ставка ${money(s.opts.stake)} $${s.money ? ` · комиссия сервиса в этой партии ${money(s.money.rake)} $` : ''}</span>` : ''}`;
  }
  el.hidden = !html;
  el.innerHTML = html;
  clearInterval(ticker);
  if (!$('count')) return;
  const paint = () => { if ($('count')) $('count').textContent = Math.max(0, Math.ceil((readyAt - Date.now()) / 1000)); };
  paint();
  ticker = setInterval(paint, 250);
}

function render() {
  const s = state;
  if (catchMode && (!s.table.length || s.over || s.lobby)) catchMode = false;
  $('status').textContent = s.paused ? `⏸ Стол на паузе: ${s.paused}` : catchMode ? '🕵️ Нажмите на карту, сыгранную не по правилам' : peekPick ? 'Выберите, чьи карты подсмотреть' : statusText();
  renderAvatars();
  renderHint();
  renderPerks();

  const actions = [];
  const open = s.table.some((p) => !p.d);
  if (s.lobby) {
    if (s.cup) actions.push(button('Ждём соперника…', null, true));
    else {
      if (s.you === 0) actions.push(button('Начать', () => send({ type: 'start' }), s.players.length < 2));
      actions.push(button('Позвать друга', pickFriend));
    }
  } else if (s.over) {
    if (!s.players[s.you]?.gone && s.readyLeft) actions.push(s.ready[s.you] ? button('Ждём…', null, true) : button('Играть', () => send({ type: 'ready' })));
    if (s.fair?.seed) actions.push(button('🔒 Проверить раздачу', () => showFairCheck(s.fair, s)));
  } else if (isDefender()) {
    if (selected && canTransfer(selected)) actions.push(button('Перевести', () => send({ type: 'transfer', card: selected })));
    if (!s.taking && open) actions.push(button('Беру', () => send({ type: 'take' })));
  } else if (s.table.length && (s.taking || !open) && !s.passed.includes(s.you) && s.counts[s.you] > 0) {
    actions.push(button(s.taking ? 'Отдать' : 'Бито', () => send({ type: 'done' })));
  }
  if (s.opts?.cheat && !s.lobby && !s.over && s.table.length) actions.push(button(catchMode ? 'Отмена' : '🕵️ Поймать', () => { catchMode = !catchMode; render(); }));
  $('actions').replaceChildren(...actions);
  document.body.classList.toggle('catching', catchMode);
  draw();
}

// Внимание на своём ходу: за 10 секунд — «дзиньк», вибрация и стрелка к нужной кнопке (или к картам, если надо сходить),
// последние 5 секунд тихо тикают. То же в окне «Играть ещё?».
let nudgeKey = '';
let tickSec = -1;
setInterval(() => {
  const el = $('nudge');
  const hide = () => { el.hidden = true; };
  if (!state || state.lobby || screenEl.classList.contains('show') || chatOpen) return hide();
  let left;
  let key;
  if (state.over) {
    if (!state.readyLeft || state.ready?.[state.you] || state.players[state.you]?.gone) return hide();
    left = readyAt - Date.now();
    key = `ready:${state.round}`;
  } else {
    if (state.actor !== state.you || state.paused) return hide();
    left = deadlineAt - Date.now();
    key = `turn:${state.round}:${state.attacker}:${state.defender}:${state.table.length}:${state.table.filter((x) => x.d).length}:${state.taking}:${state.passed.length}`;
  }
  if (left > 10_000 || left <= 0) return hide();
  if (nudgeKey !== key) {
    nudgeKey = key;
    sound.play('ding');
    sound.buzz('warn');
  }
  const sec = Math.ceil(left / 1000);
  if (sec <= 5 && sec !== tickSec) { tickSec = sec; sound.play('tick'); }
  const btn = $('actions').querySelector('.action:not(:disabled)');
  let x;
  let y;
  if (btn) {
    const r = btn.getBoundingClientRect();
    x = r.left + r.width / 2;
    y = r.top - 6;
  } else {
    const S = sizes();
    x = S.W / 2;
    y = S.handY - 30;
  }
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
  el.classList.toggle('hand', !btn);
  el.querySelector('b').textContent = sec;
  el.hidden = false;
}, 250);

addEventListener('resize', () => state && !chatOpen && draw());
// Свернул игру — сервер знает, что звать его надо сообщением от бота.
const setAway = (on) => send({ type: 'away', on });
document.addEventListener('visibilitychange', () => setAway(document.hidden));
tg.onEvent?.('deactivated', () => setAway(true));
tg.onEvent?.('activated', () => setAway(false));
if (roomId) {
  showMessage('Подключение…');
  pingOk().then((ok) => {
    if (ok) return connect();
    roomId = null;
    showMenu();
  });
} else showMenu();
