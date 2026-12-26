/**
 * Shared Kie.ai node helpers: input uploads, the endpoint call, result
 * mapping and cost reporting. The transport (submit, poll, upload, download)
 * lives in the runtime `KieProvider`, reached through the processing context.
 */

import { importHidden } from "@nodetool-ai/config";
import {
  loadMediaRefBytes,
  registerCostReconciler,
  sniffMedia
} from "@nodetool-ai/runtime";
import type {
  EndpointCallResult,
  GenerationRequest,
  ProcessingContext
} from "@nodetool-ai/runtime";
import { imageRefFromBytes } from "@nodetool-ai/runtime/provider-transport";
import type { EncodedImageRef } from "@nodetool-ai/runtime/provider-transport";
import { isBlockedIpLiteral } from "@nodetool-ai/runtime/safe-url";

const KIE = "kie";

function withTaskId(message: string, taskId: string): string {
  return `${message} (taskId: ${taskId})`;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function isPublicHttpUrl(uri: unknown): uri is string {
  if (typeof uri !== "string" || !uri) return false;
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    return false;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return false;
  }
  const bare = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  let end = bare.length;
  while (end > 0 && bare[end - 1] === ".") end -= 1;
  const host = bare.slice(0, end);
  if (
    !host ||
    host === "localhost" ||
    host === "ip6-localhost" ||
    host === "ip6-loopback" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return false;
  }
  return !isBlockedIpLiteral(host);
}

function requireContext(
  context: ProcessingContext | undefined
): ProcessingContext {
  if (!context) throw new Error("KIE nodes need a processing context");
  return context;
}

type MediaKind = "image" | "audio" | "video";

/** The MIME type an upload declares when the bytes do not say. */
const NOMINAL_MIME: Record<MediaKind, string> = {
  image: "image/png",
  audio: "audio/mpeg",
  video: "video/mp4"
};

const KIND_LABEL: Record<MediaKind, string> = {
  image: "Image",
  audio: "Audio",
  video: "Video"
};

/**
 * Resolve a media ref and hand its bytes to KIE's file host, returning the URL
 * KIE reads. A public http(s) uri passes through untouched. The bytes go
 * through the canonical {@link loadMediaRefBytes}, which handles inline
 * `data`, `data:` URIs, `asset://<id>` references, storage URIs and local
 * http(s) URLs.
 */
async function uploadMediaInput(
  kind: MediaKind,
  ref: unknown,
  context: ProcessingContext | undefined
): Promise<string> {
  const label = KIND_LABEL[kind];
  if (!ref || typeof ref !== "object") throw new Error(`${label} is required`);
  const media = ref as Record<string, unknown>;
  const uri = media.uri;
  if (isPublicHttpUrl(uri)) {
    return uri;
  }
  const bytes = await loadMediaRefBytes(media, context);
  if (!bytes) throw new Error(`${label} has no data or URI`);
  const ctx = requireContext(context);
  // Declare the container the bytes carry, so a JPEG is not announced as PNG.
  const sniffed = sniffMedia(bytes);
  const mimeType = sniffed?.kind === kind ? sniffed.mime : NOMINAL_MIME[kind];
  return ctx.uploadProviderMedia({
    provider: KIE,
    bytes,
    mimeType,
    signal: ctx.signal
  });
}

export function uploadImageInput(
  image: unknown,
  context?: ProcessingContext
): Promise<string> {
  return uploadMediaInput("image", image, context);
}

export function uploadAudioInput(
  audio: unknown,
  context?: ProcessingContext
): Promise<string> {
  return uploadMediaInput("audio", audio, context);
}

export function uploadVideoInput(
  video: unknown,
  context?: ProcessingContext
): Promise<string> {
  return uploadMediaInput("video", video, context);
}

function isRefSet(ref: unknown): boolean {
  if (!ref || typeof ref !== "object") return false;
  const r = ref as Record<string, unknown>;
  // A library-picked or freshly-generated ref carries only `asset_id` (with an
  // empty `uri`); `loadMediaRefBytes` resolves it via the context, so treat a
  // non-empty `asset_id` as a source. `null`/`""` stay unset.
  return !!(r.data || r.uri || r.asset_id);
}

export { isRefSet };

export type KieExecuteResult = {
  data: string;
  items: string[];
  taskId: string;
  creditsConsumed?: number;
};

