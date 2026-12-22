ALTER TABLE "owner_bot_preferences"
  ADD COLUMN "tipsEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "lastTipId" VARCHAR(40),
  ADD COLUMN "lastTipAt" TIMESTAMP(3);
