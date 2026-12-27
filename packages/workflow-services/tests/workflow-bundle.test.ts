import { createHash } from "node:crypto";
import { strToU8, zipSync } from "fflate";
import { describe, expect, it, vi } from "vitest";
import {
  importWorkflowBundle,
  unpackWorkflowBundle,
  verifyBundleChecksums,
  WORKFLOW_BUNDLE_FORMAT,
  WORKFLOW_BUNDLE_SCHEME,
  WORKFLOW_BUNDLE_VERSION,
  type BundledWorkflow,
  type UnpackedBundle
} from "../src/workflow-bundle.js";

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function minimalWorkflow(name: string): BundledWorkflow {
  return {
    name,
    graph: { nodes: [], edges: [] }
  };
}

/**
 * Build a minimal valid ZIP containing `entryCount` STORE central-directory
 * records pointing to a single shared `payloadBytes`-sized local entry, with
 * each central-directory `uncompressedSize` forged to 0.
 */
function makeForgedStoreBombZip(
  payloadBytes: number,
  entryCount: number
): Uint8Array {
  const nameBytes = strToU8("a");
  const localHeaderSize = 30 + nameBytes.byteLength;
  const cdEntrySize = 46 + nameBytes.byteLength;
  const cdOffset = localHeaderSize + payloadBytes;
  const cdSize = cdEntrySize * entryCount;
  const eocdOffset = cdOffset + cdSize;
  const totalSize = eocdOffset + 22;

  const out = new Uint8Array(totalSize);
  const view = new DataView(out.buffer);

  // Local file header (PK\x03\x04), STORE (0), forged uncompressedSize = 0
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(8, 0, true);
  view.setUint32(18, payloadBytes, true);
  view.setUint32(22, 0, true);
  view.setUint16(26, nameBytes.byteLength, true);
  out.set(nameBytes, 30);

  // Central directory entries all pointing to local header at offset 0
  let offset = cdOffset;
  for (let i = 0; i < entryCount; i += 1) {
    view.setUint32(offset, 0x02014b50, true);
    view.setUint16(offset + 4, 20, true);
    view.setUint16(offset + 6, 20, true);
    view.setUint16(offset + 10, 0, true); // STORE
    view.setUint32(offset + 20, payloadBytes, true); // compressed size
    view.setUint32(offset + 24, 0, true); // forged originalSize = 0
    view.setUint16(offset + 28, nameBytes.byteLength, true);
    view.setUint32(offset + 42, 0, true); // local header offset
    out.set(nameBytes, offset + 46);
    offset += cdEntrySize;
  }

  // End of central directory record (PK\x05\x06)
  view.setUint32(eocdOffset, 0x06054b50, true);
  view.setUint16(eocdOffset + 8, entryCount, true);
  view.setUint16(eocdOffset + 10, entryCount, true);
  view.setUint32(eocdOffset + 12, cdSize, true);
  view.setUint32(eocdOffset + 16, cdOffset, true);

  return out;
}

