-- Focus NFe (NFS-e Nacional) como provedor de NFS-e por barbearia.
ALTER TYPE "TaxInvoiceProviderKind" ADD VALUE IF NOT EXISTS 'FOCUS_NFE';

ALTER TABLE "tax_invoice_settings"
  ADD COLUMN "focusNfeApiTokenEnc" TEXT,
  ADD COLUMN "municipalityCode" VARCHAR(7),
  ADD COLUMN "focusNfeSerie" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN "focusNfeSimplesNacionalOption" INTEGER,
  ADD COLUMN "focusNfeRegimeEspecialTributacao" INTEGER,
  ADD COLUMN "focusNfeTributacaoIss" INTEGER,
  ADD COLUMN "focusNfePrestadorDeclared" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "focusNfeCncDeclared" BOOLEAN NOT NULL DEFAULT false;

-- O worker fiscal precisa enfileirar emissão também para a Focus (emissão assíncrona).
-- Mantém o restante do comportamento das funções mais recentes.
CREATE OR REPLACE FUNCTION fiscal_on_payment() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."clientPackageId" IS NULL AND NEW."finalPrice" > 0
     AND NEW."paymentMethod" IN ('cash','pix','credit_card','debit_card') THEN
    INSERT INTO fiscal_tasks(id, "barbershopId", "sourceId", kind, issuer)
    SELECT 'paid-' || NEW.id, NEW."barbershopId", NEW.id, 'paid',
           jsonb_build_object('cnpj', cnpj, 'environment', environment, 'projectId', "projectId")
    FROM tax_invoice_settings
    WHERE "barbershopId" = NEW."barbershopId" AND enabled AND "autoIssue"
      AND provider IN ('NOTAAS', 'FOCUS_NFE')
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION fiscal_invoice_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 canal text;
 canais text[];
BEGIN
 IF NEW."status"='CANCELED' THEN NEW."operationKey":=NULL; END IF;
 IF NEW."fiscalSnapshot"->>'provider' IN ('NOTAAS','FOCUS_NFE') THEN
  IF NEW."status"='PROCESSING' AND NEW."externalId" IS NULL THEN
   INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind)
   VALUES ('issue-'||NEW.id||'-'||NEW."providerAttempt",NEW."barbershopId",NEW.id,'issue')
   ON CONFLICT(id) DO UPDATE SET "availableAt"=now(), attempts=0,"completedAt"=NULL WHERE fiscal_tasks.attempts>=5 OR fiscal_tasks."completedAt" IS NOT NULL;
  ELSIF NEW."status"='AUTHORIZED' AND NEW."fiscalSnapshot"->>'environment' IN ('PRODUCTION','HOMOLOGATION') AND (TG_OP='INSERT' OR OLD.status<>'AUTHORIZED') THEN
   INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind)
   SELECT 'OWNER_WHATSAPP-'||NEW.id, NEW."barbershopId", NEW.id, 'OWNER_WHATSAPP'
   FROM tax_invoice_settings WHERE "barbershopId"=NEW."barbershopId" AND enabled
   ON CONFLICT DO NOTHING;
   SELECT array_agg(c.k) INTO canais
   FROM tax_invoice_settings CROSS JOIN (VALUES ('EMAIL'),('WHATSAPP')) AS c(k)
   WHERE "barbershopId"=NEW."barbershopId" AND enabled
   AND ((c.k='EMAIL' AND "autoEmail" AND NEW."recipientEmail" IS NOT NULL)
     OR (c.k='WHATSAPP' AND "autoWhatsapp" AND NEW."appointmentId" IS NOT NULL));
   FOREACH canal IN ARRAY COALESCE(canais, ARRAY[]::text[]) LOOP
    INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind)
    VALUES (canal||'-'||NEW.id, NEW."barbershopId", NEW.id, canal)
    ON CONFLICT DO NOTHING;
    IF COALESCE(NEW."autoDelivery"->canal->>'status','') NOT IN ('SENT','FAILED') THEN
     NEW."autoDelivery" = jsonb_set(COALESCE(NEW."autoDelivery",'{}'::jsonb), ARRAY[canal],
      jsonb_build_object('status','PENDING',
       'updatedAt',to_char(now() AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')));
    END IF;
   END LOOP;
  END IF;
 END IF;
 RETURN NEW;
END $$;
