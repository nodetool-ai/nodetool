import { ThemeRoot } from "@nodetool-ai/ui";
import { render, screen } from "@testing-library/react";

import type { WorkspaceTab } from "../../../stores/WorkspaceTabsStore";

jest.mock("../ApplicationSurface", () => ({
  __esModule: true,
  default: () => <div>App surface</div>
}));
jest.mock("../ScriptSurface", () => ({
  __esModule: true,
  default: () => <div>Script surface</div>
}));
// The file notice queries the project's documents over tRPC, which this test does not provide.
jest.mock("../DocumentFileNotice", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);

import TabContent from "../TabContent";

const renderTab = (tab: WorkspaceTab) =>
  render(
    <ThemeRoot>
      <TabContent tab={tab} active />
    </ThemeRoot>
  );

describe("TabContent document bar", () => {
  // Every surface draws its own bar, so TabContent adds none.
  it.each<WorkspaceTab>([
    { id: "application:a", type: "application", ref: "a", mode: "view", title: "Notes" },
    { id: "script:a", type: "script", ref: "a", mode: "edit", title: "Lines" }
  ])("leaves the $type bar to its surface", async (tab) => {
    renderTab(tab);

    expect(await screen.findByText(/surface/)).toBeInTheDocument();
    expect(screen.queryByRole("toolbar")).toBeNull();
  });
});
