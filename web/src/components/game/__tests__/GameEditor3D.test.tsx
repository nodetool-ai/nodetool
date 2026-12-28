import type { ComponentProps } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ThemeProvider } from "@mui/material/styles";
import { createNative3DGame, applyAnyGameOps, anyGameDocumentOp, validateAnyGame } from "@nodetool-ai/game-runtime";
import { gameDocument3D, gameAuthoring } from "@nodetool-ai/protocol";

import mockTheme from "../../../__mocks__/themeMock";
import { getGameDraftStore } from "../../../stores/game/GameDraftStore";
import { getGamePanelLayoutStore } from "../../../stores/game/useGamePanelLayoutStore";
import { useDocumentDraftStore } from "../../../stores/DocumentDraftStore";
import { tabId } from "../../../stores/WorkspaceTabsStore";
import useAuth from "../../../stores/useAuth";
import { useChatDraftStore } from "../../../stores/ChatDraftStore";
import GameEditor3D from "../GameEditor3D";
import { resetGameSaveFlight } from "../gameDraftLifecycle";
import type GameViewport3D from "../viewport3d/GameViewport3D";
import type GameHierarchy3D from "../panels/hierarchy/GameHierarchy3D";
import type GameInspector3D from "../panels/inspector/GameInspector3D";
import type GameScriptPane from "../panels/scripts/GameScriptPane";
import type { ScriptFailure } from "../useGamePlaySession";

let mockViewportProps: ComponentProps<typeof GameViewport3D> | undefined;
let mockPlayDocument: ReturnType<typeof createNative3DGame> | null = null;
let mockDiagnosticFailure: ScriptFailure | null = null;
let mockHostError: string | null = null;
const mockReplay = jest.fn();

const mockDocument = createNative3DGame("controller3d");
let mockFixtureId = 0;
const mockToken = "2026-01-01T00:00:00.000Z";
const mockSavedToken = "2026-01-01T00:00:00.001Z";
const mockRestoredToken = "2026-01-01T00:00:00.002Z";
const mockRevision = "a".repeat(32);
let mockDraftUnavailable = false;
const mockServer = { document: mockDocument, game: { id: mockDocument.id, name: "Controller 3D", projectId: "project", draftUpdatedAt: mockToken } };
const mockGetDraftQuery = jest.fn(async (_request: unknown) => mockServer);
const mockInvalidate = jest.fn(async () => undefined);
const mockSetDraft = jest.fn();
const mockSave = jest.fn(async (request: { id: string; baseUpdatedAt: string; ops: readonly unknown[] }) => ({ document: getGameDraftStore(request.id).getState().document, game: { draftUpdatedAt: mockSavedToken } }));
const mockSaveDocument = jest.fn(async (request: { id: string; baseUpdatedAt: string; document: unknown }) => ({ document: request.document, game: { draftUpdatedAt: mockSavedToken } }));
const mockRestore = jest.fn(async (request: { id: string; baseUpdatedAt: string; revision: string }) => ({ document: { ...mockDocument, id: request.id }, game: { draftUpdatedAt: mockRestoredToken } }));

jest.mock("../panels/animation/AnimationGraphPanel", () => ({
  __esModule: true,
  default: ({ onOps }: { onOps: (ops: unknown[], label: string) => void }) => <button onClick={() => onOps([{ op: "set_animation_graph", graph_id: "keyboard",
    graph: { parameters: {}, layers: [{ id: "base", mode: "override", weight: 1, initialState: "idle", states: { idle: { motion: { kind: "clip", clip: "idle" }, speed: 1, loop: true } }, transitions: [] }] } }], "Add Animation State")}>Animation canvas node</button>
}));

