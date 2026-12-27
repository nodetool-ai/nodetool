/**
 * @jest-environment jsdom
 */
import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import mockTheme from "../../../__mocks__/themeMock";

class MockGuestAccessError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
const mockGuest = {
  GuestAccessError: MockGuestAccessError,
  isGuestPage: () => true,
  fetchGuestLink: jest.fn(),
  joinAsGuest: jest.fn(),
  getGuestSession: jest.fn(),
  forgetGuestSession: jest.fn(),
  leaveAsGuest: jest.fn()
};
jest.mock("../../../lib/guestSession", () => mockGuest);
const mockEnsureConnection = jest.fn().mockResolvedValue(undefined);
jest.mock("../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: { ensureConnection: () => mockEnsureConnection() }
}));
const mockInitialize = jest.fn().mockResolvedValue(undefined);
jest.mock("../../../stores/useAuth", () => ({
  __esModule: true,
  default: (selector: (state: { initialize: jest.Mock }) => unknown) =>
    selector({ initialize: mockInitialize })
}));
const mockAccess: { data?: { access: { role: string } | null } } = {};
jest.mock("../../../trpc/client", () => ({
  trpc: { documentSharing: { access: { useQuery: () => mockAccess } } }
}));
jest.mock("../../workspace/TimelineSurface", () => ({
  __esModule: true,
  default: (props: { refId: string; mode: string; hideAssistant?: boolean }) => (
    <div data-testid="timeline">
      {`${props.refId} ${props.mode} ${String(props.hideAssistant)}`}
    </div>
  )
}));
jest.mock("../../workspace/StoryboardSurface", () => ({ __esModule: true, default: () => null }));
jest.mock("../../workspace/ScriptSurface", () => ({ __esModule: true, default: () => null }));
jest.mock("../../workspace/SketchSurface", () => ({
  __esModule: true,
  default: (props: { readOnly?: boolean }) => (
    <div data-testid="sketch">{`readOnly ${String(props.readOnly)}`}</div>
  )
}));

import GuestPage from "../GuestPage";
import {
  clearDocumentSyncSubscribers,
  registerDocumentSync
} from "../../../stores/documentSync";
import { useNotificationStore } from "../../../stores/NotificationStore";

const doc = (over: Record<string, string> = {}) => ({
  type: "timeline",
  id: "t1",
  name: "Cut",
  role: "editor",
  ...over
});
const session = { token: "ntg_ana", user: { id: "g1", name: "Ana" } };

