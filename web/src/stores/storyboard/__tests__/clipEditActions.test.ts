/**
 * @jest-environment jsdom
 *
 * Range edits: what is sent, what a result may touch, and recovery after a
 * reload.
 */

const send = jest.fn();
const handlers = new Map<string, (message: unknown) => void>();
jest.mock("../../../lib/websocket/GlobalWebSocketManager", () => ({
  globalWebSocketManager: {
    ensureConnection: jest.fn().mockResolvedValue(undefined),
    send: (...args: unknown[]) => send(...args),
    subscribe: (id: string, handler: (message: unknown) => void) => {
      handlers.set(id, handler);
      return () => handlers.delete(id);
    }
  }
}));
const mockLookup = jest.fn(
  async (_ids: readonly string[], _onFailure?: () => void) => new Map()
);
jest.mock("../../../lib/websocket/lookupGenerations", () => ({
  __esModule: true,
  isSettled: (status: string) => status !== "running",
  lookupGenerations: (ids: readonly string[], onFailure?: () => void) =>
    mockLookup(ids, onFailure)
}));
jest.mock("../../../lib/websocket/generationWatch", () => ({
  watchGeneration: () => () => {}
}));
jest.mock("../../GlobalChatStore", () => ({
  __esModule: true,
  default: { getState: () => ({ selectedModel: null }) }
}));
const mockRpc = jest.fn();
jest.mock("../../../lib/websocket/rpcRequest", () => ({
  rpcRequest: (...args: unknown[]) => mockRpc(...args)
}));
const mockCompose = jest.fn();
const mockFit = jest.fn();
jest.mock("../../../trpc/client", () => ({
  trpc: {},
  trpcClient: {
    storyboards: {
      composeClip: { mutate: (input: unknown) => mockCompose(input) },
      fitClipEdit: { mutate: (input: unknown) => mockFit(input) }
    }
  }
}));

import {
  CLIP_EDIT_STOPPED,
  clipEditOverlapConflict,
  clipHoldsKeptEdits,
  type ClipEdit,
  type Shot
} from "@nodetool-ai/protocol";
import { registerStoryboardSaver } from "../../../hooks/storyboard/storyboardSaveRegistry";
import { useStoryboardStore } from "../StoryboardStore";
import {
  __resetClipEditJobsForTests,
  reattachClipEditJobs,
  settleClipEditJob,
  useClipEditJobStore
} from "../ClipEditJobStore";
import {
  addClipEdit,
  approveClipEditFrame,
  changeClipEdit,
  discardClipEdit,
  finishClipEdit,
  keepClipEdit,
  proposeClipEditFrame,
  runClipEdit,
  skipClipEditFrame,
  stopClipEdit,
  writeClipEditInstruction
} from "../clipEditActions";
import { canRedo } from "../../documentHistory";

const BOARD = "board-clip-edit";
const SHOT = "shot-1";
const target = { boardId: BOARD, shotId: SHOT };
const MARKED = "data:image/jpeg;base64,MARKED";

const model = {
  id: "edit-model",
  provider: "fake",
  supported_tasks: ["video_to_video", "video_to_video_reference"]
};

const video = (id: string) => ({
  type: "video" as const,
  uri: `asset://${id}`,
  asset_id: id,
  duration: 10
});

const shot = (): Shot => {
  const found = useStoryboardStore
    .getState()
    .getBoard(BOARD)
    ?.shots.find((s) => s.id === SHOT);
  if (!found) {
    throw new Error("no shot");
  }
  return found;
};

const edit = (id: string): ClipEdit => {
  const found = shot().clip_edits?.find((e) => e.id === id);
  if (!found) {
    throw new Error("no edit");
  }
  return found;
};

/** The `generate_media` frames sent, in order. */
const sent = (): Array<{
  request_id: string;
  data: Record<string, unknown>;
}> =>
  send.mock.calls
    .map(([message]) => message)
    .filter((message) => message.command === "generate_media");

