/**
 * Browser analytics: client type resolution, consent gating, identity that
 * ignores sign-in, and run events that carry only buckets.
 */
import { readFileSync } from "fs";
import { join } from "path";
import {
  ANALYTICS_CONSENT_PROMPT_PATH,
  ANALYTICS_INGEST_PATH,
  analyticsStorageKeys,
  createMemoryAnalyticsStore,
  createWebStorageAnalyticsStore,
  type AnalyticsBatch
} from "@nodetool-ai/analytics";

let mockIsElectron = false;
let mockCloud = false;

jest.mock("../env", () => ({
  get isElectron() {
    return mockIsElectron;
  }
}));

jest.mock("../runtimeConfig", () => ({
  isCloudProfile: () => mockCloud
}));

import {
  CONSENT_PROMPT_AFTER_USE_MS,
  currentLocale,
  getProductAnalytics,
  grantProductAnalytics,
  initProductAnalytics,
  isConsentPromptRequested,
  noteConsentPromptShown,
  noteCutExported,
  noteFirstRunViewed,
  noteShareLinkCreated,
  noteStarterSelected,
  noteWorkflowRunFinished,
  noteWorkflowRunStarted,
  resetProductAnalyticsForTests,
  recordFirstResult,
  resolveWebClientType,
  trackProductEvent
} from "../analytics";
import useOnboardingStore from "../../stores/OnboardingStore";
import { VERSION } from "../../config/constants";

const JOB_ID = "0123456789abcdef0123456789abcdef";

type FetchMock = jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

const okFetch = (): FetchMock =>
  jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => ({ ok: true, status: 202 }) as Response
  );

const sentBatches = (fetchMock: FetchMock): AnalyticsBatch[] =>
  fetchMock.mock.calls.map(
    ([, init]) => JSON.parse(init?.body as string) as AnalyticsBatch
  );

beforeEach(() => {
  mockIsElectron = false;
  mockCloud = false;
  window.localStorage.clear();
  useOnboardingStore.setState({ firstResult: false });
  resetProductAnalyticsForTests();
});

afterEach(() => {
  resetProductAnalyticsForTests();
});

describe("resolveWebClientType", () => {
  it("names the client from how the app runs, never the user agent", () => {
    expect(resolveWebClientType()).toBe("local_web");
    mockCloud = true;
    expect(resolveWebClientType()).toBe("cloud_web");
    mockIsElectron = true;
    expect(resolveWebClientType()).toBe("local_desktop");
  });

  it("does not read the user agent or the location", () => {
    const source = readFileSync(join(__dirname, "..", "analytics.ts"), "utf8");
    expect(source).not.toMatch(/userAgent|location\.|hostname|document\.referrer/);
  });
});

