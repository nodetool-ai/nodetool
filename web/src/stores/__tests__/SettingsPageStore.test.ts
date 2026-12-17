import {
  GENERAL_ADVANCED_ANCHORS,
  INTEGRATIONS_ADVANCED_ANCHORS,
  LEGACY_SETTINGS_TAB_SECTIONS,
  SETTINGS_DESTINATIONS,
  SETTINGS_SECTIONS,
  resolveSettingsTarget,
  useSettingsPageStore
} from "../SettingsPageStore";

describe("SettingsPageStore", () => {
  it("defaults to Models & providers (providers)", () => {
    expect(useSettingsPageStore.getState().section).toBe("providers");
  });

  beforeEach(() =>
    useSettingsPageStore.setState({
      section: "providers",
      anchor: null,
      anchorRequestId: 0
    })
  );

  it("selects a destination", () => {
    useSettingsPageStore.getState().setSection("general");
    expect(useSettingsPageStore.getState().section).toBe("general");
  });

  it("keeps the legacy ?tab=<n> order frozen, with newer destinations appended", () => {
    expect(SETTINGS_SECTIONS.slice(0, 6)).toEqual([
      "general",
      "providers",
      "integrations",
      "about",
      "privacy",
      "permissions"
    ]);
    expect(SETTINGS_SECTIONS.slice(6)).toEqual(["agents", "account"]);
    expect(LEGACY_SETTINGS_TAB_SECTIONS).toEqual([
      "general",
      "providers",
      "integrations",
      "about",
      "privacy",
      "permissions"
    ]);
  });

  it("lists the 7 primary destinations in priority order", () => {
    expect(SETTINGS_DESTINATIONS).toEqual([
      "providers",
      "general",
      "agents",
      "integrations",
      "account",
      "privacy",
      "about"
    ]);
  });

  it("resolves recognized anchors before legacy section names", () => {
    expect(resolveSettingsTarget("integrations", "mcp-integration")).toEqual({
      section: "agents",
      anchor: "mcp-integration"
    });
    expect(resolveSettingsTarget("integrations", "agent-access")).toEqual({
      section: "agents",
      anchor: "agent-access"
    });
    expect(
      resolveSettingsTarget("integrations", "external-mcp-servers")
    ).toEqual({
      section: "agents",
      anchor: "external-mcp-servers"
    });
    expect(resolveSettingsTarget("integrations", "browser-extension")).toEqual({
      section: "integrations",
      anchor: "browser-extension"
    });
    expect(resolveSettingsTarget("permissions")).toEqual({
      section: "agents",
      anchor: "tool-permissions"
    });
    expect(resolveSettingsTarget("general", "vaults")).toEqual({
      section: "account",
      anchor: "vaults"
    });
    expect(resolveSettingsTarget("general", "cloud-account")).toEqual({
      section: "account",
      anchor: "cloud-account"
    });
    expect(resolveSettingsTarget("general", "updates")).toEqual({
      section: "about",
      anchor: "updates"
    });
    expect(resolveSettingsTarget("integrations", "tool-permissions-code")).toEqual({
      section: "agents",
      anchor: "tool-permissions-code"
    });
  });

  it("applies canonical resolution in navigateTo and increments anchorRequestId", () => {
    useSettingsPageStore
      .getState()
      .navigateTo("integrations", "mcp-integration");
    expect(useSettingsPageStore.getState().section).toBe("agents");
    expect(useSettingsPageStore.getState().anchor).toBe("mcp-integration");
    const firstId = useSettingsPageStore.getState().anchorRequestId;
    expect(firstId).toBe(1);

    useSettingsPageStore.getState().setSection("permissions");
    expect(useSettingsPageStore.getState().section).toBe("agents");
    expect(useSettingsPageStore.getState().anchor).toBe("tool-permissions");
    expect(useSettingsPageStore.getState().anchorRequestId).toBe(firstId + 1);
  });

  it("tracks General and Integrations Advanced anchors and resolves deep links to them", () => {
    expect([...GENERAL_ADVANCED_ANCHORS]).toEqual([
      "editor",
      "canvas-navigation",
      "execution",
      "general-advanced"
    ]);
    expect(GENERAL_ADVANCED_ANCHORS.has("storage-history")).toBe(false);
    expect(GENERAL_ADVANCED_ANCHORS.has("appearance")).toBe(false);

    expect([...INTEGRATIONS_ADVANCED_ANCHORS]).toEqual([
      "rented-gpus",
      "observability",
      "data-and-storage",
      "other",
      "integrations-advanced"
    ]);
    expect(INTEGRATIONS_ADVANCED_ANCHORS.has("folders")).toBe(false);
    expect(INTEGRATIONS_ADVANCED_ANCHORS.has("connected-accounts")).toBe(false);

    expect(resolveSettingsTarget("providers", "execution")).toEqual({
      section: "general",
      anchor: "execution"
    });
    expect(resolveSettingsTarget("providers", "general-advanced")).toEqual({
      section: "general",
      anchor: "general-advanced"
    });
    expect(resolveSettingsTarget("general", "rented-gpus")).toEqual({
      section: "integrations",
      anchor: "rented-gpus"
    });
    expect(resolveSettingsTarget("general", "observability")).toEqual({
      section: "integrations",
      anchor: "observability"
    });
    expect(resolveSettingsTarget("general", "integrations-advanced")).toEqual({
      section: "integrations",
      anchor: "integrations-advanced"
    });
  });
});
