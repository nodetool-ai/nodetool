/**
 * Token estimates for budgeting. One linear pass over the input, with no
 * tokenizer tables. Prefer a vendor-reported count when a reply carries one.
 */
import { isString } from "@nodetool-ai/protocol/guest";
import type { Message, MessageContent } from "./providers/types.js";

/**
 * BPE tokenizers average about 4 bytes of English UTF-8 per token. Counting
 * bytes also charges CJK (3 bytes) and emoji (4 bytes) more than ASCII.
 */
const BYTES_PER_TOKEN = 4;

/**
 * Fraction added to an estimate before it is compared with a hard limit
 * (compaction trigger, turn budget reservation), because a byte count can
 * under-count dense text.
 */
export const ESTIMATE_SAFETY_MARGIN = 0.1;

/** Role markers and separators that each message adds on the wire. */
export const MESSAGE_OVERHEAD_TOKENS = 4;

/**
 * Fixed per-block figures for media. Media usually arrives as an inlined
 * `data:` uri, and counting that base64 scores a 50 KB image at tens of
 * thousands of tokens against a real bill of ~1,600.
 *
 * - Image: 1,600, the top of the common vision-model band (Gemini bills a
 *   large image at 1,000-1,600, GPT-4o high detail near 1,100).
 * - Audio: 2,000, about a minute at Gemini's ~32 tokens/second.
 * - Video: 4,000, a ~15 second clip at ~250-300 tokens/second (1 fps).
 * - Document: 3,000, a few pages of extracted PDF text.
 */
const IMAGE_CONTENT_TOKENS = 1_600;
const AUDIO_CONTENT_TOKENS = 2_000;
const VIDEO_CONTENT_TOKENS = 4_000;
const DOCUMENT_CONTENT_TOKENS = 3_000;

/** Any content block that is neither text nor a modality named above. */
const UNKNOWN_CONTENT_TOKENS = 1_600;

function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        i++;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/** Estimated tokens in `text`. Empty or nullish input is 0. */
export function countTokens(text: string | null | undefined): number {
  if (!text) return 0;
  return Math.ceil(utf8ByteLength(text) / BYTES_PER_TOKEN);
}

/** `tokens` plus {@link ESTIMATE_SAFETY_MARGIN}, rounded up. */
export function withEstimateMargin(tokens: number): number {
  return Math.ceil(tokens * (1 + ESTIMATE_SAFETY_MARGIN));
}

/**
 * Cut `text` to at most `maxTokens` estimated tokens. Returns "" when
 * `maxTokens <= 0`. Never splits a surrogate pair.
 */
export function truncateToTokens(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return "";
  const maxBytes = maxTokens * BYTES_PER_TOKEN;
  let bytes = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    let width = code < 0x80 ? 1 : code < 0x800 ? 2 : 3;
    let units = 1;
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        width = 4;
        units = 2;
      }
    }
    if (bytes + width > maxBytes) return text.slice(0, i);
    bytes += width;
    i += units - 1;
  }
  return text;
}

function contentPartTokens(part: MessageContent): number {
  switch (part.type) {
    case "text":
      return countTokens(part.text);
    case "image_url":
      return IMAGE_CONTENT_TOKENS;
    case "audio":
      return AUDIO_CONTENT_TOKENS;
    case "video":
      return VIDEO_CONTENT_TOKENS;
    case "document":
      return DOCUMENT_CONTENT_TOKENS;
    default: {
      // A block this build does not narrow, such as `thought`. Count its text
      // when it has some. Otherwise it may hold a `data:` uri, so charge the
      // fixed figure.
      const text = (part as { text?: unknown }).text;
      return isString(text) ? countTokens(text) : UNKNOWN_CONTENT_TOKENS;
    }
  }
}

/** Estimated tokens of one message, overhead included. */
export function estimateMessageTokens(message: Message): number {
  let total = MESSAGE_OVERHEAD_TOKENS;
  const content = message.content;
  if (isString(content)) {
    total += countTokens(content);
  } else if (Array.isArray(content)) {
    for (const part of content) {
      total += contentPartTokens(part);
    }
  } else if (content != null) {
    total += countTokens(JSON.stringify(content));
  }
  for (const call of message.toolCalls ?? []) {
    total += countTokens(call.name) + countTokens(JSON.stringify(call.args));
  }
  return total;
}

/** Estimated prompt tokens of `messages`. */
export function estimatePromptTokens(messages: readonly Message[]): number {
  let total = 0;
  for (const message of messages) {
    total += estimateMessageTokens(message);
  }
  return total;
}
