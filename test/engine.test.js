import test from 'node:test';
import assert from 'node:assert/strict';
import { newGame, apply, beats, viewFor, shuffledDeck } from '../server/src/engine.js';

test('колода из 36 разных карт', () => assert.equal(new Set(shuffledDeck()).size, 36));

test('правила битья', () => {
  assert.ok(beats('7S', '6S', 'H'));
  assert.ok(beats('6H', 'AS', 'H'));
  assert.ok(!beats('AD', '6S', 'H'));
});

test('чужие карты не отдаются клиенту', () => {
  const g = newGame();
  const view = JSON.stringify(viewFor(g, 0));
  for (const c of g.hands[1]) assert.ok(!view.includes(`"${c}"`));
});

test('нельзя ходить не в свою очередь и чужой картой', () => {
  const g = newGame();
  assert.throws(() => apply(g, 1 - g.attacker, { type: 'attack', card: g.hands[1 - g.attacker][0] }));
  assert.throws(() => apply(g, g.attacker, { type: 'attack', card: g.hands[1 - g.attacker][0] }));
});

function randomMove(g) {
  const moves = [];
  for (const p of [0, 1]) {
    moves.push([p, { type: 'take' }], [p, { type: 'done' }]);
    for (const card of g.hands[p]) {
      moves.push([p, { type: 'attack', card }]);
      for (const { a } of g.table) moves.push([p, { type: 'defend', card, target: a }]);
    }
  }
  const legal = moves.flatMap(([p, m]) => {
    try { return [apply(g, p, m)]; } catch { return []; }
  });
  assert.ok(legal.length, 'тупик: нет допустимых ходов');
  return legal[Math.floor(Math.random() * legal.length)];
}

test('200 случайных партий доходят до конца, карты не теряются и не двоятся', () => {
  for (let i = 0; i < 200; i++) {
    let g = newGame();
    const gone = new Set();
    for (let step = 0; !g.over; step++) {
      assert.ok(step < 3000, 'партия не заканчивается');
      const table = g.table.flatMap((p) => [p.a, p.d]).filter(Boolean);
      const next = randomMove(g);
      const held = (s) => [...s.deck, ...s.hands.flat(), ...s.table.flatMap((p) => [p.a, p.d]).filter(Boolean)];
      const now = held(next);
      assert.equal(new Set(now).size, now.length);
      for (const c of table) if (!now.includes(c)) gone.add(c);
      for (const c of held(g)) if (!now.includes(c)) gone.add(c);
      assert.equal(now.length + gone.size, 36);
      g = next;
    }
  }
});

import { actor, timeout } from '../server/src/engine.js';

test('время вышло — проигрывает тот, кто должен ходить', () => {
  let g = newGame();
  assert.equal(actor(g), g.attacker);
  assert.equal(timeout(g).loser, g.attacker);
  g = apply(g, g.attacker, { type: 'attack', card: g.hands[g.attacker][0] });
  assert.equal(actor(g), 1 - g.attacker);
  const t = timeout(g);
  assert.ok(t.over && t.timedOut && t.loser === 1 - g.attacker);
  assert.throws(() => apply(t, 0, { type: 'take' }));
});
