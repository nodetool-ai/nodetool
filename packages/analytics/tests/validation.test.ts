import { describe, expect, it } from "vitest";
import {
  ANALYTICS_EVENTS,
  ANALYTICS_EVENT_NAMES,
  ANALYTICS_SCHEMA_VERSION,
  MAX_BATCH_EVENTS,
  bucketCount,
  bucketDuration,
  bucketLanguage,
  bucketNodeCount,
  bucketTimeZoneRegion,
  bucketViewport,
  categorizeError,
  isForbiddenFieldName,
  normalizeAppVersion,
  validateBatch,
  validateConsentPromptShown,
  validateEnvelope,
  type AnalyticsEnvelope
} from "../src/index.js";

const ANON = "3b241101-e2bb-4255-8caf-4136c566a962";
const SESSION = "6fa459ea-ee8a-4ca4-894e-db77e160355e";

const envelope = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  schemaVersion: ANALYTICS_SCHEMA_VERSION,
  event: "workflow_run",
  clientType: "local_desktop",
  anonymousId: ANON,
  sessionId: SESSION,
  timestamp: "2026-10-17T21:00:00.000Z",
  appVersion: "0.8.4",
  platform: "macos",
  properties: { executionMode: "local", nodeCountBucket: "6-20" },
  ...overrides
});

const reason = (value: unknown): string => {
  const result = validateEnvelope(value);
  return result.ok ? "ok" : result.reason;
};

