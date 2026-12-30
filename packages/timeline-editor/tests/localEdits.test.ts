import { describe, expect, it, vi } from "vitest";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { makeClip, makeSequence, makeTrack } from "@nodetool-ai/timeline";
import { createTimelineInstance } from "../src/stores/TimelineInstance.js";
import { attachTimelineLiveSession } from "../src/hooks/useLoadTimelineIntoStore.js";

async function openTimeline(options: { missedRemoteEdit?: boolean } = {}) {
  const sequence = makeSequence({
    durationMs: 2000,
    tracks: [makeTrack({ id: "v1", type: "video" })],
    clips: [makeClip({ id: "a", trackId: "v1", startMs: 0, durationMs: 2000 })],
    dropFrame: true
  });
  const host = createMemoryHost({
    documents: [{ id: sequence.id, kind: "timeline", document: sequence }]
  });
  if (options.missedRemoteEdit) {
    vi.spyOn(host.documents, "subscribe").mockReturnValueOnce(() => {});
  }
  const { doc, recorder } = createTimelineInstance();
  doc.getState().loadSequence(sequence);
  const stop = attachTimelineLiveSession(doc, sequence.id, host);
  const live = await vi.waitFor(() => {
    const active = doc.getState().liveSession;
    if (!active) {
      throw new Error("Timeline has not attached");
    }
    return active;
  });
  const ref = { kind: "timeline" as const, id: sequence.id, userId: host.userId };
  if (options.missedRemoteEdit) {
    await host.documents.applyOp({
      ...ref,
      expectedRevision: 0,
      mutationId: "f".repeat(32),
      op: { op: "patchClip", clipId: "a", patch: { name: "Remote" } }
    });
    expect(live.getConfirmedRevision()).toBe(0);
  }
  return {
    doc,
    live,
    host,
    ref,
    dispose() {
      stop();
      doc.getState().detachLiveSession();
      recorder.dispose();
      host.dispose();
    }
  };
}

describe("Timeline local edits with live history", () => {
  it("refuses to replay a structural replacement over a newer remote edit", async () => {
    const { host, ref, doc, live, dispose } = await openTimeline({ missedRemoteEdit: true });
    try {
      doc.getState().addTrackFolder("Footage");
      await live.flush();
      expect(doc.getState().clips[0].name).toBe("Remote");
      expect(doc.getState().trackFolders).toHaveLength(0);
      expect(live.getConfirmedRevision()).toBe(1);
      expect(await host.documents.getSnapshot(ref)).toMatchObject({
        revision: 1, document: { clips: [{ name: "Remote" }] }
      });
      expect(host.notifications).toContainEqual(
        expect.objectContaining({ severity: "warning" })
      );
    } finally {
      dispose();
    }
  });

  it("replays a disjoint field patch over a newer remote edit", async () => {
    const { host, ref, doc, live, dispose } = await openTimeline({ missedRemoteEdit: true });
    try {
      doc.getState().setClipKeyframe("a", "opacity", 500, 0.5);
      await live.flush();
      expect(await host.documents.getSnapshot(ref)).toMatchObject({
        revision: 2,
        document: { clips: [{ name: "Remote", animations: expect.any(Array) }] }
      });
      expect(host.notifications).toHaveLength(0);
    } finally {
      dispose();
    }
  });

  it("keeps a structural change following an unacknowledged local edit", async () => {
    const { doc, live, dispose } = await openTimeline();
    try {
      doc.getState().setClipKeyframe("a", "opacity", 500, 0.5);
      doc.getState().addTrackFolder("Footage");
      await live.flush();
      expect(live.getConfirmedRevision()).toBe(2);
      expect(live.getConfirmedDoc()).toMatchObject({
        clips: [{ animations: expect.any(Array) }],
        trackFolders: [{ name: "Footage" }]
      });
    } finally {
      dispose();
    }
  });

  it("can close a read-only sequence without attempting an edit", () => {
    const reject = vi.fn();
    const { doc, recorder } = createTimelineInstance({
      readOnly: true,
      onReadOnlyAttempt: reject
    });
    try {
      doc.getState().loadSequence(makeSequence({ name: "Read-only" }));
      doc.getState().reset();
      expect(doc.getState().sequenceId).toBeNull();
      expect(doc.temporal.getState().pastStates).toHaveLength(0);
      expect(reject).not.toHaveBeenCalled();
    } finally {
      recorder.dispose();
    }
  });

  it("persists local transforms and direct store edits once, then undoes them", async () => {
    const { doc, live, dispose } = await openTimeline();
    try {
      const apply = vi.spyOn(live, "applyOp");
      doc.getState().setClipKeyframe("a", "opacity", 500, 0.5);
      await live.flush();
      expect(apply).toHaveBeenCalledTimes(1);
      expect(apply.mock.calls[0][0]).toMatchObject({
        op: "patchClip",
        clipId: "a",
        patch: { animations: expect.any(Array) }
      });
      expect(live.getConfirmedRevision()).toBe(1);
      doc.setState({ scriptEnabled: !doc.getState().scriptEnabled });
      await live.flush();
      expect(live.getConfirmedDoc()?.scriptEnabled).toBe(
        doc.getState().scriptEnabled
      );
      doc.getState().undo();
      await live.flush();
      doc.getState().undo();
      await live.flush();
      expect(live.getConfirmedRevision()).toBe(4);
      expect(doc.getState().clips[0].animations).toBeUndefined();
    } finally {
      dispose();
    }
  });

  it("preserves host metadata on structural changes and never writes drag previews", async () => {
    const { doc, live, dispose } = await openTimeline();
    try {
      const selection = new Set(["a"]);
      doc.getState().updateClipDragPreview("a", selection, 250);
      expect(doc.getState().clips[0].startMs).toBe(250);
      doc.getState().cancelClipDragPreview();
      doc.setState({ linkedSelection: false });
      doc
        .getState()
        .setTranscriptAndClips({ clips: [...doc.getState().clips] });
      await live.flush();
      expect(live.getConfirmedRevision()).toBe(0);
      doc.getState().addTrackFolder("Footage");
      await live.flush();
      expect(live.getConfirmedDoc()).toMatchObject({
        dropFrame: true,
        trackFolders: [{ name: "Footage" }]
      });
      doc.getState().updateClipDragPreview("a", selection, 300);
      doc
        .getState()
        .commitClipDragPreview("a", selection, 300, undefined, "overlap");
      await live.flush();
      expect(live.getConfirmedRevision()).toBe(2);
      expect(live.getConfirmedDoc()?.clips[0].startMs).toBe(300);
      doc.getState().undo();
      await live.flush();
      expect(doc.getState().clips[0].startMs).toBe(0);
    } finally {
      dispose();
    }
  });
});
