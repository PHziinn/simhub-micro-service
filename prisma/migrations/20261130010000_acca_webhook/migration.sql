-- CreateTable
CREATE TABLE "AccaWebhookEvent" (
    "id" UUID NOT NULL,
    "eventId" TEXT NOT NULL,
    "ticket" TEXT NOT NULL,
    "payloadHash" CHAR(64) NOT NULL,
    "rawBody" BYTEA NOT NULL,
    "payload" JSONB NOT NULL,
    "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "jobId" UUID NOT NULL,

    CONSTRAINT "AccaWebhookEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccaWebhookJob" (
    "id" UUID NOT NULL,
    "ticket" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leaseToken" UUID,
    "leaseUntil" TIMESTAMPTZ(3),
    "internalTicketId" TEXT,
    "lastError" VARCHAR(80),
    "completedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "AccaWebhookJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AccaWebhookAudit" (
    "id" UUID NOT NULL,
    "jobId" UUID NOT NULL,
    "action" VARCHAR(80) NOT NULL,
    "eventId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccaWebhookAudit_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AccaWebhookEvent_eventId_key" ON "AccaWebhookEvent"("eventId");

-- CreateIndex
CREATE INDEX "AccaWebhookEvent_jobId_idx" ON "AccaWebhookEvent"("jobId");

-- CreateIndex
CREATE UNIQUE INDEX "AccaWebhookJob_ticket_key" ON "AccaWebhookJob"("ticket");

-- CreateIndex
CREATE INDEX "AccaWebhookJob_status_nextAttemptAt_idx" ON "AccaWebhookJob"("status", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "AccaWebhookJob_status_leaseUntil_idx" ON "AccaWebhookJob"("status", "leaseUntil");

-- CreateIndex
CREATE INDEX "AccaWebhookAudit_jobId_createdAt_idx" ON "AccaWebhookAudit"("jobId", "createdAt");

-- AddForeignKey
ALTER TABLE "AccaWebhookEvent" ADD CONSTRAINT "AccaWebhookEvent_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AccaWebhookJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AccaWebhookAudit" ADD CONSTRAINT "AccaWebhookAudit_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "AccaWebhookJob"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
