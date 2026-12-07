// Слой хранения пользователей (Prisma-модель User, таблица users) в PostgreSQL (домен Identity).
//
// Репозиторий отдаёт данные в исторической форме документа TestUser
// ({ _id, uuid, firstName, lastName, email, phone, avatarUrl, emailVerified, roles,
//    ratings:{ bullet:{rating,rd,vol,games}, blitz, rapid, classical },
//    puzzleRating, puzzleRatingGames, createdAt, updatedAt, ... }),
// чтобы контракт контроллеров/фронта не менялся.
//
// Секреты (password/verificationToken/sessionTokenVersion) НЕ попадают в «публичный»
// документ — они доступны только через явные auth-методы (*ForAuth, *VerificationToken).
// Здесь же инкапсулировано поведение прежней Mongoose-схемы:
//   - bcrypt-хеширование пароля (был pre-save хук) и comparePassword (был метод модели);
//   - нормализация email (trim + lowercase), trim для phone/avatarUrl;
//   - uuid генерирует БД (@default(uuid())), дефолты ролей/рейтингов — тоже в схеме Prisma.

const bcrypt = require('bcrypt');
const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

const SPEEDS = ['bullet', 'blitz', 'rapid', 'classical'];
const BCRYPT_ROUNDS = 10;

// Нормализация как в прежней схеме: email — trim+lowercase; phone/avatarUrl — trim.
const normEmail = (email) => String(email).trim().toLowerCase();
const trimOpt = (v) => (typeof v === 'string' ? v.trim() : v);

// --- мапперы PG-строка -> форма документа ---

// Вложенный объект рейтингов из 16 уплощённых колонок.
const pgRatings = (r) => SPEEDS.reduce((acc, s) => {
  const cap = s[0].toUpperCase() + s.slice(1);
  acc[s] = {
    rating: r[`${s}Rating`],
    rd: r[`${s}Rd`],
    vol: r[`${s}Vol`],
    games: r[`${s}Games`],
  };
  return acc;
}, {});

// Публичный документ (без секретов) — то, что раньше отдавали .select('-password ...').
const pgRowToDoc = (r) => r && {
  _id: r.id,
  uuid: r.uuid,
  firebaseUID: r.firebaseUID ?? undefined,
  firstName: r.firstName,
  lastName: r.lastName,
  avatarUrl: r.avatarUrl ?? undefined,
  email: r.email,
  phone: r.phone ?? undefined,
  emailVerified: r.emailVerified,
  roles: r.roles,
  ratings: pgRatings(r),
  puzzleRating: r.puzzleRating,
  puzzleRatingGames: r.puzzleRatingGames,
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
};

// Auth-документ — публичный + секреты (для логина/верификации/сессии).
const pgRowToAuth = (r) => r && {
  ...pgRowToDoc(r),
  password: r.password,
  verificationToken: r.verificationToken ?? undefined,
  sessionTokenVersion: r.sessionTokenVersion,
};

// speed -> объект данных для Prisma-апдейта рейтинга (set 3 поля + inc games).
const pgRatingUpdate = (speed, { rating, rd, vol }) => ({
  [`${speed}Rating`]: rating,
  [`${speed}Rd`]: rd,
  [`${speed}Vol`]: vol,
  [`${speed}Games`]: { increment: 1 },
});

// =====================================================================
//  Чтения (публичный документ, без секретов)
// =====================================================================

async function findById(id, { select } = {}) {
  const r = await prisma().user.findUnique({ where: { id: String(id) } });
  return pgRowToDoc(r) || null;
}

async function findByUuid(uuid, { select } = {}) {
  const r = await prisma().user.findUnique({ where: { uuid: String(uuid) } });
  return pgRowToDoc(r) || null;
}

async function findByEmail(email) {
  const norm = normEmail(email);
  const r = await prisma().user.findUnique({ where: { email: norm } });
  return pgRowToDoc(r) || null;
}

// Список по массиву _id, отсортирован по фамилии/имени (как в чате/расписании).
async function findByIdList(ids) {
  const list = (ids || []).map(String);
  const rows = await prisma().user.findMany({
    where: { id: { in: list } },
    orderBy: [{ lastName: 'asc' }, { firstName: 'asc' }],
  });
  return rows.map(pgRowToDoc);
}

// Карточка пользователя: _id + выбранные поля (аналог populate('<ref>', '<fields>')).
// Отсутствующие поля кладём как null (прежняя форма populate).
function pickUser(u, fields) {
  if (!u) return null;
  const card = { _id: u._id };
  for (const f of fields) card[f] = u[f] ?? null;
  return card;
}

