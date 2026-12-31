jest.mock("../../../lib/env", () => ({
  isLocalhost: false,
  isElectron: false
}));
let mockCloudProfile = false;
jest.mock("../../../lib/runtimeConfig", () => ({
  ...jest.requireActual("../../../lib/runtimeConfig"),
  isCloudProfile: () => mockCloudProfile
}));

import {
  matchesGeneralAdvancedSearch,
  matchesIntegrationsAdvancedSearch,
  matchesSearch,
  otherMatchingTabs,
  settingsTabLabel,
  tabHasMatches
} from "../settingsSearch";

describe("matchesSearch", () => {
  it("shows every row when the query is empty", () => {
    expect(matchesSearch("mcp servers", "")).toBe(true);
    expect(matchesSearch("mcp servers", "   ")).toBe(true);
  });

  it("matches a substring without regard to case", () => {
    expect(matchesSearch("MCP Servers Claude Desktop", "mcp")).toBe(true);
    expect(matchesSearch("MCP Servers Claude Desktop", "desktop")).toBe(true);
    expect(matchesSearch("MCP Servers Claude Desktop", "openai")).toBe(false);
  });
});

describe("tabHasMatches", () => {
  beforeEach(() => {
    mockCloudProfile = false;
  });

  it("does not suggest Antigravity on hosted deployments", () => {
    expect(tabHasMatches("providers", "antigravity")).toBe(false);
    expect(otherMatchingTabs("general", "antigravity")).toEqual([]);
  });

  it("routes provider names and provider options to Models & providers", () => {
    expect(tabHasMatches("providers", "openai")).toBe(true);
    expect(tabHasMatches("providers", "provider options")).toBe(true);
    expect(tabHasMatches("general", "openai")).toBe(false);
  });

  it("routes editor, canvas, and autosave terms to General", () => {
    expect(tabHasMatches("general", "snap")).toBe(true);
    expect(tabHasMatches("general", "autosave")).toBe(true);
    expect(tabHasMatches("providers", "autosave")).toBe(false);
    expect(otherMatchingTabs("providers", "autosave")).toEqual(["general"]);
  });

  it("routes MCP and tool permissions to Agents & tools", () => {
    expect(tabHasMatches("agents", "mcp")).toBe(true);
    expect(tabHasMatches("agents", "permissions")).toBe(true);
    expect(tabHasMatches("integrations", "mcp")).toBe(false);
    expect(tabHasMatches("general", "mcp")).toBe(false);
  });

  it("routes folders and search to Connections & services", () => {
    expect(tabHasMatches("integrations", "folders")).toBe(true);
    expect(tabHasMatches("integrations", "library search")).toBe(true);
  });

  it("routes vaults and cloud account to Account & access", () => {
    expect(tabHasMatches("account", "vaults")).toBe(true);
    expect(tabHasMatches("account", "cloud account")).toBe(true);
    expect(tabHasMatches("general", "vaults")).toBe(false);
  });

  // The local model servers, ComfyUI's address among them, moved to
  // "On this computer" on Models & providers (review F1).
  it("finds the ComfyUI address on Models & providers, where its field is", () => {
    expect(tabHasMatches("providers", "ComfyUI")).toBe(true);
  });

  it("gates desktop update keywords behind update availability on About & updates (N6)", () => {
    expect(tabHasMatches("about", "check for updates")).toBe(false);
    expect(tabHasMatches("about", "software update")).toBe(false);
    expect(tabHasMatches("about", "automatic updates")).toBe(false);
    expect(otherMatchingTabs("general", "software update")).toEqual([]);

    expect(
      tabHasMatches("about", "check for updates", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      tabHasMatches("about", "software update", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      tabHasMatches("about", "automatic updates", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      otherMatchingTabs("general", "software update", {
        includeDesktopUpdates: true
      })
    ).toEqual(["about"]);
  });

  it("matches cloud-excluded OAuth providers only when a disconnect card is connected", () => {
    mockCloudProfile = true;
    expect(tabHasMatches("providers", "Runway")).toBe(false);
    expect(otherMatchingTabs("general", "Runway")).toEqual([]);

    expect(
      tabHasMatches("providers", "Runway", {
        connectedExcludedProviderKeys: ["RUNWAY_ACCESS_TOKEN"]
      })
    ).toBe(true);
    expect(
      otherMatchingTabs("general", "Runway", {
        connectedExcludedProviderKeys: ["RUNWAY_ACCESS_TOKEN"]
      })
    ).toEqual(["providers"]);
    expect(
      tabHasMatches("providers", "Pika", {
        connectedExcludedProviderKeys: ["RUNWAY_ACCESS_TOKEN"]
      })
    ).toBe(false);
  });
});

describe("otherMatchingTabs", () => {
  it("returns nothing when search is empty", () => {
    expect(otherMatchingTabs("general", "")).toEqual([]);
  });

  it("names the other destinations that match and respects visibleDestinations", () => {
    expect(otherMatchingTabs("general", "openai")).toEqual(["providers"]);
    expect(otherMatchingTabs("providers", "mcp")).toEqual(["agents"]);
    expect(
      otherMatchingTabs("general", "vaults", {
        visibleDestinations: ["providers", "general", "agents", "integrations", "privacy", "about"]
      })
    ).toEqual([]);
    expect(
      otherMatchingTabs("general", "vaults", {
        visibleDestinations: [
          "providers",
          "general",
          "agents",
          "integrations",
          "account",
          "privacy",
          "about"
        ]
      })
    ).toEqual(["account"]);
  });

  it("exposes human labels for all destinations", () => {
    expect(settingsTabLabel("providers")).toBe("Models & providers");
    expect(settingsTabLabel("agents")).toBe("Agents & tools");
    expect(settingsTabLabel("integrations")).toBe("Connections & services");
    expect(settingsTabLabel("account")).toBe("Account & access");
    expect(settingsTabLabel("about")).toBe("About & updates");
  });
});

describe("advanced section search matching", () => {
  it("matches only General > Advanced settings (Editor, Execution, Canvas navigation)", () => {
    expect(matchesGeneralAdvancedSearch("")).toBe(false);
    expect(matchesGeneralAdvancedSearch("theme")).toBe(false);
    expect(matchesGeneralAdvancedSearch("autosave")).toBe(false);
    expect(matchesGeneralAdvancedSearch("storage")).toBe(false);

    expect(matchesGeneralAdvancedSearch("grid snap")).toBe(true);
    expect(matchesGeneralAdvancedSearch("execution")).toBe(true);
    expect(matchesGeneralAdvancedSearch("select nodes")).toBe(true);
    expect(matchesGeneralAdvancedSearch("webcodecs")).toBe(true);
    expect(matchesGeneralAdvancedSearch("audio buffer")).toBe(true);
  });

  it("matches only Connections & services > Advanced settings (Rented GPUs, Observability, Data & storage, Other)", () => {
    expect(matchesIntegrationsAdvancedSearch("")).toBe(false);
    expect(matchesIntegrationsAdvancedSearch("connected accounts")).toBe(false);
    expect(matchesIntegrationsAdvancedSearch("folders")).toBe(false);
    expect(matchesIntegrationsAdvancedSearch("browser extension")).toBe(false);

    expect(matchesIntegrationsAdvancedSearch("runpod")).toBe(true);
    expect(matchesIntegrationsAdvancedSearch("rented gpu")).toBe(true);
    expect(matchesIntegrationsAdvancedSearch("traceloop")).toBe(true);
    expect(matchesIntegrationsAdvancedSearch("supabase")).toBe(true);
    expect(matchesIntegrationsAdvancedSearch("hf-mirror")).toBe(true);

    expect(
      matchesIntegrationsAdvancedSearch("runpod", { includeRentedGpus: false })
    ).toBe(false);
    expect(
      matchesIntegrationsAdvancedSearch("traceloop", {
        includeRemoteAdvanced: false
      })
    ).toBe(false);
  });
});
