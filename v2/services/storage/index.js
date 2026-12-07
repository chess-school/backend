// services/storage/index.js — абстракция хранилища файлов медиатеки (шаг 2 плана сайтов клубов).
//
// Два драйвера за единым интерфейсом:
//   • db (ПО УМОЛЧАНИЮ)    — байты в таблице mediablobs (PostgreSQL), отдача через GET /site/media/file/*.
//                            Работает сразу, без внешней инфраструктуры и без ключей.
//   • s3    — S3-совместимое хранилище (цель плана — Cloudflare R2: дёшево, за отдачу не платишь).
//             Включается переменными окружения; файлы отдаёт сам бакет/CDN.
//
// Так деплой не блокируется провиженом R2: сегодня работает на db, завтра выставили
// S3_* и STORAGE_DRIVER=s3 — новые загрузки уходят в R2 (старые db-ссылки продолжают жить).
//
// Интерфейс драйвера:
//   name                                   — 'db' | 's3'
//   put({ key, body, contentType, club })  → { url }   — сохранить объект, вернуть публичную ссылку
//   remove(keys: string[])                 → Promise    — удалить объекты по ключам (тихо к отсутствующим)
//   read(key)                              → { data, contentType } | null  — прочитать (только db)

const dbDriver = require('./db.driver');
const s3Driver = require('./s3.driver');

// Явный выбор через STORAGE_DRIVER; иначе — s3, если настроен бакет и ключи, иначе db.
const resolveDriverName = () => {
    const explicit = (process.env.STORAGE_DRIVER || '').toLowerCase().trim();
    if (explicit === 'db' || explicit === 's3') return explicit;
    if (process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY) return 's3';
    return 'db';
};

let cached = null;
const driver = () => {
    const name = resolveDriverName();
    if (!cached || cached.name !== name) {
        cached = name === 's3' ? s3Driver : dbDriver;
    }
    return cached;
};

module.exports = {
    driverName: () => driver().name,
    put: (args) => driver().put(args),
    remove: (keys) => driver().remove(keys),
    read: (key) => driver().read(key),
};
