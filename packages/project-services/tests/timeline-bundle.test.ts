import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import {
  importTimelineBundle,
  TIMELINE_BUNDLE_FORMAT,
  TIMELINE_BUNDLE_VERSION
} from "../src/timeline-bundle.js";

describe("importTimelineBundle", () => {
  it("validates bundle.timeline before persisting any bundled assets", async () => {
    const assetBytes = strToU8("video-bytes");
    const sha256 = createHash("sha256").update(assetBytes).digest("hex");
    const assetFile = `assets/${sha256}.mp4`;

    // Passes unpackTimelineBundle's array check (tracks/clips/markers are arrays)
    // but fails bundledTimeline.parse (empty name violates z.string().min(1)).
    const invalidTimeline = {
      name: "",
      fps: 30,
      width: 1920,
      height: 1080,
      durationMs: 1000,
      tracks: [],
      clips: [],
      markers: []
    };
    const manifest = {
      format: TIMELINE_BUNDLE_FORMAT,
      version: TIMELINE_BUNDLE_VERSION,
      created_at: new Date().toISOString(),
      timeline: { file: "timeline.json", name: "Broken" },
      assets: [
        {
          file: assetFile,
          asset_id: "src-asset-1",
          name: "clip.mp4",
          content_type: "video/mp4",
          bytes: assetBytes.byteLength,
          sha256
        }
      ],
      missing_assets: [],
      fonts: [],
      foreign_refs: { workflow_ids: [], storyboard_ids: [], script_ids: [], job_ids: [] }
    };

    const zipBytes = zipSync({
      "manifest.json": strToU8(JSON.stringify(manifest)),
      "timeline.json": strToU8(JSON.stringify(invalidTimeline)),
      [assetFile]: assetBytes
    });

    const storeAsset = vi.fn(async () => ({ assetId: "stored-asset-1" }));
    await expect(
      importTimelineBundle(zipBytes, { storeAsset, verifyChecksums: true })
    ).rejects.toThrow();
    expect(storeAsset).not.toHaveBeenCalled();
  });
});
