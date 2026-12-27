import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";
import { errorFormatter, unknownFieldsOf } from "../src/trpc/error-formatter.js";
import { TRPCError } from "@trpc/server";
import type { TimelineDocument } from "@nodetool-ai/models";

// Reference sets live in the database this suite replaces with stubs. Their
// behavior is covered by tests/document-refs.test.ts.
vi.mock("../src/lib/document-refs.js", () => ({
  checkAttach: vi.fn().mockResolvedValue([]),
  findUnreadableFile: vi.fn().mockResolvedValue({ unreadable: null, toAdmit: [] }),
  fileNotReadableMessage: (file: string) => file,
  ensureCurrentSet: vi.fn().mockResolvedValue("current:"),
  publishSave: vi.fn().mockResolvedValue(undefined),
  ensureVersionSets: vi.fn().mockResolvedValue(undefined),
  readableSharedFiles: vi.fn().mockResolvedValue(new Set())
}));

vi.mock("@nodetool-ai/models", async (orig) => {
  const actual = await orig<typeof import("@nodetool-ai/models")>();
  class StubTimelineSequence {
    user_id = "user-1";
    project_id = "p-1";
    id = "seq-1";
    name = "Demo";
    fps = 30;
    width = 1920;
    height = 1080;
    duration_ms = 0;
    updated_at = "2026-01-01T00:00:00Z";
    created_at = "2026-01-01T00:00:00Z";
    document = JSON.stringify({ tracks: [], clips: [], markers: [] });
    constructor(init: Record<string, unknown> = {}) {
      Object.assign(this, init);
    }
    save = vi.fn().mockResolvedValue(undefined);
    delete = vi.fn().mockResolvedValue(undefined);
    toDocument(): TimelineDocument {
      return JSON.parse(this.document) as TimelineDocument;
    }
    toTimelineSequence() {
      return {
        id: this.id,
        projectId: this.project_id,
        name: this.name,
        fps: this.fps,
        width: this.width,
        height: this.height,
        durationMs: this.duration_ms,
        ...this.toDocument(),
        createdAt: this.created_at,
        updatedAt: this.updated_at
      };
    }
    static findById = vi.fn();
    // Plain static methods (not vi.fn so `vi.resetAllMocks()` cannot strip
    // their bodies) delegating to the stubbed `findById`.
    static async getExact(id: string): Promise<StubTimelineSequence | null> {
      return ((await StubTimelineSequence.findById(id)) as StubTimelineSequence | null) ?? null;
    }
    static async getForUser(
      userId: string,
      id: string
    ): Promise<StubTimelineSequence | null> {
      const row = (await StubTimelineSequence.findById(
        id
      )) as StubTimelineSequence | null;
      return row && row.user_id === userId ? row : null;
    }
    static async getMany(
      ids: readonly string[]
    ): Promise<StubTimelineSequence[]> {
      const rows: StubTimelineSequence[] = [];
      for (const id of ids) {
        const row = (await StubTimelineSequence.findById(
          id
        )) as StubTimelineSequence | null;
        if (row) rows.push(row);
      }
      return rows;
    }
    // The create path inserts a new row and never replaces one.
    static async insertNew(data: Record<string, unknown>): Promise<StubTimelineSequence> {
      return new StubTimelineSequence(data);
    }

    // Mirrors the real `deleteOwned`: ownership, the row, and the version
    // cascade in one call, so this double stays honest about what the route
    // now delegates. The route no longer does any of it itself.
    static async deleteOwned(userId: string, id: string): Promise<boolean> {
      const row = (await StubTimelineSequence.findById(
        id
      )) as StubTimelineSequence | null;
      if (!row || row.user_id !== userId) return false;
      await row.delete();
      await StubTimelineSequenceVersion.deleteForTimeline(id);
      return true;
    }
    static listByUser = vi.fn();
    static listByProject = vi.fn();
    static listSummaries = vi.fn();
    // `update` is retained as the spy the assertions inspect; the atomic
    // helpers below route their write through it so existing assertions on
    // `TS.update.mock.calls[...]` keep working. These helpers are plain static
    // methods (not vi.fn) so `vi.resetAllMocks()` doesn't strip their bodies.
    static update = vi.fn();

    static async updateDocumentIfUnchanged(
      id: string,
      _expectedUpdatedAt: string,
      doc: TimelineDocument
    ): Promise<StubTimelineSequence | null> {
      const seq = (await StubTimelineSequence.findById(
        id
      )) as StubTimelineSequence | null;
      if (!seq) return null;
      seq.document = JSON.stringify(doc);
      await StubTimelineSequence.update(id, { document: seq.document });
      return seq;
    }

    static async updateFieldsIfUnchanged(
      id: string,
      _expectedUpdatedAt: string,
      fields: Record<string, unknown>
    ): Promise<StubTimelineSequence | null> {
      const seq = (await StubTimelineSequence.findById(
        id
      )) as StubTimelineSequence | null;
      if (!seq) return null;
      Object.assign(seq, fields);
      await StubTimelineSequence.update(id, fields);
      return seq;
    }

    static async mutateDocument(
      id: string,
      mutator: (
        doc: TimelineDocument,
        seq: StubTimelineSequence
      ) => unknown | Promise<unknown>
    ): Promise<{ sequence: StubTimelineSequence; result: unknown } | null> {
      const seq = (await StubTimelineSequence.findById(
        id
      )) as StubTimelineSequence | null;
      if (!seq) return null;
      const doc = seq.toDocument();
      const result = await mutator(doc, seq);
      seq.document = JSON.stringify(doc);
      await StubTimelineSequence.update(id, { document: seq.document });
      return { sequence: seq, result };
    }
  }
  // Version history is exercised in trpc-timeline-versions.test.ts; here it
  // only needs to stay off the database. Plain statics so `vi.resetAllMocks()`
  // doesn't strip their bodies.
  class StubTimelineSequenceVersion {
    static async snapshot() {
      return null;
    }
    static async pruneAutosaves() {}
    static async deleteForTimeline() {}
  }

  return {
    ...actual,
    Workflow: {
      ...actual.Workflow,
      find: vi.fn()
    },
    TimelineSequence: StubTimelineSequence,
    TimelineSequenceVersion: StubTimelineSequenceVersion,
    createTimeOrderedUuid: () => "version-id"
  };
});

