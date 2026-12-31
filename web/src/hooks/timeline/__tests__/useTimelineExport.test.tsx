/**
 * The export's length and lifecycle: it ends where the live content ends, and
 * a cancelled render keeps the export busy until it has actually stopped.
 */
import { act, renderHook } from "@testing-library/react";

const renderTimelineMock = jest.fn();
const renderTimelineAudioFileMock = jest.fn();
const addNotificationMock = jest.fn();

const storeState: Record<string, unknown> = {};

jest.mock(
  "@nodetool-ai/timeline-editor/components/render/TimelineRenderer",
  () => ({
    renderTimeline: (options: unknown) => renderTimelineMock(options)
  })
);

jest.mock("@nodetool-ai/timeline-editor/components/render/encodeAudio", () => ({
  renderTimelineAudioFile: (options: unknown) =>
    renderTimelineAudioFileMock(options)
}));

const mockResolve = jest.fn();
const mockRelease = jest.fn();
const mockUpload = jest.fn();
const mockServices: Record<string, unknown> = {};
const mockHost = {
  media: { resolve: mockResolve, release: mockRelease, upload: mockUpload },
  notify: { notify: addNotificationMock },
  projectId: "project" as string | undefined,
  readOnly: false
};

jest.mock("@nodetool-ai/timeline-editor/instance", () => ({
  useTimelineInstance: () => ({
    doc: { getState: () => storeState },
    services: mockServices
  })
}));

jest.mock("@nodetool-ai/editor-kit/host", () => ({
  useHost: () => mockHost
}));

import { useTimelineExport } from "@nodetool-ai/timeline-editor/hooks/useTimelineExport";

const RESULT = {
  bytes: new Uint8Array([1]),
  mimeType: "video/mp4",
  extension: "mp4",
  degradations: []
};

function setClips(
  clips: Array<{ startMs: number; durationMs: number }>,
  durationMs: number
): void {
  Object.assign(storeState, {
    tracks: [],
    clips: clips.map((c, i) => ({ id: `c${i}`, ...c })),
    mediaTracks: [],
    width: 640,
    height: 360,
    fps: 30,
    durationMs,
    tempo: undefined,
    camera2d: undefined
  });
}

beforeAll(() => {
  jest
    .spyOn(HTMLAnchorElement.prototype, "click")
    .mockImplementation(() => undefined);
  URL.createObjectURL = jest.fn(() => "blob:export");
  URL.revokeObjectURL = jest.fn();
});

afterAll(() => {
  jest.restoreAllMocks();
});

beforeEach(() => {
  renderTimelineMock.mockReset();
  renderTimelineAudioFileMock.mockReset();
  addNotificationMock.mockReset();
  mockUpload.mockReset();
  mockResolve.mockReset();
  mockRelease.mockReset();
  mockHost.readOnly = false;
  mockHost.projectId = "project";
  storeState.sequenceProjectId = "origin-project";
  delete mockServices.saveExport;
  delete mockServices.onExport;
});

describe("useTimelineExport duration", () => {
  it("ends at the live content end after the sequence shrank", async () => {
    // Loaded at 10s; the clips were then trimmed to end at 4s.
    setClips([{ startMs: 0, durationMs: 4000 }], 10000);
    renderTimelineMock.mockResolvedValue(RESULT);
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("cut");
    });
    expect(renderTimelineMock.mock.calls[0][0]).toMatchObject({
      durationMs: 4000
    });
  });

  it("ends at the content end when clips run past the stored duration", async () => {
    setClips([{ startMs: 1000, durationMs: 5000 }], 2000);
    renderTimelineMock.mockResolvedValue(RESULT);
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("cut");
    });
    expect(renderTimelineMock.mock.calls[0][0]).toMatchObject({
      durationMs: 6000
    });
  });
});

describe("useTimelineExport success message", () => {
  it("names the downloaded file when the export finishes", async () => {
    setClips([{ startMs: 0, durationMs: 4000 }], 4000);
    renderTimelineMock.mockResolvedValue(RESULT);
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("Aurora Promo (Studio)");
    });
    expect(addNotificationMock).toHaveBeenCalledWith({
      severity: "success",
      message: "Exported Aurora_Promo_Studio.mp4."
    });
  });

  it("stays silent when the export fails", async () => {
    setClips([{ startMs: 0, durationMs: 4000 }], 4000);
    renderTimelineMock.mockRejectedValue(new Error("codec"));
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("cut");
    });
    expect(addNotificationMock).not.toHaveBeenCalled();
  });
});

describe("useTimelineExport MP3", () => {
  it("mixes the audio alone and saves an .mp3, without rendering frames", async () => {
    setClips([{ startMs: 0, durationMs: 4000 }], 10000);
    renderTimelineAudioFileMock.mockResolvedValue({
      bytes: new Uint8Array([0xff, 0xfb]),
      mimeType: "audio/mpeg",
      extension: "mp3"
    });
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("Theme", { format: "mp3" });
    });
    expect(renderTimelineMock).not.toHaveBeenCalled();
    expect(renderTimelineAudioFileMock.mock.calls[0][0]).toMatchObject({
      format: "mp3",
      durationMs: 4000
    });
    expect(addNotificationMock).toHaveBeenCalledWith({
      severity: "success",
      message: "Exported Theme.mp3."
    });
    expect(result.current.isExporting).toBe(false);
  });

  it("routes WAV to the same audio-only path", async () => {
    setClips([{ startMs: 0, durationMs: 2000 }], 2000);
    renderTimelineAudioFileMock.mockResolvedValue({
      bytes: new Uint8Array([0x52]),
      mimeType: "audio/wav",
      extension: "wav"
    });
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("Theme", { format: "wav" });
    });
    expect(renderTimelineMock).not.toHaveBeenCalled();
    expect(renderTimelineAudioFileMock.mock.calls[0][0]).toMatchObject({
      format: "wav"
    });
    expect(addNotificationMock).toHaveBeenCalledWith({
      severity: "success",
      message: "Exported Theme.wav."
    });
  });
});

