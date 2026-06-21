export type ScheduleKind = "manual" | "interval";

export interface ParsedSchedule {
  raw: string;
  kind: ScheduleKind;
  /** Set when `kind === "interval"`. */
  intervalMs?: number;
}

const INTERVAL_RE = /^(\d+)(s|m|h|d)$/;
const UNIT_MS: Record<string, number> = {
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
  d: 86_400_000,
};

/**
 * Parse a schedule string: `"manual"` or an interval like `"30s"`, `"15m"`, `"1h"`, `"2d"`.
 * Throws on anything else. (Cron is intentionally not supported yet — see the build plan.)
 */
export function parseSchedule(schedule: string): ParsedSchedule {
  const s = schedule.trim();
  if (s === "manual") return { raw: s, kind: "manual" };

  const m = INTERVAL_RE.exec(s);
  if (m) {
    const n = Number(m[1]);
    if (n <= 0) throw new Error(`Invalid schedule "${schedule}": interval must be greater than 0`);
    return { raw: s, kind: "interval", intervalMs: n * UNIT_MS[m[2]!]! };
  }

  throw new Error(
    `Invalid schedule "${schedule}". Use "manual" or an interval like "30s", "15m", "1h", "2d". ` +
      "(Cron schedules are not yet supported by the scheduler.)",
  );
}
