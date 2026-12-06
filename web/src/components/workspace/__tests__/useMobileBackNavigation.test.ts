import { act, renderHook } from "@testing-library/react";

import { useWorkspaceTabsStore } from "../../../stores/WorkspaceTabsStore";
import { useMobileBackNavigation } from "../useMobileBackNavigation";

jest.mock("../../../hooks/useProjects", () => ({
  useOpenNewProjectTab: () => jest.fn()
}));

const tab = (ref: string) => ({
  id: `workflow:${ref}`,
  type: "workflow" as const,
  ref,
  mode: "edit" as const,
  title: ref
});

const pop = (tabId: string) =>
  act(() => {
    window.dispatchEvent(
      new PopStateEvent("popstate", { state: { nodetoolTab: tabId } })
    );
  });

describe("useMobileBackNavigation", () => {
  beforeEach(() => {
    window.history.replaceState(null, "");
    useWorkspaceTabsStore.setState({
      tabs: [tab("a"), tab("b")],
      activeTabId: "workflow:b"
    });
  });

  it("goes back to the previous document", () => {
    renderHook(() => useMobileBackNavigation(true));
    pop("workflow:a");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe("workflow:a");
  });

  it("skips an entry whose document was closed", () => {
    const back = jest.spyOn(window.history, "back").mockImplementation(() => {});
    renderHook(() => useMobileBackNavigation(true));
    pop("workflow:gone");
    expect(back).toHaveBeenCalledTimes(1);
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe("workflow:b");
    back.mockRestore();
  });

  it("leaves history alone on wide screens", () => {
    renderHook(() => useMobileBackNavigation(false));
    pop("workflow:a");
    expect(useWorkspaceTabsStore.getState().activeTabId).toBe("workflow:b");
    expect(window.history.state).toBeNull();
  });
});