const reply = async (index: number, assetId: string): Promise<void> => {
  const { request_id } = sent()[index];
  handlers.get(request_id)?.({
    type: "rpc_response",
    request_id,
    result: { asset_ids: [assetId] }
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
};

beforeEach(() => {
  jest.clearAllMocks();
  handlers.clear();
  __resetClipEditJobsForTests();
  send.mockResolvedValue(undefined);
  mockFit.mockImplementation(async (input: { assetId: string }) => ({
    assetId: `fitted-${input.assetId}`,
    durationSeconds: 2
  }));
  mockCompose.mockImplementation(async () => ({
    assetId: `composed-${mockCompose.mock.calls.length}`,
    durationSeconds: 10
  }));
  useStoryboardStore.setState({ boards: {} });
  const store = useStoryboardStore.getState();
  store.ensureBoard(BOARD);
  store.addShot(BOARD);
  const id = useStoryboardStore.getState().getBoard(BOARD)?.shots[0]?.id;
  store.updateShot(BOARD, id as string, { id: SHOT });
  store.setShotClip(BOARD, SHOT, video("base"));
  store.setShotStatus(BOARD, SHOT, "rendered");
});

const add = (start: number, end: number, comment = "remove this"): string =>
  addClipEdit(target, {
    startSeconds: start,
    endSeconds: end,
    frameSeconds: start + 0.5,
    comment,
    marks: [
      {
        kind: "stroke",
        points: [
          [0.1, 0.1],
          [0.2, 0.2]
        ]
      }
    ]
  });

const run = (editId: string): Promise<void> =>
  runClipEdit(target, editId, { clipSeconds: 10, model });

it("cuts the range from the base clip and leaves the shot alone", async () => {
  const id = add(2, 4);
  await run(id);

  const [{ data }] = sent();
  expect(data.mode).toBe("video_edit");
  expect(data.source_asset_id).toBe("base");
  expect(data.source_context).toMatchObject({
    source_start_ms: 2000,
    source_end_ms: 4000
  });
  expect(edit(id)).toMatchObject({
    status: "rendering",
    run: { request_id: sent()[0].request_id, source_asset_id: "base" },
    send_frame: true
  });

  await reply(0, "raw");
  expect(mockFit).toHaveBeenCalledWith({
    storyboardId: BOARD,
    assetId: "raw",
    sliceSeconds: 2,
    offsetSeconds: 0,
    durationSeconds: 2
  });
  expect(edit(id)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw"
  });
  expect(shot().clip?.asset_id).toBe("base");
  expect(shot().clip_versions).toHaveLength(1);
  expect(shot().status).toBe("rendered");
});

it("sends a longer slice to a model with a longer shortest clip", async () => {
  const id = add(4, 5);
  await runClipEdit(target, id, {
    clipSeconds: 10,
    model: { ...model, durations: [5, 10] }
  });
  expect(sent()[0].data.source_context).toMatchObject({
    source_start_ms: 2000,
    source_end_ms: 7000
  });
  await reply(0, "raw");
  expect(mockFit).toHaveBeenCalledWith(
    expect.objectContaining({
      sliceSeconds: 5,
      offsetSeconds: 2,
      durationSeconds: 1
    })
  );
});

it("keeps into a composed version and cuts an overlapping range from it", async () => {
  const first = add(2, 4);
  await run(first);
  await reply(0, "raw");
  await keepClipEdit(target, first, 10);

  expect(shot().clip).toMatchObject({
    asset_id: "composed-1",
    composed_from: { base_asset_id: "base", edit_ids: [first] }
  });
  expect(shot().clip_versions?.map((v) => v.asset_id)).toEqual([
    "base",
    "composed-1"
  ]);
  expect(edit(first).status).toBe("kept");

  const second = add(3, 5);
  await run(second);
  expect(sent()[1].data.source_asset_id).toBe("composed-1");
  expect(edit(second).run).toMatchObject({
    source_asset_id: "composed-1",
    source_edit_ids: [first]
  });

  const third = add(7, 8);
  await run(third);
  expect(sent()[2].data.source_asset_id).toBe("base");

  await discardClipEdit(target, first, 10);
  expect(shot().clip?.asset_id).toBe("base");
  expect(shot().clip?.composed_from).toBeUndefined();
});

it("leaves a new render alone when the result of an old base lands", async () => {
  const id = add(2, 4);
  await run(id);
  useStoryboardStore.getState().setShotClip(BOARD, SHOT, video("rerender"));
  await reply(0, "raw");

  expect(edit(id)).toMatchObject({
    base_asset_id: "base",
    status: "ready",
    result_asset_id: "fitted-raw"
  });
  expect(shot().clip?.asset_id).toBe("rerender");
  await expect(keepClipEdit(target, id, 10)).rejects.toThrow(/new clip/);
  expect(mockCompose).not.toHaveBeenCalled();
});

it("sends the approved frame, never the marked picture, to the video model", async () => {
  mockRpc.mockResolvedValue({ text: "Remove the red cup on the left." });
  useStoryboardStore.setState((state) => ({
    boards: {
      ...state.boards,
      [BOARD]: {
        ...state.boards[BOARD],
        directorModel: {
          type: "language_model",
          provider: "fake",
          id: "vision",
          name: "vision"
        }
      }
    }
  }));
  const id = add(2, 4);
  await writeClipEditInstruction(target, id, MARKED);
  expect(JSON.stringify(mockRpc.mock.calls[0])).toContain(MARKED);
  expect(edit(id).instruction).toBe("Remove the red cup on the left.");

  await proposeClipEditFrame(target, id, {
    cleanFrameAssetId: "clean-frame",
    model: { id: "image-edit", provider: "fake" }
  });
  expect(sent()[0].data).toMatchObject({
    mode: "image_edit",
    source_asset_id: "clean-frame",
    prompt: "Remove the red cup on the left."
  });
  await reply(0, "fixed-frame");
  expect(edit(id).frame_asset_id).toBeUndefined();
  approveClipEditFrame(target, id);
  expect(edit(id).frame_asset_id).toBe("fixed-frame");

  await run(id);
  const video = sent()[1].data;
  expect(video.reference_asset_ids).toEqual(["fixed-frame"]);
  expect(JSON.stringify(video)).not.toContain("MARKED");
  expect(JSON.stringify(video)).not.toContain("clean-frame");
});

it("sends no frame to a model that takes none, or when switched off", async () => {
  const id = add(2, 4);
  changeClipEdit(target, id, { send_frame: false });
  useStoryboardStore
    .getState()
    .setShotClipEdits(BOARD, SHOT, (edits) =>
      edits.map((e) => ({ ...e, frame_asset_id: "fixed-frame" }))
    );
  await run(id);
  expect(sent()[0].data.reference_asset_ids).toBeUndefined();

  const other = add(6, 7);
  await runClipEdit(target, other, {
    clipSeconds: 10,
    model: { ...model, supported_tasks: ["video_to_video"] }
  });
  expect(sent()[1].data.reference_asset_ids).toBeUndefined();
  expect(edit(other).send_frame).toBe(false);
});

it("marks a failed render on the edit only", async () => {
  const id = add(2, 4);
  await run(id);
  const { request_id } = sent()[0];
  handlers.get(request_id)?.({
    type: "rpc_response",
    request_id,
    error: { message: "Provider said no" }
  });
  expect(edit(id)).toMatchObject({
    status: "failed",
    failure_reason: "Provider said no"
  });
  expect(shot().status).toBe("rendered");
});

it("lands a result from the generation row after a reload", async () => {
  const id = add(2, 4);
  await run(id);
  const { request_id } = sent()[0];
  const persisted = useClipEditJobStore.getState().jobs;
  __resetClipEditJobsForTests();
  handlers.clear();
  useClipEditJobStore.setState({ jobs: persisted });
  mockLookup.mockResolvedValue(
    new Map([[request_id, { status: "completed", assetIds: ["raw"] }]])
  );

  await reattachClipEditJobs(BOARD);

  expect(edit(id)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw"
  });
  expect(useClipEditJobStore.getState().jobs).toEqual({});
});

