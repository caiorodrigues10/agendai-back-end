ALTER TABLE "tax_invoice_settings" ADD COLUMN "municipalServiceCode" VARCHAR(20);
ALTER TABLE "tax_invoices" ADD COLUMN "cancellationXmlContent" TEXT;
