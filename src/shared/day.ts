/**
 * UTC day key (YYYY-MM-DD). The daily cycle is anchored to UTC so every player,
 * in every timezone, shares the same "today". Server-authoritative.
 */
export function utcDayKey(date: Date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

/** The UTC day key for the day before `date`. Used for path-proximity pricing. */
export function previousUtcDayKey(date: Date = new Date()): string {
  const prev = new Date(date.getTime() - 24 * 60 * 60 * 1000);
  return utcDayKey(prev);
}