const fail = (index: number, message: string): void => {
  const { request_id } = sent()[index];
  handlers.get(request_id)?.({
    type: "rpc_response",
    request_id,
    error: { message }
  });
};

const cancelled = (): string[] =>
  send.mock.calls
    .map(([message]) => message)
    .filter((message) => message.command === "cancel_generation")
    .flatMap((message) => message.data.request_ids);

/** A reload, or another browser: the document stays, the local jobs do not. */
const forgetJobs = (): void => {
  __resetClipEditJobsForTests();
  handlers.clear();
};

const ageRun = (editId: string): void => {
  useStoryboardStore.getState().setShotClipEdits(BOARD, SHOT, (edits) =>
    edits.map((e) =>
      e.id === editId && e.run
        ? {
            ...e,
            run: { ...e.run, started_at: "2026-01-01T00:00:00.000Z" }
          }
        : e
    )
  );
};

const ready = async (editId: string, index: number): Promise<void> => {
  await run(editId);
  await reply(index, `raw-${index}`);
};

it("keeps the earlier result while a retry runs, and when it fails", async () => {
  const id = add(2, 4);
  await ready(id, 0);
  await run(id);
  expect(edit(id)).toMatchObject({
    status: "rendering",
    result_asset_id: "fitted-raw-0"
  });
  fail(1, "Provider said no");
  expect(edit(id)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-0",
    failure_reason: "Provider said no"
  });
  expect(edit(id).run).toBeUndefined();
});

