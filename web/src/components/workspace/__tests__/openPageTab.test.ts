import { openPageTab, openSettingsTab } from "../openPageTab";
import { useWorkspaceTabsStore, tabId } from "../../../stores/WorkspaceTabsStore";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";

const mockNavigateTo = jest.fn();
jest.mock("../../../lib/appNavigation", () => ({
  navigateTo: (to: string) => mockNavigateTo(to)
}));

beforeEach(() => {
  mockNavigateTo.mockClear();
  useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
  useSettingsPageStore.setState({
    section: "general",
    anchor: null,
    anchorRequestId: 0
  });
});

describe("openPageTab", () => {
  it("opens the page as a tab and focuses the workspace", () => {
    openPageTab("costs");

    const { tabs, activeTabId } = useWorkspaceTabsStore.getState();
    expect(tabs).toEqual([
      expect.objectContaining({
        type: "page",
        ref: "costs",
        mode: "view",
        title: "Costs"
      })
    ]);
    expect(activeTabId).toBe(tabId("page", "costs"));
    expect(mockNavigateTo).toHaveBeenCalledWith("/workspace");
  });
});

describe("openSettingsTab", () => {
  it("defaults to Models & providers (providers)", () => {
    openSettingsTab();

    expect(useSettingsPageStore.getState().section).toBe("providers");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe(
      tabId("page", "settings")
    );
  });

  it("selects the requested section before opening the tab", () => {
    openSettingsTab("general");

    expect(useSettingsPageStore.getState().section).toBe("general");
  });

  it("focuses the existing tab rather than duplicating it", () => {
    openSettingsTab();
    openSettingsTab("integrations");

    expect(useWorkspaceTabsStore.getState().tabs).toHaveLength(1);
    expect(useSettingsPageStore.getState().section).toBe("integrations");
  });

  it("routes legacy anchors to their canonical destination and increments anchorRequestId", () => {
    openSettingsTab("integrations", "mcp-integration");

    expect(useSettingsPageStore.getState().section).toBe("agents");
    expect(useSettingsPageStore.getState().anchor).toBe("mcp-integration");
    const firstId = useSettingsPageStore.getState().anchorRequestId;
    expect(firstId).toBeGreaterThan(0);

    openSettingsTab("integrations", "mcp-integration");
    expect(useSettingsPageStore.getState().anchorRequestId).toBe(firstId + 1);

    openSettingsTab("integrations", "browser-extension");
    expect(useSettingsPageStore.getState().section).toBe("integrations");
    expect(useSettingsPageStore.getState().anchor).toBe("browser-extension");

    openSettingsTab("providers");
    expect(useSettingsPageStore.getState().anchor).toBeNull();
  });
});
