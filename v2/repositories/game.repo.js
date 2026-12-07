// Слой хранения архива партий (v2 Game, таблица games ~16900) — PostgreSQL через Prisma.
// Справочный поиск по имени игрока и по тексту ходов (an).
const prisma = require('../lib/prisma');

const pgRowToDoc = (r) => r && { _id: r.id, white: r.white, black: r.black, result: r.result, eco: r.eco, an: r.an };
const toShort = (r) => ({ _id: r.id, white: r.white, black: r.black, result: r.result, an: r.an });
const SHORT_SELECT = { id: true, white: true, black: true, result: true, an: true };

// Вызывающие передают RegExp из экранированной строки (escapeRegex). Для Prisma `contains`
// нужна исходная подстрока: снимаем экранирование (`1\. e4` → `1. e4`).
const needle = (regex) => (regex instanceof RegExp ? regex.source : String(regex)).replace(/\\(.)/g, '$1');

// Поиск партий по игроку (регистронезависимая подстрока по white/black) — лимит 100, свежие сверху.
async function findByPlayer(regex, limit = 100) {
  const q = needle(regex);
  const rows = await prisma().game.findMany({
    where: { OR: [{ white: { contains: q, mode: 'insensitive' } }, { black: { contains: q, mode: 'insensitive' } }] },
    take: limit, orderBy: { id: 'desc' },
  });
  return rows.map(pgRowToDoc);
}

// Поиск по тексту ходов (регистронезависимая подстрока an), поля white/black/result/an.
async function findByMoves(regex, limit = 100) {
  const rows = await prisma().game.findMany({ where: { an: { contains: needle(regex), mode: 'insensitive' } }, take: limit, select: SHORT_SELECT });
  return rows.map(toShort);
}

/** Выборка партий без фильтра — для стартовой позиции (корень всех партий). */
async function sample(limit = 30) {
  const rows = await prisma().game.findMany({ take: limit, orderBy: { id: 'desc' }, select: SHORT_SELECT });
  return rows.map(toShort);
}

module.exports = { findByPlayer, findByMoves, sample, _pgRowToDoc: pgRowToDoc };
