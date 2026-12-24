// Английский язык. Интерфейс написан по-русски; при выборе English тексты переводятся на лету по словарю:
// целые фразы — дословно, составные строки (с числами и именами) — по известным кускам.
// Не переводятся: сообщения игроков, имена, документы (у них отдельные английские версии) и админка.
const LANG_KEY = 'dm_lang_v1';
const LANG = (() => {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch { /* хранилище недоступно */ }
  const code = String(window.Telegram?.WebApp?.initDataUnsafe?.user?.language_code || 'ru').slice(0, 2);
  return ['ru', 'uk', 'be', 'kk', 'uz', 'ky', 'tg', 'hy', 'az'].includes(code) ? 'ru' : 'en';
})();
document.documentElement.lang = LANG;

function setLang(l) {
  if (l !== 'ru' && l !== 'en') return;
  try { localStorage.setItem(LANG_KEY, l); } catch { /* пусть так */ }
  try { api('lang', { lang: l }).catch(() => {}); } catch { /* до загрузки кошелька */ }
  if (l !== LANG) setTimeout(() => location.reload(), 150);
}

const RU_EN = {
  'Бери': 'Take them', 'Перевожу': 'Transferring', 'Отбился': 'Beaten off',
  'Графика': 'Graphics', 'Анимации': 'Animations', 'Выключите, если игра тормозит или быстро садится батарея.': 'Turn off if the game lags or drains the battery.',
  'Проверяем связь…': 'Checking connection…', 'Не удалось проверить связь. Во время игры могут возникнуть проблемы. Всё равно играть?': 'Could not check the connection. You may have problems during the game. Play anyway?',
  '↻ Обновить': '↻ Refresh', 'Обновляем…': 'Refreshing…', 'Не удалось загрузить админку': 'Could not load the admin panel',
  'Durak Master · настройки звука и графики хранятся на этом устройстве': 'Durak Master · sound and graphics settings are stored on this device',
  // ---- меню, навигация ----
  'Играть': 'Play', 'Топ': 'Top', 'Магазин': 'Shop', 'Чат': 'Chat', 'Профиль': 'Profile', 'Назад': 'Back', 'В меню': 'Menu', 'Админка': 'Admin',
  'Быстрая игра': 'Quick game', 'Подберём стол за секунды': 'We will find a table in seconds', 'Найти стол': 'Find a table', 'Найти игру': 'Find a game', 'Открытые столы': 'Open tables',
  'Создать стол': 'Create a table', 'Свои правила и ставка': 'Your rules and stake', 'Сейчас ждут игроков': 'Waiting for players', 'Все': 'All', 'Открыто:': 'Open:',
  'Пока пусто — создайте свой': 'Nothing yet — create your own', 'Турниры': 'Tournaments', 'Друзья': 'Friends', 'Пригласить': 'Invite', 'Бонус': 'Bonus',
  'Подкидной и переводной дурак онлайн': 'Classic and transfer Durak online', 'Дурак онлайн с друзьями': 'Durak online with friends', 'Добро пожаловать за стол': 'Welcome to the table',
  'Первая партия впереди': 'Your first game is ahead', 'Партий:': 'Games:', '· побед:': '· wins:', 'Новости, турниры и бонусы': 'News, tournaments and bonuses', 'Наш канал': 'Our channel', 'Durak Master · новости': 'Durak Master · news',
  'Подключение…': 'Connecting…', 'Подключаемся…': 'Connecting…', 'Переподключение…': 'Reconnecting…', 'Создаём лобби…': 'Creating a lobby…', 'Загрузка…': 'Loading…', 'Сервер не настроен': 'Server is not configured',
  'Ищем столы…': 'Looking for tables…', 'Не удалось загрузить список': 'Could not load the list', 'Подходящих столов пока нет. Создайте свой или нажмите «Быстрая игра».': 'No matching tables yet. Create your own or tap “Quick game”.',
  'Бесплатные': 'Free', 'На деньги': 'For money', 'Бесплатно': 'Free', 'бесплатно': 'free', 'Создать свой стол': 'Create your own table',
  // ---- подписка, соглашения ----
  'Подпишитесь на канал': 'Subscribe to the channel', 'Играть можно после подписки на наш канал: там новости, турниры и бонусы.': 'You can play after subscribing to our channel: news, tournaments and bonuses.',
  'Я подписался': 'I have subscribed', 'Открыть': 'Open', 'Подписка пока не видна. Подпишитесь и нажмите ещё раз.': 'We do not see the subscription yet. Subscribe and tap again.',
  'Чтобы играть, подпишитесь на наш канал': 'To play, subscribe to our channel', 'Добро пожаловать!': 'Welcome!', 'Прежде чем начать, ознакомьтесь с документами.': 'Before you start, please read the documents.',
  'Мне исполнилось 18 лет, я прочитал(а) документы выше и принимаю их условия': 'I am at least 18 years old, I have read the documents above and accept their terms', 'Принимаю': 'I accept',
  'Пользовательское соглашение': 'Terms of Service', 'Лицензионное соглашение': 'License Agreement', 'Политика конфиденциальности': 'Privacy Policy', 'Правила игры и платных столов': 'Game & Paid Table Rules',
  'Документ': 'Document', 'Документы': 'Documents', 'Не удалось открыть документ': 'Could not open the document', 'Сначала примите пользовательское соглашение': 'Please accept the Terms of Service first',
  // ---- профиль ----
  'партий': 'games', 'побед': 'wins', 'доля побед': 'win rate', 'Был дураком': 'Was the durak', 'Ничьих': 'Draws', 'Лучший выигрыш': 'Best win', 'Оборот ставок': 'Stake turnover',
  'Достижения': 'Achievements', 'закрепите любимое — его увидят за столом': 'pin your favourite — others see it at the table', 'Мой набор эмоций': 'My emote set', 'Кошелёк': 'Wallet', 'Настройки': 'Settings',
  'звук, музыка, вибрация, топ': 'sound, music, vibration, top', 'Поддержка': 'Support', 'обращения и ответы': 'requests and replies', 'Статус:': 'Status:', 'Статус': 'Status', 'Фишки': 'Chips',
  'фишки ×': 'chips ×', ', предметы за статус': ', status items', '· ежедневный бонус': '· daily bonus', 'ждёт': 'waiting', 'Пригласить друга': 'Invite a friend', 'к получению': 'to collect',
  'процент с комиссии за друзей': 'a share of the fee from friends', 'Мои партии': 'My games', 'повторы с открытыми картами': 'replays with open cards', 'Статистика пока недоступна': 'Statistics are unavailable for now',
  'в игре с': 'playing since', 'Проиграл (был дураком)': 'Lost (was the durak)', 'Лучшая серия побед': 'Best win streak', 'Пожаловаться': 'Report', 'Добавить в друзья': 'Add friend', 'Отправлено ✓': 'Sent ✓',
  '🤖 Бот для тренировки': '🤖 Training bot', 'Жалоба': 'Report', 'Оскорбления': 'Insults', 'Нечестная игра': 'Cheating', 'Спам': 'Spam', 'Отправить жалобу на этого игрока?': 'Report this player?',
  'На что пожаловаться (': 'What to report (', 'Жалоба отправлена, спасибо': 'Report sent, thank you', 'Новичок': 'Rookie', 'Бронза': 'Bronze', 'Серебро': 'Silver', 'Золото': 'Gold', 'Платина': 'Platinum', 'Бриллиант': 'Diamond',
  // ---- создание стола ----
  'Новая игра': 'New game', 'Игроков': 'Players', 'Колода': 'Deck', '24 карты': '24 cards', '36 карт': '36 cards', '52 карты': '52 cards', 'Вид игры': 'Game type', 'Подкидной': 'Classic', 'Переводной': 'Transfer',
  'подкидной': 'classic', 'переводной': 'transfer', 'Стол': 'Table', 'Открытый': 'Open', 'По приглашению': 'Invite only', 'Шулерный режим': 'Cheat mode', 'Выкл': 'Off', 'Вкл': 'On', 'шулерный': 'cheat mode', '· шулерный': '· cheat mode',
  'Можно ходить не по правилам. Заметили — нажмите «Поймать» и карту: пойманный шулер забирает карты со стола, ошибся с обвинением — тянете карту сами.': 'You may break the rules. Spotted it? Tap “Catch” and the card: a caught cheater takes the cards from the table; a false accusation makes you draw a card.',
  'Ставка с каждого игрока': 'Stake per player', 'Своя ставка, от': 'Custom stake, from', 'Игра без денег: просто сыграть.': 'No money: just play.', 'Банк': 'Pot', 'Победитель': 'Winner', 'Дурак': 'Durak', 'место': 'place',
  'Комиссия сервиса': 'Service fee', 'Ваш баланс:': 'Your balance:', '. Все игроки платят одинаковую ставку, ничья возвращает ставки.': '. All players pay the same stake; a draw returns the stakes.', 'Платные столы сейчас недоступны.': 'Paid tables are unavailable right now.',
  'Не хватает денег на ставку: на балансе': 'Not enough money for the stake: balance', '. Пополните кошелёк.': '. Top up your wallet.',
  // ---- игра ----
  'Ждём игроков': 'Waiting for players', 'Можно начинать': 'Ready to start', 'Ждём начала игры': 'Waiting for the start', 'Начать': 'Start', 'Позвать друга': 'Invite a friend', 'Ждём соперника…': 'Waiting for the opponent…',
  'Игроки:': 'Players:', 'из': 'of', 'карт': 'cards', 'открытый стол': 'open table', 'по приглашению': 'invite only', 'матч турнира': 'tournament match', 'Ставка': 'Stake', '· банк': '· pot', 'раунд': 'round', '· раунд': '· round',
  'Ваша атака': 'Your attack', 'Ходит': 'Turn:', 'Подкидывайте': 'Throw in', 'берёт — подкидывайте': 'takes — throw in', 'Вы берёте': 'You take', 'Отбивайтесь': 'Defend', 'Отбивайтесь или переводите': 'Defend or transfer',
  'Беру': 'Take', 'Бито': 'Done', 'Отдать': 'Give', 'Перевести': 'Transfer', 'Ждём…': 'Waiting…', '🔒 Проверить раздачу': '🔒 Verify the deal', '🕵️ Поймать': '🕵️ Catch', 'Отмена': 'Cancel',
  '🕵️ Нажмите на карту, сыгранную не по правилам': '🕵️ Tap the card played against the rules', 'Ничья': 'Draw', 'Вы дурак': 'You are the durak', 'Вы победили': 'You won', 'Дурак —': 'Durak —',
  'Вы вылетели со стола': 'You left the table', 'Вы вышли из игры': 'You left the game', 'Соперник вышел — вы победили': 'The opponent left — you won', 'вышел и вылетает': 'left and is out',
  'Время вышло — вы вылетаете со стола': 'Time is up — you are out', 'Соперник не успел — вы победили': 'The opponent ran out of time — you won', 'не успел и вылетает': 'ran out of time and is out', 'Игрок': 'Player',
  'Играем ещё?': 'Play again?', 'Ждём остальных': 'Waiting for others', 'Кто не нажмёт «Играть», вылетает из-за стола': 'Whoever does not tap “Play” leaves the table', 'Новая ставка': 'New stake', '· комиссия сервиса в этой партии': '· service fee this game',
  'Загляните в меню и найдите новую игру': 'Go to the menu and find a new game', 'Выйти из игры? Вам засчитается поражение.': 'Leave the game? It will count as a loss.', '⏸ Стол на паузе:': '⏸ Table paused:', '⏸ Стол на паузе': '⏸ Table paused',
  'Выберите, чьи карты подсмотреть': 'Choose whose cards to peek at', 'козырь': 'trump', 'Сыграем в дурака?': 'Shall we play Durak?', 'Друг получил приглашение от бота': 'Your friend got an invitation from the bot',
  'Откат хода': 'Undo', 'Подсветка ходов': 'Move highlight', 'Подсмотр карт': 'Peek', 'Подсмотр карт соперника': 'Peek at opponent cards', 'Отмена хода:': 'Move undone:', 'Бусты доступны только на столах со ставкой': 'Boosts are available only at tables with a stake',
  'Ничья — переигровка': 'Draw — replay', 'Это тренировочный стол': 'This is a training table', 'Это стол турнирного матча': 'This is a tournament match table', 'Турнирный матч начнётся сам': 'The tournament match starts automatically',
  'Вы с': 'You and', 'теперь друзья': 'are now friends', 'Заявка в друзья отправлена:': 'Friend request sent:', 'поймал шулера:': 'caught the cheater:', 'забирает карты!': 'takes the cards!', 'ошибся с обвинением и тянет карту': 'made a false accusation and draws a card',
  '🛡 Администрация': '🛡 Administration', 'удалён администрацией': 'removed by the administration', 'не может писать в чат': 'cannot write in chat', 'снова может писать': 'can write again', 'Администрация убрала вас из-за стола': 'The administration removed you from the table',
  'Стол закрыт администрацией': 'The table was closed by the administration', 'Ставки вернулись на баланс.': 'Stakes were returned to your balance.', 'Вы не подтвердили новую игру': 'You did not confirm a new game',
  '🏆 Победа в матче! Следующий матч турнира начнётся, когда закончится раунд — бот пришлёт кнопку.': '🏆 Match won! Your next tournament match starts when the round is over — the bot will send a button.', 'Вы выбыли из турнира. Спасибо за игру!': 'You are out of the tournament. Thanks for playing!',
  'Соперник не пришёл — вам засчитана победа': 'The opponent did not show up — you win', 'Матч решён без игры': 'The match was decided without playing', 'Матч турнира завершён': 'The tournament match is over', 'Матч турнира уже завершён': 'The tournament match is already over',
  // ---- честная раздача ----
  '✅ Раздача честная': '✅ The deal is fair', '⚠️ Проверка не прошла': '⚠️ Verification failed', 'Перед партией сервер показал отпечаток SHA-256 секретного зерна, после — само зерно. Из зерна однозначно получается колода, поэтому подменить карты по ходу игры было нельзя.': 'Before the game the server showed the SHA-256 fingerprint of a secret seed, and the seed itself afterwards. The deck follows from the seed, so the cards could not be swapped during the game.',
  'Отпечаток SHA-256': 'SHA-256 fingerprint', 'Зерно': 'Seed', 'Отпечаток до партии совпал с зерном': 'The pre-game fingerprint matches the seed', 'Козырь из зерна совпал со столом': 'The trump from the seed matches the table', 'Колода по порядку (первые карты — на руки, последняя — козырь)': 'Deck in order (first cards are dealt, the last one is the trump)', 'Закрыть': 'Close',
  // ---- чат ----
  'Общий чат': 'Global chat', 'Будьте вежливы. Ссылки и реклама запрещены.': 'Be polite. Links and ads are not allowed.', 'Здесь пока тихо. Напишите первым!': 'It is quiet here. Be the first to write!', 'админ': 'admin', 'онлайн': 'online',
  'Нет связи с чатом, пробуем переподключиться…': 'No connection to the chat, reconnecting…', 'Пожаловаться на это сообщение?': 'Report this message?', 'Общий чат временно выключен': 'The global chat is temporarily off', 'Не так быстро': 'Not so fast',
  'Ссылки и упоминания в общем чате запрещены': 'Links and mentions are not allowed in the global chat', 'Чтобы писать в общий чат, подпишитесь на наш канал': 'To write in the global chat, subscribe to our channel', 'Вы не можете писать в чат до': 'You cannot write in chat until',
  'Вам временно запрещено писать в чат': 'You are temporarily not allowed to chat', 'Вам запрещено писать в чат до': 'You are not allowed to chat until', 'Пустое сообщение': 'Empty message', 'Сообщение не найдено': 'Message not found',
  // ---- кошелёк ----
  'Баланс': 'Balance', 'Пополнить': 'Top up', 'Вывести': 'Withdraw', 'История': 'History', 'в ставках:': 'in stakes:', 'Сумма, $': 'Amount, $', 'Способ': 'Method', 'Перейти к оплате': 'Go to payment', 'К оплате': 'To pay',
  'на баланс придёт': 'you will receive', 'Оплатите счёт в кошельке. Баланс пополнится автоматически, обычно за несколько секунд.': 'Pay the invoice in the wallet. Your balance updates automatically, usually within seconds.', 'Открыть счёт ещё раз': 'Open the invoice again',
  'Оплата пока не видна. Если вы оплатили, подождите минуту и проверьте снова.': 'Payment not seen yet. If you have paid, wait a minute and check again.', 'Проверить': 'Check', 'Вернуться в кошелёк': 'Back to wallet', 'Баланс пополнен': 'Balance topped up', 'зачислено': 'credited',
  'Счёт истёк, создайте новый': 'The invoice expired, create a new one', 'Оплата проходит в выбранном кошельке в USDT. Сервис удерживает указанную комиссию; зачисление происходит автоматически после подтверждения платежа кошельком.': 'You pay in USDT in the chosen wallet. The service keeps the stated fee; the balance is credited automatically after the wallet confirms the payment.',
  'Выплата идёт на ваш аккаунт в выбранном кошельке. Заранее откройте его бота (@CryptoBot или @xRocket) и нажмите Start, иначе перевод не дойдёт. Крупные выводы и выводы новых аккаунтов проверяются вручную.': 'The payout goes to your account in the chosen wallet. Open its bot (@CryptoBot or @xRocket) beforehand and tap Start, otherwise the transfer will not arrive. Large withdrawals and withdrawals from new accounts are reviewed manually.',
  'Минимальный вывод': 'Minimum withdrawal', 'Адрес вашего кошелька': 'Your wallet address', 'Адрес в выбранной сети': 'Address on the selected network', 'Выплату отправляет администрация вручную. Проверьте адрес и сеть: ошибочный перевод вернуть нельзя.': 'The administration sends the payout manually. Check the address and network: a wrong transfer cannot be reversed.', 'Заявка принята: администрация отправит перевод вручную': 'Request accepted: the administration will send the transfer manually', 'Неверный адрес кошелька для этой сети': 'Invalid wallet address for this network', 'Спишется с баланса': 'Will be debited', 'Придёт на баланс': 'Will arrive', 'Вы получите': 'You will receive', 'Заявка принята: крупные выводы проверяются владельцем': 'Request accepted: large withdrawals are reviewed by the owner',
  'Выплачено на ваш кошелёк': 'Paid to your wallet', 'Вывод в обработке': 'Withdrawal in progress', 'Кошелёк отклонил перевод, деньги вернулись на баланс': 'The wallet rejected the transfer, the money is back on your balance', 'Готово': 'Done',
  'Пополнение': 'Deposit', 'Вывод': 'Withdrawal', 'Выигрыш': 'Win', 'Возврат ставки': 'Stake returned', 'Буст': 'Boost', 'Возврат буста': 'Boost refund', 'Возврат вывода': 'Withdrawal refund', 'Начисление от администрации': 'Credit from the administration',
  'Списание администрацией': 'Debit by the administration', 'Бонус по промокоду': 'Promo code bonus', 'Покупка в магазине': 'Shop purchase', 'Промокод': 'Promo code', 'Активировать': 'Activate', 'Ждём оплату': 'Awaiting payment', 'ждём оплату': 'awaiting payment',
  'на проверке': 'under review', 'в обработке': 'processing', 'выплачено': 'paid out', 'отклонено:': 'rejected:', 'отказ, деньги возвращены': 'failed, money returned', 'отклонено, деньги возвращены': 'rejected, money returned', 'истёк': 'expired',
  'Способы оплаты пока недоступны': 'Payment methods are unavailable for now', 'Кошелёк недоступен. Попробуйте позже.': 'The wallet is unavailable. Try again later.', 'Кошелёк недоступен': 'Wallet unavailable', 'Нет связи с сервером': 'No connection to the server', 'Ошибка запроса': 'Request error',
  'Пока пусто': 'Nothing yet', 'В ожидании': 'Pending', 'Ставка ': 'Stake ', 'Реферальный бонус': 'Referral bonus', 'Взнос в турнир': 'Tournament buy-in', 'Приз турнира': 'Tournament prize', 'Возврат взноса': 'Buy-in refund', 'Возврат комиссии': 'Fee rebate',
  // ---- магазин ----
  'Фоны': 'Backgrounds', 'Рубашки': 'Card backs', 'Карты': 'Cards', 'Рамки': 'Frames', 'Эмоции': 'Emotes', 'Надето': 'Equipped', 'Надеть': 'Equip', '🎁 выпадает за победы': '🎁 drops for wins', 'куплено': 'owned',
  'Собрать свой набор эмоций': 'Build your emote set', '/8 · выпадают за победы и достижения': '/8 · drop for wins and achievements', 'Покупки остаются навсегда. ✨ — с анимацией. 🪙 Фишки дают за партии, ежедневный бонус и достижения.': 'Purchases are yours forever. ✨ — animated. 🪙 Chips are earned for games, the daily bonus and achievements.',
  'Купить «': 'Buy “', '? Сумма спишется с баланса.': '? The amount will be debited from your balance.', 'Уже куплено': 'Already owned', 'Сначала получите этот предмет': 'Get this item first', 'Этот предмет открывается достижением': 'This item is unlocked by an achievement',
  'Этот предмет только выпадает за победы': 'This item only drops for wins', 'Этот предмет и так бесплатный': 'This item is already free', 'Этот предмет покупается за фишки': 'This item is bought with chips', 'Этот предмет не продаётся за фишки': 'This item is not sold for chips',
  'Этот предмет выдаётся за статус': 'This item is granted by status', 'Не хватает фишек: нужно': 'Not enough chips: need', ', у вас': ', you have', 'Такого товара нет': 'No such item', 'Недостаточно средств: стоит': 'Not enough money: costs', '👑 за статус «': '👑 for “', '👑 статус «': '👑 status “',
  'Набор за столом ·': 'Set at the table ·', 'из 8': 'of 8', 'Нажмите на эмоцию в наборе, чтобы убрать её, и на доступную ниже — чтобы добавить. Этот набор открывается по нажатию на свою аватарку за столом.': 'Tap an emote in the set to remove it and an available one below to add it. The set opens when you tap your avatar at the table.',
  'Сохранить набор': 'Save set', 'Больше эмоций в магазине': 'More emotes in the shop', 'В наборе максимум 8 эмоций': 'A set holds up to 8 emotes', 'Выберите хотя бы одну эмоцию': 'Choose at least one emote',
  // предметы
  'Океан': 'Ocean', 'Ночь': 'Night', 'Закат': 'Sunset', 'Казино': 'Casino', 'Северное сияние': 'Aurora', 'Космос': 'Space', 'Синее сукно': 'Blue felt', 'Зелёное сукно': 'Green felt', 'Бордо': 'Burgundy', 'Фиолет': 'Violet', 'Дерево': 'Wood',
  'Мрамор': 'Marble', 'Зелёная клетка': 'Green check', 'Красная классика': 'Red classic', 'Синий узор': 'Blue pattern', 'Чёрное золото': 'Black gold', 'Голограмма': 'Hologram', 'Дракон': 'Dragon', 'Классика': 'Classic', 'Крупные индексы': 'Large indices',
  'Четыре цвета': 'Four colours', 'Тёмные': 'Dark', 'Золотые': 'Golden', 'Без рамки': 'No frame', 'Неон': 'Neon', 'Пламя': 'Flame', 'Корона': 'Crown', 'Радуга': 'Rainbow', 'Лес': 'Forest', 'Пустыня': 'Desert', 'Сакура': 'Sakura', 'Неоновый город': 'Neon city',
  'Люкс': 'Luxe', 'Чёрное сукно': 'Black felt', 'Бирюза': 'Turquoise', 'Кожа': 'Leather', 'Галактика': 'Galaxy', 'Бархат VIP': 'VIP velvet', 'Фиолетовый ромб': 'Violet diamond', 'Королевская': 'Royal', 'Кибер': 'Cyber', 'VIP-золото': 'VIP gold', 'Ретро': 'Retro',
  'Неоновые': 'Neon', 'Изумруд': 'Emerald', 'Лёд': 'Ice', 'Талисман': 'Mascot', 'Картёжник': 'Card shark', 'Зоопарк': 'Zoo', 'Жесты': 'Gestures', 'Праздник': 'Party', 'Тролль': 'Troll', 'Королевский (анимированный)': 'Royal (animated)', 'Редкие': 'Rare',
  'Вкусняшки': 'Snacks', 'Спорт': 'Sport', 'Нежности': 'Love', 'Жуть': 'Spooky', 'Мемы': 'Memes', 'Неон (анимированный)': 'Neon (animated)', 'VIP (за статус «Золото»)': 'VIP (for Gold status)', 'Рамка «VIP»': '“VIP” frame', 'Рубашка «VIP-золото»': '“VIP gold” back',
  'Сукно «Бархат VIP»': '“VIP velvet” felt', 'Фон «Люкс»': '“Luxe” background', 'Рамка «Бриллиант»': '“Diamond” frame', 'Рамка «Радуга»': '“Rainbow” frame', 'Фон «Космос»': '“Space” background', 'Сукно «Мрамор»': '“Marble” felt', 'Рубашка «Дракон»': '“Dragon” back',
  'Золотые карты': 'Golden cards', 'Рамка «Корона»': '“Crown” frame', 'эмоция': 'emote', 'Редкая находка!': 'Rare find!', '— теперь ваша': '— now yours', 'Достижение:': 'Achievement:', 'Награда:': 'Reward:',
  // ---- достижения ----
  'получено. Закреплённое достижение видно на вашей аватарке за столом и в профиле.': 'earned. The pinned achievement is shown on your avatar at the table and in your profile.', 'Закрепить': 'Pin', '📌 Закреплено': '📌 Pinned', 'Это достижение ещё не получено': 'This achievement is not earned yet',
  'Первая раздача': 'First deal', 'Сыграть первую партию': 'Play your first game', 'Втянулся': 'Hooked', 'Сыграть 10 партий': 'Play 10 games', 'Завсегдатай': 'Regular', 'Сыграть 100 партий': 'Play 100 games', 'Профи': 'Pro', 'Сыграть 500 партий': 'Play 500 games',
  'Легенда стола': 'Table legend', 'Сыграть 1000 партий': 'Play 1000 games', 'Первая победа': 'First win', 'Выиграть партию': 'Win a game', 'Уверенный': 'Confident', 'Выиграть 10 партий': 'Win 10 games', 'Мастер': 'Master', 'Выиграть 50 партий': 'Win 50 games',
  'Чемпион': 'Champion', 'Выиграть 100 партий': 'Win 100 games', 'Гроссмейстер': 'Grandmaster', 'Выиграть 500 партий': 'Win 500 games', 'С кем не бывает': 'It happens', 'Впервые остаться дураком': 'Be the durak for the first time', 'Несгибаемый': 'Unbreakable',
  'Остаться дураком 100 раз и не бросить': 'Be the durak 100 times and keep going', 'Мирное время': 'Peacetime', 'Сыграть вничью': 'Play a draw', 'На волне': 'On a roll', '3 победы подряд': '3 wins in a row', 'Неудержимый': 'Unstoppable', '5 побед подряд': '5 wins in a row',
  'Феномен': 'Phenomenon', '10 побед подряд': '10 wins in a row', 'Первый выигрыш': 'First prize', 'Победить на столе со ставкой': 'Win at a table with a stake', 'Акула': 'Shark', '25 побед на столах со ставкой': '25 wins at stake tables', 'Крупный куш': 'Jackpot',
  'Выиграть 10 $ за одну партию': 'Win $10 in a single game', 'Хайроллер': 'High roller', 'Оборот ставок 100 $': 'Stake turnover $100', 'Кит': 'Whale', 'Оборот ставок 1000 $': 'Stake turnover $1000', 'Мастер перевода': 'Transfer master', '25 побед в переводного': '25 wins in transfer',
  'Царь горы': 'King of the hill', '10 побед за столом на четверых': '10 wins at four-player tables', 'Полная колода': 'Full deck', '10 побед колодой 52 карты': '10 wins with a 52-card deck', 'Неделя за столом': 'A week at the table', 'Играть 7 разных дней': 'Play on 7 different days',
  'Старожил': 'Old-timer', 'Играть 30 разных дней': 'Play on 30 different days', 'Коллекционер': 'Collector', 'Собрать 10 предметов': 'Collect 10 items', 'Тактик': 'Tactician', 'Купить 10 бустов': 'Buy 10 boosts',
  // ---- топ ----
  'Топ игроков': 'Top players', 'Выигрыши': 'Winnings', 'Оборот': 'Turnover', 'Победы': 'Wins', 'Сутки': 'Day', 'Неделя': 'Week', 'Месяц': 'Month', 'Всё время': 'All time', 'Ваше место:': 'Your place:', 'Пока пусто — сыграйте первыми!': 'Empty so far — play first!',
  'Не хотите в топе? Профиль → Настройки → «Скрывать меня из топа».': 'Do not want to be in the top? Profile → Settings → “Hide me from the top”.',
  // ---- настройки ----
  'Звук': 'Sound', 'Звуки игры': 'Game sounds', 'Фоновая музыка': 'Background music', 'Вибрация': 'Vibration', 'Проверить звук': 'Test sound', 'Приватность': 'Privacy', 'Скрывать меня из топа игроков': 'Hide me from the top players',
  'Тренировка с ботом': 'Practice with a bot', 'без денег и статистики': 'no money, no stats', 'Durak Master · настройки звука хранятся на этом устройстве': 'Durak Master · sound settings are stored on this device', 'Язык · Language': 'Language',
  // ---- фишки, статусы, рефералка ----
  'фишки — только на косметику в магазине, не выводятся': 'chips are only for cosmetics in the shop and cannot be withdrawn', 'Ежедневный бонус': 'Daily bonus', 'День': 'Day', 'Забрать': 'Collect', 'Сегодня получено · серия': 'Collected today · streak',
  'дн. Возвращайтесь завтра — пропуск сбросит серию.': 'd. Come back tomorrow — missing a day resets the streak.', 'Бонус за сегодня уже получен — приходите завтра': 'Today’s bonus is already collected — come back tomorrow', 'Как получить фишки': 'How to earn chips',
  'Партия': 'Game', '3 🪙 (на ставку — 5)': '3 🪙 (5 for stake games)', 'Победа': 'Win', 'Достижение': 'Achievement', 'Друг по ссылке сыграл первую партию': 'A friend from your link played their first game', '100 🪙 вам и ему': '100 🪙 to you both', 'За партии в сутки': 'Per day for games',
  'до 150 🪙': 'up to 150 🪙', '» умножает фишки ×': '” multiplies chips ×', 'Статус «': 'Status “', 'Потратить в магазине': 'Spend in the shop', 'Мой статус': 'My status', 'Высший статус!': 'Top status!', 'оборот ставок за 30 дней:': 'stake turnover for 30 days:',
  'до «': 'to “', '» — ещё': '” — another', 'Все статусы': 'All statuses', 'от': 'from', '$ за 30 дней · фишки ×': '$ per 30 days · chips ×', '· возврат': '· rebate', '% комиссии': '% of the fee', 'рамка «VIP»': '“VIP” frame', 'рубашка «VIP-золото»': '“VIP gold” back',
  'пак эмоций VIP и сукно «Бархат VIP»': 'VIP emote pack and “VIP velvet” felt', 'фон «Люкс»': '“Luxe” background', 'рамка «Бриллиант»': '“Diamond” frame', 'Статус пересчитывается по последним 30 дням. Полученные за статус предметы остаются навсегда.': 'Status is recalculated from the last 30 days. Items earned for status are yours forever.',
  'Зовите друзей — получайте': 'Invite friends — earn', '% комиссии сервиса': '% of the service fee', 'С каждой игры приглашённого на ставки вам начисляется': 'From every stake game of your invitee you get', '% от комиссии сервиса —': '% of the service fee —',
  'дней после его регистрации, до': 'days after they sign up, up to', '$ с одного друга. Вам обоим — по': '$ per friend. You both get', '🪙 после его первой партии.': '🪙 after their first game.', 'Копировать': 'Copy', 'Поделиться': 'Share', 'Пригласили': 'Invited',
  'Играют': 'Playing', 'Заработано': 'Earned', 'К получению': 'To collect', 'из них возврат комиссии по статусу:': 'including status fee rebate:', 'Забрать можно от': 'You can collect from', 'Забрать на баланс': 'Collect to balance', 'Ваши приглашённые': 'Your invitees',
  'Засчитываются только новые игроки. Игры за одним столом с пригласившим и аккаунты с одного IP не приносят начислений.': 'Only new players count. Games at the same table as the inviter and accounts on the same IP earn nothing.', 'Скопировано': 'Copied', 'Скопируйте:': 'Copy:',
  'Сыграем в дурака? Заходи по моей ссылке 🃏': 'Shall we play Durak? Join via my link 🃏', ', накоплено': ', accumulated', 'на балансе': 'on balance',
  // ---- друзья ----
  'Ваш код': 'Your code', 'Позвать': 'Invite', 'Код друга': 'Friend’s code', 'Добавить': 'Add', 'Заявки в друзья': 'Friend requests', 'Принять': 'Accept', 'Друзья ·': 'Friends ·', 'Позвать играть': 'Invite to play', 'в сети': 'online', 'был(а)': 'seen',
  'Пока никого. Добавьте по коду или нажмите на аватарку соперника за столом.': 'Nobody yet. Add by code or tap an opponent’s avatar at the table.', 'Ждут ответа': 'Awaiting reply', 'Отменить': 'Cancel', 'Теперь вы друзья!': 'You are now friends!', 'Вы уже друзья': 'You are already friends',
  'Заявка отправлена': 'Request sent', 'Убрать из друзей?': 'Remove from friends?', 'Добавляй меня в друзья в Durak Master! Мой код:': 'Add me as a friend in Durak Master! My code:', 'Друзей пока нет — добавьте их в меню «Друзья» или по аватарке за столом.': 'No friends yet — add them in “Friends” or via an avatar at the table.',
  'Отправить ссылку на стол': 'Send the table link', 'Позвали ✓': 'Invited ✓', 'Игрок с таким кодом не найден': 'No player with this code', 'Это ваш собственный код': 'This is your own code', 'Звать можно только друзей': 'You can only invite friends',
  'Приглашение уже отправлено — подождите минуту': 'Invitation already sent — wait a minute', 'Друг ещё не запускал бота — пусть напишет ему /start': 'Your friend has not started the bot — ask them to send /start', 'Не получилось позвать': 'Could not invite', 'Слишком много заявок за сутки': 'Too many requests today',
  'только что': 'just now', 'мин назад': 'min ago', 'ч назад': 'h ago', 'дн назад': 'd ago', 'через': 'in', 'мин': 'min', 'ч': 'h',
  // ---- турниры ----
  'Регистрация': 'Registration', 'Идёт': 'Running', 'Завершён': 'Finished', 'Отменён': 'Cancelled', 'Взнос': 'Buy-in', 'Призовой фонд': 'Prize pool', 'Участники': 'Players', 'Старт': 'Start', 'Начался': 'Started', 'Правила': 'Rules',
  'Выйти (вернём взнос)': 'Leave (refund)', 'Участвовать': 'Join', 'Сетка': 'Bracket', 'Турниров пока нет. Следите за новостями в канале — администрация объявляет их заранее.': 'No tournaments yet. Follow the channel — they are announced in advance.',
  'Сетка на выбывание, матчи один на один. Бот пришлёт кнопку вашего матча — на явку несколько минут. Ничья — переигровка.': 'Knockout bracket, one-on-one matches. The bot sends a button for your match — you have a few minutes to show up. A draw is replayed.',
  'Участвовать за': 'Join for', '$? Взнос спишется с баланса; до старта можно выйти и вернуть его.': '$? The buy-in is debited; you can leave and get it back before the start.', 'Записаться в турнир?': 'Join the tournament?', 'Турнир': 'Tournament', 'Призы': 'Prizes',
  ', 3–4 — по': ', 3–4 — each', ', 5–8 — по': ', 5–8 — each', '🃏 К моему матчу': '🃏 To my match', 'Финал': 'Final', 'Полуфинал': 'Semi-final', '1/4 финала': 'Quarter-final', 'Раунд': 'Round', 'идёт': 'live', 'проход без игры': 'bye', 'соперник не пришёл': 'no-show',
  'оба не пришли — жребий': 'both absent — lot', 'Участники ·': 'Players ·', 'в игре': 'in', 'победитель': 'winner', 'выбыл': 'out', 'Пока никто не записался': 'Nobody has joined yet', 'Регистрация закрыта': 'Registration is closed', 'Все места заняты': 'All places are taken',
  'Вы уже участвуете': 'You are already in', 'Вы не участвуете': 'You are not in', 'Турнир уже начался — выйти нельзя': 'The tournament has started — you cannot leave', 'Турнир не найден': 'Tournament not found', 'Недостаточно средств: взнос': 'Not enough money: buy-in',
  // ---- повторы ----
  'Повтор партии': 'Game replay', 'Восстанавливаем партию…': 'Rebuilding the game…', 'Пока нет сохранённых партий': 'No saved games yet', 'Повторы хранятся': 'Replays are kept for', 'дней. В повторе видны карты всех игроков.': 'days. A replay shows everyone’s cards.',
  '🤝 ничья': '🤝 draw', '🥇 победа': '🥇 win', '🤡 дурак': '🤡 durak', 'Раздача': 'Deal', 'ходит': 'plays', 'бьёт': 'beats', 'картой': 'with', 'переводит': 'transfers', 'берёт': 'takes', ': бито / пас': ': done / pass', ': откат хода': ': undo', 'не успел': 'ran out of time', 'вышел': 'left',
  'поймал шулера': 'caught the cheater', 'ошибся с обвинением': 'made a false accusation', 'колода': 'deck', 'нет карт': 'no cards', 'стол пуст': 'table is empty', 'Ход': 'Move', '· итог:': '· result:', 'ничья': 'draw', 'дурак —': 'durak —', '· красным — ходы не по правилам': '· red — moves against the rules',
  'Повтор этой партии не сохранился': 'The replay of this game was not saved', 'Смотреть можно только свои партии': 'You can only watch your own games',
  // ---- поддержка ----
  'Новое обращение': 'New request', 'Обращений пока нет': 'No requests yet', 'Написать в чат с ботом': 'Write to the bot', 'Отвечаем обычно в течение нескольких часов. Ответ придёт и сюда, и сообщением от бота.': 'We usually reply within a few hours. The reply arrives here and as a message from the bot.',
  'Тема': 'Topic', 'Платежи': 'Payments', 'Игра': 'Game', 'Аккаунт': 'Account', 'Ошибка': 'Bug', 'Другое': 'Other', 'Коротко о чём вопрос': 'Short summary', 'Опишите подробно: что делали, что случилось, номер стола или платежа': 'Describe in detail: what you did, what happened, the table or payment number',
  'Отправить': 'Send', 'Обращение №': 'Request #', 'ждёт ответа': 'awaiting reply', 'есть ответ': 'answered', 'закрыто': 'closed', '🛡 Поддержка ·': '🛡 Support ·', 'Обращение закрыто. Напишите ниже, чтобы открыть его снова.': 'The request is closed. Write below to reopen it.',
  'Ваше сообщение…': 'Your message…', '📎 файл': '📎 file', 'Опишите вопрос подробнее': 'Please describe the issue in more detail', 'У вас уже 3 открытых обращения — дождитесь ответа': 'You already have 3 open requests — please wait for a reply', 'Обращение не найдено': 'Request not found',
  'Слишком много сообщений — подождите ответа': 'Too many messages — please wait for a reply',
  // ---- тренировка ----
  'Партия с ботами: бесплатно, не влияет на статистику, достижения и топ. Хороший способ освоить переводного или шулерного.': 'A game with bots: free and does not affect statistics, achievements or the top. A good way to learn transfer or cheat mode.', 'Ботов за столом': 'Bots at the table',
  'Бот Вася': 'Bot Vasya', 'Бот Маша': 'Bot Masha', 'Бот Петрович': 'Bot Petrovich',
  // ---- ошибки сервера ----
  'Откройте игру через Telegram': 'Open the game via Telegram', 'Игра временно остановлена': 'The game is temporarily stopped', '⛔ Игра временно остановлена': '⛔ The game is temporarily stopped', 'Аккаунт заблокирован': 'Account blocked', 'Аккаунт заблокирован до': 'Account blocked until',
  'Аккаунт заморожен до проверки. Напишите в поддержку (боту)': 'Account frozen pending review. Contact support', 'Бусты для вашего аккаунта отключены': 'Boosts are disabled for your account', 'Недостаточно средств: ставка': 'Not enough money: stake', 'Недостаточно средств: нужно': 'Not enough money: need',
  'Недостаточно средств: буст стоит': 'Not enough money: the boost costs', 'Неверная ставка': 'Invalid stake', 'Для вашего аккаунта ставка не больше': 'Your account’s stake limit is', 'Платные столы закрыты на технические работы': 'Paid tables are closed for maintenance', 'Платные столы сейчас недоступны': 'Paid tables are unavailable now',
  'Лобби не найдено': 'Lobby not found', 'Лобби заполнено': 'The lobby is full', 'Игра уже идёт': 'The game is already on', 'Игра ещё не началась': 'The game has not started', 'Игра окончена': 'The game is over', 'Начать может только создатель': 'Only the host can start', 'Нужно минимум два игрока': 'At least two players are needed',
  'Сейчас не нужно': 'Not needed now', 'Сейчас нельзя': 'Not now', 'Вы не в этой комнате': 'You are not at this table', 'Нет авторизации': 'Not authorized', 'Неверное сообщение': 'Invalid message', 'Неизвестное действие': 'Unknown action', 'Вы отбиваетесь': 'You are defending',
  'У вас нет карт': 'You have no cards', 'Первым ходит атакующий': 'The attacker moves first', 'Больше подкидывать нельзя': 'You cannot throw in more', 'Нет такой карты': 'No such card', 'Такого достоинства нет на столе': 'This rank is not on the table', 'Сейчас нельзя отбиваться': 'You cannot defend now',
  'Нечего бить': 'Nothing to beat', 'Эта карта не бьёт': 'This card does not beat it', 'Перевод выключен': 'Transfer is off', 'Перевести нельзя': 'You cannot transfer', 'Переводить можно только картой того же достоинства': 'You can only transfer with a card of the same rank', 'У следующего игрока мало карт': 'The next player has too few cards',
  'Сейчас нельзя взять': 'You cannot take now', 'Сейчас нельзя завершить ход': 'You cannot end the turn now', 'Не все карты отбиты': 'Not all cards are beaten', 'Это не шулерный стол': 'This is not a cheat-mode table', 'Вы уже вышли из игры': 'You are already out',
  'В этой раздаче вы уже ошиблись с обвинением': 'You already made a false accusation in this round', 'Такой карты на столе нет': 'No such card on the table', 'Лимит этого буста в партии исчерпан': 'The limit of this boost per game is used up', 'Неизвестный буст': 'Unknown boost', 'Нечего отменять': 'Nothing to undo',
  'Подглядывать можно только на своём ходу': 'You can only peek on your turn', 'В финале партии подглядывать нельзя': 'You cannot peek at the end of the game', 'Некого подглядывать': 'Nobody to peek at', 'Бусты сейчас недоступны': 'Boosts are unavailable now', 'Этот буст сейчас выключен': 'This boost is off now',
  'Суточный лимит трат на бусты': 'Daily boost spending limit', 'Игрока нет за столом': 'The player is not at the table', 'Эта эмоция недоступна': 'This emote is unavailable', 'Неизвестная реакция': 'Unknown reaction', 'Стол на паузе': 'Table paused', 'Ошибка': 'Error', 'Внутренняя ошибка': 'Internal error',
  'Не найдено': 'Not found', 'Нет доступа': 'Access denied', 'Промокоды сейчас недоступны': 'Promo codes are unavailable now', 'Такого промокода нет': 'No such promo code', 'Срок промокода истёк': 'The promo code expired', 'Промокод закончился': 'The promo code ran out', 'Вы уже использовали этот промокод': 'You already used this promo code',
  'Этот способ пополнения сейчас недоступен': 'This deposit method is unavailable now', 'Этот способ вывода сейчас недоступен': 'This withdrawal method is unavailable now', 'Сумма пополнения от': 'Deposit amount from', 'Слишком маленькая сумма': 'Amount too small', 'Платёж не найден': 'Payment not found',
  'Суточный лимит вывода': 'Daily withdrawal limit', 'Бонусы по промокодам выводятся после игры: сыграйте ставками ещё на': 'Promo bonuses can be withdrawn after playing: play stakes for another', 'Сначала сыграйте на сумму пополнений: оборот': 'Play through your deposits first: turnover',
  'Вам запрещено писать в чаты на': 'You are not allowed to chat for', 'Чтобы играть, подпишитесь на наш канал с новостями.': 'To play, subscribe to our news channel.', 'Неизвестный рейтинг': 'Unknown ranking', 'Неизвестный слот': 'Unknown slot', 'Неподходящий предмет': 'Wrong item',
  'Заявка не найдена': 'Request not found', 'Игрок не найден': 'Player not found', 'Недоступно': 'Unavailable', 'Неверный код': 'Wrong code', 'Пополнение не найдено': 'Deposit not found', 'да': 'yes', 'нет': 'no', 'Очистить': 'Clear', 'Удалить': 'Delete',
};

