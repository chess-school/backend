// Слой хранения групповых/личных бесед (v2 ConversationV2, таблица conversations) — PostgreSQL через Prisma.
// groupContext→user/group джойнится app-level в контроллере.
const prisma = require('../lib/prisma');

const s = (v) => (v == null ? null : String(v));

const pgRowToDoc = (r) => r && {
  _id: r.id, type: r.type, members: r.memberIds || [], groupContext: r.groupContextId || undefined,
  lastMessage: r.lastMessageText ? { text: r.lastMessageText, sender: r.lastMessageSenderId, timestamp: r.lastMessageTimestamp } : undefined,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
};

// Свежие по последнему сообщению; беседы без сообщений — в конце (как было в Mongo).
async function findForUser(userId) {
  const rows = await prisma().conversationV2.findMany({ where: { memberIds: { has: s(userId) } }, orderBy: { lastMessageTimestamp: { sort: 'desc', nulls: 'last' } } });
  return rows.map(pgRowToDoc);
}

async function findMember(conversationId, userId) {
  return pgRowToDoc(await prisma().conversationV2.findFirst({ where: { id: s(conversationId), memberIds: { has: s(userId) } } }));
}

module.exports = { findForUser, findMember, _pgRowToDoc: pgRowToDoc };
