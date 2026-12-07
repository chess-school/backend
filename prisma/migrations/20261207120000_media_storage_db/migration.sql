-- MongoDB удалён: драйвер хранилища «байты в БД» теперь пишет в таблицу mediablobs (Postgres).
ALTER TYPE "MediaStorage" RENAME VALUE 'mongo' TO 'db';
ALTER TABLE "mediaassets" ALTER COLUMN "storage" SET DEFAULT 'db';
