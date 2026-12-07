// Тестовая БД PostgreSQL для интеграционных тестов (заменяет mongodb-memory-server).
//
// Каждый тестовый файл (node --test запускает их в отдельных процессах, параллельно) получает
// СВОЮ схему itest_<pid> в базе из TEST_DATABASE_URL (или DATABASE_URL из .env), накатывает туда
// миграции Prisma и удаляет схему в конце. Так файлы не мешают друг другу и не трогают боевые таблицы.
//
// Использование:
//   const db = require('../helpers/pgTestDb');
//   test.before(async () => { await db.setup(); ... });   // ДО require репозиториев/роутов не обязательно:
//   test.after(async () => { await db.teardown(); ... }); // prisma-клиент создаётся лениво
//   await db.reset();  // очистить все таблицы между тестами (если нужно)
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '../..');
require('dotenv').config({ path: path.join(ROOT, '.env') });

const BASE = (process.env.TEST_DATABASE_URL || process.env.DATABASE_URL || '').replace(/\?.*$/, '');
const SCHEMA = `itest_${process.pid}`;

let prisma = null;

function urlFor(schema) {
  return `${BASE}?schema=${schema}&options=${encodeURIComponent(`-c search_path=${schema}`)}`;
}

async function setup() {
  if (!BASE) throw new Error('pgTestDb: задайте TEST_DATABASE_URL или DATABASE_URL');
  process.env.DATABASE_URL = urlFor(SCHEMA);
  process.env.PG_POOL_MAX = process.env.PG_POOL_MAX || '4';
  execFileSync(path.join(ROOT, 'node_modules/.bin/prisma'), ['migrate', 'deploy'], {
    cwd: ROOT,
    // Каждый файл мигрирует СВОЮ схему; глобальный advisory lock Prisma при параллельном
    // запуске node --test упирается в таймаут 10с (P1002) — для изолированных схем он не нужен.
    env: { ...process.env, PRISMA_SCHEMA_DISABLE_ADVISORY_LOCK: '1' },
    stdio: 'pipe',
  });
  prisma = require('../../v2/lib/prisma')();
  return prisma;
}

/** TRUNCATE всех таблиц схемы (кроме служебной _prisma_migrations). */
async function reset() {
  const rows = await prisma.$queryRawUnsafe(
    `SELECT tablename FROM pg_tables WHERE schemaname = $1 AND tablename <> '_prisma_migrations'`,
    SCHEMA,
  );
  if (!rows.length) return;
  const list = rows.map((r) => `"${SCHEMA}"."${r.tablename}"`).join(', ');
  await prisma.$executeRawUnsafe(`TRUNCATE ${list} RESTART IDENTITY CASCADE`);
}

async function teardown() {
  if (!prisma) return;
  try {
    await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  } finally {
    await prisma.$disconnect();
    prisma = null;
  }
}

module.exports = { setup, reset, teardown, get prisma() { return prisma; }, SCHEMA };
