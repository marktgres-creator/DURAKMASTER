// Магазин, топ, достижения, набор эмоций, настройки, документы и принятие соглашений.
// Подключается до app.js; функции вызываются позже.
const SHOP_TABS = [['bg', 'Фоны'], ['felt', 'Стол'], ['back', 'Рубашки'], ['face', 'Карты'], ['frame', 'Рамки'], ['emo', 'Эмоции']];
let shopTab = 'felt';
let shopData = null;
const shopFlt = { cur: '', have: '', sort: '' };
// для общей сортировки 1 $ считаем за 2000 фишек, как в ценах наборов
const costOf = (x) => (shopFlt.cur === 'coins' || x.price == null ? x.coins ?? Infinity : x.price / 1e6 * 2000);
function shopFilter(list) {
  const out = list.filter((x) => (!shopFlt.cur || (shopFlt.cur === 'usd' ? x.price > 0 : x.coins > 0)) && (!shopFlt.have || !!x.owned === (shopFlt.have === 'yes')));
  return shopFlt.sort ? out.sort((a, b) => (shopFlt.sort === 'up' ? costOf(a) - costOf(b) : costOf(b) - costOf(a)) || 0) : out;
}
const shopFilterHTML = () => `<div class="shopflt">${[['cur', [['', 'Любая валюта'], ['usd', 'За $'], ['coins', 'За 🪙']]], ['have', [['', 'Все'], ['yes', 'Есть'], ['no', 'Нет']]], ['sort', [['', 'По порядку'], ['up', 'Дешевле'], ['down', 'Дороже']]]]
  .map(([k, o]) => `<select data-flt="${k}" aria-label="${k}">${o.map(([v, t]) => `<option value="${v}" ${shopFlt[k] === v ? 'selected' : ''}>${t}</option>`).join('')}</select>`).join('')}</div>`;
const priceText = (m) => `${money(m)} $`;
const STATUS_NAMES = ['Новичок', 'Бронза', 'Серебро', 'Золото', 'Платина', 'Бриллиант'];
const coinsText = (n) => `${n} 🪙`;

// Мини-превью предмета: те же CSS-классы, что применяются к игре.
function previewHTML(it) {
  if (it.kind === 'bg') return `<div class="pv pv-bg ${it.id}"></div>`;
  if (it.kind === 'felt') return `<div class="pv pv-felt ${it.id}"><div class="pvcard back ${EQUIP_DEFAULT.back}"></div><div class="pvcard face"><b>A</b><i>♠</i></div></div>`;
  if (it.kind === 'back') return `<div class="pv pv-felt ${wallet?.equip?.felt || EQUIP_DEFAULT.felt}"><div class="pvcard back big ${it.id}"><div class="face"></div></div></div>`;
  if (it.kind === 'face') return `<div class="pv pv-felt ${wallet?.equip?.felt || EQUIP_DEFAULT.felt} ${it.id}"><div class="card mini red sH"><div class="face"><div class="corner">Q<small>♥</small></div><span class="pip ace" style="left:50%;top:52%">♥</span></div></div><div class="card mini red sD"><div class="face"><div class="corner">10<small>♦</small></div><span class="pip ace" style="left:50%;top:52%">♦</span></div></div><div class="card mini sC"><div class="face"><div class="corner">K<small>♣</small></div><span class="pip ace" style="left:50%;top:52%">♣</span></div></div></div>`;
  if (it.kind === 'frame') return `<div class="pv pv-frame"><div class="bigpic ${it.id}">${photoOf({ name: myName(), photo: me.photo_url })}</div></div>`;
  return '';
}

