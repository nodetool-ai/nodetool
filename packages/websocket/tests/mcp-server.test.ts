/**
 * The `/mcp` surface: direct tools, capability + sandbox resources,
 * guest-contract instructions, and a session that must be bound to a user.
 */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import sharp from "sharp";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi
} from "vitest";
import {
  MCP_GUEST_CONTRACT,
  MCP_SANDBOX_ASSET_SNIPPET,
  MCP_SANDBOX_PROBE_SNIPPET,
  PROVIDER_TOOL_NAMES,
  loadSystemSkills
} from "@nodetool-ai/agents";
import { Asset, Project, Skill, Workspace, initTestDb } from "@nodetool-ai/models";
import {
  DIRECT_TOOL_NAMES,
  SDK_NATIVE_TOOL_REPLACEMENTS
} from "@nodetool-ai/runtime";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MINI_APP_TOOL_NAMES } from "../src/mcp-apps.js";
import {
  classifyForwardFailure,
  closeAllMcpHttpSessions,
  createMcpServer,
  createMcpStdioTransport,
  forwardMcpStdioToLocalServer,
  handleMcpHttpRequest,
  MCP_MAX_SESSIONS,
  MCP_MAX_SESSIONS_PER_USER,
  MCP_SCOPE_REQUIRED_MESSAGE,
  MCP_SESSION_IDLE_TTL_MS,
  mcpHttpSessionCount
} from "../src/mcp-server.js";
import {
  MCP_CAPABILITIES_RESOURCE_URI,
  MCP_SANDBOX_RESOURCE_URI,
  MCP_SKILL_TOOL_NAMES,
  MCP_GENERATION_TOOL_NAMES
} from "../src/mcp-agent-tools.js";

const scope = { userId: "1", source: "stdio-local" as const };

function fakeRendererRegistry() {
  const calls: Array<Record<string, unknown>> = [];
  return {
    calls,
    list: (userId: string) =>
      userId === "1"
        ? [
            {
              renderer_id: "renderer-1",
              user_id: "1",
              ready: true,
              connected: true,
              active: true,
              last_active_at: 1,
              tools: {}
            }
          ]
        : [],
    execute: async (request: {
      userId: string;
      rendererId?: string;
      toolName: string;
      args: Record<string, unknown>;
    }) => {
      const { userId, rendererId, toolName, args } = request;
      calls.push({ userId, rendererId, toolName, args });
      if (userId !== "1" || rendererId === "missing") {
        return { handled: false };
      }
      return {
        handled: true,
        result: { renderer_id: rendererId ?? "renderer-1", ok: true }
      };
    }
  };
}

// The bridged file tools are rooted under the NodeTool data dir, and
// constructing the server creates that directory. Point it at a temp dir so the
// suite never touches the developer's real workspace.
let dataDir: string;
const dataDirEnv = process.platform === "win32" ? "APPDATA" : "XDG_DATA_HOME";
let previousDataDir: string | undefined;

beforeAll(() => {
  previousDataDir = process.env[dataDirEnv];
  dataDir = mkdtempSync(join(tmpdir(), "nodetool-mcp-test-"));
  process.env[dataDirEnv] = dataDir;
});

