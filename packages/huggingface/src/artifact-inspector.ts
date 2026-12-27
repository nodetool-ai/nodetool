/**
 * Lightweight artifact inspectors for cached model files.
 *
 * All inspectors are header/metadata only and avoid loading full tensors.
 * Detected metadata annotates model entries so the UI can present
 * family/component hints (e.g., Flux, SDXL, LLaMA GGUF) without expensive I/O.
 *
 * Supports: safetensors, GGUF, JSON config/model_index.
 * Skips torch .bin inspection (requires PyTorch).
 */

import * as fs from "fs";
import { detectModel } from "./safetensors-inspector.js";
import {
  jsonArray,
  jsonString,
  parseJsonObject,
  type JsonObject,
  type JsonValue
} from "./json.js";
import { tableLookup } from "./lookup.js";

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

export interface ArtifactDetection {
  family: string | null;
  component: string | null;
  confidence: number | null;
  evidence: string[];
}

// ---------------------------------------------------------------------------
// Main entry point
// ---------------------------------------------------------------------------

/**
 * Inspect a collection of cached artifact files and return the strongest signal.
 *
 * Priority: safetensors -> GGUF -> JSON config/model_index.
 * Torch .bin files are skipped (no PyTorch dependency).
 *
 * @param paths - Array of file paths to inspect.
 * @returns Detection result or null if nothing could be determined.
 */
export function inspectPaths(paths: string[]): ArtifactDetection | null {
  if (paths.length === 0) return null;

  const lowerPaths = paths.map((p) => ({
    original: p,
    lower: p.toLowerCase()
  }));

  const safetensors = lowerPaths
    .filter((p) => p.lower.endsWith(".safetensors"))
    .map((p) => p.original);
  const ggufs = lowerPaths
    .filter((p) => p.lower.endsWith(".gguf"))
    .map((p) => p.original);
  const configFiles = lowerPaths
    .filter((p) => p.lower.endsWith("config.json"))
    .map((p) => p.original);
  const modelIndexFiles = lowerPaths
    .filter((p) => p.lower.endsWith("model_index.json"))
    .map((p) => p.original);

  if (safetensors.length > 0) {
    try {
      const stfResult = detectModel(safetensors, 6);
      if (stfResult) {
        return {
          family: stfResult.family,
          component: stfResult.component,
          confidence: stfResult.confidence,
          evidence: stfResult.evidence || []
        };
      }
    } catch {
      // fall through to next format
    }
  }

  if (ggufs.length > 0) {
    const res = detectGguf(ggufs);
    if (res) return res;
  }

  if (configFiles.length > 0 || modelIndexFiles.length > 0) {
    const res = detectFromJson(configFiles, modelIndexFiles);
    if (res) return res;
  }

  return null;
}

// ---------------------------------------------------------------------------
// GGUF detection
// ---------------------------------------------------------------------------

/**
 * Parse GGUF headers to extract arch / quant info.
 *
 * GGUF format:
 * - 4 bytes: magic "GGUF"
 * - 4 bytes: version (uint32 LE)
 * - 8 bytes: tensor_count (uint64 LE)
 * - 8 bytes: kv_count (uint64 LE)
 * - kv_count key-value pairs
 *
 * Only string-type KV pairs are extracted.
 */
export function detectGguf(paths: string[]): ArtifactDetection | null {
  if (paths.length === 0) return null;

  let info: Record<string, string>;
  try {
    info = readGgufHeader(paths[0]);
  } catch {
    return null;
  }

  const arch = (info["general.architecture"] || "").toLowerCase();
  const quant = (info["general.name"] || "").toLowerCase();
  let family: string | null = null;
  const evidence: string[] = [];

  if (arch) {
    evidence.push(`arch=${arch}`);
    if (
      arch.includes("llama") ||
      arch.includes("mistral") ||
      arch.includes("gemma") ||
      arch.includes("qwen")
    ) {
      family = "llama-family";
    } else if (arch.includes("phi")) {
      family = "phi";
    } else if (arch.includes("gptneox")) {
      family = "gpt-neox";
    }
  }

  if (!family && quant.includes("qwen")) {
    family = "qwen-family";
  }

  if (quant) {
    evidence.push(`quant=${quant}`);
  }

  return {
    family: family || "gguf-unknown",
    component: "llm",
    confidence: !arch ? 0.55 : 0.75,
    evidence
  };
}