describe("validateEnvelope", () => {
  it("accepts a well-formed envelope", () => {
    expect(reason(envelope())).toBe("ok");
  });

  it("rejects an event name outside the table", () => {
    expect(reason(envelope({ event: "button_clicked" }))).toBe("event_unknown");
  });

  it("rejects unexpected envelope fields", () => {
    expect(reason(envelope({ extra: "x" }))).toBe("envelope_keys_mismatch");
  });

  it("rejects unexpected and missing properties", () => {
    expect(
      reason(
        envelope({
          properties: { executionMode: "local", nodeCountBucket: "6-20", nodes: "3" }
        })
      )
    ).toBe("properties_keys_mismatch");
    expect(reason(envelope({ properties: { executionMode: "local" } }))).toBe(
      "properties_keys_mismatch"
    );
  });

  it("accepts an export and a share link, and only with values from their enums", () => {
    const exported = (properties: Record<string, unknown>) =>
      reason(envelope({ event: "cut_exported", properties }));
    expect(exported({ documentKind: "timeline", format: "fcpxml", viewport: "desktop" })).toBe("ok");
    expect(exported({ documentKind: "storyboard", format: "media_zip", viewport: "phone" })).toBe("ok");
    expect(exported({ documentKind: "timeline", format: "My Cut.mp4", viewport: "desktop" })).toBe(
      "property_value_not_allowed:format"
    );
    expect(exported({ documentKind: "timeline", format: "video" })).toBe("properties_keys_mismatch");

    const shared = (properties: Record<string, unknown>) =>
      reason(envelope({ event: "share_link_created", properties }));
    expect(shared({ documentKind: "storyboard", role: "viewer", viewport: "desktop" })).toBe("ok");
    expect(shared({ documentKind: "workflow", role: "public", viewport: "tablet" })).toBe("ok");
    expect(shared({ documentKind: "storyboard", role: "owner", viewport: "desktop" })).toBe(
      "property_value_not_allowed:role"
    );
  });

  it("accepts app_locale only with a bucketed language and region", () => {
    const locale = (properties: Record<string, string>): string =>
      reason(envelope({ event: "app_locale", clientType: "cloud_web", platform: "web", properties }));
    expect(locale({ language: "de", region: "europe" })).toBe("ok");
    expect(locale({ language: "other", region: "other" })).toBe("ok");
    expect(locale({ language: "de-AT", region: "europe" })).not.toBe("ok");
    expect(locale({ language: "de", region: "Europe/Berlin" })).not.toBe("ok");
    expect(locale({ language: "de", region: "DE" })).not.toBe("ok");
    expect(locale({ language: "de" })).toBe("properties_keys_mismatch");
    expect(
      reason(envelope({ event: "app_locale", properties: { language: "de", region: "europe" } }))
    ).toBe("ok");
    expect(
      reason(
        envelope({
          event: "app_locale",
          clientType: "npm_cli",
          anonymousId: ANON,
          properties: { language: "de", region: "europe" }
        })
      )
    ).not.toBe("ok");
  });

  it("still accepts app_started with no properties from older builds", () => {
    expect(reason(envelope({ event: "app_started", properties: {} }))).toBe("ok");
  });

  it("accepts editor_mode_set only for documents with two editors", () => {
    const modeSet = (properties: Record<string, unknown>) =>
      reason(envelope({ event: "editor_mode_set", properties }));
    expect(modeSet({ documentKind: "timeline", mode: "expert", viewport: "desktop" })).toBe("ok");
    expect(modeSet({ documentKind: "image", mode: "simple", viewport: "phone" })).toBe("ok");
    expect(modeSet({ documentKind: "workflow", mode: "simple", viewport: "desktop" })).toBe(
      "property_value_not_allowed:documentKind"
    );
    expect(modeSet({ documentKind: "sketch", mode: "advanced", viewport: "desktop" })).toBe(
      "property_value_not_allowed:mode"
    );
  });

  it("rejects exact numbers and free text where a bucket is expected", () => {
    expect(
      reason(envelope({ properties: { executionMode: "local", nodeCountBucket: 37 } }))
    ).toBe("property_value_not_allowed:nodeCountBucket");
    expect(
      reason(
        envelope({ properties: { executionMode: "local", nodeCountBucket: "37" } })
      )
    ).toBe("property_value_not_allowed:nodeCountBucket");
  });

  it("rejects forbidden fields anywhere in the payload", () => {
    expect(reason(envelope({ userId: "u1" }))).toBe("forbidden_field:userId");
    expect(
      reason(
        envelope({
          properties: { executionMode: "local", nodeCountBucket: "6-20", prompt: "hi" }
        })
      )
    ).toBe("forbidden_field:prompt");
    expect(
      reason(
        envelope({
          properties: {
            executionMode: "local",
            nodeCountBucket: "6-20",
            nested: { workflow_id: "abc" }
          }
        })
      )
    ).toBe("forbidden_field:workflow_id");
  });

  it("validates the schema version", () => {
    expect(reason(envelope({ schemaVersion: 2 }))).toBe("schema_version_unsupported");
    expect(reason(envelope({ schemaVersion: "1" }))).toBe("schema_version_unsupported");
  });

  it("requires random UUIDs for client identity", () => {
    expect(reason(envelope({ anonymousId: "user@example.com" }))).toBe(
      "anonymous_id_invalid"
    );
    expect(reason(envelope({ anonymousId: "a".repeat(64) }))).toBe(
      "anonymous_id_invalid"
    );
    expect(reason(envelope({ sessionId: null }))).toBe("session_id_invalid");
  });

  it("forbids any identity on backend events", () => {
    const backend = envelope({
      event: "execution_started",
      clientType: "cloud_backend",
      platform: "linux",
      properties: { executionMode: "cloud", feature: "workflow" }
    });
    expect(reason({ ...backend, anonymousId: null, sessionId: null })).toBe("ok");
    expect(reason(backend)).toBe("backend_identity_not_allowed");
  });

  it("rejects events a client may not emit", () => {
    expect(
      reason(
        envelope({
          event: "execution_started",
          properties: { executionMode: "cloud", feature: "workflow" }
        })
      )
    ).toBe("event_not_allowed_for_client");
    expect(
      reason(
        envelope({
          event: "workflow_run",
          clientType: "cloud_backend",
          anonymousId: null,
          sessionId: null
        })
      )
    ).toBe("event_not_allowed_for_client");
  });

  it("accepts surface opens by kind and rejects anything else in them", () => {
    const opened = (event: string, properties: Record<string, unknown>) =>
      reason(envelope({ event, properties }));
    expect(opened("document_opened", { documentKind: "timeline", viewport: "desktop" })).toBe("ok");
    expect(opened("page_opened", { page: "settings", viewport: "phone" })).toBe("ok");
    expect(opened("panel_opened", { panel: "inspector", viewport: "tablet" })).toBe("ok");
    expect(opened("page_opened", { page: "/settings/secrets", viewport: "desktop" })).toBe(
      "property_value_not_allowed:page"
    );
    expect(
      opened("document_opened", {
        documentKind: "workflow",
        viewport: "desktop",
        documentId: "0123456789abcdef0123456789abcdef"
      })
    ).toBe("properties_keys_mismatch");
    expect(
      reason(
        envelope({
          event: "panel_opened",
          clientType: "npm_cli",
          properties: { panel: "logs", viewport: "desktop" }
        })
      )
    ).toBe("event_not_allowed_for_client");
  });

  it("only accepts hour-truncated timestamps", () => {
    expect(reason(envelope({ timestamp: "2026-10-17T21:13:07.000Z" }))).toBe(
      "timestamp_invalid"
    );
    expect(reason(envelope({ timestamp: "2026-02-29T00:00:00.000Z" }))).toBe(
      "timestamp_invalid"
    );
    expect(reason(envelope({ timestamp: "2026-02-30T00:00:00.000Z" }))).toBe(
      "timestamp_invalid"
    );
    expect(reason(envelope({ timestamp: "2026-04-31T00:00:00.000Z" }))).toBe(
      "timestamp_invalid"
    );
    expect(reason(envelope({ timestamp: "2026-10-17T24:00:00.000Z" }))).toBe(
      "timestamp_invalid"
    );
    expect(reason(envelope({ timestamp: "2024-02-29T00:00:00.000Z" }))).toBe("ok");
    expect(reason(envelope({ timestamp: "2026-10-17T23:00:00.000Z" }))).toBe("ok");
    const now = new Date("2026-10-17T21:30:00Z");
    expect(
      validateEnvelope(envelope({ timestamp: "2026-10-18T03:00:00.000Z" }), { now })
        .ok
    ).toBe(false);
    expect(
      validateEnvelope(envelope({ timestamp: "2026-09-01T03:00:00.000Z" }), {
        now,
        maxAgeMs: 7 * 24 * 3_600_000
      }).ok
    ).toBe(false);
  });

  it("rejects free-form versions and platforms", () => {
    expect(reason(envelope({ appVersion: "0.8.4 (/home/alice/nodetool)" }))).toBe(
      "app_version_invalid"
    );
    expect(reason(envelope({ platform: "Mozilla/5.0" }))).toBe("platform_unknown");
  });

  it("rejects non-plain objects", () => {
    expect(reason([envelope()])).toBe("envelope_not_object");
    expect(reason("{}")).toBe("envelope_not_object");
  });
});

