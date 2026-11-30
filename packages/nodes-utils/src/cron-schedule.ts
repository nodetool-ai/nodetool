/**
 * Cron schedules: parse a 5-field expression in an IANA timezone and find the
 * next instant it fires.
 *
 * The Schedule Trigger node validates with `cronScheduleError`, and the server
 * scheduler and the editor's "next fire" readout both ask `nextCronFireMs`,
 * so all three agree on what an expression means.
 *
 * Calendar semantics follow Vixie cron, computed on the zone's wall clock.
 * They depend on the hour field:
 *
 * - A fixed hour field (a value, list, range or stepped range, such as `2`,
 *   `1,2`, `1-3` or `0-23/2`) names wall-clock times, whatever the minute
 *   field is.
 *   - A time that does not exist (spring forward) fires at the first instant
 *     after the gap. `30 2 * * *` on a night that skips 02:00-03:00 fires at
 *     03:00. Several times inside one gap, such as `0,30 2 * * *` or
 *     `0-59/15 2 * * *`, fire once there, together with a slot that already
 *     sits on that instant.
 *   - A time that occurs twice (fall back) fires once, on its first
 *     occurrence. `30 1,2 * * *` fires 01:30 once, then 02:30.
 * - A wildcard hour field (`*`, with or without a step), such as
 *   `0,30 * * * *`, fires in real time: on every instant whose wall clock
 *   matches. It keeps firing through a repeated hour, and a time inside a
 *   gap is skipped.
 *
 * `croner` parses the expression and walks the calendar. For a fixed hour
 * field this module asks it for wall-clock slots only and resolves each slot
 * to an instant itself, because croner applies the rules above to a single
 * hour and minute but not to lists, ranges and steps. The tests in
 * `tests/cron-schedule.test.ts` pin every transition above.
 */

import { Cron } from "croner";

/** Every weekday at 08:00, the example that motivates the node. */
export const DEFAULT_CRON_EXPR = "0 8 * * 1-5";

/** The zone used when a Schedule Trigger does not name one. */
export const DEFAULT_CRON_TZ = "UTC";

const FIELD_COUNT = 5;

function normalizeExpr(expr: string): string {
  return expr.trim().split(/\s+/).join(" ");
}

/**
 * Why `expr` is not a usable 5-field cron expression, or `null` when it is.
 * The message is written for the person editing the node.
 */
export function cronExprError(expr: string): string | null {
  if (expr.trim() === "") {
    return "Cron expression is empty. Use five fields, for example 0 8 * * 1-5.";
  }
  const normalized = normalizeExpr(expr);
  const fields = normalized.split(" ").length;
  if (fields !== FIELD_COUNT) {
    return `Cron expression "${normalized}" has ${fields} fields. Use exactly ${FIELD_COUNT}: minute, hour, day of month, month, day of week.`;
  }
  try {
    // Croner finds the first match lazily. Asking once now surfaces a pattern
    // that no date satisfies, such as `0 0 30 2 *`, here instead of never.
    if (new Cron(normalized, { timezone: DEFAULT_CRON_TZ }).nextRun() === null) {
      return `Cron expression "${normalized}" never matches a date.`;
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    return `Invalid cron expression "${normalized}": ${reason.replace(/^CronPattern:\s*/, "")}`;
  }
  return null;
}

/** Why `timezone` is not an IANA zone this server can use, or `null`. */
export function cronTimezoneError(timezone: string): string | null {
  if (timezone.trim() === "") {
    return `Timezone is empty. Use an IANA name such as Europe/Berlin or ${DEFAULT_CRON_TZ}.`;
  }
  const zone = timezone.trim();
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    // Croner converts dates through its own path. Check that it accepts the
    // zone too, so the scheduler never meets a zone that only Intl knows.
    new Cron("* * * * *", { timezone: zone }).nextRun();
  } catch {
    return `Unknown timezone "${zone}". Use an IANA name such as Europe/Berlin or America/New_York.`;
  }
  return null;
}

