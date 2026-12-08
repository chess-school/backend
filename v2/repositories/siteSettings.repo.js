// Слой хранения настроек сайта клуба (SiteSettings) в PostgreSQL (домен Content).
// Вложенные auth/footer/socials/menu/theme в PG — Json-колонки; наружу отдаём историческую форму документа.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const pgRowToDoc = (r) => r && ({
  _id: r.id,
  club: r.clubId,
  siteName: r.siteName ?? undefined,
  logoUrl: r.logoUrl ?? undefined,
  tagline: r.tagline ?? undefined,
  auth: r.auth ?? undefined,
  footer: r.footer ?? undefined,
  socials: r.socials ?? undefined,
  menu: r.menu ?? undefined,
  theme: r.theme ?? undefined,
  offer: r.offer ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/** Настройки клуба (или null). */
async function findByClub(clubId) {
  return pgRowToDoc(await prisma().siteSettings.findUnique({ where: { clubId: String(clubId) } })) || null;
}

// Глубокий merge вложенного объекта (auth/footer/socials) по заданным полям патча.
const mergeObj = (cur, patch) => ({ ...(cur || {}), ...(patch || {}) });

/**
 * Частичный upsert по клубу. patch — НЕ dotted, а вложенный объект:
 *   { siteName?, logoUrl?, tagline?, auth?:{partial}, footer?:{partial}, socials?:{partial}, menu? }
 * Заданные подполя auth/footer/socials накатываются поверх существующих (siblings сохраняются).
 */
async function upsertByClub(clubId, patch) {
  const cur = await prisma().siteSettings.findUnique({ where: { clubId: String(clubId) } });
  const next = {
    siteName: patch.siteName !== undefined ? patch.siteName : cur?.siteName ?? null,
    logoUrl: patch.logoUrl !== undefined ? patch.logoUrl : cur?.logoUrl ?? null,
    tagline: patch.tagline !== undefined ? patch.tagline : cur?.tagline ?? null,
    auth: patch.auth ? mergeObj(cur?.auth, patch.auth) : cur?.auth ?? undefined,
    footer: patch.footer ? mergeObj(cur?.footer, patch.footer) : cur?.footer ?? undefined,
    socials: patch.socials ? mergeObj(cur?.socials, patch.socials) : cur?.socials ?? undefined,
    menu: patch.menu !== undefined ? patch.menu : cur?.menu ?? undefined,
    theme: patch.theme ? mergeObj(cur?.theme, patch.theme) : cur?.theme ?? undefined,
    // offer заменяется целиком: при смене вида предложения старые поля (discountPercent) не должны оставаться
    offer: patch.offer ? patch.offer : cur?.offer ?? undefined,
  };
  const row = cur
    ? await prisma().siteSettings.update({ where: { clubId: String(clubId) }, data: next })
    : await prisma().siteSettings.create({ data: { id: newId(), clubId: String(clubId), ...next } });
  return pgRowToDoc(row);
}

module.exports = { findByClub, upsertByClub, _pgRowToDoc: pgRowToDoc };