const GGUF_TYPE_STRING = 8;
const GGUF_TYPE_ARRAY = 9;
const MAX_GGUF_KV_COUNT = 65_536;
const MAX_GGUF_KEY_BYTES = 64 * 1024;
const MAX_GGUF_STRING_BYTES = 1024 * 1024;
const MAX_GGUF_ARRAY_ELEMENTS = 1_000_000;
const MAX_GGUF_ARRAY_DEPTH = 8;

function ggufScalarByteLength(valueType: number): number | null {
  switch (valueType) {
    case 0: // UINT8
    case 1: // INT8
    case 7: // BOOL
      return 1;
    case 2: // UINT16
    case 3: // INT16
      return 2;
    case 4: // UINT32
    case 5: // INT32
    case 6: // FLOAT32
      return 4;
    case 10: // UINT64
    case 11: // INT64
    case 12: // FLOAT64
      return 8;
    default:
      return null;
  }
}

function readExactAtSync(
  fd: number,
  offset: number,
  length: number,
  fileSize: number
): Buffer {
  if (
    length < 0 ||
    !Number.isSafeInteger(length) ||
    BigInt(offset) + BigInt(length) > BigInt(fileSize)
  ) {
    throw new Error("Unexpected EOF while reading GGUF header");
  }
  const buf = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const bytesRead = fs.readSync(
      fd,
      buf,
      totalRead,
      length - totalRead,
      offset + totalRead
    );
    if (bytesRead <= 0) {
      throw new Error("Unexpected EOF while reading GGUF header");
    }
    totalRead += bytesRead;
  }
  return buf;
}

function advanceGgufOffset(
  offset: number,
  delta: bigint,
  fileSize: number
): number {
  if (delta < 0n) {
    throw new Error("Invalid negative GGUF field length");
  }
  const next = BigInt(offset) + delta;
  if (next > BigInt(fileSize)) {
    throw new Error("Unexpected EOF while reading GGUF header");
  }
  return Number(next);
}

