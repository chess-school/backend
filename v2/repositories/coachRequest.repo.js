// Слой хранения заявок «хочу к этому тренеру» (v2 CoachRequest) — PostgreSQL через Prisma.
// Форма прежнего Mongo-дока: { _id, club, student, coach, experience, goals, status, decidedAt, enrollment, timestamps }.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const EXPERIENCE_LEVELS = ['Beginner', 'Intermediate', 'Advanced'];
const REQUEST_STATUSES = ['pending', 'approved', 'rejected'];
const GOALS_MAX = 1000;

const pgRowToDoc = (r) => r && {
  _id: r.id, club: r.clubId ?? undefined, student: r.studentId, coach: r.coachId,
  experience: r.experience, goals: r.goals, status: r.status,
  decidedAt: r.decidedAt ?? null, enrollment: r.enrollmentId ?? null,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
};
const dup = () => { const e = new Error('duplicate pending request'); e.code = 11000; return e; };

async function existsPending(student, coach) {
  return !!(await prisma().coachRequest.findFirst({ where: { studentId: String(student), coachId: String(coach), status: 'pending' }, select: { id: true } }));
}

async function create(data) {
  try {
    const row = await prisma().coachRequest.create({ data: {
      id: newId(), clubId: data.club ? String(data.club) : null, studentId: String(data.student),
      coachId: String(data.coach), experience: data.experience, goals: data.goals || '',
      status: data.status || 'pending',
    } });
    return pgRowToDoc(row);
  } catch (e) { if (e.code === 'P2002') throw dup(); throw e; }
}

async function findByStudent(student) {
  return (await prisma().coachRequest.findMany({ where: { studentId: String(student) }, orderBy: { createdAt: 'desc' } })).map(pgRowToDoc);
}

// listCoachRequests: filter { coach?, club?, status? }, sort createdAt desc, limit 200.
async function findMany({ coach, club, status } = {}) {
  const where = { ...(coach ? { coachId: String(coach) } : {}), ...(club ? { clubId: String(club) } : {}), ...(status ? { status } : {}) };
  return (await prisma().coachRequest.findMany({ where, orderBy: { createdAt: 'desc' }, take: 200 })).map(pgRowToDoc);
}

async function findById(id) {
  return pgRowToDoc(await prisma().coachRequest.findUnique({ where: { id: String(id) } })) || null;
}

// Обновить, только если заявка ещё pending — защита от параллельного решения. -> doc|null.
async function updateIfPending(id, patch = {}) {
  const data = {};
  if (patch.status !== undefined) data.status = patch.status;
  if (patch.decidedAt !== undefined) data.decidedAt = patch.decidedAt;
  if (patch.enrollment !== undefined) data.enrollmentId = patch.enrollment ? String(patch.enrollment) : null;
  const r = await prisma().coachRequest.updateMany({ where: { id: String(id), status: 'pending' }, data });
  if (!r.count) return null;
  return pgRowToDoc(await prisma().coachRequest.findUnique({ where: { id: String(id) } }));
}

module.exports = {
  existsPending, create, findByStudent, findMany, findById, updateIfPending, _pgRowToDoc: pgRowToDoc,
  EXPERIENCE_LEVELS, REQUEST_STATUSES, GOALS_MAX,
};
