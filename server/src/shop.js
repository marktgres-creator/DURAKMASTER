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
  rare: { title: 'Редкие', price: null, emotes: ['r_dragon', 'r_alien', 'r_shark', 'r_wizard', 'r_slot', 'r_clover', 'r_ghost', 'r_trophy'] },
};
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
];
export const ITEM = Object.fromEntries(ITEMS.map((i) => [i.id, i]));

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

// Шанс выпадения редкой эмоции за победу.
export const DROP_CHANCE = { free: 0.02, paid: 0.05 };
