export function nextRandomIntervalRun(minMinutes: number, maxMinutes: number, now = new Date()) {
  const min = Math.max(1, Number(minMinutes) || 120);
  const max = Math.max(min, Number(maxMinutes) || 240);
  const span = max - min;
  const picked = min + Math.floor(Math.random() * (span + 1));
  return new Date(now.getTime() + picked * 60_000);
}