afterAll(() => {
  if (previousDataDir === undefined) delete process.env[dataDirEnv];
  else process.env[dataDirEnv] = previousDataDir;
  rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(() => {
  initTestDb();
});

/** Initialize a real MCP client against a scoped session. */
async function connectClient(): Promise<Client> {
  const server = createMcpServer({ agentToolsScope: scope });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await Promise.all([
    client.connect(clientTransport),
    server.connect(serverTransport)
  ]);
  return client;
}

function toolNames(server: ReturnType<typeof createMcpServer>): string[] {
  const tools = (
    server as unknown as { _registeredTools: Record<string, unknown> }
  )._registeredTools;
  return Object.keys(tools);
}

function callTool(
  server: ReturnType<typeof createMcpServer>,
  name: string,
  args: Record<string, unknown>
): Promise<{ content: Array<{ text: string }>; isError?: boolean }> {
  const tools = (
    server as unknown as {
      _registeredTools: Record<
        string,
        { handler: (args: Record<string, unknown>) => Promise<unknown> }
      >;
    }
  )._registeredTools;
  return tools[name].handler(args) as Promise<{
    content: Array<{ text: string }>;
    isError?: boolean;
  }>;
}

/** Run one code action and return its observation envelope. */
async function act(
  server: ReturnType<typeof createMcpServer>,
  code: string
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const res = await callTool(server, "execute_code", {
    title: "test action",
    code
  });
  return JSON.parse(res.content[0].text) as {
    ok: boolean;
    result?: unknown;
    error?: string;
  };
}

describe("MCP server surface", () => {
  it("offers pack management only to a local session", () => {
    const local = toolNames(createMcpServer({ agentToolsScope: { userId: "1", source: "stdio-local" } }));
    const loopback = toolNames(createMcpServer({ agentToolsScope: { userId: "1", source: "local-dev-http" }, allowLocalFilePaths: true }));
    const remote = toolNames(createMcpServer({ agentToolsScope: { userId: "1", source: "http-session" } }));
    expect(local).toEqual(expect.arrayContaining(["inspect_packs", "manage_packs"]));
    expect(loopback).toEqual(expect.arrayContaining(["inspect_packs", "manage_packs"]));
    expect(remote).not.toContain("inspect_packs");
    expect(remote).not.toContain("manage_packs");
  });

  it("creates a stdio transport", () => {
    expect(createMcpStdioTransport()).toBeDefined();
  });

  it("registers the action, view_image, and the direct tools no client serves", () => {
    // Derived, not hand-listed: DIRECT_TOOL_NAMES minus the tools an MCP host
    // (Claude Code, ChatGPT) already covers with its own. Pinned as a set so a
    // tool added to either table shows up here as a one-line diff.
    const names = toolNames(createMcpServer({ agentToolsScope: scope }));

    // Transfer tools are direct because they carry bytes across the MCP boundary.
    for (const name of names) {
      if (
        [
          "execute_code",
          "view_image",
          "upload_asset",
          "download_asset",
          "inspect_packs",
          "manage_packs",
          ...MINI_APP_TOOL_NAMES
        ].includes(name)
      )
        continue;
      expect(
        DIRECT_TOOL_NAMES.has(name) ||
          PROVIDER_TOOL_NAMES.has(name) ||
          MCP_SKILL_TOOL_NAMES.has(name) ||
          MCP_GENERATION_TOOL_NAMES.has(name)
      ).toBe(true);
    }
    // The ones this session can actually build are all there. Node discovery
    // needs an injected registry, which this harness has none of, so the
    // promotion correctly leaves those out rather than advertising a tool
    // whose dependency is missing.
    expect(names).toEqual(
      expect.arrayContaining([
        "execute_code",
        "view_image",
        "upload_asset",
        "download_asset",
        "find_model",
        "list_models",
        "list_providers",
        "list_skills",
        "load_skill",
        "list_directory",
        "download_file"
      ])
    );
    // Direct elsewhere, sandbox-only on this mount.
    for (const name of ["http_request", "browser", "todo_write"]) {
      expect(names).not.toContain(name);
    }
  });

  it("offers the provider interface as top-level tools", () => {
    // One tool per provider capability, so a client sees what this install
    // can generate in the tool list rather than only inside the sandbox.
    const names = toolNames(createMcpServer({ agentToolsScope: scope }));
    expect(names).toEqual(
      expect.arrayContaining([
        "list_providers",
        "generate_text",
        "generate_image",
        "edit_image",
        "generate_video",
        "animate_image",
        "generate_video_from_references",
        "generate_speech",
        "generate_music",
        "transcribe_audio",
        "embed_text"
      ])
    );
  });

  it("lists and loads shipped skills through direct MCP tools", async () => {
    const client = await connectClient();
    const listed = await client.callTool({
      name: "list_skills",
      arguments: { query: "workflow" }
    });
    expect(listed.isError).toBeFalsy();
    const { skills } = JSON.parse(listed.content[0].text as string) as {
      skills: Array<{ name: string; system: boolean }>;
    };
    expect(skills).toContainEqual(
      expect.objectContaining({
        name: "nodetool-workflow-builder",
        system: true
      })
    );

    const loaded = await client.callTool({
      name: "load_skill",
      arguments: { name: "nodetool-workflow-builder" }
    });
    expect(loaded.isError).toBeFalsy();
    const skill = JSON.parse(loaded.content[0].text as string) as {
      instructions: string;
    };
    expect(skill.instructions.length).toBeGreaterThan(200);
  });

  it("uploads and downloads asset bytes through direct MCP tools", async () => {
    const client = await connectClient();
    const sourcePath = join(dataDir, "source.bin");
    const outputPath = join(dataDir, "download.bin");
    const bytes = Buffer.from([0, 1, 127, 255]);
    writeFileSync(sourcePath, bytes);
    const upload = await client.callTool({
      name: "upload_asset",
      arguments: { file_path: sourcePath, name: "sample.bin" }
    });
    expect(upload.isError).toBeFalsy();
    const saved = JSON.parse(upload.content[0].text as string) as {
      asset_id: string;
      asset_uri: string;
    };
    expect(saved.asset_uri).toBe(`asset://${saved.asset_id}`);

    const download = await client.callTool({
      name: "download_asset",
      arguments: { asset_id: saved.asset_id }
    });
    // File storage has no public URL, and the bytes never come back inline.
    expect(download.isError).toBe(true);
    expect(JSON.stringify(download.content)).toContain("output_path");
    expect(JSON.stringify(download.content)).not.toContain(
      bytes.toString("base64")
    );

    const toFile = await client.callTool({
      name: "download_asset",
      arguments: {
        asset_id: saved.asset_id.slice(0, 12),
        output_path: outputPath
      }
    });
    expect(toFile.isError).toBeFalsy();
    expect(readFileSync(outputPath)).toEqual(bytes);

    // Parallel downloads into a folder that does not exist yet.
    const frames = join(dataDir, "frames", "nested");
    const parallel = await Promise.all(
      [0, 1, 2, 3, 4].map((i) =>
        client.callTool({
          name: "download_asset",
          arguments: {
            asset_id: saved.asset_id,
            output_path: join(frames, `frame_${i}.bin`)
          }
        })
      )
    );
    expect(parallel.map((result) => result.isError ?? false)).toEqual([
      false, false, false, false, false
    ]);
    expect(readFileSync(join(frames, "frame_4.bin"))).toEqual(bytes);
    await client.close();
  });

  it.each(["stdio-local", "local-dev-http"] as const)(
    "reads a directly uploaded asset from the same %s execute_code session",
    async (source) => {
      const server = createMcpServer({
        agentToolsScope: { userId: "1", source },
        allowLocalFilePaths: true
      });
      const sourcePath = join(dataDir, "film.json");
      writeFileSync(sourcePath, '{"frames":780}');
      const upload = await callTool(server, "upload_asset", {
        file_path: sourcePath,
        name: "film.json"
      });
      expect(upload.isError, JSON.stringify(upload.content)).toBeFalsy();
      const saved = JSON.parse(upload.content[0].text) as { asset_id: string };
      const observation = await act(
        server,
        `const listed = await nodetool.assets.list({ limit: 10 });\n` +
          `const full = await nodetool.assets.read(${JSON.stringify(saved.asset_id)});\n` +
          `const short = await nodetool.assets.read(${JSON.stringify(saved.asset_id.slice(0, 12))});\n` +
          "return { ids: listed.assets.map((asset) => asset.id), full: full.content, short: short.content };"
      );
      expect(observation.ok, observation.error).toBe(true);
      expect(observation.result).toEqual({
        ids: [saved.asset_id],
        full: '{"frames":780}',
        short: '{"frames":780}'
      });
    }
  );

  it.each(["stdio-local", "http-session"] as const)(
    "views a directly uploaded image by short id in a %s session",
    async (source) => {
      const server = createMcpServer({ agentToolsScope: { userId: "1", source } });
      const png = await sharp({
        create: { width: 1, height: 1, channels: 4, background: "#ffffff" }
      })
        .png()
        .toBuffer();
      const upload = await callTool(server, "upload_asset", {
        name: "pixel.png",
        content_type: "image/png",
        content_base64: png.toString("base64")
      });
      expect(upload.isError).toBeFalsy();
      const saved = JSON.parse(upload.content[0].text) as { asset_id: string };
      const viewed = await callTool(server, "view_image", {
        image_id: saved.asset_id.slice(0, 12)
      });
      expect(viewed.isError).toBeFalsy();
      expect(JSON.stringify(viewed.content)).not.toContain('"error"');
    }
  );

  it("records the duration of uploaded audio", async () => {
    const bytes = Buffer.alloc(44 + 8000);
    bytes.write("RIFF", 0);
    bytes.writeUInt32LE(36 + 8000, 4);
    bytes.write("WAVEfmt ", 8);
    bytes.writeUInt32LE(16, 16);
    bytes.writeUInt16LE(1, 20);
    bytes.writeUInt16LE(1, 22);
    bytes.writeUInt32LE(8000, 24);
    bytes.writeUInt32LE(16000, 28);
    bytes.writeUInt16LE(2, 32);
    bytes.writeUInt16LE(16, 34);
    bytes.write("data", 36);
    bytes.writeUInt32LE(8000, 40);
    const client = await connectClient();
    const uploaded = await client.callTool({
      name: "upload_asset",
      arguments: {
        name: "half-second.wav",
        content_type: "audio/wav",
        content_base64: bytes.toString("base64")
      }
    });
    expect(uploaded.isError).toBeFalsy();
    const result = JSON.parse(uploaded.content[0].text as string) as {
      asset_id: string;
    };
    const asset = await Asset.find("1", result.asset_id);
    expect(asset?.duration).toBeCloseTo(0.5, 2);

    const path = join(dataDir, "imported-audio.wav");
    writeFileSync(path, bytes);
    const pathUpload = await client.callTool({
      name: "upload_asset",
      arguments: { file_path: path, name: "Custom soundtrack" }
    });
    expect(pathUpload.isError).toBeFalsy();
    const pathResult = JSON.parse(pathUpload.content[0].text as string) as {
      asset_id: string;
    };
    const pathAsset = await Asset.find("1", pathResult.asset_id);
    expect(pathAsset?.name).toBe("Custom soundtrack");
    expect(pathAsset?.content_type).toBe("audio/wav");
    expect(pathAsset?.duration).toBeCloseTo(0.5, 2);
    await client.close();

    const observation = await act(
      createMcpServer({ agentToolsScope: scope }),
      'import { import_asset } from "@nodetool-ai/sandbox-nodetool/session";\n' +
        `return await import_asset({ path: ${JSON.stringify(path)} });`
    );
    expect(observation.ok, JSON.stringify(observation)).toBe(true);
    expect(observation.result).toMatchObject({
      content_type: "audio/wav",
      duration: 0.5,
      size: bytes.length
    });
  });

  it("infers MP4 and MP3 types from paths when names have no extension", async () => {
    const client = await connectClient();
    for (const [extension, type] of [
      ["mp4", "video/mp4"],
      ["mp3", "audio/mpeg"]
    ]) {
      const filePath = join(dataDir, `source.${extension}`);
      writeFileSync(filePath, Buffer.from("not valid media"));
      const result = await client.callTool({
        name: "upload_asset",
        arguments: { file_path: filePath, name: "Clean loop" }
      });
      expect(result.isError).toBeFalsy();
      const { asset_id } = JSON.parse(result.content[0].text as string) as {
        asset_id: string;
      };
      expect((await Asset.find("1", asset_id))?.content_type).toBe(type);
    }
    await client.close();
  });

  it("accepts base64 uploads and blocks server paths for remote sessions", async () => {
    const server = createMcpServer({
      agentToolsScope: { userId: "2", source: "http-session" }
    });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "remote-test", version: "1.0.0" });
    await Promise.all([
      client.connect(clientTransport),
      server.connect(serverTransport)
    ]);
    const uploaded = await client.callTool({
      name: "upload_asset",
      arguments: {
        name: "remote.txt",
        content_base64: Buffer.from("hello").toString("base64")
      }
    });
    expect(uploaded.isError).toBeFalsy();
    const rejected = await client.callTool({
      name: "upload_asset",
      arguments: { file_path: join(dataDir, "source.bin") }
    });
    expect(rejected.isError).toBe(true);
    const importRejected = await act(
      server,
      'import { import_asset } from "@nodetool-ai/sandbox-nodetool/session";\n' +
        `return await import_asset({ path: ${JSON.stringify(join(dataDir, "source.bin"))} });`
    );
    expect(importRejected.ok).toBe(false);
    expect(importRejected.error).toContain("local MCP connection");
    const saved = JSON.parse(uploaded.content[0].text as string) as {
      asset_id: string;
    };
    const refused = await client.callTool({
      name: "download_asset",
      arguments: {
        asset_id: saved.asset_id,
        output_path: join(dataDir, "remote.bin")
      }
    });
    expect(refused.isError).toBe(true);
    const foreign = await Asset.create<Asset>({
      user_id: "1",
      name: "foreign.bin",
      content_type: "application/octet-stream"
    });
    const denied = await client.callTool({
      name: "download_asset",
      arguments: { asset_id: foreign.id }
    });
    expect(denied.isError).toBe(true);
    await client.close();
  });

  it("exposes renderer tools on the CodeAct belt and scopes calls", async () => {
    const renderer = fakeRendererRegistry();
    const server = createMcpServer({
      agentToolsScope: scope,
      frontendRendererRegistry: renderer
    });
    expect(toolNames(server)).not.toContain("list_renderers");
    const observation = await act(
      server,
      'import { list_renderers } from "@nodetool-ai/sandbox-nodetool/session";\n' +
        'import { ui_switch_tab } from "@nodetool-ai/sandbox-nodetool/ui";\n' +
        "return [await list_renderers(), await ui_switch_tab({ tab_index: 2 })];"
    );
    expect(observation.ok).toBe(true);
    expect(observation.result).toEqual([
      { renderers: [{ renderer_id: "renderer-1", active: true }] },
      { renderer_id: "renderer-1", ok: true }
    ]);
    expect(renderer.calls).toHaveLength(1);
    expect(renderer.calls[0]).toMatchObject({
      userId: "1",
      toolName: "ui_switch_tab",
      args: { tab_index: 2 }
    });
  });

  it("reports an explicitly unavailable renderer", async () => {
    const server = createMcpServer({
      agentToolsScope: scope,
      frontendRendererRegistry: fakeRendererRegistry()
    });
    const observation = await act(
      server,
      'import { ui_switch_tab } from "@nodetool-ai/sandbox-nodetool/ui";\n' +
        'return await ui_switch_tab({ tab_index: 2, renderer_id: "missing" });'
    );
    expect(observation.ok).toBe(false);
    expect(observation.error).toContain(
      'No connected NodeTool renderer with id "missing"'
    );
  });

  it("never offers a tool the client already serves natively", () => {
    // Two `read_file`s with two different roots in front of one model is worse
    // than one, which is why the file/search half stays inside the sandbox.
    const names = new Set(
      toolNames(createMcpServer({ agentToolsScope: scope }))
    );
    for (const substituted of SDK_NATIVE_TOOL_REPLACEMENTS.keys()) {
      expect(names.has(substituted)).toBe(false);
    }
  });

  it("keeps every promoted tool callable from inside an action too", async () => {
    // Promotion moves where the prompt documents a tool; it must not remove it
    // from the belt, or `nodetool.*` code paths that call it would break.
    const client = await connectClient();
    const res = (await client.callTool({
      name: "execute_code",
      arguments: {
        code:
          'import { find_model } from "@nodetool-ai/sandbox-nodetool/models";\n' +
          'import { browser } from "@nodetool-ai/sandbox-nodetool/web";\n' +
          'return typeof find_model + "," + typeof browser;'
      }
    })) as { content: Array<{ text: string }>; isError?: boolean };
    expect(res.isError).toBeFalsy();
    expect(res.content[0].text).toContain("function,function");
    await client.close();
  });

  it("annotates the provider tools: the model tools read, the text tools reach outside", async () => {
    const client = await connectClient();
    const { tools } = await client.listTools();
    const annotations = Object.fromEntries(
      tools
        .filter((t) =>
          ["find_model", "list_providers", "list_models", "generate_text", "transcribe_audio"].includes(t.name)
        )
        .map((t) => [t.name, t.annotations])
    );
    expect(annotations).toEqual({
      find_model: { readOnlyHint: true },
      list_providers: { readOnlyHint: true },
      list_models: { readOnlyHint: true },
      generate_text: { openWorldHint: true },
      transcribe_audio: { openWorldHint: true }
    });
    await client.close();
  });

  it("carries the action contract and catalog in the execute_code description", async () => {
    const client = await connectClient();
    const { tools } = await client.listTools();
    const description =
      tools.find((t) => t.name === "execute_code")?.description ?? "";
    // MCP has no system prompt, so the description is the only place the
    // contract can reach the model. Without it the tool is unusable.
    expect(description.startsWith(MCP_GUEST_CONTRACT)).toBe(true);
    expect(description).toContain("searchTools");
    expect(description).toContain("nodetool");
    await client.close();
  });

  it("runs an action from a client that sends no title", async () => {
    // The label is for NodeTool's own UI and the action path discards it, so
    // requiring it on MCP only rejected callers over a field nobody reads.
    const client = await connectClient();
    const { tools } = await client.listTools();
    const schema = tools.find((t) => t.name === "execute_code")
      ?.inputSchema as {
      required?: string[];
      properties?: Record<string, unknown>;
    };
    expect(schema.required).toEqual(["code"]);
    // Still advertised, so a client that has a label sends it.
    expect(Object.keys(schema.properties ?? {})).toContain("title");

    const res = (await client.callTool({
      name: "execute_code",
      arguments: { code: "return 6 * 7;" }
    })) as { content: Array<{ text: string }>; isError?: boolean };
    expect(JSON.parse(res.content[0].text)).toMatchObject({
      ok: true,
      result: 42
    });
    await client.close();
  });

  it("publishes the guest contract and the local workflow loop as server instructions", async () => {
    const client = await connectClient();
    const instructions = client.getInstructions() ?? "";
    expect(instructions.startsWith(MCP_GUEST_CONTRACT)).toBe(true);
    expect(instructions).toContain("npx nodetool workflows init");
    expect(instructions).toContain("npx tsc --noEmit");
    expect(instructions).toContain("nodetool dsl push");
    await client.close();
  });

  it("publishes the capabilities catalog as a resource", async () => {
    const client = await connectClient();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain(
      MCP_CAPABILITIES_RESOURCE_URI
    );

    const read = await client.readResource({
      uri: MCP_CAPABILITIES_RESOURCE_URI
    });
    const entry = read.contents[0];
    expect(entry.mimeType).toBe("application/json");
    const catalog = JSON.parse(entry.text as string) as {
      direct_tools: string[];
      modules: Array<{ namespace: string; exports: string[] }>;
      tools: Array<{
        name: string;
        description: string;
        permission_category: string;
      }>;
    };
    // The catalog names every tool offered at the top level, so a client
    // reading it sees the same surface listTools reports.
    expect(catalog.direct_tools).toEqual(
      expect.arrayContaining(["execute_code", "view_image", "find_model"])
    );
    for (const name of catalog.direct_tools) {
      if (
        [
          "execute_code",
          "view_image",
          "upload_asset",
          "download_asset"
        ].includes(name)
      )
        continue;
      expect(
        DIRECT_TOOL_NAMES.has(name) ||
          PROVIDER_TOOL_NAMES.has(name) ||
          MCP_SKILL_TOOL_NAMES.has(name) ||
          MCP_GENERATION_TOOL_NAMES.has(name)
      ).toBe(true);
    }
    expect(catalog.modules.map((m) => m.namespace)).toContain("workflows");
    const listWorkflows = catalog.tools.find(
      (t) => t.name === "list_workflows"
    );
    expect(listWorkflows?.permission_category).toBe("read");
    expect(listWorkflows?.description.length).toBeGreaterThan(0);
    await client.close();
  });

  it("publishes the sandbox catalog as a resource", async () => {
    const client = await connectClient();
    const { resources } = await client.listResources();
    expect(resources.map((r) => r.uri)).toContain(MCP_SANDBOX_RESOURCE_URI);

    const read = await client.readResource({
      uri: MCP_SANDBOX_RESOURCE_URI
    });
    const entry = read.contents[0];
    expect(entry.mimeType).toBe("application/json");
    const catalog = JSON.parse(entry.text as string) as {
      runtime: string;
      contract: string;
      unavailable_bridges: string[];
      examples: { probe: string; asset: string };
    };
    expect(catalog.runtime).toBe("quickjs");
    expect(catalog.contract).toBe(MCP_GUEST_CONTRACT);
    expect(catalog.unavailable_bridges).toEqual(
      expect.arrayContaining(["fetch", "workspace", "media"])
    );
    expect(catalog.examples.probe).toBe(MCP_SANDBOX_PROBE_SNIPPET);
    expect(catalog.examples.asset).toBe(MCP_SANDBOX_ASSET_SNIPPET);
    await client.close();
  });

  it("lists the sandbox prompts and every shipped skill", async () => {
    const client = await connectClient();
    const { prompts } = await client.listPrompts();
    const shipped = loadSystemSkills();
    expect(shipped.length).toBeGreaterThan(0);
    expect(prompts.map((p) => p.name).sort()).toEqual(
      ["sandbox-action", "sandbox-asset", ...shipped.map((s) => s.name)].sort()
    );
    const action = await client.getPrompt({ name: "sandbox-action" });
    expect(action.messages[0]?.content).toEqual({
      type: "text",
      text: expect.stringContaining("nodetool.media.generateImage")
    });
    await client.close();
  });
});

