-- Módulo de notas fiscais de serviço (/api/invoices). ADITIVA: só cria tipos, tabelas e RLS.
CREATE TYPE "TaxInvoiceStatus" AS ENUM ('PENDING','PROCESSING','AUTHORIZED','REJECTED','CANCELED','ERROR');
CREATE TYPE "TaxInvoiceProviderKind" AS ENUM ('SIMULATED','NOTAAS');

CREATE TABLE "tax_invoice_settings" (
  "id" UUID NOT NULL,
  "barbershopId" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "provider" "TaxInvoiceProviderKind" NOT NULL DEFAULT 'SIMULATED',
  "environment" "NfeEnvironment" NOT NULL DEFAULT 'HOMOLOGATION',
  "cnpj" VARCHAR(20) NOT NULL,
  "legalName" VARCHAR(200),
  "municipalRegistration" VARCHAR(30),
  "serviceCode" VARCHAR(20),
  "issRate" DECIMAL(5,2) NOT NULL DEFAULT 0,
  "nextNumber" INTEGER NOT NULL DEFAULT 1,
  "certificateEnc" TEXT,
  "certificatePasswordEnc" TEXT,
  "certificateFileName" VARCHAR(200),
  "certificateUploadedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tax_invoice_settings_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tax_invoice_settings_barbershopId_key" ON "tax_invoice_settings"("barbershopId");
ALTER TABLE "tax_invoice_settings" ADD CONSTRAINT "tax_invoice_settings_barbershopId_fkey"
  FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "tax_invoices" (
  "id" UUID NOT NULL,
  "barbershopId" UUID NOT NULL,
  "appointmentId" UUID,
  "number" VARCHAR(50),
  "externalId" VARCHAR(120),
  "protocol" VARCHAR(100),
  "status" "TaxInvoiceStatus" NOT NULL DEFAULT 'PENDING',
  "recipientName" VARCHAR(200) NOT NULL,
  "recipientDoc" VARCHAR(20) NOT NULL,
  "recipientEmail" VARCHAR(200),
  "description" VARCHAR(1000) NOT NULL,
  "serviceValue" DECIMAL(12,2) NOT NULL,
  "issValue" DECIMAL(12,2) NOT NULL DEFAULT 0,
  "xmlContent" TEXT,
  "pdfUrl" VARCHAR(500),
  "idempotencyKey" VARCHAR(100),
  "errorMessage" TEXT,
  "issuedAt" TIMESTAMP(3),
  "canceledAt" TIMESTAMP(3),
  "cancelReason" VARCHAR(500),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "tax_invoices_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "tax_invoices_barbershopId_idempotencyKey_key" ON "tax_invoices"("barbershopId","idempotencyKey");
CREATE INDEX "tax_invoices_barbershopId_status_idx" ON "tax_invoices"("barbershopId","status");
CREATE INDEX "tax_invoices_barbershopId_createdAt_idx" ON "tax_invoices"("barbershopId","createdAt");
ALTER TABLE "tax_invoices" ADD CONSTRAINT "tax_invoices_barbershopId_fkey"
  FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- RLS (padrão do repo: tenant_isolation + FORCE)
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['tax_invoice_settings','tax_invoices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = t AND policyname = 'tenant_isolation') THEN
      EXECUTE format(
        'CREATE POLICY "tenant_isolation" ON %I USING (COALESCE(current_setting(''app.current_barbershop_id'', true), '''') = '''' OR "barbershopId" = NULLIF(current_setting(''app.current_barbershop_id'', true), '''')::uuid)',
        t
      );
    END IF;
  END LOOP;
END $$;

REVOKE ALL ON "tax_invoice_settings", "tax_invoices" FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON "tax_invoice_settings", "tax_invoices" FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON "tax_invoice_settings", "tax_invoices" FROM authenticated;
  END IF;
END $$;
