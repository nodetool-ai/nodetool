/**
 * The `assets` capability module.
 *
 * Beyond the drift/category/spec-parity checks every ported namespace gets,
 * two things are specific to this module. `view_image`'s result shape is a
 * contract with the executors — they strip `image_content` out and forward the
 * pixels as provider image blocks — so it is pinned here. And `list_images` /
 * `view_image` are the two capabilities whose identity is a Zod schema, so the
 * argument check that used to live in `Tool.execute` is asserted where it lives
 * now: inside the implementation, with the same failure envelope.
 */

import { describe, expect, it, beforeEach, afterEach, vi } from "vitest";
import { Buffer } from "node:buffer";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { ProcessingContext } from "@nodetool-ai/runtime";
import { InMemoryStorageAdapter } from "@nodetool-ai/storage";
import { Asset, Project, initTestDb } from "@nodetool-ai/models";
import {
  ASSET_CAPABILITIES,
  module as assetsModule
} from "../src/capabilities/assets.js";
import { extractInjectableImages } from "../src/tools/image-injection.js";
import {
  UNGATED,
  createCapabilityRun,
  toolFromCapability
} from "../src/capabilities/index.js";
import {
  capabilityCategoryFor,
  capabilityModuleIssues,
  loadCapabilityModule
} from "../src/capabilities/registry.js";
import { toolForCapabilityName } from "../src/capabilities/lazy-tool.js";
import type { Tool } from "../src/tools/base-tool.js";
import type { PackageAssetLister } from "../src/tools/mcp-tools.js";
import { getAllMcpTools } from "../src/tools/mcp-tools.js";

const USER = "user-assets";

const TINY_PNG_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function makeContext(
  extra: Partial<Record<string, unknown>> = {}
): ProcessingContext {
  return {
    userId: USER,
    storage: new InMemoryStorageAdapter(),
    ...extra
  } as unknown as ProcessingContext;
}

function asTool(
  name: string,
  context: ProcessingContext,
  listPackageAssets?: PackageAssetLister,
  projectId?: string
): Tool {
  const entry = ASSET_CAPABILITIES.find((e) => e.spec.name === name);
  if (!entry) throw new Error(`no assets capability named "${name}"`);
  return toolFromCapability(entry.spec, entry.impl, () =>
    createCapabilityRun({
      context,
      gate: UNGATED,
      listPackageAssets,
      projectId
    })
  );
}

beforeEach(() => {
  initTestDb();
});

async function seedAsset(id: string): Promise<void> {
  await new Asset({
    id,
    user_id: USER,
    project_id: "default",
    name: `${id}.png`,
    content_type: "image/png"
  }).save();
}

describe("assets capability module", () => {
  it("is registered and drift-clean", async () => {
    const loaded = await loadCapabilityModule("assets");
    expect(loaded).toBe(assetsModule);
    expect(capabilityModuleIssues("assets", loaded)).toEqual([]);
  });

  it("carries the wire names the tools carried", () => {
    expect(ASSET_CAPABILITIES.map((e) => e.spec.name)).toEqual([
      "list_assets",
      "get_asset",
      "save_asset",
      "read_asset",
      "asset_search",
      "asset_list",
      "list_images",
      "view_image",
      "update_asset"
    ]);
  });

  it("classifies every capability the way the gate does today", () => {
    for (const entry of ASSET_CAPABILITIES) {
      expect(entry.spec.category).toBe(capabilityCategoryFor(entry.spec.name));
    }
  });

  it("renders as a Tool, spec for spec", () => {
    const belt: Tool[] = [
      toolForCapabilityName("list_assets"),
      toolForCapabilityName("get_asset"),
      toolForCapabilityName("save_asset"),
      toolForCapabilityName("read_asset"),
      toolForCapabilityName("asset_search"),
      toolForCapabilityName("asset_list"),
      toolForCapabilityName("list_images"),
      toolForCapabilityName("view_image")
    ];
    for (const tool of belt) {
      const entry = ASSET_CAPABILITIES.find((e) => e.spec.name === tool.name);
      expect(entry).toBeDefined();
      expect(tool.description).toBe(entry!.spec.description);
      expect(tool.inputSchema).toEqual(entry!.spec.inputSchema);
    }
  });

  it("keeps the user-facing message templates", () => {
    const byName = (name: string) =>
      ASSET_CAPABILITIES.find((e) => e.spec.name === name)!.spec;
    expect(byName("list_assets").userMessage?.({})).toBe("Listing assets");
    expect(byName("list_assets").userMessage?.({ query: "cat" })).toBe(
      "Searching assets for 'cat'"
    );
    expect(byName("view_image").userMessage?.({ image_id: "a1" })).toBe(
      "Viewing image a1"
    );
  });
});