describe("skill prompts", () => {
  it("serves a shipped skill body with the request", async () => {
    const client = await connectClient();
    const [skill] = loadSystemSkills();
    const result = await client.getPrompt({
      name: skill.name,
      arguments: { request: "make a teaser" }
    });
    const text = (result.messages[0]?.content as { text: string }).text;
    expect(text).toContain(`"${skill.name}"`);
    expect(text).toContain("Request: make a teaser");
    expect(text).toContain(skill.content.trim());
    await client.close();
  });

  it("adds the user's own skills and lets a user row shadow a shipped one", async () => {
    const [shipped] = loadSystemSkills();
    await Skill.create<Skill>({
      user_id: "1",
      name: "my-brief",
      description: "My brief format.",
      content: "Write three lines."
    });
    await Skill.create<Skill>({
      user_id: "1",
      name: shipped.name,
      description: "My override.",
      content: "Overridden body."
    });
    await Skill.create<Skill>({
      user_id: "2",
      name: "someone-else",
      description: "Not yours.",
      content: "secret"
    });
    const client = await connectClient();

    await vi.waitFor(async () => {
      const { prompts } = await client.listPrompts();
      const byName = new Map(prompts.map((p) => [p.name, p]));
      expect(byName.get("my-brief")?.description).toBe("My brief format.");
      expect(byName.get(shipped.name)?.description).toBe("My override.");
      expect(byName.has("someone-else")).toBe(false);
    });

    const own = await client.getPrompt({ name: "my-brief", arguments: {} });
    expect((own.messages[0]?.content as { text: string }).text).toContain(
      "Write three lines."
    );
    const override = await client.getPrompt({ name: shipped.name, arguments: {} });
    expect((override.messages[0]?.content as { text: string }).text).toContain(
      "Overridden body."
    );
    await client.close();
  });
});

