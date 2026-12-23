import test from 'node:test';
import assert from 'node:assert/strict';
import { tonProvider } from '../server/src/ton.js';

test('ончейн: зачисляется только настоящий USDT с верным комментарием и суммой', async () => {
  const good = { transaction_aborted: false, jetton_master: '0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE', decoded_forward_payload: { comment: 'd1' }, amount: '5000000' };
  const check = async (patch) => {
    const f = async () => Response.json({ jetton_transfers: [{ ...good, ...patch }] });
    return tonProvider({ TON_WALLET: 'UQx' }, f, () => {}, Error).invoiceStatus('d1:5000000');
  };
  assert.equal(await check({}), 'paid');
  assert.equal(await check({ amount: '4999999' }), 'pending');
  assert.equal(await check({ decoded_forward_payload: null }), 'pending');
  assert.equal(await check({ jetton_master: '0:AA' }), 'pending');
  assert.equal(await check({ transaction_aborted: true }), 'pending');
});