// Батч-джойн: Map<idString, карточка> по массиву id. Прикладная замена Mongoose populate
// на поле со ссылкой на пользователя.
async function userCardMap(ids, fields) {
  const list = [...new Set((ids || []).filter(Boolean).map(String))];
  if (!list.length) return new Map();
  const users = await findByIdList(list);
  return new Map(users.map((u) => [String(u._id), pickUser(u, fields)]));
}

async function findByEmailList(emails) {
  const list = (emails || []).map(normEmail);
  const rows = await prisma().user.findMany({ where: { email: { in: list } } });
  return rows.map(pgRowToDoc);
}

// Поиск по словам имени (каталог тренеров): каждое слово — в firstName ИЛИ lastName.
async function findByNameWords(words, { limit = 200 } = {}) {
  const terms = (words || []).map((w) => String(w)).filter(Boolean);
  if (!terms.length) return [];
  const rows = await prisma().user.findMany({
    where: {
      AND: terms.map((w) => ({
        OR: [
          { firstName: { contains: w, mode: 'insensitive' } },
          { lastName: { contains: w, mode: 'insensitive' } },
        ],
      })),
    },
    take: limit,
  });
  return rows.map(pgRowToDoc);
}

async function findAdmins() {
  const rows = await prisma().user.findMany({ where: { roles: { has: 'ADMIN' } } });
  return rows.map(pgRowToDoc);
}

// Построить where из {uuid, email(подстрока, i), role} — общая часть find+count.
const pgListWhere = ({ uuid, email, role }) => ({
  ...(uuid ? { uuid } : {}),
  ...(email ? { email: { contains: String(email).slice(0, 100), mode: 'insensitive' } } : {}),
  ...(role ? { roles: { has: role } } : {}),
});

// Админский список с пагинацией (новые сверху).
async function findMany(filter = {}, { skip = 0, limit = 20 } = {}) {
  const rows = await prisma().user.findMany({
    where: pgListWhere(filter),
    orderBy: { createdAt: 'desc' },
    skip,
    take: limit,
  });
  return rows.map(pgRowToDoc);
}

async function count(filter = {}) {
  return prisma().user.count({ where: pgListWhere(filter) });
}

async function existsById(id) {
  return !!(await prisma().user.findUnique({ where: { id: String(id) }, select: { id: true } }));
}

// =====================================================================
//  Аутентификация и сессия
// =====================================================================

async function findByEmailForAuth(email) {
  const norm = normEmail(email);
  const r = await prisma().user.findUnique({ where: { email: norm } });
  return pgRowToAuth(r) || null;
}

async function findByIdForAuth(id) {
  const r = await prisma().user.findUnique({ where: { id: String(id) } });
  return pgRowToAuth(r) || null;
}

async function findByVerificationToken(token) {
  const r = await prisma().user.findFirst({ where: { verificationToken: String(token) } });
  return pgRowToAuth(r) || null;
}

// Сравнение пароля (bcrypt) с auth-документом (бывший метод модели comparePassword).
async function comparePassword(authDoc, plain) {
  if (!authDoc || !authDoc.password) return false;
  return bcrypt.compare(plain, authDoc.password);
}

// Создание пользователя. Пароль хешируется здесь (бывший pre-save хук модели).
async function create(data) {
  const email = normEmail(data.email);
  const row = await prisma().user.create({
    data: {
      id: newId(),
      firstName: data.firstName,
      lastName: data.lastName,
      email,
      password: await bcrypt.hash(data.password, BCRYPT_ROUNDS),
      roles: data.roles || ['USER'],
      ...(data.avatarUrl !== undefined ? { avatarUrl: trimOpt(data.avatarUrl) } : {}),
      ...(data.phone !== undefined ? { phone: trimOpt(data.phone) } : {}),
      ...(data.firebaseUID !== undefined ? { firebaseUID: data.firebaseUID } : {}),
      ...(data.verificationToken !== undefined ? { verificationToken: data.verificationToken } : {}),
      ...(data.emailVerified !== undefined ? { emailVerified: data.emailVerified } : {}),
    },
  });
  return pgRowToDoc(row);
}

// Инкремент версии сессии (ревокация старых токенов). -> новое значение.
async function incrementSessionTokenVersion(id) {
  const r = await prisma().user.update({
    where: { id: String(id) },
    data: { sessionTokenVersion: { increment: 1 } },
  });
  return r.sessionTokenVersion;
}