async function showShop(tab = shopTab) {
  shopTab = tab;
  setScreen(`<div class="topbar"><div class="head"><h2>Магазин</h2></div><div class="tb-r"><button class="coinchip" id="shopCoins"><span data-coins>${coinsText(wallet?.coins ?? 0)}</span></button><button class="balchip" onclick="showWallet()"><i></i><span data-balance>${wallet ? `${money(wallet.balance)} $` : '— $'}</span></button></div></div>
    <div class="chips flt shoptabs">${SHOP_TABS.map(([k, t]) => `<button data-st="${k}" class="${k === tab ? 'on' : ''}">${t}</button>`).join('')}</div><div id="shopBody" class="stack"><div class="muted pad">Загрузка…</div></div><div class="err" id="shopErr"></div>`, 'shop');
  screenEl.querySelectorAll('[data-st]').forEach((b) => { b.onclick = () => { sound.play('tap'); showShop(b.dataset.st); }; });
  $('shopCoins').onclick = () => showCoins();
  try {
    shopData = await api('shop', {});
  } catch (e) {
    return void ($('shopErr').textContent = e.message);
  }
  if (screenEl.dataset.tab !== 'shop') return;
  shopData.coins ??= wallet?.coins ?? 0;
  if (wallet) wallet.coins = shopData.coins;
  screenEl.querySelectorAll('[data-coins]').forEach((x) => { x.textContent = coinsText(shopData.coins); });
  paintShop();
}

function paintShop() {
  const d = shopData;
  const box = $('shopBody');
  if (!box) return;
  if (shopTab === 'emo') {
    box.innerHTML = `<button class="big ghost" id="toEmoSet">Собрать свой набор эмоций</button>${shopFilterHTML()}${shopFilter(d.packs).map((p) => `<div class="panel pack ${p.fx ? 'fxpack' : ''}"><div class="ph3"><h3>${esc(p.title)}</h3>${p.owned ? `<i class="own">${p.price === 0 ? 'бесплатно' : 'куплено'}</i>` : p.vip ? `<i class="own">👑 за статус «${STATUS_NAMES[p.vip]}»</i>` : p.price == null ? `<i class="own">${p.have.length}/8 · выпадают за победы и достижения</i>` : ''}</div>
      <div class="emogrid">${p.emotes.map((e) => `<span class="${p.have.includes(e) ? '' : 'locked'}">${emoHTML(e)}</span>`).join('')}</div>
      ${!p.owned && (p.price != null || p.coins) ? `<div class="buyrow">${p.price != null ? `<button class="big buy" data-buy="pack:${p.id}">${priceText(p.price)}</button>` : ''}${p.coins ? `<button class="big buy coins" data-buy="pack:${p.id}" data-cur="coins">${coinsText(p.coins)}</button>` : ''}</div>` : ''}</div>`).join('')}`;
    $('toEmoSet').onclick = () => showEmoSet();
  } else {
    const items = shopFilter(d.items.filter((i) => i.kind === shopTab));
    const hero = { bg: ['🌌', 'Фоны'], felt: ['🟢', 'Столы'], frame: ['👑', 'Рамки'], back: ['🂠', 'Рубашки'], face: ['🃏', 'Карты'] }[shopTab];
    const all = d.items.filter((i) => i.kind === shopTab);
    box.innerHTML = `${hero ? `<div class="shophero"><i>${hero[0]}</i><span><b>${hero[1]}</b><small>Открыто ${all.filter((i) => i.owned).length} из ${all.length} · ✨ анимированные</small></span></div>` : ''}${shopFilterHTML()}<div class="shopgrid">${items.map((it) => {
      const on = d.equip[it.kind] === it.id;
      let act;
      if (on) act = '<button class="mini" disabled>Надето</button>';
      else if (it.owned) act = `<button class="mini add" data-eq="${it.id}">Надеть</button>`;
      else if (it.ach) act = `<span class="lock">🏆 ${esc(it.achTitle || 'достижение')}</span>`;
      else if (it.drop) act = '<span class="lock">🎁 выпадает за победы</span>';
      else if (it.vip) act = `<span class="lock">👑 статус «${STATUS_NAMES[it.vip]}»</span>`;
      else act = `<div class="buyrow">${it.price ? `<button class="mini add" data-buy="${it.id}">${priceText(it.price)}</button>` : ''}${it.coins ? `<button class="mini add coins" data-buy="${it.id}" data-cur="coins">${coinsText(it.coins)}</button>` : ''}</div>`;
      return `<div class="sitem ${on ? 'on' : ''}">${previewHTML(it)}<b>${esc(it.title)}${it.fx ? ' ✨' : ''}</b>${act}</div>`;
    }).join('')}</div><p class="note center">Покупки остаются навсегда. ✨ — с анимацией. 🪙 Фишки дают за партии, ежедневный бонус и достижения.</p>`;
  }
  box.querySelectorAll('[data-flt]').forEach((s) => { s.onchange = () => { shopFlt[s.dataset.flt] = s.value; paintShop(); }; });
  box.querySelectorAll('[data-eq]').forEach((b) => {
    b.onclick = async () => {
      try {
        const r = await api('equip', { kind: shopTab, item: b.dataset.eq });
        shopData.equip = r.equip;
        if (wallet) wallet.equip = r.equip;
        applyEquip(r.equip);
        sound.play('tap');
        paintShop();
      } catch (e) { $('shopErr').textContent = e.message; }
    };
  });
  box.querySelectorAll('[data-buy]').forEach((b) => {
    b.onclick = () => {
      const id = b.dataset.buy;
      const cur = b.dataset.cur === 'coins' ? 'coins' : 'usd';
      const it = id.startsWith('pack:') ? d.packs.find((p) => `pack:${p.id}` === id) : d.items.find((i) => i.id === id);
      const go = async (ok) => {
        if (!ok) return;
        try {
          const r = await api('buy', { item: id, currency: cur });
          sound.play('coin');
          sound.buzz('medium');
          await loadWallet();
          if (r.achievements?.length) r.achievements.forEach((a) => showReward({ ach: [a] }));
          shopData = await api('shop', {});
          paintShop();
        } catch (e) {
          sound.play('error');
          if (e.code === 'terms') return showTermsGate(() => showShop());
          $('shopErr').textContent = e.message;
        }
      };
      const text = cur === 'coins' ? `Купить «${it.title}» за ${coinsText(it.coins)}?` : `Купить «${it.title}» за ${priceText(it.price)}? Сумма спишется с баланса.`;
      if (tg.showConfirm) tg.showConfirm(text, go);
      else go(confirm(text));
    };
  });
}

