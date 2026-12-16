// Проверка честной раздачи прямо в приложении: тот же алгоритм, что на сервере (server/src/fair.js).
// До партии сервер показывает отпечаток SHA-256 зерна, после — само зерно. Совпал отпечаток → зерно не подменили;
// из зерна получается колода → её не перетасовали по ходу игры.
const fairHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fairSha = async (text) => fairHex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));

async function fairDeck(seed, size = 36) {
  const ranks = '23456789TJQKA'.slice(13 - size / 4);
  const deck = ['S', 'H', 'D', 'C'].flatMap((s) => [...ranks].map((r) => r + s));
  let block = 0;
  let buf = new Uint8Array(0);
  let pos = 0;
  const next = async () => {
    if (pos + 4 > buf.length) {
      buf = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${seed}:${block++}`)));
      pos = 0;
    }
    const v = ((buf[pos] << 24) | (buf[pos + 1] << 16) | (buf[pos + 2] << 8) | buf[pos + 3]) >>> 0;
    pos += 4;
    return v;
  };
  for (let i = deck.length - 1; i > 0; i--) {
    const n = i + 1;
    const limit = Math.floor(0x100000000 / n) * n;
    let v;
    do v = await next(); while (v >= limit);
    const j = v % n;
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  return deck;
}

// Окно проверки: отпечаток, козырь и вся колода по порядку.
async function showFairCheck(fair, s) {
  const commitOk = (await fairSha(fair.seed)) === fair.commit;
  const deck = await fairDeck(fair.seed, s.opts.deckSize);
  const trumpOk = deck.at(-1)[1] === s.trump;
  const ok = commitOk && trumpOk;
  const card = (c) => `<i class="${c[1] === 'H' || c[1] === 'D' ? 'red' : ''}">${c[0] === 'T' ? '10' : c[0]}${{ S: '♠', H: '♥', D: '♦', C: '♣' }[c[1]]}</i>`;
  document.getElementById('fm')?.remove();
  const m = document.createElement('div');
  m.id = 'fm';
  m.className = 'modal';
  m.innerHTML = `<div class="card fair"><button class="x" aria-label="Закрыть">×</button><h2>${ok ? '✅ Раздача честная' : '⚠️ Проверка не прошла'}</h2>
    <div class="kv"><span>Отпечаток до партии совпал с зерном</span><b>${commitOk ? 'да' : 'нет'}</b><span>Козырь из зерна совпал со столом</span><b>${trumpOk ? 'да' : 'нет'}</b></div>
    <p class="note">Перед партией сервер показал отпечаток SHA-256 секретного зерна, после — само зерно. Из зерна однозначно получается колода, поэтому подменить карты по ходу игры было нельзя.</p>
    <h3>Колода по порядку (первые карты — на руки, последняя — козырь)</h3><div class="deckline">${deck.map(card).join('')}</div>
    <h3>Зерно</h3><code>${fair.seed}</code><h3>Отпечаток SHA-256</h3><code>${fair.commit}</code></div>`;
  document.body.append(m);
  m.onclick = (e) => { if (e.target === m || e.target.closest('.x')) m.remove(); };
}
