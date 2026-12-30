import { describe, expect, it, vi } from "vitest";
import { DocumentForbiddenError, DocumentNotFoundError } from "@nodetool-ai/document-client";
import { shortResourceId } from "@nodetool-ai/protocol";
import { createMemoryHost } from "../src/index.js";

describe("memory media and notifications", () => {
  it("keeps a replaced blob until its last view releases it", async () => {
    const seed = { id: "art", name: "Initial", file: new Blob(["seed"]) };
    const host = createMemoryHost({ media: [seed] });
    const url = await host.media.resolve("asset://art");
    const bytes = await host.media.readBytes({ asset_id: "art" });
    expect(new TextDecoder().decode(bytes)).toBe("seed");
    expect(url).toMatch(/^blob:/);
    if (!url) {
      throw new Error("Missing seed URL");
    }
    expect(await (await fetch(url)).text()).toBe("seed");
    const second = await host.media.resolve({ asset_id: "art" });
    expect(second).toBe(url);
    const expectedUpdatedAt = (await host.media.get(seed.id)).updated_at;
    if (!expectedUpdatedAt) {
      throw new Error("Missing asset revision");
    }
    const row = await host.media.replace(seed.id, new Blob(["after"]), { expectedUpdatedAt });
    expect(row.updated_at).not.toBe(expectedUpdatedAt);
    await expect(host.media.replace(seed.id, new Blob(["stale"]), { expectedUpdatedAt }))
      .rejects.toMatchObject({ conflictCode: "revision_conflict" });
    expect(await host.media.get(seed.id)).toEqual(row);
    expect(new TextDecoder().decode(await host.media.readBytes("asset://art"))).toBe("after");
    host.media.release?.(url);
    expect(await (await fetch(url)).text()).toBe("seed");
    host.media.release?.(url);
    await expect(fetch(url)).rejects.toThrow();
    const replacement = await host.media.resolve({ asset_id: seed.id });
    expect(row.get_url).toBe(replacement);
    expect(replacement).not.toBe(url);
    host.dispose();
    await expect(fetch(String(replacement))).rejects.toThrow();
  });

  it("requires a revision and honors cancellation before replacing a file", async () => {
    const host = createMemoryHost({ media: [{ id: "art", name: "Art", file: new Blob(["seed"]) }] });
    try {
      const before = await host.media.get("art");
      await expect(host.media.replace("art", new Blob(), { expectedUpdatedAt: "" })).rejects.toThrow(/revision/i);
      await expect(host.media.replace("art", new Blob(), {
        expectedUpdatedAt: before.updated_at ?? "", signal: AbortSignal.abort()
      })).rejects.toMatchObject({ name: "AbortError" });
      expect(await host.media.get("art")).toEqual(before);
    } finally {
      host.dispose();
    }
  });

  it("falls back to a locator URI without turning an unavailable ID into a URL", async () => {
    const file = new Blob(["art"]);
    const host = createMemoryHost({ media: [{ id: "art", name: "Art", file }] });
    expect(await host.media.resolve({ asset_id: "missing" })).toBeNull();
    expect(await host.media.resolve("a".repeat(32))).toBeNull();
    const locator = { asset_id: "missing", uri: "asset://art" };
    expect(await host.media.resolve(locator)).toBe((await host.media.get("art")).get_url);
    expect(new TextDecoder().decode(await host.media.readBytes(locator))).toBe("art");
    expect(await host.media.resolve({ ...locator, uri: "/preview.jpg" })).toBe("/preview.jpg");
    host.dispose();
  });

  it("uploads and searches in host scope, preserves full IDs and supports abort", async () => {
    const host = createMemoryHost({ userId: "owner", projectId: "project" });
    const asset = await host.media.upload(new File(["image"], "ArT.png", { type: "image/png" }));
    expect(asset).toMatchObject({ name: "ArT.png", content_type: "image/png", size: 5, project_id: "project" });
    const short = shortResourceId(asset.id);
    expect(await host.media.get(short)).toEqual(asset);
    expect(await host.media.search("art")).toEqual([asset]);
    expect(await host.media.resolve({ uri: `asset://${short}.png` })).toBe(asset.get_url);
    expect(await host.media.resolve("asset://missing")).toBeNull();
    await expect(host.media.get("missing")).rejects.toBeInstanceOf(DocumentNotFoundError);
    await expect(host.media.readBytes("https://example.org/no-network")).rejects.toBeInstanceOf(DocumentNotFoundError);
    await expect(host.media.search("", AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    const view = createMemoryHost({ readOnly: true });
    await expect(view.media.upload(new File([], "x"))).rejects.toBeInstanceOf(DocumentForbiddenError);
    view.dispose();
    host.dispose();
  });

  it("captures actions and errors in the right host", () => {
    const host = createMemoryHost();
    const sibling = createMemoryHost();
    const onClick = vi.fn();
    const error = new Error("Save failed");
    host.notify.notify({ severity: "warning", message: "Retry", action: { label: "Retry", onClick } });
    host.notify.reportError(error, "script");
    host.notifications[0].action?.onClick();
    expect(onClick).toHaveBeenCalledOnce();
    expect(host.errors).toEqual([{ error, context: "script" }]);
    expect(sibling.notifications).toEqual([]);
    expect(sibling.errors).toEqual([]);
    host.dispose();
    sibling.dispose();
  });
});
