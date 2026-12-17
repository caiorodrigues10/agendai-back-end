ALTER TABLE tax_invoice_settings ADD COLUMN "autoIssue" boolean NOT NULL DEFAULT false,
 ADD COLUMN "autoEmail" boolean NOT NULL DEFAULT false, ADD COLUMN "autoWhatsapp" boolean NOT NULL DEFAULT false,
 ADD COLUMN "projectId" uuid UNIQUE, ADD COLUMN "serviceTaxes" jsonb NOT NULL DEFAULT '[]';
ALTER TABLE tax_invoices ADD COLUMN "fiscalSnapshot" jsonb, ADD COLUMN "competence" varchar(10), ADD COLUMN "operationKey" text UNIQUE;
CREATE TABLE fiscal_tasks (
 id text PRIMARY KEY, "barbershopId" uuid NOT NULL, "sourceId" uuid NOT NULL, kind text NOT NULL,
 attempts integer NOT NULL DEFAULT 0, "availableAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
 "completedAt" timestamp(3), "createdAt" timestamp(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX "fiscal_tasks_completedAt_availableAt_idx" ON fiscal_tasks("completedAt","availableAt");
CREATE FUNCTION fiscal_on_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW."clientPackageId" IS NULL AND NEW."finalPrice">0 AND NEW."paymentMethod" IN ('cash','pix','credit_card','debit_card')
 AND EXISTS(SELECT 1 FROM tax_invoice_settings WHERE "barbershopId"=NEW."barbershopId" AND enabled AND "autoIssue" AND provider='NOTAAS') THEN
 INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind) VALUES ('paid-'||NEW.id,NEW."barbershopId",NEW.id,'paid') ON CONFLICT DO NOTHING;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fiscal_payment AFTER UPDATE OF status ON appointments FOR EACH ROW
 WHEN (NEW.status='COMPLETED' AND OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION fiscal_on_payment();

CREATE FUNCTION fiscal_invoice_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='CANCELED' THEN NEW."operationKey":=NULL; END IF;
 IF NEW."fiscalSnapshot"->>'provider'='NOTAAS' THEN
 IF NEW.status='PROCESSING' AND NEW."externalId" IS NULL THEN
 INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind) VALUES ('issue-'||NEW.id||'-'||NEW."providerAttempt",NEW."barbershopId",NEW.id,'issue')
 ON CONFLICT(id) DO UPDATE SET "availableAt"=now(), attempts=0,"completedAt"=NULL WHERE fiscal_tasks.attempts>=5 OR fiscal_tasks."completedAt" IS NOT NULL;
 ELSIF NEW.status='AUTHORIZED' AND NEW."fiscalSnapshot"->>'environment'='PRODUCTION' AND (TG_OP='INSERT' OR OLD.status<>'AUTHORIZED') THEN
 INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind)
 SELECT k||'-'||NEW.id, NEW."barbershopId",NEW.id,k FROM tax_invoice_settings CROSS JOIN (VALUES ('EMAIL'),('WHATSAPP')) channels(k)
 WHERE "barbershopId"=NEW."barbershopId" AND enabled AND ((k='EMAIL' AND "autoEmail" AND NEW."recipientEmail" IS NOT NULL)
 OR (k='WHATSAPP' AND "autoWhatsapp" AND NEW."appointmentId" IS NOT NULL)) ON CONFLICT DO NOTHING;
 END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER fiscal_invoice BEFORE INSERT OR UPDATE OF status ON tax_invoices FOR EACH ROW EXECUTE FUNCTION fiscal_invoice_event();
