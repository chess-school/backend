// Слой хранения онлайн-партий (LiveGame) в PostgreSQL (домен Play/Realtime).
// ГОРЯЧИЙ путь (сокеты/часы/рейтинги). Вложенное (timeControl/clock/ratingChanges/ratings)
// уплощено в колонки; наружу восстанавливается историческая форма документа.
// Джойн игроков (white/black/createdBy → user) делается в сервисах app-level через userRepo.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

// Стартовая позиция (раньше — LiveGame.START_FEN в Mongoose-модели).
const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const s = (v) => (v == null ? null : String(v));

// PG-строка → форма Mongo-дока LiveGame (вложенные timeControl/clock/ratingChanges/ratings).
const pgRowToDoc = (r) => r && {
  _id: r.id,
  whitePlayer: r.whitePlayerId, blackPlayer: r.blackPlayerId, createdBy: r.createdById,
  creatorColor: r.creatorColor, source: r.source, isPrivate: r.isPrivate, isRated: r.isRated,
  timeControl: { type: r.timeControlKind, initialSeconds: r.timeControlInitialSeconds, incrementSeconds: r.timeControlIncrementSeconds, custom: r.timeControlCustom },
  fen: r.fen, moves: r.moves || [], sanMoves: r.sanMoves || [], pgn: r.pgn,
  status: r.status, winner: r.winner, endReason: r.endReason,
  clock: { whiteMs: r.clockWhiteMs, blackMs: r.clockBlackMs, turnStartedAt: r.clockTurnStartedAt },
  drawOfferBy: r.drawOfferBy,
  ratingChanges: { white: r.ratingChangesWhite, black: r.ratingChangesBlack },
  ratings: { white: r.ratingsWhite || undefined, black: r.ratingsBlack || undefined },
  ratingRange: r.ratingRange, rematchOf: r.rematchOfId,
  startedAt: r.startedAt, finishedAt: r.finishedAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
};

// Вложенный объект из create-данных → колонки PG.
const createData = (d) => {
  const tc = d.timeControl || {};
  const ck = d.clock || {};
  return {
    id: d._id ? s(d._id) : newId(),
    whitePlayerId: s(d.whitePlayer), blackPlayerId: s(d.blackPlayer), createdById: s(d.createdBy),
    creatorColor: d.creatorColor || 'random', source: d.source || 'challenge',
    isPrivate: d.isPrivate !== undefined ? !!d.isPrivate : true,
    isRated: d.isRated !== undefined ? !!d.isRated : true,
    timeControlKind: tc.type, timeControlInitialSeconds: tc.initialSeconds, timeControlIncrementSeconds: tc.incrementSeconds,
    timeControlCustom: !!tc.custom,
    fen: d.fen || START_FEN,
    moves: d.moves || [], sanMoves: d.sanMoves || [], pgn: d.pgn || '',
    status: d.status || 'created', winner: d.winner ?? null, endReason: d.endReason ?? null,
    clockWhiteMs: ck.whiteMs ?? null, clockBlackMs: ck.blackMs ?? null, clockTurnStartedAt: ck.turnStartedAt ?? null,
    drawOfferBy: d.drawOfferBy ?? null,
    ratingRange: d.ratingRange ?? null, rematchOfId: s(d.rematchOf),
    startedAt: d.startedAt ?? null, finishedAt: d.finishedAt ?? null,
  };
};

// $set (с вложенными timeControl/clock/ratingChanges/ratings) → плоский объект колонок PG.
const flattenSet = (set) => {
  const d = {};
  const map = { whitePlayer: 'whitePlayerId', blackPlayer: 'blackPlayerId', createdBy: 'createdById', rematchOf: 'rematchOfId' };
  for (const [k, v] of Object.entries(set || {})) {
    if (k === 'timeControl') { if (v) { d.timeControlKind = v.type; d.timeControlInitialSeconds = v.initialSeconds; d.timeControlIncrementSeconds = v.incrementSeconds; d.timeControlCustom = !!v.custom; } }
    else if (k === 'clock') { d.clockWhiteMs = v?.whiteMs ?? null; d.clockBlackMs = v?.blackMs ?? null; d.clockTurnStartedAt = v?.turnStartedAt ?? null; }
    else if (k === 'ratingChanges') { d.ratingChangesWhite = v?.white ?? null; d.ratingChangesBlack = v?.black ?? null; }
    else if (k === 'ratings') { d.ratingsWhite = v?.white ?? null; d.ratingsBlack = v?.black ?? null; }
    else if (map[k]) d[map[k]] = s(v);
    else d[k] = v;
  }
  return d;
};

const since = (ms) => new Date(Date.now() - ms);

