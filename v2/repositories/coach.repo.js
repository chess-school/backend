// Слой хранения профилей тренеров (v2 Coach, таблица coaches) — PostgreSQL через Prisma.
//
// Джойн Coach→User делается на уровне ПРИЛОЖЕНИЯ через userRepo (не populate('user')).
//
// Репозиторий отдаёт данные в форме прежнего Mongo-дока Coach:
//   { _id, club, user, headline, bio, specializations, fideProfile, isVerified, showOnSite,
//     platformRating:{average,count}, payoutInfo, createdAt, updatedAt }
// Методы с суффиксом WithUser возвращают coach.user = публичная карточка пользователя.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');
const userRepo = require('./user.repo');

// PG-строка -> форма дока Coach.
const pgRowToDoc = (r) => r && {
  _id: r.id,
  club: r.clubId ?? undefined,
  user: r.userId,
  headline: r.headline ?? undefined,
  bio: r.bio ?? undefined,
  specializations: r.specializations ?? undefined,
  fideProfile: r.fideProfile ?? undefined,
  isVerified: r.isVerified,
  showOnSite: r.showOnSite,
  platformRating: { average: r.platformRatingAverage, count: r.platformRatingCount },
  payoutInfo: r.payoutInfo ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
};

// Поля публичной карточки пользователя (как в catalog/getMe/club).
const USER_CARD = (u) => u && {
  _id: u._id, uuid: u.uuid, firstName: u.firstName, lastName: u.lastName, avatarUrl: u.avatarUrl,
};

// Прикладной джойн: подставить coach.user = карточка пользователя (батч через userRepo).
async function attachUsers(coaches) {
  const list = coaches.filter(Boolean);
  if (!list.length) return coaches;
  const ids = [...new Set(list.map((c) => String(c.user)).filter(Boolean))];
  const users = await userRepo.findByIdList(ids);
  const byId = new Map(users.map((u) => [String(u._id), USER_CARD(u)]));
  for (const c of list) c.user = byId.get(String(c.user)) || null;
  return coaches;
}

// --- Поля для PG-записи (undefined-поля не трогаем) ---
const COACH_SETTABLE = ['headline', 'bio', 'specializations', 'fideProfile', 'isVerified', 'showOnSite', 'platformRating', 'payoutInfo', 'club'];
const pgSetData = (set) => {
  const d = {};
  for (const k of Object.keys(set || {})) {
    if (!COACH_SETTABLE.includes(k)) continue;
    if (k === 'platformRating') {
      if (set.platformRating.average !== undefined) d.platformRatingAverage = set.platformRating.average;
      if (set.platformRating.count !== undefined) d.platformRatingCount = set.platformRating.count;
    } else if (k === 'club') {
      d.clubId = set.club ?? null;
    } else {
      d[k] = set[k];
    }
  }
  return d;
};

const catalogWhere = ({ isVerified, clubId, userIds } = {}) => ({
  ...(isVerified !== undefined ? { isVerified } : {}),
  ...(clubId ? { clubId: String(clubId) } : {}),
  ...(userIds ? { userId: { in: userIds.map(String) } } : {}),
});

// =====================================================================

async function findByUser(userId) {
  return pgRowToDoc(await prisma().coach.findUnique({ where: { userId: String(userId) } })) || null;
}

async function findById(id) {
  return pgRowToDoc(await prisma().coach.findUnique({ where: { id: String(id) } })) || null;
}

async function existsById(id) {
  return !!(await prisma().coach.findUnique({ where: { id: String(id) }, select: { id: true } }));
}

// [{ _id, user }] по массиву id (chat.service).
async function findByIds(ids) {
  const list = (ids || []).map(String);
  const rows = await prisma().coach.findMany({ where: { id: { in: list } }, select: { id: true, userId: true } });
  return rows.map((r) => ({ _id: r.id, user: r.userId }));
}

// Прикладной джойн: подставить doc[field] (ссылка на Coach) = coach-док с user-карточкой.
// Батч через findByIds+attachUsers.
async function attachCoachField(docs, field = 'coach') {
  const list = (Array.isArray(docs) ? docs : [docs]).filter(Boolean);
  if (!list.length) return docs;
  const ids = [...new Set(list.map((d) => d[field]).filter(Boolean).map(String))];
  const coaches = await findByIds(ids);
  await attachUsers(coaches);
  const byId = new Map(coaches.map((c) => [String(c._id), c]));
  for (const d of list) d[field] = d[field] ? (byId.get(String(d[field])) || null) : null;
  return docs;
}

// Полные coach-доки по списку id (напр. авторы курса). Батч.
async function findManyByIds(ids) {
  const list = [...new Set((ids || []).map(String))];
  if (!list.length) return [];
  const rows = await prisma().coach.findMany({ where: { id: { in: list } } });
  return rows.map(pgRowToDoc);
}

// Профиль тренера с подставленным user (getMyCoachProfile).
async function findByUserWithUser(userId) {
  const coach = await findByUser(userId);
  if (!coach) return null;
  await attachUsers([coach]);
  return coach;
}

// Upsert по user: обновить поля set; при создании — { user, club? }. Возвращает coach-док.
async function upsertByUser(userId, { set = {}, club } = {}) {
  const data = pgSetData(set);
  const row = await prisma().coach.upsert({
    where: { userId: String(userId) },
    update: data,
    create: {
      id: newId(),
      userId: String(userId),
      ...(club !== undefined ? { clubId: club } : {}),
      ...data,
    },
  });
  return pgRowToDoc(row);
}

// Пометить верифицированным (БЕЗ upsert). -> coach-док | null, если профиля нет.
async function setVerifiedByUser(userId) {
  try {
    return pgRowToDoc(await prisma().coach.update({ where: { userId: String(userId) }, data: { isVerified: true } }));
  } catch (e) {
    if (e.code === 'P2025') return null;
    throw e;
  }
}

// Каталог тренеров: фильтр { isVerified?, clubId?, userIds? }, сортировка по
// platformRating.average desc, с подставленным user, БЕЗ payoutInfo. Пагинация.
async function findCatalog(filter = {}, { skip = 0, limit = 10 } = {}) {
  const rows = await prisma().coach.findMany({
    where: catalogWhere(filter), orderBy: { platformRatingAverage: 'desc' }, skip, take: limit,
  });
  const coaches = rows.map(pgRowToDoc);
  for (const c of coaches) delete c.payoutInfo;
  await attachUsers(coaches);
  return coaches;
}

async function countCatalog(filter = {}) {
  return prisma().coach.count({ where: catalogWhere(filter) });
}

// Тренеры клуба с подставленным user (club.controller, публичная витрина).
// Только видимые на сайте (showOnSite !== false).
async function findByClubWithUser(clubId, limit = 12) {
  const rows = await prisma().coach.findMany({ where: { clubId: String(clubId), showOnSite: { not: false } }, take: limit });
  const coaches = rows.map(pgRowToDoc);
  await attachUsers(coaches);
  return coaches;
}

module.exports = {
  findByUser, findById, existsById, findByIds, findByUserWithUser,
  upsertByUser, setVerifiedByUser,
  findCatalog, countCatalog, findByClubWithUser, attachUsers, attachCoachField, findManyByIds,
  _pgRowToDoc: pgRowToDoc,
};