describe("stdio HTTP forwarding", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    closeAllMcpHttpSessions();
  });

  it("falls back when the local MCP mount is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    expect(await forwardMcpStdioToLocalServer()).toBe(false);
  });

  it("forwards stdio requests to the HTTP MCP session", async () => {
    const requests: string[] = [];
    vi.stubGlobal("fetch", async (input: URL | Request, init?: RequestInit) => {
      const request = new Request(input, init);
      requests.push(request.method);
      const response = await handleMcpHttpRequest(request, {
        agentToolsScope: { userId: "1", source: "local-dev-http" }
      });
      if (!response) throw new Error("Missing MCP response");
      return response;
    });
    const input = new PassThrough();
    const output = new PassThrough();
    const transport = new StdioServerTransport(input, output);
    const lines: Array<Record<string, unknown>> = [];
    output.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().trim().split("\n")) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
    });

    expect(
      await forwardMcpStdioToLocalServer("http://127.0.0.1:7777/mcp", transport)
    ).toBe(true);
    input.write(
      JSON.stringify({
        jsonrpc: "2.0",
        id: 7,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "stdio-test", version: "1.0.0" }
        }
      }) + "\n"
    );
    await vi.waitFor(() =>
      expect(lines.some((line) => line.id === 7)).toBe(true)
    );
    input.write(
      JSON.stringify({ jsonrpc: "2.0", id: 8, method: "tools/list" }) + "\n"
    );
    await vi.waitFor(() =>
      expect(lines.some((line) => line.id === 8)).toBe(true)
    );
    const list = lines.find((line) => line.id === 8)?.result as {
      tools: Array<{ name: string }>;
    };
    expect(list.tools.map((tool) => tool.name)).toEqual(
      expect.arrayContaining(["upload_asset", "download_asset"])
    );
    expect(requests).toContain("DELETE");
    expect(
      requests.filter((method) => method === "POST").length
    ).toBeGreaterThanOrEqual(3);
    await transport.close();
  });

  /**
   * A forwarder wired to the in-process `/mcp` handler. `fail` lets a test
   * replace what the next fetches do; `posts` records each POST's JSON-RPC
   * method and whether it carried the no-timeout dispatcher.
   */
  async function startForwarder() {
    const posts: Array<{ method: string; dispatcher: boolean }> = [];
    let fail: (() => Promise<Response>) | undefined;
    vi.stubGlobal("fetch", async (input: URL | Request, init?: RequestInit) => {
      // As the real fetch does, a closed transport's aborted signal fails
      // the request before it is sent.
      init?.signal?.throwIfAborted();
      const request = new Request(input, init);
      if (request.method === "POST") {
        const body = (await request.clone().json()) as { method?: string };
        posts.push({
          method: body.method ?? "response",
          dispatcher: Boolean((init as { dispatcher?: unknown })?.dispatcher)
        });
      }
      if (fail && request.method === "POST") return fail();
      const response = await handleMcpHttpRequest(request, {
        agentToolsScope: { userId: "1", source: "local-dev-http" }
      });
      if (!response) throw new Error("Missing MCP response");
      return response;
    });
    const input = new PassThrough();
    const output = new PassThrough();
    const stdio = new StdioServerTransport(input, output);
    let closed = false;
    const lines: Array<Record<string, unknown>> = [];
    output.on("data", (chunk: Buffer) => {
      for (const line of chunk.toString().trim().split("\n")) {
        lines.push(JSON.parse(line) as Record<string, unknown>);
      }
    });
    expect(
      await forwardMcpStdioToLocalServer("http://127.0.0.1:7777/mcp", stdio)
    ).toBe(true);
    // Drop the probe handshake; only the forwarded session matters here.
    posts.length = 0;
    const onclose = stdio.onclose;
    stdio.onclose = () => {
      closed = true;
      onclose?.();
    };
    const write = (message: Record<string, unknown>) =>
      input.write(JSON.stringify({ jsonrpc: "2.0", ...message }) + "\n");
    // A reconnect waits between refused attempts, so allow a few seconds.
    const reply = async (id: number) => {
      await vi.waitFor(
        () => expect(lines.some((line) => line.id === id)).toBe(true),
        { timeout: 5000 }
      );
      return lines.find((line) => line.id === id) as Record<string, unknown>;
    };
    write({
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "stdio-test", version: "1.0.0" }
      }
    });
    await reply(1);
    write({ method: "notifications/initialized" });
    await vi.waitFor(() =>
      expect(posts.map((post) => post.method)).toContain(
        "notifications/initialized"
      )
    );
    return {
      posts,
      lines,
      stdio,
      write,
      reply,
      isClosed: () => closed,
      setFail: (next: (() => Promise<Response>) | undefined) => {
        fail = next;
      }
    };
  }

  it("sends every forwarded request through the no-timeout dispatcher", async () => {
    const forwarder = await startForwarder();
    forwarder.write({ id: 2, method: "tools/list" });
    await forwarder.reply(2);
    expect(forwarder.posts.length).toBeGreaterThan(0);
    expect(forwarder.posts.every((post) => post.dispatcher)).toBe(true);
    await forwarder.stdio.close();
  });

  it("opens a new session when the server answers 404 for the old one", async () => {
    const forwarder = await startForwarder();
    // This server revives a lost session itself; an older one answers 404.
    forwarder.setFail(async () => {
      forwarder.setFail(undefined);
      return new Response("Session not found", { status: 404 });
    });

    forwarder.write({ id: 2, method: "tools/list" });
    const reply = await forwarder.reply(2);

    expect(reply.error).toBeUndefined();
    expect(
      (reply.result as { tools: unknown[] }).tools.length
    ).toBeGreaterThan(0);
    expect(forwarder.posts.map((post) => post.method)).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "initialize",
      "notifications/initialized",
      "tools/list"
    ]);
    // The replayed handshake's response stays inside the forwarder.
    expect(forwarder.lines.filter((line) => line.id === 1)).toHaveLength(1);
    expect(forwarder.isClosed()).toBe(false);
    await forwarder.stdio.close();
  });

  it("waits for a restarting server that refuses connections", async () => {
    const forwarder = await startForwarder();
    closeAllMcpHttpSessions();
    let refusals = 0;
    forwarder.setFail(async () => {
      refusals += 1;
      if (refusals === 3) forwarder.setFail(undefined);
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED"), {
          code: "ECONNREFUSED"
        })
      });
    });

    forwarder.write({ id: 2, method: "tools/list" });
    const reply = await forwarder.reply(2);

    expect(refusals).toBe(3);
    expect(reply.error).toBeUndefined();
    expect(forwarder.isClosed()).toBe(false);
    await forwarder.stdio.close();
  });

  it("opens a new session after a failed reconnect left the old one closed", async () => {
    const forwarder = await startForwarder();
    closeAllMcpHttpSessions();
    let calls = 0;
    // The server refuses the request, then answers the replayed handshake
    // while it is still booting, so this reconnect gives up.
    forwarder.setFail(async () => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("connect ECONNREFUSED"), {
            code: "ECONNREFUSED"
          })
        });
      }
      forwarder.setFail(undefined);
      return new Response("Starting", { status: 503 });
    });

    forwarder.write({ id: 2, method: "tools/list" });
    expect((await forwarder.reply(2)).error).toMatchObject({
      message: expect.stringContaining("NodeTool server request failed")
    });

    // The server is up again. The forwarder must not keep sending on the
    // session it closed, which fails every request with an abort.
    forwarder.write({ id: 3, method: "tools/list" });
    const reply = await forwarder.reply(3);
    expect(reply.error).toBeUndefined();
    expect(
      (reply.result as { tools: unknown[] }).tools.length
    ).toBeGreaterThan(0);
    expect(forwarder.isClosed()).toBe(false);
    await forwarder.stdio.close();
  });

  it("fails a request whose connection dropped mid-call without resending it", async () => {
    const forwarder = await startForwarder();
    forwarder.setFail(async () => {
      forwarder.setFail(undefined);
      throw new TypeError("fetch failed", {
        cause: Object.assign(new Error("other side closed"), {
          code: "UND_ERR_SOCKET"
        })
      });
    });

    forwarder.write({ id: 2, method: "tools/list" });
    const failed = await forwarder.reply(2);

    expect(failed.error).toMatchObject({
      message: expect.stringContaining("NodeTool server request failed")
    });
    expect(
      forwarder.posts.filter((post) => post.method === "tools/list")
    ).toHaveLength(1);
    expect(forwarder.isClosed()).toBe(false);

    forwarder.write({ id: 3, method: "tools/list" });
    expect((await forwarder.reply(3)).error).toBeUndefined();
    await forwarder.stdio.close();
  });
});

