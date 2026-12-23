// Внешний вид косметики, эмоций и пинов. id совпадают с server/src/shop.js; цены и наличие присылает сервер.
const EMO_GLYPH = {
  c_joy: '😂', c_cool: '😎', c_rage: '😡', c_sob: '😭', c_think: '🤔', c_shock: '😱', c_love: '😍', c_sleep: '😴',
  k_joker: '🃏', k_spade: '♠️', k_heart: '♥️', k_money: '💰', k_fire: '🔥', k_skull: '💀', k_clown: '🤡', k_dice: '🎲',
  z_frog: '🐸', z_cat: '🐱', z_dog: '🐶', z_fox: '🦊', z_panda: '🐼', z_monkey: '🙈', z_pig: '🐷', z_unicorn: '🦄',
  g_up: '👍', g_down: '👎', g_clap: '👏', g_pray: '🙏', g_shake: '🤝', g_muscle: '💪', g_salute: '🫡', g_pinch: '🤌',
  p_party: '🎉', p_bottle: '🍾', p_gift: '🎁', p_fireworks: '🎆', p_gem: '💎', p_star: '🌟', p_rocket: '🚀', p_cake: '🎂',
  t_nerd: '🤓', t_eyes: '👀', t_zip: '🤐', t_yawn: '🥱', t_clown: '🙃', t_cap: '🧢', t_money: '🤑', t_ninja: '🥷',
  y_crown: '👑', y_gem: '💎', y_trophy: '🏆', y_fire: '🔥', y_heart: '❤️‍🔥', y_star: '⭐', y_bolt: '⚡', y_moon: '🌙',
  r_dragon: '🐉', r_alien: '👽', r_shark: '🦈', r_wizard: '🧙', r_slot: '🎰', r_clover: '🍀', r_ghost: '👻', r_trophy: '🏅',
  f_pizza: '🍕', f_burger: '🍔', f_sushi: '🍣', f_donut: '🍩', f_popcorn: '🍿', f_pepper: '🌶️', f_coffee: '☕', f_beer: '🍺',
  s_ball: '⚽', s_basket: '🏀', s_box: '🥊', s_target: '🎯', s_medal: '🏅', s_racket: '🏓', s_bowling: '🎳', s_flag: '🏁',
  l_cupid: '💘', l_kiss: '💋', l_rose: '🌹', l_letter: '💌', l_hug: '🤗', l_wink: '😉', l_hearts: '💞', l_hands: '🫶',
  o_planet: '🪐', o_ufo: '🛸', o_comet: '☄️', o_astro: '🧑‍🚀', o_earth: '🌍', o_scope: '🔭', o_galaxy: '🌌', o_rocket: '🚀',
  h_pumpkin: '🎃', h_web: '🕸️', h_bat: '🦇', h_zombie: '🧟', h_vampire: '🧛', h_crystal: '🔮', h_candle: '🕯️', h_skull: '☠️',
  m_moai: '🗿', m_nails: '💅', m_melt: '🫠', m_tear: '🥲', m_huff: '😤', m_boom: '🤯', m_mono: '🧐', m_facepalm: '🤦',
  n_music: '🎵', n_rainbow: '🌈', n_dizzy: '💫', n_cyclone: '🌀', n_sparkles: '✨', n_bomb: '💣', n_collision: '💥', n_eye: '👁️',
  v_diamond: '💎', v_crown: '🤴', v_champagne: '🥂', v_cigar: '🚬', v_yacht: '🛥️', v_ring: '💍', v_moneybag: '💰', v_key: '🗝️',
};
// Анимированные эмоции (королевский пак и редкие): своё движение у каждой.
const EMO_FX = { y_crown: 'spin', y_gem: 'shine', y_trophy: 'bounce', y_fire: 'flicker', y_heart: 'beat', y_star: 'spin', y_bolt: 'shake', y_moon: 'float',
  n_music: 'bounce', n_rainbow: 'float', n_dizzy: 'spin', n_cyclone: 'spin', n_sparkles: 'shine', n_bomb: 'shake', n_collision: 'beat', n_eye: 'flicker',
  v_diamond: 'shine', v_crown: 'bounce', v_champagne: 'shake', v_moneybag: 'beat' };
