/**
 * The chat turn's context carries the asset interface.
 *
 * Without it `persistOutput` falls back to a workspace file, and the CLI's
 * workspace is the current directory — a generated image landed in whatever
 * folder the chat was started in, with no `asset://` URI behind it.
 */

import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { FileStorageAdapter } from "@nodetool-ai/storage";

const assetsDir = realpathSync(mkdtempSync(join(tmpdir(), "chat-context-assets-")));

const createAssetModelInterface = vi.fn(async () => ({ id: "asset-1" }));
const updateAssetBytesModelInterface = vi.fn(async () => ({
  id: "asset-1",
  content_type: "image/png",
  name: "generated.png",
  metadata: null
}));

vi.mock("@nodetool-ai/asset-services", () => ({
  createAssetModelInterface,
  updateAssetBytesModelInterface,
  textDocumentModelInterfaces: () => ({})
}));
// Asset persistence loads the folder service and live document wiring, which
// the wholesale `models` mock below cannot back.
vi.mock("@nodetool-ai/execution/service", () => ({}));
vi.mock("@nodetool-ai/agents", () => ({
  setDocumentBackendPortResolver: vi.fn()
}));
vi.mock("@nodetool-ai/models", () => ({
  getSecret: vi.fn(async (key: string) =>
    key === "FAL_API_KEY" ? "fal-secret" : null
  )
}));

vi.mock("@nodetool-ai/config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@nodetool-ai/config")>()),
  getDefaultAssetsPath: () => assetsDir
}));

const { createChatContext } = await import("../src/chat-context.js");

describe("createChatContext", () => {
  it("wires asset persistence and the secret store", async () => {
    const context = await createChatContext({ workspaceDir: null });
    expect(context.hasModelInterface("createAsset")).toBe(true);
    await expect(context.getSecret("FAL_API_KEY")).resolves.toBe("fal-secret");
  });

  it("persists through the server's own implementation", async () => {
    const context = await createChatContext({ workspaceDir: null });
    const asset = await context.createAsset({
      name: "generated.png",
      contentType: "image/png",
      content: new Uint8Array([1, 2, 3])
    });
    expect(asset).toMatchObject({ id: "asset-1" });
    expect(createAssetModelInterface).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "1", name: "generated.png" })
    );
  });

  it("reads assets from the local asset store, not a server", async () => {
    // `preview_timeline_frame` saves a sheet, then `view_image` reads it back
    // through this adapter. Without it the read went to port 7777.
    const context = await createChatContext({ workspaceDir: null });
    expect(context.storage).toBeInstanceOf(FileStorageAdapter);
    expect(context.storage).toMatchObject({ rootDir: assetsDir });
  });

  it("attaches the caller's AbortSignal to the ProcessingContext", async () => {
    const controller = new AbortController();
    const context = await createChatContext({
      workspaceDir: null,
      signal: controller.signal
    });
    expect(context.signal).toBe(controller.signal);
    controller.abort();
    expect(context.signal.aborted).toBe(true);
  });
});
