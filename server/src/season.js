// Сезоны и лиги — ЗАГОТОВКА, по умолчанию выключена (features.seasons = false в настройках).
// Когда понадобится: включить флаг в админке → рейтинг начнёт считаться после каждой партии;
// останется вывести экраны (операции seasonTop / seasonMe уже есть, маршруты в index.js закомментированы).
//
// Рейтинг — Эло: у новичка 1000, за победу над сильным даёт больше, за поражение от слабого отнимает больше.
// Лиги — по рейтингу. Сезон длится SEASON.days дней; новый сезон сжимает рейтинги к 1000 (мягкий сброс).

export const SEASON = {
  days: 30,
  start: 1000,
  k: 32, // насколько сильно меняется рейтинг за партию
  softReset: 0.5, // в новом сезоне: 1000 + (рейтинг − 1000) × 0.5
  leagues: [
    { id: 'bronze', title: 'Бронзовая лига', from: 0 },
    { id: 'silver', title: 'Серебряная лига', from: 1100 },
    { id: 'gold', title: 'Золотая лига', from: 1250 },
    { id: 'platinum', title: 'Платиновая лига', from: 1400 },
    { id: 'diamond', title: 'Алмазная лига', from: 1600 },
  ],
};

export const SEASON_SCHEMA = [
  `CREATE TABLE IF NOT EXISTS ratings (user INTEGER NOT NULL, season TEXT NOT NULL, rating INTEGER NOT NULL, games INTEGER NOT NULL DEFAULT 0, peak INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (user, season))`,
  `CREATE INDEX IF NOT EXISTS ratings_top ON ratings (season, rating)`,
];

export const leagueOf = (rating) => [...SEASON.leagues].reverse().find((l) => rating >= l.from) || SEASON.leagues[0];
export const seasonId = (ts = Date.now()) => `S${Math.floor(ts / (SEASON.days * 86_400_000))}`;

// Изменения рейтинга по итогам партии. order — от победителя к дураку; ничья — всем по половине очка.
export function eloDeltas(ratings, draw = false, k = SEASON.k) {
  const n = ratings.length;
  return ratings.map((r, i) => {
    const others = ratings.filter((_, j) => j !== i);
    const avg = others.reduce((a, b) => a + b, 0) / others.length;
    const expected = 1 / (1 + 10 ** ((avg - r) / 400));
    const score = draw ? 0.5 : n === 1 ? 1 : 1 - i / (n - 1);
    return Math.round(k * (score - expected));
  });
}

export const season = {
  seasonInit() {
    for (const q of SEASON_SCHEMA) this.ctx.storage.sql.exec(q);
  },

  ratingOf(user, sid = seasonId()) {
    const row = this.one('SELECT rating FROM ratings WHERE user = ? AND season = ?', user, sid);
    if (row) return row.rating;
    // первый раз в сезоне: мягкий сброс от прошлого рейтинга
    const last = this.one('SELECT rating FROM ratings WHERE user = ? ORDER BY season DESC LIMIT 1', user);
    return last ? Math.round(SEASON.start + (last.rating - SEASON.start) * SEASON.softReset) : SEASON.start;
  },

  // Вызывается после каждой партии (внутри транзакции итога), но работает только при включённом флаге.
  seasonAfterGame({ order, draw, opts = {} }) {
    if (!this.cfg().features.seasons || opts.cup || order.length < 2) return;
    const sid = seasonId();
    const before = order.map((id) => this.ratingOf(id, sid));
    const deltas = eloDeltas(before, draw);
    order.forEach((id, i) => {
      const r = before[i] + deltas[i];
      this.run(`INSERT INTO ratings (user, season, rating, games, peak) VALUES (?, ?, ?, 1, ?)
        ON CONFLICT(user, season) DO UPDATE SET rating = excluded.rating, games = games + 1, peak = MAX(peak, excluded.rating)`, id, sid, r, r);
    });
  },

  seasonTop({ limit = 50 } = {}) {
    const sid = seasonId();
    return {
      season: sid,
      rows: this.all('SELECT r.rating, r.games, u.name, u.photo FROM ratings r JOIN users u ON u.id = r.user WHERE r.season = ? AND u.staff = 0 AND u.banned = 0 ORDER BY r.rating DESC LIMIT ?', sid, Math.min(limit, 100))
        .map((r, i) => ({ rank: i + 1, ...r, league: leagueOf(r.rating).id })),
    };
  },

  seasonMe(user) {
    const r = this.ratingOf(user.id);
    return { season: seasonId(), rating: r, league: leagueOf(r), leagues: SEASON.leagues };
  },
};
