-- Estado do envio automático por canal (EMAIL/WHATSAPP) na própria nota:
-- PENDING (tarefa criada), SENT (mensagem entregue) e FAILED (falha definitiva).
-- É a base da não-duplicação entre tentativas.
ALTER TABLE tax_invoices ADD COLUMN "autoDelivery" jsonb;

-- Recria o gatilho passando a criar as tarefas de envio também em HOMOLOGATION
-- (a emissão de tarefa continuava restrita ao provedor NOTAAS; só o ambiente
-- HOMOLOGATION é liberado aqui). As tarefas de emissão não são afetadas.
-- Quando cria a tarefa de canal, registra autoDelivery PENDING na nota (sem
-- sobrescrever SENT/FAILED, para que uma nova tentativa não repita uma
-- mensagem já enviada nem reabra uma falha definitiva).
CREATE OR REPLACE FUNCTION fiscal_invoice_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 canal text;
 canais text[];
BEGIN
 IF NEW."status"='CANCELED' THEN NEW."operationKey":=NULL; END IF;
 IF NEW."fiscalSnapshot"->>'provider'='NOTAAS' THEN
  IF NEW."status"='PROCESSING' AND NEW."externalId" IS NULL THEN
   INSERT INTO fiscal_tasks(id,"barbershopId","sourceId",kind)
   VALUES ('issue-'||NEW.id||'-'||NEW."providerAttempt",NEW."barbershopId",NEW.id,'issue')
   ON CONFLICT(id) DO UPDATE SET "availableAt"=now(), attempts=0,"completedAt"=NULL WHERE fiscal_tasks.attempts>=5 OR fiscal_tasks."completedAt" IS NOT NULL;
  ELSIF NEW."status"='AUTHORIZED' AND NEW."fiscalSnapshot"->>'environment' IN ('PRODUCTION','HOMOLOGATION') AND (TG_OP='INSERT' OR OLD.status<>'AUTHORIZED') THEN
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
