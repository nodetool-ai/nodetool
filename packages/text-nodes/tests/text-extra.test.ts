import { describe, expect, it } from "vitest";

import { ConcatTextNode } from "@nodetool-ai/text-nodes";

// CountTokensNode is gone — tiktoken reaches the sandbox as the
// @nodetool-ai/sandbox-tokens host pack, covered by
// packages/agents/tests/host-modules.test.ts.

describe("AutomaticSpeechRecognitionNode platforms", () => {
  it("is available in the production cloud (node + workers + edge)", async () => {
    const { AutomaticSpeechRecognitionNode } = await import(
      "@nodetool-ai/text-nodes"
    );
    const platforms = AutomaticSpeechRecognitionNode.platforms ?? [];
    expect(platforms).toContain("node");
    expect(platforms).toContain("workers");
    expect(platforms).toContain("edge");
  });

  it("keeps filesystem-bound text nodes node-only", async () => {
    const { SaveTextNode, LoadTextFolderNode } = await import(
      "@nodetool-ai/text-nodes"
    );
    for (const cls of [SaveTextNode, LoadTextFolderNode]) {
      expect(cls.platforms).toEqual(["node"]);
    }
  });
});

describe("ConcatTextNode — flattens list inputs", () => {
  it("concatenates separate dynamic inputs (back-compat)", async () => {
    const node = new ConcatTextNode();
    node.setDynamic("a", "foo");
    node.setDynamic("b", "bar");
    expect((await node.process()).output).toBe("foobar");
  });

  it("flattens a list wired into a single input", async () => {
    const node = new ConcatTextNode();
    node.setDynamic("parts", ["a", "b", "c"]);
    // Without flattening this would stringify the array as "a,b,c".
    expect((await node.process()).output).toBe("abc");
  });

  it("mixes single inputs and list inputs in order", async () => {
    const node = new ConcatTextNode();
    node.setDynamic("intro", "<");
    node.setDynamic("body", ["x", "y"]);
    node.setDynamic("outro", ">");
    expect((await node.process()).output).toBe("<xy>");
  });
});

describe("empty prop bag materializes the descriptor default", () => {
  it("SaveTextNode names the file from the descriptor default, not \"output.txt\"", async () => {
    const { SaveTextNode } = await import("@nodetool-ai/text-nodes");
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "savetext-"));

    // The same path `nodetool node run <type> --props '{}'` takes: the
    // constructor calls assign({}), which materializes every declared default.
    const node = new SaveTextNode();
    node.assign({ text: "hello", folder: dir });
    const { output } = await node.process();

    const written = path.basename(output.uri);
    expect(written).not.toBe("output.txt");
    expect(written).toMatch(/^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}\.txt$/);
    expect(await fs.readFile(output.uri, "utf-8")).toBe("hello");
  });

  it("LoadTextFolderNode scans every descriptor extension, not just .txt", async () => {
    const { LoadTextFolderNode } = await import("@nodetool-ai/text-nodes");
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loadtext-"));
    await fs.writeFile(path.join(dir, "a.md"), "markdown");

    const node = new LoadTextFolderNode();
    node.assign({ folder: dir });
    const { paths, text } = await node.process();

    expect(paths).toHaveLength(1);
    expect(text).toBe("markdown");
  });
});