/** One KIE call as a node makes it. */
export interface KieExecuteRequest {
  /** The KIE model name. It also names the call on the generation record. */
  model: string;
  input: Record<string, unknown>;
  capability: GenerationRequest["capability"];
  /** The node id the generation record and cost row are keyed by. */
  nodeId?: string;
  /** Run through the Suno API at this path, e.g. `/api/v1/generate`. */
  sunoEndpoint?: string;
  /** Post once to this endpoint and read `data[responseIdKey]` from the answer. */
  directEndpoint?: string;
  responseIdKey?: string;
  /** Read `resultJson.resultObject[resultObjectKey]` as text instead of downloading. */
  resultObjectKey?: string;
}

/** The generation capability that names a KIE node's output on the ledger. */
export function kieCapability(
  outputType: string,
  useSuno = false
): GenerationRequest["capability"] {
  if (useSuno) return "text_to_music";
  switch (outputType) {
    case "video":
      return "text_to_video";
    case "audio":
      return "text_to_speech";
    case "image":
    default:
      // A text output (an Omni id, a resultObject string) has no closer
      // capability. The FAL pack defaults the same way.
      return "text_to_image";
  }
}

function kieRoute(req: KieExecuteRequest): string | undefined {
  if (req.directEndpoint) return `direct:${req.directEndpoint}`;
  if (req.sunoEndpoint) return `suno:${req.sunoEndpoint}`;
  return undefined;
}

function creditsOf(result: EndpointCallResult): number | undefined {
  const credits = result.metadata?.creditsConsumed;
  return typeof credits === "number" ? credits : undefined;
}