// ---------- набор эмоций ----------
async function showEmoSet() {
  setScreen(`<div class="ahead"><button class="aback" id="eBack">‹</button><h2>Мой набор эмоций</h2><span></span></div><div id="emoBody"><div class="muted pad">Загрузка…</div></div>`);
  $('eBack').onclick = () => showProfile();
  let d;
  try { d = await api('shop', {}); } catch (e) { return void ($('emoBody').innerHTML = `<div class="err">${esc(e.message)}</div>`); }
  let pick = [...d.emoset];
  const paint = () => {
    $('emoBody').innerHTML = `<div class="panel"><h3>Набор за столом · ${pick.length} из 8</h3><div class="emogrid set">${Array.from({ length: 8 }, (_, i) => `<span data-rm="${i}">${pick[i] ? emoHTML(pick[i]) : '<i class="slot"></i>'}</span>`).join('')}</div>
      <p class="note">Нажмите на эмоцию в наборе, чтобы убрать её, и на доступную ниже — чтобы добавить. Этот набор открывается по нажатию на свою аватарку за столом.</p></div>
      ${d.packs.filter((p) => p.have.length).map((p) => `<div class="panel"><h3>${esc(p.title)}</h3><div class="emogrid">${p.have.map((e) => `<span data-add="${e}" class="${pick.includes(e) ? 'chosen' : ''}">${emoHTML(e)}</span>`).join('')}</div></div>`).join('')}
      <button class="big" id="emoSave">Сохранить набор</button><button class="big ghost" id="emoShop">Больше эмоций в магазине</button><div class="err" id="emoErr"></div>`;
    $('emoBody').querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { pick.splice(Number(b.dataset.rm), 1); sound.play('tap'); paint(); }; });
    $('emoBody').querySelectorAll('[data-add]').forEach((b) => {
      b.onclick = () => {
        const e = b.dataset.add;
        if (pick.includes(e)) pick = pick.filter((x) => x !== e);
        else if (pick.length < 8) pick.push(e);
        else return void ($('emoErr').textContent = 'В наборе максимум 8 эмоций');
        sound.play('react');
        paint();
      };
    });
    $('emoSave').onclick = async () => {
      try {
        const r = await api('emoset', { list: pick });
        if (wallet) wallet.emoset = r.emoset;
        paintReactPanel();
        showProfile();
      } catch (e) { $('emoErr').textContent = e.message; }
    };
    $('emoShop').onclick = () => showShop('emo');
  };
  paint();
}