jest.mock("../../../trpc/client", () => ({
  trpc: {
    games: {
      getDraft: { useQuery: () => mockDraftUnavailable
        ? { data: undefined, isPending: false, error: { message: "Game draft source is unavailable", data: { code: "PRECONDITION_FAILED" } } }
        : { data: mockServer, isPending: false } },
      get: { useQuery: () => ({ data: mockServer, isPending: false }) },
      revisions: { useQuery: () => ({ data: [{ revision: mockRevision, modifiedAt: 0, current: false, message: "Earlier release" }] }) },
      draftChanges: { useQuery: () => ({ data: [] }) }
    },
    useUtils: () => ({ games: {
      getDraft: { invalidate: mockInvalidate, setData: mockSetDraft }, revisions: { invalidate: mockInvalidate }, draftChanges: { invalidate: mockInvalidate }
    } })
  },
  trpcClient: { games: {
    getDraft: { query: (request: unknown) => mockGetDraftQuery(request) },
    saveDraft: { mutate: (request: Parameters<typeof mockSave>[0]) => mockSave(request) },
    saveDraftDocument: { mutate: (request: Parameters<typeof mockSaveDocument>[0]) => mockSaveDocument(request) },
    restoreDraft: { mutate: (request: Parameters<typeof mockRestore>[0]) => mockRestore(request) }
  } }
}));
jest.mock("../../../hooks/useDocumentConflicts", () => ({ useDocumentConflicts: () => ({ items: [], accept: jest.fn(), discard: jest.fn() }) }));
jest.mock("../useGamePlaySession3D", () => ({
  EMPTY_INPUT_3D: { pressed: [], justPressed: [], axes: {}, look: { x: 0, y: 0 } },
  useGamePlaySession3D: () => ({
    playing: false, playDocument: mockPlayDocument, inspection: { tick: 30, entities: [] }, frame: null, backend: "Test", error: mockHostError,
    beginPlay: jest.fn(), stop: jest.fn(), step: jest.fn(), save: jest.fn(), load: jest.fn(), replayBeforeError: mockReplay
  })
}));
jest.mock("../panels/scripts/useGameScriptDiagnostics", () => ({
  useGameScriptDiagnostics: () => ({ run: jest.fn(), running: false, summary: null, error: mockDiagnosticFailure, byEntity: [] })
}), { virtual: true });
jest.mock("../viewport3d/GameViewport3D", () => ({ __esModule: true, default: (props: ComponentProps<typeof GameViewport3D>) => {
  mockViewportProps = props;
  return <div>Viewport</div>;
} }));
jest.mock("../panels/hierarchy/GameHierarchy3D", () => ({
  __esModule: true, default: ({ onSelect }: ComponentProps<typeof GameHierarchy3D>) => <>
    <button onClick={() => onSelect("player", false)}>Select player</button>
    <button onClick={() => onSelect("player-visual", false)}>Select visual</button>
  </>
}));
jest.mock("../panels/inspector/GameInspector3D", () => ({
  __esModule: true, default: ({ onScript }: ComponentProps<typeof GameInspector3D>) => <button onClick={() => onScript(0)}>Edit selected script</button>
}));
jest.mock("../panels/authoring/GameAuthoringPreview", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../panels/changes/GameChanges", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../panels/agent/GameAgentPanel", () => ({ __esModule: true, default: function MockGameAgentPanel({ onThreadId }: { onThreadId: (threadId: string | null) => void }) {
  const { useEffect } = jest.requireActual<typeof import("react")>("react");
  useEffect(() => { onThreadId("game-assistant-thread"); }, [onThreadId]);
  return null;
} }));
jest.mock("../panels/assets/GameAssetBrowser", () =>
  jest.requireActual("../../../test-utils/nullComponentMock").nullComponentMock()
);
jest.mock("../panels/scripts/GameScriptPane", () => ({
  __esModule: true, default: ({ entityId, behavior, onChange, onReplay }: ComponentProps<typeof GameScriptPane>) => <>
    <p>Editing {entityId}</p>
    {onReplay && <button onClick={onReplay}>Replay displayed error</button>}
    <textarea aria-label="Anchored script" value={behavior.source} onChange={(event) => onChange(event.target.value)} />
  </>
}));

beforeEach(() => {
  jest.clearAllMocks();
  getGamePanelLayoutStore(useAuth.getState().user?.id ?? null).getState().selectLayout("Default");
  mockViewportProps = undefined;
  mockPlayDocument = null;
  mockDiagnosticFailure = null;
  mockHostError = null;
  mockDraftUnavailable = false;
  mockDocument.id = `controller3d-${++mockFixtureId}`;
  mockServer.game.id = mockDocument.id;
  for (const id of ["player", "player-visual"]) {
    const entity = mockDocument.scenes[0].entities.find((entry) => entry.id === id);
    if (!entity) { throw new Error(`Controller fixture ${id} missing`); }
    entity.behaviors = [{ kind: "script", source: "original", maxCommands: 16, maxTickMs: 8 }];
  }
  getGameDraftStore(mockDocument.id).getState().load(mockDocument, mockToken);
});

it("keeps the draft warning hidden after an accepted source reload changes only the runtime revision", () => {
  mockPlayDocument = { ...mockDocument, revision: "accepted-runtime-revision" };
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  expect(screen.queryByText("The draft changed. Stop and play again to apply it.")).not.toBeInTheDocument();
});

it.each(["source", "name"])("warns when a %s draft change has not reached the play session", (field) => {
  mockPlayDocument = structuredClone(mockDocument);
  mockPlayDocument.revision = "accepted-runtime-revision";
  const player = mockPlayDocument.scenes[0].entities.find((entity) => entity.id === "player");
  if (!player) { throw new Error("Fixture player missing"); }
  if (field === "source") {
    player.behaviors = [{ kind: "script", source: "previous source", maxCommands: 16, maxTickMs: 8 }];
  } else {
    player.name = "Previous player name";
  }
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  expect(screen.getByText("The draft changed. Stop and play again to apply it.")).toBeInTheDocument();
});

