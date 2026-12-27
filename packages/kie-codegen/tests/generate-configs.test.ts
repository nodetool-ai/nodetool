import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NodeConfig } from "../src/types.js";

vi.mock("../src/config-writer.js", () => ({
  writeKieConfigs: vi.fn(async () => undefined),
  readKieConfigs: vi.fn(async () => [])
}));

const { generateKieConfigs } = await import("../src/generate-configs.js");

const LLMS = `## API Docs
- Music Models > Suno > Music Generation [Generate Music](https://docs.kie.ai/suno-api/generate-music.md): :::warning Document updated
`;

const NEW_PAGE = `# Generate Music

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      operationId: generate-music
      description: >-
        Old version address
        (https://docs.kie.ai/old-model/suno-api/generate-music)
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  examples:
                    - ai-music-api/generate
                input:
                  type: object
                  properties:
                    custom_mode:
                      type: boolean
\`\`\`
`;

const LEGACY_PAGE = `# Generate Music

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/generate:
    post:
      operationId: generate-music
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                customMode:
                  type: boolean
\`\`\`
`;

const SHELL = '<!DOCTYPE html><html id="html"><body></body></html>';

function stubDocs(pages: Record<string, string>): void {
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (url) => {
      const body = pages[String(url)];
      return new Response(body ?? SHELL, { status: 200 });
    })
  );
}

