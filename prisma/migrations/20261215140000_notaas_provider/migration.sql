-- Integração real com a Notaas (NFS-e). ADITIVA: só adiciona colunas, sem tocar em dados existentes.
ALTER TABLE "tax_invoice_settings"
  ADD COLUMN "notaasApiKeyEnc" TEXT;

ALTER TABLE "tax_invoices"
  ADD COLUMN "cancelRequestedAt" TIMESTAMP(3),
  ADD COLUMN "providerAttempt" INTEGER NOT NULL DEFAULT 1;