function readGgufHeader(filePath: string) {
  const fd = fs.openSync(filePath, "r");
  try {
    const fileSize = fs.fstatSync(fd).size;
    // Header: 4 magic + 4 version + 8 tensor_count + 8 kv_count = 24 bytes
    const headerBuf = readExactAtSync(fd, 0, 24, fileSize);
    if (headerBuf.subarray(0, 4).toString("ascii") !== "GGUF") {
      throw new Error("Not a GGUF file");
    }

    const version = headerBuf.readUInt32LE(4);
    if (version !== 2 && version !== 3) {
      throw new Error(`Unsupported GGUF version: ${version}`);
    }

    const kvCountBig = headerBuf.readBigUInt64LE(16);
    // Each KV entry needs at least 8 (key len) + 4 (value type) + 1 (value) bytes.
    if (
      kvCountBig > BigInt(MAX_GGUF_KV_COUNT) ||
      24n + kvCountBig * 13n > BigInt(fileSize)
    ) {
      throw new Error("Invalid GGUF metadata KV count");
    }
    const kvCount = Number(kvCountBig);

    let offset = 24;
    const info: Record<string, string> = {};

    for (let i = 0; i < kvCount; i++) {
      // Key: uint64 LE length + UTF-8 bytes
      const keyLenBuf = readExactAtSync(fd, offset, 8, fileSize);
      offset += 8;
      const keyLenBig = keyLenBuf.readBigUInt64LE(0);
      if (
        keyLenBig > BigInt(MAX_GGUF_KEY_BYTES) ||
        BigInt(offset) + keyLenBig > BigInt(fileSize)
      ) {
        throw new Error("Invalid GGUF key length");
      }
      const keyLen = Number(keyLenBig);
      const keyBuf = readExactAtSync(fd, offset, keyLen, fileSize);
      offset += keyLen;
      const key = keyBuf.toString("utf-8");

      // Value type: uint32 LE
      const typeBuf = readExactAtSync(fd, offset, 4, fileSize);
      offset += 4;
      const valueType = typeBuf.readUInt32LE(0);

      if (valueType === GGUF_TYPE_STRING) {
        // String: uint64 LE length + UTF-8 bytes
        const strLenBuf = readExactAtSync(fd, offset, 8, fileSize);
        offset += 8;
        const strLenBig = strLenBuf.readBigUInt64LE(0);
        if (BigInt(offset) + strLenBig > BigInt(fileSize)) {
          throw new Error("Invalid GGUF string length");
        }
        if (strLenBig <= BigInt(MAX_GGUF_STRING_BYTES)) {
          const strLen = Number(strLenBig);
          const strBuf = readExactAtSync(fd, offset, strLen, fileSize);
          info[key] = strBuf.toString("utf-8");
          offset += strLen;
        } else {
          // Skip oversized string values without allocating.
          offset = advanceGgufOffset(offset, strLenBig, fileSize);
        }
      } else {
        offset = skipGgufValue(fd, fileSize, offset, valueType, 0);
      }
    }

    return info;
  } finally {
    fs.closeSync(fd);
  }
}

function skipGgufValue(
  fd: number,
  fileSize: number,
  offset: number,
  valueType: number,
  depth: number
): number {
  const scalarSize = ggufScalarByteLength(valueType);
  if (scalarSize !== null) {
    return advanceGgufOffset(offset, BigInt(scalarSize), fileSize);
  }

  if (valueType === GGUF_TYPE_STRING) {
    const lenBuf = readExactAtSync(fd, offset, 8, fileSize);
    const lenBig = lenBuf.readBigUInt64LE(0);
    return advanceGgufOffset(offset + 8, lenBig, fileSize);
  }

  if (valueType === GGUF_TYPE_ARRAY) {
    if (depth >= MAX_GGUF_ARRAY_DEPTH) {
      throw new Error("GGUF array nesting exceeds maximum depth");
    }
    const arrayHeader = readExactAtSync(fd, offset, 12, fileSize);
    const elementType = arrayHeader.readUInt32LE(0);
    const countBig = arrayHeader.readBigUInt64LE(4);
    let nextOffset = offset + 12;

    const elementScalarSize = ggufScalarByteLength(elementType);
    if (elementScalarSize !== null) {
      return advanceGgufOffset(
        nextOffset,
        countBig * BigInt(elementScalarSize),
        fileSize
      );
    }

    if (elementType === GGUF_TYPE_STRING || elementType === GGUF_TYPE_ARRAY) {
      const minElementBytes = elementType === GGUF_TYPE_STRING ? 8n : 12n;
      if (
        countBig > BigInt(MAX_GGUF_ARRAY_ELEMENTS) ||
        BigInt(nextOffset) + countBig * minElementBytes > BigInt(fileSize)
      ) {
        throw new Error("Invalid GGUF array length");
      }
      const count = Number(countBig);
      for (let i = 0; i < count; i++) {
        nextOffset = skipGgufValue(
          fd,
          fileSize,
          nextOffset,
          elementType,
          depth + 1
        );
      }
      return nextOffset;
    }

    throw new Error(`Unsupported GGUF array element type: ${elementType}`);
  }

  throw new Error(`Unsupported GGUF value type: ${valueType}`);
}

// ---------------------------------------------------------------------------
// Diffusers pipeline class name → { family, component } table
// ---------------------------------------------------------------------------

/**
 * Maps known diffusers pipeline class names to { family, component } pairs.
 * Exact string matching avoids the fragility of substring checks.
 */
