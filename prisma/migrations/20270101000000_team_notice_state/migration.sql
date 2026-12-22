ALTER TABLE "appointments" ADD COLUMN IF NOT EXISTS "teamNotice" JSONB;

-- Já avisados pela versão anterior: não repetir, mas acompanhar remarcação e cancelamento.
UPDATE "appointments"
SET "teamNotice" = jsonb_build_object('legacy', true, 'slot', to_char("date", 'YYYY-MM-DD') || ' ' || "time")
WHERE "teamReminderSentAt" IS NOT NULL AND "teamNotice" IS NULL;

-- Cancelamentos antigos não geram aviso retroativo.
UPDATE "appointments" SET "teamNotice" = '{"skipCancel": true}'::jsonb
WHERE "status" = 'CANCELLED' AND "teamNotice" IS NULL;
