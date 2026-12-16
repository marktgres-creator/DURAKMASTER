// Админка. Сервер пускает только по подписанным данным Telegram: владелец (ADMIN_ID) видит всё,
// операторы — разделы своих ролей. Каждое действие сервер пишет в аудит-лог.
const aUsd = (m) => (m / 1e6).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (x) => (x == null ? '—' : `${x}%`);
const staff = () => wallet?.staff || { owner: false, roles: [] };
const can = (role) => staff().owner || (role === null ? staff().roles.length > 0 : role !== 'owner' && staff().roles.includes(role));
let bcTimer;
let aTimer;
const stopTimers = () => { clearInterval(bcTimer); clearInterval(aTimer); };

const SECTIONS = [
  ['Деньги', [['dash', 'Дашборд', '📊', null], ['sum', 'Финансы', '💰', null], ['pnl', 'P&L по дням', '📈', 'money'], ['wd', 'Выводы', '💸', 'withdrawals', 'review'],
    ['cash', 'Касса', '🏦', 'money'], ['recon', 'Сверка', '🔍', 'money'], ['promo', 'Промокоды', '🎁', 'money'], ['boosts', 'Бусты', '⚡', 'money']]],
  ['Игроки', [['users', 'Игроки', '👥', 'players'], ['kyc', 'Верификация', '🪪', 'players', 'kyc'], ['complaints', 'Жалобы', '🚩', 'support', 'complaints'], ['support', 'Поддержка', '💬', 'support', 'tickets']]],
  ['Игры', [['tables', 'Столы', '🃏', 'tables'], ['games', 'Партии', '📜', 'tables'], ['rng', 'Честность', '🔒', 'tables']]],
  ['Безопасность', [['fraud', 'Антифрод', '🛡️', 'players', 'alerts'], ['audit', 'Журнал', '🧾', 'settings']]],
  ['Связь', [['chan', 'Каналы', '📢', 'settings'], ['bc', 'Рассылка', '✉️', 'settings']]],
  ['Система', [['set', 'Настройки', '⚙️', 'settings'], ['ops', 'Операторы', '🧑‍💼', 'owner'], ['data', 'Данные', '🗄️', 'owner']]],
];
const SCREENS = {};
const TITLES = Object.fromEntries(SECTIONS.flatMap(([, items]) => items.map(([k, t]) => [k, t])));