const isRare = (id) => id.startsWith('r_') || id.startsWith('v_');

// Эмоция как разметка: талисман — свои SVG-наклейки, остальные — эмодзи с анимацией.
function emoHTML(id) {
  if (id?.startsWith('x_')) return `<img class="stk" src="assets/emo/${encodeURIComponent(id)}.webp?v=2" alt="">`;
  if (window.STICKERS?.[id]) return window.STICKERS[id];
  const g = EMO_GLYPH[id];
  if (!g) return '';
  return `<span class="emo${EMO_FX[id] ? ` fx-${EMO_FX[id]}` : ''}${isRare(id) ? ' rare' : ''}">${g}</span>`;
}

// Иконки и названия достижений — для пинов на аватарках и карточек.
const ACH_INFO = {
  first_game: ['🃏', 'Первая раздача'], games10: ['🎴', 'Втянулся'], games100: ['💯', 'Завсегдатай'], games500: ['🎖️', 'Профи'], games1000: ['🏛️', 'Легенда стола'],
  first_win: ['🥇', 'Первая победа'], wins10: ['⭐', 'Уверенный'], wins50: ['🌟', 'Мастер'], wins100: ['👑', 'Чемпион'], wins500: ['🏆', 'Гроссмейстер'],
  durak1: ['🤡', 'С кем не бывает'], durak100: ['🛡️', 'Несгибаемый'], draw1: ['🤝', 'Мирное время'], streak3: ['🔥', 'На волне'], streak5: ['🐉', 'Неудержимый'], streak10: ['⚡', 'Феномен'],
  paid_win: ['💵', 'Первый выигрыш'], paid25: ['🦈', 'Акула'], big_win: ['💰', 'Крупный куш'], turnover100: ['🎰', 'Хайроллер'], turnover1000: ['🐋', 'Кит'],
  transfer25: ['↪️', 'Мастер перевода'], four10: ['🗻', 'Царь горы'], deck52: ['🂡', 'Полная колода'], days7: ['📅', 'Неделя за столом'], days30: ['🗓️', 'Старожил'],
  collector: ['🧳', 'Коллекционер'], boosts10: ['🧠', 'Тактик'],
};
const pinHTML = (id, cls = 'pin') => (ACH_INFO[id] ? `<i class="${cls}" title="${ACH_INFO[id][1]}">${ACH_INFO[id][0]}</i>` : '');

// Названия предметов-наград (для сообщений о выпадении).
const ITEM_TITLE = { frame_rainbow: 'Рамка «Радуга»', bg_cosmos: 'Фон «Космос»', felt_marble: 'Сукно «Мрамор»', back_dragon: 'Рубашка «Дракон»', face_gold: 'Золотые карты', frame_crown: 'Рамка «Корона»',
  frame_vip: 'Рамка «VIP»', back_vip: 'Рубашка «VIP-золото»', felt_vip: 'Сукно «Бархат VIP»', bg_lux: 'Фон «Люкс»', frame_diamond: 'Рамка «Бриллиант»' };
const rewardTitle = (r) => (r?.startsWith('emo:') ? `эмоция ${EMO_GLYPH[r.slice(4)] || ''}` : ITEM_TITLE[r] || r);

// Надетая косметика — классами на body: фон меню, сукно, рубашка, лицо карт.
const EQUIP_DEFAULT = { bg: 'bg_ocean', felt: 'felt_blue', back: 'back_green', face: 'face_classic', frame: 'frame_none' };
function applyEquip(eq = {}) {
  const e = { ...EQUIP_DEFAULT, ...eq };
  document.body.className = document.body.className.split(/\s+/).filter((c) => !/^(bg|felt|back|face)_/.test(c)).join(' ');
  document.body.classList.add(e.bg, e.felt, e.back, e.face);
}
applyEquip();
