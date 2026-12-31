/**
 * Ask a language model to write the SVG for a vector layer, or an image
 * model with the `svg_layering` task to generate a layered one.
 *
 * One `generate_text` call with the session's chat model, the same request
 * shape `useRefineBrief` sends. The model answers with markup; the caller
 * passes it through `prepareVectorSvg`, which strips anything an image layer
 * may not hold, so the prompt's rules only spare the model wasted output.
 */

import { useCallback, useEffect, useRef, useState } from "react";

import { rpcRequest } from "../../../lib/websocket/rpcRequest";
import useGlobalChatStore from "../../../stores/GlobalChatStore";
import { resolveMediaUri } from "../../../utils/resolveMediaUri";

/** The answer's ceiling. Detailed illustrations need room for path data. */
export const GENERATE_SVG_MAX_TOKENS = 8192;

export const GENERATE_SVG_SYSTEM_PROMPT = [
  "You write standalone SVG documents for a vector layer in an image editor.",
  "Answer with one complete <svg> element and nothing else: no prose and no Markdown fences.",
  'Set xmlns="http://www.w3.org/2000/svg" and set width, height and viewBox to the requested size.',
  "Use shapes, paths, text, gradients, patterns, clip paths, masks and filters with presentation attributes such as fill and stroke.",
  "Do not use <style>, style attributes, <image>, <foreignObject>, scripts, animation, or external references. A url() may only point at an #id in the same document.",
  "Keep the markup compact: round coordinates and reuse definitions."
].join("\n");

export interface GenerateSvgTarget {
  width: number;
  height: number;
  /** The layer's current SVG, when the request revises an existing layer. */
  currentSvg?: string;
}

export function buildGenerateSvgPrompt(
  request: string,
  target: GenerateSvgTarget
): string {
  const lines = [
    `Size: ${target.width} × ${target.height} px.`,
    "",
    `Request: ${request.trim()}`
  ];
  if (target.currentSvg) {
    lines.push(
      "",
      "The layer currently holds the SVG below. Change it as the request asks and keep what the request does not mention. If the request describes a different image, replace it.",
      "",
      target.currentSvg
    );
  }
  return lines.join("\n");
}

/** The `<svg>…</svg>` element in a model answer, or null when there is none. */
export function extractSvgMarkup(text: string): string | null {
  const start = text.search(/<svg[\s>]/i);
  const end = text.toLowerCase().lastIndexOf("</svg>");
  if (start < 0 || end < start) {
    return null;
  }
  return text.slice(start, end + "</svg>".length);
}

/** One generation, with no React around it. Throws when no SVG comes back. */
export async function requestGeneratedSvg(
  request: string,
  target: GenerateSvgTarget,
  signal?: AbortSignal
): Promise<string> {
  if (request.trim().length === 0) {
    throw new Error("Describe the SVG to generate.");
  }
  const payload: Record<string, unknown> = {
    system: GENERATE_SVG_SYSTEM_PROMPT,
    prompt: buildGenerateSvgPrompt(request, target),
    max_tokens: GENERATE_SVG_MAX_TOKENS
  };
  // Without a chat model the keys stay off the request and the server
  // picks its default, as `useRefineBrief` does.
  const model = useGlobalChatStore.getState().selectedModel;
  if (model?.id) {
    payload.provider = model.provider;
    payload.model = model.id;
  }
  const answer = await rpcRequest("generate_text", payload, undefined, signal);
  const svg = extractSvgMarkup(typeof answer.text === "string" ? answer.text : "");
  if (!svg) {
    throw new Error("The model did not return an SVG. Try again.");
  }
  return svg;
}

/** An image model with the `svg_layering` task, such as Nano Banana 3. */
export interface SvgLayeringModel {
  provider: string;
  id: string;
}

/** Aspect ratios SVG layering models take. The canvas picks the nearest. */
const SVG_LAYERING_ASPECT_RATIOS = [
  "1:1",
  "2:3",
  "3:2",
  "3:4",
  "4:3",
  "4:5",
  "5:4",
  "9:16",
  "16:9",
  "21:9"
] as const;

