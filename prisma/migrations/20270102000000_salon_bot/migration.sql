CREATE TABLE "SalonBot" (
  "barbershopId" UUID NOT NULL PRIMARY KEY REFERENCES "barbershops"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "enabled" BOOLEAN NOT NULL DEFAULT false,
  "ownerPhone" VARCHAR(20) NOT NULL,
  "guestPhone" VARCHAR(20)
);