it.each(["host", "diagnostic"])("offers 3D host replay only for host failures: %s", async (provenance) => {
  const user = userEvent.setup();
  mockPlayDocument = mockDocument;
  mockHostError = "Game script failed";
  if (provenance === "diagnostic") {
    mockDiagnosticFailure = { message: "Game script diagnostic failed", entityId: "player", tick: 500 };
  }
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  await user.click(screen.getByRole("button", { name: "Select player" }));
  await user.click(screen.getByRole("button", { name: "Edit selected script" }));
  if (provenance === "diagnostic") {
    expect(screen.queryByRole("button", { name: "Replay displayed error" })).not.toBeInTheDocument();
    expect(mockReplay).not.toHaveBeenCalled();
  } else {
    await user.click(screen.getByRole("button", { name: "Replay displayed error" }));
    expect(mockReplay).toHaveBeenCalledWith(expect.objectContaining({ tick: 31 }));
  }
});

it("writes a host script failure to the console, links its entity and drafts it for the assistant", async () => {
  const user = userEvent.setup();
  mockPlayDocument = mockDocument;
  mockHostError = `Game script ${JSON.stringify([mockDocument.entrySceneId, "player", 0])} threw: boom`;
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  act(() => { getGamePanelLayoutStore(useAuth.getState().user?.id ?? null).getState().dispatch({ type: "reveal", panelId: "console" }); });
  const line = within(await screen.findByRole("list", { name: "Console lines" })).getByText(mockHostError).closest("li");
  if (!line) { throw new Error("Console line missing"); }
  expect(line).toHaveTextContent("Tick 31");
  await user.click(within(line).getByRole("button", { name: /^Select / }));
  expect(getGameDraftStore(mockDocument.id).getState().selectedIds).toEqual(["player"]);
  await user.click(within(line).getByRole("button", { name: "Ask the assistant" }));
  expect(useChatDraftStore.getState().drafts["game-assistant-thread"]).toContain(`Message: ${mockHostError}`);
});

type RenameOp = { op: "update_entity"; scene_id: string; entity_id: string; set: { name: string } };

function rename(name: string): RenameOp[] {
  return [{ op: "update_entity", scene_id: mockDocument.entrySceneId, entity_id: "player", set: { name } }];
}

function largeEdit(): RenameOp[] {
  return Array.from({ length: 1025 }, (_, index) => rename(`Player ${index}`)[0]);
}

function rejected(code: string): Error {
  return Object.assign(new Error("Save failed"), { data: { code } });
}

it("saves a 3D batch above the op limit as one whole-document save (F2)", async () => {
  jest.useFakeTimers();
  const view = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  const store = getGameDraftStore(mockDocument.id);
  try {
    act(() => store.getState().apply(largeEdit(), { label: "Large Command" }));
    const local = store.getState().document;
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockSaveDocument).toHaveBeenCalledTimes(1);
    expect(mockSaveDocument).toHaveBeenCalledWith({ id: mockDocument.id, baseUpdatedAt: mockToken, document: local });
    expect(store.getState()).toMatchObject({ document: local, pendingOps: [], saveStatus: "saved", baseUpdatedAt: mockSavedToken });
  } finally {
    view.unmount();
    jest.useRealTimers();
  }
});

it("retries a rejected 3D op batch once as the whole document, then saves later edits as ops (F2)", async () => {
  jest.useFakeTimers();
  mockSave.mockRejectedValueOnce(rejected("BAD_REQUEST"));
  const view = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  const store = getGameDraftStore(mockDocument.id);
  try {
    act(() => store.getState().apply(rename("Rejected op"), { label: "Rename Player" }));
    const local = store.getState().document;
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSaveDocument).toHaveBeenCalledTimes(1);
    expect(mockSaveDocument).toHaveBeenCalledWith(expect.objectContaining({ document: local }));
    expect(store.getState()).toMatchObject({ pendingOps: [], saveStatus: "saved", documentSaveRequired: false });
    act(() => store.getState().apply(rename("Later edit"), { label: "Rename Player" }));
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockSave).toHaveBeenCalledTimes(2);
    expect(mockSave.mock.calls[1][0]).toMatchObject({ baseUpdatedAt: mockSavedToken, ops: rename("Later edit") });
    expect(mockSaveDocument).toHaveBeenCalledTimes(1);
  } finally {
    view.unmount();
    jest.useRealTimers();
  }
});