async function downloadResult(
  context: ProcessingContext,
  url: string,
  message: string
): Promise<string> {
  let bytes: Uint8Array;
  try {
    bytes = await context.downloadProviderMedia({
      provider: KIE,
      url,
      signal: context.signal
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`${message}: ${reason}`, { cause: err });
  }
  return Buffer.from(bytes).toString("base64");
}

function parseResultJson(
  output: Record<string, unknown>,
  taskId: string
): Record<string, unknown> {
  const raw = asRecord(output.data)?.resultJson;
  if (raw === undefined || raw === null || raw === "") {
    throw new Error(withTaskId("No resultJson in response", taskId));
  }
  if (typeof raw !== "string") {
    throw new Error(withTaskId("Invalid resultJson in response", taskId));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new Error(withTaskId("Invalid resultJson in response", taskId), {
      cause: err
    });
  }
  const record = asRecord(parsed);
  if (!record) {
    throw new Error(withTaskId("Invalid resultJson in response", taskId));
  }
  return record;
}

/** Read the first result URL out of a finished `recordInfo` body. */
function jobResultUrl(output: Record<string, unknown>, taskId: string): string {
  const resultData = parseResultJson(output, taskId);
  const firstUrl = Array.isArray(resultData.resultUrls)
    ? resultData.resultUrls[0]
    : undefined;
  if (typeof firstUrl !== "string" || !firstUrl.trim()) {
    throw new Error(withTaskId("No resultUrls in resultJson", taskId));
  }
  return firstUrl;
}

function jobResultText(
  output: Record<string, unknown>,
  taskId: string,
  resultObjectKey: string
): string {
  const resultData = parseResultJson(output, taskId);
  const resultObject = asRecord(resultData.resultObject) ?? resultData;
  const value = resultObject[resultObjectKey];
  if (typeof value === "string" && value) {
    return value;
  }
  throw new Error(withTaskId(`No ${resultObjectKey} in resultJson`, taskId));
}

/**
 * Run one KIE call through `context.callProviderEndpoint`, which records the
 * generation, and map KIE's answer to the node's output: base64 media, the
 * text a result object names, or the id a direct endpoint returns.
 */
export async function kieExecute(
  context: ProcessingContext | undefined,
  req: KieExecuteRequest
): Promise<KieExecuteResult> {
  const ctx = requireContext(context);
  const call: Parameters<ProcessingContext["callProviderEndpoint"]>[0] = {
    provider: KIE,
    capability: req.capability,
    model: req.model,
    input: req.input,
    signal: ctx.signal
  };
  const route = kieRoute(req);
  if (route) call.route = route;
  if (req.nodeId) call.nodeId = req.nodeId;
  const result = await ctx.callProviderEndpoint(call);
  const output = asRecord(result.output) ?? {};
  const taskId = result.requestId ?? "";
  const creditsConsumed = creditsOf(result);

  if (req.directEndpoint) {
    const key = req.responseIdKey ?? "";
    const id = asRecord(output.data)?.[key];
    if (typeof id !== "string" || !id) {
      throw new Error(`No ${key} in response: ${JSON.stringify(output)}`);
    }
    return { data: id, items: [id], taskId: "" };
  }

  if (req.sunoEndpoint) {
    const sunoData = asRecord(asRecord(output.data)?.response)?.sunoData;
    if (!Array.isArray(sunoData) || sunoData.length === 0) {
      throw new Error("No sunoData in Suno response");
    }
    const audioUrl = asRecord(sunoData[0])?.audioUrl;
    if (typeof audioUrl !== "string" || !audioUrl.trim()) {
      throw new Error("No audioUrl in Suno response");
    }
    const b64 = await downloadResult(ctx, audioUrl, "Failed to download audio");
    return { data: b64, items: [b64], taskId, creditsConsumed };
  }

  if (req.resultObjectKey) {
    const text = jobResultText(output, taskId, req.resultObjectKey);
    return { data: text, items: [text], taskId, creditsConsumed };
  }
  const url = jobResultUrl(output, taskId);
  const b64 = await downloadResult(
    ctx,
    url,
    withTaskId(`Failed to download from ${url}`, taskId)
  );
  return { data: b64, items: [b64], taskId, creditsConsumed };
}

/** Kie.ai advertises credits at $0.005 each. */
const KIE_USD_PER_CREDIT = 0.005;

export function reportKieProviderCost(
  context: unknown,
  creditsConsumed: number | undefined,
  taskId?: string | null
): void {
  if (creditsConsumed == null || !Number.isFinite(creditsConsumed)) return;
  const setter = (context as { setProviderCost?: unknown } | null | undefined)
    ?.setProviderCost;
  if (typeof setter === "function") {
    const usd = creditsConsumed * KIE_USD_PER_CREDIT;
    (
      setter as (
        p: string,
        a: number,
        u: string,
        details?: {
          billing_unit?: string;
          quantity?: number;
          unit_price?: number;
          currency?: string;
          provider_request_id?: string | null;
        }
      ) => void
    ).call(context, "kie", usd, "USD", {
      billing_unit: "credits",
      quantity: creditsConsumed,
      unit_price: KIE_USD_PER_CREDIT,
      currency: "USD",
      // The task id is what the reconciler looks the charge up by; without it
      // a kie row was never reconciled (design F4).
      provider_request_id: taskId ?? null
    });
  }
}

interface KieBillingProvider {
  fetchBillingCost(requestId: string): Promise<{ creditsConsumed: number } | null>;
}

function isKieBillingProvider(value: unknown): value is KieBillingProvider {
  return (
    typeof (value as Partial<KieBillingProvider> | null)?.fetchBillingCost ===
    "function"
  );
}

async function resolveKieBillingProvider(
  secrets: Record<string, string> | undefined,
  context?: ProcessingContext
): Promise<KieBillingProvider | null> {
  if (context && typeof context.getProvider === "function") {
    const provider = await context.getProvider(KIE);
    return isKieBillingProvider(provider) ? provider : null;
  }
  const runtime = await importHidden<{
    getProvider?: (
      id: string,
      resolver?: (key: string) => string | undefined
    ) => Promise<KieBillingProvider | null>;
  }>("@nodetool-ai/runtime").catch(() => null);
  if (typeof runtime?.getProvider !== "function") return null;
  const provider = await runtime.getProvider(KIE, (key) => secrets?.[key]);
  return isKieBillingProvider(provider) ? provider : null;
}

/**
 * Register the kie reconciler so the tracker can refine kie estimates. The
 * provider reads the task's billed credits with its own key; the credit price
 * stays here.
 */
export function registerKieCostReconciler(): void {
  registerCostReconciler(KIE, async (input) => {
    const context = (input as { context?: ProcessingContext }).context;
    const provider = await resolveKieBillingProvider(input.secrets, context);
    if (!provider) return null;
    const billed = await provider.fetchBillingCost(input.requestId);
    if (!billed || !Number.isFinite(billed.creditsConsumed)) return null;
    return {
      cost: billed.creditsConsumed * KIE_USD_PER_CREDIT,
      currency: "USD",
      quantity: billed.creditsConsumed,
      unit_price: KIE_USD_PER_CREDIT
    };
  });
}

/** Build an ImageRef from the base64 image KIE returns. */
export function kieImageRef(base64: string): Promise<EncodedImageRef> {
  return imageRefFromBytes(new Uint8Array(Buffer.from(base64, "base64")));
}
