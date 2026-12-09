CREATE TABLE "admin_plan_grants" (
    "id" UUID NOT NULL,
    "barbershopId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "reason" VARCHAR(500) NOT NULL,
    "grantedBy" UUID NOT NULL,
    "grantedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedBy" UUID,
    "revokedAt" TIMESTAMP(3),
    "revokeReason" VARCHAR(500),

    CONSTRAINT "admin_plan_grants_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admin_plan_grants_barbershopId_key"
    ON "admin_plan_grants"("barbershopId");

ALTER TABLE "admin_plan_grants"
    ADD CONSTRAINT "admin_plan_grants_barbershopId_fkey"
    FOREIGN KEY ("barbershopId") REFERENCES "barbershops"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "admin_plan_grants"
    ADD CONSTRAINT "admin_plan_grants_planId_fkey"
    FOREIGN KEY ("planId") REFERENCES "plans"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