const _PIPELINE_CLASS_DETECTION = {
  StableDiffusionPipeline: { family: "stable-diffusion", component: "unet" },
  StableDiffusionImg2ImgPipeline: {
    family: "stable-diffusion",
    component: "unet"
  },
  StableDiffusionInpaintPipeline: {
    family: "stable-diffusion",
    component: "unet"
  },
  StableDiffusionUpscalePipeline: {
    family: "stable-diffusion",
    component: "unet"
  },
  StableDiffusionXLPipeline: { family: "sdxl", component: "unet" },
  StableDiffusionXLImg2ImgPipeline: { family: "sdxl", component: "unet" },
  StableDiffusionXLInpaintPipeline: { family: "sdxl", component: "unet" },
  StableDiffusionXLControlNetPipeline: { family: "sdxl", component: "unet" },
  StableDiffusionXLRefinerPipeline: {
    family: "sdxl-refiner",
    component: "unet"
  },
  StableDiffusion3Pipeline: { family: "sd3", component: "transformer" },
  StableDiffusion3Img2ImgPipeline: { family: "sd3", component: "transformer" },
  StableDiffusion3InpaintPipeline: { family: "sd3", component: "transformer" },
  FluxPipeline: { family: "flux", component: "transformer" },
  FluxFillPipeline: { family: "flux", component: "transformer" },
  FluxControlNetPipeline: { family: "flux", component: "transformer" },
  FluxKontextPipeline: { family: "flux", component: "transformer" },
  FluxDepthPipeline: { family: "flux", component: "transformer" },
  FluxReduxPipeline: { family: "flux", component: "transformer" },
  QwenImagePipeline: { family: "qwen-image", component: "transformer" },
  QwenImageEditPlusPipeline: { family: "qwen-image", component: "transformer" },
  PixArtAlphaPipeline: { family: "pixart-alpha", component: "transformer" },
  PixArtSigmaPipeline: { family: "pixart-sigma", component: "transformer" }
} satisfies Readonly<Record<string, { family: string; component: string }>>;

/**
 * Infer family/component from config.json or model_index.json files.
 */
