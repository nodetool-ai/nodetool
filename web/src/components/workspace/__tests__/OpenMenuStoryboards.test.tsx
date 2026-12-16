/**
 * Storyboards and apps live at the root of `[+]` without duplicate entries
 * under Blank document, and shipped examples open via Start from an example.
 */
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import {
  mockGuidedStarters,
  mockOpenMenu,
  renderOpenMenu
} from "../openMenuTestHarness";
import { useSettingsStore } from "../../../stores/SettingsStore";

const startStoryboard = jest.fn(async () => undefined);
const startApp = jest.fn(async () => undefined);

describe("OpenMenu storyboards and examples", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    useSettingsStore.getState().setWorkbenchLayout(true);
    mockGuidedStarters.value = [
      {
        id: "storyboard",
        title: "Storyboard",
        description: "Plan shots on a board before cutting.",
        start: startStoryboard
      },
      {
        id: "app",
        title: "App",
        description: "A simple screen anyone can run.",
        start: startApp
      }
    ];
  });

  afterEach(() => {
    mockGuidedStarters.value = [];
  });

  it("omits duplicate New storyboard and New app rows from Blank document", async () => {
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("Blank document"));

    expect(screen.queryByText("New storyboard…")).toBeNull();
    expect(screen.queryByText("New app")).toBeNull();
  });

  it("starts a storyboard from the root Storyboard row", async () => {
    const user = userEvent.setup();
    renderOpenMenu();
    await user.click(screen.getByText("Storyboard"));

    await waitFor(() => expect(startStoryboard).toHaveBeenCalledTimes(1));
  });

  it("routes Start from an example to the Examples page tab and closes the menu", async () => {
    const user = userEvent.setup();
    const onClose = jest.fn();
    renderOpenMenu(onClose);
    await user.click(screen.getByText("Start from an example"));

    expect(mockOpenMenu.openPageTab).toHaveBeenCalledWith("examples");
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
