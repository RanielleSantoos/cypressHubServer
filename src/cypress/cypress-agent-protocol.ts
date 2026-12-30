import type { ScheduleBrowser, ReportDestination } from '@prisma/client';
import type { RunSummary } from './cypress-executor';

export interface AgentJob {
  id: string;
  browser: ScheduleBrowser;
  workers?: number;
  specs: string[];
  reportDestinations: ReportDestination[];
  reportJiraUrl: string | null;
  reportQaJiraUrl?: string | null;
  error: string | null;
}

export type AgentDeliveryStatus = 'SENT' | 'FAILED' | 'SKIPPED';

export interface AgentResult {
  exitCode: number | null;
  error: string | null;
  summary: RunSummary | null;
  emailStatus: AgentDeliveryStatus | null;
  emailError: string | null;
  publishStatus: AgentDeliveryStatus | null;
  publishError: string | null;
  jiraAttachmentStatus?: AgentDeliveryStatus | null;
  jiraCommentStatus?: AgentDeliveryStatus | null;
}