it.each(["BAD_REQUEST", "INTERNAL_SERVER_ERROR", "transport"])("preserves a failed 3D whole-document save and saves it with the next edit after %s (F2)", async (code) => {
  jest.useFakeTimers();
  let rejectSave: ((error: Error) => void) | undefined;
  mockSaveDocument.mockImplementationOnce(() => new Promise((_, reject) => { rejectSave = reject; }));
  const view = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  const store = getGameDraftStore(mockDocument.id);
  try {
    act(() => store.getState().apply(largeEdit(), { label: "Large Command" }));
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockSaveDocument).toHaveBeenCalledTimes(1);
    act(() => store.getState().apply(rename("Newer edit"), { label: "Rename Player" }));
    const before = store.getState();
    if (!rejectSave) { throw new Error("Save was not held"); }
    await act(async () => { rejectSave?.(code === "transport" ? new Error("Failed to fetch") : rejected(code)); });
    expect(mockGetDraftQuery).toHaveBeenCalledTimes(1);
    expect(store.getState().document).toEqual(before.document);
    expect(store.getState().pendingOps).toEqual(before.pendingOps);
    expect(store.getState().commandHistory).toEqual(before.commandHistory);
    expect(store.getState().saveStatus).toBe("error");
    await act(async () => { jest.advanceTimersByTime(1000); });
    expect(mockSaveDocument).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
    act(() => store.getState().undo());
    expect(store.getState().document?.scenes[0].entities.find((entity) => entity.id === "player")?.name).toBe("Player 1024");
    act(() => store.getState().apply(rename("Next edit"), { label: "Rename Player" }));
    const local = store.getState().document;
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockSave).not.toHaveBeenCalled();
    expect(mockSaveDocument).toHaveBeenCalledTimes(2);
    expect(mockSaveDocument.mock.calls[1][0].document).toEqual(local);
    expect(store.getState()).toMatchObject({ document: local, pendingOps: [], saveStatus: "saved" });
  } finally {
    view.unmount();
    jest.useRealTimers();
  }
});

it("F6 restores a missing 3D draft only after selecting and confirming a published revision", async () => {
  mockDraftUnavailable = true;
  getGameDraftStore(mockDocument.id).setState({ document: null });
  const user = userEvent.setup();
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  expect(mockRestore).not.toHaveBeenCalled();
  await user.click(screen.getByRole("button", { name: "Restore to draft" }));
  expect(mockRestore).not.toHaveBeenCalled();
  await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Restore to draft" }));
  expect(mockRestore).toHaveBeenCalledWith({ id: mockDocument.id,
    baseUpdatedAt: mockServer.game.draftUpdatedAt, revision: mockRevision });
});

it("opens recovery after a missing-source save without clearing local edits", async () => {
  jest.useFakeTimers();
  try {
    mockSave.mockRejectedValueOnce({ data: { code: "PRECONDITION_FAILED" } });
    render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
    const store = getGameDraftStore(mockDocument.id);
    act(() => store.getState().apply([
      { op: "update_scene", scene_id: mockDocument.entrySceneId, set: { name: "Only local copy" } }
    ]));
    const local = store.getState();
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockInvalidate).toHaveBeenCalledWith({ id: mockDocument.id });
    expect(store.getState().document).toEqual(local.document);
    expect(store.getState().pendingOps).toEqual(local.pendingOps);
    expect(store.getState().commandHistory).toEqual(local.commandHistory);
  } finally {
    jest.useRealTimers();
  }
});

it("keeps an opened script anchored after another entity is selected", async () => {
  const user = userEvent.setup();
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  await user.click(screen.getByRole("button", { name: "Select player" }));
  await user.click(screen.getByRole("button", { name: "Edit selected script" }));
  await user.click(screen.getByRole("button", { name: "Select visual" }));
  expect(screen.getByText("Editing player")).toBeInTheDocument();
  await user.type(screen.getByRole("textbox", { name: "Anchored script" }), " changed");
  const document = getGameDraftStore(mockDocument.id).getState().document;
  expect(document?.scenes[0].entities.find((entry) => entry.id === "player")?.behaviors[0]).toMatchObject({ source: "original changed" });
  expect(document?.scenes[0].entities.find((entry) => entry.id === "player-visual")?.behaviors[0]).toMatchObject({ source: "original" });
});