describe("validateBatch", () => {
  it("rejects one bad event in a batch", () => {
    const result = validateBatch({
      schemaVersion: 1,
      events: [envelope(), envelope({ event: "keypress" })]
    });
    expect(result).toEqual({ ok: false, reason: "event_1:event_unknown" });
  });

  it("caps the batch size and requires the exact batch keys", () => {
    const events = Array.from({ length: MAX_BATCH_EVENTS + 1 }, () => envelope());
    expect(validateBatch({ schemaVersion: 1, events }).ok).toBe(false);
    expect(validateBatch({ schemaVersion: 1, events: [envelope()], ip: "1.2.3.4" }).ok)
      .toBe(false);
  });
});

describe("event table", () => {
  it("uses no forbidden property names", () => {
    for (const name of ANALYTICS_EVENT_NAMES) {
      for (const key of Object.keys(ANALYTICS_EVENTS[name].properties)) {
        expect(isForbiddenFieldName(key), `${name}.${key}`).toBe(false);
      }
    }
  });

  it("gives every property a small closed set of values", () => {
    for (const name of ANALYTICS_EVENT_NAMES) {
      for (const values of Object.values(
        ANALYTICS_EVENTS[name].properties as Record<string, readonly string[]>
      )) {
        expect(values.length).toBeGreaterThan(0);
        expect(values.length).toBeLessThanOrEqual(30);
      }
    }
  });

  it("type-checks events at compile time", () => {
    const ok: AnalyticsEnvelope["event"] = "workflow_run";
    expect(ok).toBe("workflow_run");
  });
});

