// Ончейн-приём: USDT (TRC20, ERC20) и монета TON на адреса владельца. Только приём.
import { tonProvider } from './ton.js';

const TRC_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const ERC_USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';

export function chainProviders(env, f, log, ProviderError) {
  async function get(name, url, headers = {}) {
    const res = await f(url, { headers });
    const data = res.ok ? await res.json() : null;
    log(name, 'transfers', !!data, data ? '' : `HTTP ${res.status}`);
    if (!data) throw new ProviderError('сеть не ответила');
    return data;
  }
  const receiveOnly = {
    async verify() { return false; },
    webhookRefs() { return []; },
    async balances() { return []; },
    async transfer() { throw new ProviderError('вывод ончейн не поддерживается', true); },
  };

  // USDT без комментария: платёж узнаём по уникальной сумме, пришедшей после создания счёта.
  const byAmount = (name, address, network, incoming) => address && {
    ...receiveOnly,
    async createInvoice({ amount, ref, taken = [] }) {
      const used = new Set(taken.map((x) => String(x).split(':')[0]));
      let units;
      do units = String(amount + 1 + (crypto.getRandomValues(new Uint32Array(1))[0] % 9999)); while (used.has(units));
      return { extId: `${units}:${Date.now()}:${ref}`, url: '', pay: { address, network, amount: `${(Number(units) / 1e6).toFixed(6)} USDT` } };
    },
    async invoiceStatus(extId) {
      const [units, since] = String(extId).split(':');
      return (await incoming()).some((t) => t.units === units && t.time >= Number(since)) ? 'paid' : 'pending';
    },
  };

  const trc = byAmount('trc20', env.TRON_WALLET, 'USDT, сеть TRC20 (Tron)', async () => {
    const d = await get('trc20', `https://api.trongrid.io/v1/accounts/${env.TRON_WALLET}/transactions/trc20?only_to=true&only_confirmed=true&limit=200&contract_address=${TRC_USDT}`);
    return (d.data || []).filter((t) => t.to === env.TRON_WALLET && t.token_info?.address === TRC_USDT && t.type === 'Transfer')
      .map((t) => ({ units: String(t.value), time: t.block_timestamp }));
  });

  // Etherscan без ключа не отвечает, поэтому ERC20 включается только с ключом.
  const erc = byAmount('erc20', env.ETHERSCAN_KEY && env.ETH_WALLET, 'USDT, сеть ERC20 (Ethereum)', async () => {
    const d = await get('erc20', `https://api.etherscan.io/v2/api?chainid=1&module=account&action=tokentx&contractaddress=${ERC_USDT}&address=${env.ETH_WALLET}&page=1&offset=200&sort=desc&apikey=${env.ETHERSCAN_KEY}`);
    if (!Array.isArray(d.result)) throw new ProviderError('Etherscan отклонил запрос');
    return d.result.filter((t) => t.to?.toLowerCase() === env.ETH_WALLET.toLowerCase() && t.contractAddress?.toLowerCase() === ERC_USDT.toLowerCase() && Number(t.confirmations) >= 12)
      .map((t) => ({ units: String(t.value), time: Number(t.timeStamp) * 1000 }));
  });

  // Монета TON: сумму в TON фиксируем по курсу на момент счёта, оплатить нужно за 30 минут.
  const toncoin = env.TON_WALLET && {
    ...receiveOnly,
    async createInvoice({ amount, ref }) {
      const rate = (await get('toncoin', 'https://tonapi.io/v2/rates?tokens=ton&currencies=usd')).rates?.TON?.prices?.USD;
      if (!(rate > 0)) throw new ProviderError('курс TON недоступен');
      const nano = Math.ceil((amount / 1e6 / rate) * 1e4) * 1e5;
      return { extId: `${ref}:${nano}:${Date.now()}`, url: `https://app.tonkeeper.com/transfer/${env.TON_WALLET}?amount=${nano}&text=${ref}`,
        pay: { address: env.TON_WALLET, network: 'монета TON, в течение 30 минут', amount: `${nano / 1e9} TON`, memo: ref } };
    },
    async invoiceStatus(extId) {
      const [memo, nano, since] = String(extId).split(':');
      const d = await get('toncoin', `https://toncenter.com/api/v2/getTransactions?address=${env.TON_WALLET}&limit=100`, env.TONCENTER_KEY ? { 'X-API-Key': env.TONCENTER_KEY } : {});
      const hit = (d.result || []).some((t) => String(t.in_msg?.message || '').trim() === memo && BigInt(t.in_msg.value) >= BigInt(nano)
        && t.utime * 1000 <= Number(since) + 30 * 60_000);
      return hit ? 'paid' : 'pending';
    },
  };

  return { ton: tonProvider(env, f, log, ProviderError), toncoin: toncoin || null, trc20: trc || null, erc20: erc || null };
}
