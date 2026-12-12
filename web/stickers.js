// Свои реакции: карточка-талисман с разными настроениями. Всё нарисовано SVG, никаких стандартных эмодзи.
// Идентификаторы должны совпадать со списком REACTIONS на сервере (server/src/room.js).
(() => {
  const INK = '#1d2440';
  const heart = (x, y, s = 1, fill = '#e8334a') => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 3.4C-6 -.8-3.6 -5 0 -2.2 3.6 -5 6 -.8 0 3.4Z" fill="${fill}"/>`;
  const diamond = (x, y, s = 1, fill = '#e8334a') => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 -4.2 3.2 0 0 4.2-3.2 0Z" fill="${fill}"/>`;
  const line = (d, w = 2.6, c = INK) => `<path d="${d}" fill="none" stroke="${c}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
  const tear = (x, y, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 -5C-4 0-3.6 4 0 4 3.6 4 4 0 0 -5Z" fill="#5ad1ff" stroke="${INK}" stroke-width="1.6" stroke-linejoin="round"/>`;
  const star = (x, y, s = 1) => `<path transform="translate(${x} ${y}) scale(${s})" d="M0 -7 1.8 -1.8 7 0 1.8 1.8 0 7-1.8 1.8-7 0-1.8-1.8Z" fill="#ffd84a" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>`;
  // Карточка-талисман: белый прямоугольник с наклоном; всё, что внутри, рисуется в её системе координат.
  const card = (inner, { fill = '#fffdf6', rot = -6, pip = heart(20, 14.5, 1) } = {}) =>
    `<g transform="rotate(${rot} 32 33)"><rect x="13" y="5" width="38" height="54" rx="8" fill="${fill}" stroke="${INK}" stroke-width="3"/>${pip}${inner}</g>`;
  const cheeks = '<circle cx="21" cy="38" r="2.6" fill="#ff9fb0" opacity=".85"/><circle cx="43" cy="38" r="2.6" fill="#ff9fb0" opacity=".85"/>';
  const dark = '#2a1020';

  const art = {
    lol: card(`${line('M22 31q3.5 -5 7 0')}${line('M35 31q3.5 -5 7 0')}
      <path d="M23 38Q32 53 41 38Z" fill="${dark}" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="M27 44.6Q32 41 37 44.6Q32 49.6 27 44.6Z" fill="#ff6f81"/>${cheeks}`, { rot: -7 }) + tear(8, 27, .9) + tear(57, 24, .9),

    cool: card(`<rect x="19.5" y="27" width="11" height="8.4" rx="3.2" fill="#10131f" stroke="${INK}" stroke-width="1.6"/>
      <rect x="33.5" y="27" width="11" height="8.4" rx="3.2" fill="#10131f" stroke="${INK}" stroke-width="1.6"/>${line('M30.5 30.2h3', 2.4)}
      ${line('M22 29.6h3.4', 1.8, '#8fbcff')}${line('M36 29.6h3.4', 1.8, '#8fbcff')}${line('M25 41.5Q33 48 41 40', 2.8)}`, { rot: 5, pip: diamond(20, 14.5, 1, '#1d2440') }) + star(54, 11, .95),

    angry: card(`${line('M20 26.5 30 31', 3.2)}${line('M44 26.5 34 31', 3.2)}
      <circle cx="26" cy="34" r="2.3" fill="${INK}"/><circle cx="38" cy="34" r="2.3" fill="${INK}"/>${line('M24.5 46q3.5 -5 7.5 -1.5q4 -3.5 7.5 1.5', 2.8)}
      <circle cx="21" cy="40" r="3" fill="#ff6a5c" opacity=".55"/><circle cx="43" cy="40" r="3" fill="#ff6a5c" opacity=".55"/>`, { fill: '#ffd9d0', rot: -4 }) +
      line('M46.5 12.5q0 -4.5 4.5 -5.5M57.5 12.5q0 -4.5 -4.5 -5.5M46.5 15q0 4.5 4.5 5.5M57.5 15q0 4.5 -4.5 5.5', 3, '#e5304a'),

    cry: card(`${line('M20 27 28 24.5', 2.6)}${line('M44 27 36 24.5', 2.6)}${line('M21.5 32q3.5 4 7 0', 2.6)}${line('M35.5 32q3.5 4 7 0', 2.6)}
      <path d="M23 35q-2.6 7 0 12q2.6 -5 0 -12ZM41 35q-2.6 7 0 12q2.6 -5 0 -12Z" fill="#5ad1ff" stroke="${INK}" stroke-width="1.4" stroke-linejoin="round"/>
      ${line('M26 47q2 -3 4 0q2 3 4 0q2 -3 4 0', 2.6)}`, { rot: 6, pip: diamond(20, 14.5, 1) }) + tear(8, 38, .8) + tear(57, 44, .8),

    hmm: card(`<circle cx="26" cy="32" r="3.6" fill="#fff" stroke="${INK}" stroke-width="1.8"/><circle cx="38" cy="32" r="3.6" fill="#fff" stroke="${INK}" stroke-width="1.8"/>
      <circle cx="27.5" cy="30.6" r="1.5" fill="${INK}"/><circle cx="39.5" cy="30.6" r="1.5" fill="${INK}"/>
      ${line('M21 25.5h9', 2.6)}${line('M34 22.6q4.5 -3.4 10 0', 2.6)}${line('M26.5 44.5 37.5 42', 2.6)}`, { rot: -5 }) +
      line('M50 11q0 -6 5.5 -6t5.5 4.6q0 3.4 -4.4 5.4v2.4', 6.4) + line('M50 11q0 -6 5.5 -6t5.5 4.6q0 3.4 -4.4 5.4v2.4', 3, '#ffd84a') +
      `<circle cx="56.6" cy="22.6" r="2.2" fill="#ffd84a" stroke="${INK}" stroke-width="1.4"/>`,

    wow: card(`${line('M20 22q4 -3.4 8 0', 2.4)}${line('M36 22q4 -3.4 8 0', 2.4)}
      <circle cx="26" cy="31.5" r="5" fill="#fff" stroke="${INK}" stroke-width="2"/><circle cx="38" cy="31.5" r="5" fill="#fff" stroke="${INK}" stroke-width="2"/>
      <circle cx="26" cy="31.5" r="2" fill="${INK}"/><circle cx="38" cy="31.5" r="2" fill="${INK}"/>
      <ellipse cx="32" cy="45" rx="3.8" ry="4.8" fill="${dark}" stroke="${INK}" stroke-width="2.2"/>`, { rot: 4, pip: diamond(20, 14.5, 1) }) +
      line('M8 9 13 13M4 22 10 23M56 9 51 13M60 22 54 23', 3, '#ffd84a') + tear(50, 27, .75),

    crown: card(`${line('M22 33q3.5 -5 7 0')}${line('M35 33q3.5 -5 7 0')}
      <path d="M23.5 40Q32 50 40.5 40Z" fill="${dark}" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>${cheeks.replace(/cy="38"/g, 'cy="39"')}`, { rot: 4 }) +
      `<path d="M19 13 21 2 27.5 8.5 32 0 36.5 8.5 43 2 45 13Z" fill="#ffd23f" stroke="${INK}" stroke-width="2.4" stroke-linejoin="round"/>
      <circle cx="21" cy="3" r="1.7" fill="#e8334a"/><circle cx="43" cy="3" r="1.7" fill="#e8334a"/><circle cx="32" cy="2" r="1.7" fill="#4aa3ff"/>` + star(55, 30, .75) + star(8, 24, .6),

    tomato: `<path d="M3 31h9M5 39h7M7 47h6" stroke="#ffffff99" stroke-width="2.6" stroke-linecap="round"/>
      <ellipse cx="35" cy="38" rx="22" ry="19.5" fill="#ee3a2c" stroke="${INK}" stroke-width="3"/>
      <path d="M20 32q3 -9 11 -11" fill="none" stroke="#fff" stroke-opacity=".75" stroke-width="3.6" stroke-linecap="round"/>
      <path d="M35 19 29 11 33 18 24 17 31 22 26 27 35 24 44 27 39 22 46 17 37 18 41 11Z" fill="#3fb950" stroke="${INK}" stroke-width="2" stroke-linejoin="round"/>
      <path d="M35 19V9" stroke="${INK}" stroke-width="3" stroke-linecap="round"/>`,
  };

  window.STICKERS = Object.fromEntries(Object.entries(art).map(([id, body]) => [id, `<svg class="stk" viewBox="0 0 64 64" aria-hidden="true">${body}</svg>`]));
  window.STICKER_NAMES = { lol: 'Ха-ха', cool: 'Кул', angry: 'Злюсь', cry: 'Плачу', hmm: 'Хм', wow: 'Ого', crown: 'Красава', tomato: 'Помидор' };
})();
