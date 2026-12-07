// sitePage.repo.js — хранение страниц сайта клуба (SitePage) в PostgreSQL (Prisma).
// Форма наружу = документ SitePage { _id, club, slug, title, blocks[], status, version, updatedBy, updatedAt }.
// blocks — массив {id,type,props}; в PG лежит Json-колонкой.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const s = (v) => (v == null ? v : String(v));

// PG-строка → ОПУБЛИКОВАННЫЙ вид (публичная отдача / результат publish).
const pgRowToDoc = (r) => r && {
  _id: r.id,
  club: r.clubId,
  slug: r.slug,
  title: r.title,
  blocks: Array.isArray(r.blocks) ? r.blocks : [],
  status: r.status,
  version: r.version,
  updatedBy: r.updatedById ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
};

// PG-строка → РЕДАКТОРСКИЙ вид: черновик поверх опубликованного снимка. Если есть несохранённый
// черновик (hasDraft) — редактор правит его; статус 'draft'. Иначе показываем опубликованное.
const pgRowToEditorDoc = (r) => r && {
  _id: r.id,
  club: r.clubId,
  slug: r.slug,
  title: r.hasDraft && r.draftTitle != null ? r.draftTitle : r.title,
  blocks: r.hasDraft && Array.isArray(r.draftBlocks) ? r.draftBlocks : (Array.isArray(r.blocks) ? r.blocks : []),
  status: r.hasDraft ? 'draft' : r.status,
  version: r.hasDraft && r.draftVersion != null ? r.draftVersion : r.version,
  published: r.status === 'published',   // есть ли живая опубликованная версия
  hasDraft: !!r.hasDraft,
  updatedBy: r.updatedById ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
};

/** Опубликованная страница клуба по slug (публичная отдача). */
async function findPublished(clubId, slug) {
  return pgRowToDoc(await prisma().sitePage.findFirst({ where: { clubId: s(clubId), slug, status: 'published' } }));
}

/** Список страниц клуба (мета). status отражает наличие несохранённого черновика ('draft'). */
async function listByClub(clubId) {
  const rows = await prisma().sitePage.findMany({
    where: { clubId: s(clubId) },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, slug: true, title: true, status: true, version: true, hasDraft: true, updatedAt: true, updatedById: true },
  });
  return rows.map((r) => ({ _id: r.id, slug: r.slug, title: r.title, status: r.hasDraft ? 'draft' : r.status, version: r.version, updatedAt: r.updatedAt, updatedBy: r.updatedById ?? undefined }));
}

/** Страница клуба по slug для РЕДАКТОРА (черновик поверх опубликованного). */
async function findByClubSlug(clubId, slug) {
  return pgRowToEditorDoc(await prisma().sitePage.findUnique({ where: { clubId_slug: { clubId: s(clubId), slug } } }));
}

/** Создать/перезаписать ЧЕРНОВИК (upsert по club+slug). Опубликованный снимок НЕ трогаем —
 *  он остаётся на сайте, пока владелец не вызовет publish. */
async function upsertDraft(clubId, slug, { title, blocks, version, updatedBy }) {
  const row = await prisma().sitePage.upsert({
    where: { clubId_slug: { clubId: s(clubId), slug } },
    update: { draftTitle: title, draftBlocks: blocks, draftVersion: version, hasDraft: true, updatedById: s(updatedBy) },
    create: { id: newId(), clubId: s(clubId), slug, title: '', blocks: [], status: 'draft', version: 0, draftTitle: title, draftBlocks: blocks, draftVersion: version, hasDraft: true, updatedById: s(updatedBy) },
  });
  return pgRowToEditorDoc(row);
}

/** Текущая версия для инкремента — draftVersion, иначе опубликованная version; null если нет записи. */
async function getVersion(clubId, slug) {
  const r = await prisma().sitePage.findUnique({ where: { clubId_slug: { clubId: s(clubId), slug } }, select: { version: true, draftVersion: true } });
  return r ? (r.draftVersion ?? r.version) : null;
}

/** Опубликовать: скопировать черновик (если есть) в опубликованный снимок и очистить draft.
 *  Возвращает опубликованный док или null (нет записи). */
async function publish(clubId, slug, updatedBy) {
  const r = await prisma().sitePage.findUnique({ where: { clubId_slug: { clubId: s(clubId), slug } } });
  if (!r) return null;
  const title = r.hasDraft && r.draftTitle != null ? r.draftTitle : r.title;
  const blocks = r.hasDraft && r.draftBlocks != null ? r.draftBlocks : r.blocks;
  const version = r.hasDraft && r.draftVersion != null ? r.draftVersion : r.version;
  const row = await prisma().sitePage.update({
    where: { clubId_slug: { clubId: s(clubId), slug } },
    data: { title, blocks, version, status: 'published', draftTitle: null, draftBlocks: null, draftVersion: null, hasDraft: false, updatedById: s(updatedBy) },
  });
  return pgRowToDoc(row);
}

/** Удалить страницу. Возвращает true, если что-то удалено. */
async function deleteByClubSlug(clubId, slug) {
  try { await prisma().sitePage.delete({ where: { clubId_slug: { clubId: s(clubId), slug } } }); return true; }
  catch { return false; }
}

module.exports = { findPublished, listByClub, findByClubSlug, upsertDraft, getVersion, publish, deleteByClubSlug };