it("keeps the earlier result when a retry is stopped", async () => {
  const id = add(2, 4);
  await ready(id, 0);
  await run(id);
  stopClipEdit(target, id);
  expect(edit(id)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-0",
    failure_reason: CLIP_EDIT_STOPPED
  });
  expect(cancelled()).toEqual([sent()[1].request_id]);
  await reply(1, "late");
  expect(edit(id).result_asset_id).toBe("fitted-raw-0");
});

it("drops the result when the range changes", async () => {
  const id = add(2, 4);
  await ready(id, 0);
  changeClipEdit(target, id, { end_seconds: 5 });
  expect(edit(id)).toMatchObject({ status: "open", result_asset_id: null });
});

it("repeats only the fit after a failed one", async () => {
  mockFit.mockRejectedValueOnce(new Error("Server restarted"));
  const id = add(2, 4);
  await ready(id, 0);
  expect(edit(id)).toMatchObject({
    status: "failed",
    failure_reason: "Server restarted",
    run: {
      raw_asset_id: "raw-0",
      slice_seconds: 2,
      offset_seconds: 0,
      range_seconds: 2
    }
  });

  await finishClipEdit(target, id);

  expect(sent()).toHaveLength(1);
  expect(mockFit).toHaveBeenLastCalledWith(
    expect.objectContaining({ assetId: "raw-0", durationSeconds: 2 })
  );
  expect(edit(id)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-0"
  });
  expect(edit(id).run).toBeUndefined();
});

it("recovers a run from the edit when the local job is gone", async () => {
  const id = add(2, 4);
  await run(id);
  const { request_id } = sent()[0];
  forgetJobs();
  mockLookup.mockResolvedValue(
    new Map([[request_id, { status: "completed", assetIds: ["raw"] }]])
  );

  await reattachClipEditJobs(BOARD);

  expect(edit(id)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw"
  });
});

it("shows a run with no record anywhere as stopped", async () => {
  const id = add(2, 4);
  await run(id);
  forgetJobs();
  ageRun(id);
  mockLookup.mockResolvedValue(new Map());

  await reattachClipEditJobs(BOARD);

  expect(edit(id)).toMatchObject({
    status: "failed",
    failure_reason: CLIP_EDIT_STOPPED
  });
  expect(useClipEditJobStore.getState().jobs).toEqual({});
});

it("leaves a run rendering when the server cannot be asked", async () => {
  const id = add(2, 4);
  await run(id);
  forgetJobs();
  ageRun(id);
  mockLookup.mockImplementation(async (_ids, onFailure) => {
    onFailure?.();
    return new Map();
  });

  await reattachClipEditJobs(BOARD);

  expect(edit(id).status).toBe("rendering");
});

