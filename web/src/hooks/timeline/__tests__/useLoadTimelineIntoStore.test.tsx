import { webDocumentFeed } from "../../../editor_host/documentFeed";
import { describe, expect, it, beforeEach, jest } from "@jest/globals";
import { waitFor } from "@testing-library/react";
import React, { type ReactNode } from "react";
import { EditorHostProvider } from "@nodetool-ai/editor-kit/host";
import { webDocuments } from "../../../editor_host/liveDocuments";
import { getWebEditorHost } from "../../../editor_host/webEditorHost";
import { renderHook, TimelineTestProvider } from "../../../test-utils/renderTimeline";

import { useTimelineStore } from "../../../editor_host/timeline/TimelineStore";
import { trpcClient } from "../../../trpc/client";
import { useLoadTimelineIntoStore } from "@nodetool-ai/timeline-editor/hooks/useLoadTimelineIntoStore";

import type { TimelineSequence } from "@nodetool-ai/timeline";

const makeSeq = (overrides: Partial<TimelineSequence> = {}): TimelineSequence => ({
  id: "seq-1",
  projectId: "proj-1",
  name: "Test Sequence",
  fps: 30,
  width: 1920,
  height: 1080,
  durationMs: 5000,
  tracks: [],
  clips: [],
  markers: [],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  ...overrides
});

describe("useLoadTimelineIntoStore", () => {
  beforeEach(() => {
    useTimelineStore.getState().reset();
  });

  it("does nothing while sequence is undefined", () => {
    renderHook(() => useLoadTimelineIntoStore(undefined));
    expect(useTimelineStore.getState().sequenceId).toBeNull();
  });

  it("loads sequence into the store when it arrives", () => {
    const seq = makeSeq();
    renderHook(() => useLoadTimelineIntoStore(seq));
    const state = useTimelineStore.getState();
    expect(state.sequenceId).toBe("seq-1");
    expect(state.fps).toBe(30);
    expect(state.width).toBe(1920);
    expect(state.height).toBe(1080);
    expect(state.durationMs).toBe(5000);
  });

  it("does NOT reload on a same-id refetch (preserves local edits)", () => {
    const seq = makeSeq();
    const { rerender } = renderHook(
      ({ s }: { s: TimelineSequence | undefined }) =>
        useLoadTimelineIntoStore(s),
      { initialProps: { s: seq as TimelineSequence | undefined } }
    );
    expect(useTimelineStore.getState().sequenceId).toBe("seq-1");

    // Local edit after load.
    useTimelineStore.getState().addTrack("video");
    expect(useTimelineStore.getState().tracks).toHaveLength(1);

    // Background refetch: a fresh object for the same sequence id.
    rerender({ s: makeSeq() });

    // The local edit survives — the store was not reloaded.
    expect(useTimelineStore.getState().tracks).toHaveLength(1);
  });

  it("reloads when the sequence id changes", () => {
    const a = makeSeq({ id: "a", durationMs: 1000 });
    const b = makeSeq({ id: "b", durationMs: 2000 });
    const { rerender } = renderHook(
      ({ seq }: { seq: TimelineSequence | undefined }) =>
        useLoadTimelineIntoStore(seq),
      { initialProps: { seq: a as TimelineSequence | undefined } }
    );
    expect(useTimelineStore.getState().sequenceId).toBe("a");
    rerender({ seq: b });
    expect(useTimelineStore.getState().sequenceId).toBe("b");
    expect(useTimelineStore.getState().durationMs).toBe(2000);
  });

  it("resets the store on unmount", () => {
    const seq = makeSeq();
    const { unmount } = renderHook(() => useLoadTimelineIntoStore(seq));
    expect(useTimelineStore.getState().sequenceId).toBe("seq-1");
    unmount();
    expect(useTimelineStore.getState().sequenceId).toBeNull();
    expect(useTimelineStore.getState().clips).toEqual([]);
  });

  it("ASTRA-DOC-WEB-16: attaches a live session when documents.live is available, detaches on sequence change, disposes on unmount, and respects { live: false }", async () => {
    const seqA = makeSeq({ id: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
    const seqB = makeSeq({ id: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" });
    const originalDocuments = (trpcClient as unknown as Record<string, unknown>)[
      "documents"
    ];
    const getSnapshot = jest.fn(async (input: { id: string }) => ({
      kind: "timeline",
      projectId: "personal:1",
      schemaVersion: 1,
      id: input.id,
      revision: 1,
      updatedAt: "2026-01-01T00:00:00Z",
      document: {
        fps: 30,
        width: 1920,
        height: 1080,
        durationMs: 5000,
        tracks: [],
        clips: [],
        markers: []
      },
      history: {
        undoLabel: "",
        redoLabel: "",
        canUndo: false,
        canRedo: false,
        undoDepth: 0,
        redoDepth: 0
      }
    }));
    Object.defineProperty(trpcClient, "documents", {
      configurable: true,
      value: { live: { getSnapshot: { query: getSnapshot } } }
    });
    try {
      const host = { ...getWebEditorHost(), documents: webDocuments() };
      const wrapper = ({ children }: { children: ReactNode }) =>
        (<EditorHostProvider host={host}>
          <TimelineTestProvider>{children}</TimelineTestProvider>
        </EditorHostProvider>);
      // live: false skips attachment
      const viewer = renderHook(() =>
        useLoadTimelineIntoStore(seqA, { live: false }), { wrapper }
      );
      await new Promise((r) => setTimeout(r, 20));
      expect(useTimelineStore.getState().liveSession).toBeNull();
      viewer.unmount();

      // Default attaches once ready
      const { rerender, unmount } = renderHook(
        ({ seq }: { seq: TimelineSequence }) => useLoadTimelineIntoStore(seq),
        { initialProps: { seq: seqA }, wrapper }
      );
      await waitFor(() => {
        expect(useTimelineStore.getState().liveSession?.sequenceId).toBe(
          seqA.id
        );
      });
      const sessionA = useTimelineStore.getState().liveSession;
      expect(webDocumentFeed.has("timeline", seqA.id)).toBe(true);

      // Sequence switch detaches session A and attaches session B
      rerender({ seq: seqB });
      expect(sessionA?.isDisposed()).toBe(true);
      await waitFor(() => {
        expect(useTimelineStore.getState().liveSession?.sequenceId).toBe(
          seqB.id
        );
      });
      const sessionB = useTimelineStore.getState().liveSession;
      unmount();
      expect(sessionB?.isDisposed()).toBe(true);
      expect(webDocumentFeed.has("timeline", seqB.id)).toBe(false);
    } finally {
      Object.defineProperty(trpcClient, "documents", {
        configurable: true,
        value: originalDocuments
      });
    }
  });
});
