import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi
} from "vitest";
/**
 * @jest-environment node
 */
/**
 * The timeline WAV and MP3 exports: the offline mixdown is faked, the encode is real
 * (mediabunny with the LAME extension), so the frame header proves the
 * bitrate and channel layout the file carries, and the RIFF header the WAV's.
 */
import { renderTimelineAudioFile } from "../../src/components/render/encodeAudio.js";

const mockRender = vi.fn();
vi.mock("../../src/components/render/renderAudio.js", () => ({
  renderTimelineAudio: (opts: unknown) => mockRender(opts)
}));

/** Enough of an AudioBuffer for mediabunny's AudioBufferSource. */
class FakeAudioBuffer {
  readonly duration: number;
  private readonly data: Float32Array[];
  constructor(
    readonly numberOfChannels: number,
    readonly length: number,
    readonly sampleRate: number
  ) {
    this.duration = length / sampleRate;
    this.data = Array.from({ length: numberOfChannels }, (_, c) => {
      const channel = new Float32Array(length);
      for (let i = 0; i < length; i += 1) {
        channel[i] = Math.sin(i / (10 + c)) * 0.5;
      }
      return channel;
    });
  }
  getChannelData(channel: number): Float32Array {
    return this.data[channel];
  }
  copyFromChannel(dest: Float32Array, channel: number, offset = 0): void {
    dest.set(this.data[channel].subarray(offset, offset + dest.length));
  }
}

/** Bitrates of MPEG-1 Layer III by header index, in kbps. */
const MPEG1_L3_KBPS = [
  0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320
];
const MPEG1_RATES = [44_100, 48_000, 32_000];

/** Read the MPEG-1 Layer III frame header at `offset`. */
function frameHeader(bytes: Uint8Array, offset: number) {
  expect(bytes[offset]).toBe(0xff);
  // MPEG-1, Layer III.
  expect(bytes[offset + 1] & 0xfe).toBe(0xfa);
  const bitrateKbps = MPEG1_L3_KBPS[bytes[offset + 2] >> 4];
  const sampleRate = MPEG1_RATES[(bytes[offset + 2] >> 2) & 0x3];
  const padding = (bytes[offset + 2] >> 1) & 0x1;
  return {
    bitrateKbps,
    sampleRate,
    // Channel mode 3 is mono; the other three carry two channels.
    stereo: bytes[offset + 3] >> 6 !== 3,
    length: Math.floor((144_000 * bitrateKbps) / sampleRate) + padding
  };
}

const originalAudioBuffer = globalThis.AudioBuffer;
beforeAll(() => {
  globalThis.AudioBuffer = FakeAudioBuffer as unknown as typeof AudioBuffer;
});
afterAll(() => {
  globalThis.AudioBuffer = originalAudioBuffer;
});
beforeEach(() => {
  mockRender.mockReset();
});

const options = (format: "wav" | "mp3", signal?: AbortSignal) => ({
  format,
  clips: [],
  tracks: [],
  durationMs: 1000,
  resolveUrl: vi.fn(),
  signal
});

