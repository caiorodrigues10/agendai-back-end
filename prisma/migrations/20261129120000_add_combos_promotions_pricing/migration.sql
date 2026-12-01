-- ─────────────────────────────────────────────────────────────────────────────
-- Combos & Promoções — motor de preço no servidor (Fase 1)
--
-- 100% ADITIVO:
--   · nenhuma coluna/tabela é removida;
--   · nenhum tipo de coluna existente é alterado;
--   · nenhuma linha é apagada ou reescrita.
--
-- A única relaxação é `vouchers.code` (NOT NULL → NULL): a promoção/cupom passa
-- a poder ser automática (sem código). NULL != NULL no Postgres, logo o
-- `UNIQUE (barbershop_id, code)` continua valendo para os cupons com código e
-- allows várias promoções automáticas por salão.
--
-- Modelos:
--   · `vouchers`       → entidade "Promoção" (cupom com ou sem código)
--   · `service_combos` → entidade "Combo" (já existia; ganhou validade,
--                         duração, desconto %, profissionais elegíveis e soft delete)
--   · `appointment_items` → NOVO: linhas do agendamento com snapshot de preço
--   · `appointments`   → colunas de snapshot (preço, desconto, combo, promoção)
-- ─────────────────────────────────────────────────────────────────────────────

-- ─── Enums ──────────────────────────────────────────────────────────────────
CREATE TYPE "PromotionState" AS ENUM ('DRAFT', 'ACTIVE', 'PAUSED');
CREATE TYPE "PromotionScope" AS ENUM ('SERVICES', 'CATEGORIES', 'COMBOS', 'ALL');
CREATE TYPE "PromotionChannel" AS ENUM ('PUBLIC', 'OWNER');

-- ─── vouchers (cupom/promoção) ──────────────────────────────────────────────
ALTER TABLE "vouchers" ALTER COLUMN "code" DROP NOT NULL;

ALTER TABLE "vouchers" ADD COLUMN "name" VARCHAR(100);
ALTER TABLE "vouchers" ADD COLUMN "scope" "PromotionScope";
ALTER TABLE "vouchers" ADD COLUMN "targetIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "vouchers" ADD COLUMN "stackable" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "vouchers" ADD COLUMN "state" "PromotionState";
ALTER TABLE "vouchers" ADD COLUMN "weekdays" INTEGER[] DEFAULT ARRAY[]::INTEGER[];
ALTER TABLE "vouchers" ADD COLUMN "startMinutes" INTEGER;
ALTER TABLE "vouchers" ADD COLUMN "endMinutes" INTEGER;
ALTER TABLE "vouchers" ADD COLUMN "firstAppointmentOnly" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "vouchers" ADD COLUMN "professionalIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "vouchers" ADD COLUMN "channels" "PromotionChannel"[] DEFAULT ARRAY[]::"PromotionChannel"[];
ALTER TABLE "vouchers" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "vouchers" ADD COLUMN "createdById" UUID;
ALTER TABLE "vouchers" ADD COLUMN "updatedById" UUID;

CREATE INDEX "vouchers_barbershopId_state_idx" ON "vouchers"("barbershopId", "state");

-- ─── voucher_usages (consumo/devolução) ─────────────────────────────────────
ALTER TABLE "voucher_usages" ADD COLUMN "cancelledAt" TIMESTAMP(3);
ALTER TABLE "voucher_usages" ADD COLUMN "promotionSnapshot" JSONB;
CREATE INDEX "voucher_usages_appointmentId_idx" ON "voucher_usages"("appointmentId");

-- ─── service_combos (combo) ─────────────────────────────────────────────────
ALTER TABLE "service_combos" ADD COLUMN "validFrom" TIMESTAMP(3);
ALTER TABLE "service_combos" ADD COLUMN "validUntil" TIMESTAMP(3);
ALTER TABLE "service_combos" ADD COLUMN "durationMinutes" INTEGER;
ALTER TABLE "service_combos" ADD COLUMN "discountPercent" REAL;
ALTER TABLE "service_combos" ADD COLUMN "eligibleProfessionalIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "service_combos" ADD COLUMN "deletedAt" TIMESTAMP(3);
ALTER TABLE "service_combos" ADD COLUMN "createdById" UUID;
ALTER TABLE "service_combos" ADD COLUMN "updatedById" UUID;

CREATE INDEX "service_combos_barbershopId_deletedAt_idx" ON "service_combos"("barbershopId", "deletedAt");

-- ─── appointments (snapshot de preço) ───────────────────────────────────────
ALTER TABLE "appointments" ADD COLUMN "listPrice" REAL;
ALTER TABLE "appointments" ADD COLUMN "discountAmount" REAL;
ALTER TABLE "appointments" ADD COLUMN "totalPrice" REAL;
ALTER TABLE "appointments" ADD COLUMN "comboId" UUID;
ALTER TABLE "appointments" ADD COLUMN "comboName" VARCHAR(120);
ALTER TABLE "appointments" ADD COLUMN "promotionId" UUID;
ALTER TABLE "appointments" ADD COLUMN "promotionName" VARCHAR(120);
ALTER TABLE "appointments" ADD COLUMN "promotionCode" VARCHAR(30);
ALTER TABLE "appointments" ADD COLUMN "promotionRule" JSONB;
ALTER TABLE "appointments" ADD COLUMN "pricingSnapshot" JSONB;

ALTER TABLE "appointments" ADD CONSTRAINT "appointments_comboId_fkey"
  FOREIGN KEY ("comboId") REFERENCES "service_combos"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "appointments" ADD CONSTRAINT "appointments_promotionId_fkey"
  FOREIGN KEY ("promotionId") REFERENCES "vouchers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── appointment_items (novo) ───────────────────────────────────────────────
CREATE TABLE "appointment_items" (
  "id" UUID NOT NULL,
  "appointmentId" UUID NOT NULL,
  "barbershopId" UUID NOT NULL,
  "kind" VARCHAR(20) NOT NULL,
  "serviceId" UUID,
  "comboId" UUID,
  "name" VARCHAR(120) NOT NULL,
  "unitListPrice" REAL NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 1,
  "listPrice" REAL NOT NULL,
  "discountAmount" REAL NOT NULL DEFAULT 0,
  "finalPrice" REAL NOT NULL,
  "durationMinutes" INTEGER NOT NULL DEFAULT 0,
  "promotionId" UUID,
  "promotionName" VARCHAR(120),
  "promotionCode" VARCHAR(30),
  "promotionRule" JSONB,
  "commissionPercent" REAL,
  "commissionAmount" REAL,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "appointment_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "appointment_items_appointmentId_idx" ON "appointment_items"("appointmentId");
CREATE INDEX "appointment_items_barbershopId_idx" ON "appointment_items"("barbershopId");
CREATE INDEX "appointment_items_comboId_idx" ON "appointment_items"("comboId");
CREATE INDEX "appointment_items_promotionId_idx" ON "appointment_items"("promotionId");

ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_appointmentId_fkey"
  FOREIGN KEY ("appointmentId") REFERENCES "appointments"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_barbershopId_fkey"
  FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_serviceId_fkey"
  FOREIGN KEY ("serviceId") REFERENCES "services"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_comboId_fkey"
  FOREIGN KEY ("comboId") REFERENCES "service_combos"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "appointment_items" ADD CONSTRAINT "appointment_items_promotionId_fkey"
  FOREIGN KEY ("promotionId") REFERENCES "vouchers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
