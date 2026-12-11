CREATE TABLE "HubSession" (
    "tokenHash" CHAR(64) NOT NULL,
    "evologUserId" VARCHAR(200) NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "HubSession_pkey" PRIMARY KEY ("tokenHash")
);

CREATE INDEX "HubSession_expiresAt_idx" ON "HubSession"("expiresAt");
