// Друзья, рефералка, фишки и ежедневный бонус, статусы, турниры, повторы партий, обращения в поддержку, тренировка с ботом.
// Подключается до app.js; функции вызываются позже.
const back = (id, fn) => { if ($(id)) $(id).onclick = () => { sound.play('tap'); fn(); }; };
const headBack = (title, id = 'mBack') => `<div class="ahead"><button class="aback" id="${id}" aria-label="Назад">‹</button><h2>${title}</h2><span></span></div>`;
const errBox = (e) => `<div class="err">${esc(e.message || e)}</div>`;
const agoText = (ts) => { const m = Math.max(0, Math.round((Date.now() - ts) / 60000)); return m < 1 ? 'только что' : m < 60 ? `${m} мин назад` : m < 1440 ? `${Math.round(m / 60)} ч назад` : `${Math.round(m / 1440)} дн назад`; };
const inText = (ts) => { const m = Math.max(0, Math.round((ts - Date.now()) / 60000)); return m < 60 ? `через ${m} мин` : m < 1440 ? `через ${Math.floor(m / 60)} ч ${m % 60} мин` : new Date(ts).toLocaleString('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }); };
const share = (url, text) => tg.openTelegramLink(`https://t.me/share/url?url=${encodeURIComponent(url)}&text=${encodeURIComponent(text)}`);
const copy = async (text) => { try { await navigator.clipboard.writeText(text); flashNote('Скопировано'); } catch { prompt('Скопируйте:', text); } };
function flashNote(text) {
  const el = document.createElement('div');
  el.className = 'toastnote';
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.remove(), 1800);
}
const refLink = (code) => (wallet?.bot ? `https://t.me/${wallet.bot}?start=ref_${code}` : `${window.CONFIG.APP_LINK}?startapp=ref_${code}`);

// ---------- фишки и ежедневный бонус ----------
async function showCoins(from = showProfile) {
  setScreen(`${headBack('Фишки')}<div id="cBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  await loadWallet();
  const paint = () => {
    const d = wallet?.daily || { claimed: true, streak: 0, next: 0, table: [] };
    const st = wallet?.status || { id: 0, title: 'Новичок', coinsX: 1 };
    $('cBody').innerHTML = `<div class="panel center coinhero"><div class="coinbig">🪙</div><div class="bignum">${wallet?.coins ?? 0}</div><div class="muted">фишки — только на косметику в магазине, не выводятся</div></div>
      <div class="panel"><h3>Ежедневный бонус</h3><div class="daily">${d.table.map((v, i) => `<div class="${i < d.streak ? 'got' : ''} ${i === Math.min(d.streak, d.table.length - 1) && !d.claimed ? 'now' : ''}"><span>День ${i + 1}</span><b>${Math.round(v * st.coinsX)}</b></div>`).join('')}</div>
        ${d.claimed ? `<p class="note center">Сегодня получено · серия ${d.streak} дн. Возвращайтесь завтра — пропуск сбросит серию.</p>` : `<button class="big" id="dClaim">Забрать ${d.next} 🪙</button>`}</div>
      <div class="panel"><h3>Как получить фишки</h3><div class="kv"><span>Партия</span><b>3 🪙 (на ставку — 5)</b><span>Победа</span><b>+5 🪙</b><span>Достижение</span><b>50 🪙</b><span>Друг по ссылке сыграл первую партию</span><b>100 🪙 вам и ему</b><span>За партии в сутки</span><b>до 150 🪙</b></div>
        <p class="note">Статус «${esc(st.title)}» умножает фишки ×${st.coinsX}.</p></div>
      <button class="big ghost" id="cShop">Потратить в магазине</button><button class="big ghost" id="cStatus">Мой статус</button><div class="err" id="cErr"></div>`;
    if ($('dClaim')) $('dClaim').onclick = async () => {
      try {
        const r = await api('daily', {});
        sound.play('coin');
        sound.buzz('medium');
        wallet.coins = r.coins;
        wallet.daily = { ...wallet.daily, claimed: true, streak: r.streak };
        flashNote(`+${r.got} 🪙`);
        paint();
      } catch (e) { $('cErr').textContent = e.message; }
    };
    $('cShop').onclick = () => showShop('felt');
    $('cStatus').onclick = () => showStatus(() => showCoins(from));
  };
  paint();
}

// ---------- статусы ----------
const STATUS_PERKS = ['—', 'рамка «VIP»', 'рубашка «VIP-золото»', 'пак эмоций VIP и сукно «Бархат VIP»', 'фон «Люкс»', 'рамка «Бриллиант»'];
const STATUS_ICON = ['🙂', '🥉', '🥈', '🥇', '💠', '💎'];
async function showStatus(from = showProfile) {
  setScreen(`${headBack('Статус')}<div id="vBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  let d;
  try { d = await api('status', {}); } catch (e) { return void ($('vBody').innerHTML = errBox(e)); }
  const next = d.next;
  const pct = next ? Math.min(100, Math.round((d.turnover30 / (d.turnover30 + next.need)) * 100)) : 100;
  $('vBody').innerHTML = `<div class="panel center"><div class="statusbig">${STATUS_ICON[d.id]}</div><h2>${esc(d.title)}</h2><div class="muted">оборот ставок за 30 дней: ${money(d.turnover30)} $</div>
      ${next ? `<div class="bar wide"><u style="width:${pct}%"></u></div><div class="muted">до «${esc(next.title)}» — ещё ${money(next.need)} $</div>` : '<div class="muted">Высший статус!</div>'}</div>
    <div class="panel"><h3>Все статусы</h3>${d.list.map((s) => `<div class="li ${s.id === d.id ? 'mine' : ''}"><div><b>${STATUS_ICON[s.id]} ${esc(s.title)}</b><span>от ${money(s.from)} $ за 30 дней · фишки ×${s.coinsX}${s.rakeback ? ` · возврат ${s.rakeback}% комиссии` : ''}</span><span>${esc(STATUS_PERKS[s.id])}</span></div></div>`).join('')}</div>
    <p class="note center">Статус пересчитывается по последним 30 дням. Полученные за статус предметы остаются навсегда.</p>`;
}

// ---------- рефералка ----------
async function showRef(from = showProfile) {
  setScreen(`${headBack('Пригласить друга')}<div id="rBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  let d;
  const load = async () => {
    try { d = await api('ref', {}); } catch (e) { return void ($('rBody').innerHTML = errBox(e)); }
    paint();
  };
  const paint = () => {
    const link = refLink(d.code);
    $('rBody').innerHTML = `<div class="panel center refhero"><div class="coinbig">🎁</div><h2>Зовите друзей — получайте ${d.pct}% комиссии</h2>
        <p class="muted">С каждой игры приглашённого на ставки вам начисляется ${d.pct}% от комиссии сервиса — ${d.days} дней после его регистрации, до ${money(d.cap)} $ с одного друга. Вам обоим — по ${d.coins} 🪙 после его первой партии.</p>
        <div class="reflink" id="rLink">${esc(link)}</div><div class="row2"><button class="big ghost" id="rCopy">Копировать</button><button class="big" id="rShare">Поделиться</button></div></div>
      <div class="stats3x"><div class="stat"><span>Пригласили</span><b>${d.invited}</b></div><div class="stat"><span>Играют</span><b>${d.playing}</b></div><div class="stat"><span>Заработано</span><b>${money(d.earned)} $</b></div></div>
      <div class="panel"><h3>К получению</h3><div class="bignum">${money(d.pending)} $</div>${d.rbPending ? `<p class="note">из них возврат комиссии по статусу: ${money(d.rbPending)} $</p>` : ''}
        <button class="big" id="rClaim" ${d.pending < d.minClaim ? 'disabled' : ''}>${d.pending < d.minClaim ? `Забрать можно от ${money(d.minClaim)} $` : 'Забрать на баланс'}</button></div>
      ${d.friends.length ? `<div class="panel"><h3>Ваши приглашённые</h3>${d.friends.map((f) => `<div class="li"><div class="tav">${photoOf(f)}</div><div><b>${esc(f.name)}</b><span>с ${new Date(f.since).toLocaleDateString('ru-RU')} · партий ${f.games}</span></div><em>${money(f.earned)} $</em></div>`).join('')}</div>` : ''}
      <p class="note center">Засчитываются только новые игроки. Игры за одним столом с пригласившим и аккаунты с одного IP не приносят начислений.</p><div class="err" id="rErr"></div>`;
    $('rCopy').onclick = () => copy(link);
    $('rShare').onclick = () => share(link, 'Сыграем в дурака? Заходи по моей ссылке 🃏');
    $('rClaim').onclick = async () => {
      try {
        const r = await api('ref/claim', {});
        sound.play('coin');
        flashNote(`+${money(r.amount)} $ на балансе`);
        await loadWallet();
        load();
      } catch (e) { $('rErr').textContent = e.message; }
    };
  };
  load();
}

// ---------- друзья ----------
async function showFriends(from = showMenu) {
  setScreen(`${headBack('Друзья')}<div id="fBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  let d;
  const load = async () => {
    try { d = await api('friends', {}); } catch (e) { return void ($('fBody').innerHTML = errBox(e)); }
    paint();
  };
  const row = (f, acts) => `<div class="li friend"><div class="tav ${f.frame || ''}">${photoOf(f)}${f.online ? '<i class="dot"></i>' : ''}</div><div><b>${esc(f.name)} ${pinHTML(f.pin, 'pin mini')}</b><span>${f.online ? 'в сети' : `был(а) ${agoText(f.seen)}`}</span></div><div class="acts">${acts}</div></div>`;
  const paint = () => {
    $('fBody').innerHTML = `<div class="panel"><h3>Ваш код</h3><div class="codebox"><b>${esc(d.code)}</b><button class="mini" id="fCopy">Копировать</button><button class="mini add" id="fShare">Позвать</button></div>
        <div class="addrow"><input class="field" id="fCode" maxlength="12" placeholder="Код друга" autocomplete="off" autocapitalize="characters"><button class="mini add" id="fAdd">Добавить</button></div></div>
      ${d.incoming.length ? `<div class="panel"><h3>Заявки в друзья</h3>${d.incoming.map((f) => row(f, `<button class="mini add" data-acc="${f.fid}">Принять</button><button class="mini" data-del="${f.fid}">✕</button>`)).join('')}</div>` : ''}
      <div class="panel"><h3>Друзья · ${d.friends.length}</h3>${d.friends.map((f) => row(f, `<button class="mini add" data-inv="${f.fid}">Позвать играть</button><button class="mini" data-del="${f.fid}" aria-label="Удалить">✕</button>`)).join('') || '<div class="muted pad">Пока никого. Добавьте по коду или нажмите на аватарку соперника за столом.</div>'}</div>
      ${d.outgoing.length ? `<div class="panel"><h3>Ждут ответа</h3>${d.outgoing.map((f) => row(f, `<button class="mini" data-del="${f.fid}">Отменить</button>`)).join('')}</div>` : ''}<div class="err" id="fErr"></div>`;
    const err = (e) => { $('fErr').textContent = e.message; sound.play('error'); };
    $('fCopy').onclick = () => copy(d.code);
    $('fShare').onclick = () => share(refLink(d.code), `Добавляй меня в друзья в Durak Master! Мой код: ${d.code}`);
    $('fAdd').onclick = async () => {
      try {
        const r = await api('friend/add', { code: $('fCode').value });
        flashNote(r.friends ? 'Теперь вы друзья!' : r.already ? 'Вы уже друзья' : 'Заявка отправлена');
        sound.play('tap');
        load();
      } catch (e) { err(e); }
    };
    screenEl.querySelectorAll('[data-acc]').forEach((b) => { b.onclick = async () => { try { await api('friend/accept', { fid: b.dataset.acc }); sound.play('reward'); load(); } catch (e) { err(e); } }; });
    screenEl.querySelectorAll('[data-del]').forEach((b) => { b.onclick = async () => { if (!confirm('Убрать из друзей?')) return; try { await api('friend/remove', { fid: b.dataset.del }); load(); } catch (e) { err(e); } }; });
    screenEl.querySelectorAll('[data-inv]').forEach((b) => { b.onclick = () => { window.pendingInvite = b.dataset.inv; create({ seats: 2, deckSize: 36, transfer: false, public: false, stake: 0, cheat: false }); }; });
  };
  load();
}

// Позвать друга за текущий стол (из лобби).
async function pickFriend() {
  let d;
  try { d = await api('friends', {}); } catch (e) { return flash(e.message); }
  $('fp')?.remove();
  const wrap = document.createElement('div');
  wrap.id = 'fp';
  wrap.className = 'modal';
  wrap.innerHTML = `<div class="card"><button class="x" aria-label="Закрыть">×</button><h2>Позвать друга</h2>${d.friends.length ? d.friends.map((f) => `<div class="li friend"><div class="tav ${f.frame || ''}">${photoOf(f)}${f.online ? '<i class="dot"></i>' : ''}</div><div><b>${esc(f.name)}</b><span>${f.online ? 'в сети' : `был(а) ${agoText(f.seen)}`}</span></div><button class="mini add" data-inv="${f.fid}">Позвать</button></div>`).join('')
    : '<p class="muted">Друзей пока нет — добавьте их в меню «Друзья» или по аватарке за столом.</p>'}<button class="big ghost slim" id="fpLink">Отправить ссылку на стол</button></div>`;
  document.body.append(wrap);
  wrap.onclick = (e) => { if (e.target === wrap || e.target.closest('.x')) wrap.remove(); };
  $('fpLink').onclick = () => { wrap.remove(); invite(); };
  wrap.querySelectorAll('[data-inv]').forEach((b) => {
    b.onclick = async () => {
      try {
        await api('friend/invite', { fid: b.dataset.inv, room: roomId });
        b.textContent = 'Позвали ✓';
        b.disabled = true;
        sound.play('tap');
      } catch (e) { flash(e.message); }
    };
  });
}

// ---------- турниры ----------
const CUP_STATUS = { reg: 'Регистрация', running: 'Идёт', done: 'Завершён', cancelled: 'Отменён' };
async function showCups(from = showMenu) {
  setScreen(`${headBack('Турниры')}<div id="tBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  let d;
  try { d = await api('cups', {}); } catch (e) { return void ($('tBody').innerHTML = errBox(e)); }
  $('tBody').innerHTML = d.items.length ? d.items.map((c) => `<div class="panel cupcard ${c.status}"><div class="ph3"><h3>🏆 ${esc(c.title)}</h3><i class="tag ${c.status === 'running' ? 'good' : c.status === 'reg' ? 'warn' : ''}">${CUP_STATUS[c.status]}${c.status === 'running' ? ` · раунд ${c.round}` : ''}</i></div>
      <div class="kv"><span>Взнос</span><b>${c.buyin ? `${money(c.buyin)} $` : 'бесплатно'}</b><span>Призовой фонд</span><b>${money(c.pool)} $</b><span>Участники</span><b>${c.players} из ${c.max}</b>
        <span>${c.status === 'reg' ? 'Старт' : 'Начался'}</span><b>${c.status === 'reg' ? inText(c.startAt) : new Date(c.startAt).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</b>
        <span>Правила</span><b>${c.opts.transfer ? 'переводной' : 'подкидной'}, ${c.opts.deckSize} карт${c.opts.cheat ? ', шулерный' : ''}</b></div>
      <div class="row2">${c.status === 'reg' ? (c.joined ? `<button class="big ghost" data-leave="${c.id}">Выйти (вернём взнос)</button>` : `<button class="big" data-join="${c.id}" data-buyin="${c.buyin}">Участвовать</button>`) : ''}<button class="big ghost" data-open="${c.id}">Сетка</button></div></div>`).join('')
    : '<div class="panel center"><div class="coinbig">🏆</div><p class="muted">Турниров пока нет. Следите за новостями в канале — администрация объявляет их заранее.</p></div>';
  $('tBody').insertAdjacentHTML('beforeend', '<p class="note center">Сетка на выбывание, матчи один на один. Бот пришлёт кнопку вашего матча — на явку несколько минут. Ничья — переигровка.</p><div class="err" id="tErr"></div>');
  screenEl.querySelectorAll('[data-open]').forEach((b) => { b.onclick = () => showCup(Number(b.dataset.open), () => showCups(from)); });
  screenEl.querySelectorAll('[data-leave]').forEach((b) => { b.onclick = async () => { try { await api('cup/leave', { id: Number(b.dataset.leave) }); await loadWallet(); showCups(from); } catch (e) { $('tErr').textContent = e.message; } }; });
  screenEl.querySelectorAll('[data-join]').forEach((b) => {
    b.onclick = () => {
      const buyin = Number(b.dataset.buyin);
      const go = async (ok) => {
        if (!ok) return;
        try {
          await api('cup/join', { id: Number(b.dataset.join) });
          sound.play('coin');
          await loadWallet();
          showCups(from);
        } catch (e) {
          if (e.code === 'terms') return showTermsGate(() => showCups(from));
          $('tErr').textContent = e.message;
        }
      };
      const text = buyin ? `Участвовать за ${money(buyin)} $? Взнос спишется с баланса; до старта можно выйти и вернуть его.` : 'Записаться в турнир?';
      if (tg.showConfirm) tg.showConfirm(text, go);
      else go(confirm(text));
    };
  });
}

async function showCup(id, from) {
  setScreen(`${headBack('Турнир')}<div id="tcBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  let d;
  try { d = await api('cup', { id }); } catch (e) { return void ($('tcBody').innerHTML = errBox(e)); }
  const c = d.cup;
  const roundName = (i, n) => (n - i === 1 ? 'Финал' : n - i === 2 ? 'Полуфинал' : n - i === 3 ? '1/4 финала' : `Раунд ${i + 1}`);
  const total = c.status === 'reg' ? 0 : Math.log2(d.size || 2);
  // таблица призов: что достаётся за каждое место и кто уже его занял
  const prizeRows = [['🥇', '1 место', 1], ['🥈', '2 место', 2], ['🥉', '3–4 место', 3], ['🏅', '5–8 место', 5]].map(([icon, label, place], i) => {
    const sum = Math.floor((c.pool * c.payouts[i]) / 100);
    const gift = c.gifts?.[i];
    if (!sum && !gift) return '';
    const who = d.players.filter((p) => p.place === place).map((p) => esc(p.name)).join(', ');
    return `<div class="li"><div><b>${icon} ${label}${who ? ` — ${who}` : ''}</b><span>${gift ? `🎁 ${esc(gift)}` : 'деньгами'}</span></div>${sum ? `<em>${money(sum)} $</em>` : ''}</div>`;
  }).join('');
  $('tcBody').innerHTML = `<div class="panel"><h3>🏆 ${esc(c.title)}</h3><div class="kv"><span>Статус</span><b>${CUP_STATUS[c.status]}</b><span>Призовой фонд</span><b>${money(c.pool)} $</b>
      <span>Призы</span><b>1 — ${c.payouts[0]}%, 2 — ${c.payouts[1]}%${c.payouts[2] ? `, 3–4 — по ${c.payouts[2]}%` : ''}${c.payouts[3] ? `, 5–8 — по ${c.payouts[3]}%` : ''}</b></div>
      ${d.myRoom ? `<button class="big" id="toMatch">🃏 К моему матчу</button>` : ''}</div>
    ${d.rounds.length ? `<div class="bracket">${d.rounds.map((r, i) => `<div class="bcol"><h4>${roundName(i, total)}</h4>${r.map((m) => `<div class="bm ${m.mine ? 'mine' : ''} ${m.status}"><span class="${m.winner === 'a' ? 'w' : m.winner === 'b' ? 'l' : ''}">${esc(m.a)}</span><span class="${m.winner === 'b' ? 'w' : m.winner === 'a' ? 'l' : ''}">${esc(m.b)}</span>${m.note ? `<em>${esc(m.note)}</em>` : m.status === 'live' ? '<em>идёт</em>' : ''}</div>`).join('')}</div>`).join('')}</div>` : ''}
    ${prizeRows ? `<div class="panel"><h3>Призы</h3>${prizeRows}</div>` : ''}
    <div class="panel"><h3>Участники · ${d.players.length}</h3>${d.players.map((p) => `<div class="li ${p.me ? 'mine' : ''}"><div><b>${p.place ? `${p.place === 1 ? '🥇' : p.place === 2 ? '🥈' : p.place === 3 ? '🥉' : `${p.place}–${p.place * 2 - 1}`} ` : ''}${esc(p.name)}</b><span>${p.status === 'in' ? 'в игре' : p.status === 'won' ? 'победитель' : 'выбыл'}${c.gifts?.[[1, 2, 3, 5].indexOf(p.place)] ? ` · 🎁 ${esc(c.gifts[[1, 2, 3, 5].indexOf(p.place)])}` : ''}</span></div>${p.prize ? `<em>+${money(p.prize)} $</em>` : ''}</div>`).join('') || '<div class="muted pad">Пока никто не записался</div>'}</div>`;
  if ($('toMatch')) $('toMatch').onclick = () => join(d.myRoom);
}

// ---------- повторы партий ----------
async function showReplays(from = showProfile) {
  setScreen(`${headBack('Мои партии')}<div id="rpBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  let d;
  try { d = await api('replays', {}); } catch (e) { return void ($('rpBody').innerHTML = errBox(e)); }
  const place = (p, n) => (p === -1 ? '🤝 ничья' : p === 0 ? '🥇 победа' : p === n - 1 ? '🤡 дурак' : `${p + 1} место`);
  $('rpBody').innerHTML = `${d.items.map((r) => `<button class="panel li rprow" data-rp="${esc(r.ref)}"><div><b>${place(r.place, r.n)}</b><span>${when(r.ts)} · ${r.names.map(esc).join(', ')}${r.stake ? ` · ставка ${money(r.stake)} $` : ''}</span></div><i class="go">▶</i></button>`).join('') || '<div class="muted pad center">Пока нет сохранённых партий</div>'}
    <p class="note center">Повторы хранятся ${d.days} дней. В повторе видны карты всех игроков.</p>`;
  screenEl.querySelectorAll('[data-rp]').forEach((b) => { b.onclick = () => showReplay(b.dataset.rp, () => showReplays(from)); });
}

const SUITC = { S: '♠', H: '♥', D: '♦', C: '♣' };
const mini = (c, cls = '') => (c ? `<i class="mc ${'HD'.includes(c[1]) ? 'r' : ''} ${cls}">${c[0] === 'T' ? '10' : c[0]}${SUITC[c[1]]}</i>` : '');
function replayCaption(f, names) {
  const who = names[f.s] || '';
  if (f.t === 'deal') return 'Раздача';
  if (f.label === 'undo') return `↩️ ${who}: откат хода`;
  return { attack: `${who} ходит ${mini(f.c)}`, defend: `${who} бьёт ${mini(f.x)} картой ${mini(f.c)}`, transfer: `${who} переводит ${mini(f.c)}`, take: `${who} берёт`, done: `${who}: бито / пас`,
    timeout: `⏱ ${who} не успел`, left: `🚪 ${who} вышел`, catch: f.lc?.ok ? `🕵️ ${names[f.lc.by]} поймал шулера ${names[f.lc.who]}!` : `🕵️ ${who} ошибся с обвинением` }[f.t] || f.t;
}

async function showReplay(ref, from, admin = false) {
  setScreen(`${headBack('Повтор партии')}<div id="rvBody" class="replay"><div class="muted pad">Восстанавливаем партию…</div></div>`);
  back('mBack', from);
  let d;
  try { d = admin ? await adminApi('replay', { ref }) : await api('replay', { ref }); } catch (e) { return void ($('rvBody').innerHTML = errBox(e)); }
  let i = 0;
  let timer = null;
  const stop = () => { clearInterval(timer); timer = null; };
  const paint = () => {
    if (!$('rvBody')) return stop();
    const f = d.frames[i];
    const last = d.frames.at(-1);
    $('rvBody').innerHTML = `<div class="rvtop"><span>${d.opts.transfer ? 'Переводной' : 'Подкидной'} · ${d.opts.deckSize} карт${d.opts.cheat ? ' · шулерный' : ''}</span><span>колода ${f.dk} ${f.tc ? mini(f.tc) : `· козырь ${SUITC[f.tr]}`}</span></div>
      <div class="rvhands">${d.names.map((n, s) => `<div class="rvp ${s === f.df ? 'def' : ''} ${s === f.a ? 'atk' : ''} ${f.o && f.l === s ? 'loser' : ''}"><b>${esc(n)}${s === f.df ? ' 🛡' : s === f.a ? ' ⚔️' : ''}${f.o && f.l === s ? ' 🤡' : ''}</b><div>${f.h[s].map((c) => mini(c, c === f.c && f.s === s ? 'hot' : '')).join('') || '<span class="muted">нет карт</span>'}</div></div>`).join('')}</div>
      <div class="rvtable">${f.tb.length ? f.tb.map((p) => `<div class="rvpair">${mini(p.a, p.x ? 'cheat' : '')}${p.d ? mini(p.d, p.y ? 'cheat' : '') : ''}</div>`).join('') : '<span class="muted">стол пуст</span>'}</div>
      <div class="rvcap">${replayCaption(f, d.names)}</div>
      <input type="range" class="range" id="rvPos" min="0" max="${d.frames.length - 1}" value="${i}">
      <div class="rvctl"><button class="mini" id="rvFirst">⏮</button><button class="mini" id="rvPrev">◀</button><button class="mini add" id="rvPlay">${timer ? '⏸' : '▶'}</button><button class="mini" id="rvNext">▶</button><button class="mini" id="rvLast">⏭</button></div>
      <p class="note center">Ход ${i} из ${d.frames.length - 1}${last.o ? ` · итог: ${last.l === null ? 'ничья' : `дурак — ${esc(d.names[last.l])}`}` : ''}${d.opts.cheat ? ' · красным — ходы не по правилам' : ''}</p>`;
    const go = (k) => { i = Math.max(0, Math.min(d.frames.length - 1, k)); paint(); };
    $('rvPos').oninput = () => { stop(); go(Number($('rvPos').value)); };
    $('rvFirst').onclick = () => { stop(); go(0); };
    $('rvPrev').onclick = () => { stop(); go(i - 1); };
    $('rvNext').onclick = () => { stop(); go(i + 1); };
    $('rvLast').onclick = () => { stop(); go(d.frames.length - 1); };
    $('rvPlay').onclick = () => {
      if (timer) { stop(); return paint(); }
      if (i >= d.frames.length - 1) i = 0;
      timer = setInterval(() => { if (i >= d.frames.length - 1) { stop(); return paint(); } sound.play('card'); go(i + 1); }, 900);
      paint();
    };
  };
  paint();
}

// ---------- обращения в поддержку ----------
const TICKET_CATS = [['payments', 'Платежи'], ['game', 'Игра'], ['account', 'Аккаунт'], ['bug', 'Ошибка'], ['other', 'Другое']];
const TICKET_STATUS = { open: 'ждёт ответа', answered: 'есть ответ', closed: 'закрыто' };
async function showTickets(from = showProfile) {
  setScreen(`${headBack('Поддержка')}<div id="tkBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  let d;
  try { d = await api('tickets', {}); } catch (e) { return void ($('tkBody').innerHTML = errBox(e)); }
  $('tkBody').innerHTML = `<button class="big" id="tkNew">Новое обращение</button>
    ${d.items.map((t) => `<button class="panel li rprow" data-tk="${t.id}"><div><b>№${t.id} · ${esc(t.subject || (TICKET_CATS.find(([k]) => k === t.category) || [, ''])[1])}</b><span>${TICKET_STATUS[t.status] || t.status} · ${agoText(t.updated)} · ${esc(t.last)}</span></div>${t.unread ? `<b class="badge">${t.unread}</b>` : '<i class="go">›</i>'}</button>`).join('') || '<div class="muted pad center">Обращений пока нет</div>'}
    ${wallet?.bot ? '<button class="big ghost" id="tkBot">Написать в чат с ботом</button>' : ''}<p class="note center">Отвечаем обычно в течение нескольких часов. Ответ придёт и сюда, и сообщением от бота.</p>`;
  $('tkNew').onclick = () => newTicket(() => showTickets(from));
  if ($('tkBot')) $('tkBot').onclick = openBot;
  screenEl.querySelectorAll('[data-tk]').forEach((b) => { b.onclick = () => showTicket(Number(b.dataset.tk), () => showTickets(from)); });
}

function newTicket(from) {
  let cat = 'game';
  setScreen(`${headBack('Новое обращение')}<div class="panel"><h3>Тема</h3><div class="chips flt" id="tkCats">${TICKET_CATS.map(([k, t]) => `<button data-c="${k}" class="${k === cat ? 'on' : ''}">${t}</button>`).join('')}</div>
    <input class="field" id="tkSubj" maxlength="80" placeholder="Коротко о чём вопрос"><textarea class="field area" id="tkText" maxlength="2000" placeholder="Опишите подробно: что делали, что случилось, номер стола или платежа"></textarea>
    <button class="big" id="tkSend">Отправить</button><div class="err" id="tkErr"></div></div>`);
  back('mBack', from);
  screenEl.querySelectorAll('[data-c]').forEach((b) => { b.onclick = () => { cat = b.dataset.c; screenEl.querySelectorAll('[data-c]').forEach((x) => x.classList.toggle('on', x === b)); }; });
  $('tkSend').onclick = async () => {
    $('tkSend').disabled = true;
    try {
      const r = await api('ticket/open', { category: cat, subject: $('tkSubj').value, text: $('tkText').value });
      sound.play('tap');
      showTicket(r.id, from);
    } catch (e) { $('tkErr').textContent = e.message; $('tkSend').disabled = false; }
  };
}

async function showTicket(id, from) {
  setScreen(`${headBack(`Обращение №${id}`)}<div id="thBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  back('mBack', from);
  const load = async () => {
    let d;
    try { d = await api('ticket', { id }); } catch (e) { return void ($('thBody').innerHTML = errBox(e)); }
    if (wallet) wallet.tickets = 0;
    $('thBody').innerHTML = `<div class="panel"><div class="tmsgs">${d.messages.map((m) => `<div class="tmsg ${m.admin ? '' : 'mine'}"><span>${m.admin ? '🛡 Поддержка · ' : ''}${when(m.ts)}</span>${m.text ? `<p>${esc(m.text)}</p>` : m.kind ? '<p>📎 файл</p>' : ''}</div>`).join('')}</div></div>
      ${d.ticket.status === 'closed' ? '<p class="note center">Обращение закрыто. Напишите ниже, чтобы открыть его снова.</p>' : ''}
      <div class="panel"><textarea class="field area" id="thText" maxlength="2000" placeholder="Ваше сообщение…"></textarea><button class="big" id="thSend">Отправить</button><div class="err" id="thErr"></div></div>`;
    const key = `ticket:${id}`;
    keepDraft($('thText'), key);
    $('thSend').onclick = async () => {
      const text = $('thText').value;
      try {
        await api('ticket/send', { id, text });
        sound.play('chat');
        if (drafts[key] === text) clearDraft($('thText'), key); // пока шла отправка, могли набрать новое
        load();
      } catch (e) { $('thErr').textContent = e.message; }
    };
  };
  load();
}

// ---------- тренировка с ботом (бесплатно, без статистики) ----------
function showTraining(from = showPrefs) {
  const t = { bots: 1, deckSize: 36, transfer: false, cheat: false };
  const paint = () => {
    const sg = (key, items) => `<div class="seg" data-k="${key}">${items.map(([v, txt]) => `<button data-v="${v}" class="${t[key] === v ? 'on' : ''}">${txt}</button>`).join('')}</div>`;
    setScreen(`${headBack('Тренировка с ботом')}<div class="panel"><p class="note">Партия с ботами: бесплатно, не влияет на статистику, достижения и топ. Хороший способ освоить переводного или шулерного.</p>
      <h3>Ботов за столом</h3>${sg('bots', [[1, '1'], [2, '2'], [3, '3']])}<h3>Колода</h3>${sg('deckSize', [[24, '24'], [36, '36'], [52, '52']])}
      <h3>Вид игры</h3>${sg('transfer', [[false, 'Подкидной'], [true, 'Переводной']])}<h3>Шулерный режим</h3>${sg('cheat', [[false, 'Выкл'], [true, 'Вкл']])}</div>
      <button class="big" id="trGo">Начать</button>`);
    back('mBack', from);
    screenEl.querySelectorAll('.seg[data-k] button').forEach((b) => {
      b.onclick = () => { const k = b.parentElement.dataset.k; t[k] = ['transfer', 'cheat'].includes(k) ? b.dataset.v === 'true' : Number(b.dataset.v); paint(); };
    });
    $('trGo').onclick = () => create({ bots: t.bots, seats: t.bots + 1, deckSize: t.deckSize, transfer: t.transfer, cheat: t.cheat, public: false, stake: 0 });
  };
  paint();
}