it("warns when a result would hide or still shows another kept edit", async () => {
  const conflict = (editId: string) =>
    clipEditOverlapConflict(shot().clip_edits ?? [], edit(editId));
  const a = add(2, 4);
  await ready(a, 0);
  const b = add(3, 5);
  await ready(b, 1);
  expect(conflict(b)).toBeNull();

  await keepClipEdit(target, a, 10);
  expect(conflict(a)).toBeNull();
  expect(conflict(b)).toEqual({ covers: [a], removed: [] });

  // Keep stays possible, and the warning with it.
  await keepClipEdit(target, b, 10);
  expect(conflict(b)).toEqual({ covers: [a], removed: [] });
  expect(conflict(a)).toBeNull();

  const c = add(2.5, 3.5);
  await ready(c, 2);
  expect(conflict(c)).toBeNull();
  await discardClipEdit(target, a, 10);
  expect(conflict(c)).toEqual({ covers: [], removed: [a] });
});

it("recovers and fits a completed range-edit job when reload lost unsaved run metadata (F18)", async () => {
  const id = add(2, 4);
  const preDispatchBoard = structuredClone(
    useStoryboardStore.getState().getBoard(BOARD)!
  );

  await run(id);
  const { request_id } = sent()[0];
  const persisted = useClipEditJobStore.getState().jobs;

  // Simulate reloading before board autosave persisted the run: the edit on
  // disk is still open with no run metadata, while ClipEditJobStore kept the job.
  __resetClipEditJobsForTests();
  handlers.clear();
  useClipEditJobStore.setState({ jobs: persisted });
  useStoryboardStore.setState({
    boards: { [BOARD]: preDispatchBoard },
    history: {}
  });
  mockLookup.mockResolvedValue(
    new Map([[request_id, { status: "completed", assetIds: ["raw-unsaved"] }]])
  );

  await reattachClipEditJobs(BOARD);

  expect(mockFit).toHaveBeenCalledWith({
    storyboardId: BOARD,
    assetId: "raw-unsaved",
    sliceSeconds: 2,
    offsetSeconds: 0,
    durationSeconds: 2
  });
  expect(edit(id)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-unsaved"
  });
  expect(useClipEditJobStore.getState().jobs).toEqual({});
});

it("flushes storyboard save before dispatching paid generation and aborts on save failure (F18)", async () => {
  const order: string[] = [];
  let sawRunWithSourceDuringSave = false;
  const flushSuccess = jest.fn(async () => {
    order.push("save");
    sawRunWithSourceDuringSave = Boolean(
      shot().clip_edits?.[0]?.run?.source_asset_id
    );
    return { ok: true as const, updatedAt: "rev-saved" };
  });
  send.mockImplementation(async (message: { command?: string }) => {
    if (message.command === "generate_media") {
      order.push("send");
    }
  });
  registerStoryboardSaver(BOARD, flushSuccess);
  try {
    const id = add(2, 4);
    await run(id);
    expect(flushSuccess).toHaveBeenCalledTimes(1);
    expect(sawRunWithSourceDuringSave).toBe(true);
    expect(order).toEqual(["save", "send"]);

    const failingFlush = jest.fn(async () => ({
      ok: false as const,
      error: "Save failed"
    }));
    registerStoryboardSaver(BOARD, failingFlush);
    const second = add(5, 7);
    await expect(run(second)).rejects.toThrow(/Save failed/);
    expect(sent()).toHaveLength(1);
    expect(edit(second)).toMatchObject({
      status: "failed",
      failure_reason: "Save failed"
    });
  } finally {
    registerStoryboardSaver(BOARD, null);
  }
});

