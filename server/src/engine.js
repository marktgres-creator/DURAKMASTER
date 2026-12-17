// Дурак на 2–4 игрока: подкидной и переводной, колода 24/36/52. Чистая логика без сети.
export const RANKS = '23456789TJQKA';
export const SUITS = ['S', 'H', 'D', 'C'];
const ranksFor = (size) => RANKS.slice(RANKS.length - size / 4);

const rank = (c) => RANKS.indexOf(c[0]);
const suit = (c) => c[1];

function randomInt(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}

export function shuffledDeck(size = 36) {
  const deck = SUITS.flatMap((s) => [...ranksFor(size)].map((r) => r + s));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

export function cleanOpts(o = {}) {
  return {
    seats: [2, 3, 4].includes(o.seats) ? o.seats : 2,
    deckSize: [24, 36, 52].includes(o.deckSize) ? o.deckSize : 36,
    transfer: o.transfer === true,
    public: o.public === true, // открытый стол виден в «Найти игру»
    stake: Number.isInteger(o.stake) && o.stake > 0 ? o.stake : 0, // ставка с каждого игрока в микро-долларах; 0 — игра без денег. Границы проверяет банк при заморозке ставки, чтобы неверная ставка отклонялась, а не превращалась в бесплатный стол
    cheat: o.cheat === true, // шулерный режим: можно ходить не по правилам, но соперники могут поймать
    bots: [1, 2, 3].includes(o.bots) ? o.bots : 0, // тренировка с ботами: бесплатно, вне статистики
  };
}

// Стол с ботами — всегда бесплатный и закрытый, мест = боты + игрок.
export function cleanRoomOpts(o = {}) {
  const c = cleanOpts(o);
  if (c.bots) Object.assign(c, { seats: c.bots + 1, stake: 0, public: false });
  return c;
}

export function newGame(n = 2, opts = {}, deck) {
  const o = cleanOpts({ ...opts, seats: n });
  deck = deck ? [...deck] : shuffledDeck(o.deckSize);
  const trumpCard = deck[deck.length - 1]; // лежит снизу колоды; при 4 игроках и 24 картах уходит последнему
  const trump = suit(trumpCard);
  const hands = Array.from({ length: n }, () => deck.splice(0, 6));
  const lowest = (h) => Math.min(...h.filter((c) => suit(c) === trump).map(rank), 99);
  let attacker = 0;
  hands.forEach((h, i) => { if (lowest(h) < lowest(hands[attacker])) attacker = i; });
  const g = { opts: o, n, deck, hands, trump, trumpCard, table: [], attacker, defender: 0, taking: false, passed: [], over: false, loser: null, out: [], discarded: 0 };
  g.defender = nextActive(g, attacker);
  return g;
}

export function beats(defence, attack, trump) {
  if (suit(defence) === suit(attack)) return rank(defence) > rank(attack);
  return suit(defence) === trump;
}

const alive = (g, p) => g.hands[p].length > 0;
function nextActive(g, from) {
  for (let i = 1; i <= g.n; i++) {
    const p = (from + i) % g.n;
    if (alive(g, p)) return p;
  }
  return from;
}

function remove(hand, card) {
  const i = hand.indexOf(card);
  if (i < 0) throw new Error('Нет такой карты');
  hand.splice(i, 1);
}

// Сколько всего пар можно положить на стол.
const limitOf = (g) => Math.min(6, g.hands[g.defender].length + g.table.filter((p) => p.d).length);
const tableRanks = (g) => g.table.flatMap((p) => [p.a, p.d]).filter(Boolean).map((c) => c[0]);
const attackers = (g) => [...Array(g.n).keys()].filter((p) => p !== g.defender && alive(g, p));

function endRound(g, taken, taker = g.defender) {
  const def = g.defender;
  if (taken) g.hands[taker].push(...g.table.flatMap((p) => (p.d ? [p.a, p.d] : [p.a])));
  else g.discarded = (g.discarded || 0) + g.table.reduce((n, p) => n + (p.d ? 2 : 1), 0);
  g.table = [];
  g.taking = false;
  g.passed = [];
  g.bout = (g.bout || 0) + 1; // номер раздачи: после «бито» или «беру» карты добираются, и начинается новая раздача
  // добор: сначала атакующие по кругу, защитник последним
  const order = [];
  for (let i = 0; i < g.n; i++) {
    const p = (g.attacker + i) % g.n;
    if (p !== def) order.push(p);
  }
  order.push(def);
  for (const p of order) while (g.hands[p].length < 6 && g.deck.length) g.hands[p].push(g.deck.shift());

  if (!g.deck.length) {
    for (let p = 0; p < g.n; p++) if (!alive(g, p) && !g.out.includes(p)) g.out.push(p);
  }
  const left = [...Array(g.n).keys()].filter((p) => alive(g, p));
  if (!g.deck.length && left.length <= 1) {
    g.over = true;
    g.loser = left.length ? left[0] : null;
    return;
  }
  // взял защитник — ходит следующий за ним; отбился (или карты забрал пойманный шулер) — ходит сам защитник
  g.attacker = (taken && taker === def) || !alive(g, def) ? nextActive(g, def) : def;
  g.defender = nextActive(g, g.attacker);
}

// После каждого действия: не пора ли закончить раунд.
function settle(g) {
  if (g.over || !g.table.length) return;
  const beaten = g.table.every((p) => p.d);
  if (!g.hands[g.defender].length && beaten) return endRound(g, false);
  if (!g.taking && !beaten) return;
  const atk = attackers(g);
  const done = g.table.length >= limitOf(g) || atk.every((p) => g.passed.includes(p));
  if (done) endRound(g, g.taking);
}

// Возвращает новое состояние; при недопустимом ходе бросает ошибку.
// strict — проверять как в обычной игре даже в шулерном режиме (для подсветки ходов и ботов).
export function apply(state, player, action, strict = false) {
  const g = structuredClone(state);
  if (g.over) throw new Error('Игра окончена');
  const open = g.table.filter((p) => !p.d);
  const cheat = !!g.opts.cheat && !strict;

  switch (action.type) {
    case 'attack': {
      if (player === g.defender) throw new Error('Вы отбиваетесь');
      if (!alive(g, player)) throw new Error('У вас нет карт');
      if (!g.table.length && player !== g.attacker) throw new Error('Первым ходит атакующий');
      if (g.table.length >= limitOf(g)) throw new Error('Больше подкидывать нельзя');
      if (!g.hands[player].includes(action.card)) throw new Error('Нет такой карты');
      const wrong = g.table.length && !tableRanks(g).includes(action.card[0]);
      if (wrong && !cheat) throw new Error('Такого достоинства нет на столе');
      remove(g.hands[player], action.card);
      g.table.push({ a: action.card, d: null, by: player, ...(wrong ? { x: 1 } : {}) }); // x — подкинул не по правилам (видно только серверу)
      g.passed = [];
      break;
    }
    case 'defend': {
      if (player !== g.defender || g.taking) throw new Error('Сейчас нельзя отбиваться');
      const pair = g.table.find((p) => p.a === action.target && !p.d);
      if (!pair) throw new Error('Нечего бить');
      if (!g.hands[player].includes(action.card)) throw new Error('Нет такой карты');
      const wrong = !beats(action.card, pair.a, g.trump);
      if (wrong && !cheat) throw new Error('Эта карта не бьёт');
      remove(g.hands[player], action.card);
      pair.d = action.card;
      if (wrong) pair.y = 1; // отбился не по правилам
      g.passed = [];
      break;
    }
    case 'transfer': {
      if (!g.opts.transfer) throw new Error('Перевод выключен');
      if (player !== g.defender || g.taking || !g.table.length || g.table.some((p) => p.d)) throw new Error('Перевести нельзя');
      if (!g.hands[player].includes(action.card)) throw new Error('Нет такой карты');
      if (action.card[0] !== g.table[0].a[0]) throw new Error('Переводить можно только картой того же достоинства');
      const next = nextActive(g, player);
      if (next === player || g.hands[next].length < g.table.length + 1) throw new Error('У следующего игрока мало карт');
      remove(g.hands[player], action.card);
      g.table.push({ a: action.card, d: null, by: player });
      g.attacker = player;
      g.defender = next;
      g.passed = [];
      break;
    }
    case 'take':
      if (player !== g.defender || !open.length || g.taking) throw new Error('Сейчас нельзя взять');
      g.taking = true;
      g.passed = [];
      break;
    case 'done':
      if (player === g.defender || !g.table.length || !alive(g, player)) throw new Error('Сейчас нельзя завершить ход');
      if (!g.taking && open.length) throw new Error('Не все карты отбиты');
      if (!g.passed.includes(player)) g.passed.push(player);
      break;
    case 'catch': { // «Шулер!»: игрок указывает на пару на столе
      if (!g.opts.cheat) throw new Error('Это не шулерный стол');
      if (!alive(g, player) && !g.table.some((p) => p.by === player)) throw new Error('Вы уже вышли из игры');
      if ((g.noCatch || {})[player] === (g.bout || 0)) throw new Error('В этой раздаче вы уже ошиблись с обвинением');
      const pair = g.table.find((p) => p.a === action.target);
      if (!pair) throw new Error('Такой карты на столе нет');
      const def = g.defender;
      const defCheat = pair.y && player !== def;
      const atkCheat = pair.x && player !== pair.by;
      if (defCheat) {
        g.lastCatch = { by: player, who: def, ok: true, card: pair.d, bout: g.bout || 0 };
        endRound(g, true); // пойманный защитник забирает всё со стола
        return g;
      }
      if (atkCheat) {
        const who = pair.by;
        g.lastCatch = { by: player, who, ok: true, card: pair.a, bout: g.bout || 0 };
        endRound(g, true, who); // пойманный подкидывающий забирает все карты со стола, защитник считается отбившимся
        return g;
      }
      // ложное обвинение: обвинитель тянет карту из колоды и до конца раздачи больше не ловит
      g.noCatch = { ...(g.noCatch || {}), [player]: g.bout || 0 };
      if (g.deck.length) g.hands[player].push(g.deck.shift());
      g.lastCatch = { by: player, who: null, ok: false, card: action.target, bout: g.bout || 0 };
      return g;
    }
    default:
      throw new Error('Неизвестное действие');
  }
  settle(g);
  return g;
}

// Чей сейчас ход (на кого идёт таймер).
export function actor(g) {
  if (g.over) return null;
  if (!g.taking && g.table.some((p) => !p.d)) return g.defender;
  if (!g.table.length) return g.attacker;
  for (let i = 0; i < g.n; i++) {
    const p = (g.attacker + i) % g.n;
    if (p !== g.defender && alive(g, p) && !g.passed.includes(p)) return p;
  }
  return g.attacker;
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

// Игрок вышел посреди партии: ему засчитывается поражение.
export function forfeit(state, player) {
  const g = structuredClone(state);
  if (g.over) return g;
  g.over = true;
  g.loser = player;
  g.left = true;
  return g;
}

// То, что видит конкретный игрок: чужие карты и колода не отдаются.
function accepts(g, player, action) {
  try {
    apply(g, player, action, true);
    return true;
  } catch {
    return false;
  }
}

// Какие карты игрок может сейчас перевести (нужно для маркера «перевод» на столе).
export function transferCards(g, player) {
  if (g.over || player !== g.defender) return [];
  return g.hands[player].filter((c) => accepts(g, player, { type: 'transfer', card: c }));
}

// Какими картами игрок может сходить прямо сейчас (для подсветки).
export function playableCards(g, player) {
  if (g.over || actor(g) !== player) return [];
  const hand = g.hands[player];
  if (player === g.defender) {
    const open = g.table.filter((p) => !p.d);
    return hand.filter((c) => accepts(g, player, { type: 'transfer', card: c }) || open.some((p) => accepts(g, player, { type: 'defend', card: c, target: p.a })));
  }
  return hand.filter((c) => accepts(g, player, { type: 'attack', card: c }));
}

export function viewFor(g, player) {
  return {
    you: player,
    n: g.n,
    opts: g.opts,
    hand: g.hands[player],
    counts: g.hands.map((h) => h.length),
    deckCount: g.deck.length,
    discarded: g.discarded || 0,
    trump: g.trump,
    trumpCard: g.deck.includes(g.trumpCard) ? g.trumpCard : null,
    table: g.table.map(({ a, d, by }) => ({ a, d, by })), // отметки нечестных ходов игрокам не показываем
    attacker: g.attacker,
    defender: g.defender,
    taking: g.taking,
    passed: g.passed,
    over: g.over,
    loser: g.loser,
    out: g.out,
    timedOut: !!g.timedOut,
    left: !!g.left,
    actor: actor(g),
    transfer: transferCards(g, player),
    ...(g.lastCatch ? { lastCatch: g.lastCatch } : {}),
  };
}

// Полный вид для наблюдения из админки и для повтора партии: все руки, колода, отметки шулерских ходов.
export function godView(g) {
  return {
    n: g.n, opts: g.opts, hands: g.hands, deck: g.deck, trump: g.trump, trumpCard: g.trumpCard, table: g.table, attacker: g.attacker, defender: g.defender,
    taking: g.taking, passed: g.passed, over: g.over, loser: g.loser, out: g.out, discarded: g.discarded || 0, actor: actor(g), timedOut: !!g.timedOut, left: !!g.left, lastCatch: g.lastCatch || null,
  };
}

// ---- бот для тренировки: простая, но не глупая стратегия ----
const value = (g, c) => RANKS.indexOf(c[0]) + (c[1] === g.trump ? 20 : 0); // козыри дороже
const cheapest = (g, cards) => [...cards].sort((x, y) => value(g, x) - value(g, y))[0];

export function botMove(g, seat) {
  if (g.over || actor(g) !== seat) return null;
  const hand = g.hands[seat];
  const ok = (a) => accepts(g, seat, a);
  if (seat === g.defender) {
    const open = g.table.filter((p) => !p.d);
    if (g.opts.transfer && !g.table.some((p) => p.d)) {
      const t = hand.filter((c) => c[1] !== g.trump && ok({ type: 'transfer', card: c }));
      if (t.length) return { type: 'transfer', card: cheapest(g, t) };
    }
    for (const p of open) {
      const can = hand.filter((c) => ok({ type: 'defend', card: c, target: p.a }));
      if (!can.length) return { type: 'take' };
      const c = cheapest(g, can);
      // старший козырь в начале партии жалко: лучше взять мелочь
      if (c[1] === g.trump && RANKS.indexOf(c[0]) >= RANKS.indexOf('Q') && g.deck.length >= 10 && g.table.length <= 2) return { type: 'take' };
      return { type: 'defend', card: c, target: p.a };
    }
    return { type: 'take' };
  }
  if (!g.table.length) {
    const plain = hand.filter((c) => c[1] !== g.trump);
    const pool = plain.length ? plain : hand;
    // ходим самой мелкой, предпочитая масть, где есть пара
    const pair = pool.filter((c) => pool.some((d) => d !== c && d[0] === c[0]));
    return { type: 'attack', card: cheapest(g, pair.length && value(g, cheapest(g, pair)) <= value(g, cheapest(g, pool)) + 2 ? pair : pool) };
  }
  const extra = hand.filter((c) => ok({ type: 'attack', card: c }));
  const late = !g.deck.length;
  const good = extra.filter((c) => (g.taking || late ? c[1] !== g.trump || late : c[1] !== g.trump && RANKS.indexOf(c[0]) < RANKS.indexOf('J')));
  if (good.length) return { type: 'attack', card: cheapest(g, good) };
  return { type: 'done' };
}

// Места по итогам партии, от победителя к проигравшему: сначала вышедшие из игры по порядку,
// затем оставшиеся по числу карт (при выходе или таймауте партия обрывается), проигравший последний.
export function finishOrder(g) {
  const seats = g.hands.map((_, i) => i);
  const rest = seats.filter((s) => !g.out.includes(s) && s !== g.loser).sort((a, b) => g.hands[a].length - g.hands[b].length || a - b);
  return [...g.out, ...rest, ...(g.loser === null ? [] : [g.loser])];
}