it.each(["confirmation", "autosave"])("confirms restore and uses the acknowledged %s token before resetting undo", async (saveTrigger) => {
  jest.useFakeTimers();
  let acknowledge: (() => void) | undefined;
  const save = mockSave.getMockImplementation();
  mockSave.mockImplementation((request) => new Promise((resolve) => {
    acknowledge = () => resolve({ document: getGameDraftStore(request.id).getState().document, game: { draftUpdatedAt: mockSavedToken } });
  }));
  let view: ReturnType<typeof render> | undefined;
  try {
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });
    view = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
    await user.click(screen.getByRole("button", { name: "Select player" }));
    await user.click(screen.getByRole("button", { name: "Edit selected script" }));
    await user.type(screen.getByRole("textbox", { name: "Anchored script" }), " changed");
    const store = getGameDraftStore(mockDocument.id);
    expect(store.getState().commandHistory.past.length).toBeGreaterThan(0);
    await user.click(screen.getByRole("tab", { name: /^Revisions$/ }));
    expect(mockSave).not.toHaveBeenCalled();
    expect(store.getState().pendingOps.length).toBeGreaterThan(0);
    if (saveTrigger === "autosave") {
      await act(async () => { jest.advanceTimersByTime(500); });
      expect(mockSave).toHaveBeenCalledTimes(1);
      const restore = screen.getByRole("button", { name: "Restore to draft" });
      expect(restore).toBeDisabled();
      fireEvent.click(restore);
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      expect(mockRestore).not.toHaveBeenCalled();
      await act(async () => { acknowledge?.(); });
    }
    expect(screen.getByRole("button", { name: "Restore to draft" })).toBeEnabled();
    await user.click(screen.getByRole("button", { name: "Restore to draft" }));
    expect(mockRestore).not.toHaveBeenCalled();
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Restore to draft" }));
    expect(mockSave).toHaveBeenCalledTimes(1);
    if (saveTrigger === "confirmation") {
      expect(mockRestore).not.toHaveBeenCalled();
      expect(store.getState().commandHistory.past.length).toBeGreaterThan(0);
      await act(async () => { acknowledge?.(); });
    }
    await waitFor(() => expect(mockRestore).toHaveBeenCalledWith({ id: mockDocument.id, baseUpdatedAt: mockSavedToken, revision: mockRevision }));
    await waitFor(() => expect(store.getState().baseUpdatedAt).toBe(mockRestoredToken));
    expect(store.getState().pendingOps).toEqual([]);
    expect(store.getState().commandHistory.past).toEqual([]);
    expect(store.getState().document).toEqual(mockDocument);
  } finally {
    await act(async () => { acknowledge?.(); });
    if (save) { mockSave.mockImplementation(save); }
    view?.unmount();
    jest.useRealTimers();
  }
});

it("keeps inspector-button undo outside the 3D editor keyboard scope", async () => {
  // Debounced autosave may send the edit at any point in this real-time test. Holding every save request open keeps
  // the unacknowledged op queued, so the final assertion measures the ignored undo rather than the test's duration.
  const acknowledgements: Array<() => void> = [];
  const save = mockSave.getMockImplementation();
  mockSave.mockImplementation((request) => new Promise((resolve) => {
    acknowledgements.push(() => resolve({ document: getGameDraftStore(request.id).getState().document, game: { draftUpdatedAt: mockSavedToken } }));
  }));
  try {
    const user = userEvent.setup();
    render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
    await user.click(screen.getByRole("button", { name: "Select player" }));
    await user.click(screen.getByRole("button", { name: "Edit selected script" }));
    await user.type(screen.getByRole("textbox", { name: "Anchored script" }), " changed");
    const store = getGameDraftStore(mockDocument.id);
    const history = store.getState().commandHistory.past.length;
    expect(history).toBeGreaterThan(0);
    await user.click(screen.getByRole("button", { name: "Edit selected script" }));
    await user.keyboard("{Control>}z{/Control}");
    expect(store.getState().document?.scenes[0].entities.find((entity) => entity.id === "player")?.behaviors[0]).toMatchObject({ source: "original changed" });
    expect(store.getState().commandHistory.past).toHaveLength(history);
    expect(store.getState().pendingOps).toHaveLength(1);
  } finally {
    if (save) { mockSave.mockImplementation(save); }
    await act(async () => { for (const acknowledge of acknowledgements) { acknowledge(); } });
  }
});


function controllerDocument3D(store: ReturnType<typeof getGameDraftStore>) {
  const document = store.getState().document;
  if (document?.schemaVersion !== 3) { throw new Error("Expected real 3D draft"); }
  return document;
}

