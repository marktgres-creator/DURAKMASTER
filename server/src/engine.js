// Подкидной дурак на двоих, 36 карт. Чистая логика без сети.
export const RANKS = ['6', '7', '8', '9', 'T', 'J', 'Q', 'K', 'A'];
export const SUITS = ['S', 'H', 'D', 'C'];

const rank = (c) => RANKS.indexOf(c[0]);
const suit = (c) => c[1];

function randomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}

export function shuffledDeck() {
  const deck = SUITS.flatMap((s) => RANKS.map((r) => r + s));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function newGame(deck = shuffledDeck()) {
  deck = [...deck];
  const hands = [deck.splice(0, 6), deck.splice(0, 6)];
  // Козырь — последняя карта колоды, раздаётся последней.
  const trump = suit(deck[deck.length - 1]);
  const trumpCard = deck[deck.length - 1];
  const lowest = (h) => Math.min(...h.filter((c) => suit(c) === trump).map(rank), 99);
  const attacker = lowest(hands[1]) < lowest(hands[0]) ? 1 : 0;
  return { deck, hands, trump, trumpCard, table: [], attacker, taking: false, limit: 6, over: false, loser: null };
}

export function beats(defence, attack, trump) {
  if (suit(defence) === suit(attack)) return rank(defence) > rank(attack);
  return suit(defence) === trump;
}

function remove(hand, card) {
  const i = hand.indexOf(card);
  if (i < 0) throw new Error('Нет такой карты');
  hand.splice(i, 1);
}

function endRound(g, taken) {
  const defender = 1 - g.attacker;
  if (taken) g.hands[defender].push(...g.table.flatMap((p) => (p.d ? [p.a, p.d] : [p.a])));
  g.table = [];
  g.taking = false;
  for (const p of [g.attacker, defender]) {
    while (g.hands[p].length < 6 && g.deck.length) g.hands[p].push(g.deck.shift());
  }
  if (!taken) g.attacker = defender;
  g.limit = Math.min(6, g.hands[1 - g.attacker].length);
  const empty = g.hands.map((h) => h.length === 0);
  if (!g.deck.length && (empty[0] || empty[1])) {
    g.over = true;
    g.loser = empty[0] && empty[1] ? null : empty[0] ? 1 : 0;
  }
}

// Возвращает новое состояние; при недопустимом ходе бросает ошибку.
export function apply(state, player, action) {
  const g = structuredClone(state);
  if (g.over) throw new Error('Игра окончена');
  const defender = 1 - g.attacker;
  const open = g.table.filter((p) => !p.d);

  switch (action.type) {
    case 'attack': {
      if (player !== g.attacker) throw new Error('Сейчас не ваша атака');
      if (g.table.length >= g.limit) throw new Error('Больше подкидывать нельзя');
      const ranks = g.table.flatMap((p) => [p.a, p.d]).filter(Boolean).map((c) => c[0]);
      if (g.table.length && !ranks.includes(action.card?.[0])) throw new Error('Такого достоинства нет на столе');
      remove(g.hands[player], action.card);
      g.table.push({ a: action.card, d: null });
      break;
    }
    case 'defend': {
      if (player !== defender || g.taking) throw new Error('Сейчас нельзя отбиваться');
      const pair = g.table.find((p) => p.a === action.target && !p.d);
      if (!pair) throw new Error('Нечего бить');
      if (!g.hands[player].includes(action.card)) throw new Error('Нет такой карты');
      if (!beats(action.card, pair.a, g.trump)) throw new Error('Эта карта не бьёт');
      remove(g.hands[player], action.card);
      pair.d = action.card;
      if (!g.hands[player].length && g.table.every((p) => p.d)) endRound(g, false);
      break;
    }
    case 'take':
      if (player !== defender || !open.length || g.taking) throw new Error('Сейчас нельзя взять');
      g.taking = true;
      break;
    case 'done':
      if (player !== g.attacker || !g.table.length) throw new Error('Сейчас нельзя завершить ход');
      if (!g.taking && open.length) throw new Error('Не все карты отбиты');
      endRound(g, g.taking);
      break;
    default:
      throw new Error('Неизвестное действие');
  }
  return g;
}

// Чей сейчас ход (на кого идёт таймер).
export function actor(g) {
  if (g.over) return null;
  if (g.taking) return g.attacker;
  return g.table.some((p) => !p.d) ? 1 - g.attacker : g.attacker;
}

// Время хода вышло: игрок, который должен был ходить, проигрывает.
export function timeout(state) {
  const g = structuredClone(state);
  if (g.over) return g;
  g.loser = actor(g);
  g.over = true;
  g.timedOut = true;
  return g;
}

// То, что видит конкретный игрок: чужие карты и колода не отдаются.
export function viewFor(g, player) {
  return {
    you: player,
    hand: g.hands[player],
    opponentCount: g.hands[1 - player].length,
    deckCount: g.deck.length,
    trump: g.trump,
    trumpCard: g.deck.length ? g.trumpCard : null,
    table: g.table,
    attacker: g.attacker,
    taking: g.taking,
    over: g.over,
    loser: g.loser,
    timedOut: !!g.timedOut,
    actor: actor(g),
  };
}
