/**
 * Funnel analytics: Home entries once per session, provider setup opens with
 * their trigger, key saves by provider kind only, nothing before consent.
 */
import type { AnalyticsBatch, AnalyticsEnvelope } from "@nodetool-ai/analytics";

jest.mock("../env", () => ({ isElectron: false }));

jest.mock("../runtimeConfig", () => ({
  isCloudProfile: () => false,
  getRuntimeConfig: () => ({ version: "0.8.4" })
}));

import { initProductAnalytics, resetProductAnalyticsForTests } from "../analytics";
import {
  homeEntryForCard,
  noteHomeStartUsed,
  noteProviderKeySaved,
  providerForSecretKey,
  providerSetupOpen,
  resetFunnelAnalyticsForTests,
  startFunnelAnalytics
} from "../funnelAnalytics";
import {
  openProviderOnboarding,
  useProviderOnboardingStore
} from "../../stores/ProviderOnboardingStore";

type FetchMock = jest.Mock<Promise<Response>, [RequestInfo | URL, RequestInit?]>;

const okFetch = (): FetchMock =>
  jest.fn<Promise<Response>, [RequestInfo | URL, RequestInit?]>(
    async () => ({ ok: true, status: 202 }) as Response
  );

const sentEvents = (fetchMock: FetchMock): AnalyticsEnvelope[] =>
  fetchMock.mock.calls.flatMap(
    ([, init]) => (JSON.parse(init?.body as string) as AnalyticsBatch).events
  );

const funnelEvents = (events: readonly AnalyticsEnvelope[]) =>
  events
    .filter((e) =>
      ["home_start_used", "provider_setup_opened", "provider_key_saved"].includes(e.event)
    )
    .map((e) => ({ event: e.event, properties: e.properties }));

const grantedClient = async () => {
  const fetchMock = okFetch();
  const client = initProductAnalytics({ fetch: fetchMock });
  await client?.ready;
  await client?.setConsent("productAnalytics", "granted");
  return { client, fetchMock };
};

beforeEach(() => {
  window.localStorage.clear();
  resetFunnelAnalyticsForTests();
  resetProductAnalyticsForTests();
  useProviderOnboardingStore.getState().dismiss();
});

afterEach(() => {
  resetFunnelAnalyticsForTests();
  resetProductAnalyticsForTests();
});

describe("funnel analytics", () => {
  it("sends nothing before consent", async () => {
    const fetchMock = okFetch();
    const client = initProductAnalytics({ fetch: fetchMock });
    await client?.ready;
    startFunnelAnalytics();
    noteHomeStartUsed("prompt", "first_run");
    openProviderOnboarding({ capability: "text_to_image" });
    noteProviderKeySaved("OPENAI_API_KEY", "provider_setup");
    await client?.flush();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports each Home entry once per Home state and session", async () => {
    const { client, fetchMock } = await grantedClient();
    noteHomeStartUsed("card_image", "returning");
    noteHomeStartUsed("card_image", "returning");
    noteHomeStartUsed("card_image", "first_run");
    noteHomeStartUsed("recent_project", "returning");
    await client?.flush();
    expect(funnelEvents(sentEvents(fetchMock))).toEqual([
      { event: "home_start_used", properties: { entry: "card_image", homeState: "returning", viewport: "desktop" } },
      { event: "home_start_used", properties: { entry: "card_image", homeState: "first_run", viewport: "desktop" } },
      { event: "home_start_used", properties: { entry: "recent_project", homeState: "returning", viewport: "desktop" } }
    ]);
  });

  it("reports every provider setup open and each saved key, never the key name", async () => {
    const { client, fetchMock } = await grantedClient();
    startFunnelAnalytics();
    openProviderOnboarding({ capability: "text_to_video", reason: "Pick a video model" });
    useProviderOnboardingStore.getState().dismiss();
    openProviderOnboarding({ authFailure: { provider: "openai" }, highlightSecretKey: "OPENAI_API_KEY" });
    // Already open: no second report.
    openProviderOnboarding();
    noteProviderKeySaved("OPENAI_API_KEY", "provider_setup");
    noteProviderKeySaved("MY_PRIVATE_SERVICE_TOKEN", "settings");
    await client?.flush();
    const events = sentEvents(fetchMock);
    expect(funnelEvents(events)).toEqual([
      { event: "provider_setup_opened", properties: { trigger: "blocked", capability: "text_to_video", viewport: "desktop" } },
      { event: "provider_setup_opened", properties: { trigger: "auth_failure", capability: "any", viewport: "desktop" } },
      { event: "provider_key_saved", properties: { provider: "openai", surface: "provider_setup", viewport: "desktop" } },
      { event: "provider_key_saved", properties: { provider: "other", surface: "settings", viewport: "desktop" } }
    ]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("MY_PRIVATE_SERVICE_TOKEN");
    expect(serialized).not.toContain("Pick a video model");
  });
});

describe("mappings", () => {
  it("maps Home cards to entries and unknown cards to nothing", () => {
    expect(homeEntryForCard("image")).toBe("card_image");
    expect(homeEntryForCard("blank-document")).toBe("card_blank_document");
    expect(homeEntryForCard("comfy-workflow")).toBe("card_comfy");
    expect(homeEntryForCard("toString")).toBeNull();
    expect(homeEntryForCard("unknown")).toBeNull();
  });

  it("maps well-known secret keys to providers and every other key to other", () => {
    expect(providerForSecretKey("HF_TOKEN")).toBe("huggingface");
    expect(providerForSecretKey("REPLICATE_API_TOKEN")).toBe("replicate");
    expect(providerForSecretKey("SERPAPI_API_KEY")).toBe("other");
    expect(providerForSecretKey("constructor")).toBe("other");
  });

  it("reads the dialog trigger from its options", () => {
    expect(providerSetupOpen({})).toEqual({ trigger: "browse", capability: "any" });
    expect(providerSetupOpen({ highlightSecretKey: "FAL_API_KEY" })).toEqual({ trigger: "blocked", capability: "any" });
    expect(providerSetupOpen({ capability: "lip_sync" })).toEqual({ trigger: "blocked", capability: "lip_sync" });
    expect(providerSetupOpen({ capability: "made_up" })).toEqual({ trigger: "browse", capability: "any" });
  });
});
