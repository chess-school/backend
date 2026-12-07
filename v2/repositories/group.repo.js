// Слой хранения групп (v2 Group) — PostgreSQL через Prisma.
// Форма прежнего Mongo-дока: { _id, club, name, description, coach, members:[userId], status, timestamps }.
// members — массив id (app-join user-карточек делают потребители через userRepo).
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const pgRowToDoc = (r) => r && {
  _id: r.id, club: r.clubId ?? undefined, name: r.name, description: r.description ?? undefined,
  coach: r.coachId, members: r.memberIds || [], status: r.status,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
};
const s = (v) => String(v);

async function findById(id) {
  return pgRowToDoc(await prisma().group.findUnique({ where: { id: s(id) } })) || null;
}

// Группы, где userId — участник [+ id в ids] [+ coach].
async function findByMember(userId, { ids = null, coach = null } = {}) {
  const where = { memberIds: { has: s(userId) }, ...(ids ? { id: { in: ids.map(s) } } : {}), ...(coach ? { coachId: s(coach) } : {}) };
  return (await prisma().group.findMany({ where })).map(pgRowToDoc);
}

// id групп, где пользователь — участник.
async function memberGroupIds(userId) {
  return (await findByMember(userId)).map((g) => g._id);
}

async function findByClub(club) {
  return (await prisma().group.findMany({ where: { clubId: s(club) } })).map(pgRowToDoc);
}

async function countByClub(club) {
  return prisma().group.count({ where: { clubId: s(club) } });
}

async function findByIds(ids) {
  const list = (ids || []).map(s);
  return (await prisma().group.findMany({ where: { id: { in: list } } })).map(pgRowToDoc);
}

// Группы по { coach, club? }, свежие сверху (getMyGroups).
async function findMany({ coach, club } = {}) {
  const where = { ...(coach ? { coachId: s(coach) } : {}), ...(club ? { clubId: s(club) } : {}) };
  return (await prisma().group.findMany({ where, orderBy: { createdAt: 'desc' } })).map(pgRowToDoc);
}

async function create(data) {
  const row = await prisma().group.create({ data: {
    id: newId(), clubId: data.club ? s(data.club) : null, name: data.name,
    description: data.description ?? null, coachId: s(data.coach),
    memberIds: (data.members || []).map(s), status: data.status || 'active',
  } });
  return pgRowToDoc(row);
}

// Атомарно добавить участника, только если его ещё нет.
// -> { matchedCount, modifiedCount } (matchedCount=0 => уже участник или группы нет).
async function addMember(groupId, userId) {
  const r = await prisma().group.updateMany({
    where: { id: s(groupId), NOT: { memberIds: { has: s(userId) } } },
    data: { memberIds: { push: s(userId) } },
  });
  return { matchedCount: r.count, modifiedCount: r.count };
}

// Убрать участника (только если он там есть). PG-массив: read-modify-write.
// -> { matchedCount, modifiedCount } (matchedCount=0 => его не было).
async function removeMember(groupId, userId) {
  const g = await prisma().group.findUnique({ where: { id: s(groupId) }, select: { memberIds: true } });
  if (!g || !g.memberIds.includes(s(userId))) return { matchedCount: 0, modifiedCount: 0 };
  await prisma().group.update({ where: { id: s(groupId) }, data: { memberIds: { set: g.memberIds.filter((m) => m !== s(userId)) } } });
  return { matchedCount: 1, modifiedCount: 1 };
}

module.exports = {
  findById, findByMember, memberGroupIds, findByClub, countByClub, findByIds, findMany,
  create, addMember, removeMember, _pgRowToDoc: pgRowToDoc,
};
