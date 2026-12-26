/**
 * The text capabilities of the `media` module, `generate_text` and
 * `transcribe_audio`, and the argument and message helpers the rest of the
 * module shares with them.
 *
 * They live apart from `media.ts` because they need nothing but the run's
 * context: no asset persistence, no host binaries and no database. The
 * provider sidecar of the native apps (packages/sidecar) bundles this file
 * through `@nodetool-ai/agents/provider-tools`, and its bundle guard refuses
 * every package `media.ts` pulls in beyond that. `media.ts` lists both
 * capabilities in its module, so the registry is unchanged.
 */

import type { Message, MessageContent } from "@nodetool-ai/protocol";
import type { ASRResult, ProcessingContext } from "@nodetool-ai/runtime";
import { transcribeSpeech } from "@nodetool-ai/runtime/speech-audio";
import { modelFromRecord, type ModelArgs } from "./model-args.js";
import { isNonEmptyString, isRecord, isString } from "../utils/type-guards.js";
import type { CapabilityExport, CapabilityRun } from "./types.js";
import { generateTextSpec, transcribeAudioSpec } from "./media.specs.js";
import {
  isStorageReference,
  ownedStorageReference
} from "./storage-reference.js";

export const MAX_INLINE_TEXT_PREVIEW = 500;

/** The output budget of a `generate_text` call that names none, and the most it takes. */
const DEFAULT_TEXT_TOKENS = 2048;
const MAX_TEXT_TOKENS = 16384;

/**
 * The answer to a model that wrote no text. An empty `text` reads as success,
 * and a reasoning model gives it when its reasoning used the whole budget.
 * `maxTokens` is the budget the call named, or undefined for the default.
 */
function noTextError(m: ModelArgs, maxTokens: number | undefined): { error: string } {
  const budget =
    maxTokens === undefined
      ? `the whole default max_tokens of ${DEFAULT_TEXT_TOKENS}`
      : `the whole max_tokens of ${maxTokens}`;
  const fix =
    maxTokens === undefined
      ? `Pass a larger max_tokens, up to ${MAX_TEXT_TOKENS}`
      : maxTokens < MAX_TEXT_TOKENS
        ? "Raise max_tokens"
        : "Pick a model that reasons less with find_model";
  return {
    error:
      `The model ${m.provider}:${m.model} returned no text. A reasoning model can spend ` +
      `${budget} on reasoning before it writes the answer. ${fix}, then retry.`
  };
}

export const generateText: CapabilityExport = {
  spec: generateTextSpec,
  impl: async (run, params) => {
    const m = parseModelArgs(params);
    if ("error" in m) return m;
    const prompt = params["prompt"];
    if (!isNonEmptyString(prompt)) return { error: "prompt is required" };
    const imageValues = params["images"];
    if (imageValues !== undefined && !Array.isArray(imageValues)) {
      return { error: "images must be an array of strings" };
    }
    const images = (imageValues ?? []).filter(isNonEmptyString);
    if (images.length !== (imageValues ?? []).length) {
      return { error: "images must contain only non-empty strings" };
    }
    const resolvedImages: string[] = [];
    for (const image of images) {
      const owned = await resolveOwnedMediaSource(run, image);
      if (!owned.ok) return { error: owned.error };
      resolvedImages.push(owned.uri);
    }
    const content: MessageContent[] = [
      ...resolvedImages.map(imagePart),
      textPart(prompt)
    ];
    const messages: Message[] = [];
    const system = params["system"];
    if (isNonEmptyString(system)) {
      messages.push({ role: "system", content: system });
    }
    messages.push({ role: "user", content });
    const askedTokens = Number(params["max_tokens"]) || undefined;
    const maxTokens = Math.max(
      1,
      Math.min(MAX_TEXT_TOKENS, askedTokens ?? DEFAULT_TEXT_TOKENS)
    );
    try {
      const result = (await run.context.runProviderPrediction({
        provider: m.provider,
        capability: "generate_message",
        model: m.model,
        params: {
          messages,
          max_tokens: maxTokens,
          temperature:
            typeof params["temperature"] === "number"
              ? params["temperature"]
              : 0
        }
      })) as Message;
      const text = messageText(result);
      if (text.trim() === "") {
        return noTextError(m, askedTokens === undefined ? undefined : maxTokens);
      }
      return { type: "text", provider: m.provider, model: m.model, text };
    } catch (error) {
      return predictionError("generate_message", m, error);
    }
  }
};

export const transcribeAudio: CapabilityExport = {
  spec: transcribeAudioSpec,
  impl: async (run, params) => {
    const context = run.context;
    const m = parseModelArgs(params);
    if ("error" in m) return m;
    const inputFile = params["input_file"];
    if (!isNonEmptyString(inputFile))
      return { error: "input_file is required" };

    try {
      const source = await readWorkspaceOrAssetFile(context, inputFile);
      // Providers cap the upload: OpenRouter refuses 48 kHz stereo WAV well
      // under 25 MB. The tier 1 command sends the same compact speech audio.
      const result = await transcribeSpeech(
        source,
        async (audio) =>
          (await context.runProviderPrediction({
            provider: m.provider,
            capability: "automatic_speech_recognition",
            model: m.model,
            params: {
              audio,
              language: params["language"],
              prompt: params["prompt"]
            }
          })) as ASRResult,
        run.signal ? { signal: run.signal } : {}
      );
      const text = result.text;
      return {
        type: "transcription",
        provider: m.provider,
        model: m.model,
        text:
          text.length > MAX_INLINE_TEXT_PREVIEW
            ? text.slice(0, MAX_INLINE_TEXT_PREVIEW) +
              `… [${text.length - MAX_INLINE_TEXT_PREVIEW} chars truncated]`
            : text,
        full_length: text.length,
        chunks: result.chunks.length
      };
    } catch (e) {
      return {
        error: `transcribe failed: ${e instanceof Error ? e.message : String(e)}`
      };
    }
  }
};

