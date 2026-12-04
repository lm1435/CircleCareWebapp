import type { HourCycle } from '@/utils/hourCycle';
import { formatTimeOfDay } from '@/utils/timezone';

/** "8:00 AM" / "20:00" for a stored `HH:MM[:SS]` dose time (the recipient's own clock). */
export function formatDoseClock(time: string, cycle: HourCycle): string {
  const [h, m] = time.split(':').map((n) => parseInt(n, 10));
  if (Number.isNaN(h) || Number.isNaN(m)) return time;
  return formatTimeOfDay(h, m, cycle);
}
