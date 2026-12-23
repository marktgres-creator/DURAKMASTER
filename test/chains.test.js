import test from 'node:test';
import assert from 'node:assert/strict';
import { chainProviders } from '../server/src/chains.js';

test('TRC20: зачисляется только точная сумма, пришедшая после создания счёта', async () => {
  const usdt = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
  let rows = [];
  const p = chainProviders({ TRON_WALLET: 'Tme' }, async () => Response.json({ data: rows }), () => {}, Error).trc20;
  const { extId } = await p.createInvoice({ amount: 5_000_000, ref: 'd1' });
  const [units, since] = extId.split(':');
  const row = (value, time) => ({ to: 'Tme', type: 'Transfer', token_info: { address: usdt }, value, block_timestamp: time });
  rows = [row('5000000', +since + 1), row(units, +since - 1)];
  assert.equal(await p.invoiceStatus(extId), 'pending');
  rows = [row(units, +since + 1)];
  assert.equal(await p.invoiceStatus(extId), 'paid');
});
