-- Ajusta o módulo de notas fiscais ao contrato do front. ADITIVA: só adiciona colunas
-- e torna o documento do tomador opcional (consumidor final). Não mexe em dados existentes.
ALTER TABLE "tax_invoice_settings"
  ADD COLUMN "taxRegime" VARCHAR(30),
  ADD COLUMN "city" VARCHAR(80),
  ADD COLUMN "state" VARCHAR(2);

ALTER TABLE "tax_invoices"
  ALTER COLUMN "recipientDoc" DROP NOT NULL,
  ADD COLUMN "items" JSONB;