it("retains a completed paid job when fitClipEditRun cannot record or prove intentional discard (F18)", async () => {
  const id = add(2, 4);
  const requestId = "legacy-unsaved-req";
  useClipEditJobStore.setState({
    jobs: {
      [requestId]: {
        requestId,
        boardId: BOARD,
        shotId: SHOT,
        editId: id,
        step: "video"
      }
    }
  });

  await settleClipEditJob(requestId, {
    assetIds: ["raw-paid"],
    errorMessage: ""
  });

  expect(useClipEditJobStore.getState().jobs[requestId]).toBeDefined();
});

it("recovers an unsaved edit and run on reload, while honoring intentional discards of saved edits (F18)", async () => {
  // 1. No saver registered (boardSaved = false): even if reload loses the new
  // edit itself before autosave, ClipEditJobStore restores it and lands the fit.
  const preEditBoard = structuredClone(
    useStoryboardStore.getState().getBoard(BOARD)!
  );
  const unsavedId = add(2, 4);
  await run(unsavedId);
  const unsavedReqId = sent()[0].request_id;
  const persistedUnsaved = useClipEditJobStore.getState().jobs;

  __resetClipEditJobsForTests();
  handlers.clear();
  useClipEditJobStore.setState({ jobs: persistedUnsaved });
  useStoryboardStore.setState({
    boards: { [BOARD]: preEditBoard },
    history: {}
  });
  mockLookup.mockResolvedValue(
    new Map([
      [unsavedReqId, { status: "completed", assetIds: ["raw-from-unsaved-edit"] }]
    ])
  );

  await reattachClipEditJobs(BOARD);

  expect(edit(unsavedId)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-from-unsaved-edit"
  });
  expect(useClipEditJobStore.getState().jobs).toEqual({});

  // 2. Saver confirmed persisting the board (boardSaved = true): if the edit is
  // absent on reload it was intentionally discarded elsewhere, so drop the job.
  const flushSaved = jest.fn(async () => ({
    ok: true as const,
    updatedAt: "rev-saved-2"
  }));
  registerStoryboardSaver(BOARD, flushSaved);
  try {
    const savedId = add(5, 7);
    await run(savedId);
    const savedReqId = sent()[1].request_id;
    const persistedSaved = useClipEditJobStore.getState().jobs;

    __resetClipEditJobsForTests();
    handlers.clear();
    useClipEditJobStore.setState({ jobs: persistedSaved });
    useStoryboardStore.getState().setShotClipEdits(BOARD, SHOT, () => []);
    mockLookup.mockResolvedValue(
      new Map([[savedReqId, { status: "completed", assetIds: ["raw-discarded"] }]])
    );

    await reattachClipEditJobs(BOARD);

    expect(shot().clip_edits).toEqual([]);
    expect(useClipEditJobStore.getState().jobs).toEqual({});
  } finally {
    registerStoryboardSaver(BOARD, null);
  }
});

it("keeps clip selection and edit kept status atomic across undo/redo while preserving paid candidates (F19)", async () => {
  const first = add(2, 4);
  await ready(first, 0);
  await keepClipEdit(target, first, 10);

  // A second paid repair arrives while the first is kept.
  const second = add(6, 8);
  await ready(second, 1);

  expect(shot().clip?.asset_id).toBe("composed-1");
  expect(edit(first).status).toBe("kept");

  useStoryboardStore.getState().undo(BOARD);

  expect(shot().clip?.asset_id).toBe("base");
  expect(edit(first)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-0"
  });
  expect(edit(second)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-1"
  });
  expect(shot().clip_versions?.map((v) => v.asset_id)).toEqual([
    "base",
    "composed-1"
  ]);
  expect(clipHoldsKeptEdits(shot().clip, shot().clip_edits ?? [])).toBe(true);

  useStoryboardStore.getState().redo(BOARD);

  expect(shot().clip?.asset_id).toBe("composed-1");
  expect(edit(first).status).toBe("kept");
  expect(edit(second)).toMatchObject({
    status: "ready",
    result_asset_id: "fitted-raw-1"
  });
  expect(clipHoldsKeptEdits(shot().clip, shot().clip_edits ?? [])).toBe(true);
});