// ---------- достижения ----------
async function showAchievements() {
  setScreen(`<div class="ahead"><button class="aback" id="aBackA">‹</button><h2>Достижения</h2><span></span></div><div id="achBody"><div class="muted pad">Загрузка…</div></div>`);
  $('aBackA').onclick = () => showProfile();
  let d;
  try { d = await api('achievements', {}); } catch (e) { return void ($('achBody').innerHTML = `<div class="err">${esc(e.message)}</div>`); }
  const paint = () => {
    const done = d.items.filter((a) => a.done).length;
    $('achBody').innerHTML = `<div class="panel center"><div class="bignum">${done} / ${d.items.length}</div><div class="muted">получено. Закреплённое достижение видно на вашей аватарке за столом и в профиле.</div></div>
      <div class="achlist">${[...d.items].sort((a, b) => Number(b.done) - Number(a.done)).map((a) => `<div class="ach ${a.done ? 'done' : ''} ${d.pin === a.id ? 'pinned' : ''}"><i>${a.icon}</i><div><b>${esc(a.title)}</b><span>${esc(a.desc)}</span>
        ${a.done ? '' : `<div class="bar"><u style="width:${Math.round((a.value / a.goal) * 100)}%"></u></div><em>${a.value} / ${a.goal}</em>`}${a.reward ? `<em class="rw">🎁 ${esc(rewardTitle(a.reward))}</em>` : ''}</div>
        ${a.done ? `<button class="mini ${d.pin === a.id ? 'add' : ''}" data-pin="${d.pin === a.id ? '' : a.id}">${d.pin === a.id ? '📌 Закреплено' : 'Закрепить'}</button>` : ''}</div>`).join('')}</div>`;
    $('achBody').querySelectorAll('[data-pin]').forEach((b) => {
      b.onclick = async () => {
        try {
          const r = await api('pin', { id: b.dataset.pin });
          d.pin = r.pin;
          if (wallet) wallet.pin = r.pin;
          sound.play('tap');
          paint();
        } catch (e) { alert(e.message); }
      };
    });
  };
  paint();
}

// ---------- топ ----------
const TOP_KINDS = [['won', 'Выигрыши'], ['turnover', 'Оборот'], ['wins', 'Победы'], ['balance', 'Баланс']];
const TOP_PERIODS = [['day', 'Сутки'], ['week', 'Неделя'], ['month', 'Месяц'], ['all', 'Всё время']];
let topKind = 'won';
let topPeriod = 'week';
async function showTop(kind = topKind, period = topPeriod) {
  topKind = kind;
  topPeriod = period;
  setScreen(`<div class="head"><h2>Топ игроков</h2></div><div class="tabs">${TOP_KINDS.map(([k, t]) => `<button data-tk="${k}" class="${k === kind ? 'on' : ''}">${t}</button>`).join('')}</div>
    ${kind === 'balance' ? '' : `<div class="chips flt center">${TOP_PERIODS.map(([k, t]) => `<button data-tp="${k}" class="${k === period ? 'on' : ''}">${t}</button>`).join('')}</div>`}
    <div class="panel toplist" id="topBody"><div class="muted pad">Загрузка…</div></div><p class="note center">Не хотите в топе? Профиль → Настройки → «Скрывать меня из топа».</p>`, 'top');
  screenEl.querySelectorAll('[data-tk]').forEach((b) => { b.onclick = () => { sound.play('tap'); showTop(b.dataset.tk, topPeriod); }; });
  screenEl.querySelectorAll('[data-tp]').forEach((b) => { b.onclick = () => { sound.play('tap'); showTop(topKind, b.dataset.tp); }; });
  let d;
  try { d = await api('top', { kind, period }); } catch (e) { return void ($('topBody').innerHTML = `<div class="err">${esc(e.message)}</div>`); }
  if (screenEl.dataset.tab !== 'top') return;
  const medal = (n) => (n === 1 ? '🥇' : n === 2 ? '🥈' : n === 3 ? '🥉' : n);
  $('topBody').innerHTML = d.rows.length ? `${d.me ? `<div class="myrank">Ваше место: <b>${d.me}</b></div>` : ''}${d.rows.map((r) => `<div class="trow ${r.me ? 'me' : ''} ${r.rank <= 3 ? 'podium' : ''}"><span class="rk">${medal(r.rank)}</span><div class="tav ${r.frame || ''}">${photoOf(r)}</div><b>${esc(r.name)} ${pinHTML(r.pin, 'pin mini')}</b><em>${d.money ? `${money(r.v)} $` : r.v}</em></div>`).join('')}`
    : '<div class="muted pad center">Пока пусто — сыграйте первыми!</div>';
}

