/**
 * Opt-in, anonymous product analytics for the browser clients: the hosted web
 * app (`cloud_web`), the desktop renderer (`local_desktop`) and a self-hosted
 * or locally served web UI (`local_web`). See docs/analytics.md.
 *
 * Nothing is sent until the person turns product analytics on in Settings →
 * Privacy, with one exception on the web clients: when the consent prompt
 * appears, an ID-less count of that is sent (`noteConsentPromptShown`). The
 * desktop app sends nothing before consent. Consent, the anonymous ID and the
 * unsent queue live in this browser's storage under a key per client type, so
 * they are never tied to an account, never change at sign-in or sign-out, and
 * never carry over between Cloud, local web and desktop. Events go same-origin
 * to the app's own server (`/api/analytics/v1/events`), which validates them
 * and relays only the body.
 *
 * Analytics never affects the product: every function here swallows its own
 * errors.
 */
import {
  ANALYTICS_CONSENT_PROMPT_PATH,
  ANALYTICS_INGEST_PATH,
  ANALYTICS_SCHEMA_VERSION,
  CONSENT_PROMPT_CLIENT_TYPES,
  bucketDuration,
  bucketLanguage,
  bucketNodeCount,
  bucketTimeZoneRegion,
  bucketViewport,
  categorizeError,
  createAnalyticsClient,
  createFetchTransport,
  createWebStorageAnalyticsStore,
  normalizeAppVersion,
  platformFromNode,
  sendConsentPromptShown,
  type AnalyticsClient,
  type AnalyticsClientType,
  type AnalyticsEvent,
  type AnalyticsPlatform,
  type AnalyticsStore,
  type ModeDocumentKind,
  type EditorMode,
  type ConsentSurface,
  type ExecutionMode,
  type ExportFormat,
  type ExportDocumentKind,
  type Feature,
  type FirstRunStarter,
  type NodeCountBucket,
  type SharedDocumentKind,
  type ShareLinkRole,
  type TimeZoneRegion,
  type UiLanguage,
  type ViewportClass
} from "@nodetool-ai/analytics";
import { VERSION } from "../config/constants";
import { BASE_URL } from "../stores/BASE_URL";
import { isElectron } from "./env";
import { isCloudProfile } from "./runtimeConfig";

/**
 * The client type comes from how the app is running, never from the user
 * agent: the desktop shell exposes `window.api`, and the server reports
 * whether it runs the cloud profile.
 */
export const resolveWebClientType = (): AnalyticsClientType => {
  if (isElectron) {
    return "local_desktop";
  }
  return isCloudProfile() ? "cloud_web" : "local_web";
};

const resolvePlatform = (clientType: AnalyticsClientType): AnalyticsPlatform => {
  if (clientType !== "local_desktop") {
    return "web";
  }
  const platform =
    typeof window !== "undefined" ? window.api?.platform : undefined;
  return typeof platform === "string" ? platformFromNode(platform) : "other";
};

const browserStore = (clientType: AnalyticsClientType): AnalyticsStore | null => {
  try {
    if (typeof window === "undefined" || !window.localStorage) {
      return null;
    }
    return createWebStorageAnalyticsStore(window.localStorage, clientType);
  } catch {
    // Storage is blocked: analytics stays off.
    return null;
  }
};

let client: AnalyticsClient | null = null;
let unloadListener: (() => void) | null = null;
let fetchOverride: typeof globalThis.fetch | undefined;

export interface InitProductAnalyticsOptions {
  /** Overrides for tests. */
  store?: AnalyticsStore;
  fetch?: typeof globalThis.fetch;
  clientType?: AnalyticsClientType;
}

/**
 * Create the browser's analytics client once the runtime config is known.
 * Safe to call more than once. Records `app_started`, which is only sent if
 * consent is (or later becomes) granted for this client.
 */
export const initProductAnalytics = (
  options: InitProductAnalyticsOptions = {}
): AnalyticsClient | null => {
  if (client) {
    return client;
  }
  try {
    const clientType = options.clientType ?? resolveWebClientType();
    const store = options.store ?? browserStore(clientType);
    if (!store) {
      return null;
    }
    fetchOverride = options.fetch;
    client = createAnalyticsClient({
      clientType,
      // Cloud holds first-session events in memory until the user answers the
      // consent prompt (after first success or 2 minutes of use) and sends them
      // only if the answer is yes.
      holdUntilAnswered: clientType === "cloud_web",
      // The version of this app build, from web/package.json at build time.
      // The server's version is not used: a bundled server cannot always read it.
      appVersion: normalizeAppVersion(VERSION),
      platform: resolvePlatform(clientType),
      store,
      transport: createFetchTransport({
        url: `${BASE_URL}${ANALYTICS_INGEST_PATH}`,
        fetch: options.fetch,
        keepalive: true
      })
    });
    client.track({ event: "app_started", properties: {} });
    client.track({ event: "app_locale", properties: currentLocale() });
    if (typeof window !== "undefined") {
      const active = client;
      unloadListener = () => {
        void active.endSession();
      };
      window.addEventListener("pagehide", unloadListener);
    }
    startConsentPromptUsageTimer(client);
    return client;
  } catch {
    client = null;
    return null;
  }
};

