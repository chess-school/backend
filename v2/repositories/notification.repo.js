// Слой хранения уведомлений в PostgreSQL (Prisma).
// Репозиторий отдаёт данные в исторической форме документа NotificationV2
// ({ _id, recipient, message, description, type, read, metadata:{link,entity:{type,id}},
//   createdAt, updatedAt }), чтобы контракт API и фронта не менялся.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

// --- мапперы PG <-> форма документа ---
const pgRowToDoc = (r) => r && ({
  _id: r.id,
  recipient: r.recipientId,
  message: r.message,
  description: r.description ?? undefined,
  type: r.type,
  read: r.read,
  metadata: {
    ...(r.metadataLink ? { link: r.metadataLink } : {}),
    ...(r.metadataEntityType || r.metadataEntityId
      ? { entity: { type: r.metadataEntityType ?? undefined, id: r.metadataEntityId ?? undefined } }
      : {}),
  },
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

const inputToPgData = ({ recipient, type, message, description, link, entity }) => ({
  recipientId: String(recipient),
  type,
  message,
  description: description ?? null,
  metadataLink: link ?? null,
  metadataEntityType: entity?.type ?? null,
  metadataEntityId: entity?.id != null ? String(entity.id) : null,
});

// --- публичный интерфейс ---

async function create({ recipient, type, message, description, link, entity }) {
  const row = await prisma().notification.create({
    data: { id: newId(), ...inputToPgData({ recipient, type, message, description, link, entity }) },
  });
  return pgRowToDoc(row);
}

async function listForRecipient(recipientId, limit = 50) {
  const rows = await prisma().notification.findMany({
    where: { recipientId: String(recipientId) },
    orderBy: { createdAt: 'desc' },
    take: limit,
  });
  return rows.map(pgRowToDoc);
}

async function countUnread(recipientId) {
  return prisma().notification.count({ where: { recipientId: String(recipientId), read: false } });
}

async function markRead(id, recipientId) {
  const res = await prisma().notification.updateMany({
    where: { id: String(id), recipientId: String(recipientId) },
    data: { read: true },
  });
  if (!res.count) return null;
  return pgRowToDoc(await prisma().notification.findUnique({ where: { id: String(id) } }));
}

async function markAllRead(recipientId) {
  await prisma().notification.updateMany({
    where: { recipientId: String(recipientId), read: false }, data: { read: true },
  });
}

async function remove(id, recipientId) {
  const existing = await prisma().notification.findFirst({
    where: { id: String(id), recipientId: String(recipientId) },
  });
  if (!existing) return null;
  await prisma().notification.delete({ where: { id: String(id) } });
  return pgRowToDoc(existing);
}

module.exports = {
  create,
  listForRecipient,
  countUnread,
  markRead,
  markAllRead,
  remove,
  _pgRowToDoc: pgRowToDoc, // для тестов/ETL
};
