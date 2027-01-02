CREATE TYPE "ServiceArea" AS ENUM ('HAIR', 'NAILS', 'LASH');
ALTER TABLE "barbershops" ADD COLUMN "serviceAreas" "ServiceArea"[] NOT NULL DEFAULT ARRAY[]::"ServiceArea"[];
ALTER TABLE "services" ADD COLUMN "area" "ServiceArea";
CREATE TABLE "area_schedules" (
  "id" UUID NOT NULL,
  "barbershopId" UUID NOT NULL,
  "area" "ServiceArea" NOT NULL,
  "dayOfWeek" INTEGER NOT NULL,
  "isOpen" BOOLEAN NOT NULL DEFAULT false,
  "openTime" VARCHAR(5) NOT NULL,
  "closeTime" VARCHAR(5) NOT NULL,
  CONSTRAINT "area_schedules_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "area_schedules_barbershopId_area_dayOfWeek_key" ON "area_schedules"("barbershopId", "area", "dayOfWeek");
ALTER TABLE "area_schedules" ADD CONSTRAINT "area_schedules_barbershopId_fkey" FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "area_schedules" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "area_schedules" FORCE ROW LEVEL SECURITY;
CREATE POLICY "tenant_isolation" ON "area_schedules" USING (
  (current_setting('app.rls_initialized', true) = 'on' AND current_setting('app.current_barbershop_id', true) = '')
  OR "barbershopId" = NULLIF(current_setting('app.current_barbershop_id', true), '')::uuid
);
REVOKE ALL ON "area_schedules" FROM PUBLIC;
DO $$ DECLARE r text; BEGIN
  FOR r IN SELECT rolname FROM pg_roles WHERE rolname IN ('anon','authenticated') LOOP
    EXECUTE format('REVOKE ALL ON "area_schedules" FROM %I', r);
  END LOOP;
END $$;
