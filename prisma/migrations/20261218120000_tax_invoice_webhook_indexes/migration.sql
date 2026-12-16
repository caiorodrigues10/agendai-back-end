-- Webhook da Notaas: localizar a nota por externalId e varrer pendentes (reconciliação).
-- Somente aditivo (índices); RLS/políticas por barbershopId intactas.
CREATE INDEX IF NOT EXISTS "tax_invoices_externalId_idx" ON "tax_invoices"("externalId");
CREATE INDEX IF NOT EXISTS "tax_invoices_status_updatedAt_idx" ON "tax_invoices"("status", "updatedAt");
