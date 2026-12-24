// Общий чат вне столов. Соединение держим, пока игрок в меню (чтобы считать непрочитанные), и закрываем за столом.
// Подключается до app.js; функции вызываются позже, когда app.js уже загружен.

// Черновики сообщений: набранное не должно пропадать, когда экран перерисовывается или игрок уходит и возвращается.
const drafts = {};
function keepDraft(input, key) {
  input.value = drafts[key] || '';
  input.addEventListener('input', () => { drafts[key] = input.value; });
}
function clearDraft(input, key) {
  delete drafts[key];
  if (input) input.value = '';
}
// Сервер не принял сообщение: возвращаем текст в поле, если там ещё не набрали новое.
function restoreDraft(input, key, text) {
  if (!input || input.value) return;
  input.value = text;
  drafts[key] = text;
}
const hall = { ws: null, msgs: [], admin: false, online: 0, unread: 0, retry: null, want: false, err: '' };

function hallUrl() {
  return `${window.CONFIG.SERVER_URL.replace(/\/$/, '').replace(/^http/, 'ws')}/hall`;
}

function openHall() {
  if (!window.CONFIG.SERVER_URL || hall.ws) return;
  hall.want = true;
  const ws = new WebSocket(hallUrl());
  hall.ws = ws;
  ws.onopen = () => ws.send(JSON.stringify({ type: 'hello', initData: window.Telegram.WebApp.initData }));
  ws.onclose = () => {
    if (hall.ws !== ws) return;
    hall.ws = null;
    if (hall.want) hall.retry = setTimeout(openHall, 3000);
  };
  ws.onmessage = (e) => onHall(JSON.parse(e.data));
}

window.closeHall = () => {
  hall.want = false;
  clearTimeout(hall.retry);
  const ws = hall.ws;
  hall.ws = null;
  ws?.close();
};

const hallOpen = () => screenEl.dataset.tab === 'hall';

function onHall(msg) {
  if (msg.type === 'hist') {
    hall.msgs = msg.messages;
    if ('admin' in msg) hall.admin = msg.admin;
    hall.online = msg.online;
    hall.err = '';
    if (hallOpen()) paintHall(true);
  } else if (msg.type === 'msg') {
    hall.msgs.push(msg.m);
    if (hall.msgs.length > 100) hall.msgs.shift();
    if (hallOpen()) appendHall(msg.m);
    else if (!msg.m.mine) {
      hall.unread += 1;
      window.paintHallUnread();
    }
  } else if (msg.type === 'del') {
    hall.msgs = hall.msgs.filter((m) => m.id !== msg.id);
    document.querySelector(`#hallLog [data-id="${msg.id}"]`)?.remove();
  } else if (msg.type === 'online') {
    hall.online = msg.n;
    if ($('hallOnline')) $('hallOnline').textContent = onlineText();
  } else if (msg.type === 'toast') {
    hallNote(msg.text, false);
  } else if (msg.type === 'error') {
    if (msg.unsent) {
      drafts.hall ||= msg.unsent;
      restoreDraft($('hallIn'), 'hall', msg.unsent);
    }
    if (msg.needSub) {
      hall.blocked = true; // без подписки в фоне не переподключаемся
      window.closeHall();
      if (hallOpen()) showSubGate(msg.needSub, () => showHall());
      return;
    }
    hallNote(msg.message, true);
  }
}

window.paintHallUnread = () => {
  const b = document.getElementById('hallUnread');
  if (!b) return;
  b.hidden = !hall.unread || hallOpen();
  b.textContent = hall.unread > 9 ? '9+' : hall.unread;
};

const onlineText = () => `${hall.online} ${plural(hall.online, 'игрок', 'игрока', 'игроков')} онлайн`;
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : [2, 3, 4].includes(n % 10) && ![12, 13, 14].includes(n % 100) ? few : many);

function hallNote(text, bad) {
  const el = $('hallNote');
  if (!el) return;
  el.textContent = text;
  el.className = `hallnote ${bad ? 'bad' : ''}`;
  clearTimeout(hallNote.t);
  hallNote.t = setTimeout(() => { if ($('hallNote')) $('hallNote').textContent = ''; }, 3500);
}

const hhmm = (t) => new Date(t).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });

function hallRow(m) {
  const row = document.createElement('div');
  row.className = `hmsg${m.mine ? ' mine' : ''}${m.admin ? ' staff' : ''}`;
  row.dataset.id = m.id;
  row.innerHTML = `${m.mine ? '' : `<div class="hav">${photoOf(m)}</div>`}<div class="hb"><div class="hh"><b></b>${m.admin ? '<i class="tag">админ</i>' : ''}<time>${hhmm(m.t)}</time></div><p></p></div>`;
  row.querySelector('b').textContent = m.mine ? 'Вы' : m.name;
  row.querySelector('p').textContent = m.text;
  if (hall.admin && !m.mine) row.onclick = () => moderate(m);
  else if (!m.mine && !m.admin) row.onclick = () => reportMsg(m);
  return row;
}