describe("bucketing", () => {
  it("buckets counts and durations", () => {
    expect(bucketNodeCount(0)).toBe("0");
    expect(bucketNodeCount(37)).toBe("21-100");
    expect(bucketNodeCount(500)).toBe("101+");
    expect(bucketDuration(18_342)).toBe("10-30s");
    expect(bucketDuration(Number.NaN)).toBe("<1s");
    expect(bucketCount(3)).toBe("2-5");
  });

  it("reduces a window width to a phone, tablet or desktop class", () => {
    expect(bucketViewport(390)).toBe("phone");
    expect(bucketViewport(599)).toBe("phone");
    expect(bucketViewport(600)).toBe("tablet");
    expect(bucketViewport(1023)).toBe("tablet");
    expect(bucketViewport(1920)).toBe("desktop");
    expect(bucketViewport(Number.NaN)).toBe("phone");
  });

  it("reduces a language tag to its primary subtag or other", () => {
    expect(bucketLanguage("de-AT")).toBe("de");
    expect(bucketLanguage("EN_us")).toBe("en");
    expect(bucketLanguage("zh-Hant-TW")).toBe("zh");
    expect(bucketLanguage("pt-BR")).toBe("pt");
    expect(bucketLanguage("no")).toBe("nb");
    expect(bucketLanguage("nn-NO")).toBe("nb");
    expect(bucketLanguage("iw-IL")).toBe("he");
    expect(bucketLanguage("in")).toBe("id");
    expect(bucketLanguage("eu-ES")).toBe("other");
    expect(bucketLanguage("")).toBe("other");
    expect(bucketLanguage(undefined)).toBe("other");
  });

  it("reduces a time zone to its continent and never keeps the zone", () => {
    expect(bucketTimeZoneRegion("Europe/Amsterdam")).toBe("europe");
    expect(bucketTimeZoneRegion("America/Sao_Paulo")).toBe("americas");
    expect(bucketTimeZoneRegion("America/Argentina/Buenos_Aires")).toBe("americas");
    expect(bucketTimeZoneRegion("US/Pacific")).toBe("americas");
    expect(bucketTimeZoneRegion("Asia/Tokyo")).toBe("asia");
    expect(bucketTimeZoneRegion("Africa/Lagos")).toBe("africa");
    expect(bucketTimeZoneRegion("Australia/Sydney")).toBe("oceania");
    expect(bucketTimeZoneRegion("Pacific/Auckland")).toBe("oceania");
    expect(bucketTimeZoneRegion("Atlantic/Reykjavik")).toBe("other");
    expect(bucketTimeZoneRegion("Etc/UTC")).toBe("other");
    expect(bucketTimeZoneRegion("UTC")).toBe("other");
    expect(bucketTimeZoneRegion(undefined)).toBe("other");
  });

  it("categorizes errors without keeping the message", () => {
    expect(categorizeError(new Error("OpenAI API key is missing"))).toBe(
      "missing_secret"
    );
    expect(categorizeError(new Error("Request timed out"))).toBe("timeout");
    expect(categorizeError(new Error("429 rate limit"))).toBe("provider");
    expect(categorizeError(new Error("Something odd"))).toBe("runtime");
    expect(categorizeError(undefined)).toBe("unknown");
  });
});

describe("normalizeAppVersion", () => {
  it.each([
    ["0.8.4", "0.8.4"],
    [" v1.2.3 ", "1.2.3"],
    ["1.2.3-beta.1", "1.2.3-beta.1"],
    ["1.2.3+abc", "1.2.3"],
    ["v1.2.3-rc.1+sha.5", "1.2.3-rc.1"],
    ["1.2", "0.0.0"],
    ["vv1.0.0", "0.0.0"],
    ["1.0.0-" + "a".repeat(25), "0.0.0"],
    ["", "0.0.0"],
    [null, "0.0.0"],
    [undefined, "0.0.0"]
  ])("normalizes %j to %j", (input, expected) => {
    expect(normalizeAppVersion(input)).toBe(expected);
  });
});

