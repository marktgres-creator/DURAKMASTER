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
  providers: { cryptobot: { enabled: true }, xrocket: { enabled: true } },
  // Оценка собственных расходов кошельков, нужна только чтобы в аналитике считать чистую прибыль.
  providerCost: { cryptobot: { depositPct: 0, withdrawFixed: 0 }, xrocket: { depositPct: 0, withdrawFixed: 0 } },
  turnoverRatio: 0, // вывод разрешён после оборота ≥ N × сумма пополнений (0 — не требовать)
  maintenance: false, // true — платные столы временно закрыты
};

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
