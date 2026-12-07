// Слой хранения домашних заданий (v2 Assignment, таблица assignments) — PostgreSQL через Prisma.
// Наружу — форма прежнего Mongo-дока: context:{type,refId} (в pg уплощён в contextType/contextRefId),
// author/schedule/puzzleBook/club — id-строки, plan — массив. Кросс-джойны делает приложение.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const s = (v) => (v === undefined || v === null ? v : String(v));

const pgRowToDoc = (r) => r && ({
  _id: r.id,
  club: r.clubId ?? undefined,
  title: r.title,
  description: r.description ?? undefined,
  author: r.authorId,
  context: { type: r.contextType, refId: r.contextRefId },
  lesson: r.lessonId ?? undefined,
  schedule: r.scheduleId ?? undefined,
  dueDate: r.dueDate ?? undefined,
  kind: r.kind,
  puzzleBook: r.puzzleBookId ?? undefined,
  puzzleTarget: r.puzzleTarget,
  plan: Array.isArray(r.plan) ? r.plan : [],
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const docToPg = (d) => {
  const o = {};
  if (d.club !== undefined) o.clubId = s(d.club);
  if (d.title !== undefined) o.title = d.title;
  if (d.description !== undefined) o.description = d.description ?? null;
  if (d.author !== undefined) o.authorId = s(d.author);
  if (d.context !== undefined) { o.contextType = d.context.type; o.contextRefId = s(d.context.refId); }
  if (d.lesson !== undefined) o.lessonId = d.lesson ? s(d.lesson) : null;
  if (d.schedule !== undefined) o.scheduleId = d.schedule ? s(d.schedule) : null;
  if (d.dueDate !== undefined) o.dueDate = d.dueDate || null;
  if (d.kind !== undefined) o.kind = d.kind;
  if (d.puzzleBook !== undefined) o.puzzleBookId = d.puzzleBook ? s(d.puzzleBook) : null;
  if (d.puzzleTarget !== undefined) o.puzzleTarget = d.puzzleTarget;
  if (d.plan !== undefined) o.plan = d.plan || [];
  return o;
};

// Условие аудитории студента: ему лично, через группы или через активные записи на курс.
const pgAudience = ({ studentId, groupIds = [], courseIds = [] }) => ({
  OR: [
    { contextType: 'student', contextRefId: s(studentId) },
    { contextType: 'group', contextRefId: { in: groupIds.map(s) } },
    { contextType: 'course', contextRefId: { in: courseIds.map(s) } },
  ],
});

async function create(data) {
  try {
    const row = await prisma().assignment.create({ data: { id: newId(), ...docToPg(data) } });
    return pgRowToDoc(row);
  } catch (e) {
    if (e.code === 'P2002') { const err = new Error('duplicate'); err.code = 11000; throw err; }
    throw e;
  }
}

async function findById(id) {
  return pgRowToDoc(await prisma().assignment.findUnique({ where: { id: s(id) } }));
}

// ДЗ тренера (listCoachAssignments): по author (+club, +schedule), свежие сверху.
async function findByAuthor({ author, club = null, schedule = null }, { limit = 200 } = {}) {
  const where = { authorId: s(author) };
  if (club) where.clubId = s(club);
  if (schedule) where.scheduleId = s(schedule);
  const rows = await prisma().assignment.findMany({ where, orderBy: { createdAt: 'desc' }, take: limit });
  return rows.map(pgRowToDoc);
}

// id ДЗ по автору (+club) — для выборки сдач и статистики.
async function distinctIdsByAuthor({ author, club = null }) {
  const where = { authorId: s(author) };
  if (club) where.clubId = s(club);
  const rows = await prisma().assignment.findMany({ where, select: { id: true } });
  return rows.map((r) => r.id);
}

// ДЗ, адресованные студенту (listMyAssignments), свежие по сроку.
async function findForAudience(audience, { limit = 200 } = {}) {
  const rows = await prisma().assignment.findMany({
    where: pgAudience(audience), orderBy: [{ dueDate: 'asc' }, { createdAt: 'desc' }], take: limit,
  });
  return rows.map(pgRowToDoc);
}

// Адресовано ли это ДЗ данному студенту (submitAssignment).
async function existsForAudience(assignmentId, audience) {
  const row = await prisma().assignment.findFirst({ where: { id: s(assignmentId), ...pgAudience(audience) }, select: { id: true } });
  return !!row;
}

// Автор ли coach этого ДЗ (getSubmissionAttachment).
async function existsAuthored(assignmentId, coachId) {
  return !!(await prisma().assignment.findFirst({ where: { id: s(assignmentId), authorId: s(coachId) }, select: { id: true } }));
}

async function updateById(id, fields) {
  return pgRowToDoc(await prisma().assignment.update({ where: { id: s(id) }, data: docToPg(fields) }));
}

async function deleteById(id) {
  await prisma().assignment.delete({ where: { id: s(id) } });
}

// Снять ссылку на занятие у ДЗ удалённых занятий (schedule → null).
async function clearScheduleByIds(scheduleIds) {
  const list = (scheduleIds || []).map(s);
  if (!list.length) return;
  await prisma().assignment.updateMany({ where: { scheduleId: { in: list } }, data: { scheduleId: null } });
}

module.exports = {
  create, findById, findByAuthor, distinctIdsByAuthor, findForAudience,
  existsForAudience, existsAuthored, updateById, deleteById, clearScheduleByIds,
  _pgRowToDoc: pgRowToDoc,
};
