// Деревья вариантов и поиск партий (PostgreSQL).
//   • opening_stats — заранее посчитанная статистика ходов по (fen, db, bucket), см. scripts/build-opening-tree.js;
//   • games.sans    — строка ходов «e4 c5 Nf3 » для поиска партий позиции и дерева игрока по префиксу.
const prisma = require('../lib/prisma');

const START_BOARD = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR';

// Префикс для LIKE: % и _ экранируем (в SAN их нет, но вход — от клиента).
const likePrefix = (sansKey) => `${sansKey.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Средний рейтинг пары в SQL: известен один — берём его.
const AVG_ELO = 'COALESCE(("whiteElo" + "blackElo") / 2, "whiteElo", "blackElo", 0)';

const sumMoves = (rows) => {
  const by = new Map();
  let total = 0;
  for (const r of rows) {
    total += r.t;
    for (const mv of r.m || []) {
      const cur = by.get(mv.s) || { san: mv.s, games: 0, wins: 0, draws: 0, losses: 0 };
      cur.games += mv.g; cur.wins += mv.w; cur.draws += mv.d; cur.losses += mv.l;
      by.set(mv.s, cur);
    }
  }
  return { total_games: total, moves: [...by.values()].sort((a, b) => b.games - a.games) };
};

/** Дерево базы db в позиции boardFen, рейтинг пары от minElo до maxElo включительно. */
async function bookStats(boardFen, db, minElo, maxElo) {
  const rows = await prisma().$queryRaw`
    SELECT t, m FROM opening_stats
    WHERE fen = ${boardFen} AND db = ${db} AND bucket >= ${Math.floor(minElo / 100) * 100} AND bucket <= ${maxElo}`;
  return sumMoves(rows);
}

/** Какие корзины рейтинга есть в базе: по стартовой позиции (она есть в каждой корзине). */
async function ratingRange(db) {
  const rows = await prisma().$queryRaw`
    SELECT min(bucket)::int AS lo, max(bucket)::int AS hi, sum(t)::int AS games
    FROM opening_stats WHERE fen = ${START_BOARD} AND db = ${db} AND bucket > 0`;
  const r = rows[0] || {};
  return { min: r.lo ?? null, max: r.hi == null ? null : r.hi + 99, games: r.games ?? 0 };
}

/** Игроки, чьё имя начинается с q (без учёта регистра): имя + число партий. */
async function searchPlayers(q, limit = 15) {
  const p = likePrefix(q.toLowerCase());
  return prisma().$queryRaw`
    SELECT name, count(*)::int AS games FROM (
      (SELECT white AS name FROM games WHERE lower(white) LIKE ${p} LIMIT 20000)
      UNION ALL
      (SELECT black AS name FROM games WHERE lower(black) LIKE ${p} LIMIT 20000)
    ) x GROUP BY name ORDER BY games DESC LIMIT ${limit}`;
}

/**
 * Дерево игрока: следующий ход после линии sansKey во всех его партиях выбранным цветом.
 * Ходы считаются с точки зрения результата для белых (wins = 1-0), как и в общем дереве.
 */
async function playerTree(name, color, sansKey, source) {
  const p = likePrefix(sansKey);
  const off = sansKey.length + 1;
  const byColor = color === 'black'
    ? prisma().$queryRaw`
      SELECT split_part(substr(sans, ${off}), ' ', 1) AS s, count(*)::int AS g,
             count(*) FILTER (WHERE result = '1-0')::int AS w, count(*) FILTER (WHERE result = '1/2-1/2')::int AS d,
             count(*) FILTER (WHERE result = '0-1')::int AS l
      FROM games WHERE lower(black) = lower(${name}) AND sans LIKE ${p}
        AND (${source}::text IS NULL OR source = ${source}::text)
      GROUP BY 1`
    : prisma().$queryRaw`
      SELECT split_part(substr(sans, ${off}), ' ', 1) AS s, count(*)::int AS g,
             count(*) FILTER (WHERE result = '1-0')::int AS w, count(*) FILTER (WHERE result = '1/2-1/2')::int AS d,
             count(*) FILTER (WHERE result = '0-1')::int AS l
      FROM games WHERE lower(white) = lower(${name}) AND sans LIKE ${p}
        AND (${source}::text IS NULL OR source = ${source}::text)
      GROUP BY 1`;
  const rows = (await byColor).filter((r) => r.s);
  const total = rows.reduce((a, r) => a + r.g, 0);
  return {
    total_games: total,
    moves: rows.map((r) => ({ san: r.s, games: r.g, wins: r.w, draws: r.d, losses: r.l })).sort((a, b) => b.games - a.games),
  };
}

const GAME_COLS = 'id, white, black, result, an, source, "whiteElo", "blackElo", date, event';
const toGame = (r) => ({
  _id: r.id, white: r.white, black: r.black, result: r.result, an: r.an,
  source: r.source, whiteElo: r.whiteElo ?? undefined, blackElo: r.blackElo ?? undefined,
  date: r.date ?? undefined, event: r.event ?? undefined,
});

/**
 * Партии, прошедшие через линию sansKey: база db, рейтинг пары в диапазоне (для игрока — его партии).
 * Берём до 400 кандидатов по индексу и отдаём limit самых сильных (по среднему рейтингу).
 */
async function gamesByLine({ sansKey, db, minElo, maxElo, player, color, limit = 30 }) {
  const p = likePrefix(sansKey);
  let rows;
  if (player) {
    const col = color === 'black' ? 'black' : 'white';
    rows = await prisma().$queryRawUnsafe(
      `SELECT ${GAME_COLS} FROM games WHERE lower(${col}) = lower($1) AND sans LIKE $2 LIMIT 400`, player, p);
  } else {
    rows = await prisma().$queryRawUnsafe(
      `SELECT ${GAME_COLS} FROM games WHERE source = $1 AND sans LIKE $2
         AND ${AVG_ELO} BETWEEN $3 AND $4 LIMIT 400`, db, p, minElo, maxElo);
  }
  const avg = (r) => ((r.whiteElo || r.blackElo || 0) + (r.blackElo || r.whiteElo || 0)) / 2;
  return rows.sort((a, b) => avg(b) - avg(a)).slice(0, limit).map(toGame);
}

module.exports = { bookStats, ratingRange, searchPlayers, playerTree, gamesByLine, START_BOARD, _sumMoves: sumMoves };
