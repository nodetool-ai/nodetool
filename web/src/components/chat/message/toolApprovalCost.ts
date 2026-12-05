/**
 * What a media generation the agent is asking to run would cost.
 *
 * The same lookup the composer's price uses (`getModelUnitPrice`), fed from
 * the tool call's own arguments, so the approval card states the price of the
 * call being approved. Returns null for any other tool and whenever a figure
 * would be invented: no model, no catalog entry, or a catalog that declines.
 */
import { formatUsd, getModelUnitPrice } from "@nodetool-ai/model-pricing";
import type { ModelPriceParams } from "@nodetool-ai/node-sdk/cost-estimate";
import { isObjectLike, isString } from "../../../utils/typePredicates";

export interface ToolCallCost {
  /** The whole call: "$0.42". */
  label: string;
  /** How the figure was reached: "5 s × $0.084/s at 720p". */
  breakdown?: string;
  /** Known-missing costs. The figure is then a lower bound. */
  warnings?: string[];
}

type ParamReader = (args: Record<string, unknown>) => ModelPriceParams;

const positive = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : undefined;

const megapixels = (width: unknown, height: unknown): number | undefined => {
  const w = positive(width);
  const h = positive(height);
  return w && h ? Math.round(((w * h) / 1_000_000) * 100) / 100 : undefined;
};

const resolution = (args: Record<string, unknown>): string | undefined =>
  isString(args["resolution"]) && args["resolution"] ? args["resolution"] : undefined;

const stillParams =
  (widthKey: string, heightKey: string): ParamReader =>
  (args) => ({
    resolution: resolution(args),
    megapixels: megapixels(args[widthKey], args[heightKey])
  });

const clipParams: ParamReader = (args) => ({
  resolution: resolution(args),
  seconds: positive(args["duration_seconds"])
});

/** The tools that spend on a media model, and how their arguments price. */
const PRICED_TOOLS: Readonly<Record<string, ParamReader>> = {
  generate_image: stillParams("width", "height"),
  edit_image: stillParams("target_width", "target_height"),
  generate_video: clipParams,
  animate_image: clipParams,
  generate_video_from_references: clipParams,
  generate_music: (args) => ({ seconds: positive(args["duration_seconds"]) }),
  generate_speech: (args) => ({
    characters: isString(args["text"]) ? args["text"].length : undefined
  })
};

/**
 * The agent passes `model` as an id next to `provider`, or as the whole
 * find_model hit, which carries both.
 */
function selectedModel(
  args: Record<string, unknown>
): { id: string; provider: string | null } | null {
  const model = args["model"];
  const provider = isString(args["provider"]) ? args["provider"] : null;
  if (isString(model) && model) {
    return { id: model, provider };
  }
  if (isObjectLike(model)) {
    const hit = model as Record<string, unknown>;
    const id = isString(hit["id"]) ? hit["id"] : isString(hit["model"]) ? hit["model"] : "";
    if (id) {
      return { id, provider: isString(hit["provider"]) ? hit["provider"] : provider };
    }
  }
  return null;
}

export function estimateToolCallCost(
  toolName: string,
  args: Record<string, unknown> | undefined
): ToolCallCost | null {
  const readParams = PRICED_TOOLS[toolName];
  if (!readParams || !args) {
    return null;
  }
  const model = selectedModel(args);
  if (!model) {
    return null;
  }
  const price = getModelUnitPrice(model, readParams(args));
  if (!price || price.declined || !(price.unit_price > 0)) {
    return null;
  }
  return {
    label: formatUsd(price.unit_price),
    breakdown: price.breakdown,
    warnings: price.warnings
  };
}

/** The words a media call will generate from, for the card to show in full. */
export function toolCallPrompt(
  toolName: string,
  args: Record<string, unknown> | undefined
): string | null {
  if (!PRICED_TOOLS[toolName] || !args) {
    return null;
  }
  const words = toolName === "generate_speech" ? args["text"] : args["prompt"];
  return isString(words) && words.trim() ? words.trim() : null;
}
