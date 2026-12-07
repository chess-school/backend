// Слой хранения чат-комнат (v2 ChatRoom, таблица chat_rooms) — PostgreSQL через Prisma.
// Наружу — форма прежнего Mongo-дока. Одна комната на пару участников и контекст (уникальный key).
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const CONTEXT_KINDS = ['direct', 'puzzle', 'homework', 'book'];

/** Ключ уникальности комнаты для пары и контекста */
const keyFor = (a, b, context = {}) => {
  const pair = [String(a), String(b)].sort().join(':');
  const kind = context.kind || 'direct';
  return kind === 'direct' ? `${pair}:direct` : `${pair}:${kind}:${context.refId || ''}`;
};

const s = (v) => (v == null ? null : String(v));

const pgRowToDoc = (r) => r && {
  _id: r.id, members: r.memberIds || [], key: r.key,
  context: { kind: r.contextKind, ...(r.contextRefId ? { refId: r.contextRefId } : {}), ...(r.contextTitle ? { title: r.contextTitle } : {}) },
  lastMessage: r.lastMessageText ? { text: r.lastMessageText, sender: r.lastMessageSenderId, createdAt: r.lastMessageCreatedAt } : undefined,
  lastMessageAt: r.lastMessageAt, createdAt: r.createdAt, updatedAt: r.updatedAt,
};

async function findMyRoom(roomId, userId) {
  return pgRowToDoc(await prisma().chatRoom.findFirst({ where: { id: s(roomId), memberIds: { has: s(userId) } } }));
}
// Свежие сверху; комнаты без сообщений (lastMessageAt=null) — в конце, как было в Mongo.
async function listForUser(userId) {
  const rows = await prisma().chatRoom.findMany({ where: { memberIds: { has: s(userId) } }, orderBy: [{ lastMessageAt: { sort: 'desc', nulls: 'last' } }, { updatedAt: 'desc' }] });
  return rows.map(pgRowToDoc);
}
async function findByKey(key) {
  return pgRowToDoc(await prisma().chatRoom.findUnique({ where: { key } }));
}
async function findById(id) {
  return pgRowToDoc(await prisma().chatRoom.findUnique({ where: { id: s(id) } }));
}
// Создать комнату; дубль по key → бросает err.code=11000, caller ловит.
async function create({ members, key, context }) {
  try {
    return pgRowToDoc(await prisma().chatRoom.create({ data: { id: newId(), memberIds: members.map(s), key, contextKind: context.kind || 'direct', contextRefId: context.refId || null, contextTitle: context.title || null } }));
  } catch (e) { if (e.code === 'P2002') { const err = new Error('dup'); err.code = 11000; throw err; } throw e; }
}
async function updateLastMessage(roomId, lastMessage, lastMessageAt) {
  await prisma().chatRoom.update({ where: { id: s(roomId) }, data: { lastMessageText: lastMessage.text, lastMessageSenderId: s(lastMessage.sender), lastMessageCreatedAt: lastMessage.createdAt, lastMessageAt } });
}
async function roomIdsForUser(userId) {
  return (await prisma().chatRoom.findMany({ where: { memberIds: { has: s(userId) } }, select: { id: true } })).map((r) => r.id);
}

module.exports = {
  findMyRoom, listForUser, findByKey, findById, create, updateLastMessage, roomIdsForUser,
  CONTEXT_KINDS, keyFor,
  _pgRowToDoc: pgRowToDoc,
};