describe("classifyForwardFailure", () => {
  it("separates failures the server never ran from the rest", () => {
    expect(classifyForwardFailure(new StreamableHTTPError(404, "gone"))).toBe(
      "session-lost"
    );
    expect(
      classifyForwardFailure(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" })
        })
      )
    ).toBe("unreachable");
    expect(classifyForwardFailure(new StreamableHTTPError(500, "boom"))).toBe(
      "other"
    );
    expect(
      classifyForwardFailure(
        new TypeError("fetch failed", {
          cause: Object.assign(new Error("closed"), { code: "UND_ERR_SOCKET" })
        })
      )
    ).toBe("other");
  });
});

describe("sandbox snippets run", () => {
  it("imports a server-local file into the asset library", async () => {
    const path = join(dataDir, "sandbox-import.txt");
    writeFileSync(path, "imported through CodeAct");
    const server = createMcpServer({ agentToolsScope: scope });
    const observation = await act(
      server,
      'import { import_asset } from "@nodetool-ai/sandbox-nodetool/session";\n' +
        `return await import_asset({ path: ${JSON.stringify(path)} });`
    );
    expect(observation.ok, JSON.stringify(observation)).toBe(true);
    expect(observation.result).toMatchObject({
      asset_uri: expect.stringMatching(/^asset:\/\/[a-f0-9]{32}$/),
      size: 24
    });
  });

  it("advertises the demo surface renderer through tool search", async () => {
    const server = createMcpServer({ agentToolsScope: scope });
    const observation = await act(
      server,
      'return (await nodetool.searchTools("render demo surface")).map((hit) => hit.name);'
    );
    expect(observation.ok).toBe(true);
    expect(observation.result).toContain("render_demo_surface");
  });

  it("runs the probe snippet", async () => {
    const server = createMcpServer({ agentToolsScope: scope });
    const observation = await act(server, MCP_SANDBOX_PROBE_SNIPPET);
    expect(observation.ok).toBe(true);
    const result = observation.result as { count: number; tools: string[] };
    expect(result.count).toBe(0);
    expect(result.tools).toContain("validate_workflow");
  });

  it("runs the asset snippet against an empty library", async () => {
    const server = createMcpServer({ agentToolsScope: scope });
    const observation = await act(server, MCP_SANDBOX_ASSET_SNIPPET);
    expect(observation.ok).toBe(true);
    expect(observation.result).toEqual({ found: 0 });
  });
});

