-- Ordem manual da equipe (arrastar cards no painel). Membro novo nasce com valor alto e entra no fim da lista.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "staffOrder" INTEGER NOT NULL DEFAULT 1000000;

-- Mantém a ordem atual (data de cadastro) como ponto de partida em cada salão.
WITH ranked AS (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY "barbershopId" ORDER BY "createdAt" ASC, id ASC) - 1 AS pos
  FROM "users"
  WHERE "barbershopId" IS NOT NULL
)
UPDATE "users" u SET "staffOrder" = ranked.pos FROM ranked WHERE u.id = ranked.id;
