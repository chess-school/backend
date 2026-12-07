// Слой хранения игровых профилей (Prisma-модель PlayerV2, таблица playerv2s) в PostgreSQL.
// Рейтинги быстрых партий (отдельно от User.ratings Glicko-2). Создаётся при регистрации.
// Форма наружу: { _id, user, ratings:{bullet,blitz,rapid,classic}, stats:{totalWins} }.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const DEFAULT_RATINGS = () => ({
  bullet: { rating: 1200, gamesPlayed: 0 }, blitz: { rating: 1200, gamesPlayed: 0 },
  rapid: { rating: 1200, gamesPlayed: 0 }, classic: { rating: 1200, gamesPlayed: 0 },
});

const pgRowToDoc = (r) => r && {
  _id: r.id, user: r.userId, ratings: r.ratings ?? DEFAULT_RATINGS(),
  stats: { totalWins: r.statsTotalWins }, createdAt: r.createdAt, updatedAt: r.updatedAt,
};

async function findByUser(userId) {
  return pgRowToDoc(await prisma().playerV2.findUnique({ where: { userId: String(userId) } })) || null;
}

// Создать профиль игрока при регистрации (идемпотентно по userId).
async function createForUser(userId) {
  const row = await prisma().playerV2.upsert({
    where: { userId: String(userId) },
    update: {},
    create: { id: newId(), userId: String(userId), ratings: DEFAULT_RATINGS(), statsTotalWins: 0 },
  });
  return pgRowToDoc(row);
}

module.exports = { findByUser, createForUser, _pgRowToDoc: pgRowToDoc };
