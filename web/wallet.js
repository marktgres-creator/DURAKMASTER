// Кошелёк: баланс, пополнение, вывод, история. Все запросы подписаны данными Telegram (initData).
// Подключается до app.js; здесь только функции, которые вызываются позже, когда app.js уже загружен.
const money = (m) => (Math.round(m / 10000) / 100).toFixed(2);
const toMicros = (x) => Math.round(Number(String(x).replace(',', '.')) * 1e6);
const feeOf = (amount, c) => Math.ceil(((amount * c.feePct) / 100 + c.feeFixed) / 10000 - 1e-9) * 10000; // как на сервере: вверх до цента
const PROVIDER_NAMES = { cryptobot: 'CryptoBot', xrocket: 'xRocket' };
let wallet = null; // последний ответ /api/me

async function api(path, body) {
  const res = await fetch(`${window.CONFIG.SERVER_URL.replace(/\/$/, '')}/api/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'x-init-data': window.Telegram.WebApp.initData, 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({ error: 'Нет связи с сервером' }));
  if (!res.ok || json.error) throw new Error(json.error || 'Ошибка запроса');
  return json;
}

function paintBalance() {
  document.querySelectorAll('[data-balance]').forEach((el) => { el.textContent = wallet ? `${money(wallet.balance)} $` : '— $'; });
}

async function loadWallet() {
  try {
    wallet = await api('me');
  } catch {
    wallet = null;
  }
  paintBalance();
  return wallet;
}

function openPay(url) {
  const tg = window.Telegram.WebApp;
  if (/^https:\/\/t\.me\//.test(url)) tg.openTelegramLink(url);
  else tg.openLink(url);
}

// Платные столы только для совершеннолетних: подтверждение возраста запоминается на сервере.
function showAgeGate(next) {
  setScreen(`<div class="head"><h2>Платные столы</h2><p class="muted">Игра на деньги доступна только с 18 лет и там, где это разрешено законом.</p></div>
    <div class="panel"><p class="note">Нажимая кнопку, вы подтверждаете, что вам исполнилось 18 лет и что участие в играх на деньги разрешено в вашей стране.</p></div>
    <button class="big" id="ageYes">Мне есть 18 лет</button><button class="big ghost" id="ageNo">Назад</button><div class="err"></div>`);
  $('ageNo').onclick = showMenu;
  $('ageYes').onclick = async () => {
    try {
      await api('adult', {});
      await loadWallet();
      next();
    } catch (e) {
      document.querySelector('#screen .err').textContent = e.message;
    }
  };
}

const KIND = { deposit: 'Пополнение', withdraw: 'Вывод', withdraw_refund: 'Возврат вывода', hold: 'Ставка', release: 'Возврат ставки', prize: 'Выигрыш', boost: 'Буст', boost_refund: 'Возврат буста', admin_debit: 'Списание администрацией', admin_credit: 'Начисление от администрации' };
const STATUS = { pending: 'ждём оплату', paid: 'зачислено', expired: 'истёк', processing: 'в обработке', review: 'на проверке', done: 'выплачено', failed: 'отказ, деньги возвращены', rejected: 'отклонено, деньги возвращены' };
const when = (ts) => new Date(ts).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

async function showWallet(notice = '') {
  setScreen(`<div class="head"><h2>Кошелёк</h2></div><div class="panel center balcard"><div class="muted">Баланс</div><div class="bignum" data-balance>…</div><div class="muted" id="wHeld"></div><div class="muted small">USDT · CryptoBot и xRocket</div></div>
    <div class="row2"><button class="big" id="wDep">Пополнить</button><button class="big ghost" id="wOut">Вывести</button></div>
    <div class="note ok" id="wNote">${esc(notice)}</div><div id="wBody"></div><div class="err"></div>`, 'wallet');
  $('wDep').onclick = () => (wallet?.adult || true) && showDeposit();
  $('wOut').onclick = showWithdraw;
  if (!(await loadWallet())) return void (document.querySelector('#screen .err').textContent = 'Кошелёк недоступен. Попробуйте позже.');
  $('wHeld').textContent = wallet.held ? `в ставках: ${money(wallet.held)} $` : '';
  let hist = { tx: [], deposits: [], withdrawals: [] };
  try { hist = await api('history'); } catch { /* без истории */ }
  const rows = [
    ...wallet.pending.map((d) => `<div class="li"><div><b>Ждём оплату ${money(d.amount)} $</b><span>${PROVIDER_NAMES[d.provider]} · ${when(d.ts)}</span></div><button class="mini add" data-check="${esc(d.id)}">Проверить</button></div>`),
    ...hist.withdrawals.filter((w) => ['processing', 'review'].includes(w.status)).map((w) => `<div class="li"><div><b>Вывод ${money(w.amount)} $</b><span>${STATUS[w.status]}${w.note ? ` · ${esc(w.note)}` : ''}</span></div></div>`),
  ].join('');
  const tx = hist.tx.map((t) => `<div class="li"><div><b>${KIND[t.kind] || t.kind}</b><span>${when(t.ts)}</span></div><em class="${t.amount >= 0 ? 'plus' : 'minus'}">${t.amount >= 0 ? '+' : '−'}${money(Math.abs(t.amount))} $</em></div>`).join('');
  $('wBody').innerHTML = `${rows ? `<div class="panel"><h3>В ожидании</h3>${rows}</div>` : ''}<div class="panel"><h3>История</h3>${tx || '<div class="muted pad">Пока пусто</div>'}</div>`;
  document.querySelectorAll('[data-check]').forEach((b) => { b.onclick = () => checkDeposit(b.dataset.check, true); });
}

// Оба способа показываем всегда: недоступный (не подключён или выключен владельцем) виден, но неактивен.
function providerSeg(selected) {
  const on = Object.entries(wallet.cfg.providers).filter(([, v]) => v).map(([k]) => k);
  if (!on.length) return '<div class="muted pad">Способы оплаты пока недоступны</div>';
  return `<div class="seg" id="provSeg">${Object.keys(PROVIDER_NAMES).map((k) => `<button data-v="${k}" class="${(selected || on[0]) === k ? 'on' : ''}" ${wallet.cfg.providers[k] ? '' : 'disabled'}>${PROVIDER_NAMES[k]}${wallet.cfg.providers[k] ? '' : ' · недоступен'}</button>`).join('')}</div>`;
}

function amountForm({ title, cfgKey, presets, hint, button, onSubmit, minKey = 'min' }) {
  const c = wallet.cfg[cfgKey];
  let provider = Object.entries(wallet.cfg.providers).find(([, v]) => v)?.[0];
  setScreen(`<div class="head"><h2>${title}</h2></div><div class="panel"><h3>Способ</h3>${providerSeg(provider)}
    <h3>Сумма, $</h3><input class="field" id="amt" inputmode="decimal" autocomplete="off" placeholder="от ${money(c[minKey])}">
    <div class="chips pick">${presets.map((p) => `<button data-p="${p}">${p}</button>`).join('')}</div><div class="calc" id="calc"></div></div>
    <p class="note">${hint}</p><button class="big" id="go" disabled>${button}</button><button class="big ghost" id="back">Назад</button><div class="err"></div>`);
  const calc = () => {
    const a = toMicros($('amt').value);
    const ok = a >= c[minKey] && (!c.max || a <= c.max);
    const f = ok ? feeOf(a, c) : 0;
    $('go').disabled = !ok;
    $('calc').innerHTML = ok ? onCalc(a, f) : '';
  };
  const onCalc = (a, f) => (cfgKey === 'deposit'
    ? `<div><span>К оплате</span><b>${money(a)} $</b></div><div><span>Комиссия сервиса</span><b>${money(f)} $</b></div><div class="sum"><span>Придёт на баланс</span><b>${money(a - f)} $</b></div>`
    : `<div><span>Вы получите</span><b>${money(a)} $</b></div><div><span>Комиссия сервиса</span><b>${money(f)} $</b></div><div class="sum"><span>Спишется с баланса</span><b>${money(a + f)} $</b></div>`);
  $('amt').oninput = calc;
  document.querySelectorAll('[data-p]').forEach((b) => { b.onclick = () => { $('amt').value = b.dataset.p; calc(); }; });
  document.querySelectorAll('#provSeg button').forEach((b) => { b.onclick = () => { provider = b.dataset.v; document.querySelectorAll('#provSeg button').forEach((x) => x.classList.toggle('on', x === b)); }; });
  $('back').onclick = () => showWallet();
  $('go').onclick = async () => {
    $('go').disabled = true;
    try {
      await onSubmit(provider, toMicros($('amt').value));
    } catch (e) {
      document.querySelector('#screen .err').textContent = e.message;
      calc();
    }
  };
}

async function showDeposit() {
  if (!wallet && !(await loadWallet())) return showWallet();
  amountForm({
    title: 'Пополнить', cfgKey: 'deposit', presets: [5, 10, 25, 50], button: 'Перейти к оплате',
    hint: 'Оплата проходит в выбранном кошельке в USDT. Сервис удерживает указанную комиссию; зачисление происходит автоматически после подтверждения платежа кошельком.',
    onSubmit: async (provider, amount) => {
      const d = await api('deposit', { provider, amount: amount / 1e6 });
      try { openPay(d.url); } catch { /* ссылку можно открыть кнопкой на следующем экране */ }
      waitDeposit(d);
    },
  });
}

function waitDeposit(d) {
  setScreen(`<div class="head"><h2>Ждём оплату</h2><p class="muted">Оплатите счёт в кошельке. Баланс пополнится автоматически, обычно за несколько секунд.</p></div>
    <div class="panel center"><div class="bignum">${money(d.amount)} $</div><div class="muted">на баланс придёт ${money(d.credit)} $</div></div>
    <button class="big" id="again">Открыть счёт ещё раз</button><button class="big ghost" id="later">Вернуться в кошелёк</button>`);
  $('again').onclick = () => openPay(d.url);
  $('later').onclick = () => { clearInterval(window.depTimer); showWallet(); };
  clearInterval(window.depTimer);
  let tries = 0;
  window.depTimer = setInterval(async () => {
    if (++tries > 120 || !$('later')) return clearInterval(window.depTimer);
    if (await checkDeposit(d.id, false)) clearInterval(window.depTimer);
  }, 4000);
}

// Опрашиваем сервер: он сам спросит у кошелька, оплачен ли счёт.
async function checkDeposit(id, manual) {
  try {
    const r = await api('deposit/check', { id });
    if (r.status === 'paid') {
      await loadWallet();
      showWallet('Баланс пополнен');
      return true;
    }
    if (r.status === 'expired') {
      showWallet('Счёт истёк, создайте новый');
      return true;
    }
    if (manual) document.querySelector('#screen .err').textContent = 'Оплата пока не видна. Если вы оплатили, подождите минуту и проверьте снова.';
  } catch (e) {
    if (manual) document.querySelector('#screen .err').textContent = e.message;
  }
  return false;
}

async function showWithdraw() {
  if (!wallet && !(await loadWallet())) return showWallet();
  amountForm({
    title: 'Вывести', cfgKey: 'withdraw', presets: [5, 10, 25, 50], button: 'Вывести',
    hint: 'Выплата идёт на ваш аккаунт в выбранном кошельке. Заранее откройте его бота (@CryptoBot или @xRocket) и нажмите Start, иначе перевод не дойдёт. Крупные выводы проверяются вручную.',
    onSubmit: async (provider, amount) => {
      const w = await api('withdraw', { provider, amount: amount / 1e6 });
      await loadWallet();
      const text = { done: 'Выплачено на ваш кошелёк', review: 'Заявка принята: крупные выводы проверяются владельцем', processing: w.note || 'Вывод в обработке', failed: 'Кошелёк отклонил перевод, деньги вернулись на баланс' }[w.status] || '';
      showWallet(text);
    },
  });
}
