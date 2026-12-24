// Деньги считаем целыми «микро-долларами» (1 USDT = 1 000 000), чтобы не терять копейки на дробных числах.
export const MICRO = 1_000_000;
export const toMicros = (usd) => Math.round(Number(usd) * MICRO);
export const CENT = 10_000; // все суммы в системе кратны центу, чтобы на экране копейки не расходились
export const fmt = (m) => (m / MICRO).toFixed(2);

// Настройки по умолчанию; владелец меняет их в админке без деплоя (хранятся в базе, поверх этих значений).
export const DEFAULTS = {
  minStake: 250_000, // 0.25 $
  maxStake: 500 * MICRO,
  // Доля банка (в %) по местам, от проигравшего к победителю. Остаток банка — комиссия владельца.
  // 2 игрока: 0/95 (5% владельцу); 3: 0/30/60 (10%); 4: 0/20/30/40 (10%).
  payouts: { 2: [0, 95], 3: [0, 30, 60], 4: [0, 20, 30, 40] },
  // Комиссия сервиса (то, что остаётся нам) сверх того, что берёт сам кошелёк. Игрок видит её до оплаты.
  deposit: { min: 1 * MICRO, max: 1000 * MICRO, feePct: 2, feeFixed: 0 },
  withdraw: { min: 2 * MICRO, feePct: 1.5, feeFixed: 200_000, autoLimit: 50 * MICRO, dailyLimit: 500 * MICRO },
  // Ончейн-вывод: администрация отправляет вручную, поэтому комиссия и минимум свои на каждую сеть (расход на газ).
  chainOut: { ton: { min: 2 * MICRO, feeFixed: 300_000 }, trc20: { min: 10 * MICRO, feeFixed: 3 * MICRO }, erc20: { min: 20 * MICRO, feeFixed: 5 * MICRO } },
  providers: { cryptobot: { enabled: true }, xrocket: { enabled: true } },
  // Оценка собственных расходов кошельков, нужна только чтобы в аналитике считать чистую прибыль.
  providerCost: { cryptobot: { depositPct: 0, withdrawFixed: 0 }, xrocket: { depositPct: 0, withdrawFixed: 0 } },
  // Бусты платные: цена зависит от банка стола (ставка × число игроков), списывается с внутреннего баланса и не возвращается.
  // Цена ≈ эффект буста в процентах банка × 1.5–2: откат ≈ 1.5% банка, подсветка ≈ 1–2%, подсмотр ≈ 5–6%.
  boosts: {
    enabled: true,
    tiers: [ // upTo — верхняя граница банка (не включая); у последнего уровня границы нет
      { upTo: 5 * MICRO, undo: 150_000, hint: 100_000, peek: 400_000 },
      { upTo: 40 * MICRO, undo: 750_000, hint: 400_000, peek: 2 * MICRO },
      { upTo: 200 * MICRO, undo: 3 * MICRO, hint: 1_500_000, peek: 8 * MICRO },
      { upTo: 1000 * MICRO, undo: 12 * MICRO, hint: 6 * MICRO, peek: 30 * MICRO },
      { upTo: 5000 * MICRO, undo: 45 * MICRO, hint: 22 * MICRO, peek: 110 * MICRO },
      { upTo: null, undo: 180 * MICRO, hint: 90 * MICRO, peek: 400 * MICRO },
    ],
    steps: { undo: [100, 160, 240], hint: [100], peek: [100, 200] }, // % от базовой цены на 1-й, 2-й, 3-й раз за партию; длина списка = лимит
    daily: [20 * MICRO, 100 * MICRO, 500 * MICRO], // суточный предел трат одного игрока на бусты: столы T1–T2, T3–T4, T5 и выше
  },
  turnoverRatio: 0, // вывод разрешён после оборота ≥ N × сумма пополнений (0 — не требовать)
  maintenance: false, // true — платные столы временно закрыты
  // Обязательная подписка: без неё игра и общий чат не открываются. Бот должен быть админом каждого канала.
  subscribe: { required: true, channels: [{ chat: '@DurakNMaster_INFO', url: 'https://t.me/DurakNMaster_INFO', title: 'Durak Master · новости' }] },
  // Сообщения от бота игрокам, которые сейчас не смотрят в игру: кто-то сел за стол, партия началась, новая партия вот-вот начнётся.
  notify: { join: true, start: true, again: true },
  // Кнопка «пауза всего»: столы, ставки, пополнения и выводы останавливаются, игроки видят причину.
  kill: { on: false, reason: '' },
  // Флаги функций: включать и выключать без релиза.
  features: { undo: true, hint: true, peek: true, chat: true, promo: true, cheat: true, bots: true, cups: true, friends: true, replays: true, seasons: false },
  // Рефералка: пригласившему — pct% от комиссии, которую принёс приглашённый, первые days дней, но не больше capPerFriend с одного друга.
  // Платится только из уже полученной комиссии — в минус не уходит. При комиссии стола 5–10% это 1–2% от ставок друга.
  referral: { enabled: true, pct: 20, days: 180, capPerFriend: 25 * MICRO, minClaim: 100_000, coins: 100 },
  // Статусы по обороту за 30 дней: rakeback — % от комиссии, возвращаемый игроку этого статуса (по умолчанию 0 — только косметика и фишки).
  vip: { rakeback: [0, 0, 0, 0, 0, 0] },
  cups: { noShowMin: 3 }, // через сколько минут неявки на турнирный матч засчитывается поражение
  replayDays: 14, // сколько дней хранятся повторы партий
  promoWager: 1, // бонус по промокоду можно вывести после оборота ставок ≥ N × полученные бонусы (0 — сразу)
  // Антифрод: пороги правил и автозаморозка по каждому правилу.
  fraud: {
    ipPerHour: 10, accountsPerIp: 3, withdrawDay: 200 * MICRO, quickOutMinutes: 60, winStreak: 6, bigPot: 20 * MICRO, newAccountHours: 48,
    autoFreeze: { ip_many: false, ip_shared: false, withdraw_day: false, quick_out: false, win_streak: false, big_win_new: false, linked_match: false },
  },
  newAccountWithdrawHours: 24, // выводы аккаунтов моложе N часов идут на ручную проверку (0 — нет задержки)
  sec: { confirmOver: 100 * MICRO }, // одобрение вывода и начисление от этой суммы — только с кодом из бота
  chat: { badWords: [] }, // слова, которые в чатах заменяются звёздочками
  replies: ['Здравствуйте! Спасибо за обращение, разбираемся и скоро ответим.', 'Вывод обработан, проверьте кошелёк. Если деньги не пришли за час — напишите нам.', 'Для верификации пришлите сюда фото паспорта (разворот с фото) и селфи с паспортом в руке.'],
  operators: [], // помощники: { id, name, roles: ['money','withdrawals','players','tables','support','settings'] }
  alerts: true, // присылать владельцу в бота тревоги антифрода, крупные выводы и новые обращения
};