const renderPage = () =>
  render(
    <ThemeProvider theme={mockTheme}>
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/guest/tok~sig"]}>
          <Routes>
            <Route path="/guest/:link" element={<GuestPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>
    </ThemeProvider>
  );

describe("GuestPage", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGuest.getGuestSession.mockReturnValue(null);
    mockGuest.fetchGuestLink.mockResolvedValue(doc());
    mockAccess.data = undefined;
    clearDocumentSyncSubscribers();
    useNotificationStore.getState().clearNotifications();
  });

  it("asks for a name, then opens the document in the guest's role", async () => {
    mockGuest.joinAsGuest.mockImplementation(async () => {
      mockGuest.getGuestSession.mockReturnValue(session);
      return doc();
    });
    renderPage();
    expect(
      await screen.findByRole("heading", { name: "Join Cut" })
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Join" })).toBeDisabled();
    expect(mockEnsureConnection).not.toHaveBeenCalled();
    await userEvent.type(screen.getByLabelText("Your name"), " Ana {Enter}");
    expect(mockGuest.joinAsGuest).toHaveBeenCalledWith("tok~sig", "Ana");
    expect(await screen.findByTestId("timeline")).toHaveTextContent(
      "t1 edit true"
    );
    expect(screen.getByText("Ana (guest)")).toBeInTheDocument();
    expect(mockInitialize).toHaveBeenCalled();
    // Opened with the guest's session, so not before the join.
    expect(mockEnsureConnection).toHaveBeenCalledTimes(1);
  });

  it("takes a returning guest straight to the document", async () => {
    mockGuest.getGuestSession.mockReturnValue(session);
    mockGuest.joinAsGuest.mockResolvedValue(doc({ role: "viewer" }));
    renderPage();
    expect(await screen.findByTestId("timeline")).toHaveTextContent("t1 view");
    expect(mockGuest.joinAsGuest).toHaveBeenCalledWith("tok~sig", undefined);
    expect(mockGuest.fetchGuestLink).not.toHaveBeenCalled();
  });

  it("asks again when the server no longer knows the stored guest", async () => {
    mockGuest.getGuestSession.mockReturnValue(session);
    mockGuest.joinAsGuest.mockRejectedValue(
      new MockGuestAccessError("guest_name_required")
    );
    renderPage();
    expect(await screen.findByLabelText("Your name")).toBeInTheDocument();
    expect(mockGuest.forgetGuestSession).toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says why a link or a guest is refused", async () => {
    mockGuest.fetchGuestLink.mockRejectedValue(
      new MockGuestAccessError("guest_link_unavailable")
    );
    const { unmount } = renderPage();
    expect(
      await screen.findByText(/invalid or has been revoked/)
    ).toBeInTheDocument();
    unmount();
    mockGuest.getGuestSession.mockReturnValue(session);
    mockGuest.joinAsGuest.mockRejectedValue(
      new MockGuestAccessError("guest_access_removed")
    );
    renderPage();
    expect(
      await screen.findByText(/no longer have access/)
    ).toBeInTheDocument();
  });

  it("tells a viewer of an image that changes are not saved", async () => {
    mockGuest.getGuestSession.mockReturnValue(session);
    mockGuest.joinAsGuest.mockResolvedValue(
      doc({ type: "sketch", role: "viewer" })
    );
    renderPage();
    expect(await screen.findByTestId("sketch")).toHaveTextContent(
      "readOnly true"
    );
    expect(screen.getByText(/only view this image/)).toBeInTheDocument();
  });

  const openAsReturningGuest = async (role = "editor") => {
    mockGuest.getGuestSession.mockReturnValue(session);
    mockGuest.joinAsGuest.mockResolvedValue(doc({ role }));
    const page = renderPage();
    await screen.findByTestId("timeline");
    return page;
  };

  it("follows the role the owner sets while the document is open", async () => {
    await openAsReturningGuest("viewer");
    expect(screen.getByTestId("timeline")).toHaveTextContent("t1 view");
    cleanup();
    mockAccess.data = { access: { role: "editor" } };
    await openAsReturningGuest("viewer");
    expect(screen.getByTestId("timeline")).toHaveTextContent("t1 edit");
    expect(screen.getByText("Can edit")).toBeInTheDocument();
    cleanup();
    mockAccess.data = { access: null };
    renderPage();
    expect(
      await screen.findByText(/no longer have access/)
    ).toBeInTheDocument();
    expect(screen.queryByTestId("timeline")).toBeNull();
  });

  describe("Leave", () => {
    let dirty = false;
    const watch = () =>
      registerDocumentSync("timelinesequence", "t1", {
        localRevision: () => null,
        isDirty: () => dirty,
        reload: () => undefined
      });
    const leave = () =>
      userEvent
        .setup({ advanceTimers: jest.advanceTimersByTime })
        .click(screen.getByRole("button", { name: "Leave" }));

    afterEach(() => jest.useRealTimers());

    it("waits for the last changes to be saved", async () => {
      await openAsReturningGuest();
      jest.useFakeTimers();
      dirty = true;
      watch();
      await leave();
      await act(() => jest.advanceTimersByTimeAsync(1000));
      expect(mockGuest.leaveAsGuest).not.toHaveBeenCalled();
      dirty = false;
      await act(() => jest.advanceTimersByTimeAsync(1000));
      expect(mockGuest.leaveAsGuest).toHaveBeenCalledTimes(1);
    });

    it("keeps the document open when they cannot be saved, until asked again", async () => {
      await openAsReturningGuest();
      jest.useFakeTimers();
      dirty = true;
      watch();
      await leave();
      await act(() => jest.advanceTimersByTimeAsync(20_000));
      expect(mockGuest.leaveAsGuest).not.toHaveBeenCalled();
      expect(screen.getByTestId("timeline")).toBeInTheDocument();
      expect(
        useNotificationStore.getState().notifications.map((n) => n.content)
      ).toEqual(["Latest changes were not saved"]);
      await leave();
      await act(() => jest.advanceTimersByTimeAsync(0));
      expect(mockGuest.leaveAsGuest).toHaveBeenCalledTimes(1);
    });
  });
});
