// leads.repo.js — хранение заявок на пробное (Lead) в PostgreSQL (Prisma).
// Наружу — историческая форма документа Lead ({ _id, club, consent:{at,ip}, ... }).

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');
const s = (v) => (v == null ? v : String(v));

// PG-строка → форма Mongo-дока.
const pgRowToDoc = (r) => r && {
  _id: r.id, club: r.clubId, source: r.source, pagePath: r.pagePath ?? undefined,
  who: r.who, name: r.name, childAge: r.childAge ?? undefined,
  email: r.email ?? undefined, phone: r.phone ?? undefined,
  level: r.level ?? '', format: r.format ?? '', preferredTime: r.preferredTime ?? undefined,
  contactChannel: r.contactChannel ?? '', offerKind: r.offerKind ?? '', offerPercent: r.offerPercent ?? undefined,
  coach: r.coachId ?? undefined, group: r.groupId ?? undefined,
  status: r.status, lostReason: r.lostReason ?? undefined, assignee: r.assigneeId ?? undefined, note: r.note ?? undefined,
  consent: { at: r.consentAt ?? undefined, ip: r.consentIp ?? undefined },
  createdAt: r.createdAt, updatedAt: r.updatedAt,
};

// Форма Mongo-дока → колонки PG.
const docToPg = (d) => ({
  clubId: s(d.club), source: d.source || 'site', pagePath: d.pagePath ?? null,
  who: d.who || 'self', name: d.name, childAge: d.childAge ?? null,
  email: d.email ?? null, phone: d.phone ?? null,
  level: d.level || null, format: d.format || null, preferredTime: d.preferredTime ?? null,
  contactChannel: d.contactChannel || null, offerKind: d.offerKind || null, offerPercent: d.offerPercent ?? null,
  coachId: d.coach ? s(d.coach) : null, groupId: d.group ? s(d.group) : null,
  status: d.status || 'new', lostReason: d.lostReason ?? null,
  assigneeId: d.assignee ? s(d.assignee) : null, note: d.note ?? null,
  consentAt: d.consent?.at ?? null, consentIp: d.consent?.ip ?? null,
});

async function create(data) {
  const row = await prisma().lead.create({ data: { id: newId(), ...docToPg(data) } });
  return pgRowToDoc(row);
}

async function listByClub(clubId, { status } = {}) {
  const rows = await prisma().lead.findMany({
    where: { clubId: s(clubId), ...(status ? { status } : {}) },
    orderBy: { createdAt: 'desc' }, take: 500,
  });
  return rows.map(pgRowToDoc);
}

async function countNew(clubId) {
  return prisma().lead.count({ where: { clubId: s(clubId), status: 'new' } });
}

// Обновить заявку ТОЛЬКО в рамках своего клуба (изоляция). Возвращает обновлённый док или null.
async function updateInClub(clubId, id, patch) {
  const data = {};
  for (const k of ['status', 'note', 'lostReason']) if (patch[k] !== undefined) data[k] = patch[k];
  if (patch.assignee !== undefined) data.assigneeId = patch.assignee ? s(patch.assignee) : null;
  const res = await prisma().lead.updateMany({ where: { id: s(id), clubId: s(clubId) }, data });
  if (!res.count) return null;
  return pgRowToDoc(await prisma().lead.findUnique({ where: { id: s(id) } }));
}

module.exports = { create, listByClub, countNew, updateInClub };