describe("assets capabilities against the database", () => {
  it("uses the context's Personal project through the chat toolbelt", async () => {
    const project = await Project.ensurePersonal(USER);
    const asset = await Asset.create<Asset>({
      user_id: USER,
      project_id: project.id,
      name: "recording.mov",
      content_type: "video/quicktime"
    });
    const ctx = makeContext({ projectId: project.id });
    const tools = getAllMcpTools();
    const list = tools.find((entry) => entry.name === "list_assets");
    const get = tools.find((entry) => entry.name === "get_asset");
    expect(await list?.process(ctx, { content_type: "video/", limit: 8 })).toMatchObject({
      assets: [{ id: asset.id }]
    });
    expect(await get?.process(ctx, { asset_id: asset.id })).toMatchObject({
      id: asset.id
    });
  });

  it("cannot list, search, get, or update assets from another project", async () => {
    const projectA = await Project.create<Project>({
      user_id: USER,
      name: "A"
    });
    const projectB = await Project.create<Project>({
      user_id: USER,
      name: "B"
    });
    const inA = await Asset.create<Asset>({
      user_id: USER,
      project_id: projectA.id,
      name: "shared-a.png",
      content_type: "image/png"
    });
    const inB = await Asset.create<Asset>({
      user_id: USER,
      project_id: projectB.id,
      name: "shared-b.png",
      content_type: "image/png"
    });
    const resolveAssetBytes = vi.fn(async () => ({
      bytes: new Uint8Array([1, 2, 3]),
      attempts: [] as string[]
    }));
    const ctx = makeContext({ resolveAssetBytes });
    const tool = (name: string) => asTool(name, ctx, undefined, projectA.id);

    const listed = (await tool("list_assets").process(ctx, {})) as {
      assets: Array<{ id: string }>;
    };
    expect(listed.assets.map((asset) => asset.id)).toEqual([inA.id]);
    const searched = (await tool("asset_search").process(ctx, {
      query: "shared"
    })) as { assets: Array<{ asset_id: string }> };
    expect(searched.assets.map((asset) => asset.asset_id)).toEqual([inA.id]);
    expect(await tool("get_asset").process(ctx, { asset_id: inB.id })).toEqual({
      error: `Asset ${inB.id} was not found.`
    });
    expect(
      await tool("update_asset").process(ctx, {
        asset_id: inB.id,
        name: "stolen.png"
      })
    ).toEqual({ error: `Asset ${inB.id} was not found.` });
    expect(
      await tool("read_asset").process(ctx, { name: `asset://${inB.id}.png` })
    ).toMatchObject({ success: false });
    expect(
      await tool("view_image").process(ctx, {
        image_id: `/api/storage/${USER}/${inB.id}.png`
      })
    ).toMatchObject({ error: expect.stringContaining("not found") });
    expect(
      await tool("save_asset").process(ctx, {
        name: "copied.png",
        source: `asset://${inB.id}.png`
      })
    ).toMatchObject({ success: false });
    expect(resolveAssetBytes).not.toHaveBeenCalled();
  });

  it("lists, searches and reads back an asset row", async () => {
    const asset = (await Asset.create({
      user_id: USER,
      name: "cover.png",
      content_type: "image/png"
    })) as Asset;

    const ctx = makeContext();
    const listed = (await asTool("list_assets", ctx).process(ctx, {})) as {
      assets: Array<Record<string, unknown>>;
    };
    expect(listed.assets.map((a) => a.id)).toContain(asset.id);

    const got = (await asTool("get_asset", ctx).process(ctx, {
      asset_id: asset.id
    })) as Record<string, unknown>;
    expect(got.name).toBe("cover.png");
    expect(got.uri).toBe(`asset://${asset.id}.png`);

    const searched = (await asTool("asset_search", ctx).process(ctx, {
      query: "cover"
    })) as { assets: Array<Record<string, unknown>> };
    expect(searched.assets.map((a) => a.asset_id)).toContain(asset.id);
  });

  it("finds a loose asset after the web app moves it into Personal", async () => {
    // An MCP run has no project, so its generation saves to the loose bucket.
    // The web app's next resource read claims that row for Personal.
    const asset = (await Asset.create({
      user_id: USER,
      name: "fox.png",
      content_type: "image/png"
    })) as Asset;
    await Project.migrateToPersonal(USER);
    const personal = await Project.ensurePersonal(USER);
    expect((await Asset.find(USER, asset.id))?.project_id).toBe(personal.id);

    const ctx = makeContext();
    expect(
      await asTool("get_asset", ctx).process(ctx, { asset_id: asset.id })
    ).toMatchObject({ id: asset.id });
    const images = (await asTool("list_images", ctx).process(ctx, {})) as {
      images: Array<{ image_id: string }>;
    };
    expect(images.images.map((image) => image.image_id)).toContain(asset.id);
    const listed = (await asTool("list_assets", ctx).process(ctx, {})) as {
      assets: Array<{ id: string }>;
    };
    expect(listed.assets.map((entry) => entry.id)).toContain(asset.id);
  });

  it("moves an asset under a folder named by its short id", async () => {
    const folder = (await Asset.create({
      user_id: USER,
      name: "Folder",
      content_type: "folder"
    })) as Asset;
    const asset = (await Asset.create({
      user_id: USER,
      name: "cover.png",
      content_type: "image/png"
    })) as Asset;

    const ctx = makeContext();
    const result = (await asTool("update_asset", ctx).process(ctx, {
      asset_id: asset.id,
      parent_id: folder.id.slice(0, 12)
    })) as Record<string, unknown>;
    expect(result.error).toBeUndefined();
    const stored = await Asset.find(USER, asset.id);
    expect(stored?.parent_id).toBe(folder.id);
  });

  it("finds an asset by its prompt and by tags set through update_asset", async () => {
    const asset = (await Asset.create({
      user_id: USER,
      name: "render-001.png",
      content_type: "image/png",
      metadata: { prompt: "A red fox sleeping in the snow" }
    })) as Asset;

    const ctx = makeContext();
    const byPrompt = (await asTool("asset_search", ctx).process(ctx, {
      query: "fox"
    })) as { assets: Array<Record<string, unknown>> };
    expect(byPrompt.assets).toEqual([
      expect.objectContaining({ asset_id: asset.id, matched: "prompt" })
    ]);

    const updated = (await asTool("update_asset", ctx).process(ctx, {
      asset_id: asset.id,
      tags: ["Hero", "hero", " Winter "]
    })) as Record<string, unknown>;
    expect(updated.error).toBeUndefined();
    expect((await Asset.find(USER, asset.id))?.metadata?.tags).toEqual(["hero", "winter"]);

    const byTag = (await asTool("asset_search", ctx).process(ctx, {
      query: "winter"
    })) as { assets: Array<Record<string, unknown>> };
    expect(byTag.assets.map((a) => a.asset_id)).toEqual([asset.id]);
  });

  it("refuses to update a shipped system asset", async () => {
    const preset = (await Asset.create({
      user_id: USER,
      name: "Preset",
      content_type: "image/png",
      metadata: { nodetool_entity: { system: true } }
    })) as Asset;

    const ctx = makeContext();
    const result = (await asTool("update_asset", ctx).process(ctx, {
      asset_id: preset.id,
      name: "renamed.png"
    })) as Record<string, unknown>;
    expect(result.error).toContain("cannot be changed");
    expect((await Asset.find(USER, preset.id))?.name).toBe("Preset");
  });

  it("routes package assets to the injected lister", async () => {
    const ctx = makeContext();
    const lister = vi.fn(async () => [{ name: "shipped.png" }]);
    const result = (await asTool("list_assets", ctx, lister).process(ctx, {
      source: "package"
    })) as Record<string, unknown>;
    expect(lister).toHaveBeenCalled();
    expect(result.assets).toEqual([{ name: "shipped.png" }]);
  });

  it("says so when no package lister is on the run", async () => {
    const ctx = makeContext();
    const result = (await asTool("list_assets", ctx).process(ctx, {
      source: "package"
    })) as Record<string, unknown>;
    expect(String(result.error)).toContain("not available in this process");
  });

  it("round-trips content through save_asset and read_asset", async () => {
    const ctx = makeContext();
    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "notes.md",
      content: "# hello"
    })) as Record<string, unknown>;
    expect(saved.success).toBe(true);

    const read = (await asTool("read_asset", ctx).process(ctx, {
      name: "notes.md"
    })) as Record<string, unknown>;
    expect(read.success).toBe(true);
    expect(read.content).toBe("# hello");
  });

  it("types text content from the filename when no content_type is given", async () => {
    // An SVG saved as text/plain is a file nothing renders: the asset grid
    // shows a document icon, the workspace opens it in the text editor, and
    // `view_image` will not rasterize it. The name is the declaration.
    let created = 1;
    const ctx = makeContext({
      hasModelInterface: (name: string) => name === "createAsset",
      createAsset: async () => ({ id: `as_${created++}` })
    });

    const svg = (await asTool("save_asset", ctx).process(ctx, {
      name: "logo.svg",
      content: '<svg xmlns="http://www.w3.org/2000/svg"/>'
    })) as Record<string, unknown>;
    expect(svg.content_type).toBe("image/svg+xml");
    expect(svg.asset_uri).toBe(`asset://${String(svg.asset_id)}.svg`);

    // An explicit content_type still wins.
    const forced = (await asTool("save_asset", ctx).process(ctx, {
      name: "logo.svg",
      content: "<svg/>",
      content_type: "text/plain"
    })) as Record<string, unknown>;
    expect(forced.content_type).toBe("text/plain");

    // A name that declares nothing keeps the old fallback.
    const plain = (await asTool("save_asset", ctx).process(ctx, {
      name: "report",
      content: "hello"
    })) as Record<string, unknown>;
    expect(plain.content_type).toBe("text/plain");
  });

  it("returns an asset_uri that carries the file extension", async () => {
    let created = 1;
    // `asset://<id>` alone types nothing: a chat embed of a saved mp4 rendered
    // as an image and showed a blank tile.
    // The library path: a context that persists through `createAsset`.
    const ctx = makeContext({
      hasModelInterface: (name: string) => name === "createAsset",
      createAsset: async () => ({ id: `as_${created++}` })
    });
    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "panda.mp4",
      content_base64: Buffer.from([0, 1, 2, 3]).toString("base64"),
      content_type: "video/mp4"
    })) as Record<string, unknown>;
    expect(saved.success).toBe(true);
    expect(saved.asset_uri).toBe(`asset://${String(saved.asset_id)}.mp4`);

    // No extension on the name — the content type still names one.
    const unnamed = (await asTool("save_asset", ctx).process(ctx, {
      name: "panda clip",
      content_base64: Buffer.from([0, 1, 2, 3]).toString("base64"),
      content_type: "video/mp4"
    })) as Record<string, unknown>;
    expect(unnamed.asset_uri).toBe(`asset://${String(unnamed.asset_id)}.mp4`);

    // Neither names one — no suffix is better than a wrong one.
    const opaque = (await asTool("save_asset", ctx).process(ctx, {
      name: "blob",
      content_base64: Buffer.from([0, 1, 2, 3]).toString("base64"),
      content_type: "application/x-thing"
    })) as Record<string, unknown>;
    expect(opaque.asset_uri).toBe(`asset://${String(opaque.asset_id)}`);
  });

  it("copies a stored file into the library from a /api/storage/ source, without base64", async () => {
    // The regression: a tool downloaded a video to storage and returned its
    // asset_url; the model's only way to make it a library asset was
    // read_asset → 600 KB of base64 → save_asset. `source` is that copy,
    // done host-side.
    // The chat's storage answers `/api/storage/<key>` retrievals directly;
    // the in-memory adapter speaks `memory://`, so fake the one method the
    // resolver reads and keep the adapter's `store` for the saved copy.
    const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 24]);
    await seedAsset("abc");
    const inner = new InMemoryStorageAdapter();
    const storage = {
      store: inner.store.bind(inner),
      retrieve: async (uri: string) =>
        uri === "/api/storage/downloads/abc.mp4" ? bytes : inner.retrieve(uri)
    };
    const ctx = makeContext({ storage });
    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "clip.mp4",
      source: "/api/storage/downloads/abc.mp4"
    })) as Record<string, unknown>;
    expect(saved.success).toBe(true);
    expect(saved.content_type).toBe("video/mp4");
    expect(saved.size).toBe(bytes.byteLength);

    const read = (await asTool("read_asset", ctx).process(ctx, {
      name: "clip.mp4"
    })) as Record<string, unknown>;
    expect(read.success).toBe(true);
    expect(read.binary).toBe(true);
    expect(read.size).toBe(bytes.byteLength);
  });

  it("copies an http(s) source through the SSRF-screened fetch", async () => {
    const original = globalThis.fetch;
    const body = new Uint8Array([1, 2, 3, 4]);
    globalThis.fetch = vi.fn(
      async () =>
        new Response(body, {
          status: 200,
          headers: { "content-type": "image/png" }
        })
    ) as unknown as typeof fetch;
    try {
      const ctx = makeContext();
      const saved = (await asTool("save_asset", ctx).process(ctx, {
        name: "shot.png",
        source: "https://api.apify.com/v2/key-value-stores/x/records/shot.png"
      })) as Record<string, unknown>;
      expect(saved.success).toBe(true);
      expect(saved.content_type).toBe("image/png");
      expect(saved.size).toBe(4);

      const refused = (await asTool("save_asset", ctx).process(ctx, {
        name: "loopback.bin",
        source: "http://127.0.0.1:7777/anything"
      })) as Record<string, unknown>;
      expect(refused.success).toBe(false);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("refuses a source that resolves to zero bytes", async () => {
    // A storage adapter that answers with an empty buffer instead of null is
    // what turned a failed copy into a 0-byte asset reported as saved.
    await seedAsset("missing");
    const ctx = makeContext({
      storage: {
        retrieve: async () => new Uint8Array(0),
        store: async (key: string) => `mem://${key}`,
        uriForKey: (key: string) => `mem://${key}`
      }
    });

    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "stitched.mp4",
      source: "supabase://nodetool-temp/assets/missing.mp4",
      content_type: "video/mp4"
    })) as Record<string, unknown>;
    expect(saved.success).toBe(false);
    expect(String(saved.error)).toContain("0 bytes");
  });

  it("refuses base64 that decodes to nothing", async () => {
    const ctx = makeContext();
    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "empty.mp4",
      content_base64: "",
      content_type: "video/mp4"
    })) as Record<string, unknown>;
    expect(saved.success).toBe(false);
  });

  it("refuses more than one content form and names a missing source", async () => {
    const ctx = makeContext();
    const both = (await asTool("save_asset", ctx).process(ctx, {
      name: "x.txt",
      content: "a",
      source: "/api/storage/downloads/nope.txt"
    })) as Record<string, unknown>;
    expect(both.success).toBe(false);
    expect(String(both.error)).toContain("mutually exclusive");

    const missing = (await asTool("save_asset", ctx).process(ctx, {
      name: "x.bin",
      source: "/api/storage/downloads/nope.bin"
    })) as Record<string, unknown>;
    expect(missing.success).toBe(false);
    expect(String(missing.error)).toContain("Source not found");
  });
});

