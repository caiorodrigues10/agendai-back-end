-- CreateEnum
CREATE TYPE "OutreachLeadStatus" AS ENUM ('NEW', 'SENT', 'REPLIED', 'OPTED_OUT', 'INVALID');

-- CreateEnum
CREATE TYPE "OutreachCampaignStatus" AS ENUM ('DRAFT', 'RUNNING', 'PAUSED', 'COMPLETED', 'CANCELED');

-- CreateEnum
CREATE TYPE "OutreachRecipientStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- CreateTable
CREATE TABLE "outreach_leads" (
    "id" UUID NOT NULL,
    "phone" VARCHAR(20) NOT NULL,
    "name" VARCHAR(160),
    "source" VARCHAR(120),
    "notes" TEXT,
    "status" "OutreachLeadStatus" NOT NULL DEFAULT 'NEW',
    "optedOutAt" TIMESTAMP(3),
    "lastContactedAt" TIMESTAMP(3),
    "repliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outreach_leads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outreach_campaigns" (
    "id" UUID NOT NULL,
    "name" VARCHAR(160) NOT NULL,
    "message" TEXT NOT NULL,
    "imageUrl" TEXT,
    "status" "OutreachCampaignStatus" NOT NULL DEFAULT 'DRAFT',
    "pauseReason" TEXT,
    "createdById" UUID NOT NULL,
    "recipientCount" INTEGER NOT NULL DEFAULT 0,
    "sentCount" INTEGER NOT NULL DEFAULT 0,
    "failedCount" INTEGER NOT NULL DEFAULT 0,
    "skippedCount" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "finishedAt" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "outreach_campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outreach_campaign_recipients" (
    "id" UUID NOT NULL,
    "campaignId" UUID NOT NULL,
    "leadId" UUID NOT NULL,
    "status" "OutreachRecipientStatus" NOT NULL DEFAULT 'PENDING',
    "error" TEXT,
    "providerId" VARCHAR(160),
    "attemptedAt" TIMESTAMP(3),
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "outreach_campaign_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "outreach_leads_phone_key" ON "outreach_leads"("phone");

-- CreateIndex
CREATE INDEX "outreach_leads_status_idx" ON "outreach_leads"("status");

-- CreateIndex
CREATE INDEX "outreach_campaigns_status_idx" ON "outreach_campaigns"("status");

-- CreateIndex
CREATE INDEX "outreach_campaigns_createdAt_idx" ON "outreach_campaigns"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "outreach_campaign_recipients_campaignId_leadId_key" ON "outreach_campaign_recipients"("campaignId", "leadId");

-- CreateIndex
CREATE INDEX "outreach_campaign_recipients_campaignId_status_idx" ON "outreach_campaign_recipients"("campaignId", "status");

-- CreateIndex
CREATE INDEX "outreach_campaign_recipients_sentAt_idx" ON "outreach_campaign_recipients"("sentAt");

-- AddForeignKey
ALTER TABLE "outreach_campaign_recipients" ADD CONSTRAINT "outreach_campaign_recipients_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "outreach_campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outreach_campaign_recipients" ADD CONSTRAINT "outreach_campaign_recipients_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "outreach_leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