export function detectFromJson(
  configFiles: string[],
  modelIndexFiles: string[]
): ArtifactDetection | null {
  const configs = configFiles.map((p) => safeLoadJson(p));
  const modelIndexes = modelIndexFiles.map((p) => safeLoadJson(p));

  // Check model_index.json for diffusers components
  for (const mi of modelIndexes) {
    if (!mi) continue;

    // Handle _class_name as a string (real diffusers model_index.json format).
    // Use an exact lookup table to avoid fragile substring ordering.
    const className = jsonString(mi._class_name);
    if (className !== null) {
      const detection = tableLookup(_PIPELINE_CLASS_DETECTION, className);
      if (detection) {
        return {
          family: detection.family,
          component: detection.component,
          confidence: 0.75,
          evidence: [`model_index.json _class_name: ${className}`]
        };
      }
    }

    const pipelines = jsonArray(mi.pipelines) ?? jsonArray(mi._class_name);
    if (pipelines) {
      const pipelineStrs = pipelines.map((p: JsonValue) =>
        String(p).toLowerCase()
      );
      if (
        pipelineStrs.some((p: string) => p.includes("unet2dconditionmodel"))
      ) {
        return {
          family: "sd-or-sdxl-unknown",
          component: "unet",
          confidence: 0.6,
          evidence: ["model_index.json lists UNet2DConditionModel"]
        };
      }
    }
    if (mi.transformers) {
      const tfms = jsonArray(mi.transformers);
      if (tfms) {
        const names = tfms.map((t: JsonValue) => String(t).toLowerCase());
        if (names.some((n: string) => n.includes("cliptextmodel"))) {
          return {
            family: "clip-text-encoder",
            component: "text_encoder",
            confidence: 0.55,
            evidence: ["model_index.json lists CLIPTextModel"]
          };
        }
      }
    }
  }

  // Inspect configs (HuggingFace transformer configs)
  for (const cfg of configs) {
    if (!cfg) continue;
    const modelType = String(cfg.model_type ?? "").toLowerCase();
    const archs = (jsonArray(cfg.architectures) ?? []).map((a: JsonValue) =>
      String(a).toLowerCase()
    );
    if (modelType || archs.length > 0) {
      const fam = familyFromModelType(modelType, archs);
      if (fam) return fam;
    }
    // Vision encoders
    if (cfg.vision_config !== undefined && cfg.text_config !== undefined) {
      return {
        family: "multimodal-vision-text",
        component: "vision_text",
        confidence: 0.5,
        evidence: ["config contains both vision_config and text_config"]
      };
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Model type -> family mapping
// ---------------------------------------------------------------------------

/**
 * Map model_type strings and architecture names to families.
 */
export function familyFromModelType(
  modelType: string,
  archs: string[]
): ArtifactDetection | null {
  const mt = modelType;
  const has = (target: string): boolean =>
    mt.includes(target) || archs.some((a) => a.includes(target));

  if (has("bert") && !has("roberta") && !has("deberta")) {
    return {
      family: "bert",
      component: "llm",
      confidence: 0.9,
      evidence: ["model_type/arch includes bert"]
    };
  }
  if (has("roberta")) {
    return {
      family: "roberta",
      component: "llm",
      confidence: 0.9,
      evidence: ["model_type/arch includes roberta"]
    };
  }
  if (has("deberta")) {
    return {
      family: "deberta",
      component: "llm",
      confidence: 0.8,
      evidence: ["model_type/arch includes deberta"]
    };
  }
  if (has("bart")) {
    return {
      family: "opt",
      component: "llm",
      confidence: 0.7,
      evidence: ["model_type/arch includes bart/decoder"]
    };
  }
  if (has("gpt2")) {
    return {
      family: "gpt2",
      component: "llm",
      confidence: 0.7,
      evidence: ["model_type/arch includes gpt2"]
    };
  }
  if (has("clip")) {
    return {
      family: "clip-text-encoder",
      component: "text_encoder",
      confidence: 0.6,
      evidence: ["model_type/arch includes clip"]
    };
  }
  if (has("whisper")) {
    return {
      family: "whisper",
      component: "llm",
      confidence: 0.7,
      evidence: ["model_type/arch includes whisper"]
    };
  }
  if (has("vit")) {
    return {
      family: "vision",
      component: "vision_encoder",
      confidence: 0.5,
      evidence: ["model_type/arch includes vit"]
    };
  }
  if (has("yolos") || has("detr")) {
    return {
      family: "vision",
      component: "detection",
      confidence: 0.6,
      evidence: ["model_type/arch includes yolos/detr"]
    };
  }
  if (has("segformer")) {
    return {
      family: "vision",
      component: "segmentation",
      confidence: 0.6,
      evidence: ["model_type/arch includes segformer"]
    };
  }
  if (has("blip")) {
    return {
      family: "blip",
      component: "vision_text",
      confidence: 0.6,
      evidence: ["model_type/arch includes blip"]
    };
  }
  if (has("llama")) {
    return {
      family: "llama-family",
      component: "llm",
      confidence: 0.7,
      evidence: ["model_type/arch includes llama"]
    };
  }
  if (has("mistral")) {
    return {
      family: "llama-family",
      component: "llm",
      confidence: 0.7,
      evidence: ["model_type/arch includes mistral"]
    };
  }
  if (has("qwen")) {
    return {
      family: "qwen-family",
      component: "llm",
      confidence: 0.7,
      evidence: ["model_type/arch includes qwen"]
    };
  }

  return null;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function safeLoadJson(filePath: string): JsonObject | null {
  try {
    return parseJsonObject(fs.readFileSync(filePath, "utf-8"));
  } catch {
    return null;
  }
}