describe("session scope", () => {
  afterEach(() => {
    vi.useRealTimers();
    closeAllMcpHttpSessions();
  });

  it("refuses to build a session with no bound user", () => {
    expect(() => createMcpServer()).toThrow(MCP_SCOPE_REQUIRED_MESSAGE);
  });

  const initializeBody = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "1.0.0" }
    }
  });

  async function openHttpSession(userId: string): Promise<string> {
    const response = await handleMcpHttpRequest(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: initializeBody
      }),
      { agentToolsScope: { userId, source: "http-session" } }
    );
    expect(response!.status).toBe(200);
    const sessionId = response!.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    return sessionId!;
  }

  function sessionRequest(method: string, sessionId: string): Request {
    return new Request("http://localhost/mcp", {
      method,
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-session-id": sessionId
      },
      ...(method === "POST"
        ? {
            body: JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "tools/list",
              params: {}
            })
          }
        : {})
    });
  }

  it("refuses a request without a session id unless it is an initialize", async () => {
    const alice = {
      agentToolsScope: { userId: "alice", source: "http-session" as const }
    };
    for (let i = 0; i < MCP_MAX_SESSIONS_PER_USER; i++) {
      await openHttpSession("alice");
    }
    const before = mcpHttpSessionCount();
    const response = await handleMcpHttpRequest(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })
      }),
      alice
    );
    expect(response!.status).toBe(400);
    const body = (await response!.json()) as { error: { message: string } };
    expect(body.error.message).toBe("Bad Request: Server not initialized");
    // The refusal evicted none of alice's sessions to make room.
    expect(mcpHttpSessionCount()).toBe(before);
  });

  it("lets the owning user resume an HTTP session", async () => {
    const sessionId = await openHttpSession("alice");
    const response = await handleMcpHttpRequest(
      sessionRequest("POST", sessionId),
      { agentToolsScope: { userId: "alice", source: "http-session" } }
    );
    expect(response!.status).toBe(200);
  });

  it("hides another user's HTTP session behind a 404", async () => {
    const sessionId = await openHttpSession("alice");
    for (const method of ["POST", "DELETE"]) {
      const response = await handleMcpHttpRequest(
        sessionRequest(method, sessionId),
        { agentToolsScope: { userId: "mallory", source: "http-session" } }
      );
      expect(response!.status).toBe(404);
      expect(await response!.text()).toBe("Session not found");
    }
    // The owner still has it — the refusals did not evict the session.
    const owned = await handleMcpHttpRequest(
      sessionRequest("DELETE", sessionId),
      { agentToolsScope: { userId: "alice", source: "http-session" } }
    );
    expect(owned!.status).toBeLessThan(400);
  });

  it("evicts a session that goes idle past the TTL", async () => {
    const sessionId = await openHttpSession("alice");
    const alice = {
      agentToolsScope: { userId: "alice", source: "http-session" as const }
    };
    expect(
      (await handleMcpHttpRequest(sessionRequest("POST", sessionId), alice))!
        .status
    ).toBe(200);
    expect(mcpHttpSessionCount()).toBe(1);

    // A client that disappears sends no DELETE. Only `Date` is faked —
    // faking timers wholesale stalls the transport's own async work. Any
    // request runs the sweep; a fresh initialize from someone else will do.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + MCP_SESSION_IDLE_TTL_MS + 1);
    await openHttpSession("bob");
    expect(mcpHttpSessionCount()).toBe(1);
  });

  it("revives a session this process no longer holds under the same id", async () => {
    const sessionId = await openHttpSession("alice");
    const alice = {
      agentToolsScope: { userId: "alice", source: "http-session" as const }
    };
    // What a deploy, the other replica, or an eviction looks like from here.
    closeAllMcpHttpSessions();
    expect(mcpHttpSessionCount()).toBe(0);

    const response = await handleMcpHttpRequest(
      sessionRequest("POST", sessionId),
      alice
    );
    expect(response!.status).toBe(200);
    expect(response!.headers.get("mcp-session-id")).toBe(sessionId);
    const body = (await response!.json()) as {
      id: number;
      result: { tools: Array<{ name: string }> };
    };
    expect(body.id).toBe(2);
    expect(body.result.tools.map((tool) => tool.name)).toContain(
      "execute_code"
    );

    // The revived session belongs to the caller who revived it.
    const stolen = await handleMcpHttpRequest(
      sessionRequest("POST", sessionId),
      { agentToolsScope: { userId: "mallory", source: "http-session" } }
    );
    expect(stolen!.status).toBe(404);
  });

  it("shares one revival between concurrent requests on a lost id", async () => {
    const sessionId = await openHttpSession("alice");
    const alice = {
      agentToolsScope: { userId: "alice", source: "http-session" as const }
    };
    closeAllMcpHttpSessions();
    // Distinct JSON-RPC ids, as a real client sends for concurrent calls.
    const responses = await Promise.all(
      [10, 11, 12].map((id) =>
        handleMcpHttpRequest(
          new Request("http://localhost/mcp", {
            method: "POST",
            headers: {
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "mcp-session-id": sessionId
            },
            body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/list" })
          }),
          alice
        )
      )
    );
    expect(responses.map((r) => r!.status)).toEqual([200, 200, 200]);
    expect(mcpHttpSessionCount()).toBe(1);
  });

  it("refuses to revive a lost session without an authenticated user", async () => {
    const sessionId = await openHttpSession("alice");
    closeAllMcpHttpSessions();
    const response = await handleMcpHttpRequest(
      sessionRequest("POST", sessionId)
    );
    expect(response!.status).toBe(401);
    expect(mcpHttpSessionCount()).toBe(0);
  });

  it("answers GET with 405 because the mount offers no SSE stream", async () => {
    const sessionId = await openHttpSession("alice");
    const response = await handleMcpHttpRequest(
      sessionRequest("GET", sessionId),
      { agentToolsScope: { userId: "alice", source: "http-session" } }
    );
    expect(response!.status).toBe(405);
    expect(response!.headers.get("allow")).toBe("POST, DELETE");
  });

  it("keeps a session alive while it is being used", async () => {
    const sessionId = await openHttpSession("alice");
    const alice = {
      agentToolsScope: { userId: "alice", source: "http-session" as const }
    };
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let step = 0; step < 3; step += 1) {
      vi.setSystemTime(Date.now() + MCP_SESSION_IDLE_TTL_MS - 1000);
      const response = await handleMcpHttpRequest(
        sessionRequest("POST", sessionId),
        alice
      );
      expect(response!.status).toBe(200);
    }
  });

  it("caps one user's concurrent sessions, dropping their oldest first", async () => {
    const alice = {
      agentToolsScope: { userId: "alice", source: "http-session" as const }
    };
    const sessions: string[] = [];
    for (let i = 0; i < MCP_MAX_SESSIONS_PER_USER + 1; i += 1) {
      sessions.push(await openHttpSession("alice"));
    }

    // The cap drops one session, not the whole tail.
    expect(mcpHttpSessionCount()).toBe(MCP_MAX_SESSIONS_PER_USER);

    // The first one opened is the one that went: using it again revives it,
    // which in turn closes the oldest remaining one, so the user stays at
    // the cap.
    const revived = await handleMcpHttpRequest(
      sessionRequest("POST", sessions[0]!),
      alice
    );
    expect(revived!.status).toBe(200);
    expect(mcpHttpSessionCount()).toBe(MCP_MAX_SESSIONS_PER_USER);
  });

  it("refuses a user's new session when all of theirs have a call running", async () => {
    // A request whose body never finishes keeps its session busy, as a long
    // tool call does. Busy sessions are never evicted, so without a refusal
    // one user could open sessions until the server-wide cap is full.
    const pendingBody = (): ReadableStream<Uint8Array> =>
      new ReadableStream<Uint8Array>({ start() {} });
    const alice = {
      agentToolsScope: { userId: "alice", source: "http-session" as const }
    };
    for (let i = 0; i < MCP_MAX_SESSIONS_PER_USER; i += 1) {
      const sessionId = await openHttpSession("alice");
      void handleMcpHttpRequest(
        new Request("http://localhost/mcp", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            accept: "application/json, text/event-stream",
            "mcp-session-id": sessionId
          },
          body: pendingBody(),
          ...{ duplex: "half" }
        } as RequestInit),
        alice
      );
    }
    await new Promise((resolve) => setImmediate(resolve));

    const refused = await handleMcpHttpRequest(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: initializeBody
      }),
      alice
    );
    expect(refused!.status).toBe(503);
    expect(await refused!.text()).toContain("has a call running");
    expect(mcpHttpSessionCount()).toBe(MCP_MAX_SESSIONS_PER_USER);

    // Another user is unaffected.
    await openHttpSession("bob");
  });

  it("does not evict another user's sessions when one user hits their cap", async () => {
    const bobSession = await openHttpSession("bob");
    for (let i = 0; i < MCP_MAX_SESSIONS_PER_USER + 1; i += 1) {
      await openHttpSession("alice");
    }
    const response = await handleMcpHttpRequest(
      sessionRequest("POST", bobSession),
      { agentToolsScope: { userId: "bob", source: "http-session" } }
    );
    expect(response!.status).toBe(200);
  });

  it("refuses a new session once the server-wide cap is reached", async () => {
    // One session each, so the per-user cap never fires and the global one is
    // what answers.
    for (let i = 0; i < MCP_MAX_SESSIONS; i += 1) {
      await openHttpSession(`user-${i}`);
    }
    const refused = await handleMcpHttpRequest(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream"
        },
        body: initializeBody
      }),
      { agentToolsScope: { userId: "one-too-many", source: "http-session" } }
    );
    expect(refused!.status).toBe(503);
    expect(refused!.headers.get("retry-after")).toBe("60");
  }, 60_000);

  it("refuses an unscoped HTTP initialize with the fix named", async () => {
    const response = await handleMcpHttpRequest(
      new Request("http://localhost/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {}
        })
      })
    );
    expect(response).not.toBeNull();
    expect(response!.status).toBe(401);
    const body = (await response!.json()) as { error: { message: string } };
    expect(body.error.message).toBe(MCP_SCOPE_REQUIRED_MESSAGE);
    expect(body.error.message).toContain("nodetool mcp serve");
  });
});

