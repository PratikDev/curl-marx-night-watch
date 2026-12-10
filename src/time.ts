// Time helpers. Every timestamp arrives as YYYY-MM-DDTHH:MM:SS+06:00 (Dhaka time),
// so the Dhaka clock fields can be read straight from the string.

/** Epoch seconds of a timestamp (the +06:00 offset is in the string). */
export function toEpoch(ts: string): number {
  return Date.parse(ts) / 1000
}

/** Hour a clock in Dhaka showed, 0-23. */
export function dhakaHour(ts: string): number {
  return Number(ts.slice(11, 13))
}

/** Calendar date in Dhaka, YYYY-MM-DD. */
export function dhakaDate(ts: string): string {
  return ts.slice(0, 10)
}

function utcDay(date: string): number {
  const [y, m, d] = date.split('-').map(Number)
  return Date.UTC(y, m - 1, d)
}

/** Whole calendar days from date `from` to date `to` (both YYYY-MM-DD). */
export function daysBetween(from: string, to: string): number {
  return Math.round((utcDay(to) - utcDay(from)) / 86400000)
}

/** Whole minutes from tPrev to tNow (epoch seconds), rounded down. */
export function minsSince(tNow: number, tPrev: number): number {
  return Math.floor((tNow - tPrev) / 60)
}
