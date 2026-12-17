import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanOpts, newGame, apply, beats, viewFor, shuffledDeck, actor, timeout, playableCards, transferCards } from '../server/src/engine.js';

test('колоды 24/36/52 без повторов', () => {
  for (const s of [24, 36, 52]) assert.equal(new Set(shuffledDeck(s)).size, s);
});

test('правила битья', () => {
  assert.ok(beats('7S', '6S', 'H'));
  assert.ok(beats('6H', 'AS', 'H'));
  assert.ok(!beats('AD', '6S', 'H'));
});

test('чужие карты не отдаются клиенту', () => {
  const g = newGame(3, { deckSize: 36 });
  const view = JSON.stringify(viewFor(g, 0));
  for (const c of [...g.hands[1], ...g.hands[2]]) assert.ok(!view.includes(`"${c}"`));
});

test('нельзя ходить не в свою очередь и чужой картой', () => {
  const g = newGame(2);
  const other = 1 - g.attacker;
  assert.throws(() => apply(g, other, { type: 'attack', card: g.hands[other][0] }));
  assert.throws(() => apply(g, g.attacker, { type: 'attack', card: g.hands[other][0] }));
});

test('перевод: карта того же достоинства передаёт атаку дальше', () => {
  const deck = shuffledDeck(36);
  let g = newGame(3, { deckSize: 36, transfer: true }, deck);
  g.hands[g.attacker] = ['7S', '8H', '9D', 'TC', 'JS', 'QH'];
  g.hands[g.defender] = ['7D', 'AC', '6C', '6D', 'KS', 'KD'];
  g.trump = 'H';
  const [a, d] = [g.attacker, g.defender];
  g = apply(g, a, { type: 'attack', card: '7S' });
  g = apply(g, d, { type: 'transfer', card: '7D' });
  assert.equal(g.attacker, d);
  assert.notEqual(g.defender, d);
  assert.equal(g.table.length, 2);
  assert.throws(() => apply(newGame(2, { transfer: false }), 0, { type: 'transfer', card: 'x' }));
});

test('время вышло — проигрывает тот, кто должен ходить', () => {
  let g = newGame(2);
  assert.equal(actor(g), g.attacker);
  assert.equal(timeout(g).loser, g.attacker);
  g = apply(g, g.attacker, { type: 'attack', card: g.hands[g.attacker][0] });
  assert.equal(actor(g), g.defender);
  const t = timeout(g);
  assert.ok(t.over && t.timedOut && t.loser === g.defender);
  assert.throws(() => apply(t, 0, { type: 'take' }));
});

function randomMove(g) {
  const legal = [];
  for (let p = 0; p < g.n; p++) {
    const moves = [{ type: 'take' }, { type: 'done' }];
    for (const card of g.hands[p]) {
      moves.push({ type: 'attack', card }, { type: 'transfer', card });
      for (const { a } of g.table) moves.push({ type: 'defend', card, target: a });
    }
    for (const m of moves) { try { legal.push(apply(g, p, m)); } catch { /* недопустимый ход */ } }
  }
  assert.ok(legal.length, 'тупик: нет допустимых ходов');
  return legal[Math.floor(Math.random() * legal.length)];
}

test('случайные партии всех форматов доходят до конца без потерь и дублей', () => {
  for (const n of [2, 3, 4]) for (const deckSize of [24, 36, 52]) for (const transfer of [false, true]) {
    for (let i = 0; i < 15; i++) {
      let g = newGame(n, { deckSize, transfer });
      const all = new Set([...g.deck, ...g.hands.flat()]);
      assert.equal(all.size, deckSize);
      for (let step = 0; !g.over; step++) {
        assert.ok(step < 3000, 'партия не заканчивается');
        g = randomMove(g);
        const held = [...g.deck, ...g.hands.flat(), ...g.table.flatMap((p) => [p.a, p.d]).filter(Boolean)];
        assert.equal(new Set(held).size, held.length, 'дубль карты');
        assert.ok(held.every((c) => all.has(c)));
      }
      assert.ok(g.loser === null || g.hands[g.loser].length > 0 || g.timedOut);
    }
  }
});

test('сброс считается только для отбитых раундов, а не для взятых', () => {
  const mk = () => {
    const g = newGame(2, { deckSize: 36 }, shuffledDeck(36));
    g.hands = [['6S', '9C', 'KD'], ['7S', 'AC', '8D']];
    g.trump = 'H';
    g.attacker = 0;
    g.defender = 1;
    return g;
  };
  let g = apply(apply(mk(), 0, { type: 'attack', card: '6S' }), 1, { type: 'defend', card: '7S', target: '6S' });
  g = apply(g, 0, { type: 'done' });
  assert.equal(g.discarded, 2);
  assert.equal(viewFor(g, 0).discarded, 2);
  g = apply(apply(mk(), 0, { type: 'attack', card: '9C' }), 1, { type: 'take' });
  g = apply(g, 0, { type: 'done' });
  assert.equal(g.discarded, 0);
});

test('какие карты можно сыграть и перевести', () => {
  const g = newGame(2, { deckSize: 36, transfer: true }, shuffledDeck(36));
  g.trump = 'H';
  g.attacker = 0;
  g.defender = 1;
  g.hands = [['6S', '9C', 'KD', '7H'], ['7S', '7D', 'AC', '8H', '9D']];
  g.table = [];
  assert.deepEqual(playableCards(g, 0).sort(), ['6S', '7H', '9C', 'KD'], 'первый ход — любой картой');
  assert.deepEqual(playableCards(g, 1), [], 'защитнику ходить нечем, пока стола нет');
  assert.deepEqual(transferCards(g, 1), []);
  const t = apply(g, 0, { type: 'attack', card: '7H' });
  assert.deepEqual(playableCards(t, 1).sort(), ['7D', '7S', '8H'], 'козырную семёрку бьёт только козырь старше, а семёрки 7♠/7♦ переводят');
  assert.deepEqual(transferCards(t, 1).sort(), ['7D', '7S']);
  const noTransfer = newGame(2, { deckSize: 36, transfer: false }, shuffledDeck(36));
  noTransfer.trump = 'H'; noTransfer.attacker = 0; noTransfer.defender = 1;
  noTransfer.hands = [['7H', '6S'], ['7D', '8H']]; noTransfer.table = [];
  assert.deepEqual(transferCards(apply(noTransfer, 0, { type: 'attack', card: '7H' }), 1), [], 'в подкидном переводить нельзя');
  // переводить нельзя, если у следующего не хватает карт для двух карт на столе
  const poor = newGame(2, { deckSize: 36, transfer: true }, shuffledDeck(36));
  poor.trump = 'H'; poor.attacker = 0; poor.defender = 1;
  poor.hands = [['7H'], ['7D', '8H']]; poor.table = [];
  assert.deepEqual(transferCards(apply(poor, 0, { type: 'attack', card: '7H' }), 1), [], 'у атакующего не осталось карт');
});

test('ставка в настройках стола не превращается молча в ноль: границы проверяет банк', () => {
  assert.equal(cleanOpts({ stake: 300_000 }).stake, 300_000);
  assert.equal(cleanOpts({ stake: 123_456_789 }).stake, 123_456_789, 'даже нестандартная сумма доходит до банка, который её отклонит');
  assert.equal(cleanOpts({}).stake, 0);
  assert.equal(cleanOpts({ stake: '5' }).stake, 0);
  assert.equal(cleanOpts({ stake: -5 }).stake, 0);
});