function appendHall(m) {
  const log = $('hallLog');
  if (!log) return;
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 80;
  log.querySelector('.hempty')?.remove();
  log.append(hallRow(m));
  while (log.children.length > 100) log.firstChild.remove();
  if (near || m.mine) log.scrollTop = log.scrollHeight;
}

function paintHall(scroll) {
  const log = $('hallLog');
  if (!log) return;
  log.replaceChildren(...hall.msgs.map(hallRow));
  if (!hall.msgs.length) log.innerHTML = '<div class="hempty">Здесь пока тихо. Напишите первым!</div>';
  if (scroll) log.scrollTop = log.scrollHeight;
  if ($('hallOnline')) $('hallOnline').textContent = onlineText();
  if ($('hallClear')) $('hallClear').hidden = !hall.admin;
}

// Владельцу по нажатию на чужое сообщение: удалить или запретить автору писать.
function moderate(m) {
  const tgApp = window.Telegram.WebApp;
  const act = (id) => {
    if (!id || !hall.ws) return;
    if (id === 'del') hall.ws.send(JSON.stringify({ type: 'del', id: m.id }));
    else hall.ws.send(JSON.stringify({ type: 'mute', id: m.id, minutes: Number(id.slice(1)) }));
  };
  if (tgApp.showPopup) {
    tgApp.showPopup({ title: m.name, message: m.text.slice(0, 120), buttons: [{ id: 'del', type: 'destructive', text: 'Удалить' }, { id: 'm60', type: 'default', text: 'Тишина 1 час' }, { id: 'm1440', type: 'default', text: 'Тишина сутки' }] }, act);
  } else if (confirm(`Удалить сообщение «${m.text.slice(0, 60)}»?`)) act('del');
}

// Игроку по нажатию на чужое сообщение: пожаловаться.
function reportMsg(m) {
  const tgApp = window.Telegram.WebApp;
  const go = (reason) => reason && hall.ws?.send(JSON.stringify({ type: 'report', id: m.id, reason }));
  if (tgApp.showPopup) tgApp.showPopup({ title: 'Пожаловаться?', message: `${m.name}: ${m.text.slice(0, 100)}`, buttons: [{ id: 'abuse', type: 'destructive', text: 'Оскорбление' }, { id: 'spam', type: 'default', text: 'Спам' }, { type: 'cancel' }] }, go);
  else go(confirm('Пожаловаться на это сообщение?') ? 'abuse' : null);
}

function showHall() {
  clearInterval(findTimer);
  setScreen(`<div class="hallhead"><div><h2>Общий чат</h2><span class="muted" id="hallOnline">Подключаемся…</span></div><button class="mini" id="hallClear" hidden>Очистить</button></div>
    <div class="hallbox"><div class="hlog" id="hallLog"></div><div class="hallnote" id="hallNote"></div>
    <div class="say"><input id="hallIn" maxlength="300" placeholder="Сообщение всем…" enterkeyhint="send" autocomplete="off"><button type="button" id="hallSend" aria-label="Отправить">${ICON_SEND}</button></div>
    <p class="note center">Будьте вежливы. Ссылки и реклама запрещены.</p></div>`, 'hall');
  screenEl.dataset.view = 'hall';
  hall.unread = 0;
  window.paintHallUnread();
  const input = $('hallIn');
  keepDraft(input, 'hall');
  const sendIt = () => {
    const text = input.value.trim();
    if (!text) return;
    if (!hall.ws || hall.ws.readyState !== WebSocket.OPEN) return hallNote('Нет связи с чатом, пробуем переподключиться…', true);
    hall.ws.send(JSON.stringify({ type: 'say', text }));
    clearDraft(input, 'hall');
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); sendIt(); } });
  $('hallSend').addEventListener('pointerdown', (e) => { e.preventDefault(); sendIt(); });
  $('hallClear').onclick = () => {
    const go = (ok) => ok && hall.ws?.send(JSON.stringify({ type: 'clear' }));
    if (window.Telegram.WebApp.showConfirm) window.Telegram.WebApp.showConfirm('Очистить весь общий чат?', go);
    else go(confirm('Очистить весь общий чат?'));
  };
  paintHall(true);
  hall.blocked = false;
  if (!hall.ws) openHall();
}

// На главных экранах чат подключён в фоне, чтобы на вкладке был счётчик новых сообщений.
window.hallBackground = () => { if (!hall.blocked && !hall.ws) openHall(); };
