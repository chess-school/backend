// Слой хранения live-сессий урока (v2 ClassroomSession) — PostgreSQL через Prisma.
// attendance — Json-массив присутствий [{ user, role, joinedAt, lastSeenAt, leftAt }].
// Правится read-modify-write ПОД БЛОКИРОВКОЙ строки (SELECT … FOR UPDATE), иначе одновременные
// входы (несколько учеников / процессы кластера / вебхук LiveKit) затирали бы записи друг друга.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const s = (v) => (v == null ? null : String(v));

const pgRowToDoc = (r) => r && {
  _id: r.id, club: r.clubId, group: r.groupId, student: r.studentId, coach: r.coachId, schedule: r.scheduleId,
  status: r.status, startedAt: r.startedAt, endedAt: r.endedAt, attendance: r.attendance || [],
  createdAt: r.createdAt, updatedAt: r.updatedAt,
};

// Идемпотентно получить/создать live-сессию по занятию (partial-unique schedule+live страхует гонку).
async function ensureLive({ schedule, group, student, coach, club }) {
  const existing = await prisma().classroomSession.findFirst({ where: { scheduleId: s(schedule), status: 'live' } });
  if (existing) return pgRowToDoc(existing);
  try {
    return pgRowToDoc(await prisma().classroomSession.create({ data: { id: newId(), scheduleId: s(schedule), groupId: s(group), studentId: s(student), coachId: s(coach), clubId: s(club) || null, status: 'live', startedAt: new Date(), attendance: [] } }));
  } catch (e) {
    if (e.code === 'P2002') return pgRowToDoc(await prisma().classroomSession.findFirst({ where: { scheduleId: s(schedule), status: 'live' } }));
    throw e;
  }
}

async function findLiveBySchedule(eventId) {
  return pgRowToDoc(await prisma().classroomSession.findFirst({ where: { scheduleId: s(eventId), status: 'live' }, orderBy: { startedAt: 'desc' } }));
}

async function findLiveByGroup(ref) {
  return pgRowToDoc(await prisma().classroomSession.findFirst({ where: { groupId: s(ref), status: 'live' }, orderBy: { startedAt: 'desc' } }));
}

async function findById(sessionId) {
  return pgRowToDoc(await prisma().classroomSession.findUnique({ where: { id: s(sessionId) } }));
}

// Выполнить fn(row, tx) над строкой сессии, заблокированной до конца транзакции.
async function withLockedSession(sessionId, fn) {
  return prisma().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM classroomsessions WHERE id = ${s(sessionId)} FOR UPDATE`;
    const row = await tx.classroomSession.findUnique({ where: { id: s(sessionId) } });
    if (!row) return null;
    return fn(row, tx);
  });
}

// Отметить присутствие: обновить свою запись или добавить новую (touch-or-push).
async function joinAttendance(sessionId, userId, role, now) {
  await withLockedSession(sessionId, async (row, tx) => {
    const att = Array.isArray(row.attendance) ? row.attendance : [];
    const i = att.findIndex((a) => String(a.user) === String(userId));
    if (i >= 0) { att[i].lastSeenAt = now; att[i].leftAt = null; }
    else att.push({ user: String(userId), role, joinedAt: now, lastSeenAt: now, leftAt: null });
    await tx.classroomSession.update({ where: { id: row.id }, data: { attendance: att } });
  });
}

async function markLeft(sessionId, userId, now) {
  await withLockedSession(sessionId, async (row, tx) => {
    const att = (row.attendance || []).map((a) => (String(a.user) === String(userId) ? { ...a, leftAt: now } : a));
    await tx.classroomSession.update({ where: { id: row.id }, data: { attendance: att } });
  });
}

// Завершить сессию: status=ended, endedAt, проставить leftAt всем без выхода. Идемпотентно.
async function end(sessionId, now) {
  return withLockedSession(sessionId, async (row, tx) => {
    if (row.status === 'ended') return pgRowToDoc(row);
    const att = (row.attendance || []).map((a) => (a.leftAt ? a : { ...a, leftAt: now }));
    return pgRowToDoc(await tx.classroomSession.update({ where: { id: row.id }, data: { status: 'ended', endedAt: now, attendance: att } }));
  });
}

async function listByGroup(groupId, limit = 100) {
  const rows = await prisma().classroomSession.findMany({ where: { groupId: s(groupId) }, orderBy: { startedAt: 'desc' }, take: limit, select: { id: true, status: true, startedAt: true, endedAt: true, scheduleId: true, attendance: true } });
  return rows.map((r) => ({ _id: r.id, status: r.status, startedAt: r.startedAt, endedAt: r.endedAt, schedule: r.scheduleId, attendance: r.attendance || [] }));
}

module.exports = { ensureLive, findLiveBySchedule, findLiveByGroup, findById, joinAttendance, markLeft, end, listByGroup, _pgRowToDoc: pgRowToDoc };
