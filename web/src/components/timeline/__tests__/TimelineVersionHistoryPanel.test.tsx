/**
 * TimelineVersionHistoryPanel tests.
 *
 * Covers what the panel owns: the list rendering, the restore confirm →
 * mutation → store reload path (the one that keeps autosave from writing the
 * pre-restore document back), and the destructive delete confirm.
 */

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { EditorLocaleProvider } from "@nodetool-ai/editor-kit/locale";

import mockTheme from "../../../__mocks__/themeMock";
import TimelineVersionHistoryPanel from "../../../editor_host/timeline/components/TimelineVersionHistoryPanel";
import { createTimelineInstance, TimelineProvider } from "../../../editor_host/timeline/TimelineInstance";
import {
  getTimelineTemporal,
  useTimelineStore
} from "../../../editor_host/timeline/TimelineStore";


const createVersion = jest.fn();
const restoreVersion = jest.fn();
const deleteVersion = jest.fn();

let hookState: Record<string, unknown> = {};

jest.mock("../../../serverState/useTimelineVersions", () => ({
  __esModule: true,
  useTimelineVersions: () => hookState
}));

const version = (over: Record<string, unknown> = {}) => ({
  id: "v-1",
  timelineId: "t-1",
  version: 1,
  name: null,
  saveType: "autosave",
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 4000,
  createdAt: new Date().toISOString(),
  ...over
});

const restoredSequence = {
  id: "t-1",
  projectId: "p-1",
  name: "seq",
  fps: 24,
  width: 1280,
  height: 720,
  durationMs: 2000,
  tracks: [
    {
      id: "track-restored",
      name: "Video",
      type: "video",
      index: 0,
      visible: true,
      locked: false
    }
  ],
  clips: [],
  markers: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-02-02T00:00:00.000Z"
};

const renderPanel = (instance = createTimelineInstance()) =>
  render(
    <ThemeProvider theme={mockTheme}>
      <TimelineProvider instance={instance}>
        <TimelineVersionHistoryPanel sequenceId="t-1" />
      </TimelineProvider>
    </ThemeProvider>
  );

beforeEach(() => {
  jest.clearAllMocks();
  restoreVersion.mockResolvedValue(restoredSequence);
  createVersion.mockResolvedValue(version());
  deleteVersion.mockResolvedValue({ ok: true });
  hookState = {
    versions: [
      version({
        id: "v-2",
        version: 2,
        saveType: "manual",
        name: "before cut"
      }),
      version({ id: "v-1", version: 1, saveType: "autosave" })
    ],
    isLoading: false,
    error: null,
    createVersion,
    restoreVersion,
    deleteVersion,
    isCreatingVersion: false,
    isRestoringVersion: false,
    isDeletingVersion: false
  };
});

