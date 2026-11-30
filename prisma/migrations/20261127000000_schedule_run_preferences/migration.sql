CREATE TYPE "ScheduleBrowser" AS ENUM ('CHROME', 'EDGE', 'FIREFOX', 'ELECTRON');
CREATE TYPE "ReportDestination" AS ENUM ('EMAIL', 'JIRA', 'CONFLUENCE');

ALTER TABLE "Schedule"
  ADD COLUMN "browser" "ScheduleBrowser" NOT NULL DEFAULT 'CHROME',
  ADD COLUMN "reportDestinations" "ReportDestination"[] NOT NULL DEFAULT ARRAY[]::"ReportDestination"[];
