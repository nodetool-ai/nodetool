import { describe, expect, it } from "vitest";
import { audioRefFromBytes } from "../src/minimax-base.js";

describe("audioRefFromBytes", () => {
  const bytes = Uint8Array.from([1, 2, 3]);

  it("matches audio formats case-insensitively", () => {
    expect(audioRefFromBytes(bytes, "WAV").content_type).toBe("audio/wav");
    expect(audioRefFromBytes(bytes, "Flac").content_type).toBe("audio/flac");
    expect(audioRefFromBytes(bytes, "PCM").content_type).toBe("audio/pcm");
    expect(audioRefFromBytes(bytes, "MP3").content_type).toBe("audio/mpeg");
  });

  it("falls back to audio/mpeg for prototype keys and unknown formats", () => {
    expect(audioRefFromBytes(bytes, "toString").content_type).toBe("audio/mpeg");
    expect(audioRefFromBytes(bytes, "constructor").content_type).toBe(
      "audio/mpeg"
    );
    expect(audioRefFromBytes(bytes, "valueOf").content_type).toBe("audio/mpeg");
    expect(audioRefFromBytes(bytes, "__proto__").content_type).toBe(
      "audio/mpeg"
    );
    expect(audioRefFromBytes(bytes, "ogg").content_type).toBe("audio/mpeg");
  });
});