// Составные строки, где важен порядок слов.
const RU_EN_RX = [
  [/^Ход (\d+) из (\d+)/, 'Move $1 of $2'],
  [/^Игроки: (\d+) из (\d+)$/, 'Players: $1 of $2'],
  [/^(.+) берёт — подкидывайте$/, '$1 takes — throw in'],
  [/^Ходит (.+)$/, '$1’s turn'],
  [/^Игрок (.+) вышел и вылетает$/, '$1 left and is out'],
  [/^Игрок (.+) не успел и вылетает$/, '$1 ran out of time and is out'],
  [/^Вы с (.+) теперь друзья$/, 'You and $1 are now friends'],
  [/^🕵️ (.+) поймал шулера: (.+) забирает карты!$/, '🕵️ $1 caught the cheater: $2 takes the cards!'],
  [/^🕵️ (.+) ошибся с обвинением и тянет карту$/, '🕵️ $1 made a false accusation and draws a card'],
  [/^через (\d+) мин$/, 'in $1 min'],
  [/^через (\d+) ч (\d+) мин$/, 'in $1 h $2 min'],
  [/^был\(а\) (\d+) мин назад$/, 'seen $1 min ago'],
  [/^был\(а\) (\d+) ч назад$/, 'seen $1 h ago'],
  [/^был\(а\) (\d+) дн назад$/, 'seen $1 d ago'],
  [/^Забрать (\d+) 🪙$/, 'Collect $1 🪙'],
  [/^День (\d+)$/, 'Day $1'],
  [/^(\d+) место$/, 'place $1'],
  [/^с (.+) · партий (\d+)$/, 'since $1 · games $2'],
  [/^Купить «(.+)» за (.+)\? Сумма спишется с баланса\.$/, 'Buy “$1” for $2? The amount will be debited from your balance.'],
  [/^Купить «(.+)» за (.+)\?$/, 'Buy “$1” for $2?'],
  [/^Недостаточно средств: ставка (.+) \$, на балансе (.+) \$$/, 'Not enough money: stake $1 $, balance $2 $'],
];

