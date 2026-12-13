jest.mock("../../../lib/env", () => ({
  isLocalhost: false,
  isElectron: false
}));

import {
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
  it("does not suggest Antigravity on hosted deployments", () => {
    expect(tabHasMatches("providers", "antigravity")).toBe(false);
    expect(otherMatchingTabs("general", "antigravity")).toEqual([]);
  });

  it("routes provider names to Providers", () => {
    expect(tabHasMatches("providers", "openai")).toBe(true);
    expect(tabHasMatches("general", "openai")).toBe(false);
  });

  it("routes editor and canvas terms to General", () => {
    expect(tabHasMatches("general", "snap")).toBe(true);
    expect(tabHasMatches("general", "autosave")).toBe(true);
    expect(tabHasMatches("providers", "autosave")).toBe(false);
  });

  it("routes MCP and folders to Integrations", () => {
    expect(tabHasMatches("integrations", "mcp")).toBe(true);
    expect(tabHasMatches("integrations", "folders")).toBe(true);
    expect(tabHasMatches("general", "mcp")).toBe(false);
  });

  // The local model servers, ComfyUI's address among them, moved to
  // "On this computer" on Models & providers (review F1).
  it("finds the ComfyUI address on Models & providers, where its field is", () => {
    expect(tabHasMatches("providers", "ComfyUI")).toBe(true);
  });

  it("gates desktop update keywords behind update availability (N6)", () => {
    expect(tabHasMatches("general", "check for updates")).toBe(false);
    expect(tabHasMatches("general", "software update")).toBe(false);
    expect(tabHasMatches("general", "automatic updates")).toBe(false);
    expect(otherMatchingTabs("about", "software update")).toEqual([]);

    expect(
      tabHasMatches("general", "check for updates", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      tabHasMatches("general", "software update", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      tabHasMatches("general", "automatic updates", {
        includeDesktopUpdates: true
      })
    ).toBe(true);
    expect(
      otherMatchingTabs("about", "software update", {
        includeDesktopUpdates: true
      })
    ).toEqual(["general"]);
  });
});

describe("otherMatchingTabs", () => {
  it("returns nothing when search is empty", () => {
    expect(otherMatchingTabs("general", "")).toEqual([]);
  });

  it("names the other tabs that match", () => {
    expect(otherMatchingTabs("general", "openai")).toEqual(["providers"]);
    expect(otherMatchingTabs("providers", "mcp")).toEqual(["integrations"]);
  });

  it("exposes human labels for those tabs", () => {
    expect(settingsTabLabel("providers")).toBe("Models & providers");
  });
});
