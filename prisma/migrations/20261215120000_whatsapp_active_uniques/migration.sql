-- Unicidades parciais dos bots de WhatsApp (P2):
--  * no máximo UMA conversa ACTIVE por (salão, telefone) no atendente de IA;
--  * no máximo UM vínculo ativo por (telefone, salão) no bot do dono.
-- Índices parciais não são expressáveis no schema.prisma do Prisma 6 —
-- `prisma migrate diff` a partir do schema_datamodel os trataria como
-- drift; não removê-los sem substituir a garantia no código.

-- Dedupe prévio (determinístico): mantém a conversa ACTIVE mais recente e
-- fecha as mais antigas do mesmo par.
UPDATE "ai_conversations" c
SET "status" = 'CLOSED', "endedAt" = COALESCE("endedAt", NOW())
WHERE c."status" = 'ACTIVE'
  AND EXISTS (
    SELECT 1 FROM "ai_conversations" n
    WHERE n."barbershopId" = c."barbershopId"
      AND n."normalizedPhone" = c."normalizedPhone"
      AND n."status" = 'ACTIVE'
      AND (n."startedAt" > c."startedAt"
           OR (n."startedAt" = c."startedAt" AND n."id" > c."id"))
  );

-- Dedupe prévio: mantém o vínculo ativo mais antigo do par e revoga os demais.
UPDATE "owner_bot_links" l
SET "revokedAt" = NOW()
WHERE l."revokedAt" IS NULL
  AND EXISTS (
    SELECT 1 FROM "owner_bot_links" o
    WHERE o."normalizedPhone" = l."normalizedPhone"
      AND o."barbershopId" = l."barbershopId"
      AND o."revokedAt" IS NULL
      AND (o."linkedAt" < l."linkedAt"
           OR (o."linkedAt" = l."linkedAt" AND o."id" < l."id"))
  );

CREATE UNIQUE INDEX IF NOT EXISTS "ai_conversations_active_phone_key"
  ON "ai_conversations" ("barbershopId", "normalizedPhone")
  WHERE "status" = 'ACTIVE';

CREATE UNIQUE INDEX IF NOT EXISTS "owner_bot_links_active_phone_shop_key"
  ON "owner_bot_links" ("normalizedPhone", "barbershopId")
  WHERE "revokedAt" IS NULL;
