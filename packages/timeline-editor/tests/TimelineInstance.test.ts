import { describe, expect, it, vi } from "vitest";
import type { TimelineSequence } from "@nodetool-ai/timeline";
import { createMemoryHost } from "@nodetool-ai/editor-host-memory";
import { createTimelineInstance } from "../src/stores/TimelineInstance.js";
import { readTimeline } from "../src/readTimeline.js";
import { timelineStateToLiveDocument } from "../src/stores/timelineLiveSession.js";
import { timelineMergeDocumentOf } from "../src/hooks/timelineExternalMerge.js";
import {
  applyTimelineSequenceToStore, attachTimelineLiveSession
} from "../src/hooks/useLoadTimelineIntoStore.js";

const sequence: TimelineSequence = {
  id: "guard",
  projectId: "guard",
  name: "Guard",
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 4000,
  tracks: [{ id: "v1", name: "V1", type: "video", index: 0, visible: true, locked: false }],
  clips: [
    {
      id: "c1",
      trackId: "v1",
      name: "Title",
      startMs: 0,
      durationMs: 2000,
      mediaType: "text",
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: []
    }
  ],
  markers: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z"
};


describe("timeline views", () => {
  it("resets the export project and keeps it out of persisted edits, merges and undo", () => {
    const instance = createTimelineInstance();
    try {
      const { doc } = instance;
      applyTimelineSequenceToStore(doc, { ...sequence, projectId: "asset-project" });
      doc.getState().trimClipEnd("c1", -300);
      const state = doc.getState();
      expect(state.sequenceProjectId).toBe("asset-project");
      expect(state.syncedDocument).not.toHaveProperty("sequenceProjectId");
      expect(timelineStateToLiveDocument(state)).not.toHaveProperty("sequenceProjectId");
      expect(timelineMergeDocumentOf(state)).not.toHaveProperty("sequenceProjectId");
      expect(doc.temporal.getState().pastStates.at(-1)).not.toHaveProperty("sequenceProjectId");
      state.reset();
      expect(doc.getState().sequenceProjectId).toBeNull();
    } finally {
      instance.recorder.dispose();
    }
  });

  it("blocks programmatic and gesture writes before subscribers and undo can see them", () => {
    const blocked = vi.fn();
    const instance = createTimelineInstance({ readOnly: true, onReadOnlyAttempt: blocked });
    const { doc, ui, playback } = instance;
    doc.getState().loadSequence(sequence);
    const change = vi.fn();
    const unsubscribe = doc.subscribe(change);
    const before = doc.getState().clips;
    doc.setState({ clips: [] });
    doc.getState().trimClipEnd("c1", -250);
    doc.getState().addTrack("audio");
    doc.getState().patchClip("c1", { name: "Cannot write" });
    expect(blocked).toHaveBeenCalledTimes(4);
    expect(doc.getState().clips).toBe(before);
    expect(doc.getState().tracks).toHaveLength(1);
    expect(change).not.toHaveBeenCalled();
    expect(doc.temporal.getState().pastStates).toHaveLength(0);
    ui.getState().setSelection(["c1"]);
    ui.getState().setZoom(5);
    playback.getState().seek(1500);
    expect([...ui.getState().selectedClipIds]).toEqual(["c1"]);
    expect(playback.getState().currentTimeMs).toBe(1500);
    expect(blocked).toHaveBeenCalledTimes(4);
    unsubscribe();
    instance.recorder.dispose();
  });

  it("refuses host actions and model preferences before the operation starts", async () => {
    const rememberModel = vi.fn();
    const flush = vi.fn(() => null);
    const instance = createTimelineInstance({ readOnly: true, flush, rememberModel });
    const { doc } = instance;
    doc.getState().loadSequence(sequence);
    doc.getState().patchClipBinding("c1", { bindingKind: "text-to-image", provider: "local", model: "test" });
    doc.getState().addDirectGenClip({ trackId: "v1", prompt: "Clouds", startMs: 1800, provider: "local", model: "test", bindingKind: "text-to-image" });
    await expect(doc.getState().bakeAudioAnimation({
      audio_clip_id: "a1", target_clip_id: "c1", property: "scale",
      mode: "envelope", output_range: [0, 1]
    })).rejects.toThrow();
    expect(flush).not.toHaveBeenCalled();
    expect(rememberModel).not.toHaveBeenCalled();
    instance.recorder.dispose();
  });

  it("keeps detached history, selections, zoom and playback independent", () => {
    const a = createTimelineInstance();
    const b = createTimelineInstance();
    for (const { doc } of [a, b]) {
      applyTimelineSequenceToStore(doc, sequence);
    }
    a.ui.getState().setSelection(["c1"]);
    a.ui.getState().setZoom(3);
    b.playback.getState().seek(500);
    a.doc.getState().trimClipEnd("c1", -500);
    expect(a.doc.getState().clips[0].durationMs).toBe(1500);
    expect(b.doc.getState().clips[0].durationMs).toBe(2000);
    a.doc.getState().undo();
    expect(a.doc.getState().clips[0].durationMs).toBe(2000);
    expect(b.ui.getState().selectedClipIds.size).toBe(0);
    expect(b.ui.getState().msPerPx).not.toBe(a.ui.getState().msPerPx);
    expect(a.playback.getState().currentTimeMs).toBe(0);
    expect(b.playback.getState().currentTimeMs).toBe(500);
    a.recorder.dispose();
    b.recorder.dispose();
  });

  it("applies edits to the other view without changing its playhead and checkpoints a real session", async () => {
    const host = createMemoryHost({ documents: [{ id: sequence.id, kind: "timeline", document: sequence }] });
    const a = createTimelineInstance();
    const b = createTimelineInstance();
    const views = [a, b];
    const stops = [];
    try {
      for (const { doc } of views) {
        applyTimelineSequenceToStore(doc, await readTimeline(host, sequence.id));
        stops.push(attachTimelineLiveSession(doc, sequence.id, host));
      }
      await vi.waitFor(() => {
        for (const { doc } of views) { expect(doc.getState().liveSession).toBeTruthy(); }
      });
      const { playback } = b;
      playback.getState().seek(1500);
      b.ui.getState().setSelection(["c1"]);
      const live = a.doc.getState().liveSession!;
      a.doc.getState().trimClipEnd("c1", -500);
      await live.flush();
      expect(live.getConfirmedRevision()).toBe(1);
      await vi.waitFor(() => expect(b.doc.getState().clips[0].durationMs).toBe(1500));
      expect(playback.getState().currentTimeMs).toBe(1500);
      expect([...b.ui.getState().selectedClipIds]).toEqual(["c1"]);
      a.doc.getState().undo();
      await live.flush();
      await vi.waitFor(() => expect(b.doc.getState().clips[0].durationMs).toBe(2000));
      a.doc.getState().redo();
      await live.flush();
      await live.checkpoint({ saveType: "manual" });
      expect((await readTimeline(host, sequence.id)).clips[0].durationMs).toBe(1500);
    } finally {
      for (const stop of stops) { stop(); }
      for (const view of views) {
        view.doc.getState().detachLiveSession();
        view.recorder.dispose();
      }
      host.dispose();
    }
  });
});