let DICT_RX = null;
function trText(raw) {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text || !/[А-Яа-яЁё]/.test(text)) return null;
  const pre = raw.match(/^\s*/)[0];
  const post = raw.match(/\s*$/)[0];
  if (RU_EN[text]) return pre + RU_EN[text] + post;
  const ping = text.match(/^Пинг (\d+) мс/);
  if (ping) return `Ping ${ping[1]} ms — the connection is slow. You may have problems during the game. Play anyway?`;
  for (const [rx, to] of RU_EN_RX) if (rx.test(text)) return pre + text.replace(rx, to) + post;
  if (!DICT_RX) {
    const keys = Object.keys(RU_EN).filter((k) => k.length >= 1 && /[А-Яа-яЁё]/.test(k)).sort((a, b) => b.length - a.length);
    DICT_RX = new RegExp(`(?<![А-Яа-яЁё])(${keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![А-Яа-яЁё])`, 'g');
  }
  const out = text.replace(DICT_RX, (m) => RU_EN[m]);
  return out === text ? null : pre + out + post;
}
const tr = (t) => (LANG === 'en' && typeof t === 'string' ? trText(t)?.trim() || t : t);

// Где не переводим: сообщения и имена игроков, документы, админка, поля ввода.
const SKIP = '.msg span, .msg b, .tmsg p, #docBody, .reflink, .notr, .nm, .who b, .trow b, .friend b, .rvp b, .bm span, .profile h2, #pm h2, .hb p, .hb b, #screen[data-view=admin], .codebox b, .pin, textarea, input, script, style';
function translateNode(root) {
  if (LANG !== 'en' || !root) return;
  if (root.nodeType === 3) {
    const p = root.parentElement;
    if (!p || p.closest(SKIP)) return;
    const t = trText(root.nodeValue);
    if (t !== null && t !== root.nodeValue) root.nodeValue = t;
    return;
  }
  if (root.nodeType !== 1 || root.closest?.(SKIP)) return;
  for (const attr of ['placeholder', 'aria-label', 'title']) {
    const v = root.getAttribute?.(attr);
    if (v) { const t = trText(v); if (t !== null) root.setAttribute(attr, t); }
  }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) {
    if (n.nodeType === 1) {
      if (n.matches?.(SKIP)) continue;
      for (const attr of ['placeholder', 'aria-label', 'title']) {
        const v = n.getAttribute(attr);
        if (v) { const t = trText(v); if (t !== null) n.setAttribute(attr, t); }
      }
    } else translateNode(n);
  }
}

