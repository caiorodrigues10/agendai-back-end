ALTER TABLE "outreach_leads" ADD COLUMN "category" VARCHAR(32) NOT NULL DEFAULT 'global';
ALTER TABLE "outreach_campaigns" ADD COLUMN "category" VARCHAR(32) NOT NULL DEFAULT 'global';
