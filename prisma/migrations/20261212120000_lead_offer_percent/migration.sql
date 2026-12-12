-- Снимок процента скидки в заявке (offerKind = discount): клуб видит, на какую скидку откликнулись.
ALTER TABLE "leads" ADD COLUMN "offerPercent" INTEGER;
