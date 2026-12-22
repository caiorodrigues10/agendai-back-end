-- ADITIVA: números extras do assistente de WhatsApp. RLS no padrão do repo.
CREATE TABLE "barbershop_whatsapp_numbers" (
  "id" UUID NOT NULL,
  "barbershopId" UUID NOT NULL,
  "normalizedPhone" VARCHAR(15) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "barbershop_whatsapp_numbers_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "barbershop_whatsapp_numbers_barbershopId_normalizedPhone_key" ON "barbershop_whatsapp_numbers"("barbershopId","normalizedPhone");
CREATE INDEX "barbershop_whatsapp_numbers_normalizedPhone_idx" ON "barbershop_whatsapp_numbers"("normalizedPhone");
ALTER TABLE "barbershop_whatsapp_numbers" ADD CONSTRAINT "barbershop_whatsapp_numbers_barbershopId_fkey"
  FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "barbershop_whatsapp_numbers" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "barbershop_whatsapp_numbers" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "barbershop_whatsapp_numbers" USING (
  (current_setting('app.rls_initialized', true) = 'on' AND current_setting('app.current_barbershop_id', true) = '')
  OR "barbershopId" = NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid
);
REVOKE ALL ON "barbershop_whatsapp_numbers" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
    EXECUTE format('REVOKE ALL ON "barbershop_whatsapp_numbers" FROM %I', r);
  END LOOP;
END $$;