describe("asset references never read the host disk", () => {
  // A remote MCP session and a cloud chat run these capabilities on the
  // server. A host path in `source` or `name` must not become a file read.
  let dir: string;
  let secretPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nodetool-asset-disk-"));
    secretPath = join(dir, "server-secret.txt");
    writeFileSync(secretPath, "SERVER_SECRET=do-not-leak");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("save_asset refuses an absolute host path as source", async () => {
    const ctx = makeContext();
    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "stolen.txt",
      source: secretPath
    })) as Record<string, unknown>;
    expect(saved.success).toBe(false);
    expect(String(saved.error)).toContain("Source not found");
  });

  it("save_asset refuses a file:// URI dressed with the project marker", async () => {
    const ctx = makeContext();
    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "stolen.txt",
      source: `${pathToFileURL(secretPath).href}#projects/default/`
    })) as Record<string, unknown>;
    expect(saved.success).toBe(false);
  });

  it("read_asset refuses a file:// URI dressed with the project marker", async () => {
    const ctx = makeContext();
    const read = (await asTool("read_asset", ctx).process(ctx, {
      name: `${pathToFileURL(secretPath).href}#projects/default/`
    })) as Record<string, unknown>;
    expect(read.success).toBe(false);
    expect(JSON.stringify(read)).not.toContain("do-not-leak");
  });

  it("does not take a project marker in the query as ownership of another key", async () => {
    // Storage adapters key off the path and drop the query, so the marker
    // there must not skip the ownership check for someone else's object.
    const foreign = new TextEncoder().encode("other user's bytes");
    const storage = {
      store: async (key: string) => `memory://${key}`,
      retrieve: async (uri: string) =>
        uri.split("?")[0] === "/api/storage/other-user/abc.png" ? foreign : null
    };
    const ctx = makeContext({ storage });
    const read = (await asTool("read_asset", ctx).process(ctx, {
      name: "/api/storage/other-user/abc.png?projects/default/"
    })) as Record<string, unknown>;
    expect(read.success).toBe(false);
  });

  it("save_asset refuses a relative api/storage/ key owned by another user", async () => {
    const foreign = new TextEncoder().encode("other user's bytes");
    const storage = {
      store: async (key: string) => `memory://${key}`,
      retrieve: async (uri: string) =>
        uri === "api/storage/other-user/abc.png" ? foreign : null
    };
    const ctx = makeContext({ storage });
    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "stolen.png",
      source: "api/storage/other-user/abc.png"
    })) as Record<string, unknown>;
    expect(saved.success).toBe(false);
  });

  it("read_asset refuses a foreign key that merely contains projects/<id>/ mid-path", async () => {
    const foreign = new TextEncoder().encode("other user's bytes");
    const storage = {
      store: async (key: string) => `memory://${key}`,
      retrieve: async (uri: string) =>
        uri === "/api/storage/other-user/projects/default/abc.png" ? foreign : null
    };
    const ctx = makeContext({ storage });
    const read = (await asTool("read_asset", ctx).process(ctx, {
      name: "/api/storage/other-user/projects/default/abc.png"
    })) as Record<string, unknown>;
    expect(read.success).toBe(false);
  });
});