/** The browser's analytics client, or null before init or when storage is blocked. */
export const getProductAnalytics = (): AnalyticsClient | null => client;

let consentPromptRequested = false;
const consentPromptListeners = new Set<() => void>();

/**
 * The consent question is asked once: after the person's first successful
 * run or first result, or after {@link CONSENT_PROMPT_AFTER_USE_MS} of use
 * in a session. This flag says one of those happened this session.
 */
export const isConsentPromptRequested = (): boolean => consentPromptRequested;

export const subscribeConsentPrompt = (listener: () => void): (() => void) => {
  consentPromptListeners.add(listener);
  return () => {
    consentPromptListeners.delete(listener);
  };
};

const requestConsentPrompt = (): void => {
  if (consentPromptRequested) {
    return;
  }
  consentPromptRequested = true;
  for (const listener of consentPromptListeners) {
    listener();
  }
};

/**
 * Time the app must be open and in use, in this session, before anyone not
 * yet asked is asked. The other triggers only reach new people: the first-run
 * starters retire after a first result, and many people never finish a run.
 */
export const CONSENT_PROMPT_AFTER_USE_MS = 2 * 60 * 1000;
const CONSENT_PROMPT_TICK_MS = 5 * 1000;
let usageTimer: ReturnType<typeof setInterval> | null = null;

const isWindowInUse = (): boolean =>
  typeof document !== "undefined" &&
  document.visibilityState === "visible" &&
  document.hasFocus();

const startConsentPromptUsageTimer = (active: AnalyticsClient): void => {
  if (typeof window === "undefined" || usageTimer) {
    return;
  }
  void active.ready.then(() => {
    const consent = active.getConsent();
    if (
      client !== active ||
      usageTimer ||
      consent.productAnalytics !== "unset" ||
      consent.promptedAt !== null
    ) {
      return;
    }
    let usedMs = 0;
    usageTimer = setInterval(() => {
      if (isWindowInUse()) {
        usedMs += CONSENT_PROMPT_TICK_MS;
      }
      if (usedMs >= CONSENT_PROMPT_AFTER_USE_MS || consentPromptRequested) {
        stopConsentPromptUsageTimer();
        requestConsentPrompt();
      }
    }, CONSENT_PROMPT_TICK_MS);
  });
};

const stopConsentPromptUsageTimer = (): void => {
  if (usageTimer) {
    clearInterval(usageTimer);
    usageTimer = null;
  }
};

let consentPromptShownNoted = false;

const canReportConsentPrompt = (clientType: AnalyticsClientType): boolean =>
  CONSENT_PROMPT_CLIENT_TYPES.includes(clientType);

/**
 * The consent prompt appeared. On the web clients, sends the one record
 * allowed without consent: client type, app version, platform and viewport,
 * with no ID, time or answer. The desktop app sends nothing. The server counts it per day, so the share of people who said yes
 * can be worked out. Sent once per page load.
 */
export const noteConsentPromptShown = (): void => {
  try {
    // The desktop app sends nothing before consent, not even this count.
    if (consentPromptShownNoted || !client || !canReportConsentPrompt(client.clientType)) {
      return;
    }
    consentPromptShownNoted = true;
    const clientType = client.clientType;
    void sendConsentPromptShown(
      {
        url: `${BASE_URL}${ANALYTICS_CONSENT_PROMPT_PATH}`,
        fetch: fetchOverride,
        keepalive: true
      },
      {
        schemaVersion: ANALYTICS_SCHEMA_VERSION,
        clientType,
        appVersion: normalizeAppVersion(VERSION),
        platform: resolvePlatform(clientType),
        viewport: currentViewport()
      }
    ).catch(() => false);
  } catch {
    // Analytics never affects the product.
  }
};

/**
 * Turn product analytics on and record where the person did it. The
 * `consent_granted` event is sent like any other, after consent.
 */
export const grantProductAnalytics = async (surface: ConsentSurface): Promise<void> => {
  try {
    if (!client) {
      return;
    }
    await client.setConsent("productAnalytics", "granted");
    trackProductEvent({ event: "consent_granted", properties: { surface } });
  } catch {
    // Analytics never affects the product.
  }
};

/** For tests: drop the client so the next init starts fresh. */
export const resetProductAnalyticsForTests = (): void => {
  if (unloadListener && typeof window !== "undefined") {
    window.removeEventListener("pagehide", unloadListener);
  }
  unloadListener = null;
  stopConsentPromptUsageTimer();
  consentPromptShownNoted = false;
  fetchOverride = undefined;
  client?.shutdown();
  client = null;
  runStarts.clear();
  consentPromptRequested = false;
  firstRunViewedNoted = false;
};

export const currentViewport = (): ViewportClass =>
  bucketViewport(typeof window === "undefined" ? Number.NaN : window.innerWidth);

/**
 * The requested language's primary subtag and the time zone's continent. The
 * full language tag and the time zone are bucketed here and never sent.
 */