it("keeps discard of a kept repair atomic across undo and redo (F19)", async () => {
  const first = add(2, 4);
  await ready(first, 0);
  await keepClipEdit(target, first, 10);
  await discardClipEdit(target, first, 10);

  expect(shot().clip?.asset_id).toBe("base");
  expect(shot().clip_edits).toEqual([]);

  useStoryboardStore.getState().undo(BOARD);

  expect(shot().clip?.asset_id).toBe("composed-1");
  expect(edit(first)).toMatchObject({
    status: "kept",
    result_asset_id: "fitted-raw-0"
  });
  expect(clipHoldsKeptEdits(shot().clip, shot().clip_edits ?? [])).toBe(true);

  useStoryboardStore.getState().redo(BOARD);

  expect(shot().clip?.asset_id).toBe("base");
  expect(shot().clip_edits).toEqual([]);
  expect(clipHoldsKeptEdits(shot().clip, shot().clip_edits ?? [])).toBe(true);
});

it("invalidates redo of a composed clip when its undone edit range is mutated (F19)", async () => {
  // 1. Keep a ready edit creating composed video C.
  const id = add(1, 3);
  await ready(id, 0);
  await keepClipEdit(target, id, 10);
  expect(shot().clip?.asset_id).toBe("composed-1");
  expect(edit(id)).toMatchObject({
    start_seconds: 1,
    end_seconds: 3,
    status: "kept",
    result_asset_id: "fitted-raw-0"
  });

  // 2. Undo the keep.
  useStoryboardStore.getState().undo(BOARD);
  expect(shot().clip?.asset_id).toBe("base");
  expect(edit(id).status).toBe("ready");
  expect(canRedo(useStoryboardStore.getState().history, BOARD)).toBe(true);

  // 3. Mutate the edit's range (clearing its result).
  changeClipEdit(target, id, { end_seconds: 5 });
  expect(edit(id)).toMatchObject({
    start_seconds: 1,
    end_seconds: 5,
    status: "open",
    result_asset_id: null
  });
  expect(canRedo(useStoryboardStore.getState().history, BOARD)).toBe(false);

  // 4. Redo must not restore composed clip C with a mismatched/unrendered kept edit.
  useStoryboardStore.getState().redo(BOARD);
  expect(shot().clip?.asset_id).toBe("base");
  expect(edit(id)).toMatchObject({
    start_seconds: 1,
    end_seconds: 5,
    status: "open",
    result_asset_id: null
  });
  expect(clipHoldsKeptEdits(shot().clip, shot().clip_edits ?? [])).toBe(true);
});

it("invalidates redo when an undone edit's marks or comment change, while unrelated edits keep redo intact (F19)", async () => {
  const first = add(1, 3);
  await ready(first, 0);
  await keepClipEdit(target, first, 10);

  useStoryboardStore.getState().undo(BOARD);
  expect(canRedo(useStoryboardStore.getState().history, BOARD)).toBe(true);

  // Adding an unrelated edit does not invalidate redo.
  const unrelated = add(6, 8);
  expect(canRedo(useStoryboardStore.getState().history, BOARD)).toBe(true);

  // Changing marks on the kept edit invalidates the redo checkpoint holding it.
  changeClipEdit(target, first, {
    marks: [{ kind: "note", x: 0.4, y: 0.4, text: "different mark" }]
  });
  expect(canRedo(useStoryboardStore.getState().history, BOARD)).toBe(false);

  useStoryboardStore.getState().redo(BOARD);
  expect(shot().clip?.asset_id).toBe("base");
  expect(edit(first).status).toBe("ready");
  expect(edit(unrelated).status).toBe("open");
});

