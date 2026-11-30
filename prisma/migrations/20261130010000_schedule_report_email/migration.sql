CREATE TYPE "ReportDeliveryStatus" AS ENUM ('PENDING', 'SENDING', 'SENT', 'FAILED', 'SKIPPED');

ALTER TABLE "Schedule"
  ADD COLUMN "runSummary" JSONB,
  ADD COLUMN "reportJiraUrl" VARCHAR(250),
  ADD COLUMN "reportEmailStatus" "ReportDeliveryStatus",
  ADD COLUMN "reportEmailError" VARCHAR(300),
  ADD COLUMN "reportPublishStatus" "ReportDeliveryStatus",
  ADD COLUMN "reportPublishError" VARCHAR(300);
