// Слой хранения клубов (v2 Club) — PostgreSQL через Prisma.
// Отдаёт форму прежнего Mongo-дока Club: { _id, name, slug, city, logoUrl, brand:{primaryColor}, owner,
// plan, limits:{...}, status, billing:{...}, botConfig, createdAt, updatedAt }.
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

// Лимиты тарифа: при создании клуба и при смене plan (если limits не переданы явно).
const PLAN_LIMITS = {
  start: { maxStudents: 30, maxTrainers: 1, maxLessonSize: 8 },
  club: { maxStudents: 150, maxTrainers: 10, maxLessonSize: 30 },
  academy: { maxStudents: null, maxTrainers: null, maxLessonSize: null },
};
const limitsForPlan = (plan) => ({ ...(PLAN_LIMITS[plan] || PLAN_LIMITS.start) });

const pgRowToDoc = (r) => r && {
  _id: r.id,
  name: r.name,
  slug: r.slug,
  city: r.city ?? undefined,
  logoUrl: r.logoUrl ?? undefined,
  brand: { primaryColor: r.brandPrimaryColor },
  owner: r.ownerId,
  plan: r.plan,
  limits: { maxStudents: r.limitsMaxStudents, maxTrainers: r.limitsMaxTrainers, maxLessonSize: r.limitsMaxLessonSize },
  status: r.status,
  billing: { stripeCustomerId: r.billingStripeCustomerId ?? undefined, stripeSubscriptionId: r.billingStripeSubscriptionId ?? undefined, currentPeriodEnd: r.billingCurrentPeriodEnd ?? undefined },
  botConfig: r.botConfig ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
};

// patch (форма дока, в т.ч. вложенные brand/limits/billing) -> плоские PG-колонки.
const pgData = (p) => {
  const d = {};
  if (p.name !== undefined) d.name = p.name;
  if (p.slug !== undefined) d.slug = p.slug;
  if (p.city !== undefined) d.city = p.city ?? null;
  if (p.logoUrl !== undefined) d.logoUrl = p.logoUrl ?? null;
  if (p.owner !== undefined) d.ownerId = String(p.owner);
  if (p.plan !== undefined) d.plan = p.plan;
  if (p.status !== undefined) d.status = p.status;
  if (p.brand && p.brand.primaryColor !== undefined) d.brandPrimaryColor = p.brand.primaryColor;
  if (p.limits) {
    if (p.limits.maxStudents !== undefined) d.limitsMaxStudents = p.limits.maxStudents;
    if (p.limits.maxTrainers !== undefined) d.limitsMaxTrainers = p.limits.maxTrainers;
    if (p.limits.maxLessonSize !== undefined) d.limitsMaxLessonSize = p.limits.maxLessonSize;
  }
  if (p.billing) {
    if (p.billing.stripeCustomerId !== undefined) d.billingStripeCustomerId = p.billing.stripeCustomerId ?? null;
    if (p.billing.stripeSubscriptionId !== undefined) d.billingStripeSubscriptionId = p.billing.stripeSubscriptionId ?? null;
    if (p.billing.currentPeriodEnd !== undefined) d.billingCurrentPeriodEnd = p.billing.currentPeriodEnd ?? null;
  }
  if (p.botConfig !== undefined) d.botConfig = p.botConfig;
  return d;
};

async function findById(id) {
  return pgRowToDoc(await prisma().club.findUnique({ where: { id: String(id) } })) || null;
}

// { slug, status:'active' } — публичная витрина/окно входа.
async function findActiveBySlug(slug) {
  return pgRowToDoc(await prisma().club.findFirst({ where: { slug: String(slug).toLowerCase(), status: 'active' } })) || null;
}

// { slug } — ЛЮБОЙ статус (превью suspended-клуба владельцу/участнику).
async function findBySlug(slug) {
  return pgRowToDoc(await prisma().club.findUnique({ where: { slug: String(slug).toLowerCase() } })) || null;
}

// { _id, status:'active' }.
async function findActiveById(id) {
  return pgRowToDoc(await prisma().club.findFirst({ where: { id: String(id), status: 'active' } })) || null;
}

async function existsBySlug(slug) {
  return !!(await prisma().club.findUnique({ where: { slug: String(slug).toLowerCase() }, select: { id: true } }));
}

async function create(data) {
  const plan = data.plan || 'start';
  const limits = data.limits || limitsForPlan(plan);
  const row = await prisma().club.create({ data: { id: newId(), ...pgData({ ...data, plan, limits }) } });
  return pgRowToDoc(row);
}

// updateById(id, patch) -> обновлённый док | null. При смене plan пересчитываем limits.
async function updateById(id, patch = {}) {
  const p = { ...patch };
  if (p.plan !== undefined && p.limits === undefined) p.limits = limitsForPlan(p.plan);
  try { return pgRowToDoc(await prisma().club.update({ where: { id: String(id) }, data: pgData(p) })); }
  catch (e) { if (e.code === 'P2025') return null; throw e; }
}

module.exports = {
  findById, findActiveBySlug, findBySlug, findActiveById, existsBySlug, create, updateById,
  limitsForPlan, PLAN_LIMITS, _pgRowToDoc: pgRowToDoc,
};
