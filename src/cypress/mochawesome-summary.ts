import { readFile } from 'node:fs/promises';

interface ReportTest {
  title?: string;
  fullTitle?: string;
  fail?: boolean;
  pending?: boolean;
  skipped?: boolean;
  state?: string;
  err?: { message?: string };
}

interface ReportSuite {
  tests?: ReportTest[];
  suites?: ReportSuite[];
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function cleanText(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const plain = value.replace(/\u001b\[[\d;]*m/g, '').split(/\r?\n/, 1)[0].trim();
  return plain.slice(0, 300) || fallback;
}

export async function readMochawesomeSummary(file: string) {
  const report = JSON.parse(await readFile(file, 'utf8')) as {
    stats?: { passes?: unknown; failures?: unknown; pending?: unknown; skipped?: unknown };
    results?: ReportSuite[];
  };
  const stats = report?.stats;
  if (!stats || !count(stats.passes) || !count(stats.failures) || !count(stats.pending)
    || !count(stats.skipped) || !Array.isArray(report.results)) return null;

  const failures: { name: string; message: string }[] = [];
  const notRunTests: string[] = [];
  const suites = [...report.results];
  while (suites.length) {
    const suite = suites.pop();
    if (Array.isArray(suite?.suites)) suites.push(...suite.suites);
    if (!Array.isArray(suite?.tests)) continue;
    for (const test of suite.tests) {
      const name = cleanText(test.fullTitle || test.title, 'Cenário sem título');
      if (test.fail === true || test.state === 'failed') {
        failures.push({ name, message: cleanText(test.err?.message, 'O Cypress não informou os detalhes da falha.') });
      } else if (test.pending === true || test.skipped === true || test.state === 'pending' || test.state === 'skipped') {
        notRunTests.push(name);
      }
    }
  }
  return { passed: stats.passes, failed: stats.failures, notRun: stats.pending + stats.skipped, failures, notRunTests };
}
