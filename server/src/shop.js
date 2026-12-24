// Каталог магазина и достижений. Внешний вид предметов описан в web/cosmetics.js (те же id).
// price — в микродолларах (0 — бесплатно), ach — открывается достижением, drop — выпадает за победу.
import { MICRO } from './money.js';

const $ = (usd) => Math.round(usd * MICRO);

// Паки эмоций: бесплатные есть у всех, платные покупаются целиком, «Редкие» только выпадают и даются за достижения.
export const PACKS = {
  mascot: { title: 'Талисман', price: 0, emotes: ['lol', 'cool', 'angry', 'cry', 'hmm', 'wow', 'crown', 'tomato'] },
  classic: { title: 'Классика', price: 0, emotes: ['c_joy', 'c_cool', 'c_rage', 'c_sob', 'c_think', 'c_shock', 'c_love', 'c_sleep'] },
  cards: { title: 'Картёжник', price: 0, emotes: ['k_joker', 'k_spade', 'k_heart', 'k_money', 'k_fire', 'k_skull', 'k_clown', 'k_dice'] },
  zoo: { title: 'Зоопарк', price: $(0.3), emotes: ['z_frog', 'z_cat', 'z_dog', 'z_fox', 'z_panda', 'z_monkey', 'z_pig', 'z_unicorn'] },
  gestures: { title: 'Жесты', price: $(0.3), emotes: ['g_up', 'g_down', 'g_clap', 'g_pray', 'g_shake', 'g_muscle', 'g_salute', 'g_pinch'] },
  party: { title: 'Праздник', price: $(0.5), emotes: ['p_party', 'p_bottle', 'p_gift', 'p_fireworks', 'p_gem', 'p_star', 'p_rocket', 'p_cake'] },
  troll: { title: 'Тролль', price: $(0.5), emotes: ['t_nerd', 't_eyes', 't_zip', 't_yawn', 't_clown', 't_cap', 't_money', 't_ninja'] },
  royal: { title: 'Королевский (анимированный)', price: $(1.5), emotes: ['y_crown', 'y_gem', 'y_trophy', 'y_fire', 'y_heart', 'y_star', 'y_bolt', 'y_moon'], fx: true },
  food: { title: 'Вкусняшки', price: $(0.3), coins: 600, emotes: ['f_pizza', 'f_burger', 'f_sushi', 'f_donut', 'f_popcorn', 'f_pepper', 'f_coffee', 'f_beer'] },
  sport: { title: 'Спорт', price: $(0.3), coins: 600, emotes: ['s_ball', 's_basket', 's_box', 's_target', 's_medal', 's_racket', 's_bowling', 's_flag'] },
  love: { title: 'Нежности', price: $(0.3), coins: 600, emotes: ['l_cupid', 'l_kiss', 'l_rose', 'l_letter', 'l_hug', 'l_wink', 'l_hearts', 'l_hands'] },
  space: { title: 'Космос', price: $(0.5), coins: 1000, emotes: ['o_planet', 'o_ufo', 'o_comet', 'o_astro', 'o_earth', 'o_scope', 'o_galaxy', 'o_rocket'] },
  spooky: { title: 'Жуть', price: $(0.5), coins: 1000, emotes: ['h_pumpkin', 'h_web', 'h_bat', 'h_zombie', 'h_vampire', 'h_crystal', 'h_candle', 'h_skull'] },
  meme: { title: 'Мемы', price: $(0.5), coins: 1000, emotes: ['m_moai', 'm_nails', 'm_melt', 'm_tear', 'm_huff', 'm_boom', 'm_mono', 'm_facepalm'] },
  neon: { title: 'Неон (анимированный)', price: $(1.5), emotes: ['n_music', 'n_rainbow', 'n_dizzy', 'n_cyclone', 'n_sparkles', 'n_bomb', 'n_collision', 'n_eye'], fx: true },
  vip: { title: 'VIP (за статус «Золото»)', price: null, vip: 3, emotes: ['v_diamond', 'v_crown', 'v_champagne', 'v_cigar', 'v_yacht', 'v_ring', 'v_moneybag', 'v_key'] },
  rare: { title: 'Редкие', price: null, emotes: ['r_dragon', 'r_alien', 'r_shark', 'r_wizard', 'r_slot', 'r_clover', 'r_ghost', 'r_trophy'] },
};
PACKS.roy = { title: 'Проклятые короли', price: $(0.7), emotes: ['x_roy0', 'x_roy1', 'x_roy2', 'x_roy3', 'x_roy4', 'x_roy5', 'x_roy6', 'x_roy7'], fx: true };
PACKS.rom = { title: 'Тёмная романтика', price: null, coins: 1000, emotes: ['x_rom0', 'x_rom1', 'x_rom2', 'x_rom3', 'x_rom4', 'x_rom5', 'x_rom6', 'x_rom7'] };
PACKS.hell = { title: 'Инферно', price: $(1), emotes: ['x_hell0', 'x_hell1', 'x_hell2', 'x_hell3', 'x_hell4', 'x_hell5', 'x_hell6', 'x_hell7'], fx: true };
PACKS.void = { title: 'Пустота', price: $(1), emotes: ['x_void0', 'x_void1', 'x_void2', 'x_void3', 'x_void4', 'x_void5', 'x_void6', 'x_void7'], fx: true };
PACKS.cat = { title: 'Котики', price: null, coins: 1000, emotes: ['x_cat0', 'x_cat1', 'x_cat2', 'x_cat3', 'x_cat4', 'x_cat5', 'x_cat6', 'x_cat7'] };
PACKS.ice = { title: 'Ледяная империя', price: $(0.7), emotes: ['x_ice0', 'x_ice1', 'x_ice2', 'x_ice3', 'x_ice4', 'x_ice5', 'x_ice6', 'x_ice7'], fx: true };
export const FREE_PACKS = Object.keys(PACKS).filter((k) => PACKS[k].price === 0);
export const FREE_EMOTES = FREE_PACKS.flatMap((k) => PACKS[k].emotes);
export const ALL_EMOTES = Object.values(PACKS).flatMap((p) => p.emotes);
export const DEFAULT_SET = PACKS.mascot.emotes;
export const SET_SIZE = 8;