it.each(["Rotate", "Scale"])("labels sequential %s and Move gestures from the current transform and supports undo/redo", async (action) => {
  const user = userEvent.setup();
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  await user.click(screen.getByRole("button", { name: action === "Scale" ? "Select visual" : "Select player" }));
  const store = getGameDraftStore(mockDocument.id);
  const before = structuredClone(controllerDocument3D(store));
  const player = before.scenes[0].entities.find((entity) => entity.id === (action === "Scale" ? "player-visual" : "player"));
  if (!player) { throw new Error("Fixture player missing"); }
  const viewport = mockViewportProps;
  if (!viewport?.onGestureStart || !viewport.onGestureEnd || !viewport.onOps) { throw new Error("Gesture callbacks missing"); }
  act(() => {
    const gestureId = viewport.onGestureStart?.();
    if (gestureId === undefined) { throw new Error("Gesture ID missing"); }
    for (const amount of [1, 2]) {
      const transform = structuredClone(player.transform3d);
      if (action === "Rotate") { transform.rotation = [0, Math.sin(amount * Math.PI / 8), 0, Math.cos(amount * Math.PI / 8)]; }
      else { transform.scale = { x: amount + 1, y: amount + 1, z: amount + 1 }; }
      viewport.onOps?.([{ op: "update_entity", scene_id: before.entrySceneId, entity_id: player.id,
        set: { transform3d: transform } }], gestureId);
    }
    viewport.onGestureEnd?.(gestureId);
  });
  expect(store.getState().error).toBeNull();
  expect(store.getState().commandHistory.past).toHaveLength(1);
  expect(store.getState().commandHistory.past[0].label).toBe(`${action} ${player.name || player.id}`);
  const afterFirst = structuredClone(controllerDocument3D(store));
  const current = afterFirst.scenes[0].entities.find((entity) => entity.id === player.id);
  const nextViewport = mockViewportProps;
  if (action === "Rotate") { expect(current?.transform3d.rotation).toEqual([0, Math.sin(Math.PI / 4), 0, Math.cos(Math.PI / 4)]); }
  else { expect(current?.transform3d.scale).toEqual({ x: 3, y: 3, z: 3 }); }
  if (!current || !nextViewport?.onGestureStart || !nextViewport.onGestureEnd || !nextViewport.onOps) { throw new Error("Current gesture callbacks missing"); }
  act(() => {
    const gestureId = nextViewport.onGestureStart?.();
    if (gestureId === undefined) { throw new Error("Gesture ID missing"); }
    for (const amount of [1, 2]) {
      const transform = structuredClone(current.transform3d);
      transform.position.x += amount;
      nextViewport.onOps?.([{ op: "update_entity", scene_id: afterFirst.entrySceneId, entity_id: current.id,
        set: { transform3d: transform } }], gestureId);
    }
    nextViewport.onGestureEnd?.(gestureId);
  });
  const afterMove = structuredClone(controllerDocument3D(store));
  const moved = afterMove.scenes[0].entities.find((entity) => entity.id === player.id);
  expect(moved?.transform3d.position.x).toBe(current.transform3d.position.x + 2);
  expect(moved?.transform3d.rotation).toEqual(current.transform3d.rotation);
  expect(moved?.transform3d.scale).toEqual(current.transform3d.scale);
  expect(store.getState().commandHistory.past.map((command) => command.label)).toEqual([
    `${action} ${player.name || player.id}`, `Move ${player.name || player.id}`
  ]);
  act(() => store.getState().undo());
  expect(controllerDocument3D(store)).toEqual(afterFirst);
  act(() => store.getState().undo());
  expect(controllerDocument3D(store)).toEqual(before);
  act(() => store.getState().redo());
  expect(controllerDocument3D(store)).toEqual(afterFirst);
  act(() => store.getState().redo());
  expect(controllerDocument3D(store)).toEqual(afterMove);
});

it("uses the selected entity ID in a viewport command label when its stored name is empty", async () => {
  const player = mockDocument.scenes[0].entities.find((entity) => entity.id === "player");
  if (!player) { throw new Error("Fixture player missing"); }
  const originalName = player.name;
  player.name = "";
  try {
    const store = getGameDraftStore(mockDocument.id);
    store.getState().load(mockDocument, mockToken);
    const user = userEvent.setup();
    render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
    await user.click(screen.getByRole("button", { name: "Select player" }));
    const viewport = mockViewportProps;
    if (!viewport?.onGestureStart || !viewport.onGestureEnd || !viewport.onOps) { throw new Error("Gesture callbacks missing"); }
    act(() => {
      const gestureId = viewport.onGestureStart?.();
      if (gestureId === undefined) { throw new Error("Gesture ID missing"); }
      viewport.onOps?.([{ op: "update_entity", scene_id: mockDocument.entrySceneId, entity_id: player.id,
        set: { transform3d: { position: { x: player.transform3d.position.x + 1 } } } }], gestureId);
      viewport.onGestureEnd?.(gestureId);
    });
    expect(store.getState().commandHistory.past).toHaveLength(1);
    expect(store.getState().commandHistory.past[0].label).toBe("Move player");
  } finally { player.name = originalName; }
});

it("labels a viewport edit of several entities and Align to ground by count", async () => {
  const store = getGameDraftStore(mockDocument.id);
  store.getState().load(mockDocument, mockToken);
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  const viewport = mockViewportProps;
  if (!viewport?.onOps) { throw new Error("Viewport callbacks missing"); }
  const [first, second] = mockDocument.scenes[0].entities;
  const moves = (offset: number) => [first, second].map((entity) => ({ op: "update_entity" as const, scene_id: mockDocument.entrySceneId,
    entity_id: entity.id, set: { transform3d: { position: { ...entity.transform3d.position, y: entity.transform3d.position.y + offset } } } }));
  act(() => viewport.onOps?.(moves(1), undefined, "Move"));
  act(() => viewport.onOps?.(moves(2), undefined, "Ground"));
  expect(store.getState().commandHistory.past.map((command) => command.label)).toEqual(["Move 2 entities", "Align 2 entities to ground"]);
});

