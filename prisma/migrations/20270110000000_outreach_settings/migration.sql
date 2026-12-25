CREATE TABLE "outreach_settings" (
  "id" VARCHAR(32) NOT NULL DEFAULT 'global',
  "data" JSONB NOT NULL,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "outreach_settings_pkey" PRIMARY KEY ("id")
);
