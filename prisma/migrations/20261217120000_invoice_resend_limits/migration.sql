-- Reenvio de nota fiscal (Fase 2): limite por nota e por canal em janela de 24 h.
-- Somente aditivo: novas colunas com default; RLS/políticas por barbershopId intactas.
ALTER TABLE "tax_invoices" ADD COLUMN "resendEmailCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "tax_invoices" ADD COLUMN "resendWhatsAppCount" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "tax_invoices" ADD COLUMN "resendWindowStartedAt" TIMESTAMP(3);