// Косметика: фон меню, сукно стола, рубашка, лицо карт, рамка аватара.
export const KINDS = ['bg', 'felt', 'back', 'face', 'frame'];
export const DEFAULT_EQUIP = { bg: 'bg_ocean', felt: 'felt_blue', back: 'back_green', face: 'face_classic', frame: 'frame_none' };
const item = (id, kind, title, price = 0, extra = {}) => ({ id, kind, title, price, ...extra });
export const ITEMS = [
  item('bg_ocean', 'bg', 'Океан'), item('bg_night', 'bg', 'Ночь'), item('bg_sunset', 'bg', 'Закат', $(0.3)), item('bg_casino', 'bg', 'Казино', $(0.5)),
  item('bg_aurora', 'bg', 'Северное сияние', $(0.8), { fx: true }), item('bg_cosmos', 'bg', 'Космос', null, { ach: 'games100', fx: true }),
  item('felt_blue', 'felt', 'Синее сукно'), item('felt_green', 'felt', 'Зелёное сукно'), item('felt_red', 'felt', 'Бордо', $(0.3)), item('felt_purple', 'felt', 'Фиолет', $(0.3)),
  item('felt_wood', 'felt', 'Дерево', $(0.5)), item('felt_gold', 'felt', 'Золото', $(1), { fx: true }), item('felt_marble', 'felt', 'Мрамор', null, { ach: 'wins50' }),
  item('back_green', 'back', 'Зелёная клетка'), item('back_red', 'back', 'Красная классика'), item('back_blue', 'back', 'Синий узор', $(0.2)), item('back_black', 'back', 'Чёрное золото', $(0.6)),
  item('back_holo', 'back', 'Голограмма', $(1), { fx: true }), item('back_dragon', 'back', 'Дракон', null, { ach: 'streak5' }),
  item('face_classic', 'face', 'Классика'), item('face_big', 'face', 'Крупные индексы'), item('face_four', 'face', 'Четыре цвета', $(0.3)), item('face_dark', 'face', 'Тёмные', $(0.5)),
  item('face_gold', 'face', 'Золотые', null, { ach: 'turnover1000' }),
  item('frame_none', 'frame', 'Без рамки'), item('frame_silver', 'frame', 'Серебро', $(0.3)), item('frame_gold', 'frame', 'Золото', $(0.8)), item('frame_neon', 'frame', 'Неон', $(1), { fx: true }),
  item('frame_fire', 'frame', 'Пламя', $(1.5), { fx: true }), item('frame_crown', 'frame', 'Корона', null, { ach: 'wins100', fx: true }), item('frame_rainbow', 'frame', 'Радуга', null, { drop: true, fx: true }),
  // за фишки (и некоторые — за деньги)
  item('bg_forest', 'bg', 'Лес', null, { coins: 500 }), item('bg_desert', 'bg', 'Пустыня', null, { coins: 600 }), item('bg_sakura', 'bg', 'Сакура', $(0.5), { coins: 1200 }),
  item('bg_neon', 'bg', 'Неоновый город', $(0.8), { fx: true }), item('bg_lux', 'bg', 'Люкс', null, { vip: 4, fx: true }),
  item('felt_black', 'felt', 'Чёрное сукно', null, { coins: 400 }), item('felt_teal', 'felt', 'Бирюза', null, { coins: 400 }), item('felt_leather', 'felt', 'Кожа', $(0.6), { coins: 1500 }),
  item('felt_galaxy', 'felt', 'Галактика', $(1.2), { fx: true }), item('felt_vip', 'felt', 'Бархат VIP', null, { vip: 3 }),
  item('back_purple', 'back', 'Фиолетовый ромб', null, { coins: 300 }), item('back_royal', 'back', 'Королевская', $(0.6), { coins: 1500 }), item('back_cyber', 'back', 'Кибер', null, { coins: 1200 }),
  item('back_neon', 'back', 'Неон', $(0.8), { fx: true }), item('back_vip', 'back', 'VIP-золото', null, { vip: 2 }),
  item('face_retro', 'face', 'Ретро', null, { coins: 800 }), item('face_neon', 'face', 'Неоновые', $(0.6)),
  item('frame_bronze', 'frame', 'Бронза', null, { coins: 300 }), item('frame_emerald', 'frame', 'Изумруд', null, { coins: 1500 }), item('frame_ice', 'frame', 'Лёд', $(0.8), { fx: true }),
  item('frame_vip', 'frame', 'VIP', null, { vip: 1, fx: true }), item('frame_diamond', 'frame', 'Бриллиант', null, { vip: 5, fx: true }),
];
// наборы из присланных листов: рубашки и лица карт за фишки
ITEMS.push(item('back_s01', 'back', 'Бордовый ромб', null, { coins: 500 }));
ITEMS.push(item('back_s02', 'back', 'Шахматный графит', null, { coins: 500 }));
ITEMS.push(item('back_s03', 'back', 'Сапфировый вензель', $(0.4)));
ITEMS.push(item('back_s04', 'back', 'Королевское золото', $(0.8), { fx: true }));
ITEMS.push(item('back_s05', 'back', 'Алое сердце', $(0.4)));
ITEMS.push(item('back_s06', 'back', 'Изумрудная сетка', null, { coins: 500 }));
ITEMS.push(item('back_s07', 'back', 'Серебряная вязь', null, { coins: 500 }));
ITEMS.push(item('back_s08', 'back', 'Аметистовый туз', null, { coins: 500 }));
ITEMS.push(item('back_s09', 'back', 'Стальная диагональ', null, { coins: 500 }));
ITEMS.push(item('back_s10', 'back', 'Ледяной мрамор', $(0.8), { fx: true }));
ITEMS.push(item('back_s11', 'back', 'Золотой клинок', null, { coins: 500 }));
ITEMS.push(item('back_s12', 'back', 'Бархатная полоса', null, { coins: 500 }));
ITEMS.push(item('back_s13', 'back', 'Династия', $(1), { fx: true }));
ITEMS.push(item('back_s14', 'back', 'Гроза', $(1), { fx: true }));
ITEMS.push(item('back_s15', 'back', 'Платина', null, { coins: 500 }));
ITEMS.push(item('back_s16', 'back', 'Соты', null, { coins: 500 }));
ITEMS.push(item('back_s17', 'back', 'Старое серебро', null, { coins: 500 }));
ITEMS.push(item('back_s18', 'back', 'Пламя страсти', $(0.8), { fx: true }));
ITEMS.push(item('back_s19', 'back', 'Золотой ромб', null, { coins: 500 }));
ITEMS.push(item('back_s20', 'back', 'Ядовитый туман', $(0.7), { fx: true }));
ITEMS.push(item('back_s21', 'back', 'Алый разрез', null, { coins: 500 }));
ITEMS.push(item('back_s22', 'back', 'Глубина', null, { coins: 500 }));
ITEMS.push(item('back_s23', 'back', 'Чёрный мрамор', null, { coins: 500 }));
ITEMS.push(item('back_s24', 'back', 'Фиолетовый гамбит', null, { coins: 500 }));
ITEMS.push(item('back_s25', 'back', 'Золотая волна', $(1), { fx: true }));
ITEMS.push(item('face_s01', 'face', 'Слоновая кость', null, { coins: 800 }));
ITEMS.push(item('face_s02', 'face', 'Полночь', null, { coins: 800 }));
ITEMS.push(item('face_s03', 'face', 'Пергамент', null, { coins: 800 }));
ITEMS.push(item('face_s04', 'face', 'Чёрное золото', $(0.8), { fx: true }));
ITEMS.push(item('face_s05', 'face', 'Жемчуг', null, { coins: 800 }));
ITEMS.push(item('face_s06', 'face', 'Антиквар', null, { coins: 800 }));
ITEMS.push(item('face_s07', 'face', 'Винный зал', null, { coins: 800 }));
ITEMS.push(item('face_s08', 'face', 'Индиго', null, { coins: 800 }));
ITEMS.push(item('face_s09', 'face', 'Покерный клуб', $(0.5)));
ITEMS.push(item('face_s10', 'face', 'Киберсвечение', $(1), { fx: true }));
ITEMS.push(item('face_s11', 'face', 'Белый лёд', null, { coins: 800 }));
ITEMS.push(item('face_s12', 'face', 'Графит', null, { coins: 800 }));
ITEMS.push(item('face_s13', 'face', 'Монохром', null, { coins: 800 }));
ITEMS.push(item('face_s14', 'face', 'Карбон', null, { coins: 800 }));
ITEMS.push(item('face_s15', 'face', 'Винтаж', null, { coins: 800 }));
ITEMS.push(item('face_s16', 'face', 'Позолота', $(0.8), { fx: true }));
ITEMS.push(item('face_s17', 'face', 'Красный кант', null, { coins: 800 }));
ITEMS.push(item('face_s18', 'face', 'Воронёная сталь', null, { coins: 800 }));
ITEMS.push(item('face_s19', 'face', 'Сапфир', null, { coins: 800 }));
ITEMS.push(item('face_s20', 'face', 'Багровая ночь', $(0.5)));
ITEMS.push(item('face_s21', 'face', 'Лесной крем', null, { coins: 800 }));
ITEMS.push(item('face_s22', 'face', 'Ультрафиолет', $(0.8), { fx: true }));
ITEMS.push(item('face_s23', 'face', 'Белый атлас', null, { coins: 800 }));
ITEMS.push(item('face_s24', 'face', 'Тёмное золото', null, { coins: 800 }));
ITEMS.push(item('face_s25', 'face', 'Морозные', null, { coins: 800 }));
ITEMS.push(item('bg_v01', 'bg', 'Туманность', $(0.6), { fx: true }));
ITEMS.push(item('bg_v02', 'bg', 'Золотой мрамор', null, { coins: 900 }));
ITEMS.push(item('bg_v03', 'bg', 'Неоновая корона', $(0.6), { fx: true }));
ITEMS.push(item('bg_v04', 'bg', 'Горные пики', null, { coins: 900 }));
ITEMS.push(item('bg_v05', 'bg', 'Сакура', $(0.6), { fx: true }));
ITEMS.push(item('bg_v06', 'bg', 'Ночной город', null, { coins: 900 }));
ITEMS.push(item('bg_v07', 'bg', 'Лунное море', $(0.6), { fx: true }));
ITEMS.push(item('bg_v08', 'bg', 'Северное сияние', null, { coins: 900, fx: true }));
ITEMS.push(item('bg_v09', 'bg', 'Гроза', $(0.6), { fx: true }));
ITEMS.push(item('bg_v10', 'bg', 'Ретровейв', null, { coins: 900 }));
ITEMS.push(item('bg_v11', 'bg', 'Лава', $(0.6), { fx: true }));
ITEMS.push(item('bg_v12', 'bg', 'Золотая пыль', null, { coins: 900, fx: true }));
ITEMS.push(item('felt_t01', 'felt', 'Королевское сукно', null, { coins: 700 }));
ITEMS.push(item('felt_t02', 'felt', 'Полночный синий', null, { coins: 700 }));
ITEMS.push(item('felt_t03', 'felt', 'Бархат казино', null, { coins: 700 }));
ITEMS.push(item('felt_t04', 'felt', 'Чёрный ромб', null, { coins: 700 }));
ITEMS.push(item('felt_t05', 'felt', 'Старый дуб', null, { coins: 700 }));
ITEMS.push(item('felt_t06', 'felt', 'Аметистовый зал', $(0.8), { fx: true }));
ITEMS.push(item('felt_t07', 'felt', 'Кибер-стол', null, { coins: 1200, fx: true }));
ITEMS.push(item('felt_t08', 'felt', 'Изумрудный клевер', null, { coins: 1200, fx: true }));
ITEMS.push(item('felt_t09', 'felt', 'Чёрное золото', $(0.8), { fx: true }));
ITEMS.push(item('felt_t10', 'felt', 'Ледяной', null, { coins: 1200, fx: true }));
ITEMS.push(item('felt_t11', 'felt', 'Неон рубин', $(0.8), { fx: true }));
ITEMS.push(item('felt_t12', 'felt', 'Графит', null, { coins: 700 }));
ITEMS.push(item('frame_v01', 'frame', 'Золотой обруч', null, { coins: 600 }));
ITEMS.push(item('frame_v02', 'frame', 'Фиолетовый неон', null, { coins: 1000, fx: true }));
ITEMS.push(item('frame_v03', 'frame', 'Ледяная корона', null, { coins: 1000, fx: true }));
ITEMS.push(item('frame_v04', 'frame', 'Пламя', $(0.5), { fx: true }));
ITEMS.push(item('frame_v05', 'frame', 'Цветение', null, { coins: 600 }));
ITEMS.push(item('frame_v06', 'frame', 'Изумруд', null, { coins: 1000, fx: true }));
ITEMS.push(item('frame_v07', 'frame', 'Платина', null, { coins: 600 }));
ITEMS.push(item('frame_v08', 'frame', 'Кровавый рубин', null, { coins: 1000, fx: true }));
ITEMS.push(item('frame_v09', 'frame', 'Кибер', $(0.5), { fx: true }));
ITEMS.push(item('frame_v10', 'frame', 'Молния', $(0.5), { fx: true }));
ITEMS.push(item('frame_v11', 'frame', 'Мазок', null, { coins: 600 }));
ITEMS.push(item('frame_v12', 'frame', 'Карамель', null, { coins: 1000, fx: true }));
// новогодние награды: только по промокодам, в магазине не показываются
ITEMS.push(item('bg_ny1', 'bg', 'Зимняя ночь', null, { hidden: true, fx: true }));
ITEMS.push(item('bg_ny2', 'bg', 'Гирлянды', null, { hidden: true, fx: true }));
ITEMS.push(item('frame_ny1', 'frame', 'Венок', null, { hidden: true, fx: true }));
ITEMS.push(item('frame_ny2', 'frame', 'Снежная', null, { hidden: true, fx: true }));
ITEMS.push(item('frame_ny3', 'frame', 'Огоньки', null, { hidden: true, fx: true }));
ITEMS.push(item('back_ny1', 'back', 'Праздничная ёлка', null, { hidden: true }));
ITEMS.push(item('felt_ny1', 'felt', 'Новогоднее сукно', null, { hidden: true }));
export const ITEM = Object.fromEntries(ITEMS.map((i) => [i.id, i]));
PACKS.ny = { title: 'Новогодний набор', price: null, hidden: true, emotes: ['x_ny0', 'x_ny1', 'x_ny2', 'x_ny3', 'x_ny4', 'x_ny5', 'x_ny6', 'x_ny7'] };
// что можно выдать промокодом
export const PROMO_REWARDS = {
  ny_all: { title: 'Весь новогодний набор', items: [...ITEMS.filter((i) => i.hidden).map((i) => i.id), 'pack:ny'] },
  ...Object.fromEntries(ITEMS.filter((i) => i.hidden).map((i) => [i.id, { title: i.title, items: [i.id] }])),
  'pack:ny': { title: 'Новогодние эмоции', items: ['pack:ny'] },
};

