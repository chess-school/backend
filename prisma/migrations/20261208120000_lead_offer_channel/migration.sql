-- Предложение клуба новичкам (настройки сайта) и удобный канал связи в заявке.
ALTER TABLE "sitesettings" ADD COLUMN "offer" JSONB;
ALTER TABLE "leads" ADD COLUMN "contactChannel" TEXT;
ALTER TABLE "leads" ADD COLUMN "offerKind" TEXT;
