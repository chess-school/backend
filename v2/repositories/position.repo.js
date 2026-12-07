// Слой хранения дебютной статистики позиций (Position, таблица positions, ~994k) в PostgreSQL.
// id = FEN (без счётчиков ходов — как кладёт chessDB.controller). m = ходы со статистикой (Json).

const prisma = require('../lib/prisma');

const pgRowToDoc = (r) => r && ({ _id: r.id, t: r.t ?? undefined, m: r.m ?? [] });

/** Позиция по FEN (или null). */
async function findByFen(fen) {
  return pgRowToDoc(await prisma().position.findUnique({ where: { id: String(fen) } })) || null;
}

module.exports = { findByFen, _pgRowToDoc: pgRowToDoc };
