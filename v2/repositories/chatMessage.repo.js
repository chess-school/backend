// Слой хранения чат-сообщений (v2 ChatMessage, таблица chat_messages) — PostgreSQL через Prisma.
// Курсорная пагинация и счётчик непрочитанных. Наружу — форма прежнего Mongo-дока.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const MAX_TEXT = 4000;
const s = (v) => (v == null ? null : String(v));

const pgRowToDoc = (r) => r && { _id: r.id, room: r.roomId, sender: r.senderId, text: r.text, readAt: r.readAt, clientId: r.clientId, createdAt: r.createdAt, updatedAt: r.updatedAt };

// Непрочитанные (собеседника, readAt=null) по комнатам → Map<roomId, count>.
async function unreadByRoom(userId, roomIds) {
  if (!roomIds.length) return new Map();
  const rows = await prisma().chatMessage.groupBy({ by: ['roomId'], where: { roomId: { in: roomIds.map(s) }, readAt: null, senderId: { not: s(userId) } }, _count: { _all: true } });
  return new Map(rows.map((r) => [String(r.roomId), r._count._all]));
}

async function findPivot(before, roomId) {
  return prisma().chatMessage.findFirst({ where: { id: s(before), roomId: s(roomId) }, select: { id: true, createdAt: true } });
}

// Страница сообщений (новые→старые), size+1 для hasMore. pivot — {id,createdAt} или null.
async function findPage(roomId, pivot, size) {
  const where = { roomId: s(roomId) };
  if (pivot) where.OR = [{ createdAt: { lt: pivot.createdAt } }, { createdAt: pivot.createdAt, id: { lt: s(pivot.id) } }];
  const rows = await prisma().chatMessage.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: size + 1 });
  return rows.map(pgRowToDoc);
}

async function findByClientId(roomId, senderId, clientId) {
  return pgRowToDoc(await prisma().chatMessage.findFirst({ where: { roomId: s(roomId), senderId: s(senderId), clientId: String(clientId) } }));
}

async function create({ room, sender, text, clientId }) {
  return pgRowToDoc(await prisma().chatMessage.create({ data: { id: newId(), roomId: s(room), senderId: s(sender), text, clientId: clientId ? String(clientId).slice(0, 64) : null } }));
}

async function markRead(roomId, userId, readAt) {
  const r = await prisma().chatMessage.updateMany({ where: { roomId: s(roomId), senderId: { not: s(userId) }, readAt: null }, data: { readAt } });
  return r.count;
}

module.exports = { unreadByRoom, findPivot, findPage, findByClientId, create, markRead, MAX_TEXT, _pgRowToDoc: pgRowToDoc };