describe("declared props are wired into process()", () => {
  it("LoadTextFolderNode.pattern filters the scan", async () => {
    const { LoadTextFolderNode } = await import("@nodetool-ai/text-nodes");
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loadtext-pattern-"));
    await fs.writeFile(path.join(dir, "report-2024.txt"), "keep");
    await fs.writeFile(path.join(dir, "notes.txt"), "drop");

    const node = new LoadTextFolderNode();
    node.assign({ folder: dir, pattern: "report-*.txt" });
    const { paths, texts } = await node.process();

    expect(paths.map((p) => path.basename(p))).toEqual(["report-2024.txt"]);
    expect(texts).toEqual(["keep"]);
  });

  it("LoadTextFolderNode.pattern defaults to no filter", async () => {
    const { LoadTextFolderNode } = await import("@nodetool-ai/text-nodes");
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loadtext-nopattern-"));
    await fs.writeFile(path.join(dir, "a.txt"), "a");
    await fs.writeFile(path.join(dir, "b.md"), "b");

    const node = new LoadTextFolderNode();
    node.assign({ folder: dir });
    const { paths } = await node.process();

    expect(paths).toHaveLength(2);
  });

  it("EmbeddingTextNode.chunk_size splits the input and averages the vectors", async () => {
    const { EmbeddingTextNode } = await import("@nodetool-ai/text-nodes");
    const calls: Array<Record<string, unknown>> = [];
    const context = {
      runProviderPrediction: async (req: { params: Record<string, unknown> }) => {
        calls.push(req.params);
        return [
          [1, 3],
          [3, 1]
        ];
      }
    };

    const node = new EmbeddingTextNode();
    node.assign({ input: "abcdefgh", chunk_size: 4 });
    const result = await node.process(
      context as unknown as Parameters<EmbeddingTextNode["process"]>[0]
    );

    expect(calls[0]?.text).toEqual(["abcd", "efgh"]);
    expect(result.output).toEqual([2, 2]);
  });

  it("EmbeddingTextNode leaves a short input as one chunk", async () => {
    const { EmbeddingTextNode } = await import("@nodetool-ai/text-nodes");
    const calls: Array<Record<string, unknown>> = [];
    const context = {
      runProviderPrediction: async (req: { params: Record<string, unknown> }) => {
        calls.push(req.params);
        return [[7, 8]];
      }
    };

    const node = new EmbeddingTextNode();
    node.assign({ input: "short" });
    const result = await node.process(
      context as unknown as Parameters<EmbeddingTextNode["process"]>[0]
    );

    expect(calls[0]?.text).toEqual(["short"]);
    expect(result.output).toEqual([7, 8]);
  });

  it("RerankNode routes to rerank and maps scored indices back to documents", async () => {
    const { RerankNode } = await import("@nodetool-ai/text-nodes");
    const calls: Array<{ capability: string; params: Record<string, unknown> }> = [];
    const context = {
      runProviderPrediction: async (req: {
        capability: string;
        params: Record<string, unknown>;
      }) => {
        calls.push(req);
        return [
          { index: 2, score: 0.9 },
          { index: 0, score: 0.4 }
        ];
      }
    };

    const node = new RerankNode();
    node.assign({
      query: "bread",
      documents: ["a", "", "c"],
      top_k: 2,
      model: { provider: "transformers_js", id: "mixedbread-ai/mxbai-rerank-xsmall-v1" }
    });
    const result = await node.process(
      context as unknown as Parameters<RerankNode["process"]>[0]
    );

    expect(calls[0]?.capability).toBe("rerank");
    // The empty document stays, so the provider's indices match the input.
    expect(calls[0]?.params.documents).toEqual(["a", "", "c"]);
    expect(calls[0]?.params.top_k).toBe(2);
    expect(result).toEqual({
      documents: ["c", "a"],
      scores: [0.9, 0.4],
      indices: [2, 0]
    });
  });

  it("RerankNode returns empty lists for no documents without calling a provider", async () => {
    const { RerankNode } = await import("@nodetool-ai/text-nodes");
    let called = false;
    const context = {
      runProviderPrediction: async () => {
        called = true;
        return [];
      }
    };
    const node = new RerankNode();
    node.assign({ query: "bread", documents: [] });
    const result = await node.process(
      context as unknown as Parameters<RerankNode["process"]>[0]
    );
    expect(called).toBe(false);
    expect(result).toEqual({ documents: [], scores: [], indices: [] });
  });
});

describe("AutomaticSpeechRecognitionNode — audio refs", () => {
  it("transcribes an uploaded asset that carries only its id", async () => {
    const { AutomaticSpeechRecognitionNode } = await import(
      "@nodetool-ai/text-nodes"
    );
    const audio = new Uint8Array([1, 2, 3]);
    const resolved: string[] = [];
    const sent: unknown[] = [];
    const context = {
      resolveAssetBytes: async (uri: string) => {
        resolved.push(uri);
        return { bytes: audio };
      },
      runProviderPrediction: async (request: { params: { audio: unknown } }) => {
        sent.push(request.params.audio);
        return { text: "hello" };
      }
    };
    const node = new AutomaticSpeechRecognitionNode();
    node.assign({
      model: { type: "asr_model", provider: "fake", id: "fake-asr" },
      audio: { type: "audio", asset_id: "a".repeat(32) }
    });
    const result = await node.process(context as never);
    expect(resolved).toEqual([`asset://${"a".repeat(32)}`]);
    expect(sent).toEqual([audio]);
    expect(result.text).toBe("hello");
  });
});

describe("EmbeddingTextNode chunkText bounds", () => {
  it("treats fractional chunk_size between 0 and 1 as a single chunk instead of looping infinitely", async () => {
    const { EmbeddingTextNode } = await import("@nodetool-ai/text-nodes");
    const calls: Array<Record<string, unknown>> = [];
    const context = {
      runProviderPrediction: async (req: { params: Record<string, unknown> }) => {
        calls.push(req.params);
        return [[1, 2]];
      }
    };

    const node = new EmbeddingTextNode();
    node.assign({ input: "hello", chunk_size: 0.5 });
    const result = await node.process(
      context as unknown as Parameters<EmbeddingTextNode["process"]>[0]
    );

    expect(calls[0]?.text).toEqual(["hello"]);
    expect(result.output).toEqual([1, 2]);
  });
});

