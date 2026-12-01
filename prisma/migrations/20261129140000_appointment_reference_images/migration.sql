-- ─────────────────────────────────────────────────────────────────────────────
-- Imagens de referência do agendamento (LGPD)
--
-- 100% ADITIVO:
--   · nenhuma coluna/tabela é removida;
--   · nenhum tipo de coluna existente é alterado;
--   · nenhuma linha é apagada ou reescrita.
--
-- Objetivo:
--   · `appointment_reference_images` → NOVO: imagens anexadas ao agendamento
--     (unha, cabelo, pet, veículo, foto do problema). O banco guarda SOMENTE o
--     `publicId` do Cloudinary — nunca uma URL. O asset fica privado
--     (`type: authenticated`) e a leitura devolve URL assinada de curta duração.
--   · `barbershops.referenceImagesEnabled` → chave do dono (NULL = herda o
--     padrão do segmento; TRUE/FALSE = decisão explícita).
--
-- Isolamento multi-tenant: a tabela tem `barbershopId` direto e recebe RLS
-- com o padrão canônico do repo (`tenant_isolation` + `FORCE`), idêntico ao
-- de `appointments` (`20260827190000_fix_rls_unset_guc`) e ao de
-- `service_combos`/`appointment_items` (`20261129130000_offers_rls`):
--   · GUC vazio ('') → libera (conexão interna: login, público, crons,
--     MASTER_ADMIN — por design);
--   · GUC preenchido → só as linhas do salão ativo;
--   · `NULLIF` evita o cast de ''::uuid quando os dois ramos do OR são
--     avaliados;
--   · sem `WITH CHECK` explícito → o Postgres reusa o `USING`.
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── Enums ──────────────────────────────────────────────────────────────────
CREATE TYPE "ReferenceImageStatus" AS ENUM ('PENDING', 'ATTACHED', 'DELETED');

-- ─── barbershops (chave do dono) ─────────────────────────────────────────────
ALTER TABLE "barbershops" ADD COLUMN "referenceImagesEnabled" BOOLEAN;

-- ─── appointment_reference_images ───────────────────────────────────────────
CREATE TABLE "appointment_reference_images" (
    "id" UUID NOT NULL,
    "appointmentId" UUID,
    "barbershopId" UUID NOT NULL,
    "publicId" VARCHAR(300) NOT NULL,
    "caption" VARCHAR(140),
    "width" INTEGER NOT NULL DEFAULT 0,
    "height" INTEGER NOT NULL DEFAULT 0,
    "bytes" INTEGER NOT NULL DEFAULT 0,
    "format" VARCHAR(10) NOT NULL,
    "status" "ReferenceImageStatus" NOT NULL DEFAULT 'PENDING',
    "uploadedBy" VARCHAR(20) NOT NULL DEFAULT 'PUBLIC',
    "uploadSessionId" UUID,
    "uploadPhone" VARCHAR(20),
    "uploadTokenHash" VARCHAR(64),
    "expiresAt" TIMESTAMP(3),
    "deletedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "appointment_reference_images_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "appointment_reference_images_appointmentId_idx" ON "appointment_reference_images"("appointmentId");
CREATE INDEX "appointment_reference_images_barbershopId_status_idx" ON "appointment_reference_images"("barbershopId", "status");
CREATE INDEX "appointment_reference_images_barbershopId_deletedAt_idx" ON "appointment_reference_images"("barbershopId", "deletedAt");
CREATE INDEX "appointment_reference_images_expiresAt_idx" ON "appointment_reference_images"("expiresAt");
CREATE INDEX "appointment_reference_images_uploadSessionId_idx" ON "appointment_reference_images"("uploadSessionId");

ALTER TABLE "appointment_reference_images"
    ADD CONSTRAINT "appointment_reference_images_appointmentId_fkey"
    FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "appointment_reference_images"
    ADD CONSTRAINT "appointment_reference_images_barbershopId_fkey"
    FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- ─── RLS (padrão canônico do repo) ──────────────────────────────────────────
ALTER TABLE "appointment_reference_images" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "appointment_reference_images" FORCE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT (EXISTS (
    SELECT 1 FROM pg_policies
     WHERE tablename = 'appointment_reference_images' AND policyname = 'tenant_isolation'
  )) THEN
    CREATE POLICY "tenant_isolation" ON "appointment_reference_images" USING (
      COALESCE(current_setting('app.current_barbershop_id', true), '') = ''
      OR "barbershopId" = NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid
    );
  END IF;
END $$;

-- ─── Grants: acesso exclusivo via Fastify (papel restrito) ─────────────────
-- Remove grants diretos; a API conecta com o papel `agendai` (superuser/
-- BYPASSRLS em dev) e o isolamento real é o `where` da aplicação + RLS em
-- produção com papel não-bypass.
REVOKE ALL ON "appointment_reference_images" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "appointment_reference_images" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "appointment_reference_images" FROM authenticated;
  END IF;
END $$;
