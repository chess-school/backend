// Слой хранения курсов (v2 Course) — PostgreSQL через Prisma.
// Вложенные modules — Json; authors/allowedUsers/allowedGroups — массивы id (app-join);
// price.{amount,currency} — колонки. Фильтр доступа (Module 1) строится по СЕМАНТИЧЕСКОМУ дескриптору
// access={isAdmin,userId,coachId,groupIds}. Наружу — форма прежнего Mongo-дока.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const pgRowToDoc = (r) => r && ({
  _id: r.id,
  club: r.clubId ?? undefined,
  title: r.title,
  description: r.description,
  thumbnailUrl: r.thumbnailUrl ?? undefined,
  authors: r.authorIds || [],
  isSchoolCourse: r.isSchoolCourse,
  modules: r.modules ?? [],
  price: { amount: r.priceAmount, currency: r.priceCurrency },
  status: r.status,
  visibility: r.visibility,
  allowedUsers: r.allowedUserIds || [],
  allowedGroups: r.allowedGroupIds || [],
  isArchived: r.isArchived,
  level: r.level ?? undefined,
  tags: r.tags || [],
  language: r.language,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

// where доступа. visibility в pg NOT NULL (легаси-ветки «без visibility» нет).
const pgAccess = (access) => {
  if (access.isAdmin) return {};
  const OR = [{ visibility: 'public', isArchived: false }];
  if (access.coachId) OR.push({ authorIds: { has: String(access.coachId) } });
  if (access.userId) OR.push({ allowedUserIds: { has: String(access.userId) }, visibility: { not: 'draft' }, isArchived: false });
  if (access.groupIds && access.groupIds.length) {
    OR.push({ allowedGroupIds: { hasSome: access.groupIds.map(String) }, visibility: { not: 'draft' }, isArchived: false });
  }
  return { OR };
};

// Доп. фильтры каталога.
const pgExtra = ({ club, level, tag, language, courseId }) => {
  const q = {};
  if (club) q.clubId = String(club);
  if (level) q.level = level;
  if (tag) q.tags = { has: tag };
  if (language) q.language = language;
  if (courseId) q.id = String(courseId);
  return q;
};

// --- Записи -----------------------------------------------------------------------------------

async function create(data) {
  const row = await prisma().course.create({ data: {
    id: newId(),
    clubId: data.club != null ? String(data.club) : null,
    title: data.title,
    description: data.description,
    thumbnailUrl: data.thumbnailUrl ?? null,
    authorIds: (data.authors || []).map(String),
    isSchoolCourse: !!data.isSchoolCourse,
    modules: data.modules ?? undefined,
    priceAmount: data.price?.amount ?? 0,
    priceCurrency: data.price?.currency ?? 'USD',
    status: data.status || 'draft',
    visibility: data.visibility || 'draft',
    allowedUserIds: (data.allowedUsers || []).map(String),
    allowedGroupIds: (data.allowedGroups || []).map(String),
    isArchived: !!data.isArchived,
    level: data.level ?? null,
    tags: data.tags || [],
    language: data.language || 'en',
  } });
  return pgRowToDoc(row);
}

async function findById(id) {
  return pgRowToDoc(await prisma().course.findUnique({ where: { id: String(id) } })) || null;
}

// Маппинг set-полей обновления → pg-колонки.
const pgSetData = (set) => {
  const d = {};
  if (set.title !== undefined) d.title = set.title;
  if (set.description !== undefined) d.description = set.description;
  if (set.thumbnailUrl !== undefined) d.thumbnailUrl = set.thumbnailUrl;
  if (set.modules !== undefined) d.modules = set.modules;
  if (set.price !== undefined) { d.priceAmount = set.price.amount; d.priceCurrency = set.price.currency; }
  if (set.level !== undefined) d.level = set.level;
  if (set.tags !== undefined) d.tags = set.tags;
  if (set.language !== undefined) d.language = set.language;
  if (set.isSchoolCourse !== undefined) d.isSchoolCourse = set.isSchoolCourse;
  if (set.visibility !== undefined) d.visibility = set.visibility;
  if (set.allowedUsers !== undefined) d.allowedUserIds = (set.allowedUsers || []).map(String);
  if (set.allowedGroups !== undefined) d.allowedGroupIds = (set.allowedGroups || []).map(String);
  if (set.isArchived !== undefined) d.isArchived = set.isArchived;
  if (set.status !== undefined) d.status = set.status;
  return d;
};

// Третий аргумент ({ runValidators }) сохранён для совместимости сигнатуры; в pg не используется.
// eslint-disable-next-line no-unused-vars
async function updateById(id, set, { runValidators = true } = {}) {
  const row = await prisma().course.update({ where: { id: String(id) }, data: pgSetData(set) });
  return pgRowToDoc(row);
}

/** Сменить статус курса, только если coachId — его автор. Возвращает док или null. */
async function updateStatusByAuthor(courseId, coachId, status) {
  const row = await prisma().course.findFirst({ where: { id: String(courseId), authorIds: { has: String(coachId) } } });
  if (!row) return null;
  return pgRowToDoc(await prisma().course.update({ where: { id: String(courseId) }, data: { status } }));
}

// --- Чтения -----------------------------------------------------------------------------------

/** Курсы автора (кабинет тренера), свежие сверху; опц. изоляция по клубу. */
async function findByAuthor(coachId, { club } = {}) {
  const where = { authorIds: { has: String(coachId) } };
  if (club) where.clubId = String(club);
  const rows = await prisma().course.findMany({ where, orderBy: { createdAt: 'desc' } });
  return rows.map(pgRowToDoc);
}

async function findCatalog(access, filters, { skip = 0, limit = 10 } = {}) {
  const where = { ...pgAccess(access), ...pgExtra(filters) };
  const rows = await prisma().course.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit });
  return rows.map(pgRowToDoc);
}

async function countCatalog(access, filters) {
  return prisma().course.count({ where: { ...pgAccess(access), ...pgExtra(filters) } });
}

async function existsById(id) {
  return !!(await prisma().course.findUnique({ where: { id: String(id) }, select: { id: true } }));
}

/** Один курс по id с учётом доступа (null, если нет доступа). */
async function findOneWithAccess(courseId, access) {
  const row = await prisma().course.findFirst({ where: { id: String(courseId), ...pgAccess(access) } });
  return pgRowToDoc(row) || null;
}

/** Курсы по списку id (для app-join в контрактах / student.service). */
async function findByIds(ids) {
  const list = [...new Set((ids || []).map(String))];
  if (!list.length) return [];
  return (await prisma().course.findMany({ where: { id: { in: list } } })).map(pgRowToDoc);
}

/** Опубликованный курс по id (запись ученика). */
async function findPublishedById(id) {
  const row = await prisma().course.findFirst({ where: { id: String(id), status: 'published' } });
  return pgRowToDoc(row) || null;
}

/** Персональный курс тренера по автору+названию (resolveCourseForApproval). */
async function findByAuthorAndTitle(coachId, title) {
  const row = await prisma().course.findFirst({ where: { authorIds: { has: String(coachId) }, title } });
  return pgRowToDoc(row) || null;
}

module.exports = {
  create, findById, updateById, updateStatusByAuthor,
  findByAuthor, findCatalog, countCatalog, existsById, findOneWithAccess,
  findByIds, findPublishedById, findByAuthorAndTitle,
  _pgRowToDoc: pgRowToDoc,
};
