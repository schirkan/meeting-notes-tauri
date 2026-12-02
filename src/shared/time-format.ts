import type { TimeFormat } from './config-contract'

/**
 * Formats a timestamp as a clock time (T-532).
 *
 * `12h` shows the AM/PM suffix, `24h` shows the 24-hour clock without a
 * suffix. The locale stays `en-US`, so digits and separators do not change
 * with the system language.
 */
export function formatClockTime(timestampIso: string, timeFormat: TimeFormat): string {
  const date = new Date(timestampIso)
  if (Number.isNaN(date.getTime())) return ''
  return timeFormat === '24h'
    ? date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23'
    })
    : date.toLocaleTimeString('en-US', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true
    })
}
