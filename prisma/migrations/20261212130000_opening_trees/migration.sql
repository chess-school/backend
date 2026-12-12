-- Три дерева вариантов (мастера / онлайн / игрок) и фильтр по рейтингу.
-- games: источник, рейтинги, дата, турнир и нормализованная строка ходов для поиска по префиксу.
ALTER TABLE "games"
  ADD COLUMN "source" TEXT,
  ADD COLUMN "whiteElo" INTEGER,
  ADD COLUMN "blackElo" INTEGER,
  ADD COLUMN "date" TEXT,
  ADD COLUMN "event" TEXT,
  ADD COLUMN "sans" TEXT;

-- Партии позиции: source = ? AND sans LIKE 'e4 c5 %'.
CREATE INDEX IF NOT EXISTS "games_source_sans_idx" ON "games" ("source", "sans" text_pattern_ops);
-- Поиск игрока по началу имени без учёта регистра.
CREATE INDEX IF NOT EXISTS "games_white_lower_idx" ON "games" (lower("white") text_pattern_ops);
CREATE INDEX IF NOT EXISTS "games_black_lower_idx" ON "games" (lower("black") text_pattern_ops);

-- Старое единое дерево (positions, ключ = FEN) заменяется деревом по базам и корзинам рейтинга.
DROP TABLE IF EXISTS "positions";

CREATE TABLE "opening_stats" (
    "fen" TEXT NOT NULL,
    "db" TEXT NOT NULL,
    "bucket" INTEGER NOT NULL,
    "t" INTEGER NOT NULL,
    "m" JSONB NOT NULL,
    CONSTRAINT "opening_stats_pkey" PRIMARY KEY ("fen", "db", "bucket")
);
