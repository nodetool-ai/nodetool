/**
 * The browser export decodes each clip from the original file, never from
 * the all-intra preview proxy the live preview plays (F11).
 */
import { act } from "@testing-library/react";
import { renderHook } from "../../../test-utils/renderTimeline";
import { useTimelineStore } from "../../../editor_host/timeline/TimelineInstance";

const renderTimelineMock = jest.fn();

jest.mock("@nodetool-ai/timeline-editor/components/render/TimelineRenderer", () => ({
  renderTimeline: (options: unknown) => renderTimelineMock(options)
}));

jest.mock("../../../stores/AssetStore", () => ({
  useAssetStore: {
    getState: () => ({
      get: async (id: string) => ({
        id,
        content_type: "video/mp4",
        get_url: `/api/storage/user-1/${id}.mp4`,
        proxy_status: "ready",
        proxy_url: `/api/storage/user-1/${id}_proxy.mp4?v=abc`
      })
    })
  }
}));

import { useTimelineExport } from "@nodetool-ai/timeline-editor/hooks/useTimelineExport";

describe("useTimelineExport", () => {
  beforeAll(() => {
    useTimelineStore.setState({ durationMs: 1000 });
    jest.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
    URL.createObjectURL = jest.fn(() => "blob:export");
    URL.revokeObjectURL = jest.fn();
  });

  afterAll(() => { jest.restoreAllMocks(); });

  it("resolves clip media to the original, not the preview proxy", async () => {
    const resolved: Array<string | undefined> = [];
    renderTimelineMock.mockImplementation(
      async (options: {
        resolveUrl: (id: string) => Promise<string | undefined>;
      }) => {
        resolved.push(await options.resolveUrl("asset-video"));
        return {
          bytes: new Uint8Array([1]),
          mimeType: "video/mp4",
          extension: "mp4",
          degradations: []
        };
      }
    );

    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("cut");
    });

    expect(result.current.error).toBeNull();
    expect(resolved).toEqual(["/api/storage/user-1/asset-video.mp4"]);
  });

  it("aborts a running export when the editor unmounts (F31)", async () => {
    let signal: AbortSignal | undefined;
    renderTimelineMock.mockImplementation(
      (options: { signal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          signal = options.signal;
          options.signal.addEventListener("abort", () =>
            reject(new DOMException("Render aborted", "AbortError"))
          );
        })
    );

    const { result, unmount } = renderHook(() => useTimelineExport());
    let pending: Promise<void> | undefined;
    await act(async () => {
      pending = result.current.exportVideo("cut");
    });
    expect(signal?.aborted).toBe(false);

    unmount();
    expect(signal?.aborted).toBe(true);
    await pending;
  });
});
