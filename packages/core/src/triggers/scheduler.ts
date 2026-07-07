export interface SchedulerHandle {
  stop: () => void;
}

export function startIntervalScheduler(fn: () => Promise<void> | void, everyMs: number): SchedulerHandle {
  const timer = setInterval(() => {
    Promise.resolve(fn()).catch(() => undefined);
  }, everyMs);
  return { stop: () => clearInterval(timer) };
}
