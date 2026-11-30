CREATE TYPE "ScheduleRunStatus" AS ENUM ('PENDING', 'RUNNING', 'PASSED', 'FAILED');

ALTER TABLE "Schedule"
  ADD COLUMN "runEnvironment" VARCHAR(16),
  ADD COLUMN "runStatus" "ScheduleRunStatus",
  ADD COLUMN "runStartedAt" TIMESTAMPTZ(3),
  ADD COLUMN "runFinishedAt" TIMESTAMPTZ(3),
  ADD COLUMN "runExitCode" INTEGER,
  ADD COLUMN "runError" VARCHAR(300);

CREATE INDEX "Schedule_runStatus_runEnvironment_startAt_id_idx"
  ON "Schedule"("runStatus", "runEnvironment", "startAt", "id");