describe("workflow-bundle security and parsing regressions", () => {
  it("rejects STORE zip bombs whose originalSize header is forged to 0", () => {
    // 513 overlapping STORE entries of 1 MiB each (> 512 MiB limit) all
    // claiming originalSize = 0 in the central directory.
    const bomb = makeForgedStoreBombZip(1024 * 1024, 513);
    expect(() => unpackWorkflowBundle(bomb)).toThrow(
      /decompressed size exceeds/i
    );
  });

  it("flags unlisted assets, empty sha256, and handles missing manifest.assets without crashing", async () => {
    const assetBytes = new Uint8Array([1, 2, 3, 4]);
    const validSha = sha256Hex(assetBytes);

    // Missing manifest.assets with empty assets map should not throw
    const emptyNoAssetsManifest = {
      manifest: {
        format: WORKFLOW_BUNDLE_FORMAT,
        version: WORKFLOW_BUNDLE_VERSION,
        created_at: "",
        workflows: []
      },
      workflows: [minimalWorkflow("Empty")],
      assets: new Map<string, Uint8Array>(),
      thumbnail: null
    } as unknown as UnpackedBundle;
    expect(verifyBundleChecksums(emptyNoAssetsManifest)).toEqual([]);

    // Missing manifest.assets with an asset present flags it as unlisted
    const unlistedWithMissingManifestAssets = {
      manifest: {
        format: WORKFLOW_BUNDLE_FORMAT,
        version: WORKFLOW_BUNDLE_VERSION,
        created_at: "",
        workflows: []
      },
      workflows: [minimalWorkflow("Unlisted")],
      assets: new Map([["rogue.png", assetBytes]]),
      thumbnail: null
    } as unknown as UnpackedBundle;
    expect(verifyBundleChecksums(unlistedWithMissingManifestAssets)).toEqual([
      "assets/rogue.png (unlisted)"
    ]);

    // Empty sha256 must fail verification instead of being skipped
    const emptyShaBundle: UnpackedBundle = {
      manifest: {
        format: WORKFLOW_BUNDLE_FORMAT,
        version: WORKFLOW_BUNDLE_VERSION,
        created_at: "",
        workflows: [],
        assets: [
          {
            file: "assets/ok.png",
            bytes: assetBytes.byteLength,
            sha256: validSha
          },
          {
            file: "assets/empty-sha.png",
            bytes: assetBytes.byteLength,
            sha256: ""
          }
        ],
        thumbnail: null
      },
      workflows: [minimalWorkflow("Check")],
      assets: new Map([
        ["ok.png", assetBytes],
        ["empty-sha.png", assetBytes],
        ["extra.png", assetBytes]
      ]),
      thumbnail: null
    };
    expect(verifyBundleChecksums(emptyShaBundle)).toEqual([
      "assets/empty-sha.png (checksum)",
      "assets/extra.png (unlisted)"
    ]);

    // importWorkflowBundle with verifyChecksums rejects bundles with unlisted assets
    const zipWithUnlisted = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          format: WORKFLOW_BUNDLE_FORMAT,
          version: WORKFLOW_BUNDLE_VERSION,
          created_at: "",
          workflows: [{ file: "workflows/main.json", name: "Main" }],
          assets: []
        })
      ),
      "workflows/main.json": strToU8(
        JSON.stringify({
          name: "Main",
          graph: {
            nodes: [
              {
                id: "1",
                type: "x",
                data: {
                  v: {
                    uri: `${WORKFLOW_BUNDLE_SCHEME}sneaky.png`,
                    type: "image"
                  }
                }
              }
            ],
            edges: []
          }
        })
      ),
      "assets/sneaky.png": assetBytes
    });

    await expect(
      importWorkflowBundle(zipWithUnlisted, {
        storeAsset: vi
          .fn()
          .mockResolvedValue({ uri: "asset://1", assetId: "1" }),
        verifyChecksums: true
      })
    ).rejects.toThrow(/unlisted/i);
  });

  it("deduplicates manifest.workflows and ignores paths outside workflows/*.json", () => {
    const zip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          format: WORKFLOW_BUNDLE_FORMAT,
          version: WORKFLOW_BUNDLE_VERSION,
          created_at: "",
          workflows: [
            { file: "workflows/second.json", name: "Second" },
            { file: "workflows/second.json", name: "Second duplicate" },
            { file: "assets/disguised.json", name: "Not a workflow" },
            { file: "other.json", name: "Outside workflows dir" },
            { file: "workflows/sub/nested.json", name: "Nested" },
            { file: "workflows/../other.json", name: "Traversal" }
          ],
          assets: []
        })
      ),
      "workflows/first.json": strToU8(JSON.stringify(minimalWorkflow("First"))),
      "workflows/second.json": strToU8(
        JSON.stringify(minimalWorkflow("Second"))
      ),
      "workflows/sub/nested.json": strToU8(
        JSON.stringify(minimalWorkflow("Nested"))
      ),
      "workflows/../other.json": strToU8(
        JSON.stringify(minimalWorkflow("Traversal"))
      ),
      "assets/disguised.json": strToU8(
        JSON.stringify(minimalWorkflow("Disguised"))
      ),
      "other.json": strToU8(JSON.stringify(minimalWorkflow("Other")))
    });

    const unpacked = unpackWorkflowBundle(zip);
    expect(unpacked.workflows.map((wf) => wf.name)).toEqual([
      "Second",
      "First"
    ]);
  });

  it("accepts standard empty assets/ and workflows/ ZIP directory entries while rejecting non-empty assets/", () => {
    const pngBytes = new Uint8Array([137, 80, 78, 71]);
    const validZip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          format: WORKFLOW_BUNDLE_FORMAT,
          version: WORKFLOW_BUNDLE_VERSION,
          created_at: "",
          workflows: [{ file: "workflows/flow.json", name: "Flow" }],
          assets: [
            {
              file: "assets/img.png",
              bytes: pngBytes.byteLength,
              sha256: sha256Hex(pngBytes)
            }
          ]
        })
      ),
      "workflows/": new Uint8Array(0),
      "workflows/flow.json": strToU8(JSON.stringify(minimalWorkflow("Flow"))),
      "assets/": new Uint8Array(0),
      "assets/img.png": pngBytes
    });

    const unpacked = unpackWorkflowBundle(validZip);
    expect(unpacked.workflows).toHaveLength(1);
    expect(unpacked.assets.size).toBe(1);
    expect(unpacked.assets.get("img.png")).toEqual(pngBytes);
    expect(verifyBundleChecksums(unpacked)).toEqual([]);

    const nonEmptyDirZip = zipSync({
      "manifest.json": strToU8(
        JSON.stringify({
          format: WORKFLOW_BUNDLE_FORMAT,
          version: WORKFLOW_BUNDLE_VERSION,
          created_at: "",
          workflows: [{ file: "workflows/flow.json", name: "Flow" }],
          assets: []
        })
      ),
      "workflows/flow.json": strToU8(JSON.stringify(minimalWorkflow("Flow"))),
      "assets/": new Uint8Array([1])
    });

    expect(() => unpackWorkflowBundle(nonEmptyDirZip)).toThrow(
      /Invalid bundle asset path: assets\//
    );
  });
});
