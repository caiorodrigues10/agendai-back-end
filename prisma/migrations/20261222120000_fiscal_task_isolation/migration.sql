BEGIN;

-- Mesma política das notas. O worker global roda sem contexto de salão.
ALTER TABLE "fiscal_tasks" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "fiscal_tasks" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "fiscal_tasks" USING (
  COALESCE(current_setting('app.current_barbershop_id', true), '') = ''
  OR "barbershopId" = NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid
);

REVOKE ALL ON "fiscal_tasks" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "fiscal_tasks" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "fiscal_tasks" FROM authenticated;
  END IF;
END $$;

CREATE INDEX "fiscal_tasks_barbershopId_createdAt_idx" ON "fiscal_tasks"("barbershopId", "createdAt");
ALTER TABLE "fiscal_tasks" ADD CONSTRAINT "fiscal_tasks_barbershopId_fkey"
  FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id")
  ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;

-- Preserva órfãos antigos para análise e impede novos vínculos inválidos.
DO $$ BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM "fiscal_tasks" t LEFT JOIN "barbershops" b ON b.id = t."barbershopId"
    WHERE b.id IS NULL
  ) THEN
    ALTER TABLE "fiscal_tasks" VALIDATE CONSTRAINT "fiscal_tasks_barbershopId_fkey";
  END IF;
END $$;

CREATE INDEX "tax_invoices_barbershopId_appointmentId_idx" ON "tax_invoices"("barbershopId", "appointmentId");
COMMIT;
