-- Validade do certificado A1 enviado em TaxInvoiceSettings. ADITIVA: só adiciona coluna, sem tocar em dados existentes.
ALTER TABLE "tax_invoice_settings" ADD COLUMN "certificateExpiresAt" TIMESTAMP(3);