describe("renderTimelineAudioFile", () => {
  it("uses the same instrument factories as the preview", async () => {
    mockRender.mockResolvedValue(new FakeAudioBuffer(2, 128, 48_000));
    const liveDevices = { drum: vi.fn() };
    await renderTimelineAudioFile({ ...options("wav"), liveDevices });
    expect(mockRender.mock.calls[0][0].liveDevices).toBe(liveDevices);
  });

  it("encodes the whole mixdown as a 320 kbps stereo MP3", async () => {
    mockRender.mockResolvedValue(new FakeAudioBuffer(2, 48_000, 48_000));
    const progress = vi.fn();
    const result = await renderTimelineAudioFile({
      ...options("mp3"),
      onProgress: progress
    });

    expect(mockRender.mock.calls[0][0]).toMatchObject({ durationMs: 1000 });
    expect(result).toMatchObject({ mimeType: "audio/mpeg", extension: "mp3" });
    const bytes = result.bytes;
    // The first frame is the encoder's Xing header; the audio follows it.
    const xing = frameHeader(bytes, 0);
    const audio = frameHeader(bytes, xing.length);
    expect(audio.bitrateKbps).toBe(320);
    expect(audio.sampleRate).toBe(48_000);
    expect(audio.stereo).toBe(true);
    // One second at 320 kbps, give or take the Xing frame and the padding.
    expect(bytes.length).toBeGreaterThan(39_000);
    expect(bytes.length).toBeLessThan(43_000);
    expect(progress).toHaveBeenLastCalledWith(
      expect.objectContaining({ ratio: 1 })
    );
  });

  it("forwards the music marker to the mixdown (CE7)", async () => {
    mockRender.mockResolvedValue(new FakeAudioBuffer(2, 48_000, 48_000));
    const music = { autoCrossfadeMs: 10 };
    await renderTimelineAudioFile({ ...options("wav"), music });
    expect(
      mockRender.mock.calls[mockRender.mock.calls.length - 1][0]
    ).toMatchObject({ music });
  });

  it("writes the mixdown as a 16-bit stereo 48 kHz WAV", async () => {
    mockRender.mockResolvedValue(new FakeAudioBuffer(2, 48_000, 48_000));
    const result = await renderTimelineAudioFile(options("wav"));
    expect(result).toMatchObject({ mimeType: "audio/wav", extension: "wav" });
    const bytes = result.bytes;
    const ascii = (from: number, to: number): string =>
      String.fromCharCode(...bytes.subarray(from, to));
    expect(ascii(0, 4)).toBe("RIFF");
    expect(ascii(8, 12)).toBe("WAVE");
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48_000);
    expect(view.getUint16(34, true)).toBe(16);
    // One second of 2-channel 16-bit samples after the 44-byte header.
    expect(bytes.length).toBe(44 + 48_000 * 2 * 2);
  });

  it("writes a 24-bit WAV and a 32-bit float WAV at the chosen rate", async () => {
    mockRender.mockImplementation(
      async (opts: { sampleRate: number }) =>
        new FakeAudioBuffer(2, opts.sampleRate, opts.sampleRate)
    );
    for (const [bitDepth, formatTag] of [
      [24, 1],
      [32, 3]
    ] as const) {
      const result = await renderTimelineAudioFile({
        ...options("wav"),
        bitDepth,
        sampleRate: 96_000
      });
      expect(mockRender.mock.calls.at(-1)![0]).toMatchObject({
        sampleRate: 96_000
      });
      const view = new DataView(result.bytes.buffer, result.bytes.byteOffset);
      // WAVE_FORMAT_PCM or WAVE_FORMAT_IEEE_FLOAT, possibly inside an extensible header.
      const tag = view.getUint16(20, true);
      expect(tag === formatTag || tag === 0xfffe).toBe(true);
      expect(view.getUint32(24, true)).toBe(96_000);
      expect(view.getUint16(34, true)).toBe(bitDepth);
    }
  });

  it("refuses a sample rate the format does not offer", async () => {
    mockRender.mockResolvedValue(new FakeAudioBuffer(2, 48_000, 48_000));
    await expect(
      renderTimelineAudioFile({ ...options("mp3"), sampleRate: 96_000 })
    ).rejects.toThrow(/96000 Hz/);
    expect(mockRender).not.toHaveBeenCalled();
  });

  it("says there is nothing to export when no clip is audible", async () => {
    mockRender.mockResolvedValue(null);
    await expect(renderTimelineAudioFile(options("mp3"))).rejects.toThrow(
      /no MP3 to export/
    );
    await expect(renderTimelineAudioFile(options("wav"))).rejects.toThrow(
      /no WAV to export/
    );
  });

  it("passes the abort signal into the mix and stops after it", async () => {
    const controller = new AbortController();
    mockRender.mockImplementation(async () => {
      controller.abort();
      return new FakeAudioBuffer(2, 48_000, 48_000);
    });
    await expect(
      renderTimelineAudioFile(options("mp3", controller.signal))
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(mockRender.mock.calls[0][0].signal).toBe(controller.signal);
  });
});
