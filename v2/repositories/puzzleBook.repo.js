// Слой хранения задачников (PuzzleBook) в PostgreSQL (домен Content).
//
// exercises лежит одним Json-массивом, поэтому правки элемента = read-modify-write.
// Наружу — историческая форма документа, + выделенные методы-мутаторы.
// Кросс-ссылки (club/createdBy/allowed*) — app-join.

const prisma = require('../lib/prisma');
const { newId } = require('../lib/id');

// Дефолты настроек решения (раньше — SolveSettingsSchema в Mongoose-модели):
// пустой/отсутствующий объект => строгий режим.
const SOLVE_DEFAULTS = Object.freeze({
  hintsEnabled: true, hintUnlockMinutes: 10, hintUnlockMistakes: 5, allowShowSolution: false, showPlayerNames: true,
});

// Нормализация нового упражнения (раньше — ExerciseSchema: _id сабдока, trim, дефолты).
const normalizeExercise = (e) => ({
  ...e,
  _id: e._id ? String(e._id) : newId(),
  ...(typeof e.title === 'string' ? { title: e.title.trim() } : {}),
  ...(typeof e.fen === 'string' ? { fen: e.fen.trim() } : {}),
  comment: e.comment ?? '',
  hint: e.hint ?? '',
  solution: e.solution ?? '',
  rating: e.rating ?? 1500,
  ratingAttempts: e.ratingAttempts ?? 0,
});

const pgRowToDoc = (r) => r && ({
  _id: r.id,
  club: r.clubId ?? undefined,
  title: r.title,
  description: r.description ?? '',
  createdBy: r.createdById,
  solveSettings: { ...SOLVE_DEFAULTS, ...(r.solveSettings || {}) },
  status: r.status,
  visibility: r.visibility,
  allowedUsers: r.allowedUserIds || [],
  allowedGroups: r.allowedGroupIds || [],
  isArchived: r.isArchived,
  source: { taskId: r.sourceTaskId ?? undefined, importedChapters: r.sourceImportedChapters || [] },
  exercises: r.exercises || [],
  createdAt: r.createdAt,
  updatedAt: r.updatedAt,
});

/** Задачник по id (или null). select — проекция (игнорируется, отдаём полный документ). */
async function findById(id, { select } = {}) {
  return pgRowToDoc(await prisma().puzzleBook.findUnique({ where: { id: String(id) } })) || null;
}

/** Задачник по source.taskId (или null). */
async function findByTaskId(taskId) {
  return pgRowToDoc(await prisma().puzzleBook.findUnique({ where: { sourceTaskId: String(taskId) } })) || null;
}

/** Создать задачник. При гонке по sourceTaskId бросает ошибку с code 11000 (контракт контроллера). */
async function create(data) {
  try {
    const row = await prisma().puzzleBook.create({ data: {
      id: newId(),
      clubId: data.club != null ? String(data.club) : null,
      title: typeof data.title === 'string' ? data.title.trim() : data.title,
      description: data.description || '',
      createdById: String(data.createdBy),
      status: data.status || 'draft',
      visibility: data.visibility || 'draft',
      allowedUserIds: (data.allowedUsers || []).map(String),
      allowedGroupIds: (data.allowedGroups || []).map(String),
      isArchived: !!data.isArchived,
      sourceTaskId: data.source?.taskId ?? null,
      sourceImportedChapters: data.source?.importedChapters || [],
      exercises: (data.exercises || []).map(normalizeExercise),
      solveSettings: data.solveSettings ?? undefined,
    } });
    return pgRowToDoc(row);
  } catch (e) { if (e.code === 'P2002') { const err = new Error('dup'); err.code = 11000; throw err; } throw e; }
}

/** Атомарно добавить главу (если её ещё нет в importedChapters): exercises += each, chapters += filename. */
async function addChapter(bookId, filename, exercises) {
  const row = await prisma().puzzleBook.findUnique({ where: { id: String(bookId) } });
  if (!row || (row.sourceImportedChapters || []).includes(filename)) return null;
  // _id упражнения генерим сами (по нему ищут упражнение) + дефолты полей.
  const withIds = exercises.map(normalizeExercise);
  const updated = await prisma().puzzleBook.update({
    where: { id: String(bookId) },
    data: {
      exercises: [...(row.exercises || []), ...withIds],
      sourceImportedChapters: [...(row.sourceImportedChapters || []), filename],
    },
  });
  return pgRowToDoc(updated);
}