// Достижения: метрика игрока, цель, награда (предмет или эмоция). Метрики считает банк.
const ach = (id, title, desc, icon, metric, goal, reward = null) => ({ id, title, desc, icon, metric, goal, reward });
export const ACHIEVEMENTS = [
  ach('first_game', 'Первая раздача', 'Сыграть первую партию', '🃏', 'games', 1),
  ach('games10', 'Втянулся', 'Сыграть 10 партий', '🎴', 'games', 10),
  ach('games100', 'Завсегдатай', 'Сыграть 100 партий', '💯', 'games', 100, 'bg_cosmos'),
  ach('games500', 'Профи', 'Сыграть 500 партий', '🎖️', 'games', 500, 'emo:r_wizard'),
  ach('games1000', 'Легенда стола', 'Сыграть 1000 партий', '🏛️', 'games', 1000, 'emo:r_alien'),
  ach('first_win', 'Первая победа', 'Выиграть партию', '🥇', 'wins', 1),
  ach('wins10', 'Уверенный', 'Выиграть 10 партий', '⭐', 'wins', 10),
  ach('wins50', 'Мастер', 'Выиграть 50 партий', '🌟', 'wins', 50, 'felt_marble'),
  ach('wins100', 'Чемпион', 'Выиграть 100 партий', '👑', 'wins', 100, 'frame_crown'),
  ach('wins500', 'Гроссмейстер', 'Выиграть 500 партий', '🏆', 'wins', 500, 'emo:r_trophy'),
  ach('durak1', 'С кем не бывает', 'Впервые остаться дураком', '🤡', 'losses', 1),
  ach('durak100', 'Несгибаемый', 'Остаться дураком 100 раз и не бросить', '🛡️', 'losses', 100, 'emo:r_ghost'),
  ach('draw1', 'Мирное время', 'Сыграть вничью', '🤝', 'draws', 1),
  ach('streak3', 'На волне', '3 победы подряд', '🔥', 'best_streak', 3),
  ach('streak5', 'Неудержимый', '5 побед подряд', '🐉', 'best_streak', 5, 'back_dragon'),
  ach('streak10', 'Феномен', '10 побед подряд', '⚡', 'best_streak', 10, 'emo:r_dragon'),
  ach('paid_win', 'Первый выигрыш', 'Победить на столе со ставкой', '💵', 'paid_wins', 1),
  ach('paid25', 'Акула', '25 побед на столах со ставкой', '🦈', 'paid_wins', 25, 'emo:r_shark'),
  ach('big_win', 'Крупный куш', 'Выиграть 10 $ за одну партию', '💰', 'best_usd', 10, 'emo:r_slot'),
  ach('turnover100', 'Хайроллер', 'Оборот ставок 100 $', '🎰', 'turnover_usd', 100),
  ach('turnover1000', 'Кит', 'Оборот ставок 1000 $', '🐋', 'turnover_usd', 1000, 'face_gold'),
  ach('transfer25', 'Мастер перевода', '25 побед в переводного', '↪️', 'transfer_wins', 25),
  ach('four10', 'Царь горы', '10 побед за столом на четверых', '🗻', 'four_wins', 10),
  ach('deck52', 'Полная колода', '10 побед колодой 52 карты', '🂡', 'deck52_wins', 10),
  ach('days7', 'Неделя за столом', 'Играть 7 разных дней', '📅', 'days', 7),
  ach('days30', 'Старожил', 'Играть 30 разных дней', '🗓️', 'days', 30, 'emo:r_clover'),
  ach('collector', 'Коллекционер', 'Собрать 10 предметов', '🧳', 'items', 10),
  ach('boosts10', 'Тактик', 'Купить 10 бустов', '🧠', 'boosts', 10),
];
export const ACH = Object.fromEntries(ACHIEVEMENTS.map((a) => [a.id, a]));

