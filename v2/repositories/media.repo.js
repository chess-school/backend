// Репозиторий медиатеки клуба (MediaAsset — метаданные, MediaBlob — байты для драйвера хранилища db).
// Отдаёт запись в прежней форме документа: { _id, club, kind, mimeType, originalName, originalMime,
// alt, width, height, size, storage, variants:{thumb,medium,large}, url, uploadedBy, createdAt, updatedAt }.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const toDoc = (r) => r && {
  _id: r.id,
  club: r.clubId,
  kind: r.kind,
  mimeType: r.mimeType ?? undefined,
  originalName: r.originalName ?? undefined,
  originalMime: r.originalMime ?? undefined,
  alt: r.alt,
  width: r.width,
  height: r.height,
  size: r.size,
  storage: r.storage,
  variants: r.variants || {},
  url: r.url ?? undefined,
  uploadedBy: r.uploadedById ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
};

async function createAsset(a) {
  const r = await prisma().mediaAsset.create({
    data: {
      id: newId(),
      clubId: String(a.club),
      kind: a.kind || 'image',
      mimeType: a.mimeType ?? null,
      originalName: a.originalName ?? null,
      originalMime: a.originalMime ?? null,
      alt: a.alt || '',
      width: a.width || 0,
      height: a.height || 0,
      size: a.size || 0,
      storage: a.storage || 'db',
      variants: a.variants || {},
      url: a.url ?? null,
      uploadedById: a.uploadedBy ? String(a.uploadedBy) : null,
    },
  });
  return toDoc(r);
}

/** Запись медиатеки в пределах клуба (изоляция: чужой клуб → null). */
async function findAssetInClub(id, club) {
  if (!id || !club) return null;
  return toDoc(await prisma().mediaAsset.findFirst({ where: { id: String(id), clubId: String(club) } }));
}

/** Лента клуба, свежие сверху. @returns {{ items, total }} */
async function listAssets(club, { skip = 0, limit = 40 } = {}) {
  const where = { clubId: String(club) };
  const [rows, total] = await Promise.all([
    prisma().mediaAsset.findMany({ where, orderBy: { createdAt: 'desc' }, skip, take: limit }),
    prisma().mediaAsset.count({ where }),
  ]);
  return { items: rows.map(toDoc), total };
}

async function deleteAsset(id) {
  await prisma().mediaAsset.deleteMany({ where: { id: String(id) } });
}

// ── MediaBlob (байты файлов для драйвера db) ──

async function putBlob({ key, club, contentType, data }) {
  await prisma().mediaBlob.upsert({
    where: { key },
    create: { id: newId(), key, clubId: String(club), contentType: contentType ?? null, data },
    update: { clubId: String(club), contentType: contentType ?? null, data },
  });
}

async function readBlob(key) {
  const b = await prisma().mediaBlob.findUnique({ where: { key } });
  if (!b || !b.data) return null;
  return { data: Buffer.from(b.data), contentType: b.contentType || 'application/octet-stream' };
}

async function removeBlobs(keys) {
  if (!keys || !keys.length) return;
  await prisma().mediaBlob.deleteMany({ where: { key: { in: keys } } });
}

module.exports = { createAsset, findAssetInClub, listAssets, deleteAsset, putBlob, readBlob, removeBlobs };
