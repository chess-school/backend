// Слой хранения заявок «стать тренером» (v2 CoachApplication) — PostgreSQL через Prisma.
// Форма прежнего Mongo-дока: { _id, club, applicant, headline, motivation, experience, specializations,
// contact, fideProfile, sourceLang, status, adminNote, decidedAt, decidedBy, timestamps }.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const APPLICATION_STATUSES = ['pending', 'approved', 'rejected'];
const FIDE_TITLES = ['GM', 'IM', 'FM', 'CM', 'WGM', 'WIM', 'WFM', 'WCM', 'NM', 'None'];
const MOTIVATION_MAX = 2000;
const EXPERIENCE_MAX = 2000;

const pgRowToDoc = (r) => r && {
  _id: r.id, club: r.clubId ?? undefined, applicant: r.applicantId,
  headline: r.headline, motivation: r.motivation, experience: r.experience,
  specializations: r.specializations || [], contact: r.contact, fideProfile: r.fideProfile ?? undefined,
  sourceLang: r.sourceLang, status: r.status, adminNote: r.adminNote,
  decidedAt: r.decidedAt ?? null, decidedBy: r.decidedById ?? null,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
};
const dup = () => { const e = new Error('duplicate pending application'); e.code = 11000; return e; };

async function existsPending(applicant) {
  return !!(await prisma().coachApplication.findFirst({ where: { applicantId: String(applicant), status: 'pending' }, select: { id: true } }));
}

async function create(data) {
  try {
    const row = await prisma().coachApplication.create({ data: {
      id: newId(), clubId: data.club ? String(data.club) : null, applicantId: String(data.applicant),
      headline: data.headline || '', motivation: data.motivation, experience: data.experience || '',
      specializations: data.specializations || [], contact: data.contact || '',
      fideProfile: data.fideProfile ?? undefined, sourceLang: data.sourceLang || 'en',
      status: data.status || 'pending', adminNote: data.adminNote || '',
    } });
    return pgRowToDoc(row);
  } catch (e) { if (e.code === 'P2002') throw dup(); throw e; }
}

async function findLatestByApplicant(applicant) {
  return pgRowToDoc(await prisma().coachApplication.findFirst({ where: { applicantId: String(applicant) }, orderBy: { createdAt: 'desc' } })) || null;
}

async function findMany({ club, status } = {}) {
  const where = { ...(club ? { clubId: String(club) } : {}), ...(status ? { status } : {}) };
  return (await prisma().coachApplication.findMany({ where, orderBy: { createdAt: 'desc' } })).map(pgRowToDoc);
}

async function findById(id) {
  return pgRowToDoc(await prisma().coachApplication.findUnique({ where: { id: String(id) } })) || null;
}

async function updateById(id, patch = {}) {
  const data = {};
  for (const k of ['status', 'adminNote']) if (patch[k] !== undefined) data[k] = patch[k];
  if (patch.decidedAt !== undefined) data.decidedAt = patch.decidedAt;
  if (patch.decidedBy !== undefined) data.decidedById = patch.decidedBy ? String(patch.decidedBy) : null;
  try { return pgRowToDoc(await prisma().coachApplication.update({ where: { id: String(id) }, data })); }
  catch (e) { if (e.code === 'P2025') return null; throw e; }
}

module.exports = {
  existsPending, create, findLatestByApplicant, findMany, findById, updateById, _pgRowToDoc: pgRowToDoc,
  APPLICATION_STATUSES, FIDE_TITLES, MOTIVATION_MAX, EXPERIENCE_MAX,
};