export function nearestAspectRatio(width: number, height: number): string {
  const target = Math.log(width / height);
  let best: string = SVG_LAYERING_ASPECT_RATIOS[0];
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const ratio of SVG_LAYERING_ASPECT_RATIOS) {
    const [w, h] = ratio.split(":").map(Number);
    const distance = Math.abs(Math.log(w / h) - target);
    if (distance < bestDistance) {
      best = ratio;
      bestDistance = distance;
    }
  }
  return best;
}

/**
 * Size an SVG to the canvas: the root takes the target width and height and
 * keeps its viewBox, so every layer split from it covers the canvas.
 */
export function fitSvgToTarget(svg: string, target: GenerateSvgTarget): string {
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (parsed.querySelector("parsererror") || root.localName !== "svg") {
    return svg;
  }
  if (!root.getAttribute("viewBox")) {
    const width = Number.parseFloat(root.getAttribute("width") ?? "");
    const height = Number.parseFloat(root.getAttribute("height") ?? "");
    if (!(width > 0 && height > 0)) {
      return svg;
    }
    root.setAttribute("viewBox", `0 0 ${width} ${height}`);
  }
  root.setAttribute("width", String(target.width));
  root.setAttribute("height", String(target.height));
  return new XMLSerializer().serializeToString(root);
}

/**
 * One SVG layering generation through `generate_media`. The server saves the
 * SVG as an asset; this reads it back and sizes it to the canvas.
 */
export async function requestLayeredSvg(
  request: string,
  model: SvgLayeringModel,
  target: GenerateSvgTarget,
  signal?: AbortSignal
): Promise<string> {
  if (request.trim().length === 0) {
    throw new Error("Describe the SVG to generate.");
  }
  const result = await rpcRequest(
    "generate_media",
    {
      mode: "svg_layering",
      provider: model.provider,
      model: model.id,
      prompt: request.trim(),
      aspect_ratio: nearestAspectRatio(target.width, target.height),
      variations: 1
    },
    undefined,
    signal
  );
  const assetId = Array.isArray(result.asset_ids) ? result.asset_ids[0] : undefined;
  if (typeof assetId !== "string") {
    throw new Error("The model did not return an SVG. Try again.");
  }
  const url = await resolveMediaUri(`asset://${assetId}`);
  if (!url) {
    throw new Error("The generated SVG could not be found.");
  }
  const response = await fetch(url, { signal });
  if (!response.ok) {
    throw new Error(`The generated SVG could not be read (${response.status}).`);
  }
  const svg = extractSvgMarkup(await response.text());
  if (!svg) {
    throw new Error("The model did not return an SVG. Try again.");
  }
  return fitSvgToTarget(svg, target);
}

export interface GenerateSvgResult {
  /**
   * Resolves the generated markup, or null when cancelled or failed. With a
   * layering model the markup is a layered SVG from that model; without one
   * the chat model writes it.
   */
  generate: (
    request: string,
    target: GenerateSvgTarget,
    layeringModel?: SvgLayeringModel
  ) => Promise<string | null>;
  cancel: () => void;
  generating: boolean;
  error: string | null;
  clearError: () => void;
}

export function useGenerateSvg(): GenerateSvgResult {
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const cancel = useCallback(() => controllerRef.current?.abort(), []);
  useEffect(() => cancel, [cancel]);
  const clearError = useCallback(() => setError(null), []);

  const generate = useCallback(
    async (
      request: string,
      target: GenerateSvgTarget,
      layeringModel?: SvgLayeringModel
    ): Promise<string | null> => {
      controllerRef.current?.abort();
      const controller = new AbortController();
      controllerRef.current = controller;
      setError(null);
      setGenerating(true);
      try {
        const svg = layeringModel
          ? await requestLayeredSvg(request, layeringModel, target, controller.signal)
          : await requestGeneratedSvg(request, target, controller.signal);
        return controller.signal.aborted ? null : svg;
      } catch (cause) {
        if (!controller.signal.aborted) {
          setError(cause instanceof Error ? cause.message : String(cause));
        }
        return null;
      } finally {
        if (controllerRef.current === controller) {
          controllerRef.current = null;
          setGenerating(false);
        }
      }
    },
    []
  );

  return { generate, cancel, generating, error, clearError };
}

export default useGenerateSvg;
