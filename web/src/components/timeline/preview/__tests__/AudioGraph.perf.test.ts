import { makeClip } from "@nodetool-ai/timeline";
import { AudioGraph } from "@nodetool-ai/timeline-editor/components/preview/AudioGraph";

describe("AudioGraph Performance", () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("loads multiple buffers in parallel during scheduleClips", async () => {
    const requests: Array<() => void> = [];
    const readBytes = jest.fn(() => new Promise<ArrayBuffer>((resolve) => {
      requests.push(() => resolve(new ArrayBuffer(1024)));
    }));
    const graph = new AudioGraph(undefined, { media: { readBytes } });

    // Mock the AudioContext and context-dependent methods for testing
    const mockAudioContext = {
      currentTime: 0,
      createGain: jest.fn().mockReturnValue({ connect: jest.fn(), gain: { value: 1, setValueAtTime: jest.fn(), linearRampToValueAtTime: jest.fn(), setTargetAtTime: jest.fn() } }),
      createDynamicsCompressor: jest.fn(() => ({ connect: jest.fn(), disconnect: jest.fn(), threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 } })),
      createStereoPanner: jest.fn().mockReturnValue({ connect: jest.fn(), pan: { value: 0, setTargetAtTime: jest.fn() } }),
      createAnalyser: jest.fn().mockReturnValue({ connect: jest.fn(), fftSize: 2048 }),
      createBufferSource: jest.fn().mockReturnValue({ connect: jest.fn(), start: jest.fn(), stop: jest.fn(), playbackRate: { value: 1 } }),
      destination: {},
      decodeAudioData: jest.fn().mockImplementation((ab) => Promise.resolve({ length: ab.byteLength }))
    };

    jest.spyOn(graph, "getContext").mockReturnValue(mockAudioContext as unknown as BaseAudioContext);

    const clips = [1, 2, 3].map(index => ({
      clip: makeClip({ id: String(index), currentAssetId: "asset" + index, trackId: "track1", startMs: (index - 1) * 1000, durationMs: 1000, mediaType: "audio" }), assetUrl: "url" + index
    }));
    const scheduled = graph.scheduleClips(clips, [], 0);
    // All reads start before the first one resolves.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(readBytes).toHaveBeenCalledTimes(clips.length);
    for (const resolve of requests) { resolve(); }
    await scheduled;
  });
});
