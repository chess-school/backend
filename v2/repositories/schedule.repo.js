// Слой хранения расписания (Prisma-модель ScheduleV2, таблица schedulev2) в PostgreSQL
// (домен Learning). Наружу — историческая форма документа: context:{type,refId}
// (в БД уплощён в contextType/contextRefId), coach/contract/club — id-строки.
// Кросс-джойны (coach→user, context.ref, group) делает приложение.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');
const s = (v) => (v === undefined || v === null ? v : String(v));

const pgRowToDoc = (r) => r && ({
  _id: r.id,
  club: r.clubId ?? undefined,
  title: r.title,
  description: r.description,
  date: r.date,
  durationMinutes: r.durationMinutes ?? undefined,
  link: r.link,
  status: r.status,
  coach: r.coachId,
  context: { type: r.contextType, refId: r.contextRefId },
  contract: r.contractId ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

// Данные создания/обновления в форме документа → PG-колонки (undefined не трогаем).
const docToPg = (d) => {
  const o = {};
  if (d.club !== undefined) o.clubId = s(d.club);
  if (d.title !== undefined) o.title = d.title;
  if (d.description !== undefined) o.description = d.description ?? '';
  if (d.date !== undefined) o.date = d.date;
  if (d.durationMinutes !== undefined) o.durationMinutes = d.durationMinutes;
  if (d.link !== undefined) o.link = d.link ?? '';
  if (d.status !== undefined) o.status = d.status;
  if (d.coach !== undefined) o.coachId = s(d.coach);
  if (d.context !== undefined) { o.contextType = d.context.type; o.contextRefId = s(d.context.refId); }
  if (d.contract !== undefined) o.contractId = d.contract ? s(d.contract) : null;
  return o;
};

async function create(data) {
  const row = await prisma().scheduleV2.create({ data: { id: newId(), ...docToPg(data) } });
  return pgRowToDoc(row);
}

async function findById(id) {
  return pgRowToDoc(await prisma().scheduleV2.findUnique({ where: { id: s(id) } }));
}

// Обновить только своё событие (по coach). Возвращает обновлённый док или null.
async function updateOwn(id, coachId, fields) {
  const r = await prisma().scheduleV2.updateMany({ where: { id: s(id), coachId: s(coachId) }, data: docToPg(fields) });
  if (!r.count) return null;
  return pgRowToDoc(await prisma().scheduleV2.findUnique({ where: { id: s(id) } }));
}

// Удалить только своё событие (по coach). Возвращает удалённый док или null.
async function deleteOwn(id, coachId) {
  const row = await prisma().scheduleV2.findFirst({ where: { id: s(id), coachId: s(coachId) } });
  if (!row) return null;
  await prisma().scheduleV2.delete({ where: { id: s(id) } });
  return pgRowToDoc(row);
}

// Расписание пользователя: он студент индивидуального события, участник группы или тренер события.
async function findForUser({ userId, groupIds = [], coachId = null, club = null, startDate, endDate }) {
  // OR строим только из заданных критериев (contextRefId — NOT NULL, пустой in:[] безвреден,
  // но равенство null невалидно) — иначе Prisma отвергает фильтр.
  const OR = [];
  if (userId) OR.push({ contextType: 'individual', contextRefId: s(userId) });
  if (groupIds.length) OR.push({ contextType: 'group', contextRefId: { in: groupIds.map(s) } });
  if (coachId) OR.push({ coachId: s(coachId) });
  if (!OR.length) return [];
  const where = { OR };
  if (club) where.clubId = s(club);
  if (startDate || endDate) { where.date = {}; if (startDate) where.date.gte = new Date(startDate); if (endDate) where.date.lte = new Date(endDate); }
  const rows = await prisma().scheduleV2.findMany({ where, orderBy: { date: 'asc' } });
  return rows.map(pgRowToDoc);
}

// Ближайшие занятия студента (status scheduled, date>=now) — опц. в рамках одного тренера.
async function findUpcomingForStudent({ coachId = null, studentId, groupIds = [], limit = 5 }) {
  const OR = [];
  if (studentId) OR.push({ contextType: 'individual', contextRefId: s(studentId) });
  if (groupIds.length) OR.push({ contextType: 'group', contextRefId: { in: groupIds.map(s) } });
  if (!OR.length) return [];
  const where = { status: 'scheduled', date: { gte: new Date() }, OR };
  if (coachId) where.coachId = s(coachId);
  const rows = await prisma().scheduleV2.findMany({ where, orderBy: { date: 'asc' }, take: limit });
  return rows.map(pgRowToDoc);
}

// События клуба в диапазоне дат (дашборд владельца «сегодня»).
async function findClubEventsInRange(clubId, start, end) {
  const rows = await prisma().scheduleV2.findMany({ where: { clubId: s(clubId), date: { gte: start, lt: end } }, orderBy: { date: 'asc' } });
  return rows.map(pgRowToDoc);
}

// Ближайшие групповые события клуба.
async function findClubUpcomingGroup(clubId, now) {
  const rows = await prisma().scheduleV2.findMany({ where: { clubId: s(clubId), contextType: 'group', date: { gte: now } }, orderBy: { date: 'asc' } });
  return rows.map(pgRowToDoc);
}

// id будущих занятий по контракту (для отмены записи).
async function distinctIdsByContract(contractId) {
  const rows = await prisma().scheduleV2.findMany({ where: { contractId: s(contractId), status: 'scheduled', date: { gte: new Date() } }, select: { id: true } });
  return rows.map((r) => r.id);
}

async function deleteManyByIds(ids) {
  const list = (ids || []).map(s);
  if (!list.length) return;
  await prisma().scheduleV2.deleteMany({ where: { id: { in: list } } });
}

module.exports = {
  create, findById, updateOwn, deleteOwn,
  findForUser, findUpcomingForStudent, findClubEventsInRange, findClubUpcomingGroup,
  distinctIdsByContract, deleteManyByIds,
  _pgRowToDoc: pgRowToDoc,
};
