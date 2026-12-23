// Live telemetry only. Expire abandoned runs without writing on every test.
const runs = new Map<string, { percent: number; timer: NodeJS.Timeout }>();

export function recordProgress(id: string, percent: number) {
  const previous = runs.get(id);
  if (previous) clearTimeout(previous.timer);
  const timer = setTimeout(() => runs.delete(id), 60 * 60_000).unref();
  runs.set(id, { percent: Math.max(previous?.percent ?? 0, percent), timer });
}

export function progressFor(id: string) {
  return runs.get(id)?.percent;
}
