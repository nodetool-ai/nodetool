import type {
  CountBucket,
  DurationBucket,
  ErrorCategory,
  NodeCountBucket,
  TimeZoneRegion,
  UiLanguage,
  ViewportClass
} from "../schema/properties.js";
import { UI_LANGUAGES } from "../schema/properties.js";

export function bucketNodeCount(count: number): NodeCountBucket {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count <= 5) return "1-5";
  if (count <= 20) return "6-20";
  if (count <= 100) return "21-100";
  return "101+";
}

export function bucketDuration(ms: number): DurationBucket {
  if (!Number.isFinite(ms) || ms < 1_000) return "<1s";
  if (ms < 10_000) return "1-10s";
  if (ms < 30_000) return "10-30s";
  if (ms < 120_000) return "30s-2m";
  if (ms < 600_000) return "2-10m";
  return "10m+";
}

/** Width class from a CSS-pixel window width. */
export function bucketViewport(width: number): ViewportClass {
  if (!Number.isFinite(width) || width < 600) return "phone";
  if (width < 1024) return "tablet";
  return "desktop";
}

/**
 * Other tags for a listed language: Norwegian Bokmål's siblings, and the old
 * codes some browsers still report for Hebrew and Indonesian.
 */
const LANGUAGE_ALIASES: Readonly<Record<string, UiLanguage>> = {
  no: "nb",
  nn: "nb",
  iw: "he",
  in: "id"
};

/**
 * Reduce a BCP 47 language tag such as `de-AT` or `zh-Hant-TW` to its primary
 * subtag, then to a value of `UI_LANGUAGES`. The rest of the tag is dropped
 * here and never leaves the process.
 */
export function bucketLanguage(tag: string | null | undefined): UiLanguage {
  if (typeof tag !== "string") return "other";
  const primary = tag.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  const language = LANGUAGE_ALIASES[primary] ?? primary;
  return (UI_LANGUAGES as readonly string[]).includes(language)
    ? (language as UiLanguage)
    : "other";
}

const TIME_ZONE_AREAS: Readonly<Record<string, TimeZoneRegion>> = {
  africa: "africa",
  america: "americas",
  brazil: "americas",
  canada: "americas",
  chile: "americas",
  mexico: "americas",
  us: "americas",
  asia: "asia",
  europe: "europe",
  australia: "oceania",
  pacific: "oceania"
};

/**
 * Reduce an IANA time zone such as `Europe/Berlin` to its continent. Only the
 * part before the first slash is read, and the zone itself never leaves the
 * process.
 */
export function bucketTimeZoneRegion(
  timeZone: string | null | undefined
): TimeZoneRegion {
  if (typeof timeZone !== "string" || !timeZone.includes("/")) return "other";
  const area = timeZone.split("/")[0]?.toLowerCase() ?? "";
  return TIME_ZONE_AREAS[area] ?? "other";
}

export function bucketCount(count: number): CountBucket {
  if (!Number.isFinite(count) || count <= 0) return "0";
  if (count === 1) return "1";
  if (count <= 5) return "2-5";
  if (count <= 20) return "6-20";
  return "21+";
}

const ERROR_PATTERNS: readonly [RegExp, ErrorCategory][] = [
  [/cancel|abort/i, "cancelled"],
  [/time(d)? ?out|deadline/i, "timeout"],
  [/api[ _-]?key|secret|credential|unauthori[sz]ed|\b401\b/i, "missing_secret"],
  [/model.*(not found|missing|download)|no model/i, "missing_model"],
  [/rate limit|quota|provider|\b(403|429|5\d\d)\b/i, "provider"],
  [/invalid|validation|required|schema/i, "validation"]
];

/**
 * Map an error to a fixed category on the client. The message is only matched
 * here and never leaves the process.
 */
export function categorizeError(error: unknown): ErrorCategory {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (!message) return "unknown";
  for (const [pattern, category] of ERROR_PATTERNS) {
    if (pattern.test(message)) return category;
  }
  return "runtime";
}