describe("LoadTextFolderNode wildcard patterns", () => {
  it("supports ? wildcards including leading ? without throwing SyntaxError", async () => {
    const { LoadTextFolderNode } = await import("@nodetool-ai/text-nodes");
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loadtext-qmark-"));
    try {
      await fs.writeFile(path.join(dir, "a.txt"), "one");
      await fs.writeFile(path.join(dir, "ab.txt"), "two");

      const node = new LoadTextFolderNode();
      node.assign({ folder: dir, pattern: "?.txt" });
      const { paths, texts } = await node.process();

      expect(paths.map((p) => path.basename(p))).toEqual(["a.txt"]);
      expect(texts).toEqual(["one"]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("matches repeated * wildcards without exponential backtracking", async () => {
    const { LoadTextFolderNode } = await import("@nodetool-ai/text-nodes");
    const fs = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "loadtext-redos-"));
    try {
      await fs.writeFile(path.join(dir, `${"a".repeat(40)}.txt`), "data");

      const node = new LoadTextFolderNode();
      node.assign({ folder: dir, pattern: `${"*a".repeat(25)}b.txt` });
      const startedAt = Date.now();
      const { paths } = await node.process();

      expect(paths).toEqual([]);
      expect(Date.now() - startedAt).toBeLessThan(1000);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("FilterRegexStringNode full_match semantics", () => {
  it("rejects empty string when full_match is true and pattern requires characters", async () => {
    const { FilterRegexStringNode } = await import("@nodetool-ai/text-nodes");
    const node = new FilterRegexStringNode();
    node.assign({ pattern: "abc", full_match: true, value: "" });
    expect(await node.process()).toEqual({});
  });

  it("matches alternations and lazy quantifiers across the entire string when full_match is true", async () => {
    const { FilterRegexStringNode } = await import("@nodetool-ai/text-nodes");
    const alt = new FilterRegexStringNode();
    alt.assign({ pattern: "a|ab", full_match: true, value: "ab" });
    expect(await alt.process()).toEqual({ output: "ab" });

    alt.assign({ value: "ax" });
    expect(await alt.process()).toEqual({});

    const lazy = new FilterRegexStringNode();
    lazy.assign({ pattern: "a+?", full_match: true, value: "aaa" });
    expect(await lazy.process()).toEqual({ output: "aaa" });

    const lazyEnd = new FilterRegexStringNode();
    lazyEnd.assign({ pattern: ".*?b", full_match: true, value: "abcb" });
    expect(await lazyEnd.process()).toEqual({ output: "abcb" });
  });

  it("rejects invalid regex patterns with unmatched parentheses when full_match is true", async () => {
    const { FilterRegexStringNode } = await import("@nodetool-ai/text-nodes");
    const node = new FilterRegexStringNode();
    node.assign({ pattern: "a)(b", full_match: true, value: "ab" });
    expect(await node.process()).toEqual({});
  });
});

describe("TemplateTextNode single-pass substitution", () => {
  it("prevents second-order template injection across variables", async () => {
    const { TemplateTextNode } = await import("@nodetool-ai/text-nodes");
    const node = new TemplateTextNode();
    node.assign({ string: "user={{ user }} token={token}" });
    node.setDynamic("user", "{{ token }} and {token}");
    node.setDynamic("token", "SECRET");

    expect((await node.process()).output).toBe(
      "user={{ token }} and {token} token=SECRET"
    );
  });

  it("prevents self-double-substitution between {{ var }} and {var}", async () => {
    const { TemplateTextNode } = await import("@nodetool-ai/text-nodes");
    const node = new TemplateTextNode();
    node.assign({ string: "{{ a }} / {b}" });
    node.setDynamic("a", "prefix {a} suffix");
    node.setDynamic("b", "prefix {{ b }} suffix");

    expect((await node.process()).output).toBe(
      "prefix {a} suffix / prefix {{ b }} suffix"
    );
  });

  it("leaves unknown and prototype keys intact and preserves $ replacement sequences", async () => {
    const { TemplateTextNode } = await import("@nodetool-ai/text-nodes");
    const node = new TemplateTextNode();
    node.assign({ string: "{{ a }} { a } {{ missing }} {{ toString }}" });
    node.setDynamic("a", "$& $$ $1");

    expect((await node.process()).output).toBe(
      "$& $$ $1 { a } {{ missing }} {{ toString }}"
    );
  });
});

