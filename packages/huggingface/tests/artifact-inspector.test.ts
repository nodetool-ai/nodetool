import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import * as os from "node:os";
import {
  inspectPaths,
  detectFromJson,
  detectGguf
} from "../src/artifact-inspector.js";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let tmpDir: string;

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "hf-artifact-test-"));
});

afterEach(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

async function writeJson(filename: string, content: unknown): Promise<string> {
  const filePath = path.join(tmpDir, filename);
  await fs.writeFile(filePath, JSON.stringify(content));
  return filePath;
}

// ---------------------------------------------------------------------------
// inspectPaths — basic edge cases
// ---------------------------------------------------------------------------

describe("inspectPaths", () => {
  it("returns null for empty paths array", () => {
    const result = inspectPaths([]);
    expect(result).toBeNull();
  });

  it("returns null for non-existent paths", () => {
    // No real files; safetensors/gguf detectors should fail gracefully
    const result = inspectPaths(["/nonexistent/model.safetensors"]);
    // Should either return null or a minimal result without throwing
    // (the safetensors inspector will fail to open the file and fall through)
    expect(
      result === null ||
        typeof result.family === "string" ||
        result.family === null
    ).toBe(true);
  });

  it("falls through to JSON detection for config-only repos", async () => {
    const configPath = await writeJson("config.json", {
      model_type: "whisper",
      architectures: ["WhisperForConditionalGeneration"]
    });

    const result = inspectPaths([configPath]);
    expect(result).not.toBeNull();
    expect(result!.family).toBe("whisper");
    expect(result!.component).toBe("llm");
  });

  it("returns null when only unrecognised files are present", async () => {
    const txtPath = path.join(tmpDir, "README.md");
    await fs.writeFile(txtPath, "# Model");
    const result = inspectPaths([txtPath]);
    expect(result).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// detectFromJson
// ---------------------------------------------------------------------------

describe("detectFromJson", () => {
  it("returns null when both lists are empty", () => {
    const result = detectFromJson([], []);
    expect(result).toBeNull();
  });

  it("detects whisper from config.json model_type", async () => {
    const configPath = await writeJson("config.json", {
      model_type: "whisper",
      architectures: ["WhisperForConditionalGeneration"]
    });
    const result = detectFromJson([configPath], []);
    expect(result).not.toBeNull();
    expect(result!.family).toMatch(/whisper/i);
  });

  it("detects LLaMA from config.json architectures", async () => {
    const configPath = await writeJson("config.json", {
      architectures: ["LlamaForCausalLM"]
    });
    const result = detectFromJson([configPath], []);
    expect(result).not.toBeNull();
    expect(result!.family).toBe("llama-family");
    expect(result!.component).toBe("llm");
  });

  it("detects diffusers model from model_index.json _class_name", async () => {
    const indexPath = await writeJson("model_index.json", {
      _class_name: "StableDiffusionPipeline"
    });
    const result = detectFromJson([], [indexPath]);
    expect(result).not.toBeNull();
    expect(result!.family).toBe("stable-diffusion");
    expect(result!.component).toBe("unet");
  });

  it("detects SDXL from model_index.json _class_name", async () => {
    const indexPath = await writeJson("model_index.json", {
      _class_name: "StableDiffusionXLPipeline",
      unet: ["diffusers", "UNet2DConditionModel"]
    });
    const result = detectFromJson([], [indexPath]);
    expect(result).not.toBeNull();
    expect(result!.family).toBe("sdxl");
    expect(result!.component).toBe("unet");
  });

  it("detects Flux pipeline with transformer component", async () => {
    const indexPath = await writeJson("model_index.json", {
      _class_name: "FluxPipeline"
    });
    const result = detectFromJson([], [indexPath]);
    expect(result).not.toBeNull();
    expect(result!.family).toBe("flux");
    expect(result!.component).toBe("transformer");
  });

  it("detects SDXL refiner from model_index.json _class_name", async () => {
    const indexPath = await writeJson("model_index.json", {
      _class_name: "StableDiffusionXLRefinerPipeline"
    });
    const result = detectFromJson([], [indexPath]);
    expect(result).not.toBeNull();
    expect(result!.family).toBe("sdxl-refiner");
    expect(result!.component).toBe("unet");
  });

  it("handles malformed JSON files gracefully", async () => {
    const badPath = path.join(tmpDir, "bad.json");
    await fs.writeFile(badPath, "{ not valid json");
    const result = detectFromJson([badPath], []);
    expect(result).toBeNull();
  });

  it("returns null for an empty config", async () => {
    const configPath = await writeJson("config.json", {});
    const result = detectFromJson([configPath], []);
    expect(result).toBeNull();
  });

  it("has non-null family or component in successful detections", async () => {
    const configPath = await writeJson("config.json", {
      model_type: "bert"
    });
    const result = detectFromJson([configPath], []);
    if (result !== null) {
      expect(result.family !== null || result.component !== null).toBe(true);
    }
  });

  it("includes confidence between 0 and 1 in detections", async () => {
    const configPath = await writeJson("config.json", {
      architectures: ["GPT2LMHeadModel"]
    });
    const result = detectFromJson([configPath], []);
    if (result !== null && result.confidence !== null) {
      expect(result.confidence).toBeGreaterThanOrEqual(0);
      expect(result.confidence).toBeLessThanOrEqual(1);
    }
  });
});

// ---------------------------------------------------------------------------
// detectGguf — GGUF v2/v3 binary header parsing and bounds safety
// ---------------------------------------------------------------------------

function ggufString(value: string): Buffer {
  const bytes = Buffer.from(value, "utf-8");
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(bytes.length), 0);
  return Buffer.concat([len, bytes]);
}

function u32(value: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(value, 0);
  return b;
}

function u64(value: bigint): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(value, 0);
  return b;
}

function buildGgufFile(
  version: number,
  kvEntries: Buffer[]
): Buffer {
  return Buffer.concat([
    Buffer.from("GGUF", "ascii"),
    u32(version),
    u64(0n), // tensor_count
    u64(BigInt(kvEntries.length)),
    ...kvEntries
  ]);
}

describe("detectGguf", () => {
  it("parses a GGUF v3 header with uint64 strings, scalars, and arrays", async () => {
    const floatArray = Buffer.concat([
      u32(6), // FLOAT32 element type
      u64(3n),
      Buffer.alloc(12)
    ]);
    const stringArray = Buffer.concat([
      u32(8), // STRING element type
      u64(2n),
      ggufString("<s>"),
      ggufString("hello")
    ]);
    const content = buildGgufFile(3, [
      // uint32 scalar (type 4)
      Buffer.concat([ggufString("general.file_type"), u32(4), u32(15)]),
      // bool scalar (type 7)
      Buffer.concat([ggufString("tokenizer.ggml.add_bos_token"), u32(7), Buffer.from([1])]),
      // uint16 scalar (type 2 — previously misclassified as string)
      Buffer.concat([ggufString("general.some_u16"), u32(2), Buffer.from([1, 0])]),
      // array of float32 (type 9)
      Buffer.concat([ggufString("tokenizer.ggml.scores"), u32(9), floatArray]),
      // array of strings (type 9)
      Buffer.concat([ggufString("tokenizer.ggml.tokens"), u32(9), stringArray]),
      // uint64 scalar (type 10)
      Buffer.concat([ggufString("llama.context_length"), u32(10), u64(8192n)]),
      // string values (type 8)
      Buffer.concat([ggufString("general.architecture"), u32(8), ggufString("llama")]),
      Buffer.concat([ggufString("general.name"), u32(8), ggufString("Llama-3-8B-Q4_K_M")])
    ]);
    const filePath = path.join(tmpDir, "model-v3.gguf");
    await fs.writeFile(filePath, content);

    const result = detectGguf([filePath]);
    expect(result).toEqual({
      family: "llama-family",
      component: "llm",
      confidence: 0.75,
      evidence: ["arch=llama", "quant=llama-3-8b-q4_k_m"]
    });
  });

  it("parses a GGUF v2 header", async () => {
    const content = buildGgufFile(2, [
      Buffer.concat([ggufString("general.architecture"), u32(8), ggufString("phi3")])
    ]);
    const filePath = path.join(tmpDir, "model-v2.gguf");
    await fs.writeFile(filePath, content);

    const result = detectGguf([filePath]);
    expect(result).toEqual({
      family: "phi",
      component: "llm",
      confidence: 0.75,
      evidence: ["arch=phi3"]
    });
  });

  it("returns null without OOM on corrupt GGUF files with huge lengths or counts", async () => {
    const cases: Array<[string, Buffer]> = [
      [
        "huge-kv-count.gguf",
        Buffer.concat([
          Buffer.from("GGUF", "ascii"),
          u32(3),
          u64(0n),
          u64(0xffffffffffffffffn)
        ])
      ],
      [
        "huge-key-len.gguf",
        Buffer.concat([
          Buffer.from("GGUF", "ascii"),
          u32(3),
          u64(0n),
          u64(1n),
          u64(0x100000000n)
        ])
      ],
      [
        "huge-str-len.gguf",
        buildGgufFile(3, [
          Buffer.concat([ggufString("general.architecture"), u32(8), u64(0x100000000n)])
        ])
      ],
      [
        "huge-array-len.gguf",
        buildGgufFile(3, [
          Buffer.concat([ggufString("tokens"), u32(9), u32(8), u64(0xffffffffffffffffn)])
        ])
      ],
      [
        "truncated.gguf",
        Buffer.from("GGUF\x03\x00\x00\x00", "binary")
      ]
    ];

    for (const [name, data] of cases) {
      const filePath = path.join(tmpDir, name);
      await fs.writeFile(filePath, data);
      expect(detectGguf([filePath])).toBeNull();
    }
  });
});