// Отсутствующий пользователь — no-op (updateMany не бросает P2025).
async function markEmailVerified(id) {
  await prisma().user.updateMany({
    where: { id: String(id) },
    data: { emailVerified: true, verificationToken: null },
  });
}

async function setVerificationToken(id, token) {
  await prisma().user.updateMany({ where: { id: String(id) }, data: { verificationToken: String(token) } });
}

async function updatePassword(id, plain) {
  await prisma().user.updateMany({
    where: { id: String(id) },
    data: { password: await bcrypt.hash(plain, BCRYPT_ROUNDS) },
  });
}

// =====================================================================
//  Профиль и роли
// =====================================================================

// Частичное обновление профиля по _id. undefined-поля пропускаются,
// null в phone -> очистка. -> публичный документ.
async function updateProfile(id, { firstName, lastName, phone } = {}) {
  const data = {};
  if (firstName !== undefined) data.firstName = firstName;
  if (lastName !== undefined) data.lastName = lastName;
  if (phone !== undefined) data.phone = trimOpt(phone); // null очищает
  try {
    const row = await prisma().user.update({ where: { id: String(id) }, data });
    return pgRowToDoc(row);
  } catch (e) {
    if (e.code === 'P2025') return null; // запись не найдена
    throw e;
  }
}

// То же по uuid (student.service). -> публичный документ.
async function updateProfileByUuid(uuid, { firstName, lastName, phone } = {}) {
  const data = {};
  if (firstName !== undefined) data.firstName = firstName;
  if (lastName !== undefined) data.lastName = lastName;
  if (phone !== undefined) data.phone = trimOpt(phone);
  try {
    const row = await prisma().user.update({ where: { uuid: String(uuid) }, data });
    return pgRowToDoc(row);
  } catch (e) {
    if (e.code === 'P2025') return null; // запись не найдена
    throw e;
  }
}

async function updateRoles(id, roles) {
  const unique = [...new Set(roles)];
  await prisma().user.update({ where: { id: String(id) }, data: { roles: unique } });
  return unique;
}

async function addRole(id, role) {
  const r = await prisma().user.findUnique({ where: { id: String(id) }, select: { roles: true } });
  if (!r) return null;
  const next = [...new Set([...r.roles, role])];
  await prisma().user.update({ where: { id: String(id) }, data: { roles: next } });
  return next;
}

// =====================================================================
//  Рейтинги онлайн-партий (Glicko-2)
// =====================================================================

// -> { _id, ratings:{ bullet:{rating,rd,vol,games}, ... } } | null
async function findRatings(id) {
  const r = await prisma().user.findUnique({ where: { id: String(id) } });
  if (!r) return null;
  return { _id: r.id, ratings: pgRatings(r) };
}

// Атомарно: set rating/rd/vol + inc games на ratings.{speed}.
async function updateRatings(id, speed, { rating, rd, vol }) {
  await prisma().user.update({ where: { id: String(id) }, data: pgRatingUpdate(speed, { rating, rd, vol }) });
}

// =====================================================================
//  Рейтинг решения задач (Elo, Module 4)
// =====================================================================

async function findPuzzleRating(id) {
  const r = await prisma().user.findUnique({
    where: { id: String(id) },
    select: { puzzleRating: true, puzzleRatingGames: true },
  });
  return r || null;
}

// Атомарно: set puzzleRating + inc puzzleRatingGames.
async function updatePuzzleRating(id, newRating) {
  await prisma().user.update({
    where: { id: String(id) },
    data: { puzzleRating: newRating, puzzleRatingGames: { increment: 1 } },
  });
}

module.exports = {
  // чтения
  findById, findByUuid, findByEmail, findByIdList, findByEmailList,
  findByNameWords, findAdmins, findMany, count, existsById,
  // прикладной джойн (замена populate на ссылку → пользователь)
  pickUser, userCardMap,
  // auth/сессия
  findByEmailForAuth, findByIdForAuth, findByVerificationToken, comparePassword,
  create, incrementSessionTokenVersion, markEmailVerified, setVerificationToken, updatePassword,
  // профиль/роли
  updateProfile, updateProfileByUuid, updateRoles, addRole,
  // рейтинги
  findRatings, updateRatings, findPuzzleRating, updatePuzzleRating,
  _pgRowToDoc: pgRowToDoc, // для тестов/ETL
};
