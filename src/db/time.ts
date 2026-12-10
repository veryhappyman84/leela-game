import type { PauseInterval, Session } from '../domain/model';

const t = (iso: string) => Date.parse(iso);

/** Milliseconds between a and b that do not overlap any pause. */
export function activeMsBetween(pauses: readonly PauseInterval[], a: number, b: number): number {
  if (b <= a) return 0;
  let paused = 0;
  for (const p of pauses) {
    const s = Math.max(a, t(p.start));
    const e = Math.min(b, p.end ? t(p.end) : b);
    if (e > s) paused += e - s;
  }
  return Math.max(0, b - a - paused);
}

/** Active session time: from start to end (or now), pauses excluded. */
export function sessionActiveMs(s: Session, now: Date): number {
  if (!s.startedAt) return 0;
  const end = s.endedAt ? t(s.endedAt) : now.getTime();
  return activeMsBetween(s.pauseIntervals, t(s.startedAt), end);
}

export function sessionPausedMs(s: Session, now: Date): number {
  if (!s.startedAt) return 0;
  const end = s.endedAt ? t(s.endedAt) : now.getTime();
  return Math.max(0, end - t(s.startedAt) - sessionActiveMs(s, now));
}

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}