// Фишки: внутренняя валюта, только на косметику, не выводится и не покупается за деньги.
export const COINS = {
  game: 3, paidGame: 5, win: 5, dayCap: 150, // за партии (с суточным пределом — от фарма друг об друга)
  daily: [20, 30, 40, 50, 60, 80, 100], // ежедневный бонус по дням серии, дальше — последнее значение
  ach: 50, // за каждое достижение
};

// Статусы по обороту ставок за 30 дней. Привилегии — косметика и фишки, денег не стоят; rakeback по умолчанию 0 и включается в админке.
export const STATUSES = [
  { id: 0, title: 'Новичок', from: 0, coinsX: 1 },
  { id: 1, title: 'Бронза', from: 5 * MICRO, coinsX: 1.25 },
  { id: 2, title: 'Серебро', from: 50 * MICRO, coinsX: 1.5 },
  { id: 3, title: 'Золото', from: 250 * MICRO, coinsX: 2 },
  { id: 4, title: 'Платина', from: 1000 * MICRO, coinsX: 2.5 },
  { id: 5, title: 'Бриллиант', from: 5000 * MICRO, coinsX: 3 },
];
export const statusOf = (turnover30) => [...STATUSES].reverse().find((s) => turnover30 >= s.from) || STATUSES[0];

// Шанс выпадения редкой эмоции за победу.
export const DROP_CHANCE = { free: 0.02, paid: 0.05 };

// Что можно разыграть в турнире: любой платный или редкий предмет, набор эмоций или новогодний комплект.
export const CUP_REWARDS = {
  ...PROMO_REWARDS,
  ...Object.fromEntries(ITEMS.filter((i) => i.price !== 0).map((i) => [i.id, { title: i.title, items: [i.id] }])),
  ...Object.fromEntries(Object.entries(PACKS).filter(([, p]) => p.price !== 0).map(([k, p]) => [`pack:${k}`, { title: `Эмоции «${p.title}»`, items: [`pack:${k}`] }])),
};