it("aborts frame proposal without dispatching paid work when the edit is discarded or mutated during save flush (F30)", async () => {
  let resolveFlush: (value: { ok: true; updatedAt: string }) => void = () => {};
  const deferredFlush = jest.fn(
    () =>
      new Promise<{ ok: true; updatedAt: string }>((resolve) => {
        resolveFlush = resolve;
      })
  );
  registerStoryboardSaver(BOARD, deferredFlush);
  try {
    // (a) Edit discarded while flushStoryboardSave is in flight.
    const discardedId = add(2, 4, "remove cup");
    const discardPending = proposeClipEditFrame(target, discardedId, {
      cleanFrameAssetId: "clean-1",
      model: { id: "image-edit", provider: "fake" }
    });
    await discardClipEdit(target, discardedId, 10);
    resolveFlush({ ok: true, updatedAt: "rev-1" });
    await discardPending;

    expect(sent()).toHaveLength(0);
    expect(useClipEditJobStore.getState().jobs).toEqual({});

    // (b) Edit mutated (comment/marks changed) while flushStoryboardSave is in flight.
    const mutatedId = add(2, 4, "remove cup");
    const mutatePending = proposeClipEditFrame(target, mutatedId, {
      cleanFrameAssetId: "clean-2",
      model: { id: "image-edit", provider: "fake" }
    });
    changeClipEdit(target, mutatedId, {
      comment: "remove bottle instead",
      marks: [{ kind: "note", x: 0.5, y: 0.5, text: "bottle" }]
    });
    resolveFlush({ ok: true, updatedAt: "rev-2" });
    await mutatePending;

    expect(sent()).toHaveLength(0);
    expect(useClipEditJobStore.getState().jobs).toEqual({});

    // (c) Edit instruction changed while flushStoryboardSave is in flight.
    const instructionId = add(2, 4, "remove cup");
    const instructionPending = proposeClipEditFrame(target, instructionId, {
      cleanFrameAssetId: "clean-3",
      model: { id: "image-edit", provider: "fake" }
    });
    useStoryboardStore
      .getState()
      .setShotClipEdits(BOARD, SHOT, (edits) =>
        edits.map((e) =>
          e.id === instructionId
            ? { ...e, instruction: "updated instruction" }
            : e
        )
      );
    resolveFlush({ ok: true, updatedAt: "rev-3" });
    await instructionPending;

    expect(sent()).toHaveLength(0);
    expect(useClipEditJobStore.getState().jobs).toEqual({});

    // (d) Frame skipped while flushStoryboardSave is in flight.
    const skippedId = add(2, 4, "remove cup");
    const skipPending = proposeClipEditFrame(target, skippedId, {
      cleanFrameAssetId: "clean-4",
      model: { id: "image-edit", provider: "fake" }
    });
    skipClipEditFrame(target, skippedId);
    resolveFlush({ ok: true, updatedAt: "rev-4" });
    await skipPending;

    expect(sent()).toHaveLength(0);
    expect(useClipEditJobStore.getState().jobs).toEqual({});
  } finally {
    registerStoryboardSaver(BOARD, null);
  }
});

it("blocks frame proposal if production restrictions are added during save flush (F30)", async () => {
  let resolveFlush: (value: { ok: true; updatedAt: string }) => void = () => {};
  const deferredFlush = jest.fn(
    () =>
      new Promise<{ ok: true; updatedAt: string }>((resolve) => {
        resolveFlush = resolve;
      })
  );
  registerStoryboardSaver(BOARD, deferredFlush);
  try {
    const id = add(2, 4, "remove cup");
    const pending = proposeClipEditFrame(target, id, {
      cleanFrameAssetId: "clean-prod",
      model: { id: "image-edit", provider: "fake" }
    });

    // While saving, attach a protected production input without modifying the edit.
    useStoryboardStore.getState().updateShot(BOARD, SHOT, {
      production: {
        schema_version: 1,
        media_strategy: "hybrid",
        speech_mode: "none",
        requested_take_count: 1,
        protected_inputs: [
          {
            id: "logo-1",
            kind: "logo",
            asset_id: "asset-logo-1",
            allowed_transformations: []
          }
        ]
      }
    });

    resolveFlush({ ok: true, updatedAt: "rev-prod" });
    await expect(pending).rejects.toThrow(/protected source fidelity/i);
    expect(sent()).toHaveLength(0);
    expect(useClipEditJobStore.getState().jobs).toEqual({});
  } finally {
    registerStoryboardSaver(BOARD, null);
  }
});