function readModelId(value: unknown): string | undefined {
  return isNonEmptyString(value) ? value : undefined;
}

/**
 * A provider rejection, with the model that was called in it.
 *
 * "text_to_video failed: Unprocessable Entity" told a live session nothing:
 * the model it had picked was an image-to-video endpoint, and the message
 * named neither the model nor the way out. `find_model` now filters by
 * direction, and when a provider still refuses, the error says which model to
 * re-pick.
 */
export function predictionError(
  capability: string,
  m: ModelArgs,
  e: unknown
): { error: string } {
  const detail = e instanceof Error ? e.message : String(e);
  return {
    error:
      `${capability} failed for ${m.provider}:${m.model} — ${detail}. ` +
      `If the model does not do ${capability}, pick another with ` +
      `find_model({capability: "${capability}"}).`
  };
}

export function parseModelArgs(
  params: Record<string, unknown>
): ModelArgs | { error: string } {
  const fromModel = modelFromRecord(params.model);
  if (fromModel !== null) return fromModel;
  if (isRecord(params.model) && isNonEmptyString(params.provider)) {
    const nested = params.model;
    const id =
      readModelId(nested.model_id) ??
      readModelId(nested.id) ??
      (isNonEmptyString(nested.model) ? nested.model : undefined);
    if (id !== undefined) {
      return { provider: params.provider, model: id };
    }
  }
  const fromParams = modelFromRecord(params);
  if (fromParams !== null) return fromParams;
  if (isNonEmptyString(params.model) && params.model.includes("/")) {
    const slash = params.model.indexOf("/");
    return {
      provider: params.model.slice(0, slash),
      model: params.model.slice(slash + 1)
    };
  }
  if (!isNonEmptyString(params.provider)) {
    return { error: "provider must be a non-empty string (use find_model)" };
  }
  if (!isNonEmptyString(params.model)) {
    return { error: "model must be a non-empty string (use find_model)" };
  }
  return { provider: params.provider, model: params.model };
}

export async function readWorkspaceOrAssetFile(
  context: ProcessingContext,
  inputFile: string
): Promise<Uint8Array> {
  // asset:// URIs are the primary handle the generate_* capabilities return (an
  // asset is created with no workspace copy), and the docs advertise asset://
  // sources. Route them through the asset resolver — the workspace treats them
  // as literal keys (asset://id.png → key "asset:/id.png") and fails.
  if (inputFile.startsWith("asset://")) {
    const { bytes } = await context.resolveAssetBytes(inputFile);
    if (!bytes) {
      throw new Error(`Asset not found: ${inputFile}`);
    }
    return bytes;
  }
  // Read through the workspace so a cloud deployment behaves like a local one.
  if (!context.workspace) {
    throw new Error("No workspace configured — cannot read input file.");
  }
  const bytes = await context.workspace.read(inputFile);
  if (!bytes) {
    throw new Error(`Input file not found in workspace: ${inputFile}`);
  }
  return bytes;
}

/** Normalize a media source so the context media resolver can inline it. */
export function normalizeMediaSource(source: string): string {
  const trimmed = source.trim();
  if (
    trimmed.startsWith("data:") ||
    trimmed.startsWith("asset://") ||
    /^https?:\/\//i.test(trimmed)
  ) {
    return trimmed;
  }
  // Bare asset ids (what list_images and generate_image return) become
  // asset:// URIs, which resolveMessageMediaUris inlines as data URIs.
  return `asset://${trimmed}`;
}

/**
 * Validate caller-supplied media sources against the tenant storage ownership
 * rule before normalizing for provider resolution.
 */
export async function resolveOwnedMediaSource(
  run: CapabilityRun,
  source: string
): Promise<{ ok: true; uri: string } | { ok: false; error: string }> {
  const trimmed = source.trim();
  const owned = await ownedStorageReference(
    run.context,
    trimmed,
    run.projectId
  );
  if (!owned.ok) return owned;
  return {
    ok: true,
    uri: isStorageReference(owned.ref)
      ? owned.ref
      : normalizeMediaSource(owned.ref)
  };
}

export function imagePart(source: string): MessageContent {
  const trimmed = source.trim();
  return {
    type: "image_url",
    image: {
      type: "image",
      uri: isStorageReference(trimmed)
        ? trimmed
        : normalizeMediaSource(trimmed)
    }
  };
}

export function textPart(text: string): MessageContent {
  return { type: "text", text };
}

/** Pull the text out of a provider response message. */
export function messageText(message: Message): string {
  const content = message.content;
  if (isString(content)) return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part.type === "text" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}