// ---------- настройки ----------
const ANIM_KEY = 'dm_anim_v1';
let animOn = true;
try { animOn = localStorage.getItem(ANIM_KEY) !== 'off'; } catch { /* без сохранения */ }
document.body.classList.toggle('noanim', !animOn);
function setAnim(on) {
  animOn = on;
  document.body.classList.toggle('noanim', !on);
  try { localStorage.setItem(ANIM_KEY, on ? 'on' : 'off'); } catch { /* пусть так */ }
}

function showPrefs() {
  const p = sound.prefs;
  setScreen(`<div class="ahead"><button class="aback" id="sBack">‹</button><h2>Настройки</h2><span></span></div>
    <div class="panel"><h3>Звук</h3><label class="sw"><input type="checkbox" id="pSfx" ${p.sfx ? 'checked' : ''}><span>Звуки игры</span></label><input type="range" class="range" id="pVol" min="0" max="1" step="0.05" value="${p.vol}">
      <label class="sw"><input type="checkbox" id="pMus" ${p.music ? 'checked' : ''}><span>Фоновая музыка</span></label><input type="range" class="range" id="pMVol" min="0" max="1" step="0.05" value="${p.musicVol}">
      <label class="sw"><input type="checkbox" id="pVib" ${p.vibro ? 'checked' : ''}><span>Вибрация</span></label><button class="mini" id="pTest">Проверить звук</button></div>
    <div class="panel"><h3>Графика</h3><label class="sw"><input type="checkbox" id="pAnim" ${animOn ? 'checked' : ''}><span>Анимации</span></label><p class="note">Выключите, если игра тормозит или быстро садится батарея.</p></div>
    <div class="panel"><h3>Язык · Language</h3><div class="seg" id="pLang"><button data-v="ru" class="${LANG === 'ru' ? 'on' : ''}">Русский</button><button data-v="en" class="${LANG === 'en' ? 'on' : ''}">English</button></div></div>
    <div class="panel"><h3>Приватность</h3><label class="sw"><input type="checkbox" id="pHide" ${wallet?.topHide ? 'checked' : ''}><span>Скрывать меня из топа игроков</span></label></div>
    <div class="panel menu"><h3>Документы</h3>${LEGAL.map(([k, t]) => `<button class="row" data-doc="${k}"><span>${t}</span>${ICON.chevron}</button>`).join('')}</div>
    <div class="panel menu" ${wallet?.cfg?.features?.bots === false ? 'hidden' : ''}><button class="row" id="pTrain"><span>Тренировка с ботом<em>без денег и статистики</em></span>${ICON.chevron}</button></div>
    <p class="note center">Durak Master · настройки звука и графики хранятся на этом устройстве</p>`);
  $('pTrain').onclick = () => showTraining();
  $('pAnim').onchange = () => setAnim($('pAnim').checked);
  screenEl.querySelectorAll('#pLang button').forEach((b) => { b.onclick = () => { setLang(b.dataset.v); showPrefs(); }; });
  $('sBack').onclick = () => showProfile();
  $('pSfx').onchange = () => sound.set({ sfx: $('pSfx').checked });
  $('pVol').oninput = () => sound.set({ vol: Number($('pVol').value) });
  $('pMus').onchange = () => sound.set({ music: $('pMus').checked });
  $('pMVol').oninput = () => sound.set({ musicVol: Number($('pMVol').value) });
  $('pVib').onchange = () => { sound.set({ vibro: $('pVib').checked }); sound.buzz('medium'); };
  $('pTest').onclick = () => { sound.play('shuffle'); setTimeout(() => sound.play('ding'), 800); };
  $('pHide').onchange = async () => { try { const r = await api('tophide', { hide: $('pHide').checked }); if (wallet) wallet.topHide = r.topHide; } catch (e) { alert(e.message); } };
  screenEl.querySelectorAll('[data-doc]').forEach((b) => { b.onclick = () => showDoc(b.dataset.doc, showPrefs); });
}