describe("generateKieConfigs", () => {
  let cwd: string;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "kie-generate-"));
    vi.spyOn(process, "cwd").mockReturnValue(cwd);
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    await rm(cwd, { recursive: true, force: true });
  });

  it("builds Suno nodes from the legacy page the new page links", async () => {
    stubDocs({
      "https://docs.kie.ai/llms.txt": LLMS,
      "https://docs.kie.ai/suno-api/generate-music.md": NEW_PAGE,
      "https://docs.kie.ai/old-model/suno-api/generate-music.md": LEGACY_PAGE
    });

    const [node] = await generateKieConfigs({ useCache: false, previous: [] });

    expect(node.className).toBe("GenerateMusic");
    expect(node.sunoEndpoint).toBe("/api/v1/generate");
    expect(node.fields.map((field) => field.name)).toEqual(["customMode"]);
  });

  it("refetches the llms.txt index even when the cache is on", async () => {
    stubDocs({
      "https://docs.kie.ai/llms.txt": "## API Docs\n",
      "https://docs.kie.ai/suno-api/generate-music.md": NEW_PAGE,
      "https://docs.kie.ai/old-model/suno-api/generate-music.md": LEGACY_PAGE
    });
    await generateKieConfigs({ useCache: true, previous: [] });

    stubDocs({
      "https://docs.kie.ai/llms.txt": LLMS,
      "https://docs.kie.ai/suno-api/generate-music.md": NEW_PAGE,
      "https://docs.kie.ai/old-model/suno-api/generate-music.md": LEGACY_PAGE
    });
    const nodes = await generateKieConfigs({ useCache: true, previous: [] });

    expect(nodes.map((node) => node.className)).toEqual(["GenerateMusic"]);
  });

  it("keeps the previous config when a docs page cannot be fetched", async () => {
    stubDocs({
      "https://docs.kie.ai/llms.txt": LLMS,
      "https://docs.kie.ai/suno-api/generate-music.md": NEW_PAGE
    });
    const previous: NodeConfig = {
      className: "GenerateMusic",
      modelId: "generate-music",
      title: "Generate Music",
      description: "",
      outputType: "audio",
      useSuno: true,
      sunoEndpoint: "/api/v1/generate",
      fields: []
    };

    const nodes = await generateKieConfigs({
      useCache: false,
      previous: [previous]
    });

    expect(nodes).toEqual([previous]);
  });

  it("records previous fallback signatures so later duplicate pages are skipped", async () => {
    const duplicateLlms = `## API Docs
- Image Models > Demo [Demo Model](https://docs.kie.ai/market/demo/en.md): Demo
- Image Models > Demo [Demo Model CN](https://docs.kie.ai/market/demo/cn-title.md): Demo
`;
    const demoPage = `# Demo Model

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      operationId: demo-model-cn
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  enum:
                    - demo/model
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
\`\`\`
`;
    stubDocs({
      "https://docs.kie.ai/llms.txt": duplicateLlms,
      "https://docs.kie.ai/market/demo/cn-title.md": demoPage
    });
    const previous: NodeConfig = {
      className: "DemoModel",
      modelId: "demo/model",
      title: "Demo Model",
      description: "",
      outputType: "image",
      fields: [{ name: "prompt", type: "str", default: "" }]
    };

    const nodes = await generateKieConfigs({
      useCache: false,
      previous: [previous]
    });

    expect(nodes.map((node) => node.className)).toEqual(["DemoModel"]);
  });

  it("checks seenSignatures before restoring a previous fallback", async () => {
    const duplicateLlms = `## API Docs
- Image Models > Demo [Demo Model](https://docs.kie.ai/market/demo/en.md): Demo
- Image Models > Demo [Demo Model Alias](https://docs.kie.ai/market/demo/alias.md): Demo
`;
    const demoPage = `# Demo Model

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      operationId: demo-model
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  enum:
                    - demo/model
                input:
                  type: object
                  properties:
                    prompt:
                      type: string
\`\`\`
`;
    stubDocs({
      "https://docs.kie.ai/llms.txt": duplicateLlms,
      "https://docs.kie.ai/market/demo/en.md": demoPage
    });
    const previousAlias: NodeConfig = {
      className: "DemoModelAlias",
      modelId: "demo/model",
      title: "Demo Model Alias",
      description: "",
      outputType: "image",
      fields: [{ name: "prompt", type: "str", default: "" }]
    };

    const nodes = await generateKieConfigs({
      useCache: false,
      previous: [previousAlias]
    });

    expect(nodes.map((node) => node.className)).toEqual(["DemoModel"]);
  });

  it("registers suffixed class names in seenClassNames to prevent collisions", async () => {
    const makeDoc = (operationId: string, modelId: string, fieldName: string) => `# ${operationId}

\`\`\`yaml
openapi: 3.0.1
paths:
  /api/v1/jobs/createTask:
    post:
      operationId: ${operationId}
      requestBody:
        content:
          application/json:
            schema:
              type: object
              properties:
                model:
                  type: string
                  enum:
                    - ${modelId}
                input:
                  type: object
                  properties:
                    ${fieldName}:
                      type: string
\`\`\`
`;
    const collisionLlms = `## API Docs
- Image Models > Demo [Foo A](https://docs.kie.ai/market/demo/foo-a.md): A
- Image Models > Demo [Foo B](https://docs.kie.ai/market/demo/foo-b.md): B
- Image Models > Demo [Foo 2 Direct](https://docs.kie.ai/market/demo/foo-2.md): C
- Image Models > Demo [Foo 2 Fallback](https://docs.kie.ai/market/demo/foo-2-fallback.md): D
`;
    stubDocs({
      "https://docs.kie.ai/llms.txt": collisionLlms,
      "https://docs.kie.ai/market/demo/foo-a.md": makeDoc("foo", "demo/a", "a"),
      "https://docs.kie.ai/market/demo/foo-b.md": makeDoc("foo", "demo/b", "b"),
      "https://docs.kie.ai/market/demo/foo-2.md": makeDoc("foo2", "demo/c", "c")
    });
    const previousFoo2: NodeConfig = {
      className: "Foo2",
      modelId: "demo/d",
      title: "Foo 2 Fallback",
      description: "",
      outputType: "image",
      fields: [{ name: "d", type: "str", default: "" }]
    };

    const nodes = await generateKieConfigs({
      useCache: false,
      previous: [previousFoo2]
    });

    const classNames = nodes.map((node) => node.className);
    expect(new Set(classNames).size).toBe(classNames.length);
    expect(classNames).toEqual(["Foo", "Foo2", "Foo22"]);
  });
});

