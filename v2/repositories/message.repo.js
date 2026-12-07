// Слой хранения сообщений бесед (Prisma-модель MessageV2, таблица messages) в PostgreSQL.
// Наружу — историческая форма документа { _id, conversation, sender, text, createdAt, updatedAt }.
// sender джойнится app-level в контроллере.
const prisma = require('../lib/prisma');

const s = (v) => (v == null ? null : String(v));

const pgRowToDoc = (r) => r && { _id: r.id, conversation: r.conversationId, sender: r.senderId, text: r.text, createdAt: r.createdAt, updatedAt: r.updatedAt };

// Страница сообщений беседы (новые→старые, skip/limit).
async function findPage(conversationId, skip, limit) {
  const rows = await prisma().messageV2.findMany({ where: { conversationId: s(conversationId) }, orderBy: { createdAt: 'desc' }, skip, take: limit });
  return rows.map(pgRowToDoc);
}

async function countByConversation(conversationId) {
  return prisma().messageV2.count({ where: { conversationId: s(conversationId) } });
}

module.exports = { findPage, countByConversation, _pgRowToDoc: pgRowToDoc };
