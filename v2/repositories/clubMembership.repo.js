// Слой хранения членств в клубе (v2 ClubMembership) — PostgreSQL через Prisma.
// КРИТИЧНО: findActive читается на КАЖДОМ authed-запросе (resolveClubV2). Форма прежнего Mongo-дока:
// { _id, club, user, role, status, children, createdAt, updatedAt }.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');
const clubRepo = require('./club.repo');

const pgRowToDoc = (r) => r && {
  _id: r.id, club: r.clubId, user: r.userId, role: r.role, status: r.status,
  children: r.childrenIds || [], createdAt: r.createdAt, updatedAt: r.updatedAt,
};

// { club, user, status:'active' }.
async function findActive(club, user) {
  return pgRowToDoc(await prisma().clubMembership.findFirst({ where: { clubId: String(club), userId: String(user), status: 'active' } })) || null;
}

// { user, status:'active' }.
async function findByUser(user, { status = 'active' } = {}) {
  return (await prisma().clubMembership.findMany({ where: { userId: String(user), ...(status ? { status } : {}) } })).map(pgRowToDoc);
}

// Клубы пользователя с подставленным club (getUserClubs).
async function findByUserWithClub(user) {
  const memberships = await findByUser(user, { status: 'active' });
  const clubIds = [...new Set(memberships.map((m) => String(m.club)))];
  const clubs = await Promise.all(clubIds.map((id) => clubRepo.findById(id)));
  const byId = new Map(clubs.filter(Boolean).map((c) => [String(c._id), c]));
  for (const m of memberships) m.club = byId.get(String(m.club)) || null;
  return memberships;
}

async function countByClubRole(club, role, status = 'active') {
  return prisma().clubMembership.count({ where: { clubId: String(club), role, status } });
}

// Все членства клуба (для экрана «Участники»). status: undefined = любые кроме removed.
async function findByClub(club, { status } = {}) {
  const where = { clubId: String(club), ...(status ? { status } : { status: { not: 'removed' } }) };
  return (await prisma().clubMembership.findMany({ where, orderBy: { createdAt: 'asc' } })).map(pgRowToDoc);
}

// Членство по club+user В ЛЮБОМ статусе (смена роли / удаление / реактивация).
async function findOneAny(club, user) {
  return pgRowToDoc(await prisma().clubMembership.findFirst({ where: { clubId: String(club), userId: String(user) } })) || null;
}

// Сменить роль участника. -> обновлённый док | null, если членства нет.
async function updateRole(club, user, role) {
  const existing = await prisma().clubMembership.findFirst({ where: { clubId: String(club), userId: String(user) }, select: { id: true } });
  if (!existing) return null;
  return pgRowToDoc(await prisma().clubMembership.update({ where: { id: existing.id }, data: { role } }));
}

// Сменить статус участника (active|invited|removed). -> обновлённый док | null.
async function setStatus(club, user, status) {
  const existing = await prisma().clubMembership.findFirst({ where: { clubId: String(club), userId: String(user) }, select: { id: true } });
  if (!existing) return null;
  return pgRowToDoc(await prisma().clubMembership.update({ where: { id: existing.id }, data: { status } }));
}

// Upsert членства (club.service: owner при создании клуба). $setOnInsert-семантика:
// существующее членство не меняется (update: {}), атомарно по @@unique([clubId, userId]).
async function upsert(club, user, { setOnInsert = {} } = {}) {
  const row = await prisma().clubMembership.upsert({
    where: { clubId_userId: { clubId: String(club), userId: String(user) } },
    update: {},
    create: {
      id: newId(), clubId: String(club), userId: String(user),
      role: setOnInsert.role || 'student', status: setOnInsert.status || 'active',
      childrenIds: setOnInsert.children || [],
    },
  });
  return pgRowToDoc(row);
}

module.exports = { findActive, findByUser, findByUserWithClub, findByClub, findOneAny, updateRole, setStatus, countByClubRole, upsert, _pgRowToDoc: pgRowToDoc };
