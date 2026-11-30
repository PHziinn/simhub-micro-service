CREATE TABLE "IntegrationEvent" (
  "id" UUID NOT NULL,
  "source" VARCHAR(32) NOT NULL,
  "eventId" VARCHAR(128) NOT NULL,
  "type" VARCHAR(80) NOT NULL,
  "ticketId" VARCHAR(128) NOT NULL,
  "occurredAt" TIMESTAMPTZ(3) NOT NULL,
  "payloadHash" CHAR(64) NOT NULL,
  "status" VARCHAR(32) NOT NULL DEFAULT 'RECEIVED',
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "IntegrationEvent_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "IntegrationEvent_source_eventId_key" ON "IntegrationEvent"("source", "eventId");
CREATE INDEX "IntegrationEvent_status_receivedAt_idx" ON "IntegrationEvent"("status", "receivedAt");
CREATE TABLE "NoteOperation" (
  "id" UUID NOT NULL,
  "key" VARCHAR(128) NOT NULL,
  "ticketId" VARCHAR(128) NOT NULL,
  "requestHash" CHAR(64) NOT NULL,
  "status" VARCHAR(32) NOT NULL DEFAULT 'PENDING',
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "NoteOperation_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "NoteOperation_key_key" ON "NoteOperation"("key");
