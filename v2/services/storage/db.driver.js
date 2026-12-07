// services/storage/db.driver.js — драйвер хранилища «байты в PostgreSQL» (по умолчанию).
// Пишет/читает/удаляет строки mediablobs. Публичная ссылка указывает на наш отдающий роут
// GET /api/v2/site/media/file/<key>. Базовый префикс можно переопределить через MEDIA_PUBLIC_BASE
// (напр., абсолютный https://chess.motorcycles/api/v2/site/media/file) — иначе относительный путь,
// который корректно резолвится, когда SPA и API на одном домене (прод за nginx).
const mediaRepo = require('../../repositories/media.repo');

const base = () => (process.env.MEDIA_PUBLIC_BASE || '/api/v2/site/media/file').replace(/\/+$/, '');

const put = async ({ key, body, contentType, club }) => {
  await mediaRepo.putBlob({ key, club, contentType, data: body });
  return { url: `${base()}/${key}` };
};

const remove = (keys) => mediaRepo.removeBlobs(keys);

const read = (key) => mediaRepo.readBlob(key);

module.exports = { name: 'db', put, remove, read };