describe("TimelineVersionHistoryPanel", () => {
  it("updates the save action when the host changes language on the open panel", async () => {
    const instance = createTimelineInstance();
    const english = {};
    const loadLocale = async () => ({
      "i18n-next3": {
        timeline: { history: { title: "Versionsverlauf", saveVersion: "Version speichern" } }
      }
    });
    const panel = (language: string) => (
      <ThemeProvider theme={mockTheme}>
        <EditorLocaleProvider language={language} english={english} loadLocale={loadLocale}>
          <TimelineProvider instance={instance}>
            <TimelineVersionHistoryPanel sequenceId="t-1" />
          </TimelineProvider>
        </EditorLocaleProvider>
      </ThemeProvider>
    );
    const { rerender } = render(panel("en"));
    expect(screen.getByRole("button", { name: "Save version" })).toBeVisible();
    rerender(panel("de"));
    expect(await screen.findByText("Versionsverlauf")).toBeVisible();
    expect(screen.getByRole("button", { name: "Version speichern" })).toBeVisible();
  });

  it("lists versions newest first with save type and name", () => {
    renderPanel();
    expect(screen.getByText("v2")).toBeInTheDocument();
    expect(screen.getByText("v1")).toBeInTheDocument();
    expect(screen.getByText("Manual")).toBeInTheDocument();
    expect(screen.getByText("Auto")).toBeInTheDocument();
    expect(screen.getByText("before cut")).toBeInTheDocument();

    const restoreButtons = screen.getAllByRole("button", {
      name: /Restore version/
    });
    expect(restoreButtons[0]).toHaveAccessibleName("Restore version 2");
  });

  it("shows an empty state when there is no history", () => {
    hookState = { ...hookState, versions: [] };
    renderPanel();
    expect(screen.getByText("No versions yet")).toBeInTheDocument();
  });

  it("shows a load failure as an error banner the user can report", () => {
    hookState = { ...hookState, versions: [], error: new Error("503 upstream") };
    renderPanel();
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Could not load versions");
    expect(alert).toHaveTextContent("503 upstream");
    expect(screen.getByRole("button", { name: /report/i })).toBeInTheDocument();
  });

  it("saves a named manual snapshot", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Save version" }));
    await user.type(screen.getByLabelText("Name (optional)"), "keeper");
    await user.click(screen.getByRole("button", { name: "Save version" }));

    await waitFor(() => expect(createVersion).toHaveBeenCalledWith("keeper"));
  });

  it("flushes unsaved edits before saving a version, and stops if that fails", async () => {
    const order: string[] = [];
    const save = jest.fn(async () => {
      order.push("flush");
      return { ok: true as const, updatedAt: null, sent: null };
    });
    createVersion.mockImplementation(async () => {
      order.push("create");
      return version();
    });
    const view = createTimelineInstance();
    view.doc.sync.save = save;
    const user = userEvent.setup();
    renderPanel(view);
    await user.click(screen.getByRole("button", { name: "Save version" }));
    await user.click(screen.getByRole("button", { name: "Save version" }));
    await waitFor(() => expect(createVersion).toHaveBeenCalled());
    expect(order).toEqual(["flush", "create"]);
    // Let the first dialog finish its exit transition so the next
    // "Save version" lookup cannot land on the closing dialog's confirm button.
    await waitFor(() =>
      expect(screen.queryByLabelText("Name (optional)")).not.toBeInTheDocument()
    );

    createVersion.mockClear();
    save.mockResolvedValueOnce({
      ok: false as never,
      error: "offline"
    } as never);
    await user.click(screen.getByRole("button", { name: "Save version" }));
    await user.click(screen.getByRole("button", { name: "Save version" }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(createVersion).not.toHaveBeenCalled();
  });

  it("flushes unsaved edits before restoring a version", async () => {
    const order: string[] = [];
    restoreVersion.mockImplementation(async () => {
      order.push("restore");
      return restoredSequence;
    });
    const view = createTimelineInstance();
    view.doc.sync.save = async () => {
        order.push("flush");
        return { ok: true as const, updatedAt: null, sent: null };
    };
    const user = userEvent.setup();
    renderPanel(view);
    await user.click(screen.getByRole("button", { name: "Restore version 2" }));
    await user.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restoreVersion).toHaveBeenCalledWith(2));
    expect(order).toEqual(["flush", "restore"]);
  });

  it("restores after confirming and reloads the store from the response", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Restore version 2" }));
    expect(screen.getByText("Restore v2?")).toBeInTheDocument();
    expect(restoreVersion).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Restore" }));

    await waitFor(() => expect(restoreVersion).toHaveBeenCalledWith(2));
    await waitFor(() => {
      const state = useTimelineStore.getState();
      expect(state.sequenceId).toBe("t-1");
      expect(state.tracks.map((t) => t.id)).toEqual(["track-restored"]);
      // Rolled to the restore response's token, so the next autosave PATCH
      // cannot 409 — and cannot carry the pre-restore document.
      expect(state.baseUpdatedAt).toBe("2026-02-02T00:00:00.000Z");
      expect(state.fps).toBe(24);
    });
  });

  it("does not restore when the confirm dialog is cancelled", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Restore version 1" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(restoreVersion).not.toHaveBeenCalled();
  });

  it("deletes only after the destructive confirm", async () => {
    const user = userEvent.setup();
    renderPanel();

    await user.click(screen.getByRole("button", { name: "Delete version 1" }));
    expect(screen.getByText("Delete v1?")).toBeInTheDocument();
    expect(deleteVersion).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(deleteVersion).toHaveBeenCalledWith(1));
  });

  it("ASTRA-WEB-UI-6: preserves intervening edits and undo history if the timeline is edited while restore is pending", async () => {
    const user = userEvent.setup();
    let resolveRestore!: (seq: typeof restoredSequence) => void;
    restoreVersion.mockImplementation(
      () =>
        new Promise<typeof restoredSequence>((resolve) => {
          resolveRestore = resolve;
        })
    );

    // Seed initial timeline state before restoring.
    useTimelineStore.getState().loadSequence({
      id: "t-1",
      projectId: "p-1",
      name: "seq",
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 4000,
      tracks: [
        {
          id: "track-initial",
          name: "Initial",
          type: "video",
          index: 0,
          visible: true,
          locked: false
        }
      ],
      clips: [],
      markers: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-10T00:00:00.000Z"
    });
    getTimelineTemporal().clear();

    renderPanel();
    await user.click(screen.getByRole("button", { name: "Restore version 2" }));
    await user.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(restoreVersion).toHaveBeenCalledWith(2));

    // User makes a tracked edit while the restore request is still in flight.
    useTimelineStore.getState().addMarker({
      timeMs: 1000,
      label: "Keep me",
      color: "#ff0000"
    });
    expect(useTimelineStore.getState().markers).toHaveLength(1);
    const pastLengthBeforeResolve =
      getTimelineTemporal().pastStates.length;
    expect(pastLengthBeforeResolve).toBeGreaterThan(0);

    // Restore response arrives: intervening edit and undo history must NOT be wiped.
    resolveRestore(restoredSequence);

    expect(
      await screen.findByText(/edits were made while restoring v2/i)
    ).toBeInTheDocument();
    expect(useTimelineStore.getState().markers.map((m) => m.label)).toEqual([
      "Keep me"
    ]);
    expect(getTimelineTemporal().pastStates.length).toBe(
      pastLengthBeforeResolve
    );

    // Explicit user action can still apply the restored version when desired.
    await user.click(await screen.findByRole("button", { name: "Apply v2" }));
    expect(useTimelineStore.getState().tracks.map((t) => t.id)).toEqual([
      "track-restored"
    ]);
    expect(useTimelineStore.getState().markers).toEqual([]);
  });
});
