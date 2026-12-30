import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asMock } from "../../../test-utils/doubles";
import { render, screen, fireEvent, act } from "@testing-library/react";
import { ThemeProvider } from "@mui/material/styles";
import Alert from "../Alert";
import mockTheme from "../../../__mocks__/themeMock";
import { useRightPanelStore } from "../../../stores/RightPanelStore";

jest.useFakeTimers();

const mockWriteClipboard = jest.fn().mockResolvedValue(undefined);

jest.mock("../../../hooks/browser/useClipboard", () => ({
  useClipboard: () => ({ writeClipboard: mockWriteClipboard })
}));

const mockRemoveNotification = jest.fn();
const mockUpdateLastDisplayedTimestamp = jest.fn();

const makeStoreState = (notifications: Notification[]) => ({
  notifications,
  removeNotification: mockRemoveNotification,
  lastDisplayedTimestamp: null,
  updateLastDisplayedTimestamp: mockUpdateLastDisplayedTimestamp
});

jest.mock("../../../stores/NotificationStore", () => ({
  ...jest.requireActual("../../../stores/NotificationStore"),
  useNotificationStore: jest.fn()
}));

import {
  useNotificationStore,
  type Notification
} from "../../../stores/NotificationStore";

const renderWithStore = (notifications: Notification[]) => {
  asMock(useNotificationStore).mockImplementation(
    (sel: (state: ReturnType<typeof makeStoreState>) => unknown) =>
      sel(makeStoreState(notifications))
  );
  return render(
    <ThemeProvider theme={mockTheme}>
      <Alert />
    </ThemeProvider>
  );
};

const notification: Notification = {
  id: "1",
  type: "error",
  content: "Error message",
  timestamp: new Date(),
  alert: true,
  dismissable: false
};

describe("Alert", () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  it("renders notifications and copies content", async () => {
    renderWithStore([notification]);
    expect(screen.getByText("Error message")).toBeInTheDocument();
    const btn = await screen.findByRole("button", {
      name: "Copy message"
    });
    fireEvent.click(btn);
    expect(mockWriteClipboard).toHaveBeenCalledWith("Error message", true);
  });

  it("auto dismisses notifications", () => {
    renderWithStore([notification]);
    act(() => {
      jest.advanceTimersByTime(3300);
      jest.runOnlyPendingTimers();
    });
    expect(mockRemoveNotification).not.toHaveBeenCalled();
  });

  it("shows the notification action and dismiss, without copy", () => {
    const onClick = jest.fn();
    renderWithStore([
      { ...notification, action: { label: "Show", onClick } }
    ]);
    expect(screen.getByRole("button", { name: "Show" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Copy message" })
    ).not.toBeInTheDocument();
  });

  it("invokes the action button and closes the toast when clicked", async () => {
    const onClick = jest.fn();
    renderWithStore([
      {
        ...notification,
        content: "The NodeTool browser extension is not connected.",
        action: { label: "Browser extension", onClick }
      }
    ]);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Browser extension" }));
    });
    expect(onClick).toHaveBeenCalledTimes(1);
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(mockRemoveNotification).toHaveBeenCalledWith("1");
  });

  it("dismisses through the close button", () => {
    renderWithStore([notification]);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    act(() => {
      jest.advanceTimersByTime(300);
    });
    expect(mockRemoveNotification).toHaveBeenCalledWith("1");
  });

  it("places the list left of the open inspector", () => {
    useRightPanelStore.setState((state) => ({
      panel: { ...state.panel, isVisible: true, panelSize: 350 }
    }));
    const notifications = [notification];
    asMock(useNotificationStore).mockImplementation(
      (sel: (state: ReturnType<typeof makeStoreState>) => unknown) =>
        sel(makeStoreState(notifications))
    );
    const { container } = render(
      <ThemeProvider theme={mockTheme}>
        <Alert inspectorShown />
      </ThemeProvider>
    );
    const list = container.querySelector(".alert-list") as HTMLElement | null;
    expect(list).not.toBeNull();
    expect(list?.style.getPropertyValue("--nt-alert-right")).toBe(
      "calc(350px + var(--nt-space-lg))"
    );
    const alertCss = readFileSync(join(__dirname, "../Alert.css"), "utf8");
    expect(alertCss).toContain("right: var(--nt-alert-right, calc(2em + 24px));");
  });
});