function showAdmin(tab = 'home', arg) {
  stopTimers();
  const title = tab === 'home' ? 'Админка' : tab === 'user' ? 'Игрок' : tab === 'ticket' ? 'Обращение' : TITLES[tab] || 'Админка';
  setScreen(`<div class="ahead"><button class="aback" id="aBack" aria-label="Назад">‹</button><h2>${title}</h2><span></span></div><div id="aBody" class="stack"><div class="muted pad">Загрузка…</div></div>`);
  screenEl.dataset.view = 'admin';
  $('aBack').onclick = () => { stopTimers(); if (tab === 'home') showMenu(); else if (tab === 'user') showAdmin(arg?.from || 'users'); else if (tab === 'ticket') showAdmin('support'); else showAdmin(); };
  const fn = tab === 'home' ? adminHome : SCREENS[tab];
  Promise.resolve().then(() => fn(arg)).catch((e) => { if ($('aBody')) $('aBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; });
}
const body = (html) => { if ($('aBody')) $('aBody').innerHTML = html; };
const on = (sel, fn) => document.querySelectorAll(sel).forEach((el) => { el.onclick = () => fn(el.dataset, el); });
const say = (id, text, bad = false) => { const el = $(id); if (el) { el.textContent = text; el.className = bad ? 'err' : 'note ok'; } };
const tile = (label, value, sub = '', cls = '') => `<div class="stat ${cls}"><span>${label}</span><b>${value}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;
const aSeg = (id, items, cur) => `<div class="seg" id="${id}">${items.map(([v, t]) => `<button data-v="${v}" class="${v === cur ? 'on' : ''}">${t}</button>`).join('')}</div>`;
const ago = (ts) => { const m = Math.round((Date.now() - ts) / 60000); return m < 60 ? `${m} мин` : m < 1440 ? `${Math.round(m / 60)} ч` : `${Math.round(m / 1440)} дн`; };
const userLink = (id, name) => `<button class="ulink" data-user="${id}">${esc(name || id)}</button>`;
const bindUsers = (from) => on('[data-user]', (d) => showAdmin('user', { id: Number(d.user), from }));

function bars(series, key, color, fmt = aUsd) {
  if (!series.length) return '<div class="muted pad">Нет данных</div>';
  const max = Math.max(1, ...series.map((d) => d[key] || 0));
  return `<svg class="bars" viewBox="0 0 ${series.length * 20} 56" preserveAspectRatio="none">${series.map((d, i) => `<rect x="${i * 20 + 3}" y="${54 - Math.round(((d[key] || 0) / max) * 50)}" width="14" height="${Math.max(1, Math.round(((d[key] || 0) / max) * 50))}" rx="3" fill="${color}"><title>${d.day}: ${fmt(d[key] || 0)}</title></rect>`).join('')}</svg>`;
}

// ---------- главная: пауза всего и разделы со счётчиками ----------
async function adminHome() {
  const b = await adminApi('badges');
  const k = b.kill;
  body(`${can('tables') ? (k.on ? `<div class="killbox on"><b>⛔ Пауза всего включена</b><span>${esc(k.reason || 'без причины')}</span><span>Столы стоят, ставки, пополнения и выводы остановлены.</span><button class="big" id="killOff">Снять паузу</button></div>`
    : '<button class="killbtn" id="killOn">⛔ Пауза всего</button>') : ''}
    ${SECTIONS.map(([name, items]) => {
      const shown = items.filter(([, , , role]) => can(role));
      return shown.length ? `<div class="agroup"><h3>${name}</h3><div class="agrid">${shown.map(([key, t, icon, , badge]) => `<button class="atile" data-go="${key}"><i>${icon}</i><span>${t}</span>${badge && b[badge] ? `<b class="badge">${b[badge]}</b>` : ''}</button>`).join('')}</div></div>` : '';
    }).join('')}
    <p class="note center">Вы: ${staff().owner ? 'владелец' : `оператор (${staff().roles.join(', ')})`}. Все действия записываются в журнал.</p>`);
  on('[data-go]', (d) => showAdmin(d.go));
  if ($('killOn')) $('killOn').onclick = async () => {
    const reason = await askText('Остановить все столы, ставки, пополнения и выводы? Причину увидят игроки.', 'Причина: технические работы…');
    if (reason == null) return;
    await adminApi('kill', { on: true, reason });
    showAdmin();
  };
  if ($('killOff')) $('killOff').onclick = async () => { await adminApi('kill', { on: false }); showAdmin(); };
}

// ---------- дашборд: заработали, играют, уходят, платят, ломают ----------
SCREENS.dash = async () => {
  const d = await adminApi('dash');
  const r = d.retention;
  const coh = d.cohorts.filter((c) => c.users);
  body(`<div class="panel"><h3>Сколько заработали</h3><div class="stats3x">${['day', 'week', 'month'].map((p) => tile({ day: 'Сутки', week: 'Неделя', month: 'Месяц' }[p], `${aUsd(d.money[p].net)} $`, `доход ${aUsd(d.money[p].revenue)}`, d.money[p].net >= 0 ? 'good' : 'bad')).join('')}</div></div>
    <div class="panel"><h3>Играют ли</h3><div class="stats3x">${tile('DAU', d.dau)}${tile('WAU', d.wau)}${tile('MAU', d.mau)}</div>${bars(d.dauSeries, 'v', '#4aa3ff', (v) => v)}
      <div class="kv"><span>Партий за сутки</span><b>${d.games24.games} (${d.games24.perHour} в час)</b><span>Игроков за столом в среднем</span><b>${d.games24.avgPlayers}</b><span>Средняя ставка</span><b>${aUsd(d.games24.avgStake)} $</b><span>Отменённых партий</span><b>${d.games24.cancelledPct}%</b></div></div>
    <div class="panel"><h3>Уходят ли</h3><div class="stats3x">${['d1', 'd7', 'd30'].map((k) => tile(`Удержание ${k.toUpperCase()}`, pct(r[k].pct), `из ${r[k].base}`)).join('')}</div>
      <div class="kv"><span>Ушли после победы</span><b>${d.churn.afterWin}</b><span>Ушли после поражения (дурак)</span><b>${d.churn.afterLoss}</b><span>Всего ушедших с партиями</span><b>${d.churn.total}</b></div></div>
    <div class="panel"><h3>Платят ли</h3><div class="kv"><span>Игроков всего</span><b>${d.pay.users}</b><span>Пополняли</span><b>${d.pay.payers} (${d.pay.conversion}%)</b><span>Средний депозит</span><b>${aUsd(d.pay.avgDeposit)} $</b>
      <span>Пополнили → сыграли на деньги</span><b>${d.pay.depositToPlay}%</b><span>ARPDAU (за 7 дней)</span><b>${aUsd(d.pay.arpdau)} $</b><span>LTV (доход на игрока)</span><b>${aUsd(d.pay.ltv)} $</b></div></div>
    <div class="panel"><h3>Когорты по неделе регистрации</h3>${coh.length ? `<div class="tbl"><table><tr><th>Неделя</th><th>Пришло</th><th>+1</th><th>+2</th><th>+3</th><th>+4</th><th>Доход</th></tr>${coh.map((c) => `<tr><td>${c.week.slice(5)}</td><td>${c.users}</td>${c.back.map((x) => `<td>${x == null ? '' : `${x}%`}</td>`).join('')}<td>${aUsd(c.revenue)}</td></tr>`).join('')}</table></div>
      <p class="note">«+1…+4» — сколько процентов когорты заходили через 1–4 недели после регистрации. Растёт ли удержание у новых когорт — главный признак, что игра становится лучше.</p>` : '<div class="muted pad">Пока мало данных</div>'}</div>`);
};

// ---------- финансы: кошельки, долги игрокам, доход ----------
SCREENS.sum = async () => {
  const s = await adminApi('summary');
  const w = (name) => {
    const x = s.wallets[name];
    if (!x?.connected) return `<div class="li"><div><b>${PROVIDER_NAMES[name]}</b><span class="warn">токен не найден: сервер ждёт секрет ${name === 'cryptobot' ? 'CRYPTOBOT_TOKEN' : 'XROCKET_TOKEN'}</span><span>Сейчас у сервера есть: ${x?.seen?.length ? x.seen.map(esc).join(', ') : 'ничего похожего'}</span></div></div>`;
    if (!x.ok) return `<div class="li"><div><b>${PROVIDER_NAMES[name]}</b><span class="warn">${esc(x.error)}</span></div><button class="mini" data-probe="${name}">Проверить</button></div>`;
    const usdt = x.balances.find((b) => b.asset === 'USDT');
    return `<div class="li"><div><b>${PROVIDER_NAMES[name]}${x.mode === 'legacy' ? ' · старый API' : ''}</b><span>${x.balances.length} валют(ы)${x.balances.filter((b) => b.asset !== 'USDT' && b.available > 0).map((b) => ` · ${b.available} ${esc(b.asset)}`).join('')}</span></div><em>${aUsd(Math.round((usdt?.available || 0) * 1e6))} $</em></div>`;
  };
  const rev = (k, name) => `<div class="li"><div><b>${name}</b><span>за сутки ${aUsd(s.revenue[k]?.day || 0)} · за неделю ${aUsd(s.revenue[k]?.week || 0)}</span></div><em>${aUsd(s.revenue[k]?.total || 0)} $</em></div>`;
  body(`<div class="stats">${tile('На кошельках', `${aUsd(s.walletUsdt)} $`, 'USDT')}${tile('Должны игрокам', `${aUsd(s.liabilities.total)} $`, `в ставках ${aUsd(s.liabilities.held)}`)}
      ${tile('Покрытие', `${aUsd(s.coverage)} $`, s.coverage >= 0 ? 'кошельки покрывают долги' : 'не хватает на кошельках!', s.coverage >= 0 ? 'good' : 'bad')}${tile('Чистая прибыль', `${aUsd(s.netProfit)} $`, `расходы кошельков ~${aUsd(s.estimatedCost)}`, 'good')}</div>
    <div class="panel"><h3>Кошельки</h3>${w('cryptobot')}${w('xrocket')}</div>
    <div class="panel"><h3>Доход владельца</h3>${rev('rake', 'Комиссия с партий')}${rev('boost', 'Продажа бустов')}${rev('deposit_fee', 'Комиссия на пополнениях')}${rev('withdraw_fee', 'Комиссия на выводах')}${rev('promo', 'Бонусы по промокодам (расход)')}<div class="li total"><div><b>Всего</b></div><em>${aUsd(s.revenueTotal)} $</em></div></div>
    <div class="stats">${tile('Игроков', s.users.total, `сутки: ${s.users.active24h} · новых ${s.users.new24h}`)}${tile('Партий', s.games.total, `платных ${s.games.paid} · бесплатных ${s.games.free}`)}
      ${tile('Оборот ставок', `${aUsd(s.games.turnover)} $`, `средний банк ${aUsd(s.games.avgPot)}`)}${tile('Пополнено', `${aUsd(s.deposits.sum)} $`, `${s.deposits.count} шт · ждут ${s.deposits.pending}`)}
      ${tile('Выведено', `${aUsd(s.withdrawals.sum)} $`, `${s.withdrawals.count} шт`)}${tile('Ждут решения', s.withdrawals.review, `${aUsd(s.withdrawals.reviewSum)} $ · в обработке ${s.withdrawals.processing}`, s.withdrawals.review ? 'warn' : '')}</div>
    <div class="panel"><h3>Оборот за 14 дней</h3>${bars(s.series, 'turnover', '#4aa3ff')}<h3>Доход за 14 дней</h3>${bars(s.series, 'revenue', '#34c759')}<h3>Пополнения за 14 дней</h3>${bars(s.series, 'deposits', '#ffd84a')}</div>
    <div class="panel"><h3>Топ по обороту</h3>${s.top.map((u) => `<div class="li"><div>${userLink(u.id, u.name)}<span>${u.games} партий · побед ${u.wins} · пополнил ${aUsd(u.deposited)}</span></div><em>${aUsd(u.turnover)} $</em></div>`).join('') || '<div class="muted pad">Пока нет партий</div>'}</div>
    <div class="panel"><h3>Журнал обращений к кошелькам</h3><div id="plog" class="muted pad">Загрузка…</div></div>`);
  bindUsers('sum');
  on('[data-probe]', async (d) => { await adminApi('probe', { provider: d.probe }); showAdmin('sum'); });
  adminApi('plog').then(({ log }) => {
    if ($('plog')) $('plog').innerHTML = log.length ? log.slice(0, 20).map((l) => `<div class="log ${l.ok ? '' : 'bad'}">${when(l.ts)} · ${l.provider} · ${esc(l.op)} · ${l.ok ? 'ок' : esc(l.info)}</div>`).join('') : 'Пока пусто';
  }).catch(() => {});
};

// ---------- P&L по дням и выгрузки ----------
SCREENS.pnl = async (days = 30) => {
  const r = await adminApi('pnl', { days });
  const t = r.total;
  body(`${aSeg('pnlDays', [[7, '7 дней'], [30, '30 дней'], [90, '90 дней']], days)}
    <div class="stats">${tile('Чистыми', `${aUsd(t.net)} $`, 'доход − бонусы − расходы кошельков', t.net >= 0 ? 'good' : 'bad')}${tile('Комиссия с партий', `${aUsd(t.rake)} $`)}${tile('Бусты', `${aUsd(t.boost)} $`, t.rake ? `${Math.round((t.boost / t.rake) * 100)}% от комиссии` : '')}${tile('Комиссии кошелька', `${aUsd(t.deposit_fee + t.withdraw_fee)} $`)}
      ${tile('Бонусы', `${aUsd(t.promo)} $`, 'промокоды')}${tile('Расходы кошельков', `−${aUsd(t.cost)} $`, 'по вашим оценкам из настроек')}</div>
    <div class="panel"><div class="tbl"><table><tr><th>День</th><th>Партии</th><th>Бусты</th><th>Комис.</th><th>Бонусы</th><th>Расход</th><th>Итог</th></tr>
      ${r.days.map((d) => `<tr><td>${d.day.slice(5)}</td><td>${aUsd(d.rake)}</td><td>${aUsd(d.boost)}</td><td>${aUsd(d.deposit_fee + d.withdraw_fee)}</td><td>${aUsd(d.promo)}</td><td>${aUsd(d.cost)}</td><td class="${d.net >= 0 ? 'plus' : 'minus'}">${aUsd(d.net)}</td></tr>`).join('') || '<tr><td colspan="7">Пока нет данных</td></tr>'}</table></div>
      <p class="note">Дни — по московскому времени. Пополнения игроков: ${aUsd(t.deposits)} $, выводы: ${aUsd(t.withdrawals)} $ (это движение денег игроков, не ваш доход).</p></div>
    <div class="row2"><button class="big ghost" id="csvPnl">CSV P&L в бота</button><button class="big ghost" id="csvTx">CSV операций в бота</button></div><div id="csvMsg"></div>`);
  on('#pnlDays button', (d) => SCREENS.pnl(Number(d.v)));
  const csv = async (kind) => { try { const x = await adminApi('csv', { kind, days }); say('csvMsg', `Отправлено в бота: ${x.rows} строк`); } catch (e) { say('csvMsg', e.message, true); } };
  $('csvPnl').onclick = () => csv('pnl');
  $('csvTx').onclick = () => csv('tx');
};

// ---------- выводы: очередь, причина отказа, сколько ждут ----------
const WD_ACTIONS = { review: [['approve', 'Выплатить'], ['reject', 'Отклонить']], processing: [['retry', 'Повторить'], ['refund', 'Вернуть']] };
SCREENS.wd = async (status = 'review') => {
  const { items } = await adminApi('withdrawals', { status: status === 'all' ? '' : status });
  body(`${aSeg('wdSeg', [['review', 'На проверке'], ['processing', 'В обработке'], ['all', 'Все']], status)}
    <div class="panel">${items.map((w) => `<div class="li col"><div><b>${userLink(w.user, w.name)} · ${aUsd(w.amount)} $</b>
      <span>${PROVIDER_NAMES[w.provider]} · комиссия ${aUsd(w.fee)} · ${when(w.ts)} (${ago(w.ts)} назад) · <i>${STATUS[w.status] || w.status}</i></span>
      <span class="tags">${w.kyc === 'approved' ? '<i class="tag ok">KYC ✓</i>' : ''}${Date.now() - w.user_created < 2 * 86400000 ? '<i class="tag warn">новый аккаунт</i>' : ''}${w.frozen ? '<i class="tag bad">заморожен</i>' : ''}${w.watch ? '<i class="tag warn">наблюдение</i>' : ''}</span>
      ${w.note ? `<span class="warn">${esc(w.note)}</span>` : ''}</div>
      <div class="acts">${(WD_ACTIONS[w.status] || []).map(([a, t]) => `<button class="mini ${a === 'approve' || a === 'retry' ? 'add' : ''}" data-wd="${esc(w.id)}" data-a="${a}">${t}</button>`).join('')}</div></div>`).join('') || '<div class="muted pad">Пусто — все заявки обработаны</div>'}</div>
    <p class="note">Выплаты больше автолимита, новых аккаунтов, игроков под наблюдением и с тревогами антифрода ждут здесь. Крупные — только с кодом из бота.</p>`);
  bindUsers('wd');
  on('#wdSeg button', (d) => SCREENS.wd(d.v));
  on('[data-wd]', async (d) => {
    let reason = '';
    if (d.a === 'reject') { reason = await askText('Причина отказа (игрок получит её в боте):', 'например: требуется верификация'); if (reason == null) return; }
    if (d.a === 'refund' && !confirm('Деньги вернутся игроку на баланс. Продолжить?')) return;
    try { await adminApi('withdrawal', { id: d.wd, action: d.a, reason }); } catch (e) { alert(e.message); }
    SCREENS.wd(status);
  });
};

// ---------- сверка пополнений с кошельками ----------
const PROBLEM = { not_credited: 'кошелёк получил, а мы не зачислили', credited_unpaid: 'мы зачислили, а кошелёк оплату не видит', amount: 'сумма не совпадает', error: 'не удалось спросить кошелёк' };
SCREENS.recon = async () => {
  body('<div class="muted pad">Спрашиваем кошельки о пополнениях за 7 дней…</div>');
  const r = await adminApi('recon');
  const rows = [...r.items].sort((a, b) => (b.problem ? 1 : 0) - (a.problem ? 1 : 0));
  body(`<div class="stats">${tile('Проверено', r.items.length, 'за 7 дней')}${tile('Расхождений', r.problems, r.problems ? 'разберите ниже' : 'всё сходится', r.problems ? 'bad' : 'good')}</div>
    <div class="panel">${rows.map((d) => `<div class="li"><div><b>${userLink(d.user, d.user)} · ${aUsd(d.amount)} $ · ${PROVIDER_NAMES[d.provider]}</b><span>${when(d.ts)} · у нас: ${STATUS[d.status] || d.status} · у кошелька: ${esc(d.provider_status || '—')}${d.provider_amount != null ? ` (${aUsd(d.provider_amount)} $)` : ''}</span>
      ${d.problem ? `<span class="warn">⚠ ${PROBLEM[d.problem]}${d.info ? `: ${esc(d.info)}` : ''}</span>` : ''}</div>${d.problem === 'not_credited' ? `<button class="mini add" data-credit="${esc(d.id)}">Зачислить</button>` : ''}</div>`).join('') || '<div class="muted pad">Пополнений не было</div>'}</div>`);
  bindUsers('recon');
  on('[data-credit]', async (d) => { if (!confirm('Зачислить пополнение игроку?')) return; await adminApi('credit', { id: d.credit }); SCREENS.recon(); });
};

// ---------- промокоды ----------
SCREENS.promo = async () => {
  const { items } = await adminApi('promos');
  body(`<div class="panel"><h3>Новый промокод</h3><input class="field" id="pcCode" maxlength="24" placeholder="Код (пусто — придумаем сами)" autocomplete="off">
      <div class="row2"><input class="field" id="pcAmt" inputmode="decimal" placeholder="Бонус, $"><input class="field" id="pcUses" inputmode="numeric" placeholder="Сколько игроков"></div>
      <div class="row2"><input class="field" id="pcDays" inputmode="numeric" placeholder="Срок, дней (пусто — бессрочно)"><input class="field" id="pcNote" maxlength="120" placeholder="Заметка: канал, акция"></div>
      <button class="big" id="pcGo">Создать</button><p class="note">Каждый игрок активирует код один раз в «Кошельке». Вывести бонус можно после оборота ставок (настройка «Отыгрыш бонусов»).</p><div id="pcMsg"></div></div>
    <div class="panel"><h3>Промокоды</h3>${items.map((p) => `<div class="li"><div><b>${esc(p.code)} · ${aUsd(p.amount)} $</b><span>использовано ${p.uses} из ${p.max_uses}${p.played ? ` · сыграли на деньги ${p.played}` : ''}${p.expires ? ` · до ${when(p.expires)}` : ''}${p.note ? ` · ${esc(p.note)}` : ''}</span></div>
      <button class="mini ${p.active ? '' : 'add'}" data-pc="${esc(p.code)}" data-on="${p.active ? 0 : 1}">${p.active ? 'Выключить' : 'Включить'}</button></div>`).join('') || '<div class="muted pad">Пока нет</div>'}</div>`);
  $('pcGo').onclick = async () => {
    try {
      const r = await adminApi('promo/create', { code: $('pcCode').value, amount: Number(String($('pcAmt').value).replace(',', '.')), maxUses: Number($('pcUses').value) || 1, days: Number($('pcDays').value) || 0, note: $('pcNote').value });
      await SCREENS.promo();
      say('pcMsg', `Создан код ${r.code}`);
    } catch (e) { say('pcMsg', e.message, true); }
  };
  on('[data-pc]', async (d) => { await adminApi('promo/toggle', { code: d.pc, active: d.on === '1' }); SCREENS.promo(); });
};

// ---------- экономика бустов и проверка отката ----------
SCREENS.boosts = async () => {
  const e = await adminApi('boosts');
  const NAME = { undo: 'Откат хода', hint: 'Подсветка', peek: 'Подсмотр' };
  const u = e.undo;
  const p2w = u.winRate != null && u.baseWinRate != null && u.games >= 20 && u.winRate - u.baseWinRate > 10;
  body(`<div class="stats">${tile('Продано бустов', `${aUsd(e.total)} $`, `${e.kinds.reduce((a, k) => a + k.count, 0)} шт`)}${tile('Доля в комиссии', pct(e.shareOfRake), 'цель 10–15%, больше 20% — красный флаг', e.shareOfRake > 20 ? 'bad' : e.shareOfRake > 15 ? 'warn' : 'good')}
      ${tile('Покупают бусты', pct(e.buyersPct), `${e.buyers} из ${e.paidPlayers} платных игроков`)}</div>
    <div class="panel"><h3>По видам</h3>${e.kinds.map((k) => `<div class="li"><div><b>${NAME[k.kind] || k.kind}</b><span>${k.count} шт · средняя цена ${aUsd(Math.round(k.avg))} $ · сутки ${aUsd(k.day)} · неделя ${aUsd(k.week)}</span></div><em>${aUsd(k.sum)} $</em></div>`).join('') || '<div class="muted pad">Бустов ещё не покупали</div>'}</div>
    <div class="panel"><h3>Откат хода: помогает ли выигрывать</h3><div class="kv"><span>Партий с откатом</span><b>${u.games}</b><span>Побед в них</span><b>${pct(u.winRate)}</b><span>Побед без отката</span><b>${pct(u.baseWinRate)} (${u.baseGames} партий)</b>
      <span>Итог игроков в партиях с откатом</span><b>${aUsd(u.net)} $</b><span>Заплачено за откаты</span><b>${aUsd(u.paid)} $</b></div>
      <p class="note ${p2w ? 'warn' : ''}">${u.games < 20 ? 'Мало данных: выводы делать рано.' : p2w ? '⚠ С откатом выигрывают заметно чаще — похоже на pay-to-win. Поднимите цену или уменьшите лимит.' : 'Откат не даёт заметного преимущества.'}</p></div>
    <div class="panel"><h3>Цена по банку стола</h3>${e.byTier.map((t) => `<div class="li"><div><b>банк ${aUsd(t.pot)} $ · ${NAME[t.kind] || t.kind}</b><span>${t.c} шт</span></div><em>${aUsd(Math.round(t.avg))} $</em></div>`).join('') || '<div class="muted pad">Нет данных</div>'}</div>`);
};

// ---------- игроки ----------
const USER_FILTERS = [['all', 'Все'], ['new', 'Новые'], ['balance', 'С деньгами'], ['flagged', 'Тревоги'], ['kyc', 'KYC'], ['watch', 'Наблюдение'], ['frozen', 'Заморожены'], ['banned', 'Баны']];
const badgesOf = (u) => `${u.banned ? '<i class="tag bad">бан</i>' : ''}${u.frozen ? '<i class="tag bad">заморожен</i>' : ''}${u.flagged ? '<i class="tag warn">тревога</i>' : ''}${u.watch ? '<i class="tag warn">наблюдение</i>' : ''}${u.kyc === 'approved' ? '<i class="tag ok">KYC ✓</i>' : u.kyc === 'pending' ? '<i class="tag warn">KYC ждёт</i>' : ''}`;
SCREENS.users = async (arg = {}) => {
  const filter = arg.filter || 'all';
  const q = arg.q || '';
  const { items } = await adminApi('users', { q, filter, limit: 100 });
  body(`<input class="field" id="uq" placeholder="Имя или Telegram-id" value="${esc(q)}" enterkeyhint="search"><div class="chips flt" id="uf">${USER_FILTERS.map(([k, t]) => `<button data-v="${k}" class="${k === filter ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div class="panel">${items.map((u) => `<div class="li click" data-user="${u.id}"><div><b>${esc(u.name || u.id)} <span class="tags">${badgesOf(u)}</span></b><span>${u.id} · партий ${u.games} · оборот ${aUsd(u.turnover)} · итог ${u.net >= 0 ? '+' : '−'}${aUsd(Math.abs(u.net))} · был ${ago(u.lastSeen)} назад</span></div><em>${aUsd(u.balance + u.held)} $</em></div>`).join('') || '<div class="muted pad">Не найдено</div>'}</div>`);
  $('uq').onchange = () => SCREENS.users({ filter, q: $('uq').value });
  on('#uf button', (d) => SCREENS.users({ filter: d.v, q: $('uq').value }));
  on('[data-user]', (d) => showAdmin('user', { id: Number(d.user), from: 'users' }));
};
SCREENS.kyc = () => SCREENS.users({ filter: 'kyc' });

const KYC_NAME = { none: 'не проходил', pending: 'документы на проверке', approved: 'пройдена', rejected: 'отклонена', more: 'запрошены документы' };
const SANCTION_NAME = { warn: 'Предупреждение', limit: 'Лимит ставки', noboost: 'Запрет бустов', tempban: 'Временный бан', ban: 'Бан', clear: 'Сняты ограничения' };
const OP_NAME = { 'balance.debit': 'Списание', 'balance.credit': 'Начисление', 'user.ban': 'Бан', 'user.unban': 'Разбан', 'user.edit': 'Правка', 'user.kyc': 'KYC', settings: 'Настройки', kill: 'Пауза всего', 'data.wipe': 'Очистка данных', 'data.export': 'Резервная копия', 'data.restore': 'Откат базы', 'game.cancel': 'Отмена партии', 'deposit.manualCredit': 'Ручное зачисление' };
const opName = (op) => OP_NAME[op] || (op.startsWith('sanction.') ? `Санкция: ${SANCTION_NAME[op.slice(9)] || op}` : op.startsWith('withdrawal.') ? `Вывод: ${op.slice(11)}` : op.startsWith('table.') ? `Стол: ${op.slice(6)}` : op);

SCREENS.user = async ({ id, tab = 'tx' } = {}) => {
  const d = await adminApi('user', { id });
  const u = d.user;
  const lists = {
    tx: ['Операции', d.tx.map((t) => `<div class="li"><div><b>${KIND[t.kind] || t.kind}</b><span>${when(t.ts)}${t.ref && !/^[a-z0-9]{6,}:/i.test(t.ref) ? ` · ${esc(t.ref)}` : ''}</span></div><em class="${t.amount >= 0 ? 'plus' : 'minus'}">${t.amount >= 0 ? '+' : '−'}${aUsd(Math.abs(t.amount))}</em></div>`)],
    games: ['Партии', d.games.map((g) => `<div class="li"><div><b>${g.status === 'cancelled' ? 'отменена' : g.place === -1 ? 'ничья' : g.place === 0 ? 'победа' : g.place === g.n - 1 ? 'дурак' : `${g.place + 1} место`} · ${g.n} игр.</b><span>${when(g.ts)} · ставка ${aUsd(g.stake)}</span></div><em class="${g.prize - g.stake >= 0 ? 'plus' : 'minus'}">${aUsd(g.prize - g.stake)}</em></div>`)],
    boosts: ['Бусты', d.boosts.map((b) => `<div class="li"><div><b>${{ undo: 'Откат', hint: 'Подсветка', peek: 'Подсмотр' }[b.kind]}</b><span>${when(b.ts)}</span></div><em>${aUsd(b.price)}</em></div>`)],
    ips: ['IP и связи', [...d.ips.map((i) => `<div class="li"><div><b>${esc(i.ip)}</b><span>${when(i.first)} — ${when(i.last)} · ${i.hits} входов</span></div>${i.others ? `<em class="minus">ещё ${i.others}</em>` : ''}</div>`),
      ...d.linked.map((l) => `<div class="li"><div>${userLink(l.id, l.name)}<span>общий IP ${esc(l.ip)}</span></div></div>`)]],
    alerts: ['Тревоги', d.alerts.map((a) => `<div class="li"><div><b>${a.rule}</b><span>${when(a.ts)} · ${esc(a.info)} · ${a.status === 'open' ? 'открыта' : 'закрыта'}</span></div></div>`)],
    complaints: ['Жалобы', d.complaints.map((c) => `<div class="li"><div><b>${esc(c.reason)} от ${esc(c.author_name || c.author)}</b><span>${when(c.ts)}${c.text ? ` · «${esc(c.text)}»` : ''}</span></div></div>`)],
    sanctions: ['Санкции', d.sanctions.map((s) => `<div class="li"><div><b>${SANCTION_NAME[s.kind] || s.kind}</b><span>${when(s.ts)}${s.note ? ` · ${esc(s.note)}` : ''}</span></div></div>`)],
    tickets: ['Обращения', d.tickets.map((t) => `<div class="li click" data-ticket="${t.id}"><div><b>№${t.id} · ${t.status}</b><span>${when(t.updated)} · ${esc(t.last)}</span></div></div>`)],
    audit: ['Аудит', d.audit.map((a) => `<div class="li"><div><b>${opName(a.op)}</b><span>${when(a.ts)} · ${esc(a.actor_name)}${a.note ? ` · ${esc(a.note)}` : ''}</span></div></div>`)],
  };
  body(`<div class="panel ucard"><h3>${esc(u.name || u.id)} · ${u.id}</h3><div class="tags">${badgesOf({ ...u, banned: u.banned || u.ban_until > Date.now(), flagged: d.alerts.some((a) => a.status === 'open') })}</div>
      <div class="kv"><span>Баланс</span><b>${aUsd(u.balance)} $</b><span>В ставках</span><b>${aUsd(u.held)} $</b><span>Пополнил / вывел</span><b>${aUsd(u.deposited)} / ${aUsd(u.withdrawn)} $</b><span>Оборот / итог игр</span><b>${aUsd(u.turnover)} / ${u.net >= 0 ? '+' : '−'}${aUsd(Math.abs(u.net))} $</b>
        <span>Партий / побед</span><b>${u.games} / ${u.wins}</b><span>Бонусы получил</span><b>${aUsd(u.bonus)} $</b><span>Регистрация</span><b>${when(u.created)}</b><span>Был в игре</span><b>${ago(u.last_seen)} назад</b>
        <span>Верификация</span><b>${KYC_NAME[u.kyc] || u.kyc}</b><span>18+</span><b>${u.adult ? 'да' : 'нет'}</b><span>Предупреждений</span><b>${u.warns}</b>${u.max_stake ? `<span>Лимит ставки</span><b>${aUsd(u.max_stake)} $</b>` : ''}${u.no_boosts ? '<span>Бусты</span><b>запрещены</b>' : ''}${u.ban_until > Date.now() ? `<span>Бан до</span><b>${when(u.ban_until)}</b>` : ''}</div>
      <textarea class="field area small" id="uNote" maxlength="500" placeholder="Заметка об игроке (видят только админы)">${esc(u.note)}</textarea>
      <div class="acts wrap"><button class="mini" id="uNoteSave">Сохранить заметку</button><button class="mini ${u.watch ? 'add' : ''}" id="uWatch">${u.watch ? '👁 На наблюдении' : 'Наблюдать'}</button><button class="mini ${u.frozen ? 'add' : ''}" id="uFreeze">${u.frozen ? '🧊 Разморозить' : 'Заморозить'}</button><button class="mini" id="uFlag">Отметить в антифрод</button></div><div id="uMsg"></div></div>
    <div class="panel"><h3>Верификация (KYC)</h3><p class="note">${KYC_NAME[u.kyc]}${u.kyc_note ? ` · ${esc(u.kyc_note)}` : ''}. Документы игрок присылает боту — они в разделе «Поддержка».</p>
      <div class="acts wrap"><button class="mini add" data-kyc="approved">Одобрить</button><button class="mini" data-kyc="more">Нужны ещё</button><button class="mini" data-kyc="rejected">Отклонить</button></div></div>
    <div class="panel"><h3>Санкции</h3><div class="acts wrap"><button class="mini" data-sn="warn">Предупредить</button><button class="mini" data-sn="limit">Лимит ставки</button><button class="mini" data-sn="noboost">Запрет бустов</button><button class="mini" data-sn="tempban">Бан на время</button>
      <button class="mini ${u.banned ? 'add' : ''}" id="ban">${u.banned ? 'Разбанить' : 'Бан навсегда'}</button><button class="mini add" data-sn="clear">Снять всё</button></div><p class="note">Игрок получает сообщение от бота о каждой санкции.</p></div>
    ${can('money') ? `<div class="panel"><h3>Изменить баланс</h3><input class="field" id="adjAmt" inputmode="decimal" autocomplete="off" placeholder="Сумма, $"><input class="field" id="adjNote" maxlength="120" autocomplete="off" placeholder="Причина — обязательно (видна в истории игрока)">
      <div class="row3"><button class="big ghost" id="adjDebit">Списать</button><button class="big ghost" id="adjAll">Списать всё</button><button class="big ghost" id="adjCredit">Начислить</button></div>
      <p class="note">Списать можно только свободный баланс; деньги в текущих ставках не трогаются. Крупное начисление — с кодом из бота.</p><div id="adjMsg"></div></div>` : ''}
    <div class="chips flt" id="uTabs">${Object.entries(lists).map(([k, [t, rows]]) => `<button data-v="${k}" class="${k === tab ? 'on' : ''}">${t}${rows.length ? ` ${rows.length}` : ''}</button>`).join('')}</div>
    <div class="panel">${lists[tab][1].join('') || '<div class="muted pad">Пусто</div>'}</div>
    ${staff().owner ? '<div class="panel"><h3>Данные игрока</h3><div class="acts wrap"><button class="mini" data-uw="stats">Сбросить статистику</button><button class="mini" data-uw="history">Очистить историю операций</button><button class="mini" data-uw="flags">Снять тревоги и жалобы</button><button class="mini danger" data-uw="delete">Удалить аккаунт</button></div><p class="note">Баланс не меняется. Удалить можно только пустой аккаунт. Нужен код из бота.</p></div>' : ''}`);
  const again = (t = tab) => SCREENS.user({ id, tab: t });
  const act = async (fn, ok) => { try { await fn(); await again(); say('uMsg', ok); } catch (e) { say('uMsg', e.message, true); } };
  bindUsers('user');
  on('#uTabs button', (x) => again(x.v));
  on('[data-ticket]', (x) => showAdmin('ticket', { id: Number(x.ticket) }));
  $('uNoteSave').onclick = () => act(() => adminApi('user/edit', { id, patch: { note: $('uNote').value } }), 'Заметка сохранена');
  $('uWatch').onclick = () => act(() => adminApi('user/edit', { id, patch: { watch: !u.watch } }), u.watch ? 'Снят с наблюдения' : 'Под наблюдением: его выводы будут ждать проверки');
  $('uFreeze').onclick = () => act(() => adminApi('user/edit', { id, patch: { frozen: !u.frozen } }), u.frozen ? 'Разморожен' : 'Заморожен: не может играть и выводить');
  $('uFlag').onclick = async () => { const note = await askText('Что подозрительно?', 'например: мультиаккаунт'); if (note != null) act(() => adminApi('flag', { id, note }), 'Отмечен в антифроде'); };
  $('ban').onclick = async () => { const note = u.banned ? '' : await askText('Причина бана (запишется в журнал):', ''); if (note == null) return; act(() => adminApi('ban', { id, banned: !u.banned, note }), u.banned ? 'Разбанен' : 'Забанен'); };
  on('[data-kyc]', async (x) => { const note = x.kyc === 'approved' ? '' : await askText('Комментарий игроку:', x.kyc === 'more' ? 'Пришлите селфи с паспортом' : 'Документы не читаются'); if (note == null) return; act(() => adminApi('kyc', { id, status: x.kyc, note }), 'Статус верификации изменён, игроку отправлено сообщение'); });
  on('[data-sn]', async (x) => {
    let value = 0;
    if (x.sn === 'limit') { const v = await askText('Максимальная ставка, $ (0 — без лимита):', '1'); if (v == null) return; value = Number(String(v).replace(',', '.')); }
    if (x.sn === 'tempban') { const v = await askText('На сколько часов?', '24'); if (v == null) return; value = Number(v); }
    const note = x.sn === 'clear' ? '' : await askText('Причина (увидит игрок):', ''); if (note == null) return;
    act(() => adminApi('sanction', { id, kind: x.sn, value, note }), `${SANCTION_NAME[x.sn]}: готово`);
  });
  if ($('adjDebit')) {
    const adjust = async (dir, all = false) => {
      const amount = Number(String($('adjAmt').value).replace(',', '.'));
      if (!all && !(amount > 0)) return say('adjMsg', 'Укажите сумму', true);
      if (!$('adjNote').value.trim()) return say('adjMsg', 'Укажите причину', true);
      if (!confirm(`${dir === 'debit' ? 'Списать' : 'Начислить'} ${all ? `весь баланс ${aUsd(u.balance)}` : aUsd(Math.round(amount * 1e6))} $ — ${u.name || u.id}?`)) return;
      try { const r = await adminApi('adjust', { id, dir, amount, all, note: $('adjNote').value }); await again(); say('adjMsg', `${dir === 'debit' ? 'Списано' : 'Начислено'} ${aUsd(r.amount)} $, на балансе ${aUsd(r.balance)} $`); } catch (e) { say('adjMsg', e.message, true); }
    };
    $('adjDebit').onclick = () => adjust('debit');
    $('adjAll').onclick = () => adjust('debit', true);
    $('adjCredit').onclick = () => adjust('credit');
  }
  on('[data-uw]', async (x) => {
    const text = { stats: 'Сбросить статистику игрока?', history: 'Удалить историю операций игрока? Баланс останется.', flags: 'Снять все тревоги, жалобы, заморозку и наблюдение?', delete: 'Удалить аккаунт игрока навсегда?' }[x.uw];
    if (!confirm(text)) return;
    try { await adminApi('user/wipe', { id, what: x.uw }); if (x.uw === 'delete') showAdmin('users'); else again(); } catch (e) { say('uMsg', e.message, true); }
  });
};

// ---------- жалобы ----------
const REASON = { abuse: 'оскорбления', cheat: 'нечестная игра', spam: 'спам', other: 'другое' };
SCREENS.complaints = async (status = 'open') => {
  const { items } = await adminApi('complaints', { status });
  body(`${aSeg('cSeg', [['open', 'Открытые'], ['all', 'Все']], status)}
    <div class="panel">${items.map((c) => `<div class="li col"><div><b>На ${userLink(c.user, c.user_name)} · ${REASON[c.reason] || esc(c.reason)}</b><span>от ${esc(c.author_name || c.author)} · ${when(c.ts)} · ${c.ref === 'чат' ? 'общий чат' : 'за столом'} · всего жалоб на игрока: ${c.total}</span>
      ${c.text ? `<span class="quote">${esc(c.text)}</span>` : ''}${c.resolution ? `<span>Решение: ${esc(c.resolution)}</span>` : ''}</div>
      ${c.status === 'open' ? `<div class="acts"><button class="mini add" data-cr="${c.id}">Закрыть</button></div>` : ''}</div>`).join('') || '<div class="muted pad">Жалоб нет</div>'}</div>
    <p class="note">Наказание — в карточке игрока (санкции). Здесь фиксируйте решение.</p>`);
  bindUsers('complaints');
  on('#cSeg button', (d) => SCREENS.complaints(d.v));
  on('[data-cr]', async (d) => { const r = await askText('Решение по жалобе:', 'предупреждение / не подтвердилась'); if (r == null) return; await adminApi('complaint/resolve', { id: Number(d.cr), resolution: r }); SCREENS.complaints(status); });
};

// ---------- поддержка ----------
SCREENS.support = async (status = 'open') => {
  const { items } = await adminApi('tickets', { status });
  body(`${aSeg('tSeg', [['open', 'Новые'], ['answered', 'Отвечены'], ['closed', 'Закрыты']], status)}
    <div class="panel">${items.map((t) => `<div class="li click" data-ticket="${t.id}"><div><b>№${t.id} · ${esc(t.name || t.user)}${t.kyc ? ' <i class="tag warn">документы</i>' : ''}</b><span>${ago(t.updated)} назад · ${esc(t.last)}</span></div></div>`).join('') || '<div class="muted pad">Обращений нет</div>'}</div>
    <p class="note">Игроки пишут боту — сообщения попадают сюда, ответ уходит им в бота.${wallet?.bot ? ` Бот: @${esc(wallet.bot)}` : ''}</p>`);
  on('#tSeg button', (d) => SCREENS.support(d.v));
  on('[data-ticket]', (d) => showAdmin('ticket', { id: Number(d.ticket) }));
};

SCREENS.ticket = async ({ id }) => {
  const { ticket: t, messages, replies } = await adminApi('ticket', { id });
  body(`<div class="panel"><h3>№${t.id} · ${userLink(t.user, t.name)} · баланс ${aUsd(t.balance || 0)} $ · KYC: ${KYC_NAME[t.kyc] || t.kyc}</h3>
      <div class="tmsgs">${messages.map((m) => `<div class="tmsg ${m.admin ? 'mine' : ''}"><span>${when(m.ts)}</span>${m.file ? `<div class="tfile" data-file="${esc(m.file)}" data-kind="${esc(m.kind)}">Загружаем файл…</div>` : ''}${m.text ? `<p>${esc(m.text)}</p>` : ''}</div>`).join('')}</div></div>
    <div class="panel"><div class="chips flt">${replies.map((r, i) => `<button data-tpl="${i}">${esc(r.slice(0, 28))}…</button>`).join('')}</div>
      <textarea class="field area" id="tText" maxlength="2000" placeholder="Ответ игроку…"></textarea>
      <div class="row2"><button class="big ghost" id="tSendClose">Ответить и закрыть</button><button class="big" id="tSend">Ответить</button></div><div id="tMsg"></div></div>
    ${t.kyc && can('players') ? '<div class="panel"><h3>Документы: верификация</h3><div class="acts wrap"><button class="mini add" data-kyc="approved">Одобрить KYC</button><button class="mini" data-kyc="more">Нужны ещё</button><button class="mini" data-kyc="rejected">Отклонить</button></div></div>' : ''}
    <button class="big ghost" id="tClose">Закрыть без ответа</button>`);
  bindUsers('support');
  on('[data-tpl]', (d) => { $('tText').value = replies[Number(d.tpl)]; });
  const send = async (close) => { try { await adminApi('ticket/reply', { id, text: $('tText').value, close }); showAdmin('support'); } catch (e) { say('tMsg', e.message, true); } };
  $('tSend').onclick = () => send(false);
  $('tSendClose').onclick = () => send(true);
  $('tClose').onclick = async () => { await adminApi('ticket/close', { id }); showAdmin('support'); };
  on('[data-kyc]', async (d) => { const note = d.kyc === 'approved' ? '' : await askText('Комментарий игроку:', ''); if (note == null) return; await adminApi('kyc', { id: t.user, status: d.kyc, note }); say('tMsg', 'Статус верификации изменён'); });
  // файлы игрока (паспорт, селфи) показываем только здесь, загружая через сервер
  document.querySelectorAll('[data-file]').forEach(async (el) => {
    try {
      const res = await fetch(`${window.CONFIG.SERVER_URL.replace(/\/$/, '')}/api/admin/file`, { method: 'POST', headers: { 'x-init-data': window.Telegram.WebApp.initData, 'content-type': 'application/json' }, body: JSON.stringify({ id: el.dataset.file }) });
      if (!res.ok) throw new Error();
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      el.innerHTML = blob.type.startsWith('image/') ? `<img src="${url}" alt="">` : `<a href="${url}" download>Скачать файл</a>`;
    } catch { el.textContent = 'Файл недоступен'; }
  });
};

// ---------- столы: живые, пауза, закрытие ----------
const TSTATUS = { lobby: 'ждут игроков', playing: 'идёт партия', over: 'партия окончена', paused: '⏸ на паузе' };
SCREENS.tables = async () => {
  const draw = async () => {
    const { items } = await adminApi('tables');
    if (screenEl.dataset.view !== 'admin' || !$('aBody')) return stopTimers();
    body(`<div class="stats">${tile('Столов', items.length)}${tile('Играют', items.filter((t) => t.status === 'playing').length)}${tile('В банках', `${aUsd(items.reduce((a, t) => a + (t.status === 'playing' ? t.pot : 0), 0))} $`)}</div>
      <div class="panel">${items.map((t) => `<div class="li col"><div><b>${TSTATUS[t.status] || t.status} · ${t.opts?.transfer ? 'переводной' : 'подкидной'} · ${t.opts?.deckSize} карт · ${t.opts?.stake ? `ставка ${aUsd(t.opts.stake)} $ · банк ${aUsd(t.pot)} $` : 'бесплатно'}</b>
        <span>${t.players.map((p) => `${userLink(p.id, p.name)}${p.gone ? ' (вылетел)' : ''}`).join(', ')}</span><span>стол ${esc(t.id)} · открыт ${ago(t.since)} назад${t.reason ? ` · ${esc(t.reason)}` : ''}</span></div>
        <div class="acts">${t.status === 'paused' ? `<button class="mini add" data-t="${t.id}" data-a="resume">Продолжить</button>` : `<button class="mini" data-t="${t.id}" data-a="pause">Пауза</button>`}<button class="mini danger" data-t="${t.id}" data-a="close">Закрыть</button></div></div>`).join('') || '<div class="muted pad">Сейчас никто не играет</div>'}</div>
      <p class="note">Пауза останавливает ходы и таймер. «Закрыть» отменяет партию, возвращает все ставки и выводит игроков; причину они увидят.</p>`);
    bindUsers('tables');
    on('[data-t]', async (d) => {
      const reason = d.a === 'resume' ? '' : await askText(d.a === 'close' ? 'Закрыть стол и вернуть ставки? Причина для игроков:' : 'Причина паузы для игроков:', 'проверка жалобы');
      if (reason == null) return;
      try { await adminApi('table', { id: d.t, action: d.a, reason }); } catch (e) { alert(e.message); }
      draw();
    });
  };
  await draw();
  aTimer = setInterval(() => draw().catch(() => {}), 6000);
};

// ---------- партии ----------
SCREENS.games = async (arg = {}) => {
  const { items } = await adminApi('games', { user: arg.user || 0, limit: 60 });
  const place = (p, n) => (p === -1 ? 'ничья' : p === 0 ? '🥇' : p === n - 1 ? '🤡' : `${p + 1}`);
  body(`<input class="field" id="gUser" inputmode="numeric" placeholder="Telegram-id игрока (пусто — все)" value="${arg.user || ''}">
    <div class="panel">${items.map((g) => `<div class="li col"><div><b>${when(g.ts)} · ${g.status === 'cancelled' ? 'отменена' : g.pot ? `банк ${aUsd(g.pot)} $ · комиссия ${aUsd(g.rake)}` : 'бесплатная'}${g.suspicious ? ' <i class="tag bad">подозрительная</i>' : ''}</b>
      <span>${g.players.map((p) => `${place(p.place, p.n)} ${userLink(p.user, p.name)}${p.prize ? ` +${aUsd(p.prize)}` : ''}`).join(' · ')}</span>
      ${g.boosts.length ? `<span>бусты: ${g.boosts.map((b) => `${{ undo: 'откат', hint: 'подсветка', peek: 'подсмотр' }[b.kind]} (${aUsd(b.price)})`).join(', ')}</span>` : ''}
      ${g.seed ? `<span class="muted">честность: <button class="ulink" data-seed="${esc(g.seed)}" data-commit="${esc(g.commit_hash)}">проверить зерно</button></span>` : ''}</div></div>`).join('') || '<div class="muted pad">Партий нет</div>'}</div>`);
  bindUsers('games');
  $('gUser').onchange = () => SCREENS.games({ user: Number($('gUser').value) || 0 });
  on('[data-seed]', async (d, el) => { el.textContent = (await fairSha(d.seed)) === d.commit ? '✓ отпечаток совпадает' : '✗ не совпадает!'; });
};

// ---------- честность раздач ----------
SCREENS.rng = async () => {
  body('<div class="panel"><p class="note">Каждая партия раздаётся из случайного зерна: игроки видят его отпечаток до партии и само зерно после, и могут проверить раздачу кнопкой «🔒 Проверить раздачу». Здесь — статистическая проверка тасовки.</p><button class="big" id="rngGo">Запустить проверку</button></div><div id="rngOut"></div>');
  $('rngGo').onclick = async () => {
    $('rngGo').disabled = true;
    $('rngOut').innerHTML = '<div class="muted pad">Тасуем 3000 колод и проверяем последние партии…</div>';
    try {
      const r = await adminApi('rng');
      const verdict = (p) => (p < 0.01 ? '<b class="minus">подозрительно</b>' : '<b class="plus">норма</b>');
      $('rngOut').innerHTML = `<div class="panel"><h3>Синтетика: ${r.synthetic.decks} колод</h3><div class="kv"><span>Первая карта (χ² ${r.synthetic.firstCard.chi2}, p=${r.synthetic.firstCard.p})</span>${verdict(r.synthetic.firstCard.p)}
        <span>Масть козыря (χ² ${r.synthetic.trumpSuit.chi2}, p=${r.synthetic.trumpSuit.p})</span>${verdict(r.synthetic.trumpSuit.p)}</div></div>
        <div class="panel"><h3>Настоящие партии: ${r.real.games}</h3><div class="kv"><span>Масть козыря ♠♥♦♣: ${r.real.trumpSuit.counts.join(' / ')} (p=${r.real.trumpSuit.p})</span>${r.real.games >= 40 ? verdict(r.real.trumpSuit.p) : '<b>мало данных</b>'}
        <span>Отпечаток не совпал с зерном</span><b class="${r.real.commitMismatch ? 'minus' : 'plus'}">${r.real.commitMismatch}</b></div><p class="note">${esc(r.note)}</p></div>`;
    } catch (e) { $('rngOut').innerHTML = `<div class="err">${esc(e.message)}</div>`; }
    $('rngGo').disabled = false;
  };
};

// ---------- антифрод ----------
SCREENS.fraud = async (status = 'open') => {
  const r = await adminApi('alerts', { status });
  body(`${aSeg('fSeg', [['open', 'Открытые'], ['all', 'Все']], status)}
    <div class="panel"><h3>Тревоги</h3>${r.items.map((a) => `<div class="li col"><div><b>${esc(a.ruleName)} · ${userLink(a.user, a.name)}${a.frozen ? ' <i class="tag bad">заморожен</i>' : ''}</b><span>${when(a.ts)} · ${esc(a.info)}</span>${a.note ? `<span>Решение: ${esc(a.note)}</span>` : ''}</div>
      ${a.status === 'open' ? `<div class="acts"><button class="mini" data-al="${a.id}">Закрыть</button>${a.frozen ? `<button class="mini add" data-al="${a.id}" data-unfreeze="1">Закрыть и разморозить</button>` : ''}</div>` : ''}</div>`).join('') || '<div class="muted pad">Тревог нет</div>'}</div>
    <div class="panel"><h3>Подозрительно часто выигрывают (≥20 платных партий, ≥75% побед)</h3>${r.winners.map((w) => `<div class="li"><div>${userLink(w.user, w.name)}<span>${w.wins} из ${w.games} побед</span></div><em class="${w.net >= 0 ? 'plus' : 'minus'}">${aUsd(w.net)} $</em></div>`).join('') || '<div class="muted pad">Нет</div>'}</div>
    <div class="panel"><h3>Общие IP (30 дней)</h3>${r.sharedIps.map((x) => `<div class="li"><div><b>${esc(x.ip)} · ${x.users} акк.</b><span>${String(x.ids).split(',').map((id) => userLink(id, id)).join(', ')}</span></div></div>`).join('') || '<div class="muted pad">Нет</div>'}</div>
    <p class="note">Пороги и автозаморозка по каждому правилу — в «Настройках». Один кошелёк на несколько аккаунтов невозможен: выплаты идут на Telegram-аккаунт игрока.</p>`);
  bindUsers('fraud');
  on('#fSeg button', (d) => SCREENS.fraud(d.v));
  on('[data-al]', async (d) => { const note = await askText('Решение:', 'проверил, всё честно'); if (note == null) return; await adminApi('alert/resolve', { id: Number(d.al), note, unfreeze: d.unfreeze === '1' }); SCREENS.fraud(status); });
};

// ---------- журнал действий ----------
SCREENS.audit = async (q = '') => {
  const { items } = await adminApi('audit', { q, limit: 200 });
  const short = (x) => { try { const v = JSON.parse(x); return v == null ? '' : JSON.stringify(v).slice(0, 200); } catch { return ''; } };
  body(`<input class="field" id="aq" placeholder="Поиск: id игрока, действие, оператор" value="${esc(q)}">
    <div class="panel">${items.map((a) => `<div class="li col"><div><b>${opName(a.op)}${a.target ? ` · ${/^\d+$/.test(a.target) ? userLink(a.target, a.target) : esc(a.target)}` : ''}</b><span>${when(a.ts)} · ${esc(a.actor_name || a.actor)}${a.note ? ` · ${esc(a.note)}` : ''}</span>
      ${short(a.before) || short(a.after) ? `<span class="mono">было: ${esc(short(a.before) || '—')}<br>стало: ${esc(short(a.after) || '—')}</span>` : ''}</div></div>`).join('') || '<div class="muted pad">Пусто</div>'}</div>`);
  bindUsers('audit');
  $('aq').onchange = () => SCREENS.audit($('aq').value);
};

// ---------- касса ----------
const TOPUP_STATUS = { pending: 'ждёт оплату', paid: 'оплачено', expired: 'истёк' };
SCREENS.cash = async () => {
  const d = await adminApi('topups');
  const usdt = (w) => (w?.balances || []).find((b) => b.asset === 'USDT');
  const owed = d.liabilities.balance + d.liabilities.held;
  const total = Object.values(d.wallets).reduce((a, w) => a + Math.round((usdt(w)?.available || 0) * 1e6), 0);
  const conn = Object.keys(PROVIDER_NAMES).filter((k) => d.wallets[k]?.connected);
  let provider = conn[0];
  body(`<div class="stats">${tile('На кошельках', `${aUsd(total)} $`, 'USDT, доступно')}${tile('Должны игрокам', `${aUsd(owed)} $`, `в ставках ${aUsd(d.liabilities.held)}`)}${tile('Запас', `${aUsd(total - owed)} $`, total >= owed ? 'выплаты покрыты' : 'не хватит на все выводы!', total >= owed ? 'good' : 'bad')}</div>
    <div class="panel"><h3>Кошельки приложения</h3>${Object.keys(PROVIDER_NAMES).map((k) => { const w = d.wallets[k]; return `<div class="li"><div><b>${PROVIDER_NAMES[k]}</b>${!w?.connected ? '<span class="warn">не подключён</span>' : !w.ok ? `<span class="warn">${esc(w.error)}</span>` : `<span>доступно для выплат${w.mode === 'legacy' ? ' · старый API' : ''}</span>`}</div><em>${w?.ok ? `${aUsd(Math.round((usdt(w)?.available || 0) * 1e6))} $` : '—'}</em></div>`; }).join('')}</div>
    <div class="panel"><h3>Пополнить баланс приложения</h3>${conn.length ? `${aSeg('tpProv', conn.map((k) => [k, PROVIDER_NAMES[k]]), provider)}
      <input class="field" id="tpAmt" inputmode="decimal" autocomplete="off" placeholder="Сумма, $ (USDT)"><div class="chips pick">${[10, 50, 100, 500].map((v) => `<button data-tp="${v}">${v}</button>`).join('')}</div>
      <button class="big" id="tpGo">Создать счёт и оплатить</button><p class="note">Счёт от вашего приложения: оплатите его из своего кошелька — деньги придут на баланс приложения, откуда бот платит выводы. Игрокам ничего не зачисляется.</p>` : '<div class="muted pad">Сначала подключите кошелёк (токен в секретах GitHub).</div>'}<div id="tpMsg"></div></div>
    <div class="panel"><h3>Пополнения приложения</h3>${d.items.map((t) => `<div class="li"><div><b>${aUsd(t.amount)} $ · ${PROVIDER_NAMES[t.provider] || t.provider}</b><span>${when(t.ts)} · ${TOPUP_STATUS[t.status] || t.status}</span></div>${t.status === 'pending' ? `<div class="acts"><button class="mini" data-tpopen="${esc(t.url)}">Оплатить</button><button class="mini add" data-tpcheck="${esc(t.id)}">Проверить</button></div>` : ''}</div>`).join('') || '<div class="muted pad">Пока не было</div>'}</div>`);
  on('#tpProv button', (x, el) => { provider = x.v; document.querySelectorAll('#tpProv button').forEach((b) => b.classList.toggle('on', b === el)); });
  on('[data-tp]', (x) => { $('tpAmt').value = x.tp; });
  on('[data-tpopen]', (x) => x.tpopen && openPay(x.tpopen));
  on('[data-tpcheck]', async (x) => { try { await adminApi('topup/check', { id: x.tpcheck }); } catch (e) { return alert(e.message); } SCREENS.cash(); });
  if ($('tpGo')) $('tpGo').onclick = async () => {
    const amount = Number(String($('tpAmt').value).replace(',', '.'));
    if (!(amount > 0)) return say('tpMsg', 'Укажите сумму', true);
    try { const t = await adminApi('topup', { provider, amount }); if (t.url) openPay(t.url); await SCREENS.cash(); } catch (e) { say('tpMsg', e.message, true); }
  };
};

// ---------- каналы ----------
SCREENS.chan = async () => {
  const { cfg } = await adminApi('summary');
  const sub = structuredClone(cfg.subscribe);
  const save = async (next, ok) => { try { await adminApi('settings', { patch: { subscribe: next } }); await SCREENS.chan(); say('chMsg', ok); } catch (e) { say('chMsg', e.message, true); } };
  body(`<div class="panel"><label class="sw"><input type="checkbox" id="chReq" ${sub.required ? 'checked' : ''}><span>Обязательная подписка включена</span></label>
      <p class="note">Без подписки на все каналы ниже игрок не сядет за стол и не сможет писать в общий чат. Бот должен быть администратором каждого канала, иначе подписку не проверить (тогда пускаем всех).</p></div>
    <div class="panel"><h3>Каналы</h3>${sub.channels.map((c, i) => `<div class="li col"><div><b>${esc(c.title || c.chat)}</b><span>${esc(c.chat)}${c.url ? ` · ${esc(c.url)}` : ''}</span><span class="chk" id="chk${i}">проверяем…</span></div>
      <div class="acts"><input class="field small" data-title="${i}" value="${esc(c.title)}" maxlength="64" placeholder="Название на кнопке"><button class="mini" data-up="${i}" ${i ? '' : 'disabled'}>↑</button><button class="mini" data-del="${i}">Убрать</button></div></div>`).join('') || '<div class="muted pad">Каналов нет — подписка не требуется</div>'}
      ${sub.channels.length ? '<button class="big ghost" id="chTitles">Сохранить названия</button>' : ''}</div>
    <div class="panel"><h3>Добавить канал</h3><input class="field" id="chNew" autocomplete="off" placeholder="@username или https://t.me/username"><button class="big" id="chAdd">Добавить</button>
      <p class="note">Подходит публичный канал. Закрытый можно указать по id вида -100…, но кнопки «Открыть» у него не будет.</p></div><div id="chMsg"></div>`);
  sub.channels.forEach(async (c, i) => {
    try { const r = await adminApi('channel/probe', { chat: c.chat }); const el = $(`chk${i}`); if (el) { el.textContent = r.ok ? `✓ бот админ, подписка проверяется${r.title ? ` · «${r.title}»` : ''}` : `⚠ ${r.error}`; el.className = `chk ${r.ok ? 'good' : 'warn'}`; } } catch { /* нет ответа */ }
  });
  $('chReq').onchange = () => save({ ...sub, required: $('chReq').checked }, $('chReq').checked ? 'Подписка обязательна' : 'Подписка больше не требуется');
  on('[data-del]', (d) => confirm('Убрать канал из обязательных?') && save({ ...sub, channels: sub.channels.filter((_, i) => i !== Number(d.del)) }, 'Канал убран'));
  on('[data-up]', (d) => { const i = Number(d.up); const list = [...sub.channels]; [list[i - 1], list[i]] = [list[i], list[i - 1]]; save({ ...sub, channels: list }, 'Порядок сохранён'); });
  if ($('chTitles')) $('chTitles').onclick = () => save({ ...sub, channels: sub.channels.map((c, i) => ({ ...c, title: document.querySelector(`[data-title="${i}"]`).value.trim().slice(0, 64) })) }, 'Названия сохранены');
  $('chAdd').onclick = async () => {
    try {
      const { channel } = await adminApi('channel/parse', { input: $('chNew').value });
      if (sub.channels.some((c) => c.chat.toLowerCase() === channel.chat.toLowerCase())) return say('chMsg', 'Этот канал уже в списке', true);
      if (!channel.ok && !confirm(`${channel.error}\n\nВсё равно добавить?`)) return;
      await save({ ...sub, channels: [...sub.channels, { chat: channel.chat, url: channel.url || (channel.username ? `https://t.me/${channel.username}` : ''), title: (channel.title || '').slice(0, 64) }] }, 'Канал добавлен');
    } catch (e) { say('chMsg', e.message, true); }
  };
};

// ---------- рассылка и автоуведомления ----------
const BC_STATUS = { running: 'идёт', done: 'завершена', cancelled: 'остановлена' };
SCREENS.bc = async () => {
  const [{ cfg }, { job }] = await Promise.all([adminApi('summary'), adminApi('broadcast/status')]);
  const n = cfg.notify;
  body(`<div class="panel"><h3>Рассылка всем игрокам</h3><textarea class="field area" id="bcText" maxlength="3500" placeholder="Текст сообщения от бота…"></textarea>
      <label class="sw"><input type="checkbox" id="bcBtn" checked><span>Кнопка «🃏 Играть» под сообщением</span></label>
      <div class="row2"><button class="big ghost" id="bcTest">Отправить себе</button><button class="big" id="bcGo">Разослать всем</button></div>
      <p class="note">Получат все, кто открывал игру и не заблокировал бота (кроме забаненных). Пачками по 25 в секунду. Сначала проверьте текст на себе.</p><div id="bcMsg"></div></div>
    <div class="panel" id="bcJob" hidden></div>
    <div class="panel"><h3>Автоуведомления от бота</h3>${[['join', 'Кто-то сел за ваш стол'], ['start', 'Игра началась'], ['again', 'Новая партия начнётся через 15 секунд']].map(([k, t]) => `<label class="sw"><input type="checkbox" data-n="${k}" ${n[k] ? 'checked' : ''}><span>${t}</span></label>`).join('')}
      <p class="note">Приходят только тем, кто свернул или закрыл игру, с кнопкой «Открыть стол».</p><div id="nMsg"></div></div>`);
  const paintJob = (j) => {
    const box = $('bcJob');
    if (!box) return clearInterval(bcTimer);
    if (!j) return void (box.hidden = true);
    box.hidden = false;
    const p = j.total ? Math.min(100, Math.round(((j.sent + j.failed) / j.total) * 100)) : 100;
    box.innerHTML = `<h3>Последняя рассылка · ${BC_STATUS[j.status] || j.status}</h3><p class="quote"></p><div class="prog"><i style="width:${p}%"></i></div>
      <div class="kv"><span>Доставлено</span><b>${j.sent}</b><span>Не доставлено (бот заблокирован или не запущен)</span><b>${j.failed}</b><span>Всего игроков</span><b>${j.total}</b><span>Начата</span><b>${when(j.started)}</b></div>${j.status === 'running' ? '<button class="big ghost" id="bcStop">Остановить</button>' : ''}`;
    box.querySelector('.quote').textContent = j.text.length > 160 ? `${j.text.slice(0, 160)}…` : j.text;
    if ($('bcStop')) $('bcStop').onclick = async () => paintJob((await adminApi('broadcast/cancel')).job);
    clearInterval(bcTimer);
    if (j.status === 'running') bcTimer = setInterval(async () => { try { paintJob((await adminApi('broadcast/status')).job); } catch { /* ещё раз */ } }, 2500);
  };
  paintJob(job);
  const send = async (test) => {
    const text = $('bcText').value.trim();
    if (!text) return say('bcMsg', 'Напишите текст', true);
    if (!test && !confirm('Разослать сообщение всем игрокам? Отменить отправленное нельзя.')) return;
    try { const r = await adminApi('broadcast', { text, button: $('bcBtn').checked, test }); if (test) say('bcMsg', 'Отправлено вам в бота'); else { $('bcText').value = ''; paintJob(r.job); say('bcMsg', 'Рассылка запущена'); } } catch (e) { say('bcMsg', e.message, true); }
  };
  $('bcTest').onclick = () => send(true);
  $('bcGo').onclick = () => send(false);
  document.querySelectorAll('[data-n]').forEach((c) => {
    c.onchange = async () => { const notify = Object.fromEntries([...document.querySelectorAll('[data-n]')].map((x) => [x.dataset.n, x.checked])); try { await adminApi('settings', { patch: { notify } }); say('nMsg', 'Сохранено'); } catch (e) { say('nMsg', e.message, true); } };
  });
};

// ---------- настройки ----------
const RULES = [['ip_many', 'Много IP за час'], ['ip_shared', 'Аккаунты с одного IP'], ['withdraw_day', 'Крупные выводы за сутки'], ['quick_out', 'Пополнил и сразу выводит'], ['win_streak', 'Серия побед'], ['big_win_new', 'Новый аккаунт выиграл крупный банк'], ['linked_match', 'Связанные аккаунты за одним столом']];
SCREENS.set = async () => {
  const { cfg } = await adminApi('summary');
  const m = (x) => (x / 1e6).toString();
  const f = (id, label, val, step = 'any') => `<label class="fld"><span>${label}</span><input class="field" id="${id}" type="number" step="${step}" inputmode="decimal" value="${val}"></label>`;
  const sw = (id, label, val) => `<label class="sw"><input type="checkbox" id="${id}" ${val ? 'checked' : ''}><span>${label}</span></label>`;
  const pay = (n) => `<div class="pay"><b>${n} игрока</b>${cfg.payouts[n].map((p, i) => `<label><span>${i === n - 1 ? 'Победитель' : i === 0 ? 'Дурак' : `${n - i} место`}</span><input class="field" data-pay="${n}:${i}" type="number" step="any" value="${p}"></label>`).join('')}<em id="rake${n}"></em></div>`;
  const B = cfg.boosts;
  const F = cfg.fraud;
  const tier = (t, i) => `<div class="tierrow"><b>T${i + 1}</b><label><span>банк до, $</span><input class="field" data-tier="${i}:upTo" type="number" step="any" value="${t.upTo == null ? '' : m(t.upTo)}" ${t.upTo == null ? 'placeholder="∞" disabled' : ''}></label>${['undo', 'hint', 'peek'].map((k) => `<label><span>${{ undo: 'откат', hint: 'подсветка', peek: 'подсмотр' }[k]}, $</span><input class="field" data-tier="${i}:${k}" type="number" step="any" value="${m(t[k])}"></label>`).join('')}</div>`;
  const steps = (k, n, label) => `<div class="stepsrow"><b>${label}</b>${Array.from({ length: n }, (_, i) => `<input class="field" data-step="${k}:${i}" type="number" step="any" placeholder="—" value="${B.steps[k][i] ?? ''}">`).join('')}<em>% цены</em></div>`;
  body(`<div class="panel"><h3>Флаги функций (без релиза)</h3>${sw('ffUndo', 'Откат хода', cfg.features.undo)}${sw('ffHint', 'Подсветка ходов', cfg.features.hint)}${sw('ffPeek', 'Подсмотр карт', cfg.features.peek)}${sw('ffChat', 'Общий чат', cfg.features.chat)}${sw('ffPromo', 'Промокоды', cfg.features.promo)}</div>
    <div class="panel"><h3>Выплаты, % банка (остальное — вам)</h3>${[2, 3, 4].map(pay).join('')}</div>
    <div class="panel"><h3>Бусты (платные, с баланса игрока)</h3>${sw('boostsOn', 'Бусты включены (на столах со ставкой)', B.enabled)}
      <p class="note">Цена зависит от банка стола (ставка × игроки). Ступени: какой процент цены на 1-й, 2-й, 3-й раз за партию; пустое поле — лимит кончился. Цены фиксируются при старте партии.</p>
      ${B.tiers.map(tier).join('')}${steps('undo', 4, 'Откат')}${steps('hint', 2, 'Подсветка')}${steps('peek', 3, 'Подсмотр')}
      <h3>Суточный предел трат на бусты, $</h3>${f('bd0', 'Столы T1–T2', m(B.daily[0]))}${f('bd1', 'Столы T3–T4', m(B.daily[1]))}${f('bd2', 'Столы T5 и выше', m(B.daily[2]))}</div>
    <div class="panel"><h3>Пополнение</h3>${f('dMin', 'Минимум, $', m(cfg.deposit.min))}${f('dMax', 'Максимум, $', m(cfg.deposit.max))}${f('dPct', 'Комиссия, %', cfg.deposit.feePct)}${f('dFix', 'Фикс. комиссия, $', m(cfg.deposit.feeFixed))}</div>
    <div class="panel"><h3>Вывод</h3>${f('wMin', 'Минимум, $', m(cfg.withdraw.min))}${f('wPct', 'Комиссия, %', cfg.withdraw.feePct)}${f('wFix', 'Фикс. комиссия, $', m(cfg.withdraw.feeFixed))}${f('wAuto', 'Автовыплата до, $', m(cfg.withdraw.autoLimit))}${f('wDay', 'Лимит в сутки, $', m(cfg.withdraw.dailyLimit))}
      ${f('wTurn', 'Оборот для вывода, × от пополнений', cfg.turnoverRatio)}${f('wNew', 'Задержка для новых аккаунтов, ч (0 — нет)', cfg.newAccountWithdrawHours)}${f('kycOver', 'KYC обязателен для вывода от, $ (0 — нет)', m(cfg.kyc.withdrawOver))}${f('pWager', 'Отыгрыш бонусов, × (0 — сразу)', cfg.promoWager)}${f('secOver', 'Код из бота для сумм от, $', m(cfg.sec.confirmOver))}</div>
    <div class="panel"><h3>Антифрод: пороги</h3>${f('frIp', 'IP за час, больше — тревога', F.ipPerHour, 1)}${f('frAcc', 'Аккаунтов на один IP — тревога', F.accountsPerIp, 1)}${f('frWd', 'Выводы за сутки от, $', m(F.withdrawDay))}${f('frQuick', '«Пополнил и вывел» в пределах, мин', F.quickOutMinutes, 1)}
      ${f('frStreak', 'Побед подряд — тревога', F.winStreak, 1)}${f('frPot', 'Крупный банк для новых аккаунтов, $', m(F.bigPot))}${f('frNew', 'Новый аккаунт — моложе, ч', F.newAccountHours, 1)}
      <h3>Автозаморозка по правилу</h3>${RULES.map(([k, t]) => sw(`af_${k}`, t, F.autoFreeze[k])).join('')}${sw('alertsOn', 'Присылать мне в бота тревоги, выводы на проверку и новые обращения', cfg.alerts)}</div>
    <div class="panel"><h3>Ставки</h3>${f('sMin', 'Минимальная, $', m(cfg.minStake))}${f('sMax', 'Максимальная, $', m(cfg.maxStake))}</div>
    <div class="panel"><h3>Чаты: запрещённые слова</h3><textarea class="field area small" id="badWords" placeholder="Слова через запятую — заменяются звёздочками">${esc(cfg.chat.badWords.join(', '))}</textarea></div>
    <div class="panel"><h3>Шаблоны ответов поддержки</h3><textarea class="field area" id="replies" placeholder="Каждый шаблон — с новой строки">${esc(cfg.replies.join('\n'))}</textarea></div>
    <div class="panel"><h3>Расходы кошельков (для чистой прибыли)</h3>${['cryptobot', 'xrocket'].map((p) => `${f(`${p}Dep`, `${PROVIDER_NAMES[p]}: комиссия на приём, %`, cfg.providerCost[p].depositPct)}${f(`${p}Out`, `${PROVIDER_NAMES[p]}: расход на вывод, $`, m(cfg.providerCost[p].withdrawFixed))}`).join('')}</div>
    <div class="panel"><h3>Режим</h3>${['cryptobot', 'xrocket'].map((p) => sw(`${p}On`, `${PROVIDER_NAMES[p]} включён`, cfg.providers[p].enabled)).join('')}${sw('maint', 'Закрыть только платные столы (технические работы)', cfg.maintenance)}</div>
    <button class="big" id="save">Сохранить</button><div id="setMsg"></div>`);
  const rake = () => [2, 3, 4].forEach((n) => { const sum = [...document.querySelectorAll(`[data-pay^="${n}:"]`)].reduce((a, i) => a + Number(i.value || 0), 0); $(`rake${n}`).textContent = `Вам: ${(100 - sum).toFixed(1)}% банка`; });
  document.querySelectorAll('[data-pay]').forEach((i) => { i.oninput = rake; });
  rake();
  const v = (id) => Number($(id).value);
  const micro = (id) => Math.round(v(id) * 1e6);
  const ck = (id) => $(id).checked;
  $('save').onclick = async () => {
    const payouts = {};
    for (const n of [2, 3, 4]) payouts[n] = [...document.querySelectorAll(`[data-pay^="${n}:"]`)].map((i) => Number(i.value));
    const patch = {
      payouts, minStake: micro('sMin'), maxStake: micro('sMax'), turnoverRatio: v('wTurn'), newAccountWithdrawHours: v('wNew'), promoWager: v('pWager'),
      kyc: { withdrawOver: micro('kycOver') }, sec: { confirmOver: micro('secOver') }, alerts: ck('alertsOn'),
      features: { undo: ck('ffUndo'), hint: ck('ffHint'), peek: ck('ffPeek'), chat: ck('ffChat'), promo: ck('ffPromo') },
      deposit: { min: micro('dMin'), max: micro('dMax'), feePct: v('dPct'), feeFixed: micro('dFix') },
      withdraw: { min: micro('wMin'), feePct: v('wPct'), feeFixed: micro('wFix'), autoLimit: micro('wAuto'), dailyLimit: micro('wDay') },
      fraud: { ipPerHour: v('frIp'), accountsPerIp: v('frAcc'), withdrawDay: micro('frWd'), quickOutMinutes: v('frQuick'), winStreak: v('frStreak'), bigPot: micro('frPot'), newAccountHours: v('frNew'),
        autoFreeze: Object.fromEntries(RULES.map(([k]) => [k, ck(`af_${k}`)])) },
      chat: { badWords: $('badWords').value.split(/[,\n]/).map((x) => x.trim()).filter(Boolean) }, replies: $('replies').value.split('\n').map((x) => x.trim()).filter(Boolean),
      providerCost: Object.fromEntries(['cryptobot', 'xrocket'].map((p) => [p, { depositPct: v(`${p}Dep`), withdrawFixed: micro(`${p}Out`) }])),
      providers: { cryptobot: { enabled: ck('cryptobotOn') }, xrocket: { enabled: ck('xrocketOn') } }, maintenance: ck('maint'),
      boosts: {
        enabled: ck('boostsOn'),
        tiers: B.tiers.map((_, i) => { const g = (k) => document.querySelector(`[data-tier="${i}:${k}"]`); return { upTo: i === B.tiers.length - 1 ? null : Math.round(Number(g('upTo').value) * 1e6), undo: Math.round(Number(g('undo').value) * 1e6), hint: Math.round(Number(g('hint').value) * 1e6), peek: Math.round(Number(g('peek').value) * 1e6) }; }),
        steps: Object.fromEntries(['undo', 'hint', 'peek'].map((k) => [k, [...document.querySelectorAll(`[data-step^="${k}:"]`)].map((i) => i.value).filter((x) => x !== '').map(Number)])),
        daily: [micro('bd0'), micro('bd1'), micro('bd2')],
      },
    };
    try { await adminApi('settings', { patch }); say('setMsg', 'Сохранено'); } catch (e) { say('setMsg', e.message, true); }
  };
};

// ---------- операторы ----------
const ROLE_NAME = { money: 'Деньги', withdrawals: 'Выводы', players: 'Игроки', tables: 'Столы', support: 'Поддержка', settings: 'Настройки' };
SCREENS.ops = async () => {
  const { cfg } = await adminApi('summary');
  const ops = structuredClone(cfg.operators);
  const save = async (list, ok) => { try { await adminApi('settings', { patch: { operators: list } }); await SCREENS.ops(); say('opMsg', ok); } catch (e) { say('opMsg', e.message, true); } };
  body(`<div class="panel"><p class="note">Помощники входят в админку через ту же игру. Каждая роль открывает свои разделы; «Данные», «Операторы» и очистка — только у владельца. Все их действия в «Журнале».</p></div>
    ${ops.map((o, i) => `<div class="panel"><h3>${esc(o.name || o.id)} · ${o.id}</h3>${Object.entries(ROLE_NAME).map(([r, t]) => `<label class="sw"><input type="checkbox" data-op="${i}" data-role="${r}" ${o.roles.includes(r) ? 'checked' : ''}><span>${t}</span></label>`).join('')}<button class="mini danger" data-opdel="${i}">Убрать оператора</button></div>`).join('')}
    <div class="panel"><h3>Добавить оператора</h3><input class="field" id="opId" inputmode="numeric" placeholder="Telegram-id (узнать: @userinfobot)"><input class="field" id="opName" maxlength="40" placeholder="Имя"><button class="big" id="opAdd">Добавить</button></div>
    ${ops.length ? '<button class="big ghost" id="opSave">Сохранить роли</button>' : ''}<div id="opMsg"></div>`);
  $('opAdd').onclick = () => { const id = $('opId').value.trim(); if (!/^\d{3,15}$/.test(id)) return say('opMsg', 'Telegram-id — только цифры', true); save([...ops, { id, name: $('opName').value.trim().slice(0, 40), roles: ['support'] }], 'Оператор добавлен с ролью «Поддержка»'); };
  on('[data-opdel]', (d) => confirm('Убрать оператора?') && save(ops.filter((_, i) => i !== Number(d.opdel)), 'Оператор убран'));
  if ($('opSave')) $('opSave').onclick = () => save(ops.map((o, i) => ({ ...o, roles: [...document.querySelectorAll(`[data-op="${i}"]:checked`)].map((x) => x.dataset.role) })), 'Роли сохранены');
};

// ---------- данные: очистка, резервная копия, откат ----------
const WIPE_NAMES = [['plog', 'Журнал обращений к кошелькам'], ['broadcast', 'Последняя рассылка'], ['alerts', 'Закрытые тревоги антифрода'], ['tickets', 'Закрытые обращения'], ['complaints', 'Закрытые жалобы'], ['sanctions', 'История санкций'],
  ['promos', 'Неактивные и истёкшие промокоды'], ['activity', 'Визиты и IP (сбросит DAU, удержание, связи по IP)'], ['topups', 'Завершённые пополнения кассы'], ['games', 'Партии и статистика игроков'],
  ['revenue', 'Доходы и бусты (обнулит P&L)'], ['tx', 'История операций игроков'], ['deposits', 'Завершённые пополнения игроков'], ['withdrawals', 'Завершённые выводы'], ['audit', 'Журнал действий админки']];
SCREENS.data = async () => {
  const { counts } = await adminApi('counts');
  body(`<div class="panel"><h3>Резервная копия</h3><p class="note">Вся база одним файлом придёт вам в бота. Сделайте копию перед очисткой.</p><button class="big ghost" id="dExport">Резервная копия в бота</button><div id="dExpMsg"></div></div>
    <div class="panel"><h3>Очистить данные</h3>${WIPE_NAMES.map(([k, t]) => `<label class="sw"><input type="checkbox" data-w="${k}"><span>${t} <i class="muted">· ${counts[k] ?? 0}</i></span></label>`).join('')}
      <p class="note">Балансы игроков, деньги в ставках, незавершённые пополнения и выводы не удаляются никогда. Очистка записывается в журнал (если его не чистите) и требует код из бота.</p>
      <input class="field" id="dConfirm" placeholder="Введите слово ОЧИСТИТЬ" autocomplete="off"><button class="big danger" id="dWipe">Очистить выбранное</button><div id="dMsg"></div></div>
    <div class="panel"><h3>Откатить базу на время</h3><p class="note">Если что-то сломалось или запуталось: вся база денег (балансы, операции, настройки) вернётся к состоянию N минут назад (до 30 дней). Всё, что было после, пропадёт — сначала сделайте резервную копию. Нужен код из бота.</p>
      <input class="field" id="dMin" inputmode="numeric" placeholder="На сколько минут назад"><button class="big danger" id="dRestore">Откатить</button><div id="dRMsg"></div></div>`);
  $('dExport').onclick = async () => { try { const r = await adminApi('export'); say('dExpMsg', `Отправлено в бота: ${r.tables} таблиц`); } catch (e) { say('dExpMsg', e.message, true); } };
  $('dWipe').onclick = async () => {
    const what = [...document.querySelectorAll('[data-w]:checked')].map((x) => x.dataset.w);
    if (!what.length) return say('dMsg', 'Отметьте, что очистить', true);
    if (!confirm(`Удалить навсегда: ${what.length} категорий?`)) return;
    try { await adminApi('wipe', { what, confirm: $('dConfirm').value.trim() }); await SCREENS.data(); say('dMsg', 'Очищено'); } catch (e) { say('dMsg', e.message, true); }
  };
  $('dRestore').onclick = async () => {
    const minutes = Number($('dMin').value);
    if (!(minutes > 0)) return say('dRMsg', 'Укажите минуты', true);
    if (!confirm(`Откатить всю базу на ${minutes} мин назад? Изменения после этого момента пропадут.`)) return;
    try { await adminApi('restore', { minutes }); say('dRMsg', 'База откатывается: через несколько секунд откройте админку заново'); } catch (e) { say('dRMsg', e.message, true); }
  };
};
