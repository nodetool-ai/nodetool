import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

import BrowserExtensionSettingsMenu from "../BrowserExtensionSettingsMenu";
import {
  useExtensionStatus,
  useInstallExtensionHost
} from "../../../serverState/useExtensionStatus";

jest.mock("../../../serverState/useExtensionStatus", () => ({
  useExtensionStatus: jest.fn(),
  useInstallExtensionHost: jest.fn()
}));

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ) => selector({ addNotification: jest.fn() })
}));

const mockUseExtensionStatus = useExtensionStatus as jest.Mock;
const mockUseInstallExtensionHost = useInstallExtensionHost as jest.Mock;

const renderMenu = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <BrowserExtensionSettingsMenu />
    </ThemeProvider>
  );

describe("BrowserExtensionSettingsMenu", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockUseInstallExtensionHost.mockReturnValue({
      install: jest.fn(),
      isInstalling: false,
      error: null
    });
  });

  it("collapses install steps and local build path when already connected, and omits hidden-button instructions", async () => {
    const user = userEvent.setup();
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: true,
        hostInstalled: true,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist"
      }
    });

    const { container } = renderMenu();

    expect(screen.getByText("Extension connected")).toBeInTheDocument();
    // Brand casing should always be NodeTool (never Nodetool).
    expect(container.textContent).not.toContain("Nodetool");
    // Steps and local build path stay collapsed until expanded.
    expect(screen.queryByText(/Load unpacked/i)).not.toBeInTheDocument();
    expect(
      screen.queryByText("/Users/mg/workspace/nodetool/chrome-extension/dist")
    ).not.toBeInTheDocument();

    // Expanding Setup & reinstall steps shows accurate steps without the hidden Connect to Chrome button.
    await user.click(
      screen.getByRole("button", { name: /Setup & reinstall steps/i })
    );
    expect(screen.getByText(/Load unpacked/i)).toBeInTheDocument();
    expect(screen.queryByText(/Connect to Chrome/i)).not.toBeInTheDocument();
    const downloadButton = screen.getByRole("button", {
      name: /Download extension/i
    });
    expect(downloadButton).toHaveClass("MuiButton-outlined");

    // Expanding Developer details reveals the raw local build path on demand.
    await user.click(screen.getByRole("button", { name: /Developer details/i }));
    expect(
      screen.getByText("/Users/mg/workspace/nodetool/chrome-extension/dist")
    ).toBeInTheDocument();
  });

  it("expands setup steps immediately when disconnected and includes Connect to Chrome when host is missing", () => {
    mockUseExtensionStatus.mockReturnValue({
      isLoading: false,
      status: {
        connected: false,
        hostInstalled: false,
        distExists: true,
        distPath: "/Users/mg/workspace/nodetool/chrome-extension/dist"
      }
    });

    renderMenu();

    expect(screen.getByText("Not connected")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Connect to Chrome/i })
    ).toBeInTheDocument();
    expect(screen.getByText(/1\. Click “Connect to Chrome”/i)).toBeInTheDocument();
    // Raw build path stays collapsed behind Developer details even before connecting.
    expect(
      screen.queryByText("/Users/mg/workspace/nodetool/chrome-extension/dist")
    ).not.toBeInTheDocument();
  });
});