async function countOpenChallenges(userId, ttlMs) {
  return prisma().liveGame.count({ where: { createdById: s(userId), status: 'created', isPrivate: false, createdAt: { gt: since(ttlMs) } } });
}

async function create(data) {
  return pgRowToDoc(await prisma().liveGame.create({ data: createData(data) }));
}

async function findById(id) {
  return pgRowToDoc(await prisma().liveGame.findUnique({ where: { id: s(id) } }));
}

async function exists(id) {
  return !!(await prisma().liveGame.findUnique({ where: { id: s(id) }, select: { id: true } }));
}

async function findOpenChallenges(ttlMs, limit = 100) {
  const rows = await prisma().liveGame.findMany({ where: { status: 'created', isPrivate: false, createdAt: { gt: since(ttlMs) } }, orderBy: { createdAt: 'desc' }, take: limit });
  return rows.map(pgRowToDoc);
}

// Условный старт: только из status 'created' ($set {...set,status:'active',startedAt}) → doc|null.
async function startActive(id, set) {
  const r = await prisma().liveGame.updateMany({ where: { id: s(id), status: 'created' }, data: { ...flattenSet(set), status: 'active', startedAt: new Date() } });
  if (!r.count) return null;
  return pgRowToDoc(await prisma().liveGame.findUnique({ where: { id: s(id) } }));
}

// Отозвать свой created-вызов → true, если нашёлся.
async function cancelOwnChallenge(id, userId) {
  const r = await prisma().liveGame.updateMany({ where: { id: s(id), createdById: s(userId), status: 'created' }, data: { status: 'aborted', endReason: 'aborted', finishedAt: new Date() } });
  return r.count > 0;
}

async function findRematchOffer(oldId, createdBy) {
  return pgRowToDoc(await prisma().liveGame.findFirst({ where: { rematchOfId: s(oldId), status: 'created', createdById: s(createdBy) } }));
}

async function findActiveForUser(userId) {
  const rows = await prisma().liveGame.findMany({ where: { status: 'active', OR: [{ whitePlayerId: s(userId) }, { blackPlayerId: s(userId) }] }, select: { id: true, timeControlKind: true, timeControlInitialSeconds: true, timeControlIncrementSeconds: true, timeControlCustom: true } });
  return rows.map((r) => ({ _id: r.id, timeControl: { type: r.timeControlKind, initialSeconds: r.timeControlInitialSeconds, incrementSeconds: r.timeControlIncrementSeconds, custom: r.timeControlCustom } }));
}

async function findCreatedForUser(userId, ttlMs, limit = 10) {
  const rows = await prisma().liveGame.findMany({ where: { status: 'created', createdById: s(userId), createdAt: { gt: since(ttlMs) } }, orderBy: { createdAt: 'desc' }, take: limit });
  return rows.map(pgRowToDoc);
}

async function findHistoryForUser(userId, limit = 20) {
  const rows = await prisma().liveGame.findMany({ where: { status: { in: ['finished', 'aborted'] }, OR: [{ whitePlayerId: s(userId) }, { blackPlayerId: s(userId) }] }, orderBy: { finishedAt: 'desc' }, take: limit });
  return rows.map(pgRowToDoc);
}

// Условный апдейт активной партии ($set) → { matchedCount } (gameManager finish/snapshot/side-effects).
async function updateActive(id, set) {
  const r = await prisma().liveGame.updateMany({ where: { id: s(id), status: 'active' }, data: flattenSet(set) });
  return { matchedCount: r.count };
}

// push moves/sanMoves + set — с оптимистичным guard «длина moves == plyBefore» → { matchedCount }.
async function pushMove(id, plyBefore, uci, san, set) {
  const f = flattenSet(set);
  // array_length(NULL для пустого)=NULL → coalesce к 0. Пишем атомарно одним UPDATE с guard по длине.
  const rows = await prisma().$executeRaw`
    UPDATE "livegames"
    SET "moves" = array_append("moves", ${uci}), "sanMoves" = array_append("sanMoves", ${san}),
        "fen" = ${f.fen}, "clockWhiteMs" = ${f.clockWhiteMs}, "clockBlackMs" = ${f.clockBlackMs},
        "clockTurnStartedAt" = ${f.clockTurnStartedAt}, "drawOfferBy" = ${f.drawOfferBy ?? null}, "updatedAt" = now()
    WHERE "id" = ${s(id)} AND "status" = 'active' AND COALESCE(array_length("moves", 1), 0) = ${plyBefore}`;
  return { matchedCount: rows };
}

module.exports = {
  countOpenChallenges, create, findById, exists, findOpenChallenges, startActive, cancelOwnChallenge,
  findRematchOffer, findActiveForUser, findCreatedForUser, findHistoryForUser, updateActive, pushMove,
  _pgRowToDoc: pgRowToDoc,
};