// ---------- документы и соглашения ----------
const LEGAL = [['terms', 'Пользовательское соглашение'], ['license', 'Лицензионное соглашение'], ['privacy', 'Политика конфиденциальности'], ['rules', 'Правила игры и платных столов']];
async function showDoc(name, back) {
  setScreen(`<div class="ahead"><button class="aback" id="dBack">‹</button><h2>Документ</h2><span></span></div><div class="panel doc" id="docBody"><div class="muted pad">Загрузка…</div></div>`);
  $('dBack').onclick = back;
  try {
    const html = await (await fetch(`legal/${LANG === 'en' ? 'en/' : ''}${name}.html`, { cache: 'no-cache' })).text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script, style, link').forEach((x) => x.remove());
    $('docBody').innerHTML = doc.querySelector('main')?.innerHTML || doc.body.innerHTML;
  } catch {
    $('docBody').innerHTML = '<div class="err">Не удалось открыть документ</div>';
  }
}

// Перед игрой игрок принимает соглашения (в них — подтверждение возраста). Повторно — когда меняется их версия.
function showTermsGate(next) {
  setScreen(`<div class="hero">${LOGO}</div><div class="head"><h2>Добро пожаловать!</h2><p class="muted">Прежде чем начать, ознакомьтесь с документами.</p></div>
    <div class="panel menu">${LEGAL.map(([k, t]) => `<button class="row" data-doc="${k}"><span>${t}</span>${ICON.chevron}</button>`).join('')}</div>
    <label class="sw consent"><input type="checkbox" id="tOk"><span>Мне исполнилось 18 лет, я прочитал(а) документы выше и принимаю их условия</span></label>
    <button class="big" id="tGo" disabled>Принимаю</button><div class="err"></div>`);
  screenEl.querySelectorAll('[data-doc]').forEach((b) => { b.onclick = () => showDoc(b.dataset.doc, () => showTermsGate(next)); });
  $('tOk').onchange = () => { $('tGo').disabled = !$('tOk').checked; };
  $('tGo').onclick = async () => {
    try {
      await api('terms', {});
      if (wallet) wallet.terms = true;
      sound.play('reward');
      next();
    } catch (e) {
      document.querySelector('#screen .err').textContent = e.message;
    }
  };
}

// ---------- награды: достижение или редкая эмоция ----------
function showReward(r) {
  if (r.coins && wallet) wallet.coins = (wallet.coins || 0) + r.coins;
  const lines = [...(r.ach || []).map((a) => `<div class="rw"><i>${a.icon}</i><div><b>Достижение: ${esc(a.title)}</b>${a.reward ? `<span>Награда: ${esc(rewardTitle(a.reward))}</span>` : ''}</div></div>`),
    ...(r.drop ? [`<div class="rw rare"><i>${r.drop.startsWith('emo:') ? emoHTML(r.drop.slice(4)) : '🌈'}</i><div><b>Редкая находка!</b><span>${esc(rewardTitle(r.drop))} — теперь ваша</span></div></div>`] : [])];
  if (!lines.length) return;
  sound.play('reward');
  sound.buzz('medium');
  const el = document.createElement('div');
  el.className = 'rewardpop';
  el.innerHTML = lines.join('');
  el.onclick = () => el.remove();
  document.body.append(el);
  setTimeout(() => el.classList.add('out'), 4200);
  setTimeout(() => el.remove(), 4700);
  if (r.drop?.startsWith('emo:')) loadWallet();
}
window.showReward = showReward;
