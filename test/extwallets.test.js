import test from 'node:test';
import assert from 'node:assert/strict';
import { extBalances } from '../server/src/extwallets.js';

const reply = (body) => Response.json(body);
const seen = [];
const net = (broken) => async (url, init) => {
  seen.push([url, init?.body]);
  if (url.includes('toncenter')) return broken ? new Response('', { status: 500 }) : reply({ jetton_wallets: [{ balance: '1500000' }] });
  if (url.includes('trongrid')) return reply({ constant_result: ['00000000000000000000000000000000000000000000000000000000002625a0'] });
  return reply({ result: '0x0' });
};

test('балансы внешних кошельков: три сети, сбой одной не прячет остальные', async () => {
  const bad = await extBalances({}, net(true));
  assert.deepEqual(bad.items.map((w) => w.balance), [null, 2_500_000, 0]);
  assert.match(bad.items[0].error, /500/);
  const ok = await extBalances({}, net(false));
  assert.deepEqual(ok.items.map((w) => w.balance), [1_500_000, 2_500_000, 0]);
  const tron = JSON.parse(seen.find(([u]) => u.includes('trongrid'))[1]);
  assert.equal(tron.parameter, '0000000000000000000000007a9f6a0e9e85d3dab94c3ec5d303da6c274b6f94');
});
