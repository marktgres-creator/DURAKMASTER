// Внешние кошельки проекта с USDT: только показываем баланс. В кассу, доход и остальную статистику не входят.
const TITLE = 'Torezz';
export const WALLETS = [
  { net: 'TON', address: 'UQAb06CMoh-1KGwlq4YIK018MdlOG3nrunXwrWRWiL1iH2lN' },
  { net: 'TRC20', address: 'TM9aQm6SAsW9WNxuPYYFCjoGhkd5zQrFtM' },
  { net: 'ERC20', address: '0xD6748e4aB68C50E20d6916A973784F28C0331132' },
];
const TON_USDT = 'EQCxE6mUtQJKFnGfaROTKOt1lZbDiiX1kCixRv7Nw2Id_sDs';
const TRC_USDT = 'TR7NHqjeKQxGTCi8q8ZY4pL8otSzgjLj6t';
const ERC_USDT = '0xdAC17F958D2ee523a2206206994597C13D831ec7';
const ERC_RPC = 'https://ethereum-rpc.publicnode.com';
const CACHE_MS = 30_000; // публичные узлы не любят частых запросов

// адрес Tron (base58) → 20 байт в hex, как их ждёт контракт
function tronHex(address) {
  const abc = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
  let n = 0n;
  for (const ch of address) n = n * 58n + BigInt(abc.indexOf(ch));
  return n.toString(16).padStart(50, '0').slice(2, 42);
}

async function getJson(f, url, init) {
  const res = await f(url, { ...init, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}
const hexUnits = (hex) => {
  if (!/^(0x)?[0-9a-fA-F]+$/.test(hex || '')) throw new Error('сеть вернула пустой ответ');
  return Number(BigInt(hex.startsWith('0x') ? hex : `0x${hex}`));
};

// Все три возвращают баланс в микро-долларах: у USDT в этих сетях 6 знаков.
const READ = {
  async TON(env, f, address) {
    const q = new URLSearchParams({ owner_address: address, jetton_address: TON_USDT });
    const d = await getJson(f, `https://toncenter.com/api/v3/jetton/wallets?${q}`, { headers: env.TONCENTER_KEY ? { 'X-API-Key': env.TONCENTER_KEY } : {} });
    if (!Array.isArray(d.jetton_wallets)) throw new Error('сеть вернула непонятный ответ');
    return Number(d.jetton_wallets[0]?.balance || 0);
  },
  async TRC20(env, f, address) {
    const d = await getJson(f, 'https://api.trongrid.io/wallet/triggerconstantcontract', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ owner_address: address, contract_address: TRC_USDT, function_selector: 'balanceOf(address)', parameter: tronHex(address).padStart(64, '0'), visible: true }) });
    return hexUnits(d.constant_result?.[0]);
  },
  async ERC20(env, f, address) {
    const d = await getJson(f, ERC_RPC, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_call', params: [{ to: ERC_USDT, data: `0x70a08231${address.slice(2).toLowerCase().padStart(64, '0')}` }, 'latest'] }) });
    return hexUnits(d.result);
  },
};

let cache = null;
export async function extBalances(env, f = (...a) => fetch(...a)) {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.data;
  const items = await Promise.all(WALLETS.map(async (w) => {
    try {
      return { ...w, balance: await READ[w.net](env, f, w.address) };
    } catch (e) {
      return { ...w, balance: null, error: String(e.message || e).slice(0, 80) };
    }
  }));
  const data = { title: TITLE, items };
  if (items.every((x) => x.balance !== null)) cache = { at: Date.now(), data };
  return data;
}