import { TimelineSequence, Workflow } from "@nodetool-ai/models";

const TS = TimelineSequence as unknown as {
  findById: ReturnType<typeof vi.fn>;
  listByUser: ReturnType<typeof vi.fn>;
  listByProject: ReturnType<typeof vi.fn>;
  listSummaries: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};
const WF = Workflow as unknown as {
  find: ReturnType<typeof vi.fn>;
};

const createCaller = createCallerFactory(appRouter);

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    userId: "user-1",
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false,
    ...overrides
  };
}

function makeSeq(over: Partial<Record<string, unknown>> = {}) {
  return new (TimelineSequence as unknown as new (
    init: Record<string, unknown>
  ) => InstanceType<typeof TimelineSequence>)({ ...over });
}

describe("timeline router", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(() => vi.restoreAllMocks());

  describe("list", () => {
    it("returns sequences for the user when no projectId given", async () => {
      TS.listSummaries.mockResolvedValue([
        makeSeq({ id: "a" }),
        makeSeq({ id: "b" })
      ]);
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.list({});
      expect(TS.listSummaries).toHaveBeenCalledWith("user-1", undefined);
      expect(out.map((s) => s.id)).toEqual(["a", "b"]);
    });

    it("scopes project listing by user before applying its limit", async () => {
      TS.listSummaries.mockResolvedValue([
        makeSeq({ id: "a", user_id: "user-1" })
      ]);
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.list({ projectId: "p-1" });
      expect(out.map((s) => s.id)).toEqual(["a"]);
      expect(TS.listSummaries).toHaveBeenCalledWith("user-1", "p-1");
    });

    it("rejects unauthenticated callers", async () => {
      const caller = createCaller(makeCtx({ userId: null }));
      await expect(caller.timeline.list({})).rejects.toThrow();
    });
  });

  describe("get", () => {
    it("returns the sequence when owned", async () => {
      TS.findById.mockResolvedValue(makeSeq({ id: "x" }));
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.get({ id: "x" });
      expect(out.id).toBe("x");
    });

    it("404 on unknown id", async () => {
      TS.findById.mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      await expect(caller.timeline.get({ id: "x" })).rejects.toThrow();
    });

    it("404 when owned by another user", async () => {
      TS.findById.mockResolvedValue(makeSeq({ user_id: "other" }));
      const caller = createCaller(makeCtx());
      await expect(caller.timeline.get({ id: "x" })).rejects.toThrow();
    });
  });

  describe("create", () => {
    it("persists with defaults applied", async () => {
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.create({
        name: "New",
        projectId: "p-1"
      });
      expect(out.name).toBe("New");
      expect(out.fps).toBe(30);
      expect(out.width).toBe(1920);
      expect(out.height).toBe(1080);
    });

    it("honors a client-supplied id", async () => {
      TS.findById.mockResolvedValue(null);
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.create({
        id: "client-minted-id",
        name: "New",
        projectId: "p-1"
      });
      expect(out.id).toBe("client-minted-id");
    });

    it("is idempotent — a repeated create returns the existing sequence", async () => {
      TS.findById.mockResolvedValue(makeSeq({ id: "dupe", name: "Original" }));
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.create({
        id: "dupe",
        name: "Should be ignored",
        projectId: "p-1"
      });
      expect(out.id).toBe("dupe");
      expect(out.name).toBe("Original");
    });

    it("hides another user's sequence behind a 404 rather than overwriting it", async () => {
      TS.findById.mockResolvedValue(
        makeSeq({ id: "theirs", user_id: "other" })
      );
      const caller = createCaller(makeCtx());
      await expect(
        caller.timeline.create({ id: "theirs", name: "Mine", projectId: "p-1" })
      ).rejects.toThrow();
    });
  });

  describe("update", () => {
    it("merges document fields", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      const updated = makeSeq({ name: "Renamed" });
      TS.update.mockResolvedValue(updated);
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.update({
        id: "seq-1",
        name: "Renamed",
        document: { tracks: [], clips: [], markers: [] }
      });
      expect(out.name).toBe("Renamed");
      expect(TS.update).toHaveBeenCalled();
    });

    // A save is strict: a key the schema does not declare refuses the whole
    // save with the paths named, and nothing is written.
    it("refuses a nested clip field the schema does not declare", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      const clip = {
        id: "c1",
        trackId: "t1",
        name: "Clip",
        startMs: 0,
        durationMs: 1000,
        mediaType: "video",
        sourceType: "imported",
        status: "generated",
        locked: false,
        versions: [],
        holographicDepth: 0.5,
        transform: { position: { x: 0, y: 0 }, scale: { x: 1, y: 1 }, rotation: 0, anchor: { x: 0.5, y: 0.5 }, wobble: 2 }
      };
      const error = await caller.timeline
        .update({ id: "seq-1", document: { tracks: [], clips: [clip], markers: [] } } as never)
        .catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(TRPCError);
      const paths = unknownFieldsOf(error as TRPCError);
      expect(paths).toEqual(["document.clips[0].holographicDepth", "document.clips[0].transform.wobble"]);
      const shape = errorFormatter({
        shape: { message: "", code: -32600, data: { code: "BAD_REQUEST", httpStatus: 400 } },
        error: error as TRPCError
      });
      expect(shape.data.apiCode).toBe("UNKNOWN_FIELDS");
      expect(shape.data.httpStatus).toBe(400);
      expect(shape.data.unknownFields).toEqual(paths);
      expect(shape.message).toContain("document.clips[0].transform.wobble");
      expect(TS.update).not.toHaveBeenCalled();
    });

    it("saves a document the schema declares whole", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.update({
        id: "seq-1",
        document: {
          tracks: [],
          clips: [
            {
              id: "c1",
              trackId: "t1",
              name: "Clip",
              startMs: 0,
              durationMs: 1000,
              mediaType: "video",
              sourceType: "imported",
              status: "generated",
              locked: false,
              versions: [],
              aspectRatio: "16:9"
            }
          ],
          markers: []
        }
      } as never);
      expect(out).not.toHaveProperty("stripped");
    });

    // The row's schema version goes in `schemaVersion` beside the document.
    it("refuses the row's schemaVersion inside the document", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      const error = await caller.timeline
        .update({ id: "seq-1", document: { tracks: [], clips: [], markers: [], schemaVersion: 1 } } as never)
        .catch((caught: unknown) => caught);
      expect(unknownFieldsOf(error as TRPCError)).toEqual(["document.schemaVersion"]);
    });

    // What the native editor keys, through the write it saves with.
    it("stores a clip's param curves and its Volume stash", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      const paramCurves = [
        { property: "volumeDb", keyframes: [{ t: 0, value: 0 }, { t: 1, value: -6 }] },
        { property: "effect:e1:radius", keyframes: [{ t: 0, value: 4 }] },
        { property: "future:thing", keyframes: [{ t: 0, value: 1 }] }
      ];
      const bypassedFixedEffects = {
        volume: { volumeDb: -3, curves: [{ property: "volumeDb", keyframes: [{ t: 0, value: -1 }] }] }
      };
      const out = await caller.timeline.update({
        id: "seq-1",
        document: {
          tracks: [],
          clips: [
            {
              id: "c1",
              trackId: "t1",
              name: "Clip",
              startMs: 0,
              durationMs: 1000,
              mediaType: "video",
              sourceType: "imported",
              status: "generated",
              locked: false,
              versions: [],
              paramCurves,
              bypassedFixedEffects
            }
          ],
          markers: []
        }
      } as never);
      expect(out).not.toHaveProperty("stripped");
      const saved = JSON.parse(TS.update.mock.calls[0][1].document as string);
      expect(saved.clips[0].paramCurves).toEqual(paramCurves);
      expect(saved.clips[0].bypassedFixedEffects).toEqual(bypassedFixedEffects);
    });

    it("persists the transcript in the merged document", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      const transcript = [
        { id: "l1", text: "Hello world.", beatStartMs: 0, clipIds: ["vo-1"] }
      ];
      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [], transcript }
      });
      const savedDocument = JSON.parse(
        TS.update.mock.calls[0][1].document as string
      );
      expect(savedDocument.transcript).toEqual(transcript);
    });

    it("preserves an existing transcript when the patch omits it", async () => {
      const transcript = [
        { id: "l1", text: "Kept.", beatStartMs: 0, clipIds: [] }
      ];
      TS.findById.mockResolvedValue(
        makeSeq({
          document: JSON.stringify({
            tracks: [],
            clips: [],
            markers: [],
            transcript
          })
        })
      );
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [] }
      });
      const savedDocument = JSON.parse(
        TS.update.mock.calls[0][1].document as string
      );
      expect(savedDocument.transcript).toEqual(transcript);
    });

    it("preserves media tracks on unrelated patches and accepts an explicit replacement", async () => {
      const seededTrack = {
        id: "subject-1",
        clipId: "source-1",
        sourceAssetId: "asset-1",
        name: "Subject",
        kind: "point" as const,
        sourceStartMs: 0,
        sourceEndMs: 1000,
        samples: [{ sourceMs: 0, x: 0.25, y: 0.5 }],
        status: "ready" as const
      };
      let savedDocumentJson = JSON.stringify({
        tracks: [],
        clips: [],
        markers: [],
        mediaTracks: [seededTrack]
      });
      const sequence = makeSeq({ document: savedDocumentJson });
      TS.findById.mockResolvedValue(sequence);
      TS.update.mockImplementation((_id, fields) => {
        savedDocumentJson = (fields as { document: string }).document;
        sequence.document = savedDocumentJson;
        return Promise.resolve(sequence);
      });
      const caller = createCaller(makeCtx());

      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [], scriptEnabled: true }
      });
      expect(JSON.parse(savedDocumentJson).mediaTracks).toEqual([seededTrack]);

      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [], mediaTracks: [] }
      });
      expect(JSON.parse(savedDocumentJson).mediaTracks).toEqual([]);
    });

    it("saves track folders and keeps the retarget lineage", async () => {
      const folder = { id: "f1", name: "Titles" };
      let savedDocumentJson = JSON.stringify({
        tracks: [],
        clips: [],
        markers: [],
        templateId: "seq-template"
      });
      const sequence = makeSeq({ document: savedDocumentJson });
      TS.findById.mockResolvedValue(sequence);
      TS.update.mockImplementation((_id, fields) => {
        savedDocumentJson = (fields as { document: string }).document;
        sequence.document = savedDocumentJson;
        return Promise.resolve(sequence);
      });
      const caller = createCaller(makeCtx());

      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], trackFolders: [folder], clips: [], markers: [] }
      });
      expect(JSON.parse(savedDocumentJson).trackFolders).toEqual([folder]);
      expect(JSON.parse(savedDocumentJson).templateId).toBe("seq-template");

      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [], scriptEnabled: true }
      });
      expect(JSON.parse(savedDocumentJson).trackFolders).toEqual([folder]);
    });

    it("persists a clip's word-level caption through the round-trip", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      const caption = {
        words: [
          { word: "Hello", startMs: 0, endMs: 400 },
          { word: "world", startMs: 400, endMs: 900 }
        ]
      };
      await caller.timeline.update({
        id: "seq-1",
        document: {
          tracks: [],
          clips: [
            {
              id: "cap-1",
              trackId: "subs",
              name: "Caption",
              startMs: 0,
              durationMs: 900,
              mediaType: "video",
              sourceType: "generated",
              status: "generated",
              locked: false,
              versions: [],
              caption
            }
          ],
          markers: []
        }
      });
      const savedDocument = JSON.parse(
        TS.update.mock.calls[0][1].document as string
      );
      expect(savedDocument.clips[0].caption).toEqual(caption);
    });

    it("persists a clip's linkId through the round-trip", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      await caller.timeline.update({
        id: "seq-1",
        document: {
          tracks: [],
          clips: [
            {
              id: "vid-1",
              trackId: "v1",
              name: "Video",
              startMs: 0,
              durationMs: 1000,
              mediaType: "video",
              sourceType: "imported",
              status: "generated",
              locked: false,
              versions: [],
              linkId: "lnk-x"
            },
            {
              id: "aud-1",
              trackId: "a1",
              name: "Audio",
              startMs: 0,
              durationMs: 1000,
              mediaType: "audio",
              sourceType: "imported",
              status: "generated",
              locked: false,
              versions: [],
              linkId: "lnk-x"
            }
          ],
          markers: []
        }
      });
      const savedDocument = JSON.parse(
        TS.update.mock.calls[0][1].document as string
      );
      expect(savedDocument.clips[0].linkId).toBe("lnk-x");
      expect(savedDocument.clips[1].linkId).toBe("lnk-x");
    });

    it("persists scriptEnabled through update and returns it from get", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      let savedDocumentJson = "";
      TS.update.mockImplementation((_id, fields) => {
        savedDocumentJson = (fields as { document: string }).document;
        return Promise.resolve(makeSeq({ document: savedDocumentJson }));
      });
      const caller = createCaller(makeCtx());
      await caller.timeline.update({
        id: "seq-1",
        document: {
          tracks: [],
          clips: [],
          markers: [],
          scriptEnabled: true
        }
      });
      const savedDocument = JSON.parse(savedDocumentJson);
      expect(savedDocument.scriptEnabled).toBe(true);

      TS.findById.mockResolvedValue(
        makeSeq({ id: "seq-1", document: savedDocumentJson })
      );
      const got = await caller.timeline.get({ id: "seq-1" });
      expect(got.scriptEnabled).toBe(true);
    });

    it("persists and retains drop-frame display through update", async () => {
      let stored = makeSeq();
      TS.findById.mockImplementation(async () => stored);
      TS.update.mockImplementation((_id, fields) => {
        stored = makeSeq({ document: (fields as { document: string }).document });
        return Promise.resolve(stored);
      });
      const caller = createCaller(makeCtx());
      expect((await caller.timeline.get({ id: "seq-1" })).dropFrame).toBeUndefined();
      await caller.timeline.update({ id: "seq-1", document: { tracks: [], clips: [], markers: [], dropFrame: true } });
      expect((await caller.timeline.get({ id: "seq-1" })).dropFrame).toBe(true);
      await caller.timeline.update({ id: "seq-1", document: { tracks: [], clips: [], markers: [] } });
      expect((await caller.timeline.get({ id: "seq-1" })).dropFrame).toBe(true);
      await caller.timeline.update({ id: "seq-1", document: { tracks: [], clips: [], markers: [], dropFrame: false } });
      expect((await caller.timeline.get({ id: "seq-1" })).dropFrame).toBe(false);
    });

    it("persists, retains and explicitly clears the camera through update", async () => {
      const camera2d = { position: { x: 10, y: 20 }, depthPx: 50, focalLengthPx: 1000 };
      let stored = makeSeq();
      TS.findById.mockImplementation(async () => stored);
      TS.update.mockImplementation((_id, fields) => {
        stored = makeSeq({ document: (fields as { document: string }).document });
        return Promise.resolve(stored);
      });
      const caller = createCaller(makeCtx());
      await caller.timeline.update({ id: "seq-1", document: { tracks: [], clips: [], markers: [], camera2d } });
      expect((await caller.timeline.get({ id: "seq-1" })).camera2d).toEqual(camera2d);
      await caller.timeline.update({ id: "seq-1", document: { tracks: [], clips: [], markers: [] } });
      expect((await caller.timeline.get({ id: "seq-1" })).camera2d).toEqual(camera2d);
      await caller.timeline.update({ id: "seq-1", document: { tracks: [], clips: [], markers: [], camera2d: null } });
      expect((await caller.timeline.get({ id: "seq-1" })).camera2d).toBeNull();
    });

    it("preserves materialization ownership on ordinary saves and graphics-only duration", async () => {
      const ownership = [{ boardId: "board-1", elementKeys: ["shot/product"] }];
      const sequence = makeSeq({ document: JSON.stringify({ tracks: [], clips: [], markers: [], storyboardMaterializations: ownership }) });
      TS.findById.mockResolvedValue(sequence);
      const caller = createCaller(makeCtx());
      await caller.timeline.update({ id: "seq-1", durationMs: 3000, document: { tracks: [], clips: [], markers: [] } });
      expect(TS.update.mock.calls[0][1].duration_ms).toBe(3000);
      expect(JSON.parse(TS.update.mock.calls[0][1].document).storyboardMaterializations).toEqual(ownership);
    });

    it("persists tempo through update and returns it from get", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      let savedDocumentJson = "";
      TS.update.mockImplementation((_id, fields) => {
        savedDocumentJson = (fields as { document: string }).document;
        return Promise.resolve(makeSeq({ document: savedDocumentJson }));
      });
      const caller = createCaller(makeCtx());
      const tempo = {
        bpm: 96,
        offsetMs: 250,
        timeSignature: { beatsPerBar: 3, beatUnit: 4 }
      };
      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [], tempo }
      });
      // The editor's autosave PATCHes through this merge; a tempo it drops
      // retimes every midi clip on the next load.
      expect(JSON.parse(savedDocumentJson).tempo).toEqual(tempo);

      TS.findById.mockResolvedValue(
        makeSeq({ id: "seq-1", document: savedDocumentJson })
      );
      const got = await caller.timeline.get({ id: "seq-1" });
      expect(got.tempo).toEqual(tempo);
    });

    it("persists the master channel through update and keeps it when a save omits it", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      let savedDocumentJson = "";
      TS.update.mockImplementation((_id, fields) => {
        savedDocumentJson = (fields as { document: string }).document;
        return Promise.resolve(makeSeq({ document: savedDocumentJson }));
      });
      const caller = createCaller(makeCtx());
      const master = {
        volumeDb: -4.5,
        effects: [{ id: "fx1", type: "gain" as const, enabled: true, gainDb: -2 }]
      };
      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [], master }
      });
      expect(JSON.parse(savedDocumentJson).master).toEqual(master);

      TS.findById.mockResolvedValue(
        makeSeq({ id: "seq-1", document: savedDocumentJson })
      );
      const got = await caller.timeline.get({ id: "seq-1" });
      expect(got.master).toEqual(master);

      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [] }
      });
      expect(JSON.parse(savedDocumentJson).master).toEqual(master);
    });

    it("persists the music marker through update and keeps it when a save omits it", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      let savedDocumentJson = "";
      TS.update.mockImplementation((_id, fields) => {
        savedDocumentJson = (fields as { document: string }).document;
        return Promise.resolve(makeSeq({ document: savedDocumentJson }));
      });
      const caller = createCaller(makeCtx());
      const music = { promptHistory: ["warm rhodes groove"] };
      const tempo = {
        bpm: 120,
        offsetMs: 0,
        timeSignature: { beatsPerBar: 4, beatUnit: 4 },
        key: { tonic: "A" as const, mode: "minor" as const }
      };
      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [], music, tempo }
      });
      expect(JSON.parse(savedDocumentJson).music).toEqual(music);
      expect(JSON.parse(savedDocumentJson).tempo).toEqual(tempo);

      TS.findById.mockResolvedValue(
        makeSeq({ id: "seq-1", document: savedDocumentJson })
      );
      const got = await caller.timeline.get({ id: "seq-1" });
      expect(got.music).toEqual(music);

      // The web editor's save carries no music marker; the project stays one.
      await caller.timeline.update({
        id: "seq-1",
        document: { tracks: [], clips: [], markers: [] }
      });
      expect(JSON.parse(savedDocumentJson).music).toEqual(music);
    });

    it("persists a clip's speaker and paragraphId through the round-trip", async () => {
      TS.findById.mockResolvedValue(makeSeq());
      TS.update.mockResolvedValue(makeSeq());
      const caller = createCaller(makeCtx());
      await caller.timeline.update({
        id: "seq-1",
        document: {
          tracks: [],
          clips: [
            {
              id: "vo-1",
              trackId: "a1",
              name: "VO",
              startMs: 0,
              durationMs: 900,
              mediaType: "audio",
              sourceType: "generated",
              status: "generated",
              locked: false,
              versions: [],
              speaker: "Alice",
              paragraphId: "para-1"
            }
          ],
          markers: []
        }
      });
      const savedDocument = JSON.parse(
        TS.update.mock.calls[0][1].document as string
      );
      expect(savedDocument.clips[0].speaker).toBe("Alice");
      expect(savedDocument.clips[0].paragraphId).toBe("para-1");
    });

    it("rejects stale baseUpdatedAt", async () => {
      TS.findById.mockResolvedValue(
        makeSeq({ updated_at: "2026-01-02T00:00:00Z" })
      );
      const caller = createCaller(makeCtx());
      await expect(
        caller.timeline.update({
          id: "seq-1",
          name: "X",
          baseUpdatedAt: "2026-01-01T00:00:00Z"
        })
      ).rejects.toThrow();
    });

    it("accepts matching baseUpdatedAt", async () => {
      TS.findById.mockResolvedValue(
        makeSeq({ updated_at: "2026-01-02T00:00:00Z" })
      );
      TS.update.mockResolvedValue(makeSeq({ name: "X" }));
      const caller = createCaller(makeCtx());
      const out = await caller.timeline.update({
        id: "seq-1",
        name: "X",
        baseUpdatedAt: "2026-01-02T00:00:00Z"
      });
      expect(out.name).toBe("X");
    });
  });

  describe("delete", () => {
    it("deletes when owned", async () => {
      const seq = makeSeq();
      TS.findById.mockResolvedValue(seq);
      const caller = createCaller(makeCtx());
      await caller.timeline.delete({ id: "seq-1" });
      expect(seq.delete).toHaveBeenCalled();
    });

    it("404 when not owned", async () => {
      TS.findById.mockResolvedValue(makeSeq({ user_id: "other" }));
      const caller = createCaller(makeCtx());
      await expect(caller.timeline.delete({ id: "seq-1" })).rejects.toThrow();
    });
  });
});
