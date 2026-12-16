// Честная раздача (provably fair). Перед партией сервер выбирает случайное зерно и показывает игрокам его отпечаток
// commit = SHA-256(зерно). Колода полностью выводится из зерна, а после партии зерно раскрывается: любой может
// проверить, что SHA-256(зерно) совпадает с показанным заранее и что из зерна получается ровно та колода, что была.
// Тот же алгоритм повторён в web/fair.js, чтобы проверка шла прямо в приложении.
import { SUITS, RANKS } from './engine.js';

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const sha256hex = async (text) => hex(await crypto.subtle.digest('SHA-256', enc.encode(text)));

export function newSeed() {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return hex(b);
}

// Поток случайных 32-битных чисел: блоки SHA-256("зерно:номер").
async function stream(seed) {
  let block = 0;
  let buf = new Uint8Array(0);
  let pos = 0;
  return async () => {
    if (pos + 4 > buf.length) {
      buf = new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(`${seed}:${block++}`)));
      pos = 0;
    }
    const v = ((buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3]) >>> 0;
    pos += 4;
    return v;
  };
}

// Колода из зерна: тасовка Фишера — Йетса, случайный индекс без перекоса (лишние значения отбрасываются).
export async function fairDeck(seed, size = 36) {
  const ranks = RANKS.slice(RANKS.length - size / 4);
  const deck = SUITS.flatMap((s) => [...ranks].map((r) => r + s));
  const next = await stream(seed);
  for (let i = deck.length - 1; i > 0; i--) {
    const n = i + 1;
    const limit = Math.floor(0x100000000 / n) * n;
    let v;
    do v = await next(); while (v >= limit);
    const j = v % n;
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// Хи-квадрат и приблизительное p-значение (приближение Уилсона — Хилферти), для проверки распределения карт.
export function chiSquare(counts) {
  const total = counts.reduce((a, b) => a + b, 0);
  const k = counts.length;
  if (!total || k < 2) return { chi2: 0, df: 0, p: 1 };
  const e = total / k;
  const chi2 = counts.reduce((a, c) => a + ((c - e) ** 2) / e, 0);
  const df = k - 1;
  const z = (Math.cbrt(chi2 / df) - (1 - 2 / (9 * df))) / Math.sqrt(2 / (9 * df));
  const p = 0.5 * erfc(z / Math.SQRT2);
  return { chi2: Math.round(chi2 * 100) / 100, df, p: Math.round(p * 1000) / 1000 };
}

function erfc(x) {
  const t = 1 / (1 + 0.5 * Math.abs(x));
  const y = t * Math.exp(-x * x - 1.26551223 + t * (1.00002368 + t * (0.37409196 + t * (0.09678418 + t * (-0.18628806 + t * (0.27886807 + t * (-1.13520398 + t * (1.48851587 + t * (-0.82215223 + t * 0.17087277)))))))));
  return x >= 0 ? y : 2 - y;
}
