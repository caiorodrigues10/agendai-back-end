CREATE TABLE "inbound_whatsapp_messages" (
    "jobId" TEXT NOT NULL,
    "queue" TEXT NOT NULL,
    "payload" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT (now() AT TIME ZONE 'utc'),
    "doneAt" TIMESTAMP(3),
    CONSTRAINT "inbound_whatsapp_messages_pkey" PRIMARY KEY ("jobId")
);
CREATE INDEX "inbound_whatsapp_messages_doneAt_createdAt_idx" ON "inbound_whatsapp_messages"("doneAt", "createdAt");
