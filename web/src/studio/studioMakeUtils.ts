/**
 * Pure prompt-routing and format-inference helpers for the Studio Make flow.
 *
 * Mirrors the guided Cloud shell behavior using NodeTool's real `VIDEO_FORMATS`
 * catalog from the video setup flow.
 */

import { VIDEO_FORMATS, videoFormatById } from "../components/setup/video/formats";

export interface StudioMakeExample {
  id: string;
  title: string;
  description: string;
  hint: string;
  prompt: string;
  /** Prompt expects the user to attach stills or animate images. */
  needsAttachments?: boolean;
}

export const STUDIO_MAKE_EXAMPLES: readonly StudioMakeExample[] = [
  {
    id: "product-photos",
    title: "A product photo set",
    description: "Four pictures from one description. Ready in seconds.",
    hint: "~28 credits · 4 images",
    prompt:
      "Four product photos of a hand-thrown ceramic mug on a linen tablecloth, soft morning light"
  },
  {
    id: "short-film",
    title: "A short film plan",
    description:
      "Six shots with pictures. The agent reads the format from your words.",
    hint: "Free to plan · 6 shots",
    prompt:
      "A 30-second video of a fox in the first snow, vertical, for Instagram"
  },
  {
    id: "business-video",
    title: "A video for my business",
    description:
      "A ready-to-edit video plan built directly from a single sentence.",
    hint: "Free to plan",
    prompt: "A video for my bakery's new cinnamon rolls"
  },
  {
    id: "animate-pictures",
    title: "Animate my pictures",
    description:
      "Attach stills and turn them into a clip with slow camera moves.",
    hint: "Image to video",
    prompt: "Turn these pictures into a 15-second clip with slow camera moves",
    needsAttachments: true
  }
];

export const STUDIO_ASPECTS = ["16:9", "9:16", "1:1"] as const;
export type StudioAspect = (typeof STUDIO_ASPECTS)[number];

export interface StudioStyleOption {
  id: string;
  name: string;
  promptCue: string;
}

export const STUDIO_STYLES: readonly StudioStyleOption[] = [
  { id: "cinematic", name: "Cinematic", promptCue: "Cinematic live-action film photography" },
  { id: "watercolor", name: "Watercolor", promptCue: "Soft hand-painted watercolor illustration" },
  { id: "noir", name: "Noir", promptCue: "High-contrast black and white film noir" },
  { id: "anime", name: "Anime", promptCue: "Expressive Japanese anime feature animation" }
];

const SECONDS_RE = /(\d+)\s*-?\s*(seconds?|secs?|s)\b/i;

export function isVideoPrompt(text: string): boolean {
  return /video|film|clip|animate|animation|second|reel|trailer|movie|\b\d+\s?s\b/i.test(
    text
  );
}

export interface InferredFormat {
  id: string;
  why: string;
}

function matchedWords(text: string, re: RegExp): string {
  const seen = new Map<string, string>();
  const matches = text.match(re) ?? [];
  for (const word of matches) {
    const key = word.toLowerCase();
    if (!seen.has(key)) {
      seen.set(key, word);
    }
  }
  return Array.from(seen.values())
    .map((word) => `“${word}”`)
    .join(" and ");
}

/**
 * Infers one of `VIDEO_FORMATS` from a prompt and attachment count, or returns
 * `null` when the prompt does not settle a format (so Make asks one question).
 */
export function inferVideoFormat(
  text: string,
  attachmentCount: number
): InferredFormat | null {
  if (attachmentCount > 0) {
    return { id: "slideshow", why: "you attached pictures" };
  }
  const secMatch = text.match(SECONDS_RE);
  const seconds = secMatch ? Number(secMatch[1]) : 0;

  const rules: Array<{ re: RegExp; id: string }> = [
    { re: /vertical|9:16|instagram|tiktok|reels?\b|shorts|portrait/gi, id: "social-9x16" },
    { re: /trailer/gi, id: "trailer" },
    { re: /music video|song/gi, id: "music-video" },
    { re: /explainer|explain|tutorial|how to/gi, id: "explainer-60" },
    { re: /slideshow|slides/gi, id: "slideshow" },
    { re: /\bad\b|advert|commercial|spot/gi, id: seconds > 0 && seconds <= 15 ? "ad-15" : "spot-30" }
  ];

  for (const rule of rules) {
    if (rule.re.test(text)) {
      rule.re.lastIndex = 0;
      return { id: rule.id, why: `you said ${matchedWords(text, rule.re)}` };
    }
  }
  return null;
}

export function titleFromPrompt(text: string): string {
  const cleaned = text
    .trim()
    .replace(/^(a|an|the)\s+/i, "")
    .replace(/^\d+[- ]?(second|sec|s)\s+(video|clip|film)\s+(of|about|with)\s+/i, "")
    .replace(/^(video|film|clip)\s+(for|of|about)\s+/i, "")
    .replace(/^(four|\d+)\s+/i, "")
    .replace(/^(a|an|the)\s+/i, "");
  const shortened = cleaned
    .split(/[,.\n]/)[0]
    .split(/\s+/)
    .slice(0, 5)
    .join(" ")
    .replace(/(\s+(a|an|the|of|into|in|on|with|for|to))+$/i, "");
  return shortened
    ? shortened[0].toUpperCase() + shortened.slice(1)
    : "Untitled";
}

export function inferShotCount(
  text: string,
  formatId: string,
  attachmentCount: number
): number {
  const format = videoFormatById(formatId) ?? VIDEO_FORMATS[1];
  if (attachmentCount > 0) {
    return Math.min(attachmentCount, 8);
  }
  const match = text.match(SECONDS_RE);
  if (match && formatId !== "trailer") {
    return Math.min(8, Math.max(3, Math.round(Number(match[1]) / 5)));
  }
  return Math.min(8, format.beatCount);
}

export function inferDurationSeconds(
  text: string,
  formatId: string,
  attachmentCount: number
): number {
  const format = videoFormatById(formatId) ?? VIDEO_FORMATS[1];
  const match = text.match(SECONDS_RE);
  if (match) {
    return Math.max(5, Math.min(60, Number(match[1])));
  }
  if (attachmentCount > 0) {
    return Math.min(attachmentCount, 8) * 5;
  }
  return Math.round(format.durationMs / 1000);
}
