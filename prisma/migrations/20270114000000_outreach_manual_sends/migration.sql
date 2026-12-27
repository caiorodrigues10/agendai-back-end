CREATE TABLE "outreach_manual_sends" (
  "id" UUID NOT NULL,
  "category" VARCHAR(32) NOT NULL,
  "phone" VARCHAR(20) NOT NULL,
  "name" VARCHAR(160),
  "providerId" VARCHAR(160),
  "status" VARCHAR(12) NOT NULL DEFAULT 'PENDING',
  "error" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "outreach_manual_sends_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "outreach_manual_sends_createdAt_idx" ON "outreach_manual_sends"("createdAt");
CREATE INDEX "outreach_manual_sends_providerId_idx" ON "outreach_manual_sends"("providerId");