describe("timeline host export", () => {
  beforeEach(() => {
    storeState.sequenceId = "origin";
    setClips([{ startMs: 0, durationMs: 4000 }], 4000);
  });

  it("uses the host media port and releases each render URL on failure", async () => {
    mockResolve.mockResolvedValue("blob:lease");
    renderTimelineMock.mockImplementation(async ({ resolveUrl }) => {
      expect(await resolveUrl("picture")).toBe("blob:lease");
      throw new Error("Cannot encode");
    });
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("cut");
    });
    expect(result.current.error).toBe("Cannot encode");
    expect(mockResolve).toHaveBeenCalledWith(
      { asset_id: "picture" },
      { signal: expect.any(AbortSignal) }
    );
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith("blob:lease");
  });

  it("uploads a portable export in the host project and chosen folder", async () => {
    renderTimelineMock.mockResolvedValue(RESULT);
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.saveAsAsset("folder", "Cut");
    });
    expect(mockUpload).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Cut.mp4", type: "video/mp4" }),
      { name: "Cut.mp4", parentId: "folder", projectId: "project" },
      expect.any(AbortSignal)
    );
  });

  it("uses the loaded sequence project when the host omits a project", async () => {
    mockHost.projectId = undefined;
    renderTimelineMock.mockImplementation(async () => {
      storeState.sequenceProjectId = "later-project";
      return RESULT;
    });
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.saveAsAsset(null, "Cut");
    });
    expect(mockUpload).toHaveBeenCalledWith(
      expect.any(File),
      expect.objectContaining({ projectId: "origin-project" }),
      expect.any(AbortSignal)
    );
  });

  it("releases a late URL after the renderer has already failed", async () => {
    const lease = Promise.withResolvers<string>();
    mockResolve.mockReturnValue(lease.promise);
    let resolved: Promise<string | undefined> | undefined;
    renderTimelineMock.mockImplementation(async ({ resolveUrl }) => {
      resolved = resolveUrl("picture");
      throw new Error("Cannot encode");
    });
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.exportVideo("Cut");
    });
    expect(result.current.error).toBe("Cannot encode");
    expect(mockRelease).not.toHaveBeenCalled();
    lease.resolve("blob:late");
    expect(await resolved).toBeUndefined();
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockRelease).toHaveBeenCalledWith("blob:late");
  });

  it("ignores an upload acknowledgment after cancellation", async () => {
    const uploaded = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    mockServices.onExport = jest.fn();
    const saveExport = jest.fn(() => {
      started.resolve();
      return uploaded.promise;
    });
    mockServices.saveExport = saveExport;
    renderTimelineMock.mockResolvedValue(RESULT);
    const { result } = renderHook(() => useTimelineExport());
    let saving: Promise<void> | undefined;
    await act(async () => {
      saving = result.current.saveAsAsset(null, "Cut");
      await started.promise;
    });
    act(() => result.current.cancel());
    expect(saveExport).toHaveBeenCalledWith(
      expect.any(File),
      null,
      "origin",
      expect.objectContaining({ signal: expect.objectContaining({ aborted: true }) })
    );
    expect(renderTimelineMock.mock.calls[0][0].signal.aborted).toBe(true);
    expect(result.current.isExporting).toBe(true);
    await act(async () => {
      uploaded.resolve();
      await saving;
    });
    expect(result.current.isExporting).toBe(false);
    expect(mockServices.onExport).not.toHaveBeenCalled();
    expect(addNotificationMock).not.toHaveBeenCalled();
  });

  it("pins the project and source sequence at the moment export starts", async () => {
    const saveExport = jest.fn();
    mockServices.saveExport = saveExport;
    renderTimelineMock.mockImplementation(async () => {
      storeState.sequenceId = "next";
      mockHost.projectId = "next-project";
      return RESULT;
    });
    const { result } = renderHook(() => useTimelineExport());
    mockHost.projectId = "project-at-click";
    await act(async () => {
      await result.current.saveAsAsset(null, "Cut");
    });
    expect(saveExport).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Cut.mp4" }),
      null,
      "origin",
      {
        projectId: "project-at-click",
        signal: renderTimelineMock.mock.calls[0][0].signal
      }
    );
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it("prevents a read-only host from creating an asset", async () => {
    mockHost.readOnly = true;
    const { result } = renderHook(() => useTimelineExport());
    await act(async () => {
      await result.current.saveAsAsset(null, "Cut");
    });
    expect(result.current.error).toMatch(/read-only/i);
    expect(renderTimelineMock).not.toHaveBeenCalled();
    expect(mockUpload).not.toHaveBeenCalled();
  });
});
