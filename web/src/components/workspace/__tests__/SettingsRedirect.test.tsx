import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

import { SettingsRedirect } from "../RouteRedirects";
import { useWorkspaceTabsStore, tabId } from "../../../stores/WorkspaceTabsStore";
import { useSettingsPageStore } from "../../../stores/SettingsPageStore";

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/settings" element={<SettingsRedirect />} />
        <Route path="/workspace" element={<div>workspace</div>} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  useWorkspaceTabsStore.setState({ tabs: [], activeTabId: null });
  useSettingsPageStore.setState({
    section: "providers",
    anchor: null,
    anchorRequestId: 0
  });
});

it("opens the settings tab on general when no tab query param is passed", () => {
  renderAt("/settings");

  expect(screen.getByText("workspace")).toBeInTheDocument();
  expect(useWorkspaceTabsStore.getState().activeTabId).toBe(
    tabId("page", "settings")
  );
  expect(useSettingsPageStore.getState().section).toBe("general");
  expect(useSettingsPageStore.getState().anchor).toBeNull();
});

it("maps legacy tab indices onto their canonical destinations", () => {
  renderAt("/settings?tab=1");
  expect(useSettingsPageStore.getState().section).toBe("providers");
});

it("maps legacy permissions index (?tab=5) onto agents#tool-permissions", () => {
  renderAt("/settings?tab=5");
  expect(useSettingsPageStore.getState().section).toBe("agents");
  expect(useSettingsPageStore.getState().anchor).toBe("tool-permissions");
});

it("routes legacy numeric tab + hash fragments to canonical destinations and anchors", () => {
  renderAt("/settings?tab=2#mcp-integration");
  expect(useSettingsPageStore.getState().section).toBe("agents");
  expect(useSettingsPageStore.getState().anchor).toBe("mcp-integration");

  renderAt("/settings?tab=2#browser-extension");
  expect(useSettingsPageStore.getState().section).toBe("integrations");
  expect(useSettingsPageStore.getState().anchor).toBe("browser-extension");
});

it("supports named ?tab=<section> params and hash fragments", () => {
  renderAt("/settings?tab=providers#default-models");
  expect(useSettingsPageStore.getState().section).toBe("providers");
  expect(useSettingsPageStore.getState().anchor).toBe("default-models");

  renderAt("/settings?tab=agents");
  expect(useSettingsPageStore.getState().section).toBe("agents");
  expect(useSettingsPageStore.getState().anchor).toBeNull();

  renderAt("/settings#updates");
  expect(useSettingsPageStore.getState().section).toBe("about");
  expect(useSettingsPageStore.getState().anchor).toBe("updates");
});

it("falls back to general for an out-of-range tab index", () => {
  renderAt("/settings?tab=99");

  expect(useSettingsPageStore.getState().section).toBe("general");
  expect(useSettingsPageStore.getState().anchor).toBeNull();
});
