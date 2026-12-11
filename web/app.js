const tg = window.Telegram.WebApp;
tg.ready();
tg.expand();

const $ = (id) => document.getElementById(id);
const SYMBOLS = { S: '♠', H: '♥', D: '♦', C: '♣' };
const label = (c) => (c[0] === 'T' ? '10' : c[0]) + SYMBOLS[c[1]];

const invited = tg.initDataUnsafe?.start_param;
const roomId = invited || crypto.randomUUID().replaceAll('-', '').slice(0, 12);
let socket;
let state;
let selected = null;

function send(msg) {
  if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(msg));
}

function connect() {
  if (!window.CONFIG.SERVER_URL) return void ($('status').textContent = 'Сервер не настроен');
  socket = new WebSocket(`${window.CONFIG.SERVER_URL.replace(/^http/, 'ws')}/room/${roomId}`);
  socket.onopen = () => send({ type: 'hello', initData: tg.initData });
  socket.onclose = () => {
    $('status').textContent = 'Переподключение…';
    setTimeout(connect, 2000);
  };
  socket.onmessage = (e) => {
    const msg = JSON.parse(e.data);
    if (msg.type === 'error') return void ($('status').textContent = msg.message);
    if (msg.type === 'waiting') return showWaiting();
    state = msg;
    selected = null;
    render();
  };
}

function button(text, onClick, className = 'action') {
  const b = document.createElement('button');
  b.className = className;
  b.textContent = text;
  b.onclick = onClick;
  return b;
}

function card(c, onClick) {
  const red = c[1] === 'H' || c[1] === 'D' ? ' red' : '';
  return button(label(c), onClick, `card${red}${c === selected ? ' selected' : ''}`);
}

function showWaiting() {
  $('status').textContent = 'Ждём соперника';
  $('actions').replaceChildren(button('Пригласить друга', () => {
    const link = `${window.CONFIG.APP_LINK}?startapp=${roomId}`;
    tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(link)}`);
  }));
}

function render() {
  const attacking = state.attacker === state.you;
  $('status').textContent = state.over
    ? state.loser === null ? 'Ничья' : state.loser === state.you ? 'Вы дурак' : 'Вы победили'
    : attacking ? (state.taking ? 'Соперник берёт — можно подкинуть' : 'Ваша атака') : state.taking ? 'Вы берёте' : 'Отбивайтесь';

  $('opponent').replaceChildren(...Array.from({ length: state.opponentCount }, () => button('', null, 'card back')));
  $('info').textContent = `${state.opponent} · козырь ${state.trumpCard ? label(state.trumpCard) : SYMBOLS[state.trump]} · в колоде ${state.deckCount}`;

  $('table').replaceChildren(...state.table.map((p) => {
    const div = document.createElement('div');
    div.className = 'pair';
    div.append(card(p.a, () => selected && send({ type: 'defend', card: selected, target: p.a })));
    if (p.d) div.append(card(p.d));
    return div;
  }));

  $('hand').replaceChildren(...state.hand.map((c) => card(c, () => {
    if (attacking) return send({ type: 'attack', card: c });
    selected = selected === c ? null : c;
    render();
  })));

  const actions = [];
  if (state.over) actions.push(button('Ещё раз', () => send({ type: 'rematch' })));
  else if (attacking && state.table.length && (state.taking || state.table.every((p) => p.d))) {
    actions.push(button(state.taking ? 'Отдать' : 'Бито', () => send({ type: 'done' })));
  } else if (!attacking && !state.taking && state.table.some((p) => !p.d)) {
    actions.push(button('Беру', () => send({ type: 'take' })));
  }
  $('actions').replaceChildren(...actions);
}

connect();
