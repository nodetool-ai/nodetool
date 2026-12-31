/**
 * Reproduces the reported bug: a video asset whose `thumb_url` 404s (no
 * `ffmpeg` on the server) painted an empty tile, because `get_url` is an MP4
 * and no browser renders one as a background image.
 */
import { act, renderHook, waitFor } from "@testing-library/react";

import {
  clearFailedThumbnailProbe,
  resetVideoThumbnailProbes,
  useAudioThumbnail,
  useVideoThumbnail
} from "../useVideoThumbnail";

const extractVideoFrames = jest.fn();
const ensureThumbnailMutate = jest.fn();

jest.mock("../../trpc/client", () => ({
  trpcClient: {
    assets: {
      ensureThumbnail: {
        mutate: (...args: unknown[]) => ensureThumbnailMutate(...args)
      }
    }
  }
}));

jest.mock("@nodetool-ai/timeline-editor/tracks", () => {
  const thumbs = new Map<string, Array<{ time: number; dataUrl: string }>>();
  const subs = new Map<string, Set<() => void>>();
  return {
    ...jest.requireActual("@nodetool-ai/timeline-editor/tracks"),
    extractVideoFrames: (...args: unknown[]) => extractVideoFrames(...args),
    getThumbnails: (key: string) => thumbs.get(key) ?? null,
    requestThumbnailsFrom: (key: string, produce: () => Promise<unknown>) => {
      if (thumbs.has(key)) return;
      // The real module swallows extraction failures — the entry state is
      // the result, so a rejection must not surface as an unhandled one.
      void produce()
        .then((frames) => {
          thumbs.set(key, frames as Array<{ time: number; dataUrl: string }>);
          for (const cb of subs.get(key) ?? []) cb();
        })
        .catch(() => undefined);
    },
    subscribeThumbnails: (key: string, cb: () => void) => {
      const set = subs.get(key) ?? new Set<() => void>();
      set.add(cb);
      subs.set(key, set);
      return () => set.delete(cb);
    }
  };
});

/** Detached `Image` whose load outcome the test drives. */
class FakeImage {
  static instances: FakeImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private _src = "";
  constructor() {
    FakeImage.instances.push(this);
  }
  set src(value: string) {
    this._src = value;
  }
  get src(): string {
    return this._src;
  }
}

describe("useVideoThumbnail", () => {
  beforeEach(() => {
    resetVideoThumbnailProbes();
    FakeImage.instances = [];
    extractVideoFrames.mockReset();
    ensureThumbnailMutate.mockReset();
    ensureThumbnailMutate.mockResolvedValue({ status: "failed", thumb_url: null });
    extractVideoFrames.mockResolvedValue([
      { time: 1, dataUrl: "data:image/jpeg;base64,decoded" }
    ]);
    (globalThis as { Image: unknown }).Image = FakeImage;
  });

  it("paints the stored thumbnail when it loads", async () => {
    const { result } = renderHook(() =>
      useVideoThumbnail("https://host/a_thumb.jpg", "https://host/a.mp4")
    );

    expect(result.current).toBe("https://host/a_thumb.jpg");
    act(() => FakeImage.instances[0].onload?.());
    expect(result.current).toBe("https://host/a_thumb.jpg");
    expect(extractVideoFrames).not.toHaveBeenCalled();
  });

  it("decodes a poster frame when the stored thumbnail 404s", async () => {
    const { result } = renderHook(() =>
      useVideoThumbnail("https://host/b_thumb.jpg", "https://host/b.mp4")
    );

    act(() => FakeImage.instances[0].onerror?.());

    await waitFor(() =>
      expect(result.current).toBe("data:image/jpeg;base64,decoded")
    );
    expect(extractVideoFrames).toHaveBeenCalledWith(
      "https://host/b.mp4",
      [1],
      512
    );
  });

  it("decodes a poster frame when the asset has no thumb_url at all", async () => {
    const { result } = renderHook(() =>
      useVideoThumbnail(null, "https://host/c.mp4")
    );

    await waitFor(() =>
      expect(result.current).toBe("data:image/jpeg;base64,decoded")
    );
  });

  it("returns null when neither the thumbnail nor the video yields a frame", async () => {
    extractVideoFrames.mockRejectedValue(new Error("no CORS"));
    const { result } = renderHook(() =>
      useVideoThumbnail("https://host/d_thumb.jpg", "https://host/d.mp4")
    );

    act(() => FakeImage.instances[0].onerror?.());

    await waitFor(() => expect(result.current).toBeNull());
  });

  it("requests background repair on 404 and switches to the repaired URL once ready", async () => {
    ensureThumbnailMutate.mockResolvedValue({
      status: "ready",
      thumb_url: "https://host/e_thumb.jpg?v=42"
    });
    const { result } = renderHook(() =>
      useVideoThumbnail("https://host/e_thumb.jpg", "https://host/e.mp4", "asset-e")
    );

    act(() => FakeImage.instances[0].onerror?.());

    await waitFor(() =>
      expect(result.current).toBe("https://host/e_thumb.jpg?v=42")
    );
    expect(ensureThumbnailMutate).toHaveBeenCalledTimes(1);
    expect(ensureThumbnailMutate).toHaveBeenCalledWith({ id: "asset-e" });
  });

  it("clears a cached failed probe when clearFailedThumbnailProbe is called", async () => {
    const { result } = renderHook(() =>
      useVideoThumbnail("https://host/f_thumb.jpg", "https://host/f.mp4")
    );
    act(() => FakeImage.instances[0].onerror?.());
    await waitFor(() =>
      expect(result.current).toBe("data:image/jpeg;base64,decoded")
    );

    act(() => clearFailedThumbnailProbe("https://host/f_thumb.jpg"));
    expect(result.current).toBe("https://host/f_thumb.jpg");
  });
});

