/**
 * `timeline.applyTools` — tRPC. The native editor sends its live document and
 * shared tool calls, and gets the edited document back unsaved. Real SQLite.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { TimelineSequence, initTestDb, type TimelineDocument } from "@nodetool-ai/models";
import {
  projectWithFolder,
  useProjectFolders,
  type ProjectFolderFixture
} from "./project-folder-fixture.js";
import { appRouter } from "../src/trpc/router.js";
import { createCallerFactory } from "../src/trpc/index.js";
import type { Context } from "../src/trpc/context.js";

const createCaller = createCallerFactory(appRouter);
const USER_ID = "apply-tools-user";

function makeCtx(overrides: Partial<Context> = {}): Context {
  return {
    userId: USER_ID,
    registry: {} as never,
    apiOptions: { metadataRoots: [], registry: {} as never } as never,
    pythonBridge: {} as never,
    getPythonBridgeReady: () => false,
    ...overrides
  };
}

async function timeline(): Promise<TimelineSequence> {
  const { project } = await projectWithFolder(USER_ID, "Tools");
  const seq = new TimelineSequence({ user_id: USER_ID, project_id: project.id, name: "x" });
  await seq.save();
  return seq;
}

/** Two clips on one video track with a 1 s gap between them. */
function heldDocument(): TimelineDocument {
  const clip = (id: string, startMs: number) => ({
    id,
    trackId: "v1",
    name: id,
    mediaType: "video" as const,
    sourceType: "imported" as const,
    status: "generated" as const,
    startMs,
    durationMs: 1000,
    inPointMs: 0,
    outPointMs: 1000,
    locked: false,
    versions: []
  });
  return {
    tracks: [{ id: "v1", name: "Video 1", type: "video", index: 0, visible: true, locked: false }],
    clips: [clip("a", 0), clip("b", 2000)],
    markers: []
  } as unknown as TimelineDocument;
}

let folders: ProjectFolderFixture;

beforeEach(async () => {
  initTestDb();
  folders = await useProjectFolders([USER_ID, "someone-else"]);
});

afterEach(async () => {
  await folders.cleanup();
});

describe("timeline.applyTools", () => {
  it("runs shared tools on the sent document and saves nothing", async () => {
    const seq = await timeline();
    const before = seq.updated_at;
    const caller = createCaller(makeCtx());
    const out = await caller.timeline.applyTools({
      id: seq.id,
      document: heldDocument(),
      ops: [
        { op: "close_gap", track: "v1", atMs: 1500 },
        { op: "add_track", type: "audio", name: "Music" }
      ]
    });
    expect(out.records.map((r) => r.ok)).toEqual([true, true]);
    const clips = out.document.clips as Array<{ id: string; startMs: number }>;
    expect(clips.find((c) => c.id === "b")?.startMs).toBe(1000);
    const tracks = out.document.tracks as Array<{ name: string; type: string }>;
    expect(tracks.map((t) => [t.name, t.type])).toContainEqual(["Music", "audio"]);
    const stored = await TimelineSequence.findById(seq.id);
    expect(stored?.updated_at).toBe(before);
    expect(stored?.toDocument().clips ?? []).toEqual([]);
  });

  it("reports a failing tool and returns the document it got", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx());
    const document = heldDocument();
    const out = await caller.timeline.applyTools({
      id: seq.id,
      document,
      ops: [{ op: "close_gap", track: "nope", atMs: 1500 }]
    });
    expect(out.records[0]?.ok).toBe(false);
    expect(out.records[0]?.error).toBeTruthy();
    expect(out.document.clips).toEqual(document.clips);
  });

  it("refuses a timeline the caller cannot edit", async () => {
    const seq = await timeline();
    const caller = createCaller(makeCtx({ userId: "someone-else" }));
    await expect(
      caller.timeline.applyTools({ id: seq.id, document: heldDocument(), ops: [{ op: "add_track", type: "audio" }] })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