// Поля, которые разрешено менять в updateBook.
const BOOK_SETTABLE = ['title', 'description', 'status', 'visibility', 'allowedUsers', 'allowedGroups', 'isArchived', 'solveSettings'];

/** Частичное обновление полей задачника (patch — подмножество BOOK_SETTABLE). Возвращает lean-док. */
async function updateFields(id, patch) {
  const data = {};
  for (const k of BOOK_SETTABLE) {
    if (patch[k] === undefined) continue;
    if (k === 'allowedUsers') data.allowedUserIds = (patch[k] || []).map(String);
    else if (k === 'allowedGroups') data.allowedGroupIds = (patch[k] || []).map(String);
    else data[k] = patch[k];
  }
  const row = await prisma().puzzleBook.update({ where: { id: String(id) }, data });
  return pgRowToDoc(row);
}

/** Одно упражнение книги (для серверной валидации fen/solution) или null. */
async function getExercise(bookId, exerciseId) {
  const row = await prisma().puzzleBook.findUnique({ where: { id: String(bookId) } });
  const ex = row && (row.exercises || []).find((e) => String(e._id) === String(exerciseId));
  return ex || null;
}

/** Правка полей одного упражнения (fields — { title?, fen?, comment?, hint?, solution? }).
 *  Возвращает { book:{_id,title,status}, exercise } или null, если книги/упражнения нет. */
async function updateExerciseFields(bookId, exerciseId, fields) {
  const row = await prisma().puzzleBook.findUnique({ where: { id: String(bookId) } });
  if (!row) return null;
  const exercises = row.exercises || [];
  const idx = exercises.findIndex((e) => String(e._id) === String(exerciseId));
  if (idx === -1) return null;
  exercises[idx] = { ...exercises[idx], ...fields };
  const updated = await prisma().puzzleBook.update({ where: { id: String(bookId) }, data: { exercises } });
  return { book: { _id: updated.id, title: updated.title, status: updated.status }, exercise: exercises[idx] };
}

/** Установить рейтинг упражнения (+1 к ratingAttempts). Module 4. */
async function setExerciseRating(bookId, exerciseId, newRating) {
  const row = await prisma().puzzleBook.findUnique({ where: { id: String(bookId) } });
  if (!row) return;
  const exercises = row.exercises || [];
  const idx = exercises.findIndex((e) => String(e._id) === String(exerciseId));
  if (idx === -1) return;
  exercises[idx] = { ...exercises[idx], rating: newRating, ratingAttempts: (exercises[idx].ratingAttempts || 0) + 1 };
  await prisma().puzzleBook.update({ where: { id: String(bookId) }, data: { exercises } });
}

/**
 * Список задачников для getBooks. access — семантика доступа:
 *   { isStaff:true } (видит все) | { isStaff:false, userId, groupIds }.
 * club — ограничение по клубу (строка) или null. Возвращает проекцию без тел упражнений.
 */
async function listBooks(access, club) {
  const toCard = (b) => ({
    _id: b._id, title: b.title, description: b.description, status: b.status, visibility: b.visibility,
    isArchived: b.isArchived,
    allowedUsersCount: (b.allowedUsers || []).length,
    allowedGroupsCount: (b.allowedGroups || []).length,
    createdAt: b.createdAt, updatedAt: b.updatedAt,
    exercisesCount: (b.exercises || []).length,
  });

  const where = {};
  if (club) where.clubId = String(club);
  if (!access.isStaff) {
    const uid = String(access.userId);
    const gids = (access.groupIds || []).map(String);
    where.AND = [{ OR: [
      { status: 'published', visibility: { notIn: ['private', 'group'] }, isArchived: false },
      { visibility: 'public', isArchived: false },
      { visibility: 'private', allowedUserIds: { has: uid }, isArchived: false },
      { visibility: 'group', allowedGroupIds: { hasSome: gids.length ? gids : ['__none__'] }, isArchived: false },
    ] }];
  }
  const rows = await prisma().puzzleBook.findMany({ where, orderBy: { createdAt: 'desc' } });
  return rows.map(pgRowToDoc).map(toCard);
}

module.exports = {
  findById, findByTaskId, create, addChapter, updateFields, getExercise,
  updateExerciseFields, setExerciseRating, listBooks,
  _pgRowToDoc: pgRowToDoc,
};
