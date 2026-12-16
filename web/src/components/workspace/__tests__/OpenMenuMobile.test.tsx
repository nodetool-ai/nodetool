/**
 * The `[+]` menu creates documents. Open-existing entries live in the
 * left panel, not here.
 */
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderOpenMenu } from "../openMenuTestHarness";
import { useSettingsStore } from "../../../stores/SettingsStore";

const OPEN_ITEMS = ["Open workflow…", "Open asset…", "Open chat…"];

describe("OpenMenu", () => {
  beforeEach(() => {
    useSettingsStore.getState().setWorkbenchLayout(true);
  });

  it("offers creators and no open-existing entries", async () => {
    renderOpenMenu();

    expect(screen.getByText("Workflow")).toBeInTheDocument();
    expect(screen.getByText("Chat")).toBeInTheDocument();

    await userEvent.click(screen.getByText("Blank document"));

    expect(screen.getByText("New document")).toBeInTheDocument();
    expect(screen.getByText("New skill")).toBeInTheDocument();
    for (const label of OPEN_ITEMS) {
      expect(screen.queryByText(label)).not.toBeInTheDocument();
    }
  });
});