/** The first reason an expression and timezone cannot schedule, or `null`. */
export function cronScheduleError(
  expr: string,
  timezone: string
): string | null {
  return cronExprError(expr) ?? cronTimezoneError(timezone);
}

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const zoneFormats = new Map<string, Intl.DateTimeFormat>();

function zoneFormat(timezone: string): Intl.DateTimeFormat {
  let format = zoneFormats.get(timezone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      era: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric"
    });
    zoneFormats.set(timezone, format);
  }
  return format;
}

/**
 * The zone's wall clock at `instantMs`, as the epoch ms of the same reading
 * taken in UTC. Wall-clock arithmetic is then plain arithmetic on this value.
 */
function wallClockMs(timezone: string, instantMs: number): number {
  const parts: Record<string, number> = {};
  let bce = false;
  for (const part of zoneFormat(timezone).formatToParts(new Date(instantMs))) {
    if (part.type === "era") bce = part.value.startsWith("B");
    else if (part.type !== "literal") parts[part.type] = Number(part.value);
  }
  const year = bce ? 1 - parts.year! : parts.year!;
  const wall = new Date(0);
  wall.setUTCFullYear(year, parts.month! - 1, parts.day!);
  wall.setUTCHours(parts.hour!, parts.minute!, parts.second!, 0);
  return wall.getTime() + (((instantMs % 1000) + 1000) % 1000);
}

/** The zone's offset from UTC at `instantMs`, in ms: positive east of Greenwich. */
function zoneOffsetMs(timezone: string, instantMs: number): number {
  return wallClockMs(timezone, instantMs) - instantMs;
}

/**
 * The instant a fixed-hour slot fires for the wall-clock reading `wallMs`:
 * the reading's instant, its first occurrence when it occurs twice, or the
 * first instant after the gap when it does not exist. Non-decreasing in
 * `wallMs`.
 */
function wallSlotInstantMs(timezone: string, wallMs: number): number {
  // The offsets on either side of any transition near the reading.
  const before = zoneOffsetMs(timezone, wallMs - DAY_MS);
  const after = zoneOffsetMs(timezone, wallMs + DAY_MS);
  const candidates = [...new Set([before, after])]
    .map((offset) => ({ offset, instant: wallMs - offset }))
    .filter(({ offset, instant }) => zoneOffsetMs(timezone, instant) === offset)
    .map(({ instant }) => instant);
  if (candidates.length > 0) return Math.min(...candidates);
  // In a gap. The clock jumps somewhere between the two readings of the
  // slot: find the instant it does.
  let low = wallMs - Math.max(before, after);
  let high = wallMs - Math.min(before, after);
  const offsetBeforeGap = zoneOffsetMs(timezone, low);
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (zoneOffsetMs(timezone, middle) === offsetBeforeGap) low = middle;
    else high = middle;
  }
  return high;
}

/** More slots than any repeated stretch of wall clock holds, so the walk ends. */
const MAX_SLOT_WALK = 100_000;

/**
 * Epoch ms of the first fire strictly after `afterMs`, or `null` when the
 * expression or timezone is invalid or nothing matches.
 */
export function nextCronFireMs(
  expr: string,
  timezone: string,
  afterMs: number
): number | null {
  if (cronScheduleError(expr, timezone) !== null) return null;
  const normalized = normalizeExpr(expr);
  const zone = timezone.trim();
  if (normalized.split(" ")[1]!.startsWith("*")) {
    // A wildcard hour fires in real time, which is what croner computes.
    const next = new Cron(normalized, { timezone: zone }).nextRun(new Date(afterMs));
    return next ? next.getTime() : null;
  }
  // A fixed hour: walk the wall-clock slots as if the wall clock were UTC and
  // resolve each one. A slot at or before the reference's own wall-clock
  // reading never fires after it, so the walk starts there.
  const slots = new Cron(normalized, { timezone: "UTC" });
  let wall = wallClockMs(zone, afterMs);
  for (let walked = 0; walked < MAX_SLOT_WALK; walked++) {
    const slot = slots.nextRun(new Date(wall));
    if (!slot) return null;
    wall = slot.getTime();
    const instant = wallSlotInstantMs(zone, wall);
    if (instant > afterMs) return instant;
  }
  return null;
}
