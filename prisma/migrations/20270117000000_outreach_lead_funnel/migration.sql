-- Funil de contatos: nível e sinais de cada número.
ALTER TABLE "outreach_leads"
  ADD COLUMN "score" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "signals" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

UPDATE "outreach_leads" SET "signals" = ARRAY[CASE
  WHEN "source" LIKE 'OpenStreetMap%' THEN 'osm'
  WHEN "source" = 'Receita Federal' THEN 'receita'
  WHEN "source" = 'Overture Maps' THEN 'overture'
  WHEN "source" = 'Site do salão' THEN 'site'
  ELSE 'manual' END];

UPDATE "outreach_leads" SET "score" = CASE
  WHEN "signals" && ARRAY['site','manual'] THEN 3
  WHEN "signals" && ARRAY['osm','overture'] THEN 2
  ELSE 1 END;

CREATE INDEX "outreach_leads_category_status_score_idx" ON "outreach_leads" ("category", "status", "score");
