/**
 * @jest-environment jsdom
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { WebTimelineTestProvider } from "../../../../test-utils/WebTimelineTestProvider";
import { createTimelineInstance } from "../../../../editor_host/timeline/TimelineInstance";
import { makeClip } from "@nodetool-ai/timeline";
import { useClipMenuActions } from "@nodetool-ai/timeline-editor/components/Tracks/useClipMenuActions";

const clip = makeClip({
  id: "c1",
  name: "c1",
  trackId: "t1",
  mediaType: "audio",
  sourceType: "imported",
  startMs: 0,
  durationMs: 1000
});
describe("useClipMenuActions section actions", () => {
  it("reports an error instead of throwing when no editor handler is registered", async () => {
    const instance = createTimelineInstance();
    instance.doc.setState({ clips: [clip], sequenceId: "seq-missing" });
    const onError = jest.fn();
    const { result } = renderHook(() =>
      useClipMenuActions("c1", { onRequestReplace: jest.fn(), onError }),
      { wrapper: ({ children }) => (
        <WebTimelineTestProvider instance={instance}>{children}</WebTimelineTestProvider>
      ) }
    );
    expect(() => act(() => result.current.insertSilence())).not.toThrow();
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(1));
    expect(String(onError.mock.calls[0][0])).toMatch(/timeline is not open/i);
  });
});