describe("consent", () => {
  it("sends nothing before consent", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    noteWorkflowRunStarted(JOB_ID, 12);
    noteWorkflowRunFinished(JOB_ID, "completed");
    trackProductEvent({ event: "workflow_created", properties: {} });
    await client?.flush({ force: true });
    await client?.endSession();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(client?.recentEvents()).toEqual([]);
    expect(window.localStorage.getItem(analyticsStorageKeys("local_web").queue)).toBeNull();
  });

  it("reports the language's primary subtag and the time zone's continent only", async () => {
    const language = jest.spyOn(window.navigator, "language", "get").mockReturnValue("de-AT");
    const timeZone = jest
      .spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockReturnValue({ timeZone: "Europe/Vienna" } as Intl.ResolvedDateTimeFormatOptions);
    try {
      // Cloud holds the startup events until the answer, so they are sent on yes.
      mockCloud = true;
      const fetchMock = okFetch();
      const client = initProductAnalytics({ fetch: fetchMock });
      await client?.ready;
      await client?.setConsent("productAnalytics", "granted");
      await client?.flush({ force: true });
      const sent = sentBatches(fetchMock).flatMap((batch) => batch.events);
      expect(
        sent.filter((event) => event.event === "app_locale").map((event) => event.properties)
      ).toEqual([{ language: "de", region: "europe" }]);
      expect(JSON.stringify(sent)).not.toMatch(/de-AT|Vienna/);
    } finally {
      language.mockRestore();
      timeZone.mockRestore();
    }
  });

  it("reports an export and a share link by kind only", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    await client?.setConsent("productAnalytics", "granted");
    noteCutExported("timeline", "premiere_xml");
    noteShareLinkCreated("storyboard", "viewer");
    await client?.flush({ force: true });
    const events = sentBatches(fetchMock).flatMap((batch) => batch.events);
    expect(
      events
        .filter((event) => event.event !== "app_started" && event.event !== "app_locale")
        .map((event) => [event.event, event.properties])
    ).toEqual([
      ["cut_exported", { documentKind: "timeline", format: "premiere_xml", viewport: "desktop" }],
      [
        "share_link_created",
        { documentKind: "storyboard", role: "viewer", viewport: "desktop" }
      ]
    ]);
  });

  it("sends typed, bucketed events to its own server once granted", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    await client?.setConsent("productAnalytics", "granted");
    noteWorkflowRunStarted(JOB_ID, 12);
    noteWorkflowRunFinished(
      JOB_ID,
      "failed",
      new Error("Provider error reading /Users/alice/photo.png")
    );
    await client?.flush({ force: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`http://localhost:7777${ANALYTICS_INGEST_PATH}`);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ credentials: "omit" });
    const [batch] = sentBatches(fetchMock);
    expect(batch.events.map((event) => event.event)).toEqual([
      "workflow_run",
      "workflow_run_failed"
    ]);
    expect(batch.events[1].properties).toEqual({
      executionMode: "local",
      nodeCountBucket: "6-20",
      durationBucket: "<1s",
      errorCategory: "provider"
    });
    const serialized = JSON.stringify(batch);
    for (const leaked of [JOB_ID, "alice", "photo.png", "Provider error"]) {
      expect(serialized).not.toContain(leaked);
    }
  });

  it("keeps each client type's consent separate on one origin", async () => {
    const cloudStore = createWebStorageAnalyticsStore(window.localStorage, "cloud_web");
    const cloud = initProductAnalytics({ store: cloudStore, clientType: "cloud_web" });
    await cloud?.ready;
    await cloud?.setConsent("productAnalytics", "granted");
    resetProductAnalyticsForTests();

    const local = initProductAnalytics({ fetch: okFetch() });
    await local?.ready;
    expect(local?.getConsent().productAnalytics).toBe("unset");
    expect(local?.isEnabled()).toBe(false);
  });

  it("asks for consent only after a successful run", async () => {
    const client = initProductAnalytics({ fetch: okFetch() });
    await client?.ready;
    expect(isConsentPromptRequested()).toBe(false);
    noteWorkflowRunStarted(JOB_ID, 3);
    noteWorkflowRunFinished(JOB_ID, "failed", new Error("boom"));
    expect(isConsentPromptRequested()).toBe(false);
    noteWorkflowRunStarted(JOB_ID, 3);
    noteWorkflowRunFinished(JOB_ID, "completed");
    expect(isConsentPromptRequested()).toBe(true);
  });
});