it("retries only the submitted movement after undo during a rejected save and then saves its inverse", async () => {
  const originalDocument = mockServer.document;
  const originalGame = { ...mockServer.game };
  const baseline = gameDocument3D.parse({ ...mockDocument, scenes: [{ ...mockDocument.scenes[0], entities: [
    ...mockDocument.scenes[0].entities,
    ...Array.from({ length: 2 }, (_, index) => ({ id: `retry-root-${index}`, name: `Root ${index}`,
      transform3d: { position: { x: index % 25, y: 0, z: Math.floor(index / 25) } } }))] }] });
  const authored = gameDocument3D.parse({ ...baseline, scenes: baseline.scenes.map((scene) => ({ ...scene,
    entities: scene.entities.map((entity) => entity.id.startsWith("retry-root-") ? ({ ...entity, transform3d: { ...entity.transform3d,
      position: { ...entity.transform3d.position, x: entity.transform3d.position.x + 1 } } }) : entity) })),
    authoring: gameAuthoring.parse({ version: 1, program: { source: "return inputs.document;", inputs: { document: baseline }, seed: 1 },
      baseline, overrides: baseline.scenes[0].entities.filter((entity) => entity.id.startsWith("retry-root-")).map((entity) => ({ sceneId: baseline.entrySceneId, entityId: entity.id,
        path: ["transform3d", "position", "x"], value: entity.transform3d.position.x + 1 })) }) });
  const validation = validateAnyGame(authored);
  if (!validation.valid) { throw new Error(`Invalid controller retry fixture: ${JSON.stringify(validation)}`); }
  jest.useFakeTimers();
  mockServer.document = authored;
  mockServer.game.draftUpdatedAt = mockToken;
  const store = getGameDraftStore(authored.id);
  store.getState().load(authored, mockToken);
  let rejectFirst: ((error: Error) => void) | undefined;
  let resolveRetry: ((result: { document: typeof authored; game: { draftUpdatedAt: string } }) => void) | undefined;
  mockSave.mockImplementationOnce(() => new Promise((_, reject) => { rejectFirst = reject; }))
    .mockImplementationOnce(() => new Promise((resolve) => { resolveRetry = resolve; }))
    .mockImplementationOnce(async () => ({ document: authored, game: { draftUpdatedAt: mockRestoredToken } }));
  mockGetDraftQuery.mockResolvedValue(mockServer);
  const view = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={authored.id} active /></ThemeProvider>);
  try {
    const moves = authored.scenes[0].entities.filter((entity) => entity.id.startsWith("retry-root-")).map((entity) => ({ op: "update_entity" as const,
      scene_id: authored.entrySceneId, entity_id: entity.id,
      set: { transform3d: { position: { x: entity.transform3d.position.x + 1 } } } }));
    act(() => store.getState().apply(moves, { label: "Move Selection" }));
    const moved = gameDocument3D.parse(store.getState().document);
    const prefix = structuredClone(store.getState().pendingOps);
    expect(prefix.length).toBeGreaterThan(0);
    expect(prefix.length).toBeLessThanOrEqual(1024);
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(mockSave.mock.calls[0][0]).toEqual({ id: authored.id, baseUpdatedAt: mockToken, ops: prefix });
    act(() => store.getState().undo());
    expect(store.getState().document).toEqual(authored);
    expect(store.getState().saveStatus).toBe("unsaved");
    if (!rejectFirst) { throw new Error("Initial save was not held"); }
    await act(async () => { rejectFirst?.(new Error("Lost save response")); });
    expect(mockGetDraftQuery).toHaveBeenCalledWith({ id: authored.id });
    // Trigger the ordinary debounce after recovery without invoking private flush.
    act(() => { store.getState().redo(); store.getState().undo(); });
    expect(store.getState().document).toEqual(authored);
    await act(async () => { jest.advanceTimersByTime(500); });
    expect(mockSave).toHaveBeenCalledTimes(2);
    const retry = mockSave.mock.calls[1][0];
    expect(retry.baseUpdatedAt).toBe(mockToken);
    expect(retry.ops).toEqual(prefix);
    expect(retry.ops.length).toBeLessThanOrEqual(1024);
    if (!resolveRetry) { throw new Error("Retry save was not held"); }
    await act(async () => { resolveRetry?.({ document: moved, game: { draftUpdatedAt: mockSavedToken } }); });
    expect(mockSave).toHaveBeenCalledTimes(3);
    const inverse = mockSave.mock.calls[2][0];
    expect(inverse.baseUpdatedAt).toBe(mockSavedToken);
    expect(inverse.ops.length).toBeGreaterThan(0);
    expect(inverse.ops.length).toBeLessThanOrEqual(1024);
    expect(applyAnyGameOps(moved, anyGameDocumentOp.array().parse(inverse.ops))).toEqual(authored);
    expect(store.getState().document).toEqual(authored);
    expect(store.getState().pendingOps).toEqual([]);
    expect(store.getState().baseUpdatedAt).toBe(mockRestoredToken);
  } finally {
    view.unmount();
    jest.useRealTimers();
    mockServer.document = originalDocument;
    Object.assign(mockServer.game, originalGame);
    mockSave.mockReset();
    mockSave.mockImplementation(async (request) => ({ document: getGameDraftStore(request.id).getState().document,
      game: { draftUpdatedAt: mockSavedToken } }));
    mockGetDraftQuery.mockReset();
  }
});

