import { act, renderHook } from "@testing-library/react";
import { useRealtimeAudioStream } from "../useRealtimeAudioStream";

const mockSend = jest.fn();
const mockEnd = jest.fn();

jest.mock("../useInputStream", () => ({
  useInputStream: () => ({
    send: mockSend,
    end: mockEnd
  })
}));

jest.mock("../../stores/WorkflowRunner", () => ({
  useWebsocketRunner: (selector: (state: { state: string }) => unknown) =>
    selector({ state: "idle" })
}));

describe("useRealtimeAudioStream", () => {
  const mockGetUserMedia = jest.fn();
  const mockCreateSource = jest.fn();
  const mockCreateProcessor = jest.fn();
  const mockCloseContext = jest.fn();
  const mockAudioContextCtor = jest.fn();

  beforeEach(() => {
    jest.clearAllMocks();
    Object.defineProperty(global.navigator, "mediaDevices", {
      value: { getUserMedia: mockGetUserMedia },
      writable: true,
      configurable: true
    });
    mockCreateSource.mockReturnValue({
      connect: jest.fn(),
      disconnect: jest.fn()
    });
    mockCreateProcessor.mockReturnValue({
      connect: jest.fn(),
      disconnect: jest.fn(),
      onaudioprocess: null
    });
    mockAudioContextCtor.mockImplementation(() => ({
      destination: {},
      createMediaStreamSource: mockCreateSource,
      createScriptProcessor: mockCreateProcessor,
      close: mockCloseContext
    }));
    (window as unknown as { AudioContext: unknown }).AudioContext =
      mockAudioContextCtor;
  });

  it("ASTRA-WEB-ST-11: stops late microphone tracks when streaming stops before getUserMedia resolves", async () => {
    let resolveMedia: (stream: MediaStream) => void = () => undefined;
    mockGetUserMedia.mockImplementationOnce(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveMedia = resolve;
        })
    );
    const stopTrack = jest.fn();

    const { result } = renderHook(() => useRealtimeAudioStream("audio_in"));
    act(() => {
      result.current.start();
    });
    expect(mockGetUserMedia).toHaveBeenCalledTimes(1);

    act(() => {
      result.current.stop();
    });

    await act(async () => {
      resolveMedia({
        getTracks: () => [{ stop: stopTrack }]
      } as unknown as MediaStream);
      await Promise.resolve();
    });

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(mockAudioContextCtor).not.toHaveBeenCalled();
    expect(result.current.stream).toBeNull();
  });

  it("ASTRA-WEB-ST-11: stops late microphone tracks when unmounted before getUserMedia resolves", async () => {
    let resolveMedia: (stream: MediaStream) => void = () => undefined;
    mockGetUserMedia.mockImplementationOnce(
      () =>
        new Promise<MediaStream>((resolve) => {
          resolveMedia = resolve;
        })
    );
    const stopTrack = jest.fn();

    const { result, unmount } = renderHook(() =>
      useRealtimeAudioStream("audio_in")
    );
    act(() => {
      result.current.start();
    });
    unmount();

    await act(async () => {
      resolveMedia({
        getTracks: () => [{ stop: stopTrack }]
      } as unknown as MediaStream);
      await Promise.resolve();
    });

    expect(stopTrack).toHaveBeenCalledTimes(1);
    expect(mockAudioContextCtor).not.toHaveBeenCalled();
  });
});
