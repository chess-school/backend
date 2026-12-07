// Генерация и проверка идентификаторов записей.
// Исторически id — 24-символьный hex в формате Mongo ObjectId (4 байта времени + 8 случайных).
// Формат сохранён: существующие id в БД, ссылки на фронте и валидация остаются совместимыми.
const crypto = require('crypto');

const ID_RE = /^[0-9a-f]{24}$/i;

/** Новый id: 8 hex — секунды Unix-времени, 16 hex — случайные байты. */
function newId() {
  const ts = Math.floor(Date.now() / 1000).toString(16).padStart(8, '0');
  return ts + crypto.randomBytes(8).toString('hex');
}

/** true, если значение похоже на id записи (24 hex). Заменяет mongoose.isValidObjectId. */
function isValidId(v) {
  return typeof v === 'string' ? ID_RE.test(v) : (v != null && ID_RE.test(String(v)));
}

/** Время создания, зашитое в id (аналог ObjectId#getTimestamp). */
function idTimestamp(id) {
  return new Date(parseInt(String(id).slice(0, 8), 16) * 1000);
}

module.exports = { newId, isValidId, idTimestamp };