it("routes undo and redo from a focused animation canvas node through the editor shell", async () => {
  const user = userEvent.setup();
  render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  act(() => { getGamePanelLayoutStore(useAuth.getState().user?.id ?? null).getState().dispatch({ type: "reveal", panelId: "animation-graph" }); });
  await user.click(screen.getByRole("button", { name: "Animation canvas node" }));
  const store = getGameDraftStore(mockDocument.id);
  const document = store.getState().document;
  expect(document?.schemaVersion === 3 && document.animationGraphs?.keyboard).toBeDefined();
  await user.keyboard("{Control>}z{/Control}");
  const undone = store.getState().document;
  expect(undone?.schemaVersion === 3 && undone.animationGraphs?.keyboard).toBeUndefined();
  await user.keyboard("{Control>}{Shift>}z{/Shift}{/Control}");
  const redone = store.getState().document;
  expect(redone?.schemaVersion === 3 && redone.animationGraphs?.keyboard).toBeDefined();
});

it("ASTRA-R2-WEB-11: flushes pending 3D game edits on unmount during debounce (Edit -> View)", async () => {
  jest.useFakeTimers();
  resetGameSaveFlight(mockDocument.id);
  const gameTabId = tabId("game", mockDocument.id);
  useDocumentDraftStore.setState({ dirtyTabs: {}, savingTabs: {}, codeDrafts: {} });

  let resolveSave!: (value: { document: typeof mockDocument; game: { draftUpdatedAt: string } }) => void;
  const savedDoc = structuredClone(mockDocument);
  savedDoc.scenes[0].entities.find((entity) => entity.id === "player")!.name = "Flushed 3D Hero";
  mockSave.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveSave = resolve;
      })
  );

  const view = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  const store = getGameDraftStore(mockDocument.id);
  try {
    act(() => {
      store.getState().apply([
        { op: "update_entity", scene_id: mockDocument.entrySceneId, entity_id: "player", set: { name: "Flushed 3D Hero" } }
      ], { label: "Rename Player" });
      useDocumentDraftStore.getState().setDirty(gameTabId, true);
    });
    expect(mockSave).not.toHaveBeenCalled();

    // Unmount immediately before the 500ms debounce timer fires (e.g. Edit -> View).
    view.unmount();
    await act(async () => {
      await Promise.resolve();
    });

    expect(mockSave).toHaveBeenCalledTimes(1);
    expect(useDocumentDraftStore.getState().savingTabs[gameTabId]).toBe(true);

    await act(async () => {
      resolveSave({
        document: savedDoc,
        game: { draftUpdatedAt: "2026-01-01T00:06:00.000Z" }
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(store.getState().pendingOps).toHaveLength(0);
    expect(useDocumentDraftStore.getState().dirtyTabs[gameTabId]).toBe(false);
    expect(useDocumentDraftStore.getState().savingTabs[gameTabId]).toBe(false);
  } finally {
    jest.useRealTimers();
    resetGameSaveFlight(mockDocument.id);
  }
});

it("ASTRA-R2-WEB-12: updates games.getDraft cache on 3D save and prevents stale cached data from overwriting acknowledged changes or undo history on remount", async () => {
  jest.useFakeTimers();
  resetGameSaveFlight(mockDocument.id);
  mockSetDraft.mockClear();

  const savedDoc = structuredClone(mockDocument);
  savedDoc.scenes[0].entities.find((entity) => entity.id === "player")!.name = "Saved 3D Hero";
  const savedResponse = {
    document: savedDoc,
    game: { ...mockServer.game, draftUpdatedAt: "2026-01-01T00:05:00.000Z" }
  };
  mockSave.mockResolvedValueOnce(savedResponse);

  const view = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
  const store = getGameDraftStore(mockDocument.id);
  try {
    act(() => {
      store.getState().apply([
        { op: "update_entity", scene_id: mockDocument.entrySceneId, entity_id: "player", set: { name: "Saved 3D Hero" } }
      ], { label: "Rename Player" });
    });
    await act(async () => {
      jest.advanceTimersByTime(500);
    });

    expect(mockSetDraft).toHaveBeenCalledWith({ id: mockDocument.id }, savedResponse);
    expect(store.getState().baseUpdatedAt).toBe("2026-01-01T00:05:00.000Z");
    expect(store.getState().canUndo).toBe(true);

    // Remount while query hook still yields the older cached mockServer (draftUpdatedAt: mockToken).
    view.unmount();
    const remounted = render(<ThemeProvider theme={mockTheme}><GameEditor3D refId={mockDocument.id} active /></ThemeProvider>);
    try {
      expect(store.getState().baseUpdatedAt).toBe("2026-01-01T00:05:00.000Z");
      expect(store.getState().document?.scenes[0].entities.find((entity) => entity.id === "player")?.name).toBe("Saved 3D Hero");
      expect(store.getState().canUndo).toBe(true);
    } finally {
      remounted.unmount();
    }
  } finally {
    jest.useRealTimers();
    resetGameSaveFlight(mockDocument.id);
  }
});