describe("MCP project_id routing and execute_code cancellation", () => {
  function parseJsonToolResult(res: { content: Array<{ text: string }> }): unknown {
    return JSON.parse(res.content[0].text);
  }

  async function createProjectWithFolder(
    id: string,
    userId: string,
    name: string
  ): Promise<{ project: Project; dir: string }> {
    const project = await Project.insertNew({
      id,
      user_id: userId,
      name,
      kind: "video"
    });
    expect(project).not.toBeNull();
    const dir = join(dataDir, `project-${id.slice(0, 12)}`);
    mkdirSync(dir, { recursive: true });
    const folder = await Workspace.create<Workspace>({
      user_id: userId,
      project_id: project!.id,
      name,
      path: dir
    });
    await Project.claimWorkspace(userId, project!.id, folder.id);
    return { project: project!, dir };
  }

  it("upload_asset targets an owned project by full id or 12-char prefix, supports directory, and rejects unowned or ambiguous projects", async () => {
    const { project: target, dir: targetDir } = await createProjectWithFolder(
      "aa112233445566778899aabbccddeeff",
      scope.userId,
      "Episode 01"
    );
    const { project: dupA } = await createProjectWithFolder(
      "bb1122334455aaaaaaaaaaaaaaaaaaaa",
      scope.userId,
      "Dup A"
    );
    await createProjectWithFolder(
      "bb1122334455bbbbbbbbbbbbbbbbbbbb",
      scope.userId,
      "Dup B"
    );
    const { project: foreign } = await createProjectWithFolder(
      "cc112233445566778899aabbccddeeff",
      "other-user",
      "Other"
    );

    const server = createMcpServer({ agentToolsScope: scope });

    const byPrefix = await callTool(server, "upload_asset", {
      name: "animatic-01.txt",
      content_type: "text/plain",
      content_base64: Buffer.from("frame-1").toString("base64"),
      project_id: target.id.slice(0, 12),
      directory: "refs/animatic"
    });
    expect(byPrefix.isError).toBeFalsy();
    const uploaded = parseJsonToolResult(byPrefix) as {
      asset_id: string;
      project_id: string;
    };
    expect(uploaded.project_id).toBe(target.id);
    const row = await Asset.find(scope.userId, uploaded.asset_id);
    expect(row?.project_id).toBe(target.id);
    expect(row?.workspace_path).toMatch(/^refs\/animatic\/animatic-01\.txt$/);
    expect(existsSync(join(targetDir, "refs", "animatic", "animatic-01.txt"))).toBe(
      true
    );

    const ambiguous = await callTool(server, "upload_asset", {
      name: "ambig.txt",
      content_base64: Buffer.from("x").toString("base64"),
      project_id: dupA.id.slice(0, 12)
    });
    expect(ambiguous.isError).toBe(true);
    expect(parseJsonToolResult(ambiguous)).toMatchObject({
      error: expect.stringContaining("matches more than one")
    });

    const unowned = await callTool(server, "upload_asset", {
      name: "foreign.txt",
      content_base64: Buffer.from("x").toString("base64"),
      project_id: foreign.id
    });
    expect(unowned.isError).toBe(true);
    expect(parseJsonToolResult(unowned)).toMatchObject({
      error: expect.stringContaining("Project not found")
    });
  });

  it("import_asset, update_asset, and move_to_project place and re-home assets into a target project over MCP execute_code", async () => {
    const { project: target, dir: targetDir } = await createProjectWithFolder(
      "dd112233445566778899aabbccddeeff",
      scope.userId,
      "Feature Film"
    );
    const shortId = target.id.slice(0, 12);

    const localFile = join(dataDir, "vo-take.txt");
    writeFileSync(localFile, "voiceover script line");

    const server = createMcpServer({ agentToolsScope: scope });

    const imported = await act(
      server,
      'import { import_asset } from "@nodetool-ai/sandbox-nodetool/session";\n' +
        `return await import_asset({ path: ${JSON.stringify(localFile)}, project_id: ${JSON.stringify(shortId)}, directory: "audio/vo" });`
    );
    expect(imported.ok, JSON.stringify(imported)).toBe(true);
    const importedResult = imported.result as {
      asset_id: string;
      project_id: string;
    };
    const importedRow = await Asset.find(scope.userId, importedResult.asset_id);
    expect(importedRow?.project_id).toBe(target.id);
    expect(importedRow?.workspace_path).toMatch(/^audio\/vo\//);
    expect(existsSync(join(targetDir, importedRow!.workspace_path!))).toBe(true);

    // Upload to Personal (no project_id), then move into target via update_asset
    const personalUpload = parseJsonToolResult(
      await callTool(server, "upload_asset", {
        name: "spill-1.txt",
        content_base64: Buffer.from("spill-1").toString("base64")
      })
    ) as { asset_id: string; project_id: string };
    expect(personalUpload.project_id).toBe(`personal:${scope.userId}`);

    const updated = await act(
      server,
      'import { update_asset } from "@nodetool-ai/sandbox-nodetool/assets";\n' +
        `return await update_asset({ asset_id: ${JSON.stringify(personalUpload.asset_id)}, project_id: ${JSON.stringify(shortId)} });`
    );
    expect(updated.ok, JSON.stringify(updated)).toBe(true);
    const movedRow1 = await Asset.find(scope.userId, personalUpload.asset_id);
    expect(movedRow1?.project_id).toBe(target.id);
    expect(existsSync(join(targetDir, movedRow1!.workspace_path!))).toBe(true);

    // Upload a second asset to Personal, then move via move_to_project
    const personalUpload2 = parseJsonToolResult(
      await callTool(server, "upload_asset", {
        name: "spill-2.txt",
        content_base64: Buffer.from("spill-2").toString("base64")
      })
    ) as { asset_id: string };

    const moved = await act(
      server,
      'import { move_to_project } from "@nodetool-ai/sandbox-nodetool/projects";\n' +
        `return await move_to_project({ type: "asset", id: ${JSON.stringify(personalUpload2.asset_id)}, project_id: ${JSON.stringify(shortId)} });`
    );
    expect(moved.ok, JSON.stringify(moved)).toBe(true);
    const movedRow2 = await Asset.find(scope.userId, personalUpload2.asset_id);
    expect(movedRow2?.project_id).toBe(target.id);
    expect(existsSync(join(targetDir, movedRow2!.workspace_path!))).toBe(true);
  });

  it("cancels an in-flight execute_code call promptly when the MCP request aborts", async () => {
    const server = createMcpServer({ agentToolsScope: scope });
    const client = new Client({ name: "cancel-test", version: "1.0.0" });
    const [clientTransport, serverTransport] =
      InMemoryTransport.createLinkedPair();
    await Promise.all([
      client.connect(clientTransport),
      server.connect(serverTransport)
    ]);
    try {
      const controller = new AbortController();
      const started = performance.now();
      const pending = client.callTool(
        {
          name: "execute_code",
          arguments: {
            code: "while (true) {}"
          }
        },
        undefined,
        { signal: controller.signal }
      );
      setTimeout(() => controller.abort(), 150);
      await expect(pending).rejects.toThrow();
      expect(performance.now() - started).toBeLessThan(5_000);

      // The worker slot is released cleanly: a follow-up execute_code succeeds.
      const followUp = await client.callTool({
        name: "execute_code",
        arguments: { code: "return 40 + 2;" }
      });
      const text = (followUp.content as Array<{ text?: string }>)[0]?.text ?? "{}";
      expect(JSON.parse(text)).toMatchObject({ ok: true, result: 42 });
    } finally {
      await client.close();
      await server.close();
    }
  });
});