export function validSubscribe(s) {
  if (!s || typeof s.required !== 'boolean' || !Array.isArray(s.channels) || s.channels.length > 10) return false;
  return s.channels.every((c) => c && (/^@[A-Za-z][A-Za-z0-9_]{3,31}$/.test(c.chat) || /^-100\d{5,20}$/.test(c.chat))
    && (c.url === '' || /^https:\/\/t\.me\/[A-Za-z0-9_+/-]{2,64}$/.test(c.url)) && typeof c.title === 'string' && c.title.length <= 64);
}

export const validNotify = (n) => !!n && ['join', 'start', 'again'].every((k) => typeof n[k] === 'boolean');

// Комиссия сервиса округляется вверх до цента.
export const calcFee = (amount, { feePct = 0, feeFixed = 0 }) => Math.ceil(((amount * feePct) / 100 + feeFixed) / CENT - 1e-9) * CENT;

export function validStake(s, cfg = DEFAULTS) {
  return s === 0 || (Number.isInteger(s) && s >= cfg.minStake && s <= cfg.maxStake && s % 10_000 === 0);
}

// Делим банк: места от проигравшего (0) к победителю (n-1). Остаток от округления уходит владельцу.
export function splitPot(pot, n, payouts = DEFAULTS.payouts) {
  const pct = payouts[n];
  if (!pct || pct.length !== n) throw new Error(`Нет таблицы выплат на ${n} игроков`);
  const prizes = pct.map((p) => Math.floor((pot * p) / 100 / CENT) * CENT); // призы кратны центу, остаток уходит владельцу
  return { prizes, rake: pot - prizes.reduce((a, b) => a + b, 0) };
}

// Проверка таблицы выплат при сохранении из админки: суммы не выше 100% и не убывают к победителю.
export function validPayouts(payouts) {
  for (const n of [2, 3, 4]) {
    const p = payouts?.[n];
    if (!Array.isArray(p) || p.length !== n || p.some((x) => typeof x !== 'number' || x < 0 || x > 100)) return false;
    if (p.reduce((a, b) => a + b, 0) > 100 || p.some((x, i) => i && x < p[i - 1])) return false;
  }
  return true;
}

// ---- бусты ----
export const BOOST_KINDS = ['undo', 'hint', 'peek'];

export function tierOf(pot, tiers = DEFAULTS.boosts.tiers) {
  const i = tiers.findIndex((t) => t.upTo === null || pot < t.upTo);
  return i < 0 ? tiers.length - 1 : i;
}

// Цены бустов на партию с банком pot: по каждому виду — список цен на 1-й, 2-й, ... раз. Банк меньше 1 $ — цены пропорционально ниже.
export function boostPrices(pot, cfg = DEFAULTS.boosts) {
  const tier = tierOf(pot, cfg.tiers);
  const scale = pot < MICRO ? Math.max(pot, 1) / MICRO : 1;
  const prices = {};
  for (const kind of BOOST_KINDS) {
    prices[kind] = cfg.steps[kind].map((pct) => Math.max(CENT, Math.ceil((cfg.tiers[tier][kind] * scale * pct) / 100 / CENT - 1e-9) * CENT));
  }
  return { tier, prices };
}

export const dailyBoostCap = (tier, cfg = DEFAULTS.boosts) => cfg.daily[tier <= 1 ? 0 : tier <= 3 ? 1 : 2];

export function validBoosts(b) {
  const num = (x) => typeof x === 'number' && Number.isFinite(x) && x >= 0;
  if (!b || typeof b.enabled !== 'boolean' || !Array.isArray(b.tiers) || b.tiers.length < 1) return false;
  if (!b.tiers.every((t, i) => BOOST_KINDS.every((k) => num(t[k])) && (i === b.tiers.length - 1 ? t.upTo === null : num(t.upTo) && t.upTo > 0 && (i === 0 || t.upTo > b.tiers[i - 1].upTo)))) return false;
  if (!BOOST_KINDS.every((k) => Array.isArray(b.steps?.[k]) && b.steps[k].length <= 10 && b.steps[k].every((x) => num(x) && x > 0))) return false;
  return Array.isArray(b.daily) && b.daily.length === 3 && b.daily.every(num);
}
