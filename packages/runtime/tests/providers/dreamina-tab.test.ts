import { afterEach, describe, expect, it, vi } from "vitest";
import { memoryPendingStore, setDreaminaPendingStore } from "../../src/providers/dreamina-pending.js";
import { DreaminaProvider } from "../../src/providers/dreamina-provider.js";

const mocks = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock("@nodetool-ai/browser", () => ({ createExtensionPage: mocks.open }));

afterEach(() => {
  setDreaminaPendingStore(null);
  vi.clearAllMocks();
});

describe("Dreamina tab", () => {
  it("unfreezes a background tab before each script", async () => {
    setDreaminaPendingStore(memoryPendingStore());
    const steps: string[] = [];
    mocks.open.mockResolvedValue({
      page: {
        evaluate: vi.fn(async (expression: string) => {
          if (expression === "location.hostname") return "dreamina.capcut.com";
          steps.push(expression.includes("/passport/web/account/info/") ? "login check" : "script");
          // Stop after the login check: the order of the first two steps is the point.
          return { data: {} };
        })
      },
      client: { Page: { setWebLifecycleState: vi.fn(async ({ state }: { state: string }) => { steps.push(`lifecycle ${state}`); }) } },
      close: vi.fn(async () => undefined)
    });
    await expect(new DreaminaProvider().textToMusic({ model: { id: "instrumental", name: "Dreamina Instrumental", provider: "dreamina" }, prompt: "x" }))
      .rejects.toThrow("not logged in");
    expect(steps).toEqual(["lifecycle active", "login check"]);
  });
});