describe("useAudioThumbnail", () => {
  beforeEach(() => {
    resetVideoThumbnailProbes();
    FakeImage.instances = [];
    ensureThumbnailMutate.mockReset();
    ensureThumbnailMutate.mockResolvedValue({ status: "failed", thumb_url: null });
    (globalThis as { Image: unknown }).Image = FakeImage;
  });

  it("paints the waveform thumbnail when it loads", () => {
    const { result } = renderHook(() =>
      useAudioThumbnail("https://host/a_thumb.jpg", "audio-1")
    );
    expect(result.current).toBe("https://host/a_thumb.jpg");
    act(() => FakeImage.instances[0].onload?.());
    expect(result.current).toBe("https://host/a_thumb.jpg");
    expect(ensureThumbnailMutate).not.toHaveBeenCalled();
  });

  it("falls back to null on 404, requests background repair, and paints once ready", async () => {
    ensureThumbnailMutate.mockResolvedValue({
      status: "ready",
      thumb_url: "https://host/audio_thumb.jpg?v=99"
    });
    const { result } = renderHook(() =>
      useAudioThumbnail("https://host/audio_thumb.jpg", "audio-2")
    );

    act(() => FakeImage.instances[0].onerror?.());
    await waitFor(() =>
      expect(result.current).toBe("https://host/audio_thumb.jpg?v=99")
    );
    expect(ensureThumbnailMutate).toHaveBeenCalledTimes(1);
    expect(ensureThumbnailMutate).toHaveBeenCalledWith({ id: "audio-2" });
  });

  it("returns null while missing when repair reports failed without looping", async () => {
    ensureThumbnailMutate.mockResolvedValue({ status: "failed", thumb_url: null });
    const { result } = renderHook(() =>
      useAudioThumbnail("https://host/missing_audio_thumb.jpg", "audio-3")
    );

    act(() => FakeImage.instances[0].onerror?.());
    await waitFor(() => expect(result.current).toBeNull());
    expect(ensureThumbnailMutate).toHaveBeenCalledTimes(1);
  });

  it("triggers repair when thumb_url is null (cloud bucket miss) and paints once ready", async () => {
    ensureThumbnailMutate.mockResolvedValue({
      status: "ready",
      thumb_url: "https://cdn.example/signed_audio_thumb.jpg"
    });
    const { result } = renderHook(() => useAudioThumbnail(null, "audio-4"));

    await waitFor(() =>
      expect(result.current).toBe("https://cdn.example/signed_audio_thumb.jpg")
    );
    expect(ensureThumbnailMutate).toHaveBeenCalledWith({ id: "audio-4" });
  });

  it("retries repair on remount after a transient network error", async () => {
    ensureThumbnailMutate
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce({
        status: "ready",
        thumb_url: "https://host/retry_thumb.jpg?v=7"
      });

    const first = renderHook(() =>
      useAudioThumbnail("https://host/retry_thumb.jpg", "audio-retry")
    );
    act(() => FakeImage.instances[0].onerror?.());
    await waitFor(() => expect(ensureThumbnailMutate).toHaveBeenCalledTimes(1));
    expect(first.result.current).toBeNull();
    first.unmount();

    const second = renderHook(() =>
      useAudioThumbnail("https://host/retry_thumb.jpg", "audio-retry")
    );
    await waitFor(() =>
      expect(second.result.current).toBe("https://host/retry_thumb.jpg?v=7")
    );
    expect(ensureThumbnailMutate).toHaveBeenCalledTimes(2);
  });

  it("retries repair on remount if unmounted mid-backoff poll", async () => {
    ensureThumbnailMutate
      .mockResolvedValueOnce({ status: "queued", thumb_url: null })
      .mockResolvedValueOnce({
        status: "ready",
        thumb_url: "https://host/midpoll_thumb.jpg?v=8"
      });

    const first = renderHook(() =>
      useAudioThumbnail("https://host/midpoll_thumb.jpg", "audio-midpoll")
    );
    act(() => FakeImage.instances[0].onerror?.());
    await waitFor(() => expect(ensureThumbnailMutate).toHaveBeenCalledTimes(1));
    // Unmount while the 1.5s backoff timer is pending.
    first.unmount();

    const second = renderHook(() =>
      useAudioThumbnail("https://host/midpoll_thumb.jpg", "audio-midpoll")
    );
    await waitFor(() =>
      expect(second.result.current).toBe("https://host/midpoll_thumb.jpg?v=8")
    );
    expect(ensureThumbnailMutate).toHaveBeenCalledTimes(2);
  });
});
