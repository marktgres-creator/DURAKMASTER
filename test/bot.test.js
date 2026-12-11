import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, apply, actor, shuffledDeck } from '../server/src/engine.js';
import { botMove } from '../server/src/bot.js';

// Раздача под тест: руки, козырь и стол задаём вручную.
function setup({ n = 2, transfer = false, hands, trump = 'H', table = [], attacker = 0, deck }) {
  const g = newGame(n, { deckSize: 36, transfer }, shuffledDeck(36));
  g.hands = hands;
  g.trump = trump;
  g.table = table;
  g.attacker = attacker;
  g.defender = (attacker + 1) % n;
  if (deck) g.deck = deck;
  return g;
}

test('бот отбивается самой дешёвой подходящей картой', () => {
  const g = setup({ hands: [['6C'], ['8S', 'KS', '6H']], table: [{ a: '7S', d: null, by: 0 }] });
  assert.deepEqual(botMove(g, 1), { type: 'defend', card: '8S', target: '7S' });
});

test('бот берёт, если отбить нечем', () => {
  const g = setup({ hands: [['6C'], ['8D', 'KC', '9D']], table: [{ a: '7S', d: null, by: 0 }] });
  assert.deepEqual(botMove(g, 1), { type: 'take' });
});

test('бот не тратит козыри на мелочь, пока колода не кончилась', () => {
  const full = setup({ hands: [['6C'], ['JH', '8D']], table: [{ a: '7S', d: null, by: 0 }] });
  assert.deepEqual(botMove(full, 1), { type: 'take' });
  const late = setup({ hands: [['6C'], ['JH', '8D']], table: [{ a: '7S', d: null, by: 0 }], deck: [] });
  assert.deepEqual(botMove(late, 1), { type: 'defend', card: 'JH', target: '7S' });
});

test('бот переводит некозырной картой того же достоинства', () => {
  const g = setup({ n: 3, transfer: true, hands: [['6C'], ['7D', '7H', 'AS'], ['6D', '8D', '9D']], table: [{ a: '7S', d: null, by: 0 }] });
  assert.deepEqual(botMove(g, 1), { type: 'transfer', card: '7D' });
});

test('бот заходит младшей некозырной картой и не подкидывает козыри при колоде', () => {
  const g = setup({ hands: [['AH', '9C', '7D', '6H'], ['6S']] });
  assert.deepEqual(botMove(g, 0), { type: 'attack', card: '7D' });
  const t = setup({ hands: [['6H', '9C'], ['8S', 'AS']], table: [{ a: '9S', d: '8S', by: 0 }] });
  t.table = [{ a: '9S', d: 'AS', by: 0 }];
  assert.deepEqual(botMove(t, 0), { type: 'attack', card: '9C' });
  t.hands[0] = ['6H'];
  assert.deepEqual(botMove(t, 0), { type: 'done' });
});

test('бот против бота: партии всех форматов заканчиваются, ход всегда допустим', () => {
  for (const n of [2, 3, 4]) for (const deckSize of [24, 36, 52]) for (const transfer of [false, true]) {
    for (let i = 0; i < 12; i++) {
      let g = newGame(n, { deckSize, transfer });
      for (let step = 0; !g.over; step++) {
        assert.ok(step < 3000, `партия не заканчивается (${n} игр., ${deckSize}, перевод ${transfer})`);
        const seat = actor(g);
        const action = botMove(g, seat);
        assert.ok(action, 'бот не нашёл хода');
        g = apply(g, seat, action); // бросит ошибку, если ход недопустим
      }
      assert.ok(g.loser === null || g.hands[g.loser].length > 0);
    }
  }
});
