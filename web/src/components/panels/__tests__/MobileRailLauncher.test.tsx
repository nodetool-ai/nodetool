/**
 * MobileRailLauncher tests
 *
 * On mobile the vertical rail isn't rendered, so the unified Browse trigger
 * rides at the leading edge of the workspace top bar and remains keyboard-focusable.
 */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";

import MobileRailLauncher from "../MobileRailLauncher";
import mockTheme from "../../../__mocks__/themeMock";
import { usePanelStore } from "../../../stores/PanelStore";

const renderLauncher = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <MobileRailLauncher />
    </ThemeProvider>
  );

beforeEach(() => {
  usePanelStore.getState().setVisibility(false);
});

it("renders a keyboard-focusable Browse button and no separate app menu", () => {
  renderLauncher();

  const browseButton = screen.getByRole("button", { name: "Browse" });
  expect(browseButton).toBeInTheDocument();
  expect(browseButton.tabIndex).toBe(0);
  expect(browseButton).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByLabelText("Open app menu")).not.toBeInTheDocument();
});

it("toggles panel visibility and aria-expanded", async () => {
  const user = userEvent.setup();
  renderLauncher();

  const browseButton = screen.getByRole("button", { name: "Browse" });
  await user.click(browseButton);
  expect(usePanelStore.getState().panel.isVisible).toBe(true);
  expect(browseButton).toHaveAttribute("aria-expanded", "true");

  await user.click(browseButton);
  expect(usePanelStore.getState().panel.isVisible).toBe(false);
  expect(browseButton).toHaveAttribute("aria-expanded", "false");
});
