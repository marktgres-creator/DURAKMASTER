// Проверка Telegram WebApp initData.
// https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
const enc = new TextEncoder();

async function hmac(key, data) {
  const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(data)));
}

export async function verifyInitData(initData, botToken, maxAgeSec = 86400, now = Date.now()) {
  if (!initData || !botToken) return null;
  const params = new URLSearchParams(initData);
  const hash = params.get('hash');
  params.delete('hash');
  const check = [...params].map(([k, v]) => `${k}=${v}`).sort().join('\n');
  const secret = await hmac(enc.encode('WebAppData'), botToken);
  const expected = [...(await hmac(secret, check))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (hash !== expected) return null;
  if (now / 1000 - Number(params.get('auth_date')) > maxAgeSec) return null;
  try {
    const user = JSON.parse(params.get('user'));
    return user?.id ? {
      id: user.id, name: user.first_name || 'Игрок', photo: /^https:\/\//.test(user.photo_url || '') ? user.photo_url : '',
      lang: !user.language_code || ['ru', 'uk', 'be', 'kk', 'uz', 'ky', 'tg', 'hy', 'az'].includes(String(user.language_code).slice(0, 2)) ? 'ru' : 'en', start: String(params.get('start_param') || '').slice(0, 64),
    } : null;
  } catch {
    return null;
  }
}
