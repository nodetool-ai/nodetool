import { describe, expect, it } from "vitest";
import { packPresetSchema } from "../src/index.js";

const basePreset = {
  id: "camera.pack-test",
  version: 1 as const,
  kind: "camera" as const,
  name: "Pack Test",
  description: "Pack test preset",
  author: "Test Author",
  modes: ["video" as const],
  prompt: { default: "Slow push in." }
};

describe("packPresetSchema preview URLs", () => {
  it("fails validation without throwing TypeError on malformed URLs", () => {
    const result = packPresetSchema.safeParse({
      ...basePreset,
      preview: {
        url: "not-a-url",
        poster: "://invalid",
        run: "fixture"
      }
    });
    expect(result.success).toBe(false);
  });

  it("rejects non-https and credentialed preview URLs and accepts clean https URLs", () => {
    expect(
      packPresetSchema.safeParse({
        ...basePreset,
        preview: {
          url: "http://example.com/preview.mp4",
          poster: "https://example.com/poster.jpg",
          run: "fixture"
        }
      }).success
    ).toBe(false);

    expect(
      packPresetSchema.safeParse({
        ...basePreset,
        preview: {
          url: "https://user:pass@example.com/preview.mp4",
          poster: "https://example.com/poster.jpg",
          run: "fixture"
        }
      }).success
    ).toBe(false);

    expect(
      packPresetSchema.safeParse({
        ...basePreset,
        preview: {
          url: "https://example.com/preview.mp4",
          poster: "https://example.com/poster.jpg",
          run: "fixture"
        }
      }).success
    ).toBe(true);
  });
});
