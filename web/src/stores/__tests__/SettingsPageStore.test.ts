import {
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
});