export const currentLocale = (): { language: UiLanguage; region: TimeZoneRegion } => {
  let timeZone: string | undefined;
  try {
    timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    timeZone = undefined;
  }
  return {
    language: bucketLanguage(typeof navigator === "undefined" ? undefined : navigator.language),
    region: bucketTimeZoneRegion(timeZone)
  };
};

let firstRunViewedNoted = false;

/**
 * Home showed the first-run starters. Recorded once per page load.
 * Consent is asked after a first success or two minutes of use on both local
 * and Cloud so it never competes with first-run setup at second 0.
 */
export const noteFirstRunViewed = (): void => {
  try {
    if (firstRunViewedNoted) {
      return;
    }
    firstRunViewedNoted = true;
    trackProductEvent({
      event: "first_run_viewed",
      properties: { viewport: currentViewport() }
    });
  } catch {
    // Analytics never affects the product.
  }
};

/** A first-run starter on Home was picked. */
export const noteStarterSelected = (starter: FirstRunStarter): void => {
  trackProductEvent({
    event: "starter_selected",
    properties: { starter, viewport: currentViewport() }
  });
};

/** An export finished and its file reached the person. */
export const noteCutExported = (
  documentKind: ExportDocumentKind,
  format: ExportFormat
): void => {
  trackProductEvent({
    event: "cut_exported",
    properties: { documentKind, format, viewport: currentViewport() }
  });
};

/** The person switched a document between its Simple and Expert editor. */
export const noteEditorModeSet = (
  documentKind: ModeDocumentKind,
  mode: EditorMode
): void => {
  trackProductEvent({
    event: "editor_mode_set",
    properties: { documentKind, mode, viewport: currentViewport() }
  });
};

/** The owner made a share link for a document of this kind. */
export const noteShareLinkCreated = (
  documentKind: SharedDocumentKind,
  role: ShareLinkRole
): void => {
  trackProductEvent({
    event: "share_link_created",
    properties: { documentKind, role, viewport: currentViewport() }
  });
};

/**
 * Records `first_result`. Call it through `noteFirstResult` in
 * `lib/firstResult.ts`, which decides whether this result is the first.
 */
export const recordFirstResult = (feature: Feature): void => {
  try {
    const sincePageLoad =
      typeof performance === "undefined" ? Number.NaN : performance.now();
    trackProductEvent({
      event: "first_result",
      properties: {
        feature,
        durationBucket: bucketDuration(sincePageLoad),
        viewport: currentViewport()
      }
    });
    requestConsentPrompt();
  } catch {
    // Analytics never affects the product.
  }
};

/** Record one typed event. A no-op without consent. */
export const trackProductEvent = (event: AnalyticsEvent): void => {
  try {
    client?.track(event);
  } catch {
    // Analytics never affects the product.
  }
};

const executionMode = (): ExecutionMode =>
  client && resolveWebClientType() === "cloud_web" ? "cloud" : "local";

interface RunStart {
  startedAt: number;
  nodeCountBucket: NodeCountBucket;
  executionMode: ExecutionMode;
}

/** In-flight runs by job ID. The ID never leaves this map. */
const runStarts = new Map<string, RunStart>();
const MAX_TRACKED_RUNS = 100;

/** A workflow run started. Takes only the node count, which is bucketed. */
export const noteWorkflowRunStarted = (jobId: string, nodeCount: number): void => {
  try {
    if (!client) {
      return;
    }
    const start: RunStart = {
      startedAt: Date.now(),
      nodeCountBucket: bucketNodeCount(nodeCount),
      executionMode: executionMode()
    };
    if (runStarts.size >= MAX_TRACKED_RUNS) {
      const oldest = runStarts.keys().next().value;
      if (oldest !== undefined) {
        runStarts.delete(oldest);
      }
    }
    runStarts.set(jobId, start);
    trackProductEvent({
      event: "workflow_run",
      properties: {
        executionMode: start.executionMode,
        nodeCountBucket: start.nodeCountBucket
      }
    });
  } catch {
    // Analytics never affects a run.
  }
};

/**
 * A workflow run ended. The error message is reduced to a category here and
 * is never sent.
 */
export const noteWorkflowRunFinished = (
  jobId: string,
  status: "completed" | "failed" | "cancelled",
  error?: unknown
): void => {
  try {
    const start = runStarts.get(jobId);
    if (!start) {
      return;
    }
    runStarts.delete(jobId);
    const base = {
      executionMode: start.executionMode,
      nodeCountBucket: start.nodeCountBucket,
      durationBucket: bucketDuration(Date.now() - start.startedAt)
    };
    if (status === "completed") {
      trackProductEvent({ event: "workflow_run_succeeded", properties: base });
      requestConsentPrompt();
      return;
    }
    trackProductEvent({
      event: "workflow_run_failed",
      properties: {
        ...base,
        errorCategory: status === "cancelled" ? "cancelled" : categorizeError(error)
      }
    });
  } catch {
    // Analytics never affects a run.
  }
};
