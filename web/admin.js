// Админка владельца. Сервер пускает сюда только по подписанным данным Telegram с вашим ADMIN_ID;
// кнопка видна лишь когда сервер подтвердил права в ответе /api/me.
const aUsd = (m) => (m / 1e6).toLocaleString('ru-RU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const TABS = [['sum', 'Обзор'], ['users', 'Игроки'], ['wd', 'Выводы'], ['cash', 'Касса'], ['chan', 'Каналы'], ['bc', 'Рассылка'], ['set', 'Настройки']];
const WD_ACTIONS = { review: [['approve', 'Выплатить'], ['reject', 'Отклонить']], processing: [['retry', 'Повторить'], ['refund', 'Вернуть']] };

function showAdmin(tab = 'sum') {
  clearInterval(bcTimer);
  setScreen(`<div class="head"><h2>Админка</h2></div><div class="tabs grid">${TABS.map(([k, t]) => `<button data-t="${k}" class="${k === tab ? 'on' : ''}">${t}</button>`).join('')}</div>
    <div id="aBody" class="stack"><div class="muted pad">Загрузка…</div></div><button class="big ghost" id="aBack">Назад</button>`);
  screenEl.dataset.view = 'admin';
  $('aBack').onclick = () => { clearInterval(bcTimer); showMenu(); };
  document.querySelectorAll('.tabs button').forEach((b) => { b.onclick = () => showAdmin(b.dataset.t); });
  ({ sum: adminSummary, users: adminUsers, wd: adminWithdrawals, cash: adminCash, chan: adminChannels, bc: adminBroadcast, set: adminSettings })[tab]().catch((e) => { $('aBody').innerHTML = `<div class="err">${esc(e.message)}</div>`; });
}

const tile = (label, value, sub = '', cls = '') => `<div class="stat ${cls}"><span>${label}</span><b>${value}</b>${sub ? `<em>${sub}</em>` : ''}</div>`;

function bars(series, key, color) {
  const max = Math.max(1, ...series.map((d) => d[key] || 0));
  return `<svg class="bars" viewBox="0 0 ${series.length * 20} 56" preserveAspectRatio="none">${series.map((d, i) => `<rect x="${i * 20 + 3}" y="${54 - Math.round(((d[key] || 0) / max) * 50)}" width="14" height="${Math.max(1, Math.round(((d[key] || 0) / max) * 50))}" rx="3" fill="${color}"><title>${d.day}: ${aUsd(d[key] || 0)}</title></rect>`).join('')}</svg>`;
}

async function adminSummary() {
  const s = await api('admin/summary', {});
  const w = (name) => {
    const x = s.wallets[name];
    if (!x?.connected) {
      const want = name === 'cryptobot' ? 'CRYPTOBOT_TOKEN' : 'XROCKET_TOKEN';
      return `<div class="li"><div><b>${PROVIDER_NAMES[name]}</b><span class="warn">токен не найден: сервер ждёт секрет ${want}</span><span>Сейчас у сервера есть: ${x?.seen?.length ? x.seen.map(esc).join(', ') : 'ничего похожего'}</span></div></div>`;
    }
    if (!x.ok) return `<div class="li"><div><b>${PROVIDER_NAMES[name]}</b><span class="warn">${esc(x.error)}</span></div><button class="mini" data-probe="${name}">Проверить</button></div>`;
    const usdt = x.balances.find((b) => b.asset === 'USDT');
    return `<div class="li"><div><b>${PROVIDER_NAMES[name]}${x.mode === 'legacy' ? ' · старый API' : ''}</b><span>${x.balances.length} валют(ы)${x.balances.filter((b) => b.asset !== 'USDT' && b.available > 0).map((b) => ` · ${b.available} ${esc(b.asset)}`).join('')}</span></div><em>${aUsd(Math.round((usdt?.available || 0) * 1e6))} $</em></div>`;
  };
  const rev = (k, name) => `<div class="li"><div><b>${name}</b><span>за сутки ${aUsd(s.revenue[k]?.day || 0)} · за неделю ${aUsd(s.revenue[k]?.week || 0)}</span></div><em>${aUsd(s.revenue[k]?.total || 0)} $</em></div>`;
  $('aBody').innerHTML = `
    <div class="stats">${tile('На кошельках', `${aUsd(s.walletUsdt)} $`, 'USDT')}${tile('Должны игрокам', `${aUsd(s.liabilities.total)} $`, `в ставках ${aUsd(s.liabilities.held)}`)}
      ${tile('Покрытие', `${aUsd(s.coverage)} $`, s.coverage >= 0 ? 'кошельки покрывают долги' : 'не хватает на кошельках!', s.coverage >= 0 ? 'good' : 'bad')}${tile('Чистая прибыль', `${aUsd(s.netProfit)} $`, `расходы кошельков ~${aUsd(s.estimatedCost)}`, 'good')}</div>
    <div class="panel"><h3>Кошельки</h3>${w('cryptobot')}${w('xrocket')}</div>
    <div class="panel"><h3>Доход владельца</h3>${rev('rake', 'Комиссия с партий')}${rev('deposit_fee', 'Комиссия на пополнениях')}${rev('withdraw_fee', 'Комиссия на выводах')}${rev('boost', 'Продажа бустов')}<div class="li total"><div><b>Всего</b></div><em>${aUsd(s.revenueTotal)} $</em></div></div>
    <div class="stats">${tile('Игроков', s.users.total, `сутки: ${s.users.active24h} · новых ${s.users.new24h}`)}${tile('Партий', s.games.total, `платных ${s.games.paid} · бесплатных ${s.games.free}`)}
      ${tile('Оборот ставок', `${aUsd(s.games.turnover)} $`, `средний банк ${aUsd(s.games.avgPot)}`)}${tile('Пополнено', `${aUsd(s.deposits.sum)} $`, `${s.deposits.count} шт · ждут ${s.deposits.pending}`)}
      ${tile('Выведено', `${aUsd(s.withdrawals.sum)} $`, `${s.withdrawals.count} шт`)}${tile('Бусты', `${aUsd(s.boosts.total)} $`, s.boosts.shareOfRake == null ? `за сутки ${aUsd(s.boosts.day)}` : `${s.boosts.shareOfRake}% от комиссии партий (по плану не больше 15–20%)`, s.boosts.shareOfRake > 20 ? 'warn' : '')}${tile('Ждут решения', s.withdrawals.review, `${aUsd(s.withdrawals.reviewSum)} $ · в обработке ${s.withdrawals.processing}`, s.withdrawals.review ? 'warn' : '')}</div>
    <div class="panel"><h3>Оборот за 14 дней</h3>${bars(s.series, 'turnover', '#4aa3ff')}<h3>Доход за 14 дней</h3>${bars(s.series, 'revenue', '#34c759')}<h3>Пополнения за 14 дней</h3>${bars(s.series, 'deposits', '#ffd84a')}</div>
    <div class="panel"><h3>Топ по обороту</h3>${s.top.map((u) => `<div class="li"><div><b>${esc(u.name || u.id)}</b><span>${u.games} партий · побед ${u.wins} · пополнил ${aUsd(u.deposited)}</span></div><em>${aUsd(u.turnover)} $</em></div>`).join('') || '<div class="muted pad">Пока нет партий</div>'}</div>
    <div class="panel"><h3>Журнал обращений к кошелькам</h3><div id="plog" class="muted pad">Загрузка…</div></div>`;
  document.querySelectorAll('[data-probe]').forEach((b) => { b.onclick = async () => { await api('admin/probe', { provider: b.dataset.probe }); adminSummary(); }; });
  api('admin/plog', {}).then(({ log }) => {
    $('plog').innerHTML = log.length ? log.slice(0, 15).map((l) => `<div class="log ${l.ok ? '' : 'bad'}">${when(l.ts)} · ${l.provider} · ${esc(l.op)} · ${l.ok ? 'ок' : esc(l.info)}</div>`).join('') : 'Пока пусто';
  });
}

async function adminUsers(q = '') {
  const { items } = await api('admin/users', { q });
  $('aBody').innerHTML = `<input class="field" id="uq" placeholder="Имя или Telegram-id" value="${esc(q)}"><div class="panel">${items.map((u) => `<div class="li click" data-u="${u.id}"><div><b>${esc(u.name || u.id)}${u.banned ? ' · бан' : ''}</b><span>${u.id} · партий ${u.games} · оборот ${aUsd(u.turnover)} · итог ${u.net >= 0 ? '+' : '−'}${aUsd(Math.abs(u.net))}</span></div><em>${aUsd(u.balance + u.held)} $</em></div>`).join('') || '<div class="muted pad">Не найдено</div>'}</div>`;
  $('uq').onchange = () => adminUsers($('uq').value);
  document.querySelectorAll('[data-u]').forEach((r) => { r.onclick = () => adminUser(Number(r.dataset.u)); });
}

async function adminUser(id) {
  const d = await api('admin/user', { id });
  const u = d.user;
  $('aBody').innerHTML = `<div class="panel"><h3>${esc(u.name || u.id)} · ${u.id}</h3>
    <div class="kv"><span>Баланс</span><b>${aUsd(u.balance)} $</b><span>В ставках</span><b>${aUsd(u.held)} $</b><span>Пополнил</span><b>${aUsd(u.deposited)} $</b><span>Вывел</span><b>${aUsd(u.withdrawn)} $</b>
    <span>Оборот</span><b>${aUsd(u.turnover)} $</b><span>Итог игр</span><b>${u.net >= 0 ? '+' : '−'}${aUsd(Math.abs(u.net))} $</b><span>Партий / побед</span><b>${u.games} / ${u.wins}</b><span>18+</span><b>${u.adult ? 'да' : 'нет'}</b></div>
    <button class="big ${u.banned ? '' : 'ghost'}" id="ban">${u.banned ? 'Разблокировать' : 'Заблокировать'}</button></div>
    <div class="panel"><h3>Изменить баланс</h3><input class="field" id="adjAmt" inputmode="decimal" autocomplete="off" placeholder="Сумма, $"><input class="field" id="adjNote" maxlength="120" autocomplete="off" placeholder="Причина (видна в истории игрока)">
      <div class="row3"><button class="big ghost" id="adjDebit">Списать</button><button class="big ghost" id="adjAll">Списать всё</button><button class="big ghost" id="adjCredit">Начислить</button></div>
      <p class="note">Списать можно только свободный баланс (${aUsd(u.balance)} $); деньги в текущих ставках не трогаются. Каждая правка записывается в историю игрока.</p><div class="note ok" id="adjOk"></div><div class="err" id="adjErr"></div></div>
    <div class="panel"><h3>Операции</h3>${d.tx.map((t) => `<div class="li"><div><b>${KIND[t.kind] || t.kind}</b><span>${when(t.ts)}</span></div><em class="${t.amount >= 0 ? 'plus' : 'minus'}">${t.amount >= 0 ? '+' : '−'}${aUsd(Math.abs(t.amount))}</em></div>`).join('') || '<div class="muted pad">Нет</div>'}</div>
    <div class="panel"><h3>Пополнения</h3>${d.deposits.map((x) => `<div class="li"><div><b>${aUsd(x.amount)} $ · ${PROVIDER_NAMES[x.provider]}</b><span>${when(x.ts)} · ${STATUS[x.status] || x.status}</span></div>${x.status === 'pending' || x.status === 'expired' ? `<button class="mini add" data-credit="${esc(x.id)}">Зачислить</button>` : ''}</div>`).join('') || '<div class="muted pad">Нет</div>'}<p class="note">«Зачислить» вручную добавляет сумму за вычетом комиссии, если вы убедились в кошельке, что платёж пришёл, а сервер статус не увидел.</p></div>
    <button class="big ghost" id="ub">К списку</button>`;
  document.querySelectorAll('[data-credit]').forEach((b) => {
    b.onclick = async () => {
      if (!confirm('Вы проверили в кошельке, что этот платёж действительно пришёл?')) return;
      await api('admin/credit', { id: b.dataset.credit });
      adminUser(id);
    };
  });
  $('ub').onclick = () => adminUsers();
  const adjust = async (dir, all = false) => {
    const amount = Number(String($('adjAmt').value).replace(',', '.'));
    if (!all && !(amount > 0)) return void ($('adjErr').textContent = 'Укажите сумму');
    const what = all ? `весь баланс ${aUsd(u.balance)} $` : `${aUsd(Math.round(amount * 1e6))} $`;
    if (!confirm(`${dir === 'debit' ? 'Списать' : 'Начислить'} ${what} — ${u.name || u.id}?`)) return;
    try {
      const r = await api('admin/adjust', { id, dir, amount, all, note: $('adjNote').value });
      await adminUser(id);
      $('adjOk').textContent = `${dir === 'debit' ? 'Списано' : 'Начислено'} ${aUsd(r.amount)} $, на балансе ${aUsd(r.balance)} $`;
    } catch (e) {
      $('adjErr').textContent = e.message;
    }
  };
  $('adjDebit').onclick = () => adjust('debit');
  $('adjAll').onclick = () => adjust('debit', true);
  $('adjCredit').onclick = () => adjust('credit');
  $('ban').onclick = async () => { await api('admin/ban', { id, banned: !u.banned }); adminUser(id); };
}

async function adminWithdrawals() {
  const { items } = await api('admin/withdrawals', {});
  $('aBody').innerHTML = `<div class="panel"><h3>Заявки на вывод</h3>${items.map((w) => `<div class="li col"><div><b>${esc(w.name || w.user)} · ${aUsd(w.amount)} $</b><span>${PROVIDER_NAMES[w.provider]} · комиссия ${aUsd(w.fee)} · ${when(w.ts)} · <i>${STATUS[w.status] || w.status}</i>${w.note ? ` · ${esc(w.note)}` : ''}</span></div>
    <div class="acts">${(WD_ACTIONS[w.status] || []).map(([a, t]) => `<button class="mini ${a === 'approve' || a === 'retry' ? 'add' : ''}" data-wd="${esc(w.id)}" data-a="${a}">${t}</button>`).join('')}</div></div>`).join('') || '<div class="muted pad">Выводов ещё не было</div>'}</div>`;
  document.querySelectorAll('[data-wd]').forEach((b) => {
    b.onclick = async () => {
      if (['refund', 'reject'].includes(b.dataset.a) && !confirm('Деньги вернутся игроку на баланс. Продолжить?')) return;
      try { await api('admin/withdrawal', { id: b.dataset.wd, action: b.dataset.a }); } catch (e) { alert(e.message); }
      adminWithdrawals();
    };
  });
}

// Настройки: суммы в долларах, на сервер уходят в микро-долларах.
async function adminSettings() {
  const { cfg } = await api('admin/summary', {});
  const m = (x) => (x / 1e6).toString();
  const f = (id, label, val, step = 'any') => `<label class="fld"><span>${label}</span><input class="field" id="${id}" type="number" step="${step}" inputmode="decimal" value="${val}"></label>`;
  const pay = (n) => `<div class="pay"><b>${n} игрока</b>${cfg.payouts[n].map((p, i) => `<label><span>${i === n - 1 ? 'Победитель' : i === 0 ? 'Дурак' : `${n - i} место`}</span><input class="field" data-pay="${n}:${i}" type="number" step="any" value="${p}"></label>`).join('')}<em id="rake${n}"></em></div>`;
  const B = cfg.boosts;
  const tier = (t, i) => `<div class="tierrow"><b>T${i + 1}</b><label><span>банк до, $</span><input class="field" data-tier="${i}:upTo" type="number" step="any" value="${t.upTo == null ? '' : m(t.upTo)}" ${t.upTo == null ? 'placeholder="∞" disabled' : ''}></label>${['undo', 'hint', 'peek'].map((k) => `<label><span>${{ undo: 'откат', hint: 'подсветка', peek: 'подсмотр' }[k]}, $</span><input class="field" data-tier="${i}:${k}" type="number" step="any" value="${m(t[k])}"></label>`).join('')}</div>`;
  const steps = (k, n, label) => `<div class="stepsrow"><b>${label}</b>${Array.from({ length: n }, (_, i) => `<input class="field" data-step="${k}:${i}" type="number" step="any" placeholder="—" value="${B.steps[k][i] ?? ''}">`).join('')}<em>% цены</em></div>`;
  $('aBody').innerHTML = `<div class="panel"><h3>Выплаты, % банка (остальное — вам)</h3>${[2, 3, 4].map(pay).join('')}</div>
    <div class="panel"><h3>Бусты (платные, с баланса игрока)</h3><label class="sw"><input type="checkbox" id="boostsOn" ${B.enabled ? 'checked' : ''}><span>Бусты включены (на столах со ставкой)</span></label>
      <p class="note">Цена зависит от банка стола (ставка × игроки). Меньше 1 $ — пропорционально ниже. Ступени: на какой раз за партию какой процент от цены; пустое поле — лимит на этом раз кончился. Цены партии фиксируются при её старте.</p>
      ${B.tiers.map(tier).join('')}${steps('undo', 4, 'Откат')}${steps('hint', 2, 'Подсветка')}${steps('peek', 3, 'Подсмотр')}
      <h3>Суточный предел трат на бусты, $</h3>${f('bd0', 'Столы T1–T2', m(B.daily[0]))}${f('bd1', 'Столы T3–T4', m(B.daily[1]))}${f('bd2', 'Столы T5 и выше', m(B.daily[2]))}</div>
    <div class="panel"><h3>Пополнение</h3>${f('dMin', 'Минимум, $', m(cfg.deposit.min))}${f('dMax', 'Максимум, $', m(cfg.deposit.max))}${f('dPct', 'Комиссия, %', cfg.deposit.feePct)}${f('dFix', 'Фикс. комиссия, $', m(cfg.deposit.feeFixed))}</div>
    <div class="panel"><h3>Вывод</h3>${f('wMin', 'Минимум, $', m(cfg.withdraw.min))}${f('wPct', 'Комиссия, %', cfg.withdraw.feePct)}${f('wFix', 'Фикс. комиссия, $', m(cfg.withdraw.feeFixed))}${f('wAuto', 'Автовыплата до, $', m(cfg.withdraw.autoLimit))}${f('wDay', 'Лимит в сутки, $', m(cfg.withdraw.dailyLimit))}${f('wTurn', 'Оборот для вывода, × от пополнений', cfg.turnoverRatio)}</div>
    <div class="panel"><h3>Ставки</h3>${f('sMin', 'Минимальная, $', m(cfg.minStake))}${f('sMax', 'Максимальная, $', m(cfg.maxStake))}</div>
    <div class="panel"><h3>Расходы кошельков (для расчёта чистой прибыли)</h3>${['cryptobot', 'xrocket'].map((p) => `${f(`${p}Dep`, `${PROVIDER_NAMES[p]}: комиссия на приём, %`, cfg.providerCost[p].depositPct)}${f(`${p}Out`, `${PROVIDER_NAMES[p]}: расход на вывод, $`, m(cfg.providerCost[p].withdrawFixed))}`).join('')}</div>
    <div class="panel"><h3>Режим</h3>${['cryptobot', 'xrocket'].map((p) => `<label class="sw"><input type="checkbox" id="${p}On" ${cfg.providers[p].enabled ? 'checked' : ''}><span>${PROVIDER_NAMES[p]} включён</span></label>`).join('')}
      <label class="sw"><input type="checkbox" id="maint" ${cfg.maintenance ? 'checked' : ''}><span>Закрыть платные столы (технические работы)</span></label></div>
    <button class="big" id="save">Сохранить</button><div class="note ok" id="saved"></div><div class="err"></div>`;
  const rake = () => [2, 3, 4].forEach((n) => { const sum = [...document.querySelectorAll(`[data-pay^="${n}:"]`)].reduce((a, i) => a + Number(i.value || 0), 0); $(`rake${n}`).textContent = `Вам: ${(100 - sum).toFixed(1)}% банка`; });
  document.querySelectorAll('[data-pay]').forEach((i) => { i.oninput = rake; });
  rake();
  const v = (id) => Number($(id).value);
  const micro = (id) => Math.round(v(id) * 1e6);
  $('save').onclick = async () => {
    const payouts = {};
    for (const n of [2, 3, 4]) payouts[n] = [...document.querySelectorAll(`[data-pay^="${n}:"]`)].map((i) => Number(i.value));
    const patch = {
      payouts, minStake: micro('sMin'), maxStake: micro('sMax'), turnoverRatio: v('wTurn'),
      deposit: { min: micro('dMin'), max: micro('dMax'), feePct: v('dPct'), feeFixed: micro('dFix') },
      withdraw: { min: micro('wMin'), feePct: v('wPct'), feeFixed: micro('wFix'), autoLimit: micro('wAuto'), dailyLimit: micro('wDay') },
      providerCost: Object.fromEntries(['cryptobot', 'xrocket'].map((p) => [p, { depositPct: v(`${p}Dep`), withdrawFixed: micro(`${p}Out`) }])),
      providers: { cryptobot: { enabled: $('cryptobotOn').checked }, xrocket: { enabled: $('xrocketOn').checked } },
      maintenance: $('maint').checked,
      boosts: {
        enabled: $('boostsOn').checked,
        tiers: B.tiers.map((_, i) => {
          const g = (k) => document.querySelector(`[data-tier="${i}:${k}"]`);
          return { upTo: i === B.tiers.length - 1 ? null : Math.round(Number(g('upTo').value) * 1e6), undo: Math.round(Number(g('undo').value) * 1e6), hint: Math.round(Number(g('hint').value) * 1e6), peek: Math.round(Number(g('peek').value) * 1e6) };
        }),
        steps: Object.fromEntries(['undo', 'hint', 'peek'].map((k) => [k, [...document.querySelectorAll(`[data-step^="${k}:"]`)].map((i) => i.value).filter((x) => x !== '').map(Number)])),
        daily: [micro('bd0'), micro('bd1'), micro('bd2')],
      },
    };
    try {
      await api('admin/settings', { patch });
      $('saved').textContent = 'Сохранено';
      document.querySelector('#screen .err').textContent = '';
    } catch (e) {
      $('saved').textContent = '';
      document.querySelector('#screen .err').textContent = e.message;
    }
  };
}

// ---------- касса: пополнение баланса приложения в кошельке (из него платятся выводы игрокам) ----------
const TOPUP_STATUS = { pending: 'ждёт оплату', paid: 'оплачено', expired: 'истёк' };

async function adminCash() {
  const d = await api('admin/topups', {});
  const usdt = (w) => (w?.balances || []).find((b) => b.asset === 'USDT');
  const owed = d.liabilities.balance + d.liabilities.held;
  const wallets = Object.keys(PROVIDER_NAMES).map((k) => {
    const w = d.wallets[k];
    const line = !w?.connected ? '<span class="warn">не подключён</span>' : !w.ok ? `<span class="warn">${esc(w.error)}</span>` : `<span>доступно для выплат${w.mode === 'legacy' ? ' · старый API' : ''}</span>`;
    return `<div class="li"><div><b>${PROVIDER_NAMES[k]}</b>${line}</div><em>${w?.ok ? `${aUsd(Math.round((usdt(w)?.available || 0) * 1e6))} $` : '—'}</em></div>`;
  }).join('');
  const total = Object.values(d.wallets).reduce((a, w) => a + Math.round((usdt(w)?.available || 0) * 1e6), 0);
  const on = Object.keys(PROVIDER_NAMES).filter((k) => d.wallets[k]?.connected);
  let provider = on[0];
  $('aBody').innerHTML = `<div class="stats">${tile('На кошельках', `${aUsd(total)} $`, 'USDT, доступно')}${tile('Должны игрокам', `${aUsd(owed)} $`, `в ставках ${aUsd(d.liabilities.held)}`)}${tile('Запас', `${aUsd(total - owed)} $`, total >= owed ? 'выплаты покрыты' : 'не хватит на все выводы!', total >= owed ? 'good' : 'bad')}</div>
    <div class="panel"><h3>Кошельки приложения</h3>${wallets}</div>
    <div class="panel"><h3>Пополнить баланс приложения</h3>${on.length ? `<div class="seg" id="tpProv">${on.map((k) => `<button data-v="${k}" class="${k === provider ? 'on' : ''}">${PROVIDER_NAMES[k]}</button>`).join('')}</div>
      <input class="field" id="tpAmt" inputmode="decimal" autocomplete="off" placeholder="Сумма, $ (USDT)"><div class="chips pick">${[10, 50, 100, 500].map((v) => `<button data-tp="${v}">${v}</button>`).join('')}</div>
      <button class="big" id="tpGo">Создать счёт и оплатить</button><p class="note">Счёт выставляется от вашего приложения: оплатите его из своего кошелька, и деньги придут на баланс приложения, откуда бот платит выводы игрокам. Игрокам ничего не зачисляется.</p>` : '<div class="muted pad">Сначала подключите кошелёк (токен в секретах GitHub).</div>'}<div class="err" id="tpErr"></div></div>
    <div class="panel"><h3>Пополнения приложения</h3>${d.items.map((t) => `<div class="li"><div><b>${aUsd(t.amount)} $ · ${PROVIDER_NAMES[t.provider] || t.provider}</b><span>${when(t.ts)} · ${TOPUP_STATUS[t.status] || t.status}</span></div>${t.status === 'pending' ? `<div class="acts"><button class="mini" data-tpopen="${esc(t.url)}">Оплатить</button><button class="mini add" data-tpcheck="${esc(t.id)}">Проверить</button></div>` : ''}</div>`).join('') || '<div class="muted pad">Пока не было</div>'}</div>`;
  document.querySelectorAll('#tpProv button').forEach((b) => { b.onclick = () => { provider = b.dataset.v; document.querySelectorAll('#tpProv button').forEach((x) => x.classList.toggle('on', x === b)); }; });
  document.querySelectorAll('[data-tp]').forEach((b) => { b.onclick = () => { $('tpAmt').value = b.dataset.tp; }; });
  document.querySelectorAll('[data-tpopen]').forEach((b) => { b.onclick = () => b.dataset.tpopen && openPay(b.dataset.tpopen); });
  document.querySelectorAll('[data-tpcheck]').forEach((b) => {
    b.onclick = async () => {
      try { await api('admin/topup/check', { id: b.dataset.tpcheck }); } catch (e) { return alert(e.message); }
      adminCash();
    };
  });
  if ($('tpGo')) {
    $('tpGo').onclick = async () => {
      const amount = Number(String($('tpAmt').value).replace(',', '.'));
      if (!(amount > 0)) return void ($('tpErr').textContent = 'Укажите сумму');
      $('tpGo').disabled = true;
      try {
        const t = await api('admin/topup', { provider, amount });
        if (t.url) openPay(t.url);
        await adminCash();
      } catch (e) {
        $('tpErr').textContent = e.message;
        $('tpGo').disabled = false;
      }
    };
  }
}

// ---------- обязательная подписка на каналы ----------
async function adminChannels() {
  const { cfg } = await api('admin/summary', {});
  const sub = structuredClone(cfg.subscribe);
  const save = async (next, okText) => {
    try {
      await api('admin/settings', { patch: { subscribe: next } });
      await adminChannels();
      $('chOk').textContent = okText;
    } catch (e) {
      $('chErr').textContent = e.message;
    }
  };
  $('aBody').innerHTML = `<div class="panel"><label class="sw"><input type="checkbox" id="chReq" ${sub.required ? 'checked' : ''}><span>Обязательная подписка включена</span></label>
      <p class="note">Без подписки на все каналы ниже игрок не сядет за стол и не сможет писать в общий чат. Бот должен быть администратором каждого канала, иначе проверить подписку нельзя (тогда пускаем всех).</p></div>
    <div class="panel"><h3>Каналы</h3>${sub.channels.map((c, i) => `<div class="li col"><div><b>${esc(c.title || c.chat)}</b><span>${esc(c.chat)}${c.url ? ` · ${esc(c.url)}` : ''}</span><span class="chk" id="chk${i}">проверяем…</span></div>
      <div class="acts"><input class="field small" data-title="${i}" value="${esc(c.title)}" maxlength="64" placeholder="Название на кнопке"><button class="mini" data-up="${i}" ${i ? '' : 'disabled'}>↑</button><button class="mini" data-del="${i}">Убрать</button></div></div>`).join('') || '<div class="muted pad">Каналов нет — подписка не требуется</div>'}
      ${sub.channels.length ? '<button class="big ghost" id="chTitles">Сохранить названия</button>' : ''}</div>
    <div class="panel"><h3>Добавить канал</h3><input class="field" id="chNew" autocomplete="off" placeholder="@username или https://t.me/username"><button class="big" id="chAdd">Добавить</button>
      <p class="note">Подходит публичный канал (@username или ссылка t.me/…). Закрытый канал можно указать по id вида -100…, но кнопки «Открыть» у него не будет.</p></div>
    <div class="note ok" id="chOk"></div><div class="err" id="chErr"></div>`;
  sub.channels.forEach(async (c, i) => {
    const el = $(`chk${i}`);
    try {
      const r = await api('admin/channel/probe', { chat: c.chat });
      if (el) { el.textContent = r.ok ? `✓ бот админ, подписка проверяется${r.title ? ` · «${r.title}»` : ''}` : `⚠ ${r.error}`; el.className = `chk ${r.ok ? 'good' : 'warn'}`; }
    } catch (e) {
      if (el) el.textContent = e.message;
    }
  });
  $('chReq').onchange = () => save({ ...sub, required: $('chReq').checked }, $('chReq').checked ? 'Подписка обязательна' : 'Подписка больше не требуется');
  document.querySelectorAll('[data-del]').forEach((b) => { b.onclick = () => confirm('Убрать канал из обязательных?') && save({ ...sub, channels: sub.channels.filter((_, i) => i !== Number(b.dataset.del)) }, 'Канал убран'); });
  document.querySelectorAll('[data-up]').forEach((b) => {
    b.onclick = () => {
      const i = Number(b.dataset.up);
      const list = [...sub.channels];
      [list[i - 1], list[i]] = [list[i], list[i - 1]];
      save({ ...sub, channels: list }, 'Порядок сохранён');
    };
  });
  if ($('chTitles')) $('chTitles').onclick = () => save({ ...sub, channels: sub.channels.map((c, i) => ({ ...c, title: document.querySelector(`[data-title="${i}"]`).value.trim().slice(0, 64) })) }, 'Названия сохранены');
  $('chAdd').onclick = async () => {
    $('chErr').textContent = '';
    try {
      const { channel } = await api('admin/channel/parse', { input: $('chNew').value });
      if (sub.channels.some((c) => c.chat.toLowerCase() === channel.chat.toLowerCase())) return void ($('chErr').textContent = 'Этот канал уже в списке');
      if (!channel.ok && !confirm(`${channel.error}\n\nВсё равно добавить?`)) return;
      await save({ ...sub, channels: [...sub.channels, { chat: channel.chat, url: channel.url || (channel.username ? `https://t.me/${channel.username}` : ''), title: (channel.title || '').slice(0, 64) }] }, 'Канал добавлен');
    } catch (e) {
      $('chErr').textContent = e.message;
    }
  };
}

// ---------- рассылка и автоуведомления ----------
let bcTimer;
const BC_STATUS = { running: 'идёт', done: 'завершена', cancelled: 'остановлена' };

async function adminBroadcast() {
  const [{ cfg }, { job }] = await Promise.all([api('admin/summary', {}), api('admin/broadcast/status', {})]);
  const n = cfg.notify;
  $('aBody').innerHTML = `<div class="panel"><h3>Рассылка всем игрокам</h3><textarea class="field area" id="bcText" maxlength="3500" placeholder="Текст сообщения от бота…"></textarea>
      <label class="sw"><input type="checkbox" id="bcBtn" checked><span>Кнопка «🃏 Играть» под сообщением</span></label>
      <div class="row2"><button class="big ghost" id="bcTest">Отправить себе</button><button class="big" id="bcGo">Разослать всем</button></div>
      <p class="note">Сообщение получат все, кто хоть раз открывал игру и не заблокировал бота. Отправка идёт пачками по 25 в секунду (лимит Telegram). Сначала проверьте текст, отправив себе.</p><div class="note ok" id="bcOk"></div><div class="err" id="bcErr"></div></div>
    <div class="panel" id="bcJob"></div>
    <div class="panel"><h3>Автоуведомления от бота</h3>
      <label class="sw"><input type="checkbox" data-n="join" ${n.join ? 'checked' : ''}><span>Кто-то сел за ваш стол</span></label>
      <label class="sw"><input type="checkbox" data-n="start" ${n.start ? 'checked' : ''}><span>Игра началась</span></label>
      <label class="sw"><input type="checkbox" data-n="again" ${n.again ? 'checked' : ''}><span>Новая партия начнётся через 15 секунд</span></label>
      <p class="note">Приходят только тем, кто сейчас не смотрит в игру (свернул или закрыл приложение), с кнопкой «Открыть стол».</p><div class="note ok" id="nOk"></div></div>`;
  const paintJob = (j) => {
    const box = $('bcJob');
    if (!box) return clearInterval(bcTimer);
    if (!j) return void (box.hidden = true);
    box.hidden = false;
    const pct = j.total ? Math.min(100, Math.round(((j.sent + j.failed) / j.total) * 100)) : 100;
    box.innerHTML = `<h3>Последняя рассылка · ${BC_STATUS[j.status] || j.status}</h3><p class="quote"></p><div class="prog"><i style="width:${pct}%"></i></div>
      <div class="kv"><span>Доставлено</span><b>${j.sent}</b><span>Не доставлено (бот заблокирован или не запущен)</span><b>${j.failed}</b><span>Всего игроков</span><b>${j.total}</b><span>Начата</span><b>${when(j.started)}</b></div>
      ${j.status === 'running' ? '<button class="big ghost" id="bcStop">Остановить</button>' : ''}`;
    box.querySelector('.quote').textContent = j.text.length > 160 ? `${j.text.slice(0, 160)}…` : j.text;
    if ($('bcStop')) $('bcStop').onclick = async () => paintJob((await api('admin/broadcast/cancel', {})).job);
    clearInterval(bcTimer);
    if (j.status === 'running') bcTimer = setInterval(async () => { try { paintJob((await api('admin/broadcast/status', {})).job); } catch { /* попробуем ещё */ } }, 2500);
  };
  paintJob(job);
  const send = async (test) => {
    $('bcErr').textContent = '';
    $('bcOk').textContent = '';
    const text = $('bcText').value.trim();
    if (!text) return void ($('bcErr').textContent = 'Напишите текст');
    if (!test && !confirm('Разослать сообщение всем игрокам? Отменить уже отправленное нельзя.')) return;
    try {
      const r = await api('admin/broadcast', { text, button: $('bcBtn').checked, test });
      if (test) $('bcOk').textContent = 'Отправлено вам в бота';
      else { $('bcText').value = ''; paintJob(r.job); $('bcOk').textContent = 'Рассылка запущена'; }
    } catch (e) {
      $('bcErr').textContent = e.message;
    }
  };
  $('bcTest').onclick = () => send(true);
  $('bcGo').onclick = () => send(false);
  document.querySelectorAll('[data-n]').forEach((c) => {
    c.onchange = async () => {
      const notify = Object.fromEntries([...document.querySelectorAll('[data-n]')].map((x) => [x.dataset.n, x.checked]));
      try { await api('admin/settings', { patch: { notify } }); $('nOk').textContent = 'Сохранено'; } catch (e) { $('nOk').textContent = e.message; }
    };
  });
}