describe("first session", () => {
  it("waits until first success rather than asking at the first Home view on Cloud or local", async () => {
    const local = initProductAnalytics({ fetch: okFetch() });
    await local?.ready;
    noteFirstRunViewed();
    expect(isConsentPromptRequested()).toBe(false);
    resetProductAnalyticsForTests();

    mockCloud = true;
    const cloud = initProductAnalytics({ fetch: okFetch() });
    await cloud?.ready;
    noteFirstRunViewed();
    expect(isConsentPromptRequested()).toBe(false);
    recordFirstResult("storyboard");
    expect(isConsentPromptRequested()).toBe(true);
  });

  it("holds Cloud's first steps until the answer, then sends them on yes", async () => {
    mockCloud = true;
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    noteFirstRunViewed();
    noteStarterSelected("storyboard");
    recordFirstResult("storyboard");
    await client?.flush({ force: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(window.localStorage.getItem(analyticsStorageKeys("cloud_web").queue)).toBeNull();

    await client?.setConsent("productAnalytics", "granted");
    await client?.flush({ force: true });
    const [batch] = sentBatches(fetchMock);
    expect(batch.events.map((event) => [event.event, event.properties])).toEqual([
      ["app_started", {}],
      ["app_locale", currentLocale()],
      ["first_run_viewed", { viewport: "desktop" }],
      ["starter_selected", { starter: "storyboard", viewport: "desktop" }],
      [
        "first_result",
        { feature: "storyboard", durationBucket: expect.any(String), viewport: "desktop" }
      ]
    ]);
  });

  it("drops the held steps when Cloud's answer is no", async () => {
    mockCloud = true;
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    noteFirstRunViewed();
    await client?.setConsent("productAnalytics", "denied");
    await client?.setConsent("productAnalytics", "granted");
    await client?.flush({ force: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("identity", () => {
  it("keeps the same anonymous ID across sign-in, because it never sees the account", async () => {
    const fetchMock = okFetch();
    const first = initProductAnalytics({ fetch: fetchMock });
    await first?.ready;
    await first?.setConsent("productAnalytics", "granted");
    trackProductEvent({ event: "workflow_created", properties: {} });
    await first?.flush({ force: true });
    const before = sentBatches(fetchMock)[0].events[0].anonymousId;

    // A sign-in reloads the app; nothing about the account reaches analytics.
    resetProductAnalyticsForTests();
    const second = initProductAnalytics({ fetch: fetchMock });
    await second?.ready;
    trackProductEvent({ event: "workflow_created", properties: {} });
    await second?.flush({ force: true });
    const after = sentBatches(fetchMock)[1].events[0].anonymousId;

    expect(before).toMatch(/^[0-9a-f-]{36}$/);
    expect(after).toBe(before);
    const source = readFileSync(join(__dirname, "..", "analytics.ts"), "utf8");
    expect(source).not.toMatch(/useAuth|supabase|session\.user|user_id|userId/);
  });
});

describe("desktop", () => {
  it("works without sign-in and reports the desktop client", async () => {
    mockIsElectron = true;
    const fetchMock = okFetch();
    const store = createMemoryAnalyticsStore();
    const client = initProductAnalytics({ store, fetch: fetchMock });
    await client?.ready;
    await client?.setConsent("productAnalytics", "granted");
    trackProductEvent({ event: "workflow_created", properties: {} });
    await client?.flush({ force: true });
    const [batch] = sentBatches(fetchMock);
    expect(batch.events[0]).toMatchObject({
      event: "workflow_created",
      clientType: "local_desktop",
      platform: "other"
    });
    expect(getProductAnalytics()).toBe(client);
  });
});

describe("app version", () => {
  it("reports the web build's version, not 0.0.0", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    await client?.setConsent("productAnalytics", "granted");
    trackProductEvent({ event: "workflow_created", properties: {} });
    await client?.flush({ force: true });
    const [batch] = sentBatches(fetchMock);
    expect(VERSION).toMatch(/^\d+\.\d+\.\d+/);
    expect(batch.events[0].appVersion).toBe(VERSION);
  });
});

describe("consent prompt count", () => {
  it("posts one record with no ID, time or answer, once per page load", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    noteConsentPromptShown();
    noteConsentPromptShown();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(`http://localhost:7777${ANALYTICS_CONSENT_PROMPT_PATH}`);
    expect(init).toMatchObject({ credentials: "omit", referrerPolicy: "no-referrer" });
    expect(JSON.parse(init?.body as string)).toEqual({
      schemaVersion: 1,
      clientType: "local_web",
      appVersion: VERSION,
      platform: "web",
      viewport: "desktop"
    });
  });

  it("sends nothing from the desktop app", async () => {
    mockIsElectron = true;
    const fetchMock = okFetch();
    const client = initProductAnalytics({ store: createMemoryAnalyticsStore(), fetch: fetchMock });
    await client?.ready;
    noteConsentPromptShown();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("sends nothing before init", () => {
    const original = globalThis.fetch;
    const fetchMock = okFetch();
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      noteConsentPromptShown();
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
    }
  });
});

describe("grantProductAnalytics", () => {
  it("turns analytics on and records where", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    await grantProductAnalytics("settings");
    expect(client?.getConsent().productAnalytics).toBe("granted");
    await client?.flush({ force: true });
    const events = sentBatches(fetchMock).flatMap((batch) => batch.events);
    expect(events.find((event) => event.event === "consent_granted")?.properties).toEqual({
      surface: "settings"
    });
  });
});

describe("consent prompt after use", () => {
  let hasFocus: jest.SpyInstance<boolean, []>;

  beforeEach(() => {
    jest.useFakeTimers();
    hasFocus = jest.spyOn(document, "hasFocus").mockReturnValue(true);
  });

  afterEach(() => {
    resetProductAnalyticsForTests();
    hasFocus.mockRestore();
    jest.useRealTimers();
  });

  const settle = async (): Promise<void> => {
    for (let i = 0; i < 5; i += 1) {
      await Promise.resolve();
    }
  };

  it("asks someone not yet asked after two minutes of use", async () => {
    const client = initProductAnalytics({ fetch: okFetch() });
    await client?.ready;
    await settle();
    jest.advanceTimersByTime(CONSENT_PROMPT_AFTER_USE_MS - 5_000);
    expect(isConsentPromptRequested()).toBe(false);
    jest.advanceTimersByTime(5_000);
    expect(isConsentPromptRequested()).toBe(true);
  });

  it("does not count time while the window is not in focus", async () => {
    hasFocus.mockReturnValue(false);
    const client = initProductAnalytics({ fetch: okFetch() });
    await client?.ready;
    await settle();
    jest.advanceTimersByTime(CONSENT_PROMPT_AFTER_USE_MS * 2);
    expect(isConsentPromptRequested()).toBe(false);
  });

  it("never asks someone who already answered", async () => {
    const store = createMemoryAnalyticsStore();
    const first = initProductAnalytics({ store, fetch: okFetch() });
    await first?.ready;
    await first?.setConsent("productAnalytics", "denied");
    resetProductAnalyticsForTests();

    const second = initProductAnalytics({ store, fetch: okFetch() });
    await second?.ready;
    await settle();
    jest.advanceTimersByTime(CONSENT_PROMPT_AFTER_USE_MS * 2);
    expect(isConsentPromptRequested()).toBe(false);
  });
});
