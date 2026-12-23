// Ончейн-пополнение: USDT в сети TON на адрес владельца. Платёж узнаём по комментарию. Только приём.
const MASTER = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs'; // официальный USDT
const MASTER_RAW = '0:B113A994B5024A16719F69139328EB759596C38A25F59028B146FECDC3621DFE';

export function tonProvider(env, f, log, ProviderError) {
  const address = env.TON_WALLET;
  if (!address) return null;
  let cache = { at: 0, list: [] };
  async function incoming() {
    if (Date.now() - cache.at < 10_000) return cache.list;
    const q = new URLSearchParams({ owner_address: address, jetton_master: MASTER, direction: 'in', limit: '500', sort: 'desc' });
    const res = await f(`https://toncenter.com/api/v3/jetton/transfers?${q}`, { headers: env.TONCENTER_KEY ? { 'X-API-Key': env.TONCENTER_KEY } : {} });
    const data = res.ok ? await res.json() : null;
    const ok = Array.isArray(data?.jetton_transfers);
    log('ton', 'transfers', ok, ok ? '' : `HTTP ${res.status}`);
    if (!ok) throw new ProviderError('сеть TON не ответила');
    cache = { at: Date.now(), list: data.jetton_transfers };
    return cache.list;
  }
  return {
    async createInvoice({ amount, ref }) {
      const url = `https://app.tonkeeper.com/transfer/${address}?jetton=${MASTER}&amount=${amount}&text=${ref}`;
      return { extId: `${ref}:${amount}`, url, pay: { address, memo: ref } };
    },
    // зачисляем только если пришло не меньше суммы счёта, настоящим USDT и с тем же комментарием
    async invoiceStatus(extId) {
      const [memo, amount] = String(extId).split(':');
      const hit = (await incoming()).some((t) => t.transaction_aborted === false
        && String(t.jetton_master).toUpperCase() === MASTER_RAW
        && String(t.decoded_forward_payload?.comment || '').trim() === memo
        && BigInt(t.amount) >= BigInt(amount));
      return hit ? 'paid' : 'pending';
    },
    async verify() { return false; },
    webhookRefs() { return []; },
    async balances() { return []; },
    async transfer() { throw new ProviderError('вывод ончейн не поддерживается', true); },
  };
}
