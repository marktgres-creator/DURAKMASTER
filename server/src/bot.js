// Бот: смотрит только на свою руку, стол, козырь и размер колоды — как обычный игрок.
// Возвращает одно действие для apply(); недопустимое действие сервер заменит запасным.
import { apply, beats, RANKS } from './engine.js';

const rank = (c) => RANKS.indexOf(c[0]);
// «Цена» карты: козыри всегда дороже любой некозырной.
const cost = (c, trump) => rank(c) + (c[1] === trump ? 20 : 0);
const cheapFirst = (cards, trump) => [...cards].sort((a, b) => cost(a, trump) - cost(b, trump));

function legal(g, seat, action) {
  try {
    apply(g, seat, action);
    return true;
  } catch {
    return false;
  }
}

// Чем отбить каждую открытую карту: от старших атак к младшим, каждый раз самой дешёвой подходящей картой.
// Если отбить всё нечем — null.
function defencePlan(g, hand) {
  const open = g.table.filter((p) => !p.d).map((p) => p.a).sort((a, b) => cost(b, g.trump) - cost(a, g.trump));
  const free = [...hand];
  const plan = [];
  for (const attack of open) {
    const card = cheapFirst(free.filter((c) => beats(c, attack, g.trump)), g.trump)[0];
    if (!card) return null;
    plan.push({ attack, card });
    free.splice(free.indexOf(card), 1);
  }
  return plan;
}

// Пока колода не кончилась, дорогие козыри на мелочь не тратим — проще взять.
function worthTaking(g, plan) {
  if (!plan) return true;
  if (g.deck.length <= 4) return false;
  const spent = plan.filter((x) => x.card[1] === g.trump && x.attack[1] !== g.trump);
  return spent.length >= 2 || spent.some((x) => rank(x.card) >= RANKS.indexOf('J'));
}

export function botMove(g, seat) {
  const hand = g.hands[seat];

  if (seat === g.defender) {
    if (g.taking || !g.table.some((p) => !p.d)) return null;
    const plan = defencePlan(g, hand);
    if (g.opts.transfer && !g.table.some((p) => p.d)) {
      const same = hand.filter((c) => c[0] === g.table[0].a[0]);
      // переводим некозырной картой; козырной — только если отбиться всё равно нечем
      for (const card of cheapFirst(same, g.trump)) {
        if ((card[1] !== g.trump || !plan) && legal(g, seat, { type: 'transfer', card })) return { type: 'transfer', card };
      }
    }
    if (worthTaking(g, plan)) return { type: 'take' };
    return { type: 'defend', card: plan[0].card, target: plan[0].attack };
  }

  // Атака: самая дешёвая карта. Подкидывание: любые некозыри, козыри — только когда колода кончилась.
  for (const card of cheapFirst(hand, g.trump)) {
    if (g.table.length && card[1] === g.trump && g.deck.length) continue;
    if (legal(g, seat, { type: 'attack', card })) return { type: 'attack', card };
  }
  return g.table.length ? { type: 'done' } : null;
}
