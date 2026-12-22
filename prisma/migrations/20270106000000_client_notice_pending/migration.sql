-- Confirmação/remarcação pendente de envio ao cliente (reenviada até o WhatsApp aceitar).
ALTER TABLE "appointments" ADD COLUMN "clientNoticeKind" VARCHAR(20);
ALTER TABLE "appointments" ADD COLUMN "clientNoticeRequestedAt" TIMESTAMP(3);

CREATE INDEX "appointments_clientNoticeRequestedAt_idx" ON "appointments"("clientNoticeRequestedAt");