if (LANG === 'en') {
  // даты и время — по-английски
  for (const proto of [Date.prototype]) {
    for (const fn of ['toLocaleString', 'toLocaleDateString', 'toLocaleTimeString']) {
      const orig = proto[fn];
      proto[fn] = function (loc, opts) { return orig.call(this, loc === 'ru-RU' ? 'en-GB' : loc, opts); };
    }
  }
  // системные окна
  const wrap = (obj, fn) => { const orig = obj?.[fn]; if (typeof orig === 'function') obj[fn] = (t, ...rest) => orig.call(obj, tr(t), ...rest); };
  wrap(window, 'alert');
  wrap(window, 'confirm');
  wrap(window, 'prompt');
  const twa = window.Telegram?.WebApp;
  if (twa) {
    wrap(twa, 'showConfirm');
    wrap(twa, 'showAlert');
    const pop = twa.showPopup;
    if (pop) twa.showPopup = (p, cb) => pop.call(twa, { ...p, title: tr(p.title), message: tr(p.message), buttons: (p.buttons || []).map((b) => ({ ...b, text: tr(b.text) })) }, cb);
  }
  const start = () => {
    translateNode(document.body);
    new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'characterData') translateNode(m.target);
        else m.addedNodes.forEach((n) => translateNode(n));
      }
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  };
  if (document.body) start();
  else document.addEventListener('DOMContentLoaded', start);
}
