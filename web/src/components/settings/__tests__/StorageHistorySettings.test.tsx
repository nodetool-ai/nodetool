import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import mockTheme from "../../../__mocks__/themeMock";

const mockUpdatePolicy = jest.fn();
const mockCleanup = jest.fn();
const mockCompact = jest.fn();
const mockAddNotification = jest.fn();

const mockStorageHistoryState = {
  isLoading: false,
  error: null as Error | null,
  isUpdating: false,
  isCleaning: false,
  isCompacting: false,
  updatePolicy: mockUpdatePolicy,
  cleanup: mockCleanup,
  compact: mockCompact,
  data: {
    policy: {
      maxAutosavesPerWorkflow: 10,
      autosaveRetentionDays: 7,
      manualVersionRetentionDays: 90,
      terminalJobRetentionDays: 30,
      runEventRetentionDays: 30,
      runTraceRetentionDays: 30,
      predictionRetentionDays: 400,
      automaticCleanup: true
    },
    status: {
      dialect: "sqlite",
      databaseBytes: 4 * 1024 * 1024,
      unusedBytes: 512 * 1024,
      workflowVersions: 14,
      jobs: 22,
      runEvents: 120,
      predictionsWithPayload: 8,
      cleanup: {
        total: 5,
        redactedPredictions: 2
      }
    }
  }
};

jest.mock("../../../serverState/useStorageHistory", () => ({
  useStorageHistory: () => mockStorageHistoryState
}));

jest.mock("../../../stores/NotificationStore", () => ({
  useNotificationStore: <T,>(
    selector: (state: { addNotification: jest.Mock }) => T
  ): T => selector({ addNotification: mockAddNotification })
}));

import StorageHistorySettings from "../StorageHistorySettings";

const renderSettings = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <StorageHistorySettings />
    </ThemeProvider>
  );

describe("StorageHistorySettings", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockCleanup.mockResolvedValue({ deleted: { total: 5, redactedPredictions: 2 } });
    mockCompact.mockResolvedValue(undefined);
    mockUpdatePolicy.mockResolvedValue(undefined);
  });

  it("explains autosave frequency versus retention cleanup limits", () => {
    renderSettings();

    expect(
      screen.getByText(/Autosave controls how often snapshots are created/i)
    ).toBeInTheDocument();
  });

  it("confirms and runs cleanup", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole("button", { name: "Clean 7 items" }));
    await user.click(screen.getByRole("button", { name: "Clean up" }));
    await waitFor(() => expect(mockCleanup).toHaveBeenCalledTimes(1));
  });

  it("confirms and runs database compaction", async () => {
    const user = userEvent.setup();
    renderSettings();

    await user.click(screen.getByRole("button", { name: "Compact database" }));
    await user.click(screen.getByRole("button", { name: "Compact" }));
    await waitFor(() => expect(mockCompact).toHaveBeenCalledTimes(1));
  });
});
