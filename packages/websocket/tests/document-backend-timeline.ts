import { expect, vi } from "vitest";
import type { MemoryHost } from "@nodetool-ai/editor-host-memory";
import type { ServerHost } from "@nodetool-ai/editor-host-server";
import {
  buildTranscriptDoc,
  relabelWord
} from "@nodetool-ai/timeline/transcript";
import { createTimelineInstance } from "@nodetool-ai/timeline-editor/instance";
import type { TimelineLiveDocument } from "@nodetool-ai/timeline-editor/live";
import { readTimeline } from "@nodetool-ai/timeline-editor/readTimeline";
import {
  applyTimelineSequenceToStore,
  attachTimelineLiveSession
} from "@nodetool-ai/timeline-editor/hooks/useLoadTimelineIntoStore";

export const initialTimeline: TimelineLiveDocument = {
  name: "Shared edit",
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 4000,
  tracks: [
    {
      id: "v1",
      name: "V1",
      type: "video",
      index: 0,
      visible: true,
      locked: false
    }
  ],
  clips: [
    {
      id: "title",
      trackId: "v1",
      name: "Opening",
      startMs: 0,
      durationMs: 2000,
      mediaType: "text",
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: []
    },
    {
      id: "interview",
      trackId: "v1",
      name: "Interview",
      startMs: 2000,
      durationMs: 2000,
      mediaType: "video",
      sourceType: "imported",
      status: "generated",
      locked: false,
      versions: [],
      caption: { words: [{ word: "pier", startMs: 50, endMs: 350 }] }
    }
  ],
  markers: []
};

/** Reconcile explicitly because the HTTP fixture has no push transport. */
export async function exerciseTimelineEditor(
  host: ServerHost | MemoryHost,
  id: string
) {
  const first = createTimelineInstance();
  const second = createTimelineInstance();
  const reopened = createTimelineInstance();
  const stops: Array<() => void> = [];
  const open = async ({ doc }: typeof first) => {
    applyTimelineSequenceToStore(doc, await readTimeline(host, id));
    stops.push(attachTimelineLiveSession(doc, id, host));
    return vi.waitFor(() => {
      const session = doc.getState().liveSession;
      if (!session) {
        throw new Error("Missing timeline live session");
      }
      return session;
    });
  };
  try {
    const primary = await open(first);
    const peer = await open(second);
    const revisions = [primary.getConfirmedRevision()];
    second.playback.getState().seek(1200);
    second.ui.getState().setSelection(["title"]);
    first.doc.getState().trimClipEnd("title", -500);
    await primary.flush();
    await peer.reconcile();
    revisions.push(peer.getConfirmedRevision());
    expect(second.doc.getState().clips[0].durationMs).toBe(1500);
    expect(second.playback.getState().currentTimeMs).toBe(1200);
    expect([...second.ui.getState().selectedClipIds]).toEqual(["title"]);

    first.doc.getState().setClipKeyframe("title", "opacity", 500, 0.5);
    await primary.flush();
    await peer.reconcile();
    revisions.push(peer.getConfirmedRevision());
    const keyframes = [{ t: 500 / 1500, value: 0.5 }];
    expect(
      second.doc.getState().clips[0].animations?.[0].custom?.curves[0].keyframes
    ).toEqual(keyframes);
    const state = second.doc.getState();
    state.setTranscriptAndClips({
      clips: relabelWord(state.clips, "interview", 0, "peer")
    });
    await peer.flush();
    await primary.reconcile();
    revisions.push(primary.getConfirmedRevision());
    const token = { text: "peer", startMs: 2050, endMs: 2350 };
    expect(
      buildTranscriptDoc(first.doc.getState().clips).segments[0]?.tokens[0]
    ).toMatchObject(token);

    second.doc.getState().addMarker({ timeMs: 1000, label: "Cut" });
    await peer.flush();
    await primary.reconcile();
    revisions.push(primary.getConfirmedRevision());
    expect(first.doc.getState().markers[0]?.label).toBe("Cut");
    first.doc.getState().undo();
    await primary.flush();
    await peer.reconcile();
    revisions.push(peer.getConfirmedRevision());
    expect(second.doc.getState().markers).toEqual([]);
    first.doc.getState().redo();
    await primary.flush();
    await primary.checkpoint({ saveType: "manual" });
    revisions.push(primary.getConfirmedRevision());
    first.doc.getState().detachLiveSession();
    second.doc.getState().detachLiveSession();
    const session = await open(reopened);
    revisions.push(session.getConfirmedRevision());
    const { clips, markers } = reopened.doc.getState();
    expect(clips[0].durationMs).toBe(1500);
    expect(clips[0].animations?.[0].custom?.curves[0].keyframes).toEqual(
      keyframes
    );
    expect(buildTranscriptDoc(clips).segments[0]?.tokens[0]).toMatchObject(
      token
    );
    expect(markers[0]).toMatchObject({ timeMs: 1000, label: "Cut" });
    expect(revisions).toEqual([1, 2, 3, 4, 5, 6, 7, 7]);
    return {
      revisions,
      durationMs: clips[0].durationMs,
      label: markers[0].label
    };
  } finally {
    for (const stop of stops) {
      stop();
    }
    for (const view of [first, second, reopened]) {
      view.doc.getState().detachLiveSession();
      view.recorder.dispose();
    }
  }
}
