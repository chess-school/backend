// Слой хранения платежей в PostgreSQL (Prisma).
// Чтения отдаются в исторической форме документа
// (поля _id, contract, amount, currency, status, createdAt).

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const pgRowToDoc = (r) => r && ({
  _id: r.id,
  club: r.clubId ?? undefined,
  user: r.userId,
  contract: r.contractId,
  amount: r.amount,
  currency: r.currency,
  paymentGateway: r.paymentGateway,
  gatewayTransactionId: r.gatewayTransactionId,
  receiptUrl: r.receiptUrl ?? undefined,
  status: r.status,
  metadata: r.metadata ?? undefined,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/**
 * Идемпотентная запись платежа Stripe.
 * @returns {{inserted:boolean, duplicateContract:boolean}}
 *   inserted          — создан новый платёж (для него и шлём PAYMENT_SUCCESSFUL);
 *   duplicateContract — по этому контракту платёж уже есть (другой id транзакции).
 */
async function upsertStripePayment(txnId, data) {
  const id = String(txnId);
  try {
    const existing = await prisma().payment.findUnique({ where: { gatewayTransactionId: id } });
    if (existing) return { inserted: false, duplicateContract: false };
    await prisma().payment.create({
      data: {
        id: newId(),
        gatewayTransactionId: id,
        userId: String(data.user),
        contractId: String(data.contract),
        clubId: data.club != null ? String(data.club) : null,
        amount: data.amount,
        currency: data.currency,
        paymentGateway: data.paymentGateway,
        status: data.status,
        receiptUrl: data.receiptUrl ?? null,
        metadata: data.metadata ?? null,
      },
    });
    return { inserted: true, duplicateContract: false };
  } catch (e) {
    // Гонка: параллельная вставка той же транзакции (gatewayTransactionId) или другого платежа по контракту.
    if (e.code === 'P2002') {
      const target = Array.isArray(e.meta?.target) ? e.meta.target.join(',') : String(e.meta?.target || '');
      return { inserted: false, duplicateContract: target.includes('contractId') };
    }
    throw e;
  }
}

/** Платежи по набору контрактов (contractIds — массив ObjectId/строк). */
async function findByContracts(contractIds) {
  const rows = await prisma().payment.findMany({
    where: { contractId: { in: contractIds.map(String) } },
    select: { id: true, contractId: true, amount: true, currency: true, status: true, createdAt: true },
  });
  return rows.map((r) => ({ _id: r.id, contract: r.contractId, amount: r.amount, currency: r.currency, status: r.status, createdAt: r.createdAt }));
}

/** Есть ли успешный платёж по контракту. */
async function existsSucceededForContract(contractId) {
  const row = await prisma().payment.findFirst({
    where: { contractId: String(contractId), status: 'succeeded' }, select: { id: true },
  });
  return !!row;
}

/** Платежи клуба (для дашборда владельца). */
async function findByClub(clubId) {
  const rows = await prisma().payment.findMany({
    where: { clubId: String(clubId) },
    select: { id: true, amount: true, currency: true, status: true },
  });
  return rows.map((r) => ({ _id: r.id, amount: r.amount, currency: r.currency, status: r.status }));
}

/** Удалить НЕуспешные платежи контракта (при удалении записи — успешные сохраняем). */
async function deleteUnsucceededForContract(contractId) {
  const res = await prisma().payment.deleteMany({
    where: { contractId: String(contractId), status: { not: 'succeeded' } },
  });
  return { deletedCount: res.count };
}

module.exports = {
  upsertStripePayment,
  findByContracts,
  existsSucceededForContract,
  findByClub,
  deleteUnsucceededForContract,
  _pgRowToDoc: pgRowToDoc,
};