describe("validateConsentPromptShown", () => {
  const prompt = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
    schemaVersion: ANALYTICS_SCHEMA_VERSION,
    clientType: "cloud_web",
    appVersion: "0.8.4",
    platform: "web",
    viewport: "phone",
    ...overrides
  });
  const promptReason = (value: unknown): string => {
    const result = validateConsentPromptShown(value);
    return result.ok ? "ok" : result.reason;
  };

  it("accepts the exact record", () => {
    expect(validateConsentPromptShown(prompt())).toEqual({ ok: true, value: prompt() });
  });

  it("rejects any ID, answer or extra field", () => {
    expect(promptReason(prompt({ anonymousId: ANON }))).toBe("prompt_keys_mismatch");
    expect(promptReason(prompt({ sessionId: SESSION }))).toBe("prompt_keys_mismatch");
    expect(promptReason(prompt({ answer: "denied" }))).toBe("prompt_keys_mismatch");
    const { viewport: _viewport, ...missing } = prompt();
    expect(promptReason(missing)).toBe("prompt_keys_mismatch");
  });

  it("rejects bad values", () => {
    expect(promptReason(null)).toBe("prompt_not_object");
    expect(promptReason([])).toBe("prompt_not_object");
    expect(promptReason(prompt({ schemaVersion: 2 }))).toBe("schema_version_unsupported");
    expect(promptReason(prompt({ clientType: "npm_cli" }))).toBe("client_type_not_allowed");
    // The desktop app sends nothing before consent.
    expect(promptReason(prompt({ clientType: "local_desktop", platform: "macos" }))).toBe(
      "client_type_not_allowed"
    );
    expect(promptReason(prompt({ appVersion: "latest" }))).toBe("app_version_invalid");
    expect(promptReason(prompt({ platform: "amiga" }))).toBe("platform_unknown");
    expect(promptReason(prompt({ viewport: "1440x900" }))).toBe("viewport_unknown");
  });
});

describe("consent_granted", () => {
  it("accepts a known surface and nothing else", () => {
    expect(reason(envelope({ event: "consent_granted", properties: { surface: "prompt" } }))).toBe("ok");
    expect(reason(envelope({ event: "consent_granted", properties: { surface: "settings" } }))).toBe("ok");
    expect(reason(envelope({ event: "consent_granted", properties: { surface: "email" } }))).not.toBe("ok");
    expect(reason(envelope({ event: "consent_granted", clientType: "npm_cli", platform: "linux", properties: { surface: "prompt" } }))).not.toBe("ok");
  });
});

describe("funnel events", () => {
  const event = (name: string, properties: Record<string, unknown>) =>
    reason(envelope({ event: name, properties }));

  it("accepts a Home entry by kind and nothing that names the work", () => {
    expect(event("home_start_used", { entry: "card_image", homeState: "returning", viewport: "desktop" })).toBe("ok");
    expect(event("home_start_used", { entry: "prompt", homeState: "first_run", viewport: "phone" })).toBe("ok");
    expect(event("home_start_used", { entry: "/storyboard", homeState: "returning", viewport: "desktop" })).toBe(
      "property_value_not_allowed:entry"
    );
    expect(
      event("home_start_used", {
        entry: "recent_project",
        homeState: "returning",
        viewport: "desktop",
        projectId: "0123456789abcdef0123456789abcdef"
      })
    ).toBe("forbidden_field:projectId");
  });

  it("accepts provider setup opens and key saves by provider kind only", () => {
    expect(event("provider_setup_opened", { trigger: "blocked", capability: "text_to_image", viewport: "desktop" })).toBe("ok");
    expect(event("provider_setup_opened", { trigger: "browse", capability: "any", viewport: "tablet" })).toBe("ok");
    expect(event("provider_setup_opened", { trigger: "blocked", capability: "remove_background", viewport: "desktop" })).toBe(
      "property_value_not_allowed:capability"
    );
    expect(event("provider_key_saved", { provider: "openai", surface: "settings", viewport: "desktop" })).toBe("ok");
    expect(event("provider_key_saved", { provider: "MY_CUSTOM_KEY", surface: "settings", viewport: "desktop" })).toBe(
      "property_value_not_allowed:provider"
    );
    expect(
      reason(
        envelope({
          event: "provider_key_saved",
          clientType: "npm_cli",
          platform: "linux",
          properties: { provider: "openai", surface: "settings", viewport: "desktop" }
        })
      )
    ).not.toBe("ok");
  });
});
