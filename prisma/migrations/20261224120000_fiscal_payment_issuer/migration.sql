-- Sem reconstrução retroativa. Pagamentos antigos sem emissor exigem conferência.
BEGIN;
ALTER TABLE fiscal_tasks ADD COLUMN issuer jsonb;
CREATE OR REPLACE FUNCTION fiscal_on_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."clientPackageId" IS NULL AND NEW."finalPrice" > 0
     AND NEW."paymentMethod" IN ('cash','pix','credit_card','debit_card') THEN
    INSERT INTO fiscal_tasks(id, "barbershopId", "sourceId", kind, issuer)
    SELECT 'paid-' || NEW.id, NEW."barbershopId", NEW.id, 'paid',
           jsonb_build_object('cnpj', cnpj, 'environment', environment, 'projectId', "projectId")
    FROM tax_invoice_settings
    WHERE "barbershopId" = NEW."barbershopId" AND enabled AND "autoIssue" AND provider = 'NOTAAS'
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
COMMIT;