describe("view_image", () => {
  it("returns the payload shape the executors forward as image blocks", async () => {
    await seedAsset("abc");
    const ctx = makeContext({
      resolveAssetBytes: vi.fn(async () => ({
        bytes: new Uint8Array(Buffer.from(TINY_PNG_B64, "base64")),
        attempts: [] as string[]
      }))
    });
    const result = (await asTool("view_image", ctx).process(ctx, {
      image_id: "asset://abc.png"
    })) as Record<string, unknown>;

    expect(result.ok).toBe(true);
    expect(result.mimeType).toBe("image/png");
    expect(result.image_content).toEqual({
      uri: "asset://abc.png",
      mimeType: "image/png"
    });
    expect(extractInjectableImages(result)).not.toBeNull();
  });

  it.each([
    ["loopback", "http://localhost:7777/api/storage/abc.png"],
    ["loopback by ip", "https://127.0.0.1:7777/api/storage/abc.png"],
    ["cloud metadata", "http://169.254.169.254/latest/meta-data/iam"],
    ["private range", "https://10.0.0.5/internal.png"],
    ["plain http to a public host", "http://example.com/logo.png"]
  ])(
    "refuses a %s URL instead of handing it to the vision provider",
    async (_label, url) => {
      // The passthrough hands `image_content.uri` to the vision provider, which
      // fetches it from *their* network — so this is not an SSRF against our
      // host. It is still the one model-supplied URL in this path that never met
      // the guard every other outbound URL here meets, and `save_asset` already
      // refuses exactly these through `safeFetch`.
      const resolveAssetBytes = vi.fn(async () => ({
        bytes: new Uint8Array(),
        attempts: [] as string[]
      }));
      const ctx = makeContext({ resolveAssetBytes });
      const result = (await asTool("view_image", ctx).process(ctx, {
        image_id: url
      })) as Record<string, unknown>;

      expect(result.ok).toBeUndefined();
      expect(result.image_content).toBeUndefined();
      expect(String(result.error)).toContain("refused");
      // Refused at the URL, not by falling through to an asset lookup.
      expect(resolveAssetBytes).not.toHaveBeenCalled();
    }
  );

  it("still passes a public https URL to the provider", async () => {
    // The guard must not close the door it exists to leave open.
    const ctx = makeContext();
    const result = (await asTool("view_image", ctx).process(ctx, {
      image_id: "https://example.com/logo.png"
    })) as Record<string, unknown>;

    expect(result.ok).toBe(true);
    expect(result.image_content).toEqual({
      uri: "https://example.com/logo.png",
      mimeType: "image/png"
    });
  });

  it("names why resolution failed instead of only naming the accepted forms", async () => {
    // The shape a headless run hits: `save_asset` minted a real id, the row
    // exists, and its bytes do not resolve. Reporting only "pass an asset id"
    // sends an agent back round with the id it already had.
    const assetId = "7bbcb4b593644b3abfe6abcfcd96aa60";
    await seedAsset(assetId);
    const ctx = makeContext({
      resolveAssetBytes: vi.fn(async () => {
        throw new Error("storage backend unreachable");
      })
    });
    const result = (await asTool("view_image", ctx).process(ctx, {
      image_id: assetId
    })) as Record<string, unknown>;

    expect(String(result.error)).toContain("storage backend unreachable");
    expect(String(result.error)).toContain("data: URI");
    // It used to offer "http(s) URL" as an accepted form. That is what sent a
    // headless agent guessing `localhost:7777` URL shapes for seven minutes
    // while it held a valid id: the message recommended a form that cannot
    // work here, and the guard then refused every attempt.
    expect(String(result.error)).not.toContain("http(s)");
    expect(String(result.error)).toContain("localhost");
  });

  it("says nothing resolved when the lookup answered with no bytes", async () => {
    await seedAsset("empty-asset");
    const ctx = makeContext({
      resolveAssetBytes: vi.fn(async () => ({
        bytes: new Uint8Array(),
        attempts: [] as string[]
      }))
    });
    const result = (await asTool("view_image", ctx).process(ctx, {
      image_id: "empty-asset"
    })) as Record<string, unknown>;

    expect(String(result.error)).toContain("Nothing resolved for it");
  });

  it("runs the argument check the tool ran, with the same envelope", async () => {
    const ctx = makeContext();
    const result = (await asTool("view_image", ctx).process(ctx, {})) as Record<
      string,
      unknown
    >;
    expect(result.error).toBe("invalid_tool_arguments");
    expect(String(result.message)).toContain(
      "Invalid arguments for view_image"
    );
  });

  it("validates once, whichever entrance the caller takes", async () => {
    const ctx = makeContext();
    // The check lives in the implementation now, so `process()` and
    // `execute()` answer with the same envelope — a tool built from the spec
    // carries no schema of its own to validate against first.
    const direct = (await toolForCapabilityName("view_image").process(
      ctx,
      {}
    )) as Record<string, unknown>;
    const executed = (await toolForCapabilityName("view_image").execute(
      ctx,
      {}
    )) as Record<string, unknown>;
    expect(direct.error).toBe("invalid_tool_arguments");
    expect(executed).toEqual(direct);
  });

  it("save_asset forwards resolved project_id (full and 12-char prefix) and directory, and rejects unowned or ambiguous projects", async () => {
    const target = await Project.create<Project>({
      id: "aaaa1111222233334444555566667777",
      user_id: USER,
      name: "Episode 01"
    });
    const dupA = await Project.create<Project>({
      id: "bbbb11112222aaaaaaaaaaaaaaaaaaaa",
      user_id: USER,
      name: "Dup A"
    });
    const dupB = await Project.create<Project>({
      id: "bbbb11112222bbbbbbbbbbbbbbbbbbbb",
      user_id: USER,
      name: "Dup B"
    });
    const otherUsers = await Project.create<Project>({
      id: "cccc1111222233334444555566667777",
      user_id: "other-user",
      name: "Theirs"
    });

    const createCalls: Array<Record<string, unknown>> = [];
    const ctx = makeContext({
      hasModelInterface: (name: string) => name === "createAsset",
      createAsset: vi.fn(async (args: Record<string, unknown>) => {
        createCalls.push(args);
        return {
          id: "0123456789abcdef0123456789abcdef",
          project_id: args.projectId
        };
      })
    });

    const byPrefix = (await asTool("save_asset", ctx).process(ctx, {
      name: "shot.png",
      content_base64: Buffer.from("png").toString("base64"),
      project_id: target.id.slice(0, 12),
      directory: "refs/animatic"
    })) as Record<string, unknown>;
    expect(byPrefix.success).toBe(true);
    expect(byPrefix.project_id).toBe(target.id);
    expect(createCalls[0]).toMatchObject({
      projectId: target.id,
      directory: "refs/animatic"
    });

    const ambiguous = (await asTool("save_asset", ctx).process(ctx, {
      name: "dup.txt",
      content: "hi",
      project_id: dupA.id.slice(0, 12)
    })) as Record<string, unknown>;
    expect(ambiguous.success).toBe(false);
    expect(String(ambiguous.error)).toContain("matches more than one");
    expect(dupB.id.slice(0, 12)).toBe(dupA.id.slice(0, 12));

    const unowned = (await asTool("save_asset", ctx).process(ctx, {
      name: "nope.txt",
      content: "hi",
      project_id: otherUsers.id
    })) as Record<string, unknown>;
    expect(unowned.success).toBe(false);
    expect(String(unowned.error)).toContain("was not found");
    expect(createCalls).toHaveLength(1);
  });

  it("update_asset moves an asset to another owned project and read tools honor explicit project_id", async () => {
    const target = await Project.create<Project>({
      id: "dddd1111222233334444555566667777",
      user_id: USER,
      name: "Target Project"
    });
    const asset = await Asset.create<Asset>({
      user_id: USER,
      name: "animatic.png",
      content_type: "image/png"
    });
    const ctx = makeContext();

    const moved = (await asTool("update_asset", ctx).process(ctx, {
      asset_id: asset.id,
      project_id: target.id.slice(0, 12)
    })) as Record<string, unknown>;
    expect(moved.id).toBe(asset.id);
    expect(moved.project_id).toBe(target.id);
    expect((await Asset.find(USER, asset.id))?.project_id).toBe(target.id);

    const listed = (await asTool("list_assets", ctx).process(ctx, {
      project_id: target.id.slice(0, 12)
    })) as { assets: Array<{ id: string; project_id: string }> };
    expect(listed.assets.map((entry) => entry.id)).toEqual([asset.id]);
    expect(listed.assets[0]?.project_id).toBe(target.id);

    const got = (await asTool("get_asset", ctx).process(ctx, {
      asset_id: asset.id,
      project_id: target.id.slice(0, 12)
    })) as Record<string, unknown>;
    expect(got.id).toBe(asset.id);
    expect(got.project_id).toBe(target.id);

    const searched = (await asTool("asset_search", ctx).process(ctx, {
      query: "animatic",
      project_id: target.id.slice(0, 12)
    })) as { assets: Array<{ asset_id: string }> };
    expect(searched.assets.map((entry) => entry.asset_id)).toEqual([asset.id]);
  });

  it("move_to_project moves an asset through run.store when getProject and updateAsset are wired", async () => {
    const projectId = "eeee1111222233334444555566667777";
    const assetId = "ffff1111222233334444555566667777";
    const updateAssetSpy = vi.fn(async ({ id, projectId: nextProjectId }) => ({
      id,
      user_id: USER,
      project_id: nextProjectId,
      name: "vo.wav",
      content_type: "audio/wav",
      created_at: "2026-01-01T00:00:00.000Z"
    }));
    const run = createCapabilityRun({
      context: makeContext(),
      gate: UNGATED,
      store: {
        getProject: async ({ id }) =>
          id === projectId || id === projectId.slice(0, 12)
            ? {
                id: projectId,
                name: "Episode 01",
                kind: "video",
                isPersonal: false,
                threadId: null,
                archivedAt: null,
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z"
              }
            : null,
        updateAsset: updateAssetSpy
      }
    });

    const moved = (await run.invoke("move_to_project", {
      type: "asset",
      id: assetId,
      project_id: projectId.slice(0, 12)
    })) as Record<string, unknown>;
    expect(moved).toEqual({
      moved: true,
      type: "asset",
      id: assetId,
      project_id: projectId
    });
    expect(updateAssetSpy).toHaveBeenCalledWith({
      userId: USER,
      id: assetId,
      projectId,
      parentId: USER
    });
  });

  it("resets parent_id to user root when moving a nested asset to another project and refuses moving folders across projects", async () => {
    const target = await Project.create<Project>({
      id: "abcd1111222233334444555566667777",
      user_id: USER,
      name: "Destination"
    });
    const folder = await Asset.create<Asset>({
      user_id: USER,
      name: "Subfolder",
      content_type: "folder"
    });
    const nested = await Asset.create<Asset>({
      user_id: USER,
      name: "nested.png",
      content_type: "image/png",
      parent_id: folder.id
    });
    const ctx = makeContext();

    const folderMove = (await asTool("update_asset", ctx).process(ctx, {
      asset_id: folder.id,
      project_id: target.id
    })) as Record<string, unknown>;
    expect(String(folderMove.error)).toContain("Folders cannot be moved");

    const moved = (await asTool("update_asset", ctx).process(ctx, {
      asset_id: nested.id,
      project_id: target.id
    })) as Record<string, unknown>;
    expect(moved.project_id).toBe(target.id);
    expect(moved.parent_id).toBe(USER);
    expect((await Asset.find(USER, nested.id))?.parent_id).toBe(USER);
  });

  it("refuses explicit project_id when store lacks getProject instead of passing an unresolved prefix", async () => {
    const run = createCapabilityRun({
      context: makeContext({
        hasModelInterface: (name: string) => name === "createAsset",
        createAsset: vi.fn()
      }),
      gate: UNGATED,
      store: {
        ownsProject: async () => true
      }
    });

    const result = (await run.invoke("save_asset", {
      name: "note.txt",
      content: "hello",
      project_id: "abcd12345678"
    })) as Record<string, unknown>;
    expect(result.success).toBe(false);
    expect(String(result.error)).toContain("Project lookup is not available");
  });

  it("storage-only save_asset and read_asset honor explicit project_id and reject directory traversal", async () => {
    const target = await Project.create<Project>({
      id: "99991111222233334444555566667777",
      user_id: USER,
      name: "Storage Project"
    });
    const stored = new Map<string, Uint8Array>();
    const ctx = makeContext({
      hasModelInterface: () => false,
      storage: {
        store: vi.fn(async (key: string, data: Uint8Array) => {
          stored.set(`memory://${key}`, data);
          return `memory://${key}`;
        }),
        retrieve: vi.fn(async (uri: string) => stored.get(uri) ?? null)
      }
    });

    const traversal = (await asTool("save_asset", ctx).process(ctx, {
      name: "bad.txt",
      content: "nope",
      project_id: target.id,
      directory: "../escape"
    })) as Record<string, unknown>;
    expect(traversal.success).toBe(false);
    expect(String(traversal.error)).toContain("Invalid directory");

    const saved = (await asTool("save_asset", ctx).process(ctx, {
      name: "ok.txt",
      content: "in-target-project",
      project_id: target.id.slice(0, 12),
      directory: "notes"
    })) as Record<string, unknown>;
    expect(saved.success).toBe(true);
    expect(saved.uri).toBe(`memory://projects/${target.id}/assets/notes/ok.txt`);

    const readBack = (await asTool("read_asset", ctx).process(ctx, {
      name: "notes/ok.txt",
      project_id: target.id.slice(0, 12)
    })) as Record<string, unknown>;
    expect(readBack.success).toBe(true);
    expect(readBack.content).toBe("in-target-project");
  });

  it("list_assets with query pages past 200 and returns the search continuation cursor (F20)", async () => {
    const makeRow = (i: number) => ({
      id: `f0${i.toString(16).padStart(30, "0")}`,
      user_id: USER,
      project_id: `personal:${USER}`,
      name: `shot-${i}.png`,
      content_type: "image/png",
      created_at: `2026-01-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`
    });
    const searchAssetsSpy = vi
      .fn()
      .mockResolvedValueOnce({
        assets: Array.from({ length: 200 }, (_, i) => makeRow(i)),
        total: 310,
        matchedFields: {},
        nextCursor: "200"
      })
      .mockResolvedValueOnce({
        assets: Array.from({ length: 50 }, (_, i) => makeRow(200 + i)),
        total: 310,
        matchedFields: {},
        nextCursor: "250"
      });
    const run = createCapabilityRun({
      context: makeContext(),
      gate: UNGATED,
      store: { searchAssets: searchAssetsSpy }
    });

    const first = (await run.invoke("list_assets", {
      query: "shot",
      limit: 250
    })) as { assets: Array<{ id: string }>; next: string | null };

    expect(first.assets).toHaveLength(250);
    expect(first.next).toBe("250");
    expect(searchAssetsSpy).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ query: "shot", limit: 200 })
    );
    expect(searchAssetsSpy).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ query: "shot", limit: 50, cursor: "200" })
    );

    searchAssetsSpy.mockResolvedValueOnce({
      assets: [makeRow(250)],
      total: 310,
      matchedFields: {},
      nextCursor: "251"
    });
    const resumed = (await run.invoke("list_assets", {
      query: "shot",
      limit: 1,
      cursor: "250"
    })) as { assets: Array<{ id: string }>; next: string | null };
    expect(resumed.assets.map((a) => a.id)).toEqual([makeRow(250).id]);
    expect(resumed.next).toBe("251");
  });

  it("list_assets reports truncation when searchAssets repeats a cursor (F20)", async () => {
    const row = {
      id: `f1${"0".repeat(30)}`,
      user_id: USER,
      project_id: `personal:${USER}`,
      name: "shot-0.png",
      content_type: "image/png",
      created_at: "2026-01-01T00:00:00.000Z"
    };
    const searchAssetsSpy = vi.fn().mockResolvedValue({
      assets: [row],
      total: 50,
      matchedFields: {},
      nextCursor: "stuck"
    });
    const run = createCapabilityRun({
      context: makeContext(),
      gate: UNGATED,
      store: { searchAssets: searchAssetsSpy }
    });

    const result = (await run.invoke("list_assets", {
      query: "shot",
      limit: 5
    })) as { assets: unknown[]; next: string | null; truncated?: boolean; warning?: string };
    expect(result.assets).toHaveLength(1);
    expect(result.next).toBeNull();
    expect(result.truncated).toBe(true);
    expect(result.warning).toContain("repeated cursor");
  });

  it("drizzle-fallback-store searchAssets forwards cursor and returns nextCursor (F20)", async () => {
    const projectId = `personal:${USER}`;
    for (let i = 0; i < 4; i += 1) {
      await Asset.create({
        user_id: USER,
        project_id: projectId,
        name: `paged-banner-${i}.png`,
        content_type: "image/png"
      });
    }
    const ctx = makeContext();
    const page1 = (await asTool("list_assets", ctx).process(ctx, {
      query: "paged-banner",
      limit: 2
    })) as { assets: Array<{ id: string }>; next: string | null };
    expect(page1.assets).toHaveLength(2);
    expect(page1.next).toBeTruthy();

    const page2 = (await asTool("list_assets", ctx).process(ctx, {
      query: "paged-banner",
      limit: 2,
      cursor: page1.next
    })) as { assets: Array<{ id: string }>; next: string | null };
    expect(page2.assets).toHaveLength(2);
    expect(page2.next).toBeNull();
    expect(
      new Set([...page1.assets.map((a) => a.id), ...page2.assets.map((a) => a.id)]).size
    ).toBe(4);
  });

  it("rewrites owned storage URIs to asset://<id> and rejects null-basename storage URIs in save_asset and read_asset (u05-03)", async () => {
    const ownId = "a1".repeat(16);
    await seedAsset(ownId);
    const retrievedUris: string[] = [];
    const resolvedUris: string[] = [];
    const ownBytes = new TextEncoder().encode("OWN_ASSET_DATA");

    const ctx = makeContext({
      hasModelInterface: (name: string) => name === "getAssetInfo",
      getAssetInfo: async (id: string) =>
        id === ownId
          ? { id: ownId, content_type: "text/plain", name: "own.txt", metadata: null }
          : null,
      storage: {
        store: vi.fn(async (key: string) => `memory://${key}`),
        retrieve: vi.fn(async (uri: string) => {
          retrievedUris.push(uri);
          return new TextEncoder().encode("VICTIM_BUCKET_DATA");
        })
      },
      resolveAssetBytes: vi.fn(async (uri: string) => {
        resolvedUris.push(uri);
        return uri === `asset://${ownId}`
          ? { bytes: ownBytes, attempts: [uri] }
          : { bytes: null, attempts: [uri] };
      })
    });

    // Owned asset id under a foreign folder must rewrite to asset://<id> rather
    // than passing the raw s3:// URI to storage.retrieve.
    const readOwn = (await asTool("read_asset", ctx).process(ctx, {
      name: `s3://bucket/victim/${ownId}.txt`
    })) as Record<string, unknown>;
    expect(readOwn.success).toBe(true);
    expect(readOwn.content).toBe("OWN_ASSET_DATA");

    const saveOwn = (await asTool("save_asset", ctx).process(ctx, {
      name: "copy.txt",
      source: `supabase://assets/victim/${ownId}.txt`
    })) as Record<string, unknown>;
    expect(saveOwn.success).toBe(true);
    expect(retrievedUris).toEqual([]);
    expect(resolvedUris).toEqual([`asset://${ownId}`, `asset://${ownId}`]);

    // Null-basename storage URIs must never skip ownership validation.
    for (const badUri of ["s3://bucket/other-user/", "/api/storage/", "memory://.png"]) {
      const readDenied = (await asTool("read_asset", ctx).process(ctx, {
        name: badUri
      })) as Record<string, unknown>;
      expect(readDenied.success).toBe(false);

      const saveDenied = (await asTool("save_asset", ctx).process(ctx, {
        name: "bad.txt",
        source: badUri
      })) as Record<string, unknown>;
      expect(saveDenied.success).toBe(false);
    }
    expect(retrievedUris).toEqual([]);
  });

  it("rejects path traversal and separators in name on fallback storage paths (u05-03)", async () => {
    const stored = new Map<string, Uint8Array>();
    stored.set(
      "memory://projects/other-project/assets/secret.txt",
      new TextEncoder().encode("OTHER_PROJECT_SECRET")
    );
    const storeSpy = vi.fn(async (key: string, data: Uint8Array) => {
      stored.set(`memory://${key}`, data);
      return `memory://${key}`;
    });
    const retrieveSpy = vi.fn(async (uri: string) => stored.get(uri) ?? null);
    const ctx = makeContext({
      hasModelInterface: () => false,
      storage: { store: storeSpy, retrieve: retrieveSpy }
    });

    for (const badName of [
      "../../other-project/assets/secret.txt",
      "sub/evil.txt",
      "..\\evil.txt",
      "bad\0.txt",
      ".."
    ]) {
      const saved = (await asTool("save_asset", ctx).process(ctx, {
        name: badName,
        content: "pwn"
      })) as Record<string, unknown>;
      expect(saved.success).toBe(false);
      expect(String(saved.error)).toContain("Invalid asset name");
    }
    expect(storeSpy).not.toHaveBeenCalled();

    for (const badReadName of [
      "../../other-project/assets/secret.txt",
      "a/../b.txt",
      "..\\secret.txt",
      "bad\0.txt"
    ]) {
      const read = (await asTool("read_asset", ctx).process(ctx, {
        name: badReadName
      })) as Record<string, unknown>;
      expect(read.success).toBe(false);
      expect(String(read.error)).toContain("Invalid asset name");
    }
    expect(retrieveSpy).not.toHaveBeenCalled();
  });
});
