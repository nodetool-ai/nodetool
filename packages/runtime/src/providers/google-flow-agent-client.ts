/**
 * Shielded wrapper around Google Flow's (`flow.google.com`) native Creative Agent.
 *
 * Callers interact with high-level domain operations (`probeContract`,
 * `configureSettings`, `attachReferences`, `composeBatchPrompt`,
 * `submitAndObserve`, `downloadMedia`, `runBatch`) without knowing about Flow's
 * Angular selectors, ProseMirror mention HTML, `batchexecute` RPC IDs, or
 * BrowserChannel protobuf-JSON array indices.
 *
 * Every operation enforces explicit preconditions before touching the tab and
 * postconditions after. Upstream Flow code or protocol changes are classified
 * into typed drift errors (`drift: true`) with the observed Flow build label
 * (`bl=...`) and bounded diagnostics, distinct from runtime conditions such as
 * CAPTCHAs, consent dialogs, quota limits, or unexpected agent cards.
 *
 * Security boundary: this wrapper never interacts with or bypasses CAPTCHAs,
 * reCAPTCHA challenges, or confirmation/consent modals. If any challenge or
 * unexpected modal appears, it aborts immediately and reports it.
 */
import { createLogger } from "@nodetool-ai/config";
import { z } from "zod";
import {
  sleepWithSignal,
  stageBytesInTab,
  type ExtensionTab
} from "./extension-tab.js";
import {
  FLOW_IMAGE_RATIOS,
  FLOW_IMAGE_SPECS,
  FLOW_VIDEO_RATIOS,
  FLOW_VIDEO_SPECS
} from "./google-flow-models.js";
import {
  detectImageMime,
  extForImageMime,
  sniffImageMime
} from "./image-mime.js";
import {
  WebProviderContractError,
  redactDiagnosticSecrets,
  stripUrlQuery,
  truncateDiagnosticSample,
  validateWebMediaBytes
} from "./web-provider-contract.js";

const log = createLogger("nodetool.runtime.providers.google-flow-agent-client");

export const FLOW_AGENT_HOST = "flow.google.com";
export const FLOW_AGENT_MAX_BATCH_SIZE = 24;
export const FLOW_AGENT_MAX_REFERENCES = 100;

/** Expected Flow frontend contract constants (single source of truth). */
export const FLOW_AGENT_CONTRACT = {
  host: FLOW_AGENT_HOST,
  composerRoot: "flow-creative-agent-prompt-box",
  editorSelector: 'flow-creative-agent-prompt-box div.ProseMirror[role="textbox"]',
  addButtonSelector: 'flow-creative-agent-prompt-box button.add-menu-trigger[aria-label="Add ingredients to the prompt box"]',
  settingsButtonSelector: 'flow-creative-agent-prompt-box button.agent-settings-button',
  submitButtonSelector: 'flow-creative-agent-prompt-box button.generate-icon-button[aria-label="Start generation"]',
  stopButtonSelector: 'flow-creative-agent-prompt-box button[aria-label="Stop generation"]',
  settingsPopoverSelector: ".agent-settings-popover",
  confirmTogglesSelector: "flow-confirm-before-generating-toggles",
  imageDefaultsRowSelector: "button.image-defaults-row",
  videoDefaultsRowSelector: "button.video-defaults-row",
  settingsDialogSelector: "mat-dialog-container",
  aspectTriggerSelector: 'button.aspect-ratio-menu-trigger[aria-label^="Aspect ratio"]',
  ingredientChipSelector: "flow-creative-agent-prompt-box flow-ingredient-chip",
  imageIngredientChipSelector: "flow-creative-agent-prompt-box flow-image-ingredient-chip",
  mentionChipSelector: "span.mention-chip",
  invalidMentionClass: "mention-chip-invalid",
  chatGallerySelector: "flow-chat-media-gallery",
  permissionCardSelector: "flow-permission-message",
  planCardSelector: "flow-plan-card",
  chatTurnSelector: "flow-chat-feed section.feed-section",
  failedTileSelector: "flow-error-tile",
  questionCardSelector: "flow-question-card",
  uploadRpcId: "maseQ",
  mediaRpcId: "as29s",
  streamChannelPath: "/v1/flowCreationAgent/streamCreationAgentChat/channel",
  streamRpcPath: "/google.internal.labs.aisandbox.proto.flow.agent.v1.FlowCreationAgentService/StreamChat",
  imageFullSizeSuffix: "=s0",
  videoMp4Suffix: "=mm,22,15"
} as const;

const BLOCKING_DIALOG_KEYWORDS =
  "rights to use|terms of service|privacy|verify you|captcha|sign in|log in|agree and continue|consent|policy violation|not available|upgrade";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PROJECT_PATH_RE = /^\/project\/([^/?#]+)/;
const EXPECTED_MEDIA_HOSTS = new Set([
  "lh3.googleusercontent.com",
  "flow.google.com",
  "flow-content.google",
  "storage.googleapis.com"
]);

export type FlowAgentPhase =
  | "probe"
  | "observer"
  | "reset"
  | "settings"
  | "upload"
  | "compose"
  | "submit"
  | "observe"
  | "correlate"
  | "download";

export type FlowAgentErrorCode =
  | "FLOW_DOM_CHANGED"
  | "FLOW_RPC_CHANGED"
  | "FLOW_STREAM_CHANGED"
  | "FLOW_MENTION_SCHEMA_CHANGED"
  | "FLOW_MODEL_OPTION_MISSING"
  | "FLOW_NOT_SIGNED_IN"
  | "FLOW_NOT_IN_PROJECT"
  | "FLOW_CHALLENGE_DETECTED"
  | "FLOW_AGENT_STALLED_ON_CARD"
  | "FLOW_AGENT_STREAM_ERROR"
  | "PRECONDITION_FAILED"
  | "POSTCONDITION_FAILED";

const DRIFT_ERROR_CODES: ReadonlySet<FlowAgentErrorCode> = new Set([
  "FLOW_DOM_CHANGED",
  "FLOW_RPC_CHANGED",
  "FLOW_STREAM_CHANGED",
  "FLOW_MENTION_SCHEMA_CHANGED",
  "FLOW_MODEL_OPTION_MISSING"
]);

export interface FlowAgentDiagnostics {
  readonly url?: string;
  readonly flowBuildLabel?: string | null;
  readonly expected?: unknown;
  readonly observed?: unknown;
  readonly missingSelectors?: readonly string[];
  readonly unexpectedSignals?: readonly string[];
  readonly rawSample?: string;
  /** True once a submit click has been dispatched to Flow (never blindly regenerate). */
  readonly submitted?: boolean;
  /** Partial correlated/downloaded items preserved when a terminal error stops later work (F2/F3). */
  readonly partialItems?: readonly CorrelatedBatchItem[];
  readonly unexpectedMediaIds?: readonly string[];
}

export class FlowAgentError extends Error {
  readonly code: FlowAgentErrorCode;
  readonly phase: FlowAgentPhase;
  readonly drift: boolean;
  readonly diagnostics: FlowAgentDiagnostics;

  constructor(
    code: FlowAgentErrorCode,
    phase: FlowAgentPhase,
    message: string,
    diagnostics: FlowAgentDiagnostics = {}
  ) {
    super(message);
    this.name = "FlowAgentError";
    this.code = code;
    this.phase = phase;
    this.drift = DRIFT_ERROR_CODES.has(code);
    const sanitized: { -readonly [K in keyof FlowAgentDiagnostics]: FlowAgentDiagnostics[K] } = {
      ...diagnostics
    };
    if (diagnostics.url !== undefined) {
      sanitized.url = stripUrlQuery(diagnostics.url);
    }
    if (diagnostics.rawSample !== undefined) {
      sanitized.rawSample = redactDiagnosticSecrets(diagnostics.rawSample);
    }
    this.diagnostics = sanitized;
  }
}

export function isFlowDriftError(error: unknown): error is FlowAgentError {
  return error instanceof FlowAgentError && error.drift;
}

export type FlowMediaType = "image" | "video";
export type FlowConfirmPolicy = "always" | "never";
export type FlowThinkingMode = "standard" | "deep";
export type FlowThinkingLevel = "Low" | "Medium" | "High";

export interface FlowReferenceInput {
  readonly key: string;
  readonly label?: string;
  readonly bytes: Uint8Array;
  readonly filename?: string;
}

export interface FlowBatchItemRequest {
  readonly id?: string;
  readonly prompt: string;
  readonly referenceKeys?: readonly string[];
  /** Optional starting-frame reference key for `mediaType: "video"` image-to-video turns. */
  readonly startFrameKey?: string;
  /** Optional ending-frame reference key for `mediaType: "video"` frame-interpolation turns. */
  readonly endFrameKey?: string;
  /** Optional per-item cancellation signal; skipped during download if aborted. */
  readonly signal?: AbortSignal;
}

export interface FlowAgentSettingsInput {
  readonly mediaType: FlowMediaType;
  readonly confirmBeforeGenerating?: FlowConfirmPolicy;
  /**
   * Must be explicitly true to temporarily switch a user's `Always` confirmation
   * preference to `Never` (and restore it in `finally`). When false/omitted,
   * `configureSettings` refuses to disable `Always` confirmation.
   */
  readonly allowDisableConfirmation?: boolean;
  /**
   * True when NodeTool created the project. An `Always` there is not a choice of
   * the user, so it changes to `Never` and stays there.
   */
  readonly projectCreatedByNodeTool?: boolean;
  readonly modelLabel?: string;
  readonly aspectRatio?: string;
  /** Defaults to 1 so Flow does not burn 2x-4x credits per frame. */
  readonly outputCount?: number;
  /** Must be explicitly true to allow `outputCount > 1`. */
  readonly allowMultipleOutputs?: boolean;
  readonly resolution?: string;
  readonly thinkingLevel?: FlowThinkingLevel;
  readonly mode?: FlowThinkingMode;
}

export interface FlowSettingsChangeRecord {
  readonly previousConfirm: FlowConfirmPolicy | null;
  readonly changedConfirm: boolean;
  /**
   * Verified project ID where the temporary confirmation preference change
   * occurred; required for safe project-bound restoration (F48).
   */
  readonly projectId?: string | null;
}

export interface FlowBatchRequest {
  readonly mediaType: FlowMediaType;
  readonly items: readonly FlowBatchItemRequest[];
  readonly references?: readonly FlowReferenceInput[];
  readonly settings?: Omit<FlowAgentSettingsInput, "mediaType">;
  /**
   * Claimed project ID that the tab must still be on before any settings
   * changes, uploads, or submission proceed (F40).
   */
  readonly expectedProjectId?: string | null;
  /** When true, throws POSTCONDITION_FAILED if any item failed, is missing, or has reference mismatch. */
  readonly strict?: boolean;
  /** When true, downloads and magic-byte validates every succeeded media item. */
  readonly download?: boolean;
  /**
   * When true, permits clearing an idle dirty composer on a NodeTool-owned tab.
   * Defaults to false so active user drafts are never wiped. Active streams
   * are always rejected regardless of this flag.
   */
  readonly allowResetComposer?: boolean;
  /** Callback invoked the moment a submit click is dispatched to Flow. */
  readonly onSubmitted?: () => void;
  /**
   * Callback invoked if a temporary confirmation-policy change could not be
   * verified as restored inside the submit lock, so the caller can quarantine
   * subsequent non-opted-in submissions until reconciled under lock (F18).
   */
  readonly onConfirmRestorationPending?: (previousConfirm: FlowConfirmPolicy) => void;
  readonly timeoutMs?: number;
}

export interface RawContractProbeSnapshot {
  readonly href: string;
  readonly hostname: string;
  readonly pathname: string;
  readonly signedIn: boolean;
  readonly flowBuildLabel: string | null;
  readonly captchaVisible: boolean;
  readonly blockingDialog: string | null;
  readonly snackbar: string | null;
  readonly selectors: Readonly<Record<string, boolean>>;
  readonly editorPlaceholder: string | null;
  readonly legacyAgentSwitchPresent: boolean;
  readonly isStreaming: boolean;
  readonly composerText: string;
  readonly ingredientCount: number;
  readonly unexpectedCards: readonly { kind: "permission" | "plan" | "question"; text: string }[];
}

export interface FlowContractSnapshot {
  readonly href: string;
  readonly projectId: string;
  readonly flowBuildLabel: string | null;
  readonly editorPlaceholder: string | null;
  readonly composerDirty: boolean;
  readonly ingredientCount: number;
  readonly isStreaming: boolean;
}

export interface UploadedFlowReference {
  readonly key: string;
  readonly label: string;
  readonly mediaId: string;
  readonly projectId: string;
  readonly workflowId: string;
  readonly fileName: string;
  readonly fifeUrl?: string;
  /**
   * Recorded DOM ingredient-chip identity (`data-media-id`, UUID in img src, or
   * normalized opaque HTTPS FIFE URL `https://flow.google.com/asb/<token>`)
   * used to enforce exact multiset equality between upload and compose (L1, F10).
   */
  readonly chipIdentity?: string;
}

export interface ExpectedMentionSpec {
  readonly itemIndex: number;
  readonly refKey: string;
  readonly mediaId: string;
  readonly label: string;
}

export interface ComposedEditorFingerprint {
  readonly normalizedText: string;
  readonly mentionMediaIds: readonly string[];
}

export interface ComposedBatchPrompt {
  readonly batchTag: string;
  readonly html: string;
  readonly plainText: string;
  readonly itemMarkers: readonly string[];
  readonly expectedMentions: readonly ExpectedMentionSpec[];
  /** Valid normalized live editor text representations derived from the composed HTML/plain prompt (F24). */
  readonly expectedNormalizedTexts?: readonly string[];
  /** Captured live ProseMirror content immediately after compose verification (F24). */
  readonly ownershipFingerprint?: ComposedEditorFingerprint;
}

export type FlowMucStatus = "pending" | "success" | "failed" | "canceled" | "scheduled";

export interface FlowMucEvent {
  readonly mediaId: string;
  readonly statusCode: number;
  readonly status: FlowMucStatus;
  readonly mediaTypeCode: number;
  readonly mediaType: FlowMediaType | "unknown";
  readonly aspectRatio: string | null;
  readonly collectionId: string | null;
  readonly errorCode: string | null;
  readonly workflowId: string | null;
  readonly baseMediaId: string | null;
  readonly referenceMediaIds: readonly string[];
  /** Additional frame/reference UUIDs extracted from explicit protobuf frame slots `[9, 11, 12, 16]` (L16). */
  readonly frameMediaIds?: readonly string[];
  readonly prompt: string;
  readonly modelUsageKey: string | null;
  readonly replacesMediaId: string | null;
  readonly creditCost: number | null;
  readonly errorMessage: string | null;
  /** Accumulated explicit batch markers observed across all updates for this mediaId (F20). */
  readonly observedMarkers?: readonly string[];
  /** True when stream updates for this mediaId reported conflicting known media types (F29). */
  readonly mediaTypeConflict?: boolean;
}

export type FlowStreamEvent =
  | { readonly kind: "muc"; readonly eventId: string | null; readonly muc: FlowMucEvent }
  | { readonly kind: "text"; readonly eventId: string | null; readonly text: string; readonly isThinking: boolean }
  | { readonly kind: "error"; readonly eventId: string | null; readonly code: number | null; readonly message: string }
  | { readonly kind: "permission_card"; readonly eventId: string | null; readonly summary: string }
  | { readonly kind: "plan_card"; readonly eventId: string | null; readonly title: string }
  | { readonly kind: "question_card"; readonly eventId: string | null; readonly prompt: string };

export interface ParsedStreamChunk {
  readonly events: readonly FlowStreamEvent[];
  readonly done: boolean;
  readonly frameCount: number;
  readonly recognizedEventCount: number;
  readonly unrecognizedFrameCount: number;
  readonly unknownEventCount: number;
  readonly unconsumedTrailingBytes?: number;
}

export interface PreparedFlowBatch {
  readonly request: FlowBatchRequest;
  readonly projectId: string;
  readonly flowBuildLabel: string | null;
  readonly uploadedReferences: readonly UploadedFlowReference[];
  readonly composed: ComposedBatchPrompt;
  readonly startCursor: number;
  readonly settingsChange: FlowSettingsChangeRecord;
  readonly submitted: boolean;
  /** Maps submitted local item index -> original `request.items` index when items aborted pre-submit (F8). */
  readonly activeItemIndexMap?: readonly number[];
  /** True when bounded confirmation restoration under lock failed to verify (F18). */
  readonly confirmRestorationPending?: boolean;
}

export interface CorrelatedBatchItem {
  readonly itemIndex: number;
  readonly itemId: string;
  readonly requestedPrompt: string;
  readonly expectedReferenceMediaIds: readonly string[];
  readonly status: "succeeded" | "failed" | "missing";
  readonly matchConfidence: "exact-marker" | "prompt-similarity" | "unmatched";
  readonly mediaId: string | null;
  readonly workflowId: string | null;
  readonly generatedPrompt: string | null;
  readonly observedReferenceMediaIds: readonly string[];
  readonly referenceMismatch: boolean;
  readonly downloadUrl: string | null;
  readonly errorMessage: string | null;
  readonly bytes?: Uint8Array;
  readonly mimeType?: string;
}

export interface FlowAgentBatchResult {
  readonly batchTag: string;
  readonly projectId: string;
  readonly flowBuildLabel: string | null;
  readonly uploadedReferences: readonly UploadedFlowReference[];
  readonly items: readonly CorrelatedBatchItem[];
  readonly unexpectedMediaIds: readonly string[];
  readonly warnings: readonly string[];
}

export interface FlowAgentClientOptions {
  readonly tab: ExtensionTab;
  readonly pollIntervalMs?: number;
  readonly uploadTimeoutMs?: number;
  readonly submitStartTimeoutMs?: number;
  readonly defaultBatchTimeoutMs?: number;
  readonly downloadTimeoutMs?: number;
}

const VALID_IMAGE_RATIOS: ReadonlySet<string> = new Set(FLOW_IMAGE_RATIOS);
const VALID_VIDEO_RATIOS: ReadonlySet<string> = new Set(FLOW_VIDEO_RATIOS);

const BatchItemSchema = z.object({
  id: z.string().trim().min(1).optional(),
  prompt: z.string().trim().min(1, "Prompt must be non-empty"),
  referenceKeys: z.array(z.string().trim().min(1)).optional(),
  startFrameKey: z.string().trim().min(1).optional(),
  endFrameKey: z.string().trim().min(1).optional()
});

function collectItemReferenceKeys(item: {
  readonly startFrameKey?: string;
  readonly endFrameKey?: string;
  readonly referenceKeys?: readonly string[];
}): string[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  const add = (key?: string): void => {
    if (key && !seen.has(key)) {
      seen.add(key);
      keys.push(key);
    }
  };
  add(item.startFrameKey);
  add(item.endFrameKey);
  for (const key of item.referenceKeys ?? []) {
    add(key);
  }
  return keys;
}

const EXISTING_AGENT_CHAT_PATH_RE = /^\/project\/([^/?#]+)\/chat\/([^/?#]+)/i;

function isExistingAgentChatUrl(href: string): boolean {
  try {
    const pathname = new URL(href).pathname;
    const match = EXISTING_AGENT_CHAT_PATH_RE.exec(pathname);
    return Boolean(match && match[2] && match[2].toLowerCase() !== "new");
  } catch {
    return false;
  }
}

const SettingsSchema = z.object({
  mediaType: z.enum(["image", "video"]),
  confirmBeforeGenerating: z.enum(["always", "never"]).optional(),
  allowDisableConfirmation: z.boolean().optional(),
  projectCreatedByNodeTool: z.boolean().optional(),
  modelLabel: z.string().trim().min(1).optional(),
  aspectRatio: z.string().trim().min(1).optional(),
  outputCount: z.number().int().min(1).max(4).optional(),
  allowMultipleOutputs: z.boolean().optional(),
  resolution: z.string().trim().min(1).optional(),
  thinkingLevel: z.enum(["Low", "Medium", "High"]).optional(),
  mode: z.enum(["standard", "deep"]).optional()
});

/** Name a Flow project for the user, from its page title and its address. */
function describeFlowProject(pageTitle: string | undefined, projectId: string): string {
  const name = (pageTitle ?? "").replace(/^Google Flow\s*[-–—|]?\s*/i, "").trim();
  const url = `https://${FLOW_AGENT_HOST}/project/${projectId}`;
  return name ? `"${truncateSample(name, 80)}" (${url})` : url;
}

function truncateSample(raw: unknown, maxLen = 400): string {
  return truncateDiagnosticSample(raw, maxLen);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function stripMediaSuffix(url: string): string {
  return url.replace(/=[^=/]+$/, "");
}

const FIFE_TRANSFORM_SUFFIX_RE =
  /^(?:s\d+|w\d+|h\d+|c|p|n|k|no|nu|rw|rj|rp|rg|rh|mo|iv\d+|fv|fh|r\d+|mm|m\d+|d|v\d+)(?:[-,](?:s\d+|w\d+|h\d+|c|p|n|k|no|nu|rw|rj|rp|rg|rh|mo|iv\d+|fv|fh|r\d+|mm|m\d+|d|v\d+|\d+))*$/i;

const FLOW_ASB_PATH_RE = /^\/asb\/([A-Za-z0-9_-]{4,})(?:=([A-Za-z0-9,-]+))?$/;
const LH3_FIFE_PATH_RE = /^\/((?:(?:asb|gg-dl|gg|a|fife|d|pw)\/)?[A-Za-z0-9_-]{4,})(?:=([A-Za-z0-9,-]+))?$/;
const FLOW_CONTENT_IMAGE_PATH_RE = /^\/image\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

/**
 * Normalize a Flow/FIFE ingredient-chip image `src` into either a verified UUID
 * or a canonical opaque FIFE HTTPS identity, rejecting relative paths,
 * placeholders, unrelated HTTPS origins, query-dependent URLs, and unknown
 * suffixes (L1, F41).
 */
export function normalizeFlowChipUrl(rawSrc: string): string | null {
  const src = rawSrc.trim();
  if (!/^https:\/\//i.test(src)) {
    return null;
  }
  let u: URL;
  try {
    u = new URL(src);
  } catch {
    return null;
  }
  // Reject non-HTTPS, non-default ports (e.g. :8443), and embedded credentials (F41, F49).
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") {
    return null;
  }
  if (u.origin === "https://flow-content.google") {
    const m = FLOW_CONTENT_IMAGE_PATH_RE.exec(u.pathname);
    return m ? m[1]! : null;
  }
  if (u.search || u.hash) {
    return null;
  }
  if (u.origin === "https://flow.google.com") {
    const m = FLOW_ASB_PATH_RE.exec(u.pathname);
    if (!m) return null;
    if (m[2] && !FIFE_TRANSFORM_SUFFIX_RE.test(m[2])) return null;
    return UUID_RE.test(m[1]!) ? m[1]! : `https://flow.google.com/asb/${m[1]!}`;
  }
  if (u.origin === "https://lh3.googleusercontent.com") {
    const m = LH3_FIFE_PATH_RE.exec(u.pathname);
    if (!m) return null;
    if (m[2] && !FIFE_TRANSFORM_SUFFIX_RE.test(m[2])) return null;
    const basePath = m[1]!;
    const lastSegment = basePath.includes("/") ? basePath.slice(basePath.lastIndexOf("/") + 1) : basePath;
    return UUID_RE.test(lastSegment) ? lastSegment : `https://lh3.googleusercontent.com/${basePath}`;
  }
  return null;
}

/**
 * Single shared browser-side ingredient-chip identity extractor used across
 * `check-chips`, `final-chip-count`, and `compose-batch` (L1, F41, F49).
 */
const EXTRACT_FLOW_CHIP_ID_JS = `
const extractChipId = (chip) => {
  const attr =
    chip.getAttribute("data-media-id") ||
    (chip.dataset && chip.dataset.mediaId) ||
    chip.querySelector("[data-media-id]")?.getAttribute("data-media-id") ||
    "";
  if (attr) return attr;
  const src = (chip.querySelector("img")?.getAttribute("src") || "").trim();
  if (!src || !/^https:\\/\\//i.test(src)) return "";
  let u;
  try {
    u = new URL(src);
  } catch {
    return "";
  }
  if (u.protocol !== "https:" || u.port !== "" || u.username !== "" || u.password !== "") return "";
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const fifeSuffixRe = /^(?:s\\d+|w\\d+|h\\d+|c|p|n|k|no|nu|rw|rj|rp|rg|rh|mo|iv\\d+|fv|fh|r\\d+|mm|m\\d+|d|v\\d+)(?:[-,](?:s\\d+|w\\d+|h\\d+|c|p|n|k|no|nu|rw|rj|rp|rg|rh|mo|iv\\d+|fv|fh|r\\d+|mm|m\\d+|d|v\\d+|\\d+))*$/i;
  if (u.origin === "https://flow-content.google") {
    const m = /^\\/image\\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(u.pathname);
    return m ? m[1] : "";
  }
  if (u.search || u.hash) return "";
  if (u.origin === "https://flow.google.com") {
    const m = /^\\/asb\\/([A-Za-z0-9_-]{4,})(?:=([A-Za-z0-9,-]+))?$/.exec(u.pathname);
    if (!m) return "";
    if (m[2] && !fifeSuffixRe.test(m[2])) return "";
    return uuidRe.test(m[1]) ? m[1] : ("https://flow.google.com/asb/" + m[1]);
  }
  if (u.origin === "https://lh3.googleusercontent.com") {
    const m = /^\\/((?:(?:asb|gg-dl|gg|a|fife|d|pw)\\/)?[A-Za-z0-9_-]{4,})(?:=([A-Za-z0-9,-]+))?$/.exec(u.pathname);
    if (!m) return "";
    if (m[2] && !fifeSuffixRe.test(m[2])) return "";
    const basePath = m[1];
    const lastSeg = basePath.includes("/") ? basePath.slice(basePath.lastIndexOf("/") + 1) : basePath;
    return uuidRe.test(lastSeg) ? lastSeg : ("https://lh3.googleusercontent.com/" + basePath);
  }
  return "";
};`;

/**
 * Build the shared browser-side dialog/CAPTCHA classification helper used across
 * probe, dialog-guard, click guards, settings dialogs, and post-submit checks (F46).
 *
 * Ownership exemptions are restricted to phases that explicitly expect Flow's
 * settings popover or defaults dialog, require positive identification beyond a
 * generic `flow-radio-group`, and evaluate blocking language across both text and
 * accessible names (`aria-label` + resolved `aria-labelledby`) before any exemption.
 */
function buildDialogGuardHelpersJs(options?: {
  readonly allowSettingsPopover?: boolean;
  readonly allowDefaultsDialog?: boolean;
}): string {
  const allowSettingsPopover = Boolean(options?.allowSettingsPopover);
  const allowDefaultsDialog = Boolean(options?.allowDefaultsDialog);
  return `
const blockingRe = new RegExp(${JSON.stringify(BLOCKING_DIALOG_KEYWORDS)}, "i");
const allowSettingsPopover = ${JSON.stringify(allowSettingsPopover)};
const allowDefaultsDialog = ${JSON.stringify(allowDefaultsDialog)};
const isVisible = (el) => {
  if (!el) return false;
  const r = el.getBoundingClientRect();
  const s = getComputedStyle(el);
  return r.width > 0 && r.height > 0 && s.display !== "none" && s.visibility !== "hidden" && Number(s.opacity || "1") > 0;
};
const getDialogAccessibleText = (el) => {
  if (!el) return "";
  const parts = [];
  const text = (el.innerText || el.textContent || "").trim();
  if (text) parts.push(text);
  const aria = (el.getAttribute("aria-label") || "").trim();
  if (aria) parts.push(aria);
  const labelledBy = (el.getAttribute("aria-labelledby") || "").trim();
  if (labelledBy) {
    const refText = labelledBy
      .split(/\\s+/)
      .map((id) => (document.getElementById(id)?.textContent || "").trim())
      .filter(Boolean)
      .join(" ")
      .trim();
    if (refText) parts.push(refText);
  }
  return parts.join(" ").trim();
};
const describeDialog = (el) => {
  const desc = getDialogAccessibleText(el);
  return desc ? desc.slice(0, 300) : "blocking dialog";
};
const isOwnedDefaultsDialog = (el) => {
  if (!el || !el.tagName || el.tagName.toLowerCase() !== "mat-dialog-container") return false;
  const accessibleText = getDialogAccessibleText(el);
  if (blockingRe.test(accessibleText)) return false;
  // Require positive structural identification via expected Flow defaults controls
  // (never exempt from free text like "image defaults" or a bare flow-radio-group, F46).
  const hasAspectTrigger = Boolean(el.querySelector('button.aspect-ratio-menu-trigger[aria-label^="Aspect ratio"]'));
  const hasRadioGroup = Boolean(el.querySelector("flow-radio-group"));
  const hasOutputCountRadio = [...el.querySelectorAll('label.radio-option, button[role="radio"], [role="radio"]')].some((r) =>
    /^x[1-4]$/i.test((r.innerText || r.textContent || "").trim())
  );
  return (hasAspectTrigger && (hasRadioGroup || hasOutputCountRadio)) || (hasRadioGroup && hasOutputCountRadio);
};
const isOwnedSettingsPopover = (el) => {
  if (!el || !el.classList.contains("agent-settings-popover")) return false;
  const accessibleText = getDialogAccessibleText(el);
  if (blockingRe.test(accessibleText)) return false;
  return true;
};
const isOwnedFlowSettingsOverlay = (el) => {
  if (!el) return false;
  const accessibleText = getDialogAccessibleText(el);
  if (blockingRe.test(accessibleText)) return false;
  if (allowSettingsPopover && isOwnedSettingsPopover(el)) return true;
  if (allowDefaultsDialog && isOwnedDefaultsDialog(el)) return true;
  return false;
};
const isCaptchaVisible = () =>
  [...document.querySelectorAll('iframe[src*="recaptcha"]')].some((f) => {
    const src = f.getAttribute("src") || "";
    return src.includes("bframe") && isVisible(f);
  });
const findBlockingDialog = () =>
  [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container, dialog[open]')].find((el) => {
    if (!isVisible(el)) return false;
    if (isOwnedFlowSettingsOverlay(el)) return false;
    return true;
  }) || null;`;
}

export function buildFlowDownloadUrl(url: string, mediaType: FlowMediaType): string {
  // Signed CDN URLs (e.g. https://flow-content.google/image/<id>?Expires=...&Signature=...)
  // must not be mutated or their HMAC signature breaks.
  if (url.includes("?") || url.includes("flow-content.google")) {
    return url;
  }
  const base = stripMediaSuffix(url);
  return mediaType === "video"
    ? `${base}${FLOW_AGENT_CONTRACT.videoMp4Suffix}`
    : `${base}${FLOW_AGENT_CONTRACT.imageFullSizeSuffix}`;
}

function assertValidFlowMediaUrl(url: string, phase: FlowAgentPhase, flowBuildLabel?: string | null): string {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    const safeUrl = stripUrlQuery(url) ?? "";
    throw new FlowAgentError(
      "FLOW_RPC_CHANGED",
      phase,
      `Google Flow returned a malformed media URL: ${truncateSample(safeUrl, 120)}`,
      { flowBuildLabel, expected: "https://<google-media-host>/...", observed: safeUrl }
    );
  }
  if (parsed.protocol !== "https:" || !EXPECTED_MEDIA_HOSTS.has(parsed.hostname)) {
    throw new FlowAgentError(
      "FLOW_RPC_CHANGED",
      phase,
      `Google Flow returned media URL on unexpected origin: ${parsed.origin}`,
      { flowBuildLabel, expected: [...EXPECTED_MEDIA_HOSTS], observed: parsed.origin }
    );
  }
  return url;
}

/**
 * Validate caller preconditions before touching the Chrome tab.
 * Throws `FlowAgentError("PRECONDITION_FAILED")` on any contract violation.
 */
export function validateBatchRequest(request: FlowBatchRequest): void {
  if (!request || typeof request !== "object") {
    throw new FlowAgentError("PRECONDITION_FAILED", "probe", "Batch request must be an object");
  }
  if (request.mediaType !== "image" && request.mediaType !== "video") {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "probe",
      `Unsupported mediaType "${String(request.mediaType)}". Expected "image" or "video".`
    );
  }
  if (!Array.isArray(request.items) || request.items.length === 0) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "probe",
      "Batch request must include at least 1 item",
      { expected: `1..${FLOW_AGENT_MAX_BATCH_SIZE}`, observed: Array.isArray(request.items) ? request.items.length : typeof request.items }
    );
  }
  if (request.items.length > FLOW_AGENT_MAX_BATCH_SIZE) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "probe",
      `Batch request has ${request.items.length} items, exceeding maximum ${FLOW_AGENT_MAX_BATCH_SIZE}`,
      { expected: `<= ${FLOW_AGENT_MAX_BATCH_SIZE}`, observed: request.items.length }
    );
  }

  const references = request.references ?? [];
  if (references.length > FLOW_AGENT_MAX_REFERENCES) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "upload",
      `Batch request has ${references.length} references, exceeding Flow Agent cap of ${FLOW_AGENT_MAX_REFERENCES}`,
      { expected: `<= ${FLOW_AGENT_MAX_REFERENCES}`, observed: references.length }
    );
  }

  const refKeys = new Set<string>();
  for (let i = 0; i < references.length; i += 1) {
    const ref = references[i];
    if (!ref || typeof ref.key !== "string" || ref.key.trim().length === 0) {
      throw new FlowAgentError("PRECONDITION_FAILED", "upload", `Reference at index ${i} must have a non-empty key`);
    }
    if (refKeys.has(ref.key)) {
      throw new FlowAgentError("PRECONDITION_FAILED", "upload", `Duplicate reference key "${ref.key}"`);
    }
    if (!(ref.bytes instanceof Uint8Array) || ref.bytes.byteLength === 0) {
      throw new FlowAgentError("PRECONDITION_FAILED", "upload", `Reference "${ref.key}" must contain non-empty image bytes`);
    }
    const sniffed = sniffImageMime(ref.bytes);
    if (!sniffed) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "upload",
        `Reference "${ref.key}" bytes do not match a recognized image container`
      );
    }
    refKeys.add(ref.key);
  }

  const seenItemIds = new Set<string>();
  for (let i = 0; i < request.items.length; i += 1) {
    const parsed = BatchItemSchema.safeParse(request.items[i]);
    if (!parsed.success) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "compose",
        `Invalid batch item at index ${i}: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`
      );
    }
    const itemId = parsed.data.id ?? `item-${i + 1}`;
    if (seenItemIds.has(itemId)) {
      throw new FlowAgentError("PRECONDITION_FAILED", "compose", `Duplicate batch item id "${itemId}"`);
    }
    seenItemIds.add(itemId);
    for (const refKey of collectItemReferenceKeys(parsed.data)) {
      if (!refKeys.has(refKey)) {
        throw new FlowAgentError(
          "PRECONDITION_FAILED",
          "compose",
          `Batch item ${i + 1} references unknown key "${refKey}"`
        );
      }
    }
  }

  if (request.settings) {
    validateSettingsInput({ mediaType: request.mediaType, ...request.settings });
  }
}

/** Validate settings preconditions, including the x1 credit guard. */
export function validateSettingsInput(settings: FlowAgentSettingsInput): void {
  const parsed = SettingsSchema.safeParse(settings);
  if (!parsed.success) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "settings",
      `Invalid Flow Agent settings: ${parsed.error.issues.map((issue) => issue.message).join("; ")}`
    );
  }
  const outputCount = parsed.data.outputCount ?? 1;
  if (outputCount > 1 && !parsed.data.allowMultipleOutputs) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "settings",
      `Refusing outputCount=${outputCount} without allowMultipleOutputs=true to avoid multiplying Flow credit usage`,
      { expected: 1, observed: outputCount }
    );
  }
  if (parsed.data.aspectRatio) {
    const allowed = parsed.data.mediaType === "image" ? VALID_IMAGE_RATIOS : VALID_VIDEO_RATIOS;
    if (!allowed.has(parsed.data.aspectRatio)) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "settings",
        `Unsupported ${parsed.data.mediaType} aspect ratio "${parsed.data.aspectRatio}"`,
        { expected: [...allowed], observed: parsed.data.aspectRatio }
      );
    }
  }
  if (parsed.data.modelLabel) {
    const knownLabels =
      parsed.data.mediaType === "image"
        ? FLOW_IMAGE_SPECS.map((s) => s.menuLabel)
        : FLOW_VIDEO_SPECS.map((s) => s.menuLabel);
    const knownLower = knownLabels.map((l) => l.toLowerCase());
    if (!knownLower.some((l) => l.includes(parsed.data.modelLabel!.toLowerCase()))) {
      log.warn("Requested Flow model label is not in local catalog; will verify against live dialog", {
        mediaType: parsed.data.mediaType,
        modelLabel: parsed.data.modelLabel
      });
    }
  }
}

export interface ProbeContractOptions {
  /** Reject any leftover composer text or ingredient chips. */
  readonly requireCleanComposer?: boolean;
  /** Allow non-empty composer content only when caller explicitly owns it (e.g. post-compose). */
  readonly allowOwnedComposer?: boolean;
  /** Allow active streaming only when caller explicitly expects its own submitted turn (e.g. confirm restore). */
  readonly allowStreaming?: boolean;
  /** Require the active project route to match this project ID before checking selectors (F27). */
  readonly expectedProjectId?: string | null;
  /** Permit owned Flow settings popover overlay during settings/restoration probes (F46). */
  readonly allowSettingsOverlays?: boolean;
}

/**
 * Evaluate a raw DOM probe snapshot from the Flow tab.
 * Classifies runtime blockers vs upstream DOM drift (`FLOW_DOM_CHANGED`).
 */
export function evaluateContractProbe(
  snapshot: RawContractProbeSnapshot,
  options?: ProbeContractOptions
): FlowContractSnapshot {
  const diagBase: FlowAgentDiagnostics = {
    url: snapshot.href,
    flowBuildLabel: snapshot.flowBuildLabel
  };

  if (snapshot.hostname !== FLOW_AGENT_CONTRACT.host) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "probe",
      `Expected tab on ${FLOW_AGENT_CONTRACT.host}, got "${snapshot.hostname || "unknown"}"`,
      { ...diagBase, expected: FLOW_AGENT_CONTRACT.host, observed: snapshot.hostname }
    );
  }

  if (snapshot.captchaVisible) {
    throw new FlowAgentError(
      "FLOW_CHALLENGE_DETECTED",
      "probe",
      "Google Flow is displaying a CAPTCHA challenge. Complete it in Chrome and try again",
      { ...diagBase, unexpectedSignals: ["recaptcha_bframe"] }
    );
  }

  if (snapshot.blockingDialog) {
    throw new FlowAgentError(
      "FLOW_CHALLENGE_DETECTED",
      "probe",
      `Google Flow is showing a blocking dialog ("${snapshot.blockingDialog.split("\n")[0]}"). Complete it in Chrome and try again`,
      { ...diagBase, unexpectedSignals: [snapshot.blockingDialog] }
    );
  }

  if (!snapshot.signedIn) {
    throw new FlowAgentError(
      "FLOW_NOT_SIGNED_IN",
      "probe",
      "Google Flow is not signed in. Sign in at https://flow.google.com in Chrome and try again",
      diagBase
    );
  }

  const projectMatch = PROJECT_PATH_RE.exec(snapshot.pathname);
  if (!projectMatch?.[1]) {
    throw new FlowAgentError(
      "FLOW_NOT_IN_PROJECT",
      "probe",
      `Google Flow tab is not inside a project (${snapshot.pathname}). Open a project and try again`,
      { ...diagBase, expected: "/project/<id>", observed: snapshot.pathname }
    );
  }

  // Enforce expected project identity BEFORE selector drift checks so a project
  // switch onto a page with missing/different selectors never triggers direct fallback (F27).
  if (options?.expectedProjectId && projectMatch[1] !== options.expectedProjectId) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "probe",
      `Google Flow active project "${projectMatch[1]}" does not match expected project "${options.expectedProjectId}"`,
      { ...diagBase, expected: options.expectedProjectId, observed: projectMatch[1] }
    );
  }

  // Check runtime blockers (stall cards, active streams, unowned dirty composer)
  // BEFORE fallback-eligible DOM drift so a permission card, active turn, or
  // unowned user draft hiding/altering selectors never triggers automatic direct
  // generation (F1).
  if (snapshot.unexpectedCards.length > 0) {
    const first = snapshot.unexpectedCards[0]!;
    throw new FlowAgentError(
      "FLOW_AGENT_STALLED_ON_CARD",
      "probe",
      `Google Flow Agent has an active ${first.kind} card blocking new turns: "${truncateSample(first.text, 160)}"`,
      {
        ...diagBase,
        unexpectedSignals: snapshot.unexpectedCards.map((c) => `${c.kind}:${truncateSample(c.text, 80)}`)
      }
    );
  }

  if (snapshot.isStreaming && !options?.allowStreaming) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "probe",
      "Google Flow Agent is already streaming a generation turn",
      { ...diagBase, observed: { isStreaming: true } }
    );
  }

  const composerDirty = snapshot.composerText.trim().length > 0 || snapshot.ingredientCount > 0;
  if (composerDirty && (options?.requireCleanComposer || !options?.allowOwnedComposer)) {
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      "probe",
      "Google Flow Agent composer is not clean (leftover text or ingredients)",
      {
        ...diagBase,
        expected: { composerText: "", ingredientCount: 0 },
        observed: { composerTextLength: snapshot.composerText.trim().length, ingredientCount: snapshot.ingredientCount }
      }
    );
  }

  const requiredKeys = [
    "composerRoot",
    "editor",
    "addButton",
    "settingsButton",
    "submitOrStopButton"
  ] as const;
  const missingSelectors = requiredKeys.filter((key) => !snapshot.selectors[key]);
  if (missingSelectors.length > 0) {
    const legacyHint = snapshot.legacyAgentSwitchPresent
      ? " (legacy Flow Agent switch detected; Flow may have rolled back or changed the composer)"
      : "";
    throw new FlowAgentError(
      "FLOW_DOM_CHANGED",
      "probe",
      `Google Flow Agent UI contract changed: missing required elements [${missingSelectors.join(", ")}]${legacyHint}`,
      {
        ...diagBase,
        missingSelectors,
        observed: snapshot.selectors,
        unexpectedSignals: snapshot.legacyAgentSwitchPresent ? ["legacy_agent_switch"] : undefined
      }
    );
  }

  return {
    href: snapshot.href,
    projectId: projectMatch[1],
    flowBuildLabel: snapshot.flowBuildLabel,
    editorPlaceholder: snapshot.editorPlaceholder,
    composerDirty,
    ingredientCount: snapshot.ingredientCount,
    isStreaming: snapshot.isStreaming
  };
}

/**
 * Extract `wrb.fr` RPC payloads from a Google `batchexecute` chunked response.
 * Throws `FlowAgentError("FLOW_RPC_CHANGED")` if framing is unrecognized.
 */
export function extractBatchExecutePayloads(
  rawBody: string,
  expectedRpcId: string,
  flowBuildLabel?: string | null
): unknown[] {
  const cleaned = rawBody.replace(/^\)\]\}'\s*/, "");
  const payloads: unknown[] = [];
  const lines = cleaned.split(/\r?\n/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^\d+$/.test(trimmed) || !trimmed.startsWith("[")) {
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) {
      continue;
    }
    for (const entry of parsed) {
      if (!Array.isArray(entry)) {
        continue;
      }
      if (entry[0] === "wrb.fr" && entry[1] === expectedRpcId) {
        const inner = entry[2];
        if (typeof inner === "string") {
          try {
            payloads.push(JSON.parse(inner));
          } catch {
            throw new FlowAgentError(
              "FLOW_RPC_CHANGED",
              "upload",
              `Google Flow batchexecute "${expectedRpcId}" inner payload was not valid JSON`,
              { flowBuildLabel, expected: "JSON string", rawSample: truncateSample(inner) }
            );
          }
        } else if (inner !== null && inner !== undefined) {
          payloads.push(inner);
        }
      }
    }
  }

  if (payloads.length === 0) {
    throw new FlowAgentError(
      "FLOW_RPC_CHANGED",
      "upload",
      `Google Flow batchexecute response did not contain expected RPC "${expectedRpcId}"`,
      { flowBuildLabel, expected: `wrb.fr/${expectedRpcId}`, rawSample: truncateSample(rawBody) }
    );
  }
  return payloads;
}

function parseSingleUploadPayload(
  payload: unknown,
  flowBuildLabel?: string | null
): { mediaId: string; projectId: string; workflowId: string; fileName: string } {
  if (!Array.isArray(payload) || !Array.isArray(payload[0])) {
    throw new FlowAgentError(
      "FLOW_RPC_CHANGED",
      "upload",
      `Flow upload RPC "${FLOW_AGENT_CONTRACT.uploadRpcId}" returned unexpected payload shape`,
      { flowBuildLabel, expected: "[[mediaId, projectId, workflowId, ...], ...]", rawSample: truncateSample(payload) }
    );
  }
  const mediaRow = payload[0] as unknown[];
  const workflowRow = Array.isArray(payload[1]) ? (payload[1] as unknown[]) : [];
  const mediaId = typeof mediaRow[0] === "string" ? mediaRow[0].trim() : "";
  const projectId = typeof mediaRow[1] === "string" ? mediaRow[1].trim() : "";
  const workflowId = typeof mediaRow[2] === "string" ? mediaRow[2].trim() : "";
  const metaRow = Array.isArray(workflowRow[3]) ? (workflowRow[3] as unknown[]) : [];
  const fileName = typeof metaRow[0] === "string" ? metaRow[0] : "";

  if (!UUID_RE.test(mediaId) || !UUID_RE.test(projectId)) {
    throw new FlowAgentError(
      "FLOW_RPC_CHANGED",
      "upload",
      `Flow upload RPC "${FLOW_AGENT_CONTRACT.uploadRpcId}" did not return valid UUID mediaId/projectId`,
      {
        flowBuildLabel,
        expected: "UUID mediaId at [0][0] and projectId at [0][1]",
        observed: { mediaId, projectId, workflowId },
        rawSample: truncateSample(payload)
      }
    );
  }

  return { mediaId, projectId, workflowId, fileName };
}

/** Parse and strictly validate ALL `maseQ` upload payloads in a batchexecute response (F22). */
export function parseBatchExecuteUploadResponses(
  rawBody: string,
  flowBuildLabel?: string | null
): { mediaId: string; projectId: string; workflowId: string; fileName: string }[] {
  const payloads = extractBatchExecutePayloads(rawBody, FLOW_AGENT_CONTRACT.uploadRpcId, flowBuildLabel);
  return payloads.map((payload) => parseSingleUploadPayload(payload, flowBuildLabel));
}

/** Parse and strictly validate Flow's `maseQ` image upload response. */
export function parseBatchExecuteUploadResponse(
  rawBody: string,
  flowBuildLabel?: string | null
): { mediaId: string; projectId: string; workflowId: string; fileName: string } {
  return parseBatchExecuteUploadResponses(rawBody, flowBuildLabel)[0]!;
}

function findAllHttpsUrlsInValue(
  value: unknown,
  out: string[] = [],
  seen: Set<object> = new Set()
): string[] {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^https:\/\//i.test(trimmed)) {
      out.push(trimmed);
    }
    return out;
  }
  if (!value || typeof value !== "object") {
    return out;
  }
  if (seen.has(value)) {
    return out;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      findAllHttpsUrlsInValue(item, out, seen);
    }
  } else {
    for (const item of Object.values(value as Record<string, unknown>)) {
      findAllHttpsUrlsInValue(item, out, seen);
    }
  }
  return out;
}

/** Extract all decoded RPC IDs from a `batchexecute` URL's `rpcids` query parameter (F52). */
function extractBatchExecuteRpcIds(url: string): Set<string> {
  try {
    const parsed = new URL(url, `https://${FLOW_AGENT_HOST}`);
    const raw = parsed.searchParams.get("rpcids") ?? "";
    if (!raw) return new Set();
    return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
  } catch {
    const m = /[?&]rpcids=([^&#]+)/.exec(url);
    if (!m?.[1]) return new Set();
    try {
      return new Set(decodeURIComponent(m[1]).split(",").map((s) => s.trim()).filter(Boolean));
    } catch {
      return new Set(m[1].split(/,|%2c/i).map((s) => s.trim()).filter(Boolean));
    }
  }
}

interface ParsedMediaResponseEntry {
  readonly mediaId: string;
  readonly projectId: string;
  readonly workflowId: string;
  readonly fifeUrl: string;
  readonly fifeUrls: readonly string[];
  /** Authoritative video start/end frame UUIDs from `as29s` `payload[5][6][1][1]` (L16b). */
  readonly inputMediaIds: readonly string[];
}

function parseSingleMediaPayload(
  payload: unknown,
  flowBuildLabel?: string | null
): ParsedMediaResponseEntry {
  if (!Array.isArray(payload)) {
    throw new FlowAgentError(
      "FLOW_RPC_CHANGED",
      "observe",
      `Flow media RPC "${FLOW_AGENT_CONTRACT.mediaRpcId}" returned unexpected payload shape`,
      { flowBuildLabel, expected: "[mediaId, projectId, workflowId, ...]", rawSample: truncateSample(payload) }
    );
  }
  const mediaId = typeof payload[0] === "string" ? payload[0].trim() : "";
  const projectId = typeof payload[1] === "string" ? payload[1].trim() : "";
  const workflowId = typeof payload[2] === "string" ? payload[2].trim() : "";
  const rawUrls = findAllHttpsUrlsInValue(payload.slice(3));
  const uniqueUrls = [...new Set(rawUrls)];

  if (!UUID_RE.test(mediaId) || !UUID_RE.test(projectId) || uniqueUrls.length === 0) {
    throw new FlowAgentError(
      "FLOW_RPC_CHANGED",
      "observe",
      `Flow media RPC "${FLOW_AGENT_CONTRACT.mediaRpcId}" missing valid mediaId, projectId, or FIFE URL`,
      {
        flowBuildLabel,
        expected: "UUID mediaId at [0], UUID projectId at [1], and https FIFE URL",
        observed: { mediaId, projectId, hasUrl: uniqueUrls.length > 0 },
        rawSample: truncateSample(payload)
      }
    );
  }

  for (const url of uniqueUrls) {
    assertValidFlowMediaUrl(url, "observe", flowBuildLabel);
  }
  // L16b: Live Flow `i2v` / `i2v_fl` videos report authoritative start/end frame
  // UUIDs in `as29s` `payload[5][6][1][1]` as `[null, roleCode (1=start|2=end), uuid]`.
  const excludedIds = new Set<string>([mediaId, projectId, ...(workflowId ? [workflowId] : [])]);
  const inputMediaIdSet = new Set<string>();
  const p5 = payload[5];
  const p56 = Array.isArray(p5) ? p5[6] : null;
  const p561 = Array.isArray(p56) ? p56[1] : null;
  const frameTuples = Array.isArray(p561) && Array.isArray(p561[1]) ? (p561[1] as unknown[]) : [];
  for (const entry of frameTuples) {
    if (
      Array.isArray(entry) &&
      (entry[1] === 1 || entry[1] === 2) &&
      typeof entry[2] === "string"
    ) {
      const candidate = entry[2].trim();
      if (UUID_RE.test(candidate) && !excludedIds.has(candidate)) {
        inputMediaIdSet.add(candidate);
      }
    }
  }
  return {
    mediaId,
    projectId,
    workflowId,
    fifeUrl: uniqueUrls[0]!,
    fifeUrls: uniqueUrls,
    inputMediaIds: [...inputMediaIdSet]
  };
}

/**
 * Extract and validate every `as29s` entry in a batchexecute response in isolation
 * so malformed outer frames or malformed siblings never cause valid contradictory
 * siblings to be discarded, while reporting `malformedCount` so callers can reject
 * truncated or corrupted correlation (F47).
 */
function parseBatchExecuteMediaResponsesIsolated(
  rawBody: string,
  flowBuildLabel?: string | null
): { entries: ParsedMediaResponseEntry[]; malformedCount: number } {
  const cleaned = rawBody.replace(/^\)\]\}'\s*/, "");
  const lines = cleaned.split(/\r?\n/);
  const entries: ParsedMediaResponseEntry[] = [];
  let malformedCount = 0;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || /^\d+$/.test(trimmed)) {
      continue;
    }
    if (!trimmed.startsWith("[")) {
      malformedCount += 1;
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      malformedCount += 1;
      continue;
    }
    if (!Array.isArray(parsed)) {
      malformedCount += 1;
      continue;
    }
    for (const entry of parsed) {
      if (!Array.isArray(entry)) {
        malformedCount += 1;
        continue;
      }
      if (entry[0] === "wrb.fr" && entry[1] === FLOW_AGENT_CONTRACT.mediaRpcId) {
        const inner = entry[2];
        let payload: unknown;
        if (typeof inner === "string") {
          try {
            payload = JSON.parse(inner);
          } catch {
            malformedCount += 1;
            continue;
          }
        } else if (inner !== null && inner !== undefined) {
          payload = inner;
        } else {
          malformedCount += 1;
          continue;
        }
        try {
          entries.push(parseSingleMediaPayload(payload, flowBuildLabel));
        } catch {
          malformedCount += 1;
        }
      }
    }
  }
  return { entries, malformedCount };
}

/** Parse and strictly validate ALL `as29s` media lookup payloads in a batchexecute response (F47). */
export function parseBatchExecuteMediaResponses(
  rawBody: string,
  flowBuildLabel?: string | null
): Array<{
  mediaId: string;
  projectId: string;
  workflowId: string;
  fifeUrl: string;
  fifeUrls: readonly string[];
  inputMediaIds: readonly string[];
}> {
  const payloads = extractBatchExecutePayloads(rawBody, FLOW_AGENT_CONTRACT.mediaRpcId, flowBuildLabel);
  return payloads.map((payload) => parseSingleMediaPayload(payload, flowBuildLabel));
}

export function selectFlowMediaUrlForType(
  urls: readonly string[],
  mediaType: FlowMediaType
): string | null {
  const classify = (rawUrl: string): "video" | "image" | "fife-asb" | "other" => {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return "other";
    }
    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname.toLowerCase();
    // Require unambiguous path classification: reject `/image/` paths for video
    // regardless of filename/extension, require trailing asset segment after `/video/` or `/image/`,
    // and reject unclassified paths for both types (L15).
    const hasVideoSegment = /(?:^|\/)video\//.test(path);
    const hasImageSegment = /(?:^|\/)image\//.test(path);
    if (hasVideoSegment && !hasImageSegment) {
      return "video";
    }
    if (hasImageSegment && !hasVideoSegment) {
      return "image";
    }
    // FIFE /asb/ asset URLs (lh3.googleusercontent.com/asb/... or flow.google.com/asb/...)
    // support both `=s0` (image) and `=mm,22,15` (video) suffixes.
    if (
      (host === "lh3.googleusercontent.com" || host === "flow.google.com") &&
      path.startsWith("/asb/")
    ) {
      return "fife-asb";
    }
    return "other";
  };

  if (mediaType === "video") {
    const explicitVideo = urls.find((u) => classify(u) === "video");
    if (explicitVideo) {
      return explicitVideo;
    }
    const fifeAsb = urls.find((u) => classify(u) === "fife-asb");
    return fifeAsb ?? null;
  }

  const explicitImage = urls.find((u) => classify(u) === "image");
  if (explicitImage) {
    return explicitImage;
  }
  const fifeAsb = urls.find((u) => classify(u) === "fife-asb");
  return fifeAsb ?? null;
}

/** Parse and strictly validate Flow's `as29s` media lookup response (first payload). */
export function parseBatchExecuteMediaResponse(
  rawBody: string,
  flowBuildLabel?: string | null
): { mediaId: string; projectId: string; workflowId: string; fifeUrl: string } {
  const first = parseBatchExecuteMediaResponses(rawBody, flowBuildLabel)[0]!;
  return {
    mediaId: first.mediaId,
    projectId: first.projectId,
    workflowId: first.workflowId,
    fifeUrl: first.fifeUrl
  };
}

function mapMucStatus(code: number, flowBuildLabel?: string | null): FlowMucStatus {
  switch (code) {
    case 1:
    case 2:
      return "pending";
    case 3:
      return "success";
    case 4:
    case 7:
      return "failed";
    case 5:
      return "canceled";
    case 6:
      return "scheduled";
    default:
      throw new FlowAgentError(
        "FLOW_STREAM_CHANGED",
        "observe",
        `Google Flow stream emitted unrecognized Muc status enum value: ${code}`,
        { flowBuildLabel, expected: [1, 2, 3, 4, 5, 6, 7], observed: code }
      );
  }
}

function mapMucMediaType(code: number, flowBuildLabel?: string | null): FlowMediaType | "unknown" {
  switch (code) {
    case 0:
      return "unknown";
    case 1:
      return "image";
    case 2:
      return "video";
    default:
      throw new FlowAgentError(
        "FLOW_STREAM_CHANGED",
        "observe",
        `Google Flow stream emitted unrecognized Muc mediaType enum value: ${code}`,
        { flowBuildLabel, expected: [0, 1, 2], observed: code }
      );
  }
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function asStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

function extractUuidStringsFromSlot(
  value: unknown,
  out: Set<string>,
  seen: Set<object> = new Set()
): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (UUID_RE.test(trimmed)) {
      out.add(trimmed);
    }
    return;
  }
  if (!value || typeof value !== "object" || seen.has(value)) {
    return;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) {
      extractUuidStringsFromSlot(item, out, seen);
    }
  } else {
    for (const item of Object.values(value as Record<string, unknown>)) {
      extractUuidStringsFromSlot(item, out, seen);
    }
  }
}

/**
 * Parse a protobuf-JSON `Muc` array (`Puc` oneof tag 20, index 19).
 * Validates required field types to detect upstream protobuf layout drift.
 */
export function parseMucEvent(raw: unknown, flowBuildLabel?: string | null): FlowMucEvent {
  if (!Array.isArray(raw)) {
    throw new FlowAgentError(
      "FLOW_STREAM_CHANGED",
      "observe",
      "Flow stream Muc payload (tag 20) is not an array",
      { flowBuildLabel, expected: "protobuf-JSON array", rawSample: truncateSample(raw) }
    );
  }
  const mediaId = asStringOrNull(raw[0]);
  const statusCode = typeof raw[1] === "number" ? raw[1] : NaN;
  const mediaTypeCode = typeof raw[2] === "number" ? raw[2] : 0;

  if (!mediaId || !Number.isInteger(statusCode)) {
    throw new FlowAgentError(
      "FLOW_STREAM_CHANGED",
      "observe",
      "Flow stream Muc payload missing mediaId [0] or integer status [1]",
      {
        flowBuildLabel,
        expected: { mediaId: "string", statusCode: "integer 1..7" },
        observed: { mediaId: raw[0], statusCode: raw[1] },
        rawSample: truncateSample(raw)
      }
    );
  }

  const collectionId = asStringOrNull(raw[5]);
  const workflowId = asStringOrNull(raw[8]);
  const referenceMediaIds = asStringArray(raw[10]);
  const replacesMediaId = asStringOrNull(raw[15]);
  const excludedIdentifiers = new Set<string>(
    [mediaId, collectionId, workflowId, replacesMediaId].filter((id): id is string => typeof id === "string")
  );
  // L16: Validate baseMediaId [9] and explicit frame slots [11, 12, 16] with the
  // same UUID + identifier-exclusion rules (never retaining prompt text [13] or
  // output/workflow/collection/replace IDs).
  const rawBaseMediaId = asStringOrNull(raw[9]);
  const trimmedBaseMediaId = rawBaseMediaId ? rawBaseMediaId.trim() : null;
  const baseMediaId =
    trimmedBaseMediaId && UUID_RE.test(trimmedBaseMediaId) && !excludedIdentifiers.has(trimmedBaseMediaId)
      ? trimmedBaseMediaId
      : null;

  const frameUuidSet = new Set<string>();
  for (const slot of [raw[9], raw[11], raw[12], raw[16]]) {
    extractUuidStringsFromSlot(slot, frameUuidSet);
  }
  for (const excluded of excludedIdentifiers) {
    frameUuidSet.delete(excluded);
  }
  for (const refId of referenceMediaIds) {
    frameUuidSet.delete(refId);
  }
  const frameMediaIds = [...frameUuidSet];

  const mucEvent: FlowMucEvent = {
    mediaId,
    statusCode,
    status: mapMucStatus(statusCode, flowBuildLabel),
    mediaTypeCode,
    mediaType: mapMucMediaType(mediaTypeCode, flowBuildLabel),
    aspectRatio: asStringOrNull(raw[3]),
    collectionId,
    errorCode: asStringOrNull(raw[6]),
    workflowId,
    baseMediaId,
    referenceMediaIds,
    prompt: typeof raw[13] === "string" ? raw[13] : "",
    modelUsageKey: asStringOrNull(raw[14]),
    replacesMediaId,
    creditCost: typeof raw[17] === "number" ? raw[17] : null,
    errorMessage: asStringOrNull(raw[19])
  };
  if (frameMediaIds.length > 0) {
    return { ...mucEvent, frameMediaIds };
  }
  return mucEvent;
}

type PucClassification =
  | { readonly kind: "event"; readonly event: FlowStreamEvent }
  | { readonly kind: "control" }
  | { readonly kind: "unknown"; readonly indices: readonly number[] };

const KNOWN_PUC_EVENT_INDICES = new Set([9, 12, 14, 19, 24, 25, 27]);

function classifyPucEvent(raw: unknown, flowBuildLabel?: string | null): PucClassification {
  if (!Array.isArray(raw)) {
    return { kind: "unknown", indices: [] };
  }
  const eventId = asStringOrNull(raw[0]);

  // Tag 20 (index 19): Muc media generation update
  if (raw[19] != null) {
    return { kind: "event", event: { kind: "muc", eventId, muc: parseMucEvent(raw[19], flowBuildLabel) } };
  }
  // Tag 13 (index 12): Stream error
  if (Array.isArray(raw[12])) {
    const errArr = raw[12] as unknown[];
    const code = typeof errArr[0] === "number" ? errArr[0] : null;
    const message = typeof errArr[1] === "string" && errArr[1].trim() ? errArr[1].trim() : `Flow stream error (${code ?? "unknown"})`;
    return { kind: "event", event: { kind: "error", eventId, code, message } };
  }
  // Tag 15 (index 14): Permission / credit confirmation elicitation card
  if (Array.isArray(raw[14])) {
    return { kind: "event", event: { kind: "permission_card", eventId, summary: truncateSample(raw[14], 160) } };
  }
  // Tag 25 (index 24) or Tag 28 (index 27): Plan card
  if (Array.isArray(raw[24]) || Array.isArray(raw[27])) {
    const planArr = Array.isArray(raw[24]) ? (raw[24] as unknown[]) : (raw[27] as unknown[]);
    const title = asStringOrNull(planArr[2]) ?? asStringOrNull(planArr[0]) ?? "Plan card";
    return { kind: "event", event: { kind: "plan_card", eventId, title } };
  }
  // Tag 26 (index 25): Clarifying question card
  if (Array.isArray(raw[25])) {
    return { kind: "event", event: { kind: "question_card", eventId, prompt: truncateSample(raw[25], 160) } };
  }
  // Tag 10 (index 9): Thinking or assistant text chunk
  if (Array.isArray(raw[9])) {
    const textArr = raw[9] as unknown[];
    const text = typeof textArr[0] === "string" ? textArr[0] : (typeof textArr[1] === "string" ? textArr[1] : "");
    const isThinking = textArr[2] === 2 || textArr[1] === 2;
    return { kind: "event", event: { kind: "text", eventId, text, isThinking } };
  }

  // Detect any populated oneof payload at an unrecognized tag index (>= 9).
  const unknownIndices: number[] = [];
  for (let idx = 9; idx < raw.length; idx += 1) {
    if (raw[idx] != null && !KNOWN_PUC_EVENT_INDICES.has(idx)) {
      unknownIndices.push(idx);
    }
  }
  if (unknownIndices.length > 0) {
    return { kind: "unknown", indices: unknownIndices };
  }
  return { kind: "control" };
}

function isStreamResponseEnvelope(node: unknown): node is unknown[] {
  // JCa protobuf-JSON array: [0]=turn/cursor id (string|null), [1]=done (bool|0|1|null), [2]=Puc[]
  return (
    Array.isArray(node) &&
    node.length >= 3 &&
    Array.isArray(node[2]) &&
    (node[0] === null || typeof node[0] === "string") &&
    (node[1] === null || typeof node[1] === "boolean" || node[1] === 0 || node[1] === 1) &&
    node[2].every((item) => Array.isArray(item))
  );
}

const ALLOWED_CHANNEL_CONTROL_TAGS = new Set(["noop", "c", "stop"]);

function isAllowedControlPayload(payload: unknown): boolean {
  return (
    Array.isArray(payload) &&
    typeof payload[0] === "string" &&
    ALLOWED_CHANNEL_CONTROL_TAGS.has(payload[0])
  );
}

function isAllowedControlRow(row: unknown): boolean {
  return (
    Array.isArray(row) &&
    row.length >= 2 &&
    typeof row[0] === "number" &&
    isAllowedControlPayload(row[1])
  );
}

/**
 * Find the end index (exclusive) of a complete JSON array starting at `startPos`,
 * respecting quoted string literals and escape sequences. Returns -1 when the
 * array is incomplete (split across chunks).
 */
function findCompleteJsonArrayEnd(text: string, startPos: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startPos; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "[") {
      depth += 1;
    } else if (ch === "]") {
      depth -= 1;
      if (depth === 0) {
        return i + 1;
      }
    }
  }
  return -1;
}

/**
 * Stateful incremental decoder for a single Google BrowserChannel stream.
 * Retains partial XSSI prefixes, split length headers, and split JSON bodies
 * across arbitrary network chunk boundaries, supporting both UTF-16 code-unit
 * and UTF-8 byte length prefixes.
 */
export class BrowserChannelStreamDecoder {
  private buffer = "";
  private strippedXssi = false;
  private readonly flowBuildLabel?: string | null;

  constructor(flowBuildLabel?: string | null) {
    this.flowBuildLabel = flowBuildLabel;
  }

  private decodeBlock(
    block: string,
    acc: {
      events: FlowStreamEvent[];
      done: boolean;
      frameCount: number;
      recognizedEventCount: number;
      unrecognizedFrameCount: number;
      unknownEventCount: number;
    }
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block);
    } catch {
      acc.frameCount += 1;
      acc.unrecognizedFrameCount += 1;
      return;
    }
    acc.frameCount += 1;

    const envelopes: unknown[][] = [];
    const classifyRow = (row: unknown): void => {
      if (isStreamResponseEnvelope(row)) {
        envelopes.push(row);
        return;
      }
      if (isAllowedControlRow(row) || isAllowedControlPayload(row)) {
        return;
      }
      if (Array.isArray(row) && row.length >= 2 && typeof row[0] === "number" && Array.isArray(row[1])) {
        const payload = row[1];
        if (isStreamResponseEnvelope(payload)) {
          envelopes.push(payload);
          return;
        }
        if (payload.length === 0) {
          acc.unrecognizedFrameCount += 1;
          return;
        }
        let sawUnrecognizedInRow = false;
        for (const item of payload) {
          if (isStreamResponseEnvelope(item)) {
            envelopes.push(item);
          } else if (isAllowedControlPayload(item)) {
            continue;
          } else if (Array.isArray(item) && item.length > 0 && item.every(isStreamResponseEnvelope)) {
            for (const nestedEnv of item) {
              envelopes.push(nestedEnv);
            }
          } else {
            sawUnrecognizedInRow = true;
          }
        }
        if (sawUnrecognizedInRow) {
          acc.unrecognizedFrameCount += 1;
        }
        return;
      }
      acc.unrecognizedFrameCount += 1;
    };

    if (!Array.isArray(parsed)) {
      acc.unrecognizedFrameCount += 1;
      return;
    }

    // Pure numeric BrowserChannel ack frames like [0, 0, 7]
    if (parsed.length > 0 && parsed.every((item) => typeof item === "number")) {
      return;
    }

    // Bare JCa envelope or top-level BrowserChannel rows classified independently (F3)
    if (isStreamResponseEnvelope(parsed)) {
      envelopes.push(parsed);
    } else if (parsed.length === 0) {
      acc.unrecognizedFrameCount += 1;
      return;
    } else {
      for (const row of parsed) {
        classifyRow(row);
      }
    }

    for (const env of envelopes) {
      if (env[1] === true || env[1] === 1) {
        acc.done = true;
      }
      const pucList = env[2] as unknown[];
      for (const rawPuc of pucList) {
        const classified = classifyPucEvent(rawPuc, this.flowBuildLabel);
        if (classified.kind === "event") {
          acc.events.push(classified.event);
          acc.recognizedEventCount += 1;
        } else if (classified.kind === "unknown") {
          acc.unknownEventCount += 1;
        }
      }
    }
  }

  push(rawChunk: string): ParsedStreamChunk {
    const acc = {
      events: [] as FlowStreamEvent[],
      done: false,
      frameCount: 0,
      recognizedEventCount: 0,
      unrecognizedFrameCount: 0,
      unknownEventCount: 0
    };

    if (!rawChunk) {
      return acc;
    }
    this.buffer += rawChunk;

    // Strip leading XSSI guard `)]}'` once at stream start (buffering if split).
    if (!this.strippedXssi) {
      const trimmedStart = this.buffer.replace(/^\s+/, "");
      if (trimmedStart.length === 0) {
        return acc;
      }
      if (")]}'".startsWith(trimmedStart) && trimmedStart.length < 4) {
        return acc;
      }
      if (trimmedStart.startsWith(")]}'")) {
        this.buffer = trimmedStart.slice(4);
      }
      this.strippedXssi = true;
    }

    let pos = 0;
    while (pos < this.buffer.length) {
      while (pos < this.buffer.length && /\s/.test(this.buffer[pos]!)) {
        pos += 1;
      }
      if (pos >= this.buffer.length) {
        break;
      }

      const rest = this.buffer.slice(pos);

      // Incomplete length-prefix line (digits without trailing newline yet).
      if (/^\d+\r?$/.test(rest)) {
        break;
      }

      const lenMatch = /^(\d+)\r?\n/.exec(rest);
      if (lenMatch) {
        const declaredLen = Number(lenMatch[1]);
        const bodyStart = pos + lenMatch[0].length;
        if (!Number.isFinite(declaredLen) || declaredLen <= 0) {
          pos = bodyStart;
          continue;
        }

        const availableChars = this.buffer.length - bodyStart;
        const remainingStr = this.buffer.slice(bodyStart);

        // Try UTF-16 code-unit length (Google Closure BrowserChannel default).
        if (availableChars >= declaredLen) {
          const charSlice = remainingStr.slice(0, declaredLen);
          const trimmedCharSlice = charSlice.trim();
          if (trimmedCharSlice.startsWith("[")) {
            try {
              JSON.parse(trimmedCharSlice);
              this.decodeBlock(trimmedCharSlice, acc);
              pos = bodyStart + declaredLen;
              continue;
            } catch {
              // Fall through to UTF-8 byte-length check before treating as malformed.
            }
          }
        }

        // Try UTF-8 byte length (for servers counting UTF-8 bytes on non-ASCII frames).
        const utf8Buf = Buffer.from(remainingStr, "utf8");
        if (utf8Buf.byteLength >= declaredLen) {
          const utf8Slice = utf8Buf.subarray(0, declaredLen).toString("utf8");
          const trimmedUtf8 = utf8Slice.trim();
          if (trimmedUtf8.startsWith("[")) {
            try {
              JSON.parse(trimmedUtf8);
              this.decodeBlock(trimmedUtf8, acc);
              pos = bodyStart + utf8Slice.length;
              continue;
            } catch {
              // If both UTF-16 and UTF-8 interpretations are complete in length
              // yet still unparseable, consume and record as malformed frame.
              if (availableChars >= declaredLen) {
                this.decodeBlock(remainingStr.slice(0, declaredLen).trim(), acc);
                pos = bodyStart + declaredLen;
                continue;
              }
            }
          } else if (availableChars >= declaredLen) {
            this.decodeBlock(remainingStr.slice(0, declaredLen).trim(), acc);
            pos = bodyStart + declaredLen;
            continue;
          }
        }

        // Frame body is still incomplete; wait for more chunks.
        break;
      }

      // Direct (non-length-prefixed) JSON array frame.
      if (this.buffer[pos] === "[") {
        const endIdx = findCompleteJsonArrayEnd(this.buffer, pos);
        if (endIdx === -1) {
          // Incomplete JSON array; wait for more chunks.
          break;
        }
        this.decodeBlock(this.buffer.slice(pos, endIdx), acc);
        pos = endIdx;
        continue;
      }

      // Unrecognized non-whitespace prefix: wait if no newline yet (could be partial header),
      // otherwise consume the unrecognized line and record drift.
      const nl = this.buffer.indexOf("\n", pos);
      if (nl === -1) {
        break;
      }
      const line = this.buffer.slice(pos, nl).trim();
      if (line.length > 0) {
        acc.frameCount += 1;
        acc.unrecognizedFrameCount += 1;
      }
      pos = nl + 1;
    }

    this.buffer = pos > 0 ? this.buffer.slice(pos) : this.buffer;
    return acc;
  }

  finish(): ParsedStreamChunk {
    const trailing = this.buffer.trim();
    this.buffer = "";
    if (!trailing) {
      return {
        events: [],
        done: false,
        frameCount: 0,
        recognizedEventCount: 0,
        unrecognizedFrameCount: 0,
        unknownEventCount: 0,
        unconsumedTrailingBytes: 0
      };
    }

    // Attempt one final direct parse if trailing looks like a complete JSON array
    // (e.g. a single non-length-prefixed frame with no trailing newline).
    if (trailing.startsWith("[") && findCompleteJsonArrayEnd(trailing, 0) === trailing.length) {
      const acc = {
        events: [] as FlowStreamEvent[],
        done: false,
        frameCount: 0,
        recognizedEventCount: 0,
        unrecognizedFrameCount: 0,
        unknownEventCount: 0
      };
      this.decodeBlock(trailing, acc);
      return { ...acc, unconsumedTrailingBytes: 0 };
    }

    return {
      events: [],
      done: false,
      frameCount: 1,
      recognizedEventCount: 0,
      unrecognizedFrameCount: 1,
      unknownEventCount: 0,
      unconsumedTrailingBytes: Buffer.byteLength(trailing, "utf8")
    };
  }

  hasPendingData(): boolean {
    return this.buffer.trim().length > 0;
  }
}

/**
 * Parse a complete raw payload from `/v1/flowCreationAgent/streamCreationAgentChat/channel`.
 * For incremental transport decoding across chunks, use `BrowserChannelStreamDecoder`.
 */
export function parseAgentStreamChunk(
  rawChunk: string,
  flowBuildLabel?: string | null
): ParsedStreamChunk {
  const decoder = new BrowserChannelStreamDecoder(flowBuildLabel);
  const pushed = decoder.push(rawChunk);
  const flushed = decoder.finish();
  return {
    events: [...pushed.events, ...flushed.events],
    done: pushed.done || flushed.done,
    frameCount: pushed.frameCount + flushed.frameCount,
    recognizedEventCount: pushed.recognizedEventCount + flushed.recognizedEventCount,
    unrecognizedFrameCount: pushed.unrecognizedFrameCount + flushed.unrecognizedFrameCount,
    unknownEventCount: pushed.unknownEventCount + flushed.unknownEventCount,
    unconsumedTrailingBytes: flushed.unconsumedTrailingBytes ?? 0
  };
}

/**
 * Build an HTML + plain-text batch prompt with inline ProseMirror `<span class="mention-chip">`
 * bindings and deterministic item markers for 1..24 generation requests.
 */
export function buildBatchPromptHtml(
  mediaType: FlowMediaType,
  items: readonly FlowBatchItemRequest[],
  uploadedRefs: readonly UploadedFlowReference[],
  batchTag = `NTB_${Date.now().toString(36).toUpperCase()}`
): ComposedBatchPrompt {
  const refByKey = new Map(uploadedRefs.map((ref) => [ref.key, ref]));
  const expectedMentions: ExpectedMentionSpec[] = [];
  const itemMarkers: string[] = [];

  const verb = mediaType === "video" ? "video" : "image";
  const headerText =
    `Generate exactly ${items.length} ${verb}${items.length === 1 ? "" : "s"} immediately in parallel, one generation per item below. ` +
    `Do not ask clarifying questions, do not present a plan, and keep each item's exact bracket marker in the generation prompt.`;

  const htmlLines: string[] = [escapeHtml(headerText)];
  const htmlTextLines: string[] = [headerText];
  const plainLines: string[] = [headerText];

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    const marker = `[${batchTag}#${i + 1}/${items.length}]`;
    itemMarkers.push(marker);

    const buildMention = (key: string): { html: string; htmlText: string; plain: string } => {
      const ref = refByKey.get(key);
      if (!ref) {
        throw new FlowAgentError(
          "PRECONDITION_FAILED",
          "compose",
          `Cannot compose batch prompt: reference key "${key}" was not uploaded`
        );
      }
      expectedMentions.push({
        itemIndex: i,
        refKey: key,
        mediaId: ref.mediaId,
        label: ref.label
      });
      return {
        html: `<span class="mention-chip" data-mention-id="${escapeHtml(ref.mediaId)}" data-reference-type="media" data-media-id="${escapeHtml(ref.mediaId)}">${escapeHtml(ref.label)}</span>`,
        htmlText: ref.label,
        plain: `@${ref.label}`
      };
    };

    const startMention = item.startFrameKey ? buildMention(item.startFrameKey) : null;
    const endMention = item.endFrameKey ? buildMention(item.endFrameKey) : null;
    const frameKeySet = new Set<string>(
      [item.startFrameKey, item.endFrameKey].filter((k): k is string => typeof k === "string")
    );
    const refKeys = (item.referenceKeys ?? []).filter((k) => !frameKeySet.has(k));
    const htmlChips: string[] = [];
    const htmlTextChips: string[] = [];
    const plainChips: string[] = [];

    for (const key of refKeys) {
      const mention = buildMention(key);
      htmlChips.push(mention.html);
      htmlTextChips.push(mention.htmlText);
      plainChips.push(mention.plain);
    }

    let framesHtmlSuffix = "";
    let framesHtmlTextSuffix = "";
    let framesPlainSuffix = "";
    if (startMention && endMention) {
      framesHtmlSuffix = ` Use ${startMention.html} as the starting frame and ${endMention.html} as the ending frame.`;
      framesHtmlTextSuffix = ` Use ${startMention.htmlText} as the starting frame and ${endMention.htmlText} as the ending frame.`;
      framesPlainSuffix = ` Use ${startMention.plain} as the starting frame and ${endMention.plain} as the ending frame.`;
    } else if (startMention) {
      framesHtmlSuffix = ` Use ${startMention.html} as the starting frame.`;
      framesHtmlTextSuffix = ` Use ${startMention.htmlText} as the starting frame.`;
      framesPlainSuffix = ` Use ${startMention.plain} as the starting frame.`;
    } else if (endMention) {
      framesHtmlSuffix = ` Use ${endMention.html} as the ending frame.`;
      framesHtmlTextSuffix = ` Use ${endMention.htmlText} as the ending frame.`;
      framesPlainSuffix = ` Use ${endMention.plain} as the ending frame.`;
    }

    const refsHtmlSuffix = htmlChips.length > 0 ? ` Using references: ${htmlChips.join(" ")}.` : "";
    const refsHtmlTextSuffix = htmlTextChips.length > 0 ? ` Using references: ${htmlTextChips.join(" ")}.` : "";
    const refsPlainSuffix = plainChips.length > 0 ? ` Using references: ${plainChips.join(" ")}.` : "";

    htmlLines.push(`${escapeHtml(marker)} ${escapeHtml(item.prompt.trim())}${framesHtmlSuffix}${refsHtmlSuffix}`);
    htmlTextLines.push(`${marker} ${item.prompt.trim()}${framesHtmlTextSuffix}${refsHtmlTextSuffix}`);
    plainLines.push(`${marker} ${item.prompt.trim()}${framesPlainSuffix}${refsPlainSuffix}`);
  }

  const normalizedHtmlText = htmlTextLines.join(" ").replace(/\s+/g, " ").trim();
  const normalizedPlainText = plainLines.join(" ").replace(/\s+/g, " ").trim();
  const expectedNormalizedTexts = [...new Set([normalizedHtmlText, normalizedPlainText])];

  return {
    batchTag,
    html: `<p>${htmlLines.join("<br>")}</p>`,
    plainText: plainLines.join("\n"),
    itemMarkers,
    expectedMentions,
    expectedNormalizedTexts
  };
}

function tokenizePrompt(text: string): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3);
  return new Set(words);
}

function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) {
    return 0;
  }
  let intersection = 0;
  for (const token of a) {
    if (b.has(token)) {
      intersection += 1;
    }
  }
  const union = a.size + b.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

const EXPLICIT_BATCH_MARKER_GLOBAL_RE = /\[[A-Za-z0-9_-]+#\d+\/\d+\]/g;

function extractExplicitBatchMarkers(text: string): string[] {
  const matches = text.match(EXPLICIT_BATCH_MARKER_GLOBAL_RE);
  return matches ? [...new Set(matches)] : [];
}

/**
 * Reduce a sequence of `Muc` updates into final per-media state, handling
 * `replacesMediaId` retry chains cleanly and preserving explicit batch marker
 * history across updates so a later markerless prompt cannot erase earlier
 * marker evidence (F20).
 */
export function reduceMucEvents(events: readonly FlowMucEvent[]): Map<string, FlowMucEvent> {
  const state = new Map<string, FlowMucEvent>();
  const replacedBy = new Map<string, string>();

  const mergeObservedMarkers = (
    prev: FlowMucEvent | undefined,
    next: FlowMucEvent
  ): readonly string[] | undefined => {
    const merged = new Set<string>();
    if (prev) {
      for (const m of prev.observedMarkers ?? extractExplicitBatchMarkers(prev.prompt)) {
        merged.add(m);
      }
    }
    for (const m of next.observedMarkers ?? []) {
      merged.add(m);
    }
    for (const m of extractExplicitBatchMarkers(next.prompt)) {
      merged.add(m);
    }
    return merged.size > 0 ? [...merged] : undefined;
  };

  for (const ev of events) {
    if (ev.replacesMediaId && ev.replacesMediaId !== ev.mediaId) {
      state.delete(ev.replacesMediaId);
      replacedBy.set(ev.replacesMediaId, ev.mediaId);
    }
    if (replacedBy.has(ev.mediaId)) {
      continue;
    }
    const prev = state.get(ev.mediaId);
    const observedMarkers = mergeObservedMarkers(prev, ev);
    if (!prev) {
      state.set(ev.mediaId, observedMarkers ? { ...ev, observedMarkers } : ev);
      continue;
    }
    const prevKnownType = prev.mediaType !== "unknown" ? prev.mediaType : null;
    const nextKnownType = ev.mediaType !== "unknown" ? ev.mediaType : null;
    const mediaTypeConflict =
      Boolean(prev.mediaTypeConflict || ev.mediaTypeConflict) ||
      Boolean(prevKnownType && nextKnownType && prevKnownType !== nextKnownType);
    const resolvedMediaType = ev.mediaType !== "unknown" ? ev.mediaType : prev.mediaType;
    const resolvedMediaTypeCode = ev.mediaType !== "unknown" ? ev.mediaTypeCode : prev.mediaTypeCode;

    const mergedFrameMediaIds = [
      ...new Set([...(prev.frameMediaIds ?? []), ...(ev.frameMediaIds ?? [])])
    ];
    const nextEvent: { -readonly [K in keyof FlowMucEvent]: FlowMucEvent[K] } = {
      ...prev,
      ...ev,
      mediaType: resolvedMediaType,
      mediaTypeCode: resolvedMediaTypeCode,
      prompt: ev.prompt || prev.prompt,
      workflowId: ev.workflowId ?? prev.workflowId,
      aspectRatio: ev.aspectRatio ?? prev.aspectRatio,
      baseMediaId: ev.baseMediaId ?? prev.baseMediaId,
      referenceMediaIds: ev.referenceMediaIds.length > 0 ? ev.referenceMediaIds : prev.referenceMediaIds,
      errorCode: ev.errorCode ?? prev.errorCode,
      errorMessage: ev.errorMessage ?? prev.errorMessage
    };
    if (mergedFrameMediaIds.length > 0) {
      nextEvent.frameMediaIds = mergedFrameMediaIds;
    }
    if (observedMarkers) {
      nextEvent.observedMarkers = observedMarkers;
    }
    if (mediaTypeConflict) {
      nextEvent.mediaTypeConflict = true;
    }
    state.set(ev.mediaId, nextEvent);
  }
  return state;
}

function normalizePromptForMatch(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Correlate reduced `Muc` media items back to batch request indices `0..N-1`
 * and verify postconditions (missing items, bidirectional reference mismatches,
 * ambiguous markerless outputs, and unexpected extras).
 */
export function correlateBatchResponses(params: {
  readonly mediaType: FlowMediaType;
  readonly items: readonly FlowBatchItemRequest[];
  readonly itemMarkers: readonly string[];
  readonly uploadedRefs: readonly UploadedFlowReference[];
  readonly mucByMediaId: ReadonlyMap<string, FlowMucEvent>;
  readonly fifeUrlByMediaId: ReadonlyMap<string, string>;
  /**
   * Project-matched and mediaId-matched `as29s` RPC URLs only (excluding DOM
   * gallery thumbnails). Required for scheduled video completion (F63).
   */
  readonly verifiedRpcUrlByMediaId?: ReadonlyMap<string, string>;
  /**
   * Project-matched and mediaId-matched `as29s` `payload[5][6][1][1]` start/end
   * frame input UUIDs for frames-to-video correlation (L16b).
   */
  readonly rpcInputMediaIdsByMediaId?: ReadonlyMap<string, readonly string[]>;
}): {
  readonly items: readonly CorrelatedBatchItem[];
  readonly unexpectedMediaIds: readonly string[];
  readonly warnings: readonly string[];
} {
  const refByKey = new Map(params.uploadedRefs.map((r) => [r.key, r.mediaId]));
  const warnings: string[] = [];
  const usedMediaIds = new Set<string>();
  const quarantinedMediaIds = new Set<string>();
  const assigned = new Map<number, { muc: FlowMucEvent; confidence: "exact-marker" | "prompt-similarity" }>();

  const mucList = [...params.mucByMediaId.values()];
  const expectedMarkerSet = new Set(params.itemMarkers);

  // Collect ALL explicit markers (current and foreign, from prompt and preserved
  // update history) before Pass 1 or Pass 2 (F20).
  const allMarkersByMediaId = new Map<string, Set<string>>();
  const currentMarkersByMediaId = new Map<string, string[]>();
  for (const m of mucList) {
    const markerSet = new Set<string>([
      ...(m.observedMarkers ?? []),
      ...extractExplicitBatchMarkers(m.prompt)
    ]);
    for (const marker of params.itemMarkers) {
      if (m.prompt.includes(marker)) {
        markerSet.add(marker);
      }
    }
    allMarkersByMediaId.set(m.mediaId, markerSet);

    const currentMarkers: string[] = [];
    const foreignMarkers: string[] = [];
    for (const marker of markerSet) {
      if (expectedMarkerSet.has(marker)) {
        currentMarkers.push(marker);
      } else {
        foreignMarkers.push(marker);
      }
    }
    currentMarkersByMediaId.set(m.mediaId, currentMarkers);

    // Enforce known-mediaType compatibility BEFORE Pass 1 exact-marker matching (F29):
    // quarantine incompatible or conflicting-type outputs so the request remains eligible for a compatible candidate.
    if (m.mediaTypeConflict || (m.mediaType !== "unknown" && m.mediaType !== params.mediaType)) {
      quarantinedMediaIds.add(m.mediaId);
      warnings.push(
        m.mediaTypeConflict
          ? `Output ${m.mediaId} reported conflicting media types across stream updates; quarantined`
          : `Output ${m.mediaId} had incompatible mediaType "${m.mediaType}" for "${params.mediaType}" batch; quarantined`
      );
      continue;
    }

    if (foreignMarkers.length > 0) {
      quarantinedMediaIds.add(m.mediaId);
      warnings.push(
        `Output ${m.mediaId} contained foreign batch marker(s) [${foreignMarkers.join(", ")}]; quarantined`
      );
    } else if (currentMarkers.length > 1) {
      quarantinedMediaIds.add(m.mediaId);
      warnings.push(
        `Output ${m.mediaId} contained conflicting item markers [${currentMarkers.join(", ")}]; quarantined`
      );
    }
  }

  // Pass 1: exact item marker match ([NTB_...#k/N]) in current or historical prompt
  for (let i = 0; i < params.items.length; i += 1) {
    const marker = params.itemMarkers[i]!;
    const hits = mucList.filter((m) => {
      if (usedMediaIds.has(m.mediaId) || quarantinedMediaIds.has(m.mediaId)) {
        return false;
      }
      const currentMarkers = currentMarkersByMediaId.get(m.mediaId) ?? [];
      return currentMarkers.length === 1 && currentMarkers[0] === marker;
    });
    if (hits.length === 1) {
      assigned.set(i, { muc: hits[0]!, confidence: "exact-marker" });
      usedMediaIds.add(hits[0]!.mediaId);
    } else if (hits.length > 1) {
      // Quarantine EVERY surviving duplicate marker group after explicit
      // replacesMediaId reduction — never pick an unverified winner (F20).
      for (const h of hits) {
        quarantinedMediaIds.add(h.mediaId);
      }
      warnings.push(
        `Item ${i + 1} had ${hits.length} outputs containing marker ${marker}; left unmatched and quarantined for reconciliation`
      );
    }
  }

  // Pass 2: exact maximum-cardinality, maximum-weight bipartite assignment for
  // genuinely markerless outputs only (F4, F20). Any output that ever carried
  // an explicit item or foreign batch marker is excluded from similarity matching.
  const unmatchedIndices: number[] = [];
  for (let i = 0; i < params.items.length; i += 1) {
    if (!assigned.has(i)) {
      unmatchedIndices.push(i);
    }
  }
  const unusedCandidates = mucList.filter(
    (m) =>
      !usedMediaIds.has(m.mediaId) &&
      !quarantinedMediaIds.has(m.mediaId) &&
      (allMarkersByMediaId.get(m.mediaId)?.size ?? 0) === 0
  );

  const observedRefsForMuc = (muc: FlowMucEvent): readonly string[] => {
    if (params.mediaType !== "video") {
      return muc.referenceMediaIds;
    }
    const merged: string[] = [];
    const seen = new Set<string>();
    const add = (id?: string | null): void => {
      if (id && !seen.has(id)) {
        seen.add(id);
        merged.push(id);
      }
    };
    add(muc.baseMediaId);
    for (const id of muc.frameMediaIds ?? []) {
      add(id);
    }
    for (const id of params.rpcInputMediaIdsByMediaId?.get(muc.mediaId) ?? []) {
      add(id);
    }
    for (const id of muc.referenceMediaIds) {
      add(id);
    }
    return merged;
  };

  if (unmatchedIndices.length > 0 && unusedCandidates.length > 0) {
    const expectedInfo = new Map<
      number,
      { tokens: Set<string>; normalized: string; refs: Set<string> }
    >();
    for (const i of unmatchedIndices) {
      const item = params.items[i]!;
      expectedInfo.set(i, {
        tokens: tokenizePrompt(item.prompt),
        normalized: normalizePromptForMatch(item.prompt),
        refs: new Set(
          collectItemReferenceKeys(item)
            .map((k) => refByKey.get(k))
            .filter((id): id is string => typeof id === "string")
        )
      });
    }

    const candidateInfo = new Map<
      string,
      { muc: FlowMucEvent; tokens: Set<string>; normalized: string; refs: Set<string> }
    >();
    for (const cand of unusedCandidates) {
      candidateInfo.set(cand.mediaId, {
        muc: cand,
        tokens: tokenizePrompt(cand.prompt),
        normalized: normalizePromptForMatch(cand.prompt),
        refs: new Set(observedRefsForMuc(cand))
      });
    }

    const isCompatibleCandidate = (itemIndex: number, mediaId: string): boolean => {
      const exp = expectedInfo.get(itemIndex)!;
      const cand = candidateInfo.get(mediaId)!;
      // Exclude outputs whose mediaType conflicts with the requested mediaType.
      if (cand.muc.mediaType !== "unknown" && cand.muc.mediaType !== params.mediaType) {
        return false;
      }
      // Require exact bidirectional reference-set equality (including empty-set
      // cases) so an unreferenced output cannot steal a referenced shot's match
      // or starve a compatible unreferenced shot (F4).
      if (cand.refs.size !== exp.refs.size) {
        return false;
      }
      for (const id of cand.refs) {
        if (!exp.refs.has(id)) {
          return false;
        }
      }
      return true;
    };

    const scorePair = (itemIndex: number, mediaId: string): { score: number; promptScore: number } => {
      const exp = expectedInfo.get(itemIndex)!;
      const cand = candidateInfo.get(mediaId)!;
      const promptScore =
        exp.normalized.length > 0 && exp.normalized === cand.normalized
          ? 1.0
          : jaccardSimilarity(exp.tokens, cand.tokens);

      let refAdjustment = 0;
      if (exp.refs.size > 0 || cand.refs.size > 0) {
        let intersection = 0;
        for (const id of exp.refs) {
          if (cand.refs.has(id)) {
            intersection += 1;
          }
        }
        const union = exp.refs.size + cand.refs.size - intersection;
        const refJaccard = union === 0 ? 1 : intersection / union;
        refAdjustment = refJaccard === 1 ? 0.25 : -0.25 * (1 - refJaccard);
      }
      return { score: promptScore + refAdjustment, promptScore };
    };

    const MIN_SIMILARITY_SCORE = 0.45;
    const AMBIGUITY_MARGIN = 0.05;
    const WEIGHT_SCALE = 10_000;
    const AMBIGUITY_MARGIN_SCALED = Math.round(AMBIGUITY_MARGIN * WEIGHT_SCALE);

    interface BipartiteEdge {
      readonly leftIdx: number;
      readonly rightIdx: number;
      readonly weight: number;
      readonly scaledWeight: number;
    }

    const solveMatching = (
      numLeft: number,
      numRight: number,
      edgeList: readonly BipartiteEdge[],
      forbidden?: { readonly leftIdx: number; readonly rightIdx: number }
    ): { cardinality: number; totalScaledWeight: number; assignment: Map<number, number> } => {
      const SRC = 0;
      const LEFT_BASE = 1;
      const RIGHT_BASE = 1 + numLeft;
      const SNK = 1 + numLeft + numRight;
      const N = SNK + 1;

      interface ResidualEdge {
        to: number;
        rev: number;
        cap: number;
        cost: number;
        edgeRef?: BipartiteEdge;
      }

      const adj: ResidualEdge[][] = Array.from({ length: N }, () => []);
      const addEdge = (u: number, v: number, cap: number, cost: number, edgeRef?: BipartiteEdge): void => {
        const fwd: ResidualEdge = { to: v, rev: adj[v]!.length, cap, cost, edgeRef };
        const bwd: ResidualEdge = { to: u, rev: adj[u]!.length, cap: 0, cost: -cost };
        adj[u]!.push(fwd);
        adj[v]!.push(bwd);
      };

      for (let l = 0; l < numLeft; l += 1) {
        addEdge(SRC, LEFT_BASE + l, 1, 0);
      }
      for (let r = 0; r < numRight; r += 1) {
        addEdge(RIGHT_BASE + r, SNK, 1, 0);
      }
      for (const e of edgeList) {
        if (forbidden && e.leftIdx === forbidden.leftIdx && e.rightIdx === forbidden.rightIdx) {
          continue;
        }
        addEdge(LEFT_BASE + e.leftIdx, RIGHT_BASE + e.rightIdx, 1, -e.scaledWeight, e);
      }

      let flow = 0;
      for (;;) {
        const dist = new Array<number>(N).fill(Infinity);
        const parentNode = new Array<number>(N).fill(-1);
        const parentEdge = new Array<number>(N).fill(-1);
        const inQueue = new Array<boolean>(N).fill(false);
        const queue: number[] = [SRC];
        dist[SRC] = 0;
        inQueue[SRC] = true;

        for (let head = 0; head < queue.length; head += 1) {
          const u = queue[head]!;
          inQueue[u] = false;
          const list = adj[u]!;
          for (let ei = 0; ei < list.length; ei += 1) {
            const edge = list[ei]!;
            if (edge.cap > 0 && dist[u]! + edge.cost < dist[edge.to]!) {
              dist[edge.to] = dist[u]! + edge.cost;
              parentNode[edge.to] = u;
              parentEdge[edge.to] = ei;
              if (!inQueue[edge.to]) {
                queue.push(edge.to);
                inQueue[edge.to] = true;
              }
            }
          }
        }

        if (dist[SNK] === Infinity) {
          break;
        }

        flow += 1;
        let cur = SNK;
        while (cur !== SRC) {
          const prev = parentNode[cur]!;
          const ei = parentEdge[cur]!;
          const fwd = adj[prev]![ei]!;
          const bwd = adj[cur]![fwd.rev]!;
          fwd.cap -= 1;
          bwd.cap += 1;
          cur = prev;
        }
      }

      const assignment = new Map<number, number>();
      let totalScaledWeight = 0;
      for (let l = 0; l < numLeft; l += 1) {
        for (const edge of adj[LEFT_BASE + l]!) {
          if (edge.edgeRef && edge.cap === 0) {
            assignment.set(edge.edgeRef.leftIdx, edge.edgeRef.rightIdx);
            totalScaledWeight += edge.edgeRef.scaledWeight;
          }
        }
      }
      return { cardinality: flow, totalScaledWeight, assignment };
    };

    const edgeWeightMap = new Map<string, number>();
    const bipartiteEdges: BipartiteEdge[] = [];
    for (let li = 0; li < unmatchedIndices.length; li += 1) {
      const itemIndex = unmatchedIndices[li]!;
      for (let ri = 0; ri < unusedCandidates.length; ri += 1) {
        const cand = unusedCandidates[ri]!;
        if (!isCompatibleCandidate(itemIndex, cand.mediaId)) {
          continue;
        }
        const pair = scorePair(itemIndex, cand.mediaId);
        if (pair.promptScore >= MIN_SIMILARITY_SCORE && pair.score >= MIN_SIMILARITY_SCORE) {
          bipartiteEdges.push({
            leftIdx: li,
            rightIdx: ri,
            weight: pair.score,
            scaledWeight: Math.round(pair.score * WEIGHT_SCALE)
          });
          edgeWeightMap.set(`${li}:${ri}`, pair.score);
        }
      }
    }

    const best = solveMatching(unmatchedIndices.length, unusedCandidates.length, bipartiteEdges);
    const ambiguousLeftIndices = new Set<number>();

    if (best.cardinality > 0) {
      // Murty's 1-edge exclusion check in exact integer solver units (F4):
      // reject any items whose partner changes within AMBIGUITY_MARGIN (inclusive).
      for (const [li, ri] of best.assignment) {
        const alt = solveMatching(unmatchedIndices.length, unusedCandidates.length, bipartiteEdges, {
          leftIdx: li,
          rightIdx: ri
        });
        if (
          alt.cardinality === best.cardinality &&
          best.totalScaledWeight - alt.totalScaledWeight <= AMBIGUITY_MARGIN_SCALED
        ) {
          for (let checkLi = 0; checkLi < unmatchedIndices.length; checkLi += 1) {
            if (best.assignment.get(checkLi) !== alt.assignment.get(checkLi)) {
              ambiguousLeftIndices.add(checkLi);
            }
          }
        }
      }

      for (const [li, ri] of best.assignment) {
        if (ambiguousLeftIndices.has(li)) {
          continue;
        }
        const itemIndex = unmatchedIndices[li]!;
        const cand = unusedCandidates[ri]!;
        const score = edgeWeightMap.get(`${li}:${ri}`) ?? 0;
        assigned.set(itemIndex, { muc: cand, confidence: "prompt-similarity" });
        usedMediaIds.add(cand.mediaId);
        warnings.push(
          `Item ${itemIndex + 1} matched via prompt similarity (${score.toFixed(2)}) because agent omitted exact marker`
        );
      }
    }

    for (const li of ambiguousLeftIndices) {
      const itemIndex = unmatchedIndices[li]!;
      if (!assigned.has(itemIndex)) {
        warnings.push(
          `Item ${itemIndex + 1} had ambiguous markerless candidate matches; left unmatched to prevent wrong shot assignment`
        );
      }
    }
  }

  const correlated: CorrelatedBatchItem[] = [];
  for (let i = 0; i < params.items.length; i += 1) {
    const item = params.items[i]!;
    const itemId = item.id ?? `item-${i + 1}`;
    const expectedReferenceMediaIds = collectItemReferenceKeys(item)
      .map((k) => refByKey.get(k))
      .filter((id): id is string => typeof id === "string");
    const match = assigned.get(i);

    if (!match) {
      correlated.push({
        itemIndex: i,
        itemId,
        requestedPrompt: item.prompt,
        expectedReferenceMediaIds,
        status: "missing",
        matchConfidence: "unmatched",
        mediaId: null,
        workflowId: null,
        generatedPrompt: null,
        observedReferenceMediaIds: [],
        referenceMismatch: expectedReferenceMediaIds.length > 0,
        downloadUrl: null,
        errorMessage: "Agent did not produce a generation matching this item"
      });
      continue;
    }

    const { muc, confidence } = match;
    const observedReferenceMediaIds = observedRefsForMuc(muc);
    const expectedSet = new Set(expectedReferenceMediaIds);
    const observedSet = new Set(observedReferenceMediaIds);
    const missingRefs = expectedReferenceMediaIds.filter((id) => !observedSet.has(id));
    const unexpectedRefs = observedReferenceMediaIds.filter((id) => !expectedSet.has(id));
    const referenceMismatch = missingRefs.length > 0 || unexpectedRefs.length > 0;
    if (referenceMismatch) {
      warnings.push(
        `Item ${i + 1} (${muc.mediaId}) reference mismatch: expected [${expectedReferenceMediaIds.join(", ")}], observed [${observedReferenceMediaIds.join(", ")}]`
      );
    }

    const rawUrl = params.fifeUrlByMediaId.get(muc.mediaId) ?? null;
    const verifiedRpcUrl = params.verifiedRpcUrlByMediaId?.get(muc.mediaId) ?? null;
    // Scheduled video completions require a verified project-matched & media-matched
    // as29s RPC URL — never a DOM gallery thumbnail alone (L13, F63).
    const scheduledVideoCompleted =
      params.mediaType === "video" &&
      muc.status === "scheduled" &&
      verifiedRpcUrl !== null;
    const effectiveRawUrl =
      params.mediaType === "video" && muc.status === "scheduled"
        ? verifiedRpcUrl
        : (verifiedRpcUrl ?? rawUrl);
    const downloadUrl = effectiveRawUrl ? buildFlowDownloadUrl(effectiveRawUrl, params.mediaType) : null;
    const status =
      muc.status === "success" || scheduledVideoCompleted ? "succeeded" : "failed";

    correlated.push({
      itemIndex: i,
      itemId,
      requestedPrompt: item.prompt,
      expectedReferenceMediaIds,
      status,
      matchConfidence: confidence,
      mediaId: muc.mediaId,
      workflowId: muc.workflowId,
      generatedPrompt: muc.prompt,
      observedReferenceMediaIds,
      referenceMismatch,
      downloadUrl,
      errorMessage: status === "failed" ? (muc.errorMessage ?? muc.errorCode ?? `Flow status: ${muc.status}`) : null
    });
  }

  const unexpectedMediaIds = mucList
    .filter((m) => !usedMediaIds.has(m.mediaId))
    .map((m) => m.mediaId);
  if (unexpectedMediaIds.length > 0) {
    warnings.push(
      `Flow produced ${unexpectedMediaIds.length} unexpected/unmatched generation(s) (check x1 default): [${unexpectedMediaIds.join(", ")}]`
    );
  }

  return { items: correlated, unexpectedMediaIds, warnings };
}

/** Validate downloaded media bytes against expected container magic bytes. */
export function validateDownloadedMediaBytes(
  bytes: Uint8Array,
  mediaType: FlowMediaType,
  mediaId: string,
  flowBuildLabel?: string | null
): string {
  try {
    return validateWebMediaBytes({
      provider: "google-flow",
      mediaType,
      bytes,
      label: mediaId,
      buildLabel: flowBuildLabel
    });
  } catch (err) {
    if (err instanceof WebProviderContractError) {
      const mappedCode: FlowAgentErrorCode =
        err.code === "CHALLENGE_DETECTED"
          ? "FLOW_CHALLENGE_DETECTED"
          : err.code === "NOT_SIGNED_IN"
            ? "FLOW_NOT_SIGNED_IN"
            : "POSTCONDITION_FAILED";
      throw new FlowAgentError(mappedCode, "download", err.message, {
        flowBuildLabel,
        expected: err.diagnostics.expected,
        observed: err.diagnostics.observed
      });
    }
    throw err;
  }
}

interface ObserverRecord {
  readonly seq: number;
  readonly kind: "maseQ" | "as29s" | "stream" | "stream_end" | "http_error";
  readonly streamId?: number;
  readonly url: string;
  readonly status: number;
  readonly body: string;
  readonly ts: number;
  /** True when the observer truncated the raw RPC response body at its size limit (F22). */
  readonly truncated?: boolean;
  /** True when an observed RPC response body could not be read as text (F56). */
  readonly unreadableBody?: boolean;
}

interface ObserverReadout {
  readonly installed: boolean;
  readonly buildLabel: string | null;
  readonly records: readonly ObserverRecord[];
  readonly activeStreams: number;
  /** Number of in-flight batchexecute requests carrying the `as29s` media RPC (F53). */
  readonly activeMediaRequests?: number;
  /** Number of in-flight batchexecute requests carrying the `maseQ` upload RPC (F57). */
  readonly activeUploadRequests?: number;
  /** Highest sequence number evicted from the bounded observer buffer (F21). */
  readonly droppedThroughSeq?: number;
}

/**
 * High-level shielded wrapper over a live Google Flow `ExtensionTab`.
 */
export class FlowAgentClient {
  private readonly tab: ExtensionTab;
  private readonly pollIntervalMs: number;
  private readonly uploadTimeoutMs: number;
  private readonly submitStartTimeoutMs: number;
  private readonly defaultBatchTimeoutMs: number;
  private readonly downloadTimeoutMs: number;
  private lastBuildLabel: string | null = null;
  private lastProjectId: string | null = null;
  private observerCursor = 0;
  private ownsObserver = false;

  constructor(options: FlowAgentClientOptions) {
    this.tab = options.tab;
    this.pollIntervalMs = options.pollIntervalMs ?? 750;
    this.uploadTimeoutMs = options.uploadTimeoutMs ?? 45_000;
    this.submitStartTimeoutMs = options.submitStartTimeoutMs ?? 15_000;
    this.defaultBatchTimeoutMs = options.defaultBatchTimeoutMs ?? 8 * 60_000;
    this.downloadTimeoutMs = options.downloadTimeoutMs ?? 120_000;
  }

  private async evalTab<T>(expression: string, signal?: AbortSignal, timeoutMs?: number): Promise<T> {
    signal?.throwIfAborted();
    return (await this.tab.evaluate(expression, timeoutMs, signal)) as T;
  }

  private buildClickSafetyJs(
    phase: FlowAgentPhase,
    submitGuard?: {
      readonly expectedProjectId?: string | null;
      readonly expectedOwnedFingerprint?: ComposedEditorFingerprint | null;
      readonly checkStreaming?: boolean;
    },
    targetSpec?: {
      readonly containerSelector: string;
      readonly controlSelector: string;
      readonly labelPattern?: string;
      readonly labelFlags?: string;
    } | null
  ): string {
    const allowSettingsOverlays = phase === "settings";
    return `
      const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
      const guard = ${JSON.stringify(submitGuard ?? null)};
      const targetSpec = ${JSON.stringify(targetSpec ?? null)};
      // Always validate expectedProjectId FIRST before any DOM mutation such as
      // clearing fading loading overlays (F48).
      const checkProjectGuard = () => {
        if (!guard || !guard.expectedProjectId) return null;
        const pathMatch = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
        const liveProjectId = pathMatch ? pathMatch[1] : null;
        if (liveProjectId !== guard.expectedProjectId) {
          return {
            ok: false,
            blockKind: "project",
            detail: 'Google Flow tab navigated away from expected project "' + guard.expectedProjectId + '" (live="' + (liveProjectId || "none") + '")'
          };
        }
        return null;
      };
      const clearFadingLoadingOverlays = () => {
        for (const lp of document.querySelectorAll("flow-loading-page.loading-page-fade-out")) {
          const animationName = getComputedStyle(lp).animationName || "";
          const event =
            typeof AnimationEvent === "function"
              ? new AnimationEvent("animationend", { animationName, bubbles: true })
              : new Event("animationend", { bubbles: true });
          lp.dispatchEvent(event);
          if (lp.isConnected) {
            lp.style.pointerEvents = "none";
          }
        }
      };
      ${buildDialogGuardHelpersJs({
        allowSettingsPopover: allowSettingsOverlays,
        allowDefaultsDialog: allowSettingsOverlays
      })}
      const checkBlocking = () => {
        if (isCaptchaVisible()) {
          return { ok: false, blockKind: "captcha", detail: "Visible reCAPTCHA challenge" };
        }
        const blockingEl = findBlockingDialog();
        if (blockingEl) {
          return {
            ok: false,
            blockKind: "dialog",
            detail: describeDialog(blockingEl)
          };
        }
        return null;
      };
      const readNormalizedEditorText = (root) => {
        const parts = [];
        const walk = (node) => {
          if (!node) return;
          if (node.nodeType === 3) {
            parts.push(node.nodeValue || "");
          } else if (node.nodeType === 1) {
            const tag = node.tagName ? node.tagName.toUpperCase() : "";
            if (tag === "BR") {
              parts.push(" ");
              return;
            }
            const isBlock = tag === "P" || tag === "DIV" || tag === "LI";
            if (isBlock && parts.length > 0) parts.push(" ");
            for (const child of node.childNodes) walk(child);
            if (isBlock) parts.push(" ");
          }
        };
        walk(root);
        return parts.join("").replace(/\\s+/g, " ").trim();
      };
      const checkSubmitGuard = () => {
        if (!guard) return null;
        if (guard.expectedProjectId) {
          const pathMatch = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
          const liveProjectId = pathMatch ? pathMatch[1] : null;
          if (liveProjectId !== guard.expectedProjectId) {
            return {
              ok: false,
              blockKind: "project",
              detail: 'Google Flow tab navigated away from expected project "' + guard.expectedProjectId + '" (live="' + (liveProjectId || "none") + '")'
            };
          }
        }
        if (guard.checkStreaming) {
          const stopEl = document.querySelector(c.stopButtonSelector);
          if (stopEl && isVisible(stopEl)) {
            return { ok: false, blockKind: "streaming", detail: "Google Flow Agent is already streaming before click dispatch" };
          }
        }
        if (guard.expectedOwnedFingerprint) {
          const pm = document.querySelector(c.editorSelector);
          if (!pm) {
            return { ok: false, blockKind: "ownership", detail: "Google Flow Agent editor disappeared before submission" };
          }
          const liveNormalized = readNormalizedEditorText(pm);
          const liveMentionIds = [...pm.querySelectorAll(c.mentionChipSelector)].map(
            (el) => (el.dataset && el.dataset.mediaId) || el.getAttribute("data-media-id") || ""
          );
          const mentionMatch =
            liveMentionIds.length === guard.expectedOwnedFingerprint.mentionMediaIds.length &&
            liveMentionIds.every((id, idx) => id === guard.expectedOwnedFingerprint.mentionMediaIds[idx]);
          if (liveNormalized !== guard.expectedOwnedFingerprint.normalizedText || !mentionMatch) {
            return {
              ok: false,
              blockKind: "ownership",
              detail: "Google Flow Agent composer content changed before submission; refusing to submit modified draft"
            };
          }
        }
        return null;
      };
      const isInPermittedUi = (el) => {
        if (!el || typeof el.closest !== "function") return false;
        if (el.closest(c.composerRoot)) return true;
        const pop = el.closest(c.settingsPopoverSelector);
        if (pop && isOwnedFlowSettingsOverlay(pop)) return true;
        const matDlg = el.closest("mat-dialog-container");
        if (matDlg && isOwnedFlowSettingsOverlay(matDlg)) return true;
        if (el.closest('.cdk-overlay-container [role="menu"], .cdk-overlay-container [role="listbox"], .cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container [role="option"]')) {
          return true;
        }
        return false;
      };
      const isDisabled = (el) => {
        if (!el) return true;
        if (el.disabled === true) return true;
        if (el.getAttribute && el.getAttribute("aria-disabled") === "true") return true;
        if (typeof el.closest === "function" && el.closest('[disabled], [aria-disabled="true"]')) return true;
        return false;
      };
      const resolveSemanticTarget = (px, py) => {
        if (!targetSpec) return null;
        const container = document.querySelector(targetSpec.containerSelector);
        if (!container) return null;
        const labelRe = targetSpec.labelPattern
          ? new RegExp(targetSpec.labelPattern, targetSpec.labelFlags || "i")
          : null;
        const candidates = [...container.querySelectorAll(targetSpec.controlSelector)].filter((el) => {
          if (!labelRe) return true;
          const txt = (el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ");
          return labelRe.test(txt);
        });
        if (candidates.length === 1) return candidates[0];
        if (candidates.length > 1 && typeof document.elementFromPoint === "function") {
          const hit = document.elementFromPoint(px, py);
          if (hit) {
            const matched = candidates.find((el) => el === hit || el.contains(hit));
            if (matched) return matched;
          }
        }
        return null;
      };
      const resolveSafeTarget = (sel, px, py) => {
        const projectFail = checkProjectGuard();
        if (projectFail) return projectFail;
        clearFadingLoadingOverlays();
        const blocking = checkBlocking();
        if (blocking) return blocking;
        const guardFail = checkSubmitGuard();
        if (guardFail) return guardFail;
        // Strict target resolution (F43): if a selector is supplied, it MUST resolve
        // (never fall through to elementFromPoint). Coordinate-only controls must match
        // their explicit semantic targetSpec inside the expected container.
        let target = null;
        if (sel) {
          target = document.querySelector(sel);
        } else if (targetSpec) {
          target = resolveSemanticTarget(px, py);
        }
        if (!target || !target.isConnected) {
          return { ok: false, blockKind: "missing", detail: "Expected click target is missing or disconnected" };
        }
        if (!isVisible(target)) {
          return { ok: false, blockKind: "hidden", detail: "Click target is not visible" };
        }
        if (isDisabled(target)) {
          return { ok: false, blockKind: "disabled", detail: "Click target is disabled" };
        }
        if (!isInPermittedUi(target)) {
          return { ok: false, blockKind: "outside-ui", detail: "Click target is outside permitted Flow Agent UI" };
        }
        let clickX = px;
        let clickY = py;
        const b = target.getBoundingClientRect();
        if (b.width > 0 && b.height > 0) {
          clickX = Math.round(b.x + b.width / 2);
          clickY = Math.round(b.y + b.height / 2);
        }
        if (typeof document.elementFromPoint === "function") {
          const hit = document.elementFromPoint(clickX, clickY);
          if (!hit || (hit !== target && !target.contains(hit))) {
            return {
              ok: false,
              blockKind: "obstructed",
              detail: hit
                ? ("Click target obstructed by " + (hit.tagName || "element") + (hit.className ? "." + String(hit.className).slice(0, 60) : ""))
                : "Click target unobstructed hit-test returned null"
            };
          }
        }
        return { ok: true, target, x: clickX, y: clickY };
      };`;
  }

  private throwClickBlockError(phase: FlowAgentPhase, blockKind: string | undefined, detail: string | undefined): never {
    const safeDetail = truncateSample(detail ?? "Click target blocked", 200);
    if (blockKind === "captcha" || blockKind === "dialog") {
      throw new FlowAgentError(
        "FLOW_CHALLENGE_DETECTED",
        phase,
        blockKind === "captcha"
          ? "Google Flow showed a CAPTCHA challenge before click dispatch; solve it in Chrome and retry"
          : `Unexpected blocking dialog blocked click dispatch: "${safeDetail}"`,
        { flowBuildLabel: this.lastBuildLabel, unexpectedSignals: [safeDetail] }
      );
    }
    throw new FlowAgentError(
      "PRECONDITION_FAILED",
      phase,
      safeDetail,
      { flowBuildLabel: this.lastBuildLabel, observed: { blockKind: blockKind ?? "unknown", detail: safeDetail } }
    );
  }

  private async trustedClickCoords(
    x: number,
    y: number,
    fallbackSelector: string | null,
    signal?: AbortSignal,
    options?: {
      readonly phase?: FlowAgentPhase;
      readonly submitGuard?: {
        readonly expectedProjectId?: string | null;
        readonly expectedOwnedFingerprint?: ComposedEditorFingerprint | null;
        readonly checkStreaming?: boolean;
      };
      readonly targetSpec?: {
        readonly containerSelector: string;
        readonly controlSelector: string;
        readonly labelPattern?: string;
        readonly labelFlags?: string;
      };
      readonly shouldAbortForRecompose?: () => boolean;
      readonly onBeforeDispatch?: () => void;
    }
  ): Promise<{ dispatched: boolean; needsRecompose: boolean; delivery: "delivered" | "unknown" | "not-dispatched" }> {
    signal?.throwIfAborted();
    const phase: FlowAgentPhase = options?.phase ?? "settings";
    const safetyJs = this.buildClickSafetyJs(phase, options?.submitGuard, options?.targetSpec ?? null);
    let dispatchNotified = false;
    let hasUncertainDelivery = false;
    const notifyBeforeDispatch = (): void => {
      if (!dispatchNotified) {
        dispatchNotified = true;
        options?.onBeforeDispatch?.();
      }
    };

    const cleanupArmedTracker = async (expectedToken: string): Promise<void> => {
      try {
        await this.tab.evaluate(
          `/*nt:flow-agent:click-cleanup*/ (() => {
            const tracker = window.__ntAgentTrustedClick;
            if (tracker && tracker.token === ${JSON.stringify(expectedToken)}) {
              if (typeof tracker.cleanup === "function") {
                try { tracker.cleanup(); } catch {}
              }
              if (window.__ntAgentTrustedClick && window.__ntAgentTrustedClick.token === ${JSON.stringify(expectedToken)}) {
                delete window.__ntAgentTrustedClick;
              }
            }
            return false;
          })()`,
          5_000
        );
      } catch {
        // Best-effort cleanup if tab closed or detached.
      }
    };

    if (!this.tab.clickAt) {
      if (options?.shouldAbortForRecompose?.()) {
        return { dispatched: false, needsRecompose: true, delivery: "not-dispatched" };
      }
      notifyBeforeDispatch();
      const clicked = await this.evalTab<
        boolean | { ok: boolean; blockKind?: string; detail?: string }
      >(
        `/*nt:flow-agent:click*/ (() => {
          ${safetyJs}
          const resolved = resolveSafeTarget(${JSON.stringify(fallbackSelector)}, ${JSON.stringify(x)}, ${JSON.stringify(y)});
          if (!resolved.ok) return resolved;
          if (typeof resolved.target.click === "function") {
            resolved.target.click();
            return { ok: true };
          }
          return { ok: false, blockKind: "missing", detail: "Resolved target has no click() method" };
        })()`,
        signal
      );
      if (typeof clicked === "object" && clicked && !clicked.ok) {
        this.throwClickBlockError(phase, clicked.blockKind, clicked.detail);
      }
      return { dispatched: true, needsRecompose: false, delivery: "delivered" };
    }

    const attemptClickAt = async (): Promise<"delivered" | "undelivered" | "unknown" | "recompose"> => {
      if (!hasUncertainDelivery && options?.shouldAbortForRecompose?.()) {
        return "recompose";
      }
      const attemptToken = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      const armed = await this.evalTab<
        | boolean
        | { ok: true; armed: true; x: number; y: number }
        | { ok: false; blockKind?: string; detail?: string }
      >(
        `/*nt:flow-agent:click-arm*/ (() => {
          ${safetyJs}
          const attemptToken = ${JSON.stringify(attemptToken)};
          const prev = window.__ntAgentTrustedClick;
          if (prev && typeof prev.cleanup === "function") {
            try { prev.cleanup(); } catch {}
          }
          const resolved = resolveSafeTarget(${JSON.stringify(fallbackSelector)}, ${JSON.stringify(x)}, ${JSON.stringify(y)});
          if (!resolved.ok) return resolved;
          const el = resolved.target;
          const obs = window.__ntFlowAgentObserver;
          const tracker = {
            token: attemptToken,
            deliveredToTarget: false,
            sawAnyClick: false,
            sawAnyPointerEvent: false,
            armObserverSeq: obs ? Number(obs.seq || 0) : 0,
            armActiveStreams: obs ? Number(obs.activeStreams || 0) : 0,
            armAriaExpanded: el.getAttribute("aria-expanded"),
            armAriaChecked: el.getAttribute("aria-checked"),
            el,
            sel: ${JSON.stringify(fallbackSelector)},
            x: resolved.x,
            y: resolved.y,
            cleanup: () => {}
          };
          // Bounded window-level capture listeners with AbortController + auto-expiry
          // catch window-level stopPropagation() handlers (F50), track delivery
          // strictly against the armed element (F44), and self-teardown if the
          // tracker property is deleted (F51).
          const ac = typeof AbortController === "function" ? new AbortController() : null;
          let tornDown = false;
          let expiryTimer = null;
          const teardown = () => {
            if (tornDown) return;
            tornDown = true;
            if (expiryTimer !== null) {
              clearTimeout(expiryTimer);
              expiryTimer = null;
            }
            if (ac) {
              try { ac.abort(); } catch {}
            }
            try { window.removeEventListener("click", onWinClick, true); } catch {}
            try { window.removeEventListener("pointerdown", onWinPointer, true); } catch {}
            try { window.removeEventListener("mousedown", onWinPointer, true); } catch {}
            try { window.removeEventListener("mouseup", onWinPointer, true); } catch {}
            tracker.el = null;
            if (window.__ntAgentTrustedClick && window.__ntAgentTrustedClick.token === attemptToken) {
              delete window.__ntAgentTrustedClick;
            }
          };
          const onWinClick = (ev) => {
            if (tornDown || !window.__ntAgentTrustedClick || window.__ntAgentTrustedClick.token !== attemptToken) {
              teardown();
              return;
            }
            tracker.sawAnyClick = true;
            const evTarget = ev && ev.target;
            if (
              evTarget &&
              tracker.el &&
              (evTarget === tracker.el ||
                (typeof tracker.el.contains === "function" && tracker.el.contains(evTarget)))
            ) {
              tracker.deliveredToTarget = true;
            }
          };
          const onWinPointer = () => {
            if (tornDown || !window.__ntAgentTrustedClick || window.__ntAgentTrustedClick.token !== attemptToken) {
              teardown();
              return;
            }
            tracker.sawAnyPointerEvent = true;
          };
          const listenOpts = ac ? { capture: true, signal: ac.signal } : true;
          window.addEventListener("click", onWinClick, listenOpts);
          window.addEventListener("pointerdown", onWinPointer, listenOpts);
          window.addEventListener("mousedown", onWinPointer, listenOpts);
          window.addEventListener("mouseup", onWinPointer, listenOpts);
          expiryTimer = setTimeout(teardown, 15000);
          tracker.cleanup = teardown;
          window.__ntAgentTrustedClick = tracker;
          return { ok: true, armed: true, x: resolved.x, y: resolved.y };
        })()`,
        signal
      );

      if (typeof armed === "object" && armed && "ok" in armed && !armed.ok) {
        this.throwClickBlockError(phase, armed.blockKind, armed.detail);
      }

      // Recheck membership IMMEDIATELY after awaiting click-arm and before
      // notifying submission or dispatching clickAt (F45).
      if (!hasUncertainDelivery && options?.shouldAbortForRecompose?.()) {
        await cleanupArmedTracker(attemptToken);
        return "recompose";
      }

      const clickX = typeof armed === "object" && armed && "x" in armed && typeof armed.x === "number" ? armed.x : x;
      const clickY = typeof armed === "object" && armed && "y" in armed && typeof armed.y === "number" ? armed.y : y;
      let cleanedUp = false;
      try {
        notifyBeforeDispatch();
        await this.tab.clickAt!(clickX, clickY, signal);
        const checkResult = await this.evalTab<
          | boolean
          | { ok: true; outcome: "delivered" | "undelivered" | "unknown"; reason?: string }
          | { ok: false; blockKind?: string; detail?: string }
        >(
          `/*nt:flow-agent:click-check*/ (() => {
            const expectedToken = ${JSON.stringify(attemptToken)};
            const tracker = window.__ntAgentTrustedClick;
            if (!tracker || tracker.token !== expectedToken) {
              return { ok: true, outcome: "unknown", reason: "tracker-missing-or-mismatched" };
            }
            const armedEl = tracker.el;
            const armedSel = tracker.sel;
            const deliveredToTarget = Boolean(tracker.deliveredToTarget);
            const sawAnyInput = Boolean(tracker.sawAnyClick || tracker.sawAnyPointerEvent);
            const armObserverSeq = tracker.armObserverSeq;
            const armActiveStreams = tracker.armActiveStreams;
            const armAriaExpanded = tracker.armAriaExpanded;
            const armAriaChecked = tracker.armAriaChecked;
            if (typeof tracker.cleanup === "function") {
              try { tracker.cleanup(); } catch {}
            }
            // Check original armed element connectivity & selector identity BEFORE
            // declaring delivery so replaced/rerendered targets are always "unknown" (F44).
            const stillConnected = Boolean(armedEl && armedEl.isConnected);
            const sameSelectorMatch = !armedSel || document.querySelector(armedSel) === armedEl;
            if (!stillConnected || !sameSelectorMatch) {
              return { ok: true, outcome: "unknown", reason: "target-disconnected-or-replaced" };
            }
            if (deliveredToTarget) {
              return { ok: true, outcome: "delivered" };
            }
            ${safetyJs}
            const projectFail = checkProjectGuard();
            if (projectFail) return projectFail;
            const blocking = checkBlocking();
            if (blocking) return blocking;
            // Any observed pointer/click input or independent submission/UI side-effect
            // means delivery cannot be safely ruled out as dropped (F50).
            if (sawAnyInput) {
              return { ok: true, outcome: "unknown", reason: "input-event-observed" };
            }
            const obs = window.__ntFlowAgentObserver;
            if (obs && (Number(obs.seq || 0) > armObserverSeq || Number(obs.activeStreams || 0) > armActiveStreams)) {
              return { ok: true, outcome: "unknown", reason: "observer-activity-observed" };
            }
            if (guard && guard.checkStreaming) {
              const stopEl = document.querySelector(c.stopButtonSelector);
              if (stopEl && isVisible(stopEl)) {
                return { ok: true, outcome: "unknown", reason: "streaming-started" };
              }
            }
            if (guard && guard.expectedOwnedFingerprint) {
              const guardRes = checkSubmitGuard();
              if (guardRes && guardRes.blockKind === "ownership") {
                return { ok: true, outcome: "unknown", reason: "composer-changed-after-dispatch" };
              }
            }
            if (
              (armAriaExpanded !== null && armedEl.getAttribute("aria-expanded") !== armAriaExpanded) ||
              (armAriaChecked !== null && armedEl.getAttribute("aria-checked") !== armAriaChecked)
            ) {
              return { ok: true, outcome: "delivered" };
            }
            return { ok: true, outcome: "undelivered" };
          })()`,
          signal
        );
        cleanedUp = true;
        if (checkResult === true) {
          return "delivered";
        }
        if (checkResult && typeof checkResult === "object") {
          if (!checkResult.ok) {
            this.throwClickBlockError(phase, checkResult.blockKind, checkResult.detail);
          }
          if (checkResult.outcome === "delivered") {
            return "delivered";
          }
          if (checkResult.outcome === "undelivered") {
            return "undelivered";
          }
          hasUncertainDelivery = true;
          return "unknown";
        }
        hasUncertainDelivery = true;
        return "unknown";
      } finally {
        if (!cleanedUp) {
          await cleanupArmedTracker(attemptToken);
        }
      }
    };

    const attemptSyntheticFallback = async (): Promise<"clicked" | "recompose"> => {
      if (!hasUncertainDelivery && options?.shouldAbortForRecompose?.()) {
        return "recompose";
      }
      const res = await this.evalTab<
        boolean | { ok: boolean; blockKind?: string; detail?: string }
      >(
        `/*nt:flow-agent:click-synthetic*/ (() => {
          ${safetyJs}
          const resolved = resolveSafeTarget(${JSON.stringify(fallbackSelector)}, ${JSON.stringify(x)}, ${JSON.stringify(y)});
          if (!resolved.ok) return resolved;
          if (typeof resolved.target.click === "function") {
            resolved.target.click();
            return { ok: true };
          }
          return { ok: false, blockKind: "missing", detail: "Resolved target has no click() method" };
        })()`,
        signal
      );
      if (typeof res === "object" && res && !res.ok) {
        this.throwClickBlockError(phase, res.blockKind, res.detail);
      }
      return "clicked";
    };

    // Attempt 1: zero-focus CDP click with tri-state delivery verification (L2, F36, F37, F44, F45).
    const firstAttempt = await attemptClickAt();
    if (firstAttempt === "delivered" || firstAttempt === "unknown") {
      // Stop automatic dispatch on confirmed delivery OR uncertain delivery (never duplicate, F44).
      return { dispatched: true, needsRecompose: false, delivery: firstAttempt };
    }
    if (firstAttempt === "recompose") {
      return { dispatched: false, needsRecompose: true, delivery: "not-dispatched" };
    }

    // Attempt 1 was affirmatively proven "undelivered" on live DOM.
    if (options?.shouldAbortForRecompose?.()) {
      return { dispatched: false, needsRecompose: true, delivery: "not-dispatched" };
    }

    if (this.tab.bringToFront) {
      // Attempt 2: hidden/occluded tab dropped CDP mouse event; bring tab to front,
      // re-check membership & DOM safety guards, retry CDP click (L2, F36, F37, F44, F45).
      await this.tab.bringToFront(signal);
      await sleepWithSignal(150, signal);
      if (options?.shouldAbortForRecompose?.()) {
        return { dispatched: false, needsRecompose: true, delivery: "not-dispatched" };
      }
      const secondAttempt = await attemptClickAt();
      if (secondAttempt === "delivered" || secondAttempt === "unknown") {
        return { dispatched: true, needsRecompose: false, delivery: secondAttempt };
      }
      if (secondAttempt === "recompose") {
        return { dispatched: false, needsRecompose: true, delivery: "not-dispatched" };
      }
    }

    // Final guarded synthetic DOM .click() fallback ONLY after confirmed non-delivery (F36, F37, F44).
    const synth = await attemptSyntheticFallback();
    if (synth === "recompose") {
      return { dispatched: false, needsRecompose: true, delivery: "not-dispatched" };
    }
    return { dispatched: true, needsRecompose: false, delivery: "delivered" };
  }

  /**
   * Run pre-flight contract probe on the live tab.
   * Detects auth loss, wrong URL, CAPTCHA/modals, active stall cards, and Flow DOM drift.
   */
  async probeContract(
    options?: ProbeContractOptions,
    signal?: AbortSignal
  ): Promise<FlowContractSnapshot> {
    const raw = await this.evalTab<RawContractProbeSnapshot>(
      `/*nt:flow-agent:probe*/ (() => {
        const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
        ${buildDialogGuardHelpersJs({
          allowSettingsPopover: Boolean(options?.allowSettingsOverlays),
          allowDefaultsDialog: false
        })}
        const captchaVisible = isCaptchaVisible();
        const blockingEl = findBlockingDialog();
        const snackbarEl = document.querySelector(".mat-mdc-snack-bar-container, [role=alert]");
        const snackbar = snackbarEl ? (snackbarEl.innerText || snackbarEl.textContent || "").trim().slice(0, 300) : null;
        const signedIn = Boolean(
          document.querySelector('a[aria-label*="Google Account"], flow-header-user-icon, flow-user-tier-chip') ||
          (window.WIZ_global_data && (window.WIZ_global_data.oPEP7c || window.WIZ_global_data.SNlM0e))
        );
        const wiz = window.WIZ_global_data || {};
        const buildFromWiz = typeof wiz.cfb2h === "string" ? wiz.cfb2h : null;
        const buildFromTap = window.__ntFlowAgentObserver?.buildLabel || null;
        const editorEl = document.querySelector(c.editorSelector);
        const submitEl = document.querySelector(c.submitButtonSelector);
        const stopEl = document.querySelector(c.stopButtonSelector);
        const unexpectedCards = [];
        for (const [kind, sel] of [
          ["permission", c.permissionCardSelector],
          ["plan", c.planCardSelector],
          ["question", c.questionCardSelector]
        ]) {
          for (const el of document.querySelectorAll(sel)) {
            if (isVisible(el)) {
              unexpectedCards.push({ kind, text: (el.innerText || el.textContent || "").trim().slice(0, 240) });
            }
          }
        }
        return {
          href: location.href,
          hostname: location.hostname,
          pathname: location.pathname,
          signedIn,
          flowBuildLabel: buildFromTap || buildFromWiz,
          captchaVisible,
          blockingDialog: blockingEl ? describeDialog(blockingEl) : null,
          snackbar,
          selectors: {
            composerRoot: Boolean(document.querySelector(c.composerRoot)),
            editor: isVisible(editorEl),
            addButton: Boolean(document.querySelector(c.addButtonSelector)),
            settingsButton: Boolean(document.querySelector(c.settingsButtonSelector)),
            submitOrStopButton: isVisible(submitEl) || isVisible(stopEl)
          },
          editorPlaceholder: editorEl ? editorEl.getAttribute("aria-label") : null,
          legacyAgentSwitchPresent: Boolean(document.querySelector('button[aria-label="Flow Agent"]')),
          isStreaming: Boolean(stopEl && isVisible(stopEl)),
          composerText: editorEl ? (editorEl.innerText || "").trim() : "",
          ingredientCount: document.querySelectorAll(c.ingredientChipSelector).length,
          unexpectedCards
        };
      })()`,
      signal
    );

    if (!raw || typeof raw !== "object") {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "probe",
        "Flow contract probe returned an empty result"
      );
    }
    const evaluated = evaluateContractProbe(raw, options);
    this.lastBuildLabel = evaluated.flowBuildLabel;
    this.lastProjectId = evaluated.projectId;
    return evaluated;
  }

  /**
   * Install or acquire a reference-counted, purely passive read-only fetch/XHR
   * observer on the Flow tab. Never mutates outgoing requests or responses.
   * Always pair with `releaseObserver()` so records are purged and globals are
   * restored when the final owner exits.
   */
  async installObserver(signal?: AbortSignal): Promise<void> {
    const shouldIncrementOwner = !this.ownsObserver;
    const installed = await this.evalTab<{ installed: boolean; seq: number; buildLabel: string | null }>(
      `/*nt:flow-agent:install-observer*/ (() => {
        const UPLOAD_RPC = ${JSON.stringify(FLOW_AGENT_CONTRACT.uploadRpcId)};
        const MEDIA_RPC = ${JSON.stringify(FLOW_AGENT_CONTRACT.mediaRpcId)};
        const STREAM_PATH = ${JSON.stringify(FLOW_AGENT_CONTRACT.streamChannelPath)};
        const STREAM_RPC = ${JSON.stringify(FLOW_AGENT_CONTRACT.streamRpcPath)};

        if (!window.__ntFlowAgentObserver) {
          const origFetch = window.fetch;
          const origOpen = XMLHttpRequest.prototype.open;
          const origSend = XMLHttpRequest.prototype.send;
          const state = {
            version: 2,
            owners: 0,
            active: true,
            seq: 0,
            droppedThroughSeq: 0,
            nextStreamId: 0,
            activeStreams: 0,
            activeMediaRequests: 0,
            activeUploadRequests: 0,
            totalBytes: 0,
            buildLabel: (window.WIZ_global_data && typeof window.WIZ_global_data.cfb2h === "string") ? window.WIZ_global_data.cfb2h : null,
            records: [],
            activeReaders: new Set(),
            origFetch,
            origOpen,
            origSend,
            wrappedFetch: null,
            wrappedOpen: null,
            wrappedSend: null
          };
          const MAX_RECORDS = 200;
          const MAX_TOTAL_BYTES = 4 * 1024 * 1024;
          const MAX_RPC_BODY_CHARS = 200000;
          const record = (kind, url, status, body, streamId, truncated, unreadableBody) => {
            if (!state.active) return;
            try {
              const blMatch = /[?&]bl=([^&]+)/.exec(url);
              if (blMatch && blMatch[1]) {
                state.buildLabel = decodeURIComponent(blMatch[1]);
              }
            } catch {}
            const text = typeof body === "string" ? body : "";
            state.seq += 1;
            const entry = {
              seq: state.seq,
              kind,
              streamId,
              url,
              status,
              body: text,
              ts: Date.now(),
              ...(truncated ? { truncated: true } : {}),
              ...(unreadableBody ? { unreadableBody: true } : {})
            };
            state.records.push(entry);
            state.totalBytes += text.length;
            while (state.records.length > MAX_RECORDS || (state.totalBytes > MAX_TOTAL_BYTES && state.records.length > 1)) {
              const dropped = state.records.shift();
              if (dropped) {
                if (typeof dropped.seq === "number" && dropped.seq > state.droppedThroughSeq) {
                  state.droppedThroughSeq = dropped.seq;
                }
                if (typeof dropped.body === "string") {
                  state.totalBytes = Math.max(0, state.totalBytes - dropped.body.length);
                }
              }
            }
          };
          const extractRpcIds = (url) => {
            try {
              const parsed = new URL(url, location.origin);
              const raw = parsed.searchParams.get("rpcids") || "";
              if (!raw) return [];
              return raw.split(",").map((s) => s.trim()).filter(Boolean);
            } catch {
              const m = /[?&]rpcids=([^&#]+)/.exec(url);
              if (!m || !m[1]) return [];
              try {
                return decodeURIComponent(m[1]).split(",").map((s) => s.trim()).filter(Boolean);
              } catch {
                return m[1].split(/,|%2c/i).map((s) => s.trim()).filter(Boolean);
              }
            }
          };
          const classify = (url) => {
            if (url.includes(STREAM_PATH) || url.includes(STREAM_RPC)) return "stream";
            if (url.includes("batchexecute")) {
              const rpcIds = extractRpcIds(url);
              if (rpcIds.includes(UPLOAD_RPC)) return "maseQ";
              if (rpcIds.includes(MEDIA_RPC)) return "as29s";
            }
            return null;
          };

          const isMediaBatchUrl = (url) =>
            typeof url === "string" && url.includes("batchexecute") && extractRpcIds(url).includes(MEDIA_RPC);
          const isUploadBatchUrl = (url) =>
            typeof url === "string" && url.includes("batchexecute") && extractRpcIds(url).includes(UPLOAD_RPC);
          const extractFetchUrl = (input) => {
            if (typeof input === "string") return input;
            if (!input) return "";
            if (typeof input.href === "string") return input.href;
            if (typeof input.url === "string") return input.url;
            if (typeof URL !== "undefined" && input instanceof URL) return input.href;
            return "";
          };

          const wrappedFetch = async function(...args) {
            const url = extractFetchUrl(args[0]);
            const kind = state.active ? classify(url) : null;
            const tracksMedia = Boolean(state.active && isMediaBatchUrl(url));
            const tracksUpload = Boolean(state.active && isUploadBatchUrl(url));
            const streamId = kind === "stream" ? ++state.nextStreamId : undefined;
            if (kind === "stream") state.activeStreams += 1;
            if (tracksMedia) state.activeMediaRequests += 1;
            if (tracksUpload) state.activeUploadRequests += 1;
            let inFlightReleased = false;
            const releaseInFlight = () => {
              if (!inFlightReleased) {
                inFlightReleased = true;
                if (tracksMedia) {
                  state.activeMediaRequests = Math.max(0, state.activeMediaRequests - 1);
                }
                if (tracksUpload) {
                  state.activeUploadRequests = Math.max(0, state.activeUploadRequests - 1);
                }
              }
            };
            try {
              const resp = await origFetch.apply(this, args);
              if (kind && state.active) {
                try {
                  const clone = resp.clone();
                  if (kind === "stream" && resp.status < 400 && clone.body && typeof clone.body.getReader === "function") {
                    const reader = clone.body.getReader();
                    state.activeReaders.add(reader);
                    const dec = new TextDecoder();
                    (async () => {
                      try {
                        while (state.active) {
                          const { value, done } = await reader.read();
                          if (value && value.byteLength > 0) {
                            record("stream", url, resp.status, dec.decode(value, { stream: true }), streamId);
                          }
                          if (done) {
                            const tail = dec.decode();
                            if (tail) record("stream", url, resp.status, tail, streamId);
                            record("stream_end", url, resp.status, "", streamId);
                            break;
                          }
                        }
                      } catch {} finally {
                        state.activeReaders.delete(reader);
                        try { reader.releaseLock(); } catch {}
                        state.activeStreams = Math.max(0, state.activeStreams - 1);
                        releaseInFlight();
                      }
                    })();
                  } else {
                    clone.text().then((txt) => {
                      const truncated = txt.length > MAX_RPC_BODY_CHARS;
                      record(
                        resp.status >= 400 ? "http_error" : kind,
                        url,
                        resp.status,
                        truncated ? txt.slice(0, MAX_RPC_BODY_CHARS) : txt,
                        streamId,
                        truncated
                      );
                      if (kind === "stream") record("stream_end", url, resp.status, "", streamId);
                    }).catch(() => {
                      if (kind === "stream" && resp.status >= 400) {
                        record("http_error", url, resp.status, "", streamId);
                        record("stream_end", url, resp.status, "", streamId);
                      } else if (kind !== "stream") {
                        record(resp.status >= 400 ? "http_error" : kind, url, resp.status, "", undefined, false, true);
                      }
                    }).finally(() => {
                      if (kind === "stream") state.activeStreams = Math.max(0, state.activeStreams - 1);
                      releaseInFlight();
                    });
                  }
                } catch {
                  if (kind === "stream") state.activeStreams = Math.max(0, state.activeStreams - 1);
                  if (kind !== "stream") {
                    record(resp.status >= 400 ? "http_error" : kind, url, resp.status, "", undefined, false, true);
                  }
                  releaseInFlight();
                }
              } else {
                releaseInFlight();
              }
              return resp;
            } catch (err) {
              if (kind === "stream") state.activeStreams = Math.max(0, state.activeStreams - 1);
              releaseInFlight();
              throw err;
            }
          };

          const readXhrTextResult = (xhr) => {
            try {
              if (xhr.responseType && xhr.responseType !== "text") {
                return { text: "", unreadable: true };
              }
              if (typeof xhr.responseText !== "string") {
                return { text: "", unreadable: true };
              }
              return { text: xhr.responseText, unreadable: false };
            } catch {
              return { text: "", unreadable: true };
            }
          };
          const readXhrText = (xhr) => readXhrTextResult(xhr).text;

          const wrappedOpen = function(method, url, ...rest) {
            if (typeof this.__ntFlowCleanup === "function") {
              try { this.__ntFlowCleanup(false); } catch {}
            }
            this.__ntFlowCleanup = null;
            this.__ntFlowSendToken = (this.__ntFlowSendToken || 0) + 1;
            this.__ntFlowUrl = String(url || "");
            this.__ntFlowOffset = 0;
            return origOpen.call(this, method, url, ...rest);
          };
          const wrappedSend = function(body) {
            if (typeof this.__ntFlowCleanup === "function") {
              try { this.__ntFlowCleanup(false); } catch {}
              this.__ntFlowCleanup = null;
            }
            const sendToken = (this.__ntFlowSendToken || 0) + 1;
            this.__ntFlowSendToken = sendToken;
            const url = this.__ntFlowUrl || "";
            const kind = state.active ? classify(url) : null;
            const installStaleLoadEndSwallower = () => {
              // When a completed request (#1) is flushed inside wrappedOpen before its own
              // trailing synchronous loadend fires, mark that single stale loadend so a
              // replacement observed request (#2) on the same XHR is not finalized prematurely (F39).
              const openSendDepth = this.__ntFlowInSend || 0;
              const staleSwallower = (ev) => {
                if ((this.__ntFlowInSend || 0) > openSendDepth) {
                  return;
                }
                if (ev && typeof ev === "object") {
                  ev.__ntFlowStaleLoadEnd = true;
                }
                try { this.removeEventListener("loadend", staleSwallower); } catch {}
              };
              try { this.addEventListener("loadend", staleSwallower); } catch {}
              Promise.resolve().then(() => {
                try { this.removeEventListener("loadend", staleSwallower); } catch {}
              });
            };
            if (kind === "stream") {
              const streamId = ++state.nextStreamId;
              state.activeStreams += 1;
              let settled = false;
              let sawLoadEnd = false;
              const onProgress = () => {
                if (!state.active || settled || this.__ntFlowSendToken !== sendToken) return;
                try {
                  if (this.status >= 400) return;
                  const txt = readXhrText(this);
                  if (txt.length > this.__ntFlowOffset) {
                    const delta = txt.slice(this.__ntFlowOffset);
                    this.__ntFlowOffset = txt.length;
                    record("stream", url, this.status || 200, delta, streamId);
                  }
                } catch {}
              };
              const flushStreamFinal = () => {
                if (!state.active || settled) return;
                try {
                  const status = this.status || 0;
                  const txt = readXhrText(this);
                  if (status >= 400) {
                    const truncated = txt.length > MAX_RPC_BODY_CHARS;
                    record(
                      "http_error",
                      url,
                      status,
                      truncated ? txt.slice(0, MAX_RPC_BODY_CHARS) : txt,
                      streamId,
                      truncated
                    );
                  } else if (txt.length > this.__ntFlowOffset) {
                    const delta = txt.slice(this.__ntFlowOffset);
                    this.__ntFlowOffset = txt.length;
                    record("stream", url, status || 200, delta, streamId);
                  }
                  record("stream_end", url, status || 200, "", streamId);
                } catch {}
              };
              const cleanup = (skipFlush) => {
                if (settled) return;
                const flushedBeforeLoadEnd = !skipFlush && !sawLoadEnd && this.readyState === 4;
                if (!skipFlush && this.readyState === 4) {
                  flushStreamFinal();
                }
                settled = true;
                try { this.removeEventListener("progress", onProgress); } catch {}
                try { this.removeEventListener("loadend", onLoadEnd); } catch {}
                if (this.__ntFlowCleanup === cleanup) {
                  this.__ntFlowCleanup = null;
                }
                state.activeStreams = Math.max(0, state.activeStreams - 1);
                if (flushedBeforeLoadEnd) {
                  installStaleLoadEndSwallower();
                }
              };
              const onLoadEnd = (ev) => {
                if (settled || this.__ntFlowSendToken !== sendToken) return;
                if (ev && ev.__ntFlowStaleLoadEnd) return;
                if (this.readyState >= 1 && this.readyState < 4) return;
                sawLoadEnd = true;
                try {
                  flushStreamFinal();
                } finally {
                  cleanup(true);
                }
              };
              this.__ntFlowCleanup = cleanup;
              this.addEventListener("progress", onProgress);
              this.addEventListener("loadend", onLoadEnd);
            } else if (kind) {
              const tracksMedia = isMediaBatchUrl(url);
              const tracksUpload = isUploadBatchUrl(url);
              if (tracksMedia) state.activeMediaRequests += 1;
              if (tracksUpload) state.activeUploadRequests += 1;
              let settled = false;
              let sawLoadEnd = false;
              const flushRpcFinal = () => {
                if (!state.active || settled) return;
                try {
                  const status = this.status || 0;
                  const { text: txt, unreadable } = readXhrTextResult(this);
                  const truncated = txt.length > MAX_RPC_BODY_CHARS;
                  record(
                    status >= 400 ? "http_error" : kind,
                    url,
                    status,
                    truncated ? txt.slice(0, MAX_RPC_BODY_CHARS) : txt,
                    undefined,
                    truncated,
                    unreadable
                  );
                } catch {}
              };
              const cleanup = (skipFlush) => {
                if (settled) return;
                const flushedBeforeLoadEnd = !skipFlush && !sawLoadEnd && this.readyState === 4;
                if (!skipFlush && this.readyState === 4) {
                  flushRpcFinal();
                }
                settled = true;
                try { this.removeEventListener("loadend", onLoadEnd); } catch {}
                if (this.__ntFlowCleanup === cleanup) {
                  this.__ntFlowCleanup = null;
                }
                if (tracksMedia) {
                  state.activeMediaRequests = Math.max(0, state.activeMediaRequests - 1);
                }
                if (tracksUpload) {
                  state.activeUploadRequests = Math.max(0, state.activeUploadRequests - 1);
                }
                if (flushedBeforeLoadEnd) {
                  installStaleLoadEndSwallower();
                }
              };
              const onLoadEnd = (ev) => {
                if (settled || this.__ntFlowSendToken !== sendToken) return;
                if (ev && ev.__ntFlowStaleLoadEnd) return;
                if (this.readyState >= 1 && this.readyState < 4) return;
                sawLoadEnd = true;
                try {
                  flushRpcFinal();
                } finally {
                  cleanup(true);
                }
              };
              this.__ntFlowCleanup = cleanup;
              this.addEventListener("loadend", onLoadEnd);
            }
            this.__ntFlowInSend = (this.__ntFlowInSend || 0) + 1;
            try {
              return origSend.call(this, body);
            } catch (err) {
              if (typeof this.__ntFlowCleanup === "function") {
                try { this.__ntFlowCleanup(true); } catch {}
              }
              throw err;
            } finally {
              this.__ntFlowInSend = Math.max(0, (this.__ntFlowInSend || 1) - 1);
            }
          };

          state.wrappedFetch = wrappedFetch;
          state.wrappedOpen = wrappedOpen;
          state.wrappedSend = wrappedSend;
          window.fetch = wrappedFetch;
          XMLHttpRequest.prototype.open = wrappedOpen;
          XMLHttpRequest.prototype.send = wrappedSend;
          window.__ntFlowAgentObserver = state;
        }
        window.__ntFlowAgentObserver.active = true;
        if (${JSON.stringify(shouldIncrementOwner)}) {
          window.__ntFlowAgentObserver.owners = (window.__ntFlowAgentObserver.owners || 0) + 1;
        }
        return {
          installed: Boolean(window.__ntFlowAgentObserver),
          seq: window.__ntFlowAgentObserver.seq,
          buildLabel: window.__ntFlowAgentObserver.buildLabel
        };
      })()`,
      signal
    );

    if (!installed?.installed) {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "observer",
        "Failed to install passive Flow network observer in tab"
      );
    }
    this.ownsObserver = true;
    this.observerCursor = installed.seq;
    if (installed.buildLabel) {
      this.lastBuildLabel = installed.buildLabel;
    }
  }

  /**
   * Release this client's ownership of the passive network observer.
   * Purges retained response bodies, cancels active cloned readers, and safely
   * restores `window.fetch` and `XMLHttpRequest.prototype.{open,send}` when the
   * last owner exits. Runs best-effort even when the caller's AbortSignal fired.
   */
  async releaseObserver(): Promise<void> {
    if (!this.ownsObserver) {
      return;
    }
    this.ownsObserver = false;
    try {
      await this.tab.evaluate(
        `/*nt:flow-agent:release-observer*/ (() => {
          const st = window.__ntFlowAgentObserver;
          if (!st) return true;
          st.owners = Math.max(0, (st.owners || 1) - 1);
          if (st.owners === 0) {
            st.active = false;
            st.records = [];
            st.totalBytes = 0;
            if (st.activeReaders && typeof st.activeReaders.forEach === "function") {
              st.activeReaders.forEach((reader) => {
                try { reader.cancel(); } catch {}
              });
              st.activeReaders.clear();
            }
            if (st.wrappedFetch && window.fetch === st.wrappedFetch) {
              window.fetch = st.origFetch;
            }
            if (st.wrappedOpen && XMLHttpRequest.prototype.open === st.wrappedOpen) {
              XMLHttpRequest.prototype.open = st.origOpen;
            }
            if (st.wrappedSend && XMLHttpRequest.prototype.send === st.wrappedSend) {
              XMLHttpRequest.prototype.send = st.origSend;
            }
            delete window.__ntFlowAgentObserver;
          }
          return true;
        })()`,
        5_000
      );
    } catch {
      // Best-effort cleanup if tab closed or navigated.
    }
  }

  private async readObserverSince(cursor: number, signal?: AbortSignal): Promise<ObserverReadout> {
    const out = await this.evalTab<ObserverReadout>(
      `/*nt:flow-agent:read-observer*/ (() => {
        const st = window.__ntFlowAgentObserver;
        if (!st) return { installed: false, buildLabel: null, records: [], activeStreams: 0, activeMediaRequests: 0, activeUploadRequests: 0, droppedThroughSeq: 0 };
        return {
          installed: true,
          buildLabel: st.buildLabel,
          records: st.records.filter((r) => r.seq > ${JSON.stringify(cursor)}),
          activeStreams: st.activeStreams,
          activeMediaRequests: st.activeMediaRequests || 0,
          activeUploadRequests: st.activeUploadRequests || 0,
          droppedThroughSeq: st.droppedThroughSeq || 0
        };
      })()`,
      signal
    );
    if (!out?.installed) {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "observer",
        "Flow passive observer was lost (tab may have reloaded or navigated)",
        { flowBuildLabel: this.lastBuildLabel }
      );
    }
    if (out.buildLabel) {
      this.lastBuildLabel = out.buildLabel;
    }
    return out;
  }

  /**
   * Check for any unexpected blocking modal or visible CAPTCHA before
   * interacting with overlays or clicking submit.
   */
  private async assertNoUnexpectedDialog(phase: FlowAgentPhase, signal?: AbortSignal): Promise<void> {
    const allowSettingsOverlays = phase === "settings";
    const check = await this.evalTab<{ captchaVisible: boolean; blockingDialog: string | null }>(
      `/*nt:flow-agent:dialog-guard*/ (() => {
        ${buildDialogGuardHelpersJs({
          allowSettingsPopover: allowSettingsOverlays,
          allowDefaultsDialog: allowSettingsOverlays
        })}
        const captchaVisible = isCaptchaVisible();
        const blockingEl = findBlockingDialog();
        return {
          captchaVisible,
          blockingDialog: blockingEl ? describeDialog(blockingEl) : null
        };
      })()`,
      signal
    );
    if (check && typeof check === "object") {
      if (check.captchaVisible) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          phase,
          "Google Flow is displaying a CAPTCHA challenge in Chrome. Complete it in the tab and try again",
          { flowBuildLabel: this.lastBuildLabel }
        );
      }
      if (check.blockingDialog) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          phase,
          `Google Flow is showing an unexpected blocking dialog: "${truncateSample(check.blockingDialog, 180)}"`,
          { flowBuildLabel: this.lastBuildLabel, unexpectedSignals: [truncateSample(check.blockingDialog, 180)] }
        );
      }
    }
  }

  /**
   * Clear ProseMirror text and remove any attached ingredient chips on an idle
   * composer owned by the current operation.
   * Never clicks generic overlay backdrops or clears an active stream.
   * Postcondition: empty editor and 0 ingredient chips.
   */
  async resetComposer(signal?: AbortSignal): Promise<void> {
    await this.assertNoUnexpectedDialog("reset", signal);
    const closedOwnedOverlay = await this.evalTab<{ isStreaming: boolean; closed: boolean }>(
      `/*nt:flow-agent:close-overlays*/ (() => {
        const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
        const isVisible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
        };
        const stopEl = document.querySelector(c.stopButtonSelector);
        if (stopEl && isVisible(stopEl)) {
          return { isStreaming: true, closed: false };
        }
        let closed = false;
        const composerRoot = document.querySelector(c.composerRoot);
        const addActive = composerRoot
          ? composerRoot.querySelector("button.add-menu-trigger.add-menu-trigger-active")
          : null;
        if (addActive) {
          addActive.click();
          closed = true;
        }
        const settingsOpen = document.querySelector(c.settingsPopoverSelector);
        const settingsBtn = document.querySelector(c.settingsButtonSelector);
        if (settingsOpen && settingsBtn && settingsBtn.getAttribute("aria-expanded") === "true") {
          settingsBtn.click();
          closed = true;
        }
        return { isStreaming: false, closed };
      })()`,
      signal
    );
    if (closedOwnedOverlay && typeof closedOwnedOverlay === "object" && closedOwnedOverlay.isStreaming) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "reset",
        "Refusing to reset Flow Agent composer while a generation turn is actively streaming",
        { flowBuildLabel: this.lastBuildLabel, observed: { isStreaming: true } }
      );
    }
    if (closedOwnedOverlay && typeof closedOwnedOverlay === "object" && closedOwnedOverlay.closed) {
      await sleepWithSignal(200, signal);
    }

    const clearOnce = async (): Promise<{ text: string; ingredientCount: number }> =>
      this.evalTab<{ text: string; ingredientCount: number }>(
        `/*nt:flow-agent:reset-composer*/ (() => {
          const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
          const pm = document.querySelector(c.editorSelector);
          if (pm) {
            pm.focus();
            if ((pm.innerText || "").trim().length > 0) {
              document.execCommand("selectAll", false, null);
              document.execCommand("delete", false, null);
            }
            if (document.querySelectorAll(c.ingredientChipSelector).length > 0) {
              const icon = document.querySelector(
                c.imageIngredientChipSelector + " .hover-icon-overlay, " + c.imageIngredientChipSelector + " mat-icon"
              );
              if (icon) icon.click();
              pm.focus();
              pm.dispatchEvent(new KeyboardEvent("keydown", { key: "Backspace", code: "Backspace", bubbles: true, cancelable: true }));
            }
          }
          const finalPm = document.querySelector(c.editorSelector);
          return {
            text: finalPm ? (finalPm.innerText || "").trim() : "",
            ingredientCount: document.querySelectorAll(c.ingredientChipSelector).length
          };
        })()`,
        signal
      );

    let state = await clearOnce();
    for (let guard = 0; guard < 120 && (state.text.length > 0 || state.ingredientCount > 0); guard += 1) {
      await sleepWithSignal(80, signal);
      state = await clearOnce();
    }

    if (state.text.length > 0 || state.ingredientCount > 0) {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "reset",
        `Failed to reset Flow Agent composer (remaining text=${state.text.length} chars, ingredients=${state.ingredientCount})`,
        {
          flowBuildLabel: this.lastBuildLabel,
          expected: { text: "", ingredientCount: 0 },
          observed: state
        }
      );
    }
  }

  /**
   * Configure Agent settings (`Confirm before generating`, `Image/Video defaults`,
   * output count `x1`, model, aspect ratio, resolution, thinking level, mode)
   * and verify postconditions on every changed control.
   *
   * Flow keeps `Confirm before generating` for each project. An `Always` in a
   * user's project is respected unless `allowDisableConfirmation: true` is
   * explicitly passed; the returned record lets callers restore that temporary
   * change in `finally`. A project that NodeTool created keeps `Never`.
   */
  async configureSettings(
    settings: FlowAgentSettingsInput,
    signal?: AbortSignal
  ): Promise<FlowSettingsChangeRecord> {
    let change: FlowSettingsChangeRecord = { previousConfirm: null, changedConfirm: false, projectId: null };
    try {
      const result = await this.configureSettingsInternal(settings, signal, false, (record) => {
        change = {
          previousConfirm: record.previousConfirm ?? change.previousConfirm,
          changedConfirm: record.changedConfirm || change.changedConfirm,
          projectId: record.projectId ?? change.projectId
        };
      });
      change = {
        previousConfirm: result.previousConfirm ?? change.previousConfirm,
        changedConfirm: result.changedConfirm || change.changedConfirm,
        projectId: result.projectId ?? change.projectId
      };
      return change;
    } catch (err) {
      if (change.changedConfirm) {
        await this.restoreSettings(change, { expectedProjectId: change.projectId ?? this.lastProjectId });
      }
      throw err;
    }
  }

  private async configureSettingsInternal(
    settings: FlowAgentSettingsInput,
    signal: AbortSignal | undefined,
    confirmOnly: boolean,
    onConfirmChanged?: (record: FlowSettingsChangeRecord) => void,
    expectedProjectId?: string | null
  ): Promise<FlowSettingsChangeRecord> {
    validateSettingsInput(settings);
    const desiredConfirm: FlowConfirmPolicy | undefined = settings.confirmBeforeGenerating;
    const desiredOutputs = settings.outputCount ?? 1;
    let previousConfirm: FlowConfirmPolicy | null = null;
    let changedConfirm = false;
    let switchedConfirm = false;

    const probed = await this.probeContract(
      confirmOnly
        ? { allowStreaming: true, allowOwnedComposer: true, expectedProjectId, allowSettingsOverlays: true }
        : { requireCleanComposer: false, allowOwnedComposer: false, expectedProjectId, allowSettingsOverlays: true },
      signal
    );
    const boundProjectId = expectedProjectId ?? probed.projectId;
    const settingsClickGuard = { expectedProjectId: boundProjectId };

    // Close only a positively identified open add-menu trigger on the bound project (F48).
    const closedAddMenu = await this.evalTab<boolean | { closed: boolean; projectMismatch?: boolean; liveProjectId?: string | null }>(
      `/*nt:flow-agent:close-add-menu*/ (() => {
        const expectedProjectId = ${JSON.stringify(boundProjectId)};
        if (expectedProjectId) {
          const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
          const liveProjectId = m ? m[1] : null;
          if (liveProjectId !== expectedProjectId) {
            return { closed: false, projectMismatch: true, liveProjectId };
          }
        }
        const composerRoot = document.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.composerRoot)});
        const addActive = composerRoot
          ? composerRoot.querySelector("button.add-menu-trigger.add-menu-trigger-active")
          : null;
        if (!addActive) return { closed: false };
        addActive.click();
        return { closed: true };
      })()`,
      signal
    );
    if (typeof closedAddMenu === "object" && closedAddMenu?.projectMismatch) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "settings",
        `Google Flow tab navigated away from expected project "${boundProjectId}" (live="${closedAddMenu.liveProjectId ?? "none"}") before configuring settings`,
        { flowBuildLabel: this.lastBuildLabel, expected: boundProjectId, observed: closedAddMenu.liveProjectId ?? null }
      );
    }
    if (closedAddMenu === true || (typeof closedAddMenu === "object" && closedAddMenu?.closed)) {
      await sleepWithSignal(200, signal);
    }

    const btnPos = await this.evalTab<{ x: number; y: number; expanded: boolean } | null>(
      `/*nt:flow-agent:settings-btn*/ (() => {
        const btn = document.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.settingsButtonSelector)});
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return {
          x: Math.round(r.x + r.width / 2),
          y: Math.round(r.y + r.height / 2),
          expanded: btn.getAttribute("aria-expanded") === "true"
        };
      })()`,
      signal
    );

    if (!btnPos) {
      throw new FlowAgentError(
        "FLOW_DOM_CHANGED",
        "settings",
        `Agent settings trigger not found (${FLOW_AGENT_CONTRACT.settingsButtonSelector})`,
        { flowBuildLabel: this.lastBuildLabel, missingSelectors: [FLOW_AGENT_CONTRACT.settingsButtonSelector] }
      );
    }

    if (!btnPos.expanded) {
      await this.assertNoUnexpectedDialog("settings", signal);
      await this.trustedClickCoords(btnPos.x, btnPos.y, FLOW_AGENT_CONTRACT.settingsButtonSelector, signal, {
        phase: "settings",
        submitGuard: settingsClickGuard
      });
      await sleepWithSignal(350, signal);
    }

    const popover = await this.evalTab<{
      opened: boolean;
      confirmButtons: { label: string; checked: boolean; x: number; y: number }[];
      defaultsRow: { text: string; x: number; y: number } | null;
      modeOptions: { text: string; checked: boolean; x: number; y: number }[];
      pageTitle?: string;
    }>(
      `/*nt:flow-agent:read-popover*/ (() => {
        const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
        const pop = document.querySelector(c.settingsPopoverSelector);
        if (!pop) return { opened: false, confirmButtons: [], defaultsRow: null, modeOptions: [] };
        const center = (el) => {
          const r = el.getBoundingClientRect();
          return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
        };
        const confirmHost = pop.querySelector(c.confirmTogglesSelector);
        const confirmButtons = confirmHost
          ? [...confirmHost.querySelectorAll('button[role="radio"]')].map((b) => ({
              label: (b.innerText || "").trim().replace(/\\s+/g, " "),
              checked: b.getAttribute("aria-checked") === "true",
              ...center(b)
            }))
          : [];
        const rowSel = ${JSON.stringify(settings.mediaType === "image" ? FLOW_AGENT_CONTRACT.imageDefaultsRowSelector : FLOW_AGENT_CONTRACT.videoDefaultsRowSelector)};
        const rowEl = pop.querySelector(rowSel);
        const defaultsRow = rowEl
          ? { text: (rowEl.innerText || "").trim().replace(/\\s+/g, " "), ...center(rowEl) }
          : null;
        const modeHost = pop.querySelector("flow-thinking-mode-picker");
        const modeOptions = modeHost
          ? [...modeHost.querySelectorAll('label.radio-option, [role="radio"], button')].map((el) => {
              const input = el.querySelector('input[type="radio"]');
              return {
                text: (el.innerText || "").trim().replace(/\\s+/g, " "),
                checked:
                  el.classList.contains("radio-option-selected") ||
                  Boolean(input && input.checked) ||
                  el.getAttribute("aria-checked") === "true" ||
                  /radio_button_checked/i.test(el.innerText || ""),
                ...center(el)
              };
            })
          : [];
        return { opened: true, confirmButtons, defaultsRow, modeOptions, pageTitle: document.title };
      })()`,
      signal
    );

    if (!popover.opened) {
      throw new FlowAgentError(
        "FLOW_DOM_CHANGED",
        "settings",
        "Agent settings popover did not open",
        { flowBuildLabel: this.lastBuildLabel, observed: popover }
      );
    }

    const assertPopoverGuardStatus = (status: {
      captchaVisible?: boolean;
      unexpectedDialog?: string | null;
      projectMismatch?: boolean;
      liveProjectId?: string | null;
    }): void => {
      if (status.projectMismatch) {
        throw new FlowAgentError(
          "PRECONDITION_FAILED",
          "settings",
          `Google Flow tab navigated away from expected project "${boundProjectId}" (live="${status.liveProjectId ?? "none"}") while closing settings popover`,
          { flowBuildLabel: this.lastBuildLabel, expected: boundProjectId, observed: status.liveProjectId ?? null }
        );
      }
      if (status.captchaVisible) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          "settings",
          "Google Flow is displaying a CAPTCHA challenge in Chrome. Complete it in the tab and try again",
          { flowBuildLabel: this.lastBuildLabel }
        );
      }
      if (status.unexpectedDialog) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          "settings",
          `Unexpected blocking dialog appeared while closing settings popover: "${truncateSample(status.unexpectedDialog, 180)}"`,
          { flowBuildLabel: this.lastBuildLabel, unexpectedSignals: [truncateSample(status.unexpectedDialog, 180)] }
        );
      }
    };

    const closeSettingsPopover = async (options?: {
      readonly bestEffort?: boolean;
      readonly checkOpenFirst?: boolean;
    }): Promise<void> => {
      if (options?.checkOpenFirst) {
        const openStatus = await this.evalTab<
          | boolean
          | {
              open: boolean;
              captchaVisible?: boolean;
              unexpectedDialog: string | null;
              projectMismatch?: boolean;
              liveProjectId?: string | null;
            }
        >(
          `/*nt:flow-agent:check-popover-open*/ (() => {
            const expectedProjectId = ${JSON.stringify(boundProjectId)};
            if (expectedProjectId) {
              const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
              const liveProjectId = m ? m[1] : null;
              if (liveProjectId !== expectedProjectId) {
                return { open: true, unexpectedDialog: null, projectMismatch: true, liveProjectId };
              }
            }
            ${buildDialogGuardHelpersJs({ allowSettingsPopover: true, allowDefaultsDialog: true })}
            if (isCaptchaVisible()) {
              return { open: true, captchaVisible: true, unexpectedDialog: null };
            }
            const unexpected = findBlockingDialog();
            if (unexpected) {
              return { open: true, unexpectedDialog: describeDialog(unexpected) };
            }
            const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
            const pop = document.querySelector(c.settingsPopoverSelector);
            if (!pop || !isVisible(pop)) {
              return { open: false, unexpectedDialog: null };
            }
            if (!isOwnedSettingsPopover(pop)) {
              return { open: true, unexpectedDialog: describeDialog(pop) };
            }
            return { open: true, unexpectedDialog: null };
          })()`,
          signal
        );
        if (!openStatus || typeof openStatus !== "object") {
          return;
        }
        assertPopoverGuardStatus(openStatus);
        if (!openStatus.open) {
          return;
        }
      }

      await this.assertNoUnexpectedDialog("settings", signal);
      try {
        await this.trustedClickCoords(btnPos.x, btnPos.y, FLOW_AGENT_CONTRACT.settingsButtonSelector, signal, {
          phase: "settings",
          submitGuard: settingsClickGuard
        });
      } catch (err) {
        const blockKind =
          err instanceof FlowAgentError &&
          err.code === "PRECONDITION_FAILED" &&
          err.diagnostics.observed &&
          typeof err.diagnostics.observed === "object"
            ? (err.diagnostics.observed as { blockKind?: string }).blockKind
            : undefined;
        // Only tolerate the settings button being momentarily covered by the
        // popover's own overlay backdrop; verify below before toggling closed.
        if (blockKind !== "obstructed") {
          throw err;
        }
      }
      await sleepWithSignal(200, signal);
      const closeStatus = await this.evalTab<
        | boolean
        | {
            stillOpen: boolean;
            captchaVisible?: boolean;
            unexpectedDialog: string | null;
            projectMismatch?: boolean;
            liveProjectId?: string | null;
          }
      >(
        `/*nt:flow-agent:verify-popover-closed*/ (() => {
          const expectedProjectId = ${JSON.stringify(boundProjectId)};
          if (expectedProjectId) {
            const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
            const liveProjectId = m ? m[1] : null;
            if (liveProjectId !== expectedProjectId) {
              return { stillOpen: true, unexpectedDialog: null, projectMismatch: true, liveProjectId };
            }
          }
          ${buildDialogGuardHelpersJs({ allowSettingsPopover: true, allowDefaultsDialog: true })}
          if (isCaptchaVisible()) {
            return { stillOpen: true, captchaVisible: true, unexpectedDialog: null };
          }
          const unexpected = findBlockingDialog();
          if (unexpected) {
            return {
              stillOpen: true,
              unexpectedDialog: describeDialog(unexpected)
            };
          }
          const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
          const pop = document.querySelector(c.settingsPopoverSelector);
          if (!pop || !isVisible(pop)) {
            return { stillOpen: false, unexpectedDialog: null };
          }
          if (!isOwnedSettingsPopover(pop)) {
            return { stillOpen: true, unexpectedDialog: describeDialog(pop) };
          }
          const btn = document.querySelector(c.settingsButtonSelector);
          if (btn && isVisible(btn) && !btn.disabled && btn.getAttribute("aria-disabled") !== "true") {
            btn.click();
          }
          return { stillOpen: true, unexpectedDialog: null };
        })()`,
        signal
      );
      if (closeStatus && typeof closeStatus === "object") {
        assertPopoverGuardStatus(closeStatus);
        if (closeStatus.stillOpen) {
          // Verify the owned popover actually disappeared after the fallback toggle (F59).
          const settleStepMs = Math.min(Math.max(this.pollIntervalMs, 10), 150);
          let remainedOpen = true;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            await sleepWithSignal(settleStepMs, signal);
            const confirmStatus = await this.evalTab<
              | boolean
              | {
                  stillOpen: boolean;
                  captchaVisible?: boolean;
                  unexpectedDialog: string | null;
                  projectMismatch?: boolean;
                  liveProjectId?: string | null;
                }
            >(
              `/*nt:flow-agent:confirm-popover-closed*/ (() => {
                const expectedProjectId = ${JSON.stringify(boundProjectId)};
                if (expectedProjectId) {
                  const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
                  const liveProjectId = m ? m[1] : null;
                  if (liveProjectId !== expectedProjectId) {
                    return { stillOpen: true, unexpectedDialog: null, projectMismatch: true, liveProjectId };
                  }
                }
                ${buildDialogGuardHelpersJs({ allowSettingsPopover: true, allowDefaultsDialog: true })}
                if (isCaptchaVisible()) {
                  return { stillOpen: true, captchaVisible: true, unexpectedDialog: null };
                }
                const unexpected = findBlockingDialog();
                if (unexpected) {
                  return { stillOpen: true, unexpectedDialog: describeDialog(unexpected) };
                }
                const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
                const pop = document.querySelector(c.settingsPopoverSelector);
                if (!pop || !isVisible(pop)) {
                  return { stillOpen: false, unexpectedDialog: null };
                }
                if (!isOwnedSettingsPopover(pop)) {
                  return { stillOpen: true, unexpectedDialog: describeDialog(pop) };
                }
                return { stillOpen: true, unexpectedDialog: null };
              })()`,
              signal
            );
            if (!confirmStatus || typeof confirmStatus !== "object") {
              remainedOpen = false;
              break;
            }
            assertPopoverGuardStatus(confirmStatus);
            if (!confirmStatus.stillOpen) {
              remainedOpen = false;
              break;
            }
          }
          if (remainedOpen && !options?.bestEffort) {
            throw new FlowAgentError(
              "POSTCONDITION_FAILED",
              "settings",
              "Agent settings popover remained visible after closing",
              { flowBuildLabel: this.lastBuildLabel }
            );
          }
        }
      }
    };

    const alwaysMatches = popover.confirmButtons.filter((b) => /\balways\b/i.test(b.label));
    const neverMatches = popover.confirmButtons.filter((b) => /\bnever\b/i.test(b.label));
    const alwaysBtn = alwaysMatches.length === 1 ? alwaysMatches[0] : undefined;
    const neverBtn = neverMatches.length === 1 ? neverMatches[0] : undefined;
    const checkedConfirmCount = (alwaysBtn?.checked ? 1 : 0) + (neverBtn?.checked ? 1 : 0);
    if (alwaysBtn && neverBtn && checkedConfirmCount === 1) {
      previousConfirm = alwaysBtn.checked ? "always" : "never";
    }

    let popoverCloseAttempted = false;
    let primaryError: unknown = null;
    let cleanupError: unknown = null;
    let result: FlowSettingsChangeRecord | null = null;
    try {
    // 1. Respect or opt-in-update Confirm before generating (Always / Never).
    // Validate confirmation controls BEFORE checking defaultsRow so missing/ambiguous
    // confirmation controls ALWAYS fail with PRECONDITION_FAILED (never fallback-eligible
    // FLOW_DOM_CHANGED) and confirmOnly restoration never depends on defaultsRow (F18).
    if (desiredConfirm) {
      if (!alwaysBtn || !neverBtn) {
        throw new FlowAgentError(
          "PRECONDITION_FAILED",
          "settings",
          `Google Flow confirmation controls are missing or ambiguous (always=${alwaysMatches.length}, never=${neverMatches.length}); refusing to proceed`,
          {
            flowBuildLabel: this.lastBuildLabel,
            expected: "exactly one Always and one Never confirmation radio",
            observed: popover.confirmButtons
          }
        );
      }
      if (!confirmOnly && checkedConfirmCount !== 1) {
        throw new FlowAgentError(
          "PRECONDITION_FAILED",
          "settings",
          `Google Flow confirmation radio state is indeterminate (checkedCount=${checkedConfirmCount}); refusing to mutate confirmation preference`,
          { flowBuildLabel: this.lastBuildLabel, expected: "exactly one of Always/Never checked", observed: popover.confirmButtons }
        );
      }
      const confirmTarget = desiredConfirm === "never" ? neverBtn : alwaysBtn;
      const exclusivelyMatchesDesired =
        desiredConfirm === "never"
          ? Boolean(neverBtn.checked && !alwaysBtn.checked)
          : Boolean(alwaysBtn.checked && !neverBtn.checked);

      if (!exclusivelyMatchesDesired) {
        const keepsNever = desiredConfirm === "never" && settings.projectCreatedByNodeTool === true;
        if (desiredConfirm === "never" && !keepsNever && !settings.allowDisableConfirmation) {
          throw new FlowAgentError(
            "FLOW_CHALLENGE_DETECTED",
            "settings",
            `Google Flow has 'Confirm before generating' set to 'Always' in the project ${describeFlowProject(popover.pageTitle, boundProjectId)}. Flow keeps this setting for each project. Open that project, switch the setting to 'Never' and try again`,
            { flowBuildLabel: this.lastBuildLabel, expected: "never", observed: previousConfirm ?? "always" }
          );
        }
        await this.assertNoUnexpectedDialog("settings", signal);
        // Record BEFORE clicking so any subsequent failure (verification, missing model,
        // or abort) still triggers restoration of the user's verified previous preference (F6, F18).
        // A project that NodeTool created keeps `Never`, so it records no change to restore.
        const recordedPrevious: FlowConfirmPolicy | null = previousConfirm;
        switchedConfirm = true;
        if (!keepsNever) {
          changedConfirm = true;
          onConfirmChanged?.({
            previousConfirm: recordedPrevious,
            changedConfirm: true,
            projectId: boundProjectId
          });
        }
        await this.trustedClickCoords(confirmTarget.x, confirmTarget.y, null, signal, {
          phase: "settings",
          submitGuard: settingsClickGuard,
          targetSpec: {
            containerSelector: FLOW_AGENT_CONTRACT.confirmTogglesSelector,
            controlSelector: 'button[role="radio"]',
            labelPattern: desiredConfirm === "never" ? "\\bnever\\b" : "\\balways\\b",
            labelFlags: "i"
          }
        });
        await sleepWithSignal(300, signal);
      }

      // Verify exclusive final confirmation state whenever we mutated confirmation OR
      // when restoring (`confirmOnly`), so both-checked never succeeds or clears quarantine (F18).
      if (switchedConfirm || confirmOnly) {
        const confirmExclusivelySet = await this.evalTab<boolean>(
          `/*nt:flow-agent:verify-confirm:${desiredConfirm}*/ (() => {
            const host = document.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.confirmTogglesSelector)});
            if (!host) return false;
            const radios = [...host.querySelectorAll('button[role="radio"]')];
            const alwaysRadios = radios.filter((b) => /\\balways\\b/i.test(b.innerText || ""));
            const neverRadios = radios.filter((b) => /\\bnever\\b/i.test(b.innerText || ""));
            if (alwaysRadios.length !== 1 || neverRadios.length !== 1) return false;
            const alwaysChecked = alwaysRadios[0].getAttribute("aria-checked") === "true";
            const neverChecked = neverRadios[0].getAttribute("aria-checked") === "true";
            const desiredIsNever = ${JSON.stringify(desiredConfirm === "never")};
            return desiredIsNever ? (neverChecked && !alwaysChecked) : (alwaysChecked && !neverChecked);
          })()`,
          signal
        );
        if (!confirmExclusivelySet) {
          throw new FlowAgentError(
            "POSTCONDITION_FAILED",
            "settings",
            `Confirm before generating did not exclusively switch to "${desiredConfirm}"`,
            { flowBuildLabel: this.lastBuildLabel, expected: desiredConfirm }
          );
        }
      }
    }

    if (!confirmOnly && !popover.defaultsRow) {
      throw new FlowAgentError(
        "FLOW_DOM_CHANGED",
        "settings",
        "Agent settings popover did not expose expected defaults row",
        { flowBuildLabel: this.lastBuildLabel, observed: popover }
      );
    }

    // 2. Set Mode (standard / deep) if explicitly requested.
    if (!confirmOnly && settings.mode) {
      const modeRe = settings.mode === "deep" ? /deep thinking/i : /\bstandard\b/i;
      const modeTarget = popover.modeOptions.find((m) => modeRe.test(m.text));
      if (!modeTarget) {
        throw new FlowAgentError(
          "FLOW_MODEL_OPTION_MISSING",
          "settings",
          `Agent mode "${settings.mode}" not found in settings popover`,
          { flowBuildLabel: this.lastBuildLabel, observed: popover.modeOptions.map((m) => m.text) }
        );
      }
      if (!modeTarget.checked) {
        await this.assertNoUnexpectedDialog("settings", signal);
        await this.trustedClickCoords(modeTarget.x, modeTarget.y, null, signal, {
          phase: "settings",
          submitGuard: settingsClickGuard,
          targetSpec: {
            containerSelector: "flow-thinking-mode-picker",
            controlSelector: 'label.radio-option, [role="radio"], button',
            labelPattern: modeRe.source,
            labelFlags: modeRe.flags
          }
        });
        await sleepWithSignal(250, signal);
      }
    }

    // 3. Check whether defaults dialog needs opening.
    const defaultsRow = popover.defaultsRow;
    const defaultsRowSelector = `${FLOW_AGENT_CONTRACT.settingsPopoverSelector} ${
      settings.mediaType === "image"
        ? FLOW_AGENT_CONTRACT.imageDefaultsRowSelector
        : FLOW_AGENT_CONTRACT.videoDefaultsRowSelector
    }`;
    const needsDefaultsChange =
      !confirmOnly &&
      defaultsRow !== null &&
      (Boolean(settings.modelLabel) ||
        Boolean(settings.aspectRatio) ||
        Boolean(settings.resolution) ||
        Boolean(settings.thinkingLevel) ||
        !new RegExp(`\\b${desiredOutputs} output${desiredOutputs === 1 ? "" : "s"}\\b`, "i").test(defaultsRow.text));

    if (needsDefaultsChange && defaultsRow) {
      await this.assertNoUnexpectedDialog("settings", signal);
      await this.trustedClickCoords(defaultsRow.x, defaultsRow.y, defaultsRowSelector, signal, {
        phase: "settings",
        submitGuard: settingsClickGuard
      });
      await sleepWithSignal(400, signal);

      const dlg = await this.evalTab<{
        opened: boolean;
        unexpectedDialog?: string | null;
        radios: { text: string; checked: boolean; x: number; y: number }[];
        aspectTrigger: { aria: string; text: string; x: number; y: number } | null;
        closeBtn: { x: number; y: number } | null;
      }>(
        `/*nt:flow-agent:read-defaults-dlg*/ (() => {
          ${buildDialogGuardHelpersJs({ allowSettingsPopover: true, allowDefaultsDialog: true })}
          const unexpected = findBlockingDialog();
          if (unexpected) {
            return {
              opened: false,
              unexpectedDialog: describeDialog(unexpected),
              radios: [],
              aspectTrigger: null,
              closeBtn: null
            };
          }
          const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container, dialog[open]')].filter((el) =>
            isVisible(el) && !el.classList.contains("agent-settings-popover")
          );
          const dlg = dialogs.find(isOwnedDefaultsDialog) || null;
          if (!dlg) return { opened: false, unexpectedDialog: null, radios: [], aspectTrigger: null, closeBtn: null };
          const center = (el) => {
            const r = el.getBoundingClientRect();
            return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
          };
          const radios = [...dlg.querySelectorAll('label.radio-option, button[role="radio"], [role="radio"]')].map((el) => {
            const input = el.querySelector('input[type="radio"]');
            return {
              text: (el.innerText || el.textContent || "").trim().replace(/\\s+/g, " "),
              checked:
                el.classList.contains("radio-option-selected") ||
                Boolean(input && input.checked) ||
                el.getAttribute("aria-checked") === "true" ||
                /radio_button_checked/i.test(el.innerText || ""),
              ...center(el)
            };
          });
          const aspectEl = dlg.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.aspectTriggerSelector)});
          const closeEl = dlg.querySelector('button[aria-label="Close"], button[aria-label*="Close"]');
          return {
            opened: true,
            unexpectedDialog: null,
            radios,
            aspectTrigger: aspectEl ? { aria: aspectEl.getAttribute("aria-label") || "", text: (aspectEl.innerText || "").trim(), ...center(aspectEl) } : null,
            closeBtn: closeEl ? center(closeEl) : null
          };
        })()`,
        signal
      );

      if (dlg?.unexpectedDialog) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          "settings",
          `Unexpected blocking dialog appeared while configuring settings: "${truncateSample(dlg.unexpectedDialog, 180)}"`,
          { flowBuildLabel: this.lastBuildLabel, unexpectedSignals: [truncateSample(dlg.unexpectedDialog, 180)] }
        );
      }

      if (!dlg.opened) {
        throw new FlowAgentError(
          "FLOW_DOM_CHANGED",
          "settings",
          "Clicking defaults row did not open Flow Settings dialog",
          { flowBuildLabel: this.lastBuildLabel }
        );
      }

      const selectRadioInDialog = async (labelPattern: RegExp, humanName: string): Promise<void> => {
        const hit = dlg.radios.find((r) => labelPattern.test(r.text));
        if (!hit) {
          throw new FlowAgentError(
            "FLOW_MODEL_OPTION_MISSING",
            "settings",
            `Option "${humanName}" not found in Flow ${settings.mediaType} defaults dialog`,
            { flowBuildLabel: this.lastBuildLabel, expected: humanName, observed: dlg.radios.map((r) => r.text) }
          );
        }
        if (!hit.checked) {
          await this.assertNoUnexpectedDialog("settings", signal);
          await this.trustedClickCoords(hit.x, hit.y, null, signal, {
            phase: "settings",
            submitGuard: settingsClickGuard,
            targetSpec: {
              containerSelector: FLOW_AGENT_CONTRACT.settingsDialogSelector,
              controlSelector: 'label.radio-option, button[role="radio"], [role="radio"]',
              labelPattern: labelPattern.source,
              labelFlags: labelPattern.flags
            }
          });
          await sleepWithSignal(250, signal);
        }
      };

      // Always enforce outputCount (default x1).
      await selectRadioInDialog(new RegExp(`^x${desiredOutputs}$`, "i"), `x${desiredOutputs}`);

      if (settings.modelLabel) {
        const escapedModel = settings.modelLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const exactModelRe = new RegExp(`^${escapedModel}$`, "i");
        const hasExactModel = dlg.radios.some((r) => exactModelRe.test(r.text));
        await selectRadioInDialog(
          hasExactModel ? exactModelRe : new RegExp(escapedModel, "i"),
          settings.modelLabel
        );
      }

      if (settings.resolution) {
        await selectRadioInDialog(
          new RegExp(`^${settings.resolution.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i"),
          settings.resolution
        );
      }

      if (settings.thinkingLevel) {
        await selectRadioInDialog(new RegExp(`^${settings.thinkingLevel}$`, "i"), settings.thinkingLevel);
      }

      if (settings.aspectRatio) {
        if (dlg.aspectTrigger) {
          if (!dlg.aspectTrigger.aria.includes(settings.aspectRatio)) {
            await this.assertNoUnexpectedDialog("settings", signal);
            await this.trustedClickCoords(
              dlg.aspectTrigger.x,
              dlg.aspectTrigger.y,
              `${FLOW_AGENT_CONTRACT.settingsDialogSelector} ${FLOW_AGENT_CONTRACT.aspectTriggerSelector}`,
              signal,
              {
                phase: "settings",
                submitGuard: settingsClickGuard
              }
            );
            await sleepWithSignal(250, signal);
            const ratioOption = await this.evalTab<{ x: number; y: number; text: string } | null>(
              `/*nt:flow-agent:pick-ratio*/ (() => {
                const items = [...document.querySelectorAll('.cdk-overlay-container [role="menuitem"], .cdk-overlay-container [role="menuitemradio"], .cdk-overlay-container [role="option"]')];
                const hit = items.find((el) => (el.innerText || "").includes(${JSON.stringify(settings.aspectRatio)}));
                if (!hit) return null;
                const r = hit.getBoundingClientRect();
                return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), text: (hit.innerText || "").trim() };
              })()`,
              signal
            );
            if (!ratioOption) {
              throw new FlowAgentError(
                "FLOW_MODEL_OPTION_MISSING",
                "settings",
                `Aspect ratio "${settings.aspectRatio}" not available in Flow defaults menu`,
                { flowBuildLabel: this.lastBuildLabel, expected: settings.aspectRatio }
              );
            }
            await this.trustedClickCoords(ratioOption.x, ratioOption.y, null, signal, {
              phase: "settings",
              submitGuard: settingsClickGuard,
              targetSpec: {
                containerSelector: ".cdk-overlay-container",
                controlSelector: '[role="menuitem"], [role="menuitemradio"], [role="option"]',
                labelPattern: settings.aspectRatio.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                labelFlags: "i"
              }
            });
            await sleepWithSignal(250, signal);
          }
        } else {
          // Video defaults dialog exposes aspect ratio as radio buttons
          // (e.g. "crop_16_9 16:9", "crop_9_16 9:16") instead of a dropdown menu (L12).
          const escapedRatio = settings.aspectRatio.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          const ratioRadioRe = new RegExp(`(?:^|\\s)${escapedRatio}(?:$|\\s)`, "i");
          const ratioRadio = dlg.radios.find((r) => ratioRadioRe.test(r.text));
          if (!ratioRadio) {
            const hasAnyRatioRadio = dlg.radios.some((r) => /(?:^|\s)\d+:\d+(?:$|\s)/.test(r.text));
            if (hasAnyRatioRadio) {
              throw new FlowAgentError(
                "FLOW_MODEL_OPTION_MISSING",
                "settings",
                `Aspect ratio "${settings.aspectRatio}" not available in Flow ${settings.mediaType} defaults dialog`,
                {
                  flowBuildLabel: this.lastBuildLabel,
                  expected: settings.aspectRatio,
                  observed: dlg.radios.map((r) => r.text)
                }
              );
            }
            throw new FlowAgentError(
              "FLOW_DOM_CHANGED",
              "settings",
              "Aspect ratio menu trigger not found in defaults dialog",
              { flowBuildLabel: this.lastBuildLabel }
            );
          }
          await selectRadioInDialog(ratioRadioRe, settings.aspectRatio);
          const ratioChecked = await this.evalTab<boolean>(
            `/*nt:flow-agent:verify-aspect-radio*/ (() => {
              const dlg = document.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.settingsDialogSelector)});
              if (!dlg) return false;
              const re = new RegExp(${JSON.stringify(ratioRadioRe.source)}, ${JSON.stringify(ratioRadioRe.flags)});
              const hit = [...dlg.querySelectorAll('label.radio-option, button[role="radio"], [role="radio"]')].find((b) =>
                re.test((b.innerText || b.textContent || "").trim().replace(/\\s+/g, " "))
              );
              if (!hit) return false;
              const input = hit.querySelector('input[type="radio"]');
              return (
                hit.classList.contains("radio-option-selected") ||
                Boolean(input && input.checked) ||
                hit.getAttribute("aria-checked") === "true" ||
                /radio_button_checked/i.test(hit.innerText || "")
              );
            })()`,
            signal
          );
          if (!ratioChecked) {
            throw new FlowAgentError(
              "POSTCONDITION_FAILED",
              "settings",
              `Flow ${settings.mediaType} defaults dialog did not confirm aspect ratio "${settings.aspectRatio}"`,
              { flowBuildLabel: this.lastBuildLabel, expected: settings.aspectRatio }
            );
          }
        }
      }

      // Postcondition inside dialog: confirm x{desiredOutputs} radio is actually checked before closing.
      const xChecked = await this.evalTab<boolean>(
        `/*nt:flow-agent:verify-x1*/ (() => {
          const dlg = document.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.settingsDialogSelector)});
          if (!dlg) return false;
          const hit = [...dlg.querySelectorAll('label.radio-option, button[role="radio"], [role="radio"]')].find((b) =>
            new RegExp(${JSON.stringify(`^x${desiredOutputs}$`)}, "i").test((b.innerText || "").trim())
          );
          if (!hit) return false;
          const input = hit.querySelector('input[type="radio"]');
          return (
            hit.classList.contains("radio-option-selected") ||
            Boolean(input && input.checked) ||
            hit.getAttribute("aria-checked") === "true"
          );
        })()`,
        signal
      );
      if (!xChecked) {
        throw new FlowAgentError(
          "POSTCONDITION_FAILED",
          "settings",
          `Flow defaults dialog did not confirm x${desiredOutputs} outputs`,
          { flowBuildLabel: this.lastBuildLabel, expected: `x${desiredOutputs}` }
        );
      }

      // Verify no unexpected dialog appeared before closing ONLY our defaults dialog.
      await this.assertNoUnexpectedDialog("settings", signal);
      if (dlg.closeBtn) {
        await this.trustedClickCoords(
          dlg.closeBtn.x,
          dlg.closeBtn.y,
          `${FLOW_AGENT_CONTRACT.settingsDialogSelector} button[aria-label="Close"], ${FLOW_AGENT_CONTRACT.settingsDialogSelector} button[aria-label*="Close"]`,
          signal,
          {
            phase: "settings",
            submitGuard: settingsClickGuard
          }
        );
      }
      await sleepWithSignal(250, signal);
      const closeStatus = await this.evalTab<{
        stillOpen: boolean;
        unexpectedDialog: string | null;
        projectMismatch?: boolean;
        liveProjectId?: string | null;
      }>(
        `/*nt:flow-agent:verify-dlg-closed*/ (() => {
          const expectedProjectId = ${JSON.stringify(boundProjectId)};
          if (expectedProjectId) {
            const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
            const liveProjectId = m ? m[1] : null;
            if (liveProjectId !== expectedProjectId) {
              return { stillOpen: true, unexpectedDialog: null, projectMismatch: true, liveProjectId };
            }
          }
          ${buildDialogGuardHelpersJs({ allowSettingsPopover: true, allowDefaultsDialog: true })}
          const unexpected = findBlockingDialog();
          if (unexpected) {
            return {
              stillOpen: true,
              unexpectedDialog: describeDialog(unexpected)
            };
          }
          const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container, dialog[open]')].filter((el) =>
            isVisible(el) && !el.classList.contains("agent-settings-popover")
          );
          const defaultsDlg = dialogs.find(isOwnedDefaultsDialog);
          if (!defaultsDlg) return { stillOpen: false, unexpectedDialog: null };
          const btn = defaultsDlg.querySelector('button[aria-label="Close"], button[aria-label*="Close"]');
          if (btn) btn.click();
          return { stillOpen: true, unexpectedDialog: null };
        })()`,
        signal
      );
      if (closeStatus && typeof closeStatus === "object" && closeStatus.projectMismatch) {
        throw new FlowAgentError(
          "PRECONDITION_FAILED",
          "settings",
          `Google Flow tab navigated away from expected project "${boundProjectId}" (live="${closeStatus.liveProjectId ?? "none"}") while closing settings dialog`,
          { flowBuildLabel: this.lastBuildLabel, expected: boundProjectId, observed: closeStatus.liveProjectId ?? null }
        );
      }
      if (closeStatus && typeof closeStatus === "object" && closeStatus.unexpectedDialog) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          "settings",
          `Unexpected blocking dialog appeared while closing settings: "${truncateSample(closeStatus.unexpectedDialog, 180)}"`,
          { flowBuildLabel: this.lastBuildLabel, unexpectedSignals: [truncateSample(closeStatus.unexpectedDialog, 180)] }
        );
      }
      if (closeStatus && typeof closeStatus === "object" && closeStatus.stillOpen) {
        await sleepWithSignal(300, signal);
      }
    } else {
      // Close the open settings popover cleanly and verify disappearance (F59).
      popoverCloseAttempted = true;
      await closeSettingsPopover({ bestEffort: false, checkOpenFirst: false });
    }

    result = { previousConfirm, changedConfirm, projectId: boundProjectId };
    } catch (err) {
      primaryError = err;
      throw err;
    } finally {
      // Centralized guarded popover cleanup for every exit path without masking
      // an earlier thrown error or mutating across project/dialog boundaries (F60).
      if (!popoverCloseAttempted && !signal?.aborted) {
        try {
          await closeSettingsPopover({
            bestEffort: primaryError !== null,
            checkOpenFirst: true
          });
        } catch (cleanupErr) {
          if (primaryError === null) {
            cleanupError = cleanupErr;
          }
        }
      }
    }
    if (cleanupError !== null) {
      throw cleanupError;
    }
    if (result === null) {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "settings",
        "Google Flow Agent settings completed without returning a change record",
        { flowBuildLabel: this.lastBuildLabel }
      );
    }
    return result;
  }

  /**
   * Best-effort restore of a user's `Confirm before generating` preference when
   * `configureSettings` temporarily changed it with `allowDisableConfirmation: true`.
   * Returns `true` if nothing needed restoring or restoration succeeded.
   */
  async restoreSettings(
    change: FlowSettingsChangeRecord,
    options?: { readonly expectedProjectId?: string | null }
  ): Promise<boolean> {
    if (!change.changedConfirm) {
      return true;
    }
    // A changed preference with unknown previousConfirm is unresolved and MUST
    // return false so callers arm quarantine rather than assuming restored (F18).
    if (!change.previousConfirm) {
      return false;
    }
    // Resolve strict project binding before any DOM mutation (F48):
    // reject conflicting explicit IDs and refuse unbound restoration so
    // restoreSettings can never mutate or close dialogs on another project.
    const recordedProjectId = change.projectId ?? null;
    const explicitProjectId = options?.expectedProjectId ?? null;
    if (recordedProjectId && explicitProjectId && recordedProjectId !== explicitProjectId) {
      return false;
    }
    const targetProjectId = recordedProjectId ?? explicitProjectId;
    if (!targetProjectId || !UUID_RE.test(targetProjectId)) {
      return false;
    }
    try {
      // If a mid-settings failure left ONLY our positively identified defaults dialog
      // open on the bound project, close it cleanly first (never touching unexpected modals or foreign projects).
      const closeRes = await this.tab.evaluate(
        `/*nt:flow-agent:close-owned-defaults*/ (() => {
          const expectedProjectId = ${JSON.stringify(targetProjectId)};
          const m = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
          const liveProjectId = m ? m[1] : null;
          if (liveProjectId !== expectedProjectId) {
            return { projectMismatch: true };
          }
          ${buildDialogGuardHelpersJs({ allowSettingsPopover: true, allowDefaultsDialog: true })}
          if (findBlockingDialog()) {
            return false;
          }
          const dialogs = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"], mat-dialog-container, dialog[open]')].filter((el) =>
            isVisible(el) && !el.classList.contains("agent-settings-popover")
          );
          const defaultsDlg = dialogs.find(isOwnedDefaultsDialog);
          const btn = defaultsDlg?.querySelector('button[aria-label="Close"], button[aria-label*="Close"]');
          if (btn) btn.click();
          return Boolean(btn);
        })()`,
        5_000
      );
      if (closeRes && typeof closeRes === "object" && (closeRes as { projectMismatch?: boolean }).projectMismatch) {
        return false;
      }
      await this.configureSettingsInternal(
        {
          mediaType: "image",
          confirmBeforeGenerating: change.previousConfirm,
          allowDisableConfirmation: change.previousConfirm === "never"
        },
        undefined,
        true,
        undefined,
        targetProjectId
      );
      return true;
    } catch {
      // Best-effort restoration if tab closed, navigated, or showed a dialog.
      return false;
    }
  }

  /**
   * Upload and attach up to 100 reference images by pasting them into Flow's
   * rich-text editor and verifying each `maseQ` upload response + settled chip.
   */
  async attachReferences(
    references: readonly FlowReferenceInput[],
    signal?: AbortSignal,
    options?: {
      readonly expectedProjectId?: string | null;
      readonly shouldUploadRef?: (ref: FlowReferenceInput) => boolean;
    }
  ): Promise<UploadedFlowReference[]> {
    if (references.length === 0) {
      return [];
    }
    if (references.length > FLOW_AGENT_MAX_REFERENCES) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "upload",
        `Cannot attach ${references.length} references (Flow Agent cap is ${FLOW_AGENT_MAX_REFERENCES})`
      );
    }

    let expectedProjectId = options?.expectedProjectId ?? this.lastProjectId ?? null;
    if (!expectedProjectId) {
      const probed = await this.probeContract({ allowOwnedComposer: true }, signal);
      expectedProjectId = probed.projectId;
    }
    if (!UUID_RE.test(expectedProjectId)) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "upload",
        "Cannot correlate Flow upload without a verified projectId",
        { flowBuildLabel: this.lastBuildLabel, observed: { expectedProjectId } }
      );
    }

    const equalIdMultiset = (expected: readonly string[], observed: readonly string[]): boolean => {
      if (expected.length !== observed.length) {
        return false;
      }
      const counts = new Map<string, number>();
      for (const id of expected) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      for (const id of observed) {
        const n = counts.get(id) ?? 0;
        if (n <= 0) {
          return false;
        }
        counts.set(id, n - 1);
      }
      return true;
    };

    const installedHere = !this.ownsObserver;
    await this.installObserver(signal);
    try {
      const uploaded: UploadedFlowReference[] = [];
      const opaqueChipOwner = new Map<string, string>();
      // Retain BOTH upload (maseQ) and media (as29s) correlation state across ALL
      // references and ALL observer reads (initial, poll, post-settlement, final drain)
      // so evictions, late ambiguous maseQ uploads, and as29s HTTP errors are never lost (F53, F56, F57).
      interface UploadTracker {
        readonly refKey: string;
        readonly safeFileName: string;
        readonly cursorBeforeUpload: number;
        nextSameFileCursor: number | null;
        readonly seenMatchingMediaIds: Set<string>;
        parsedUpload: { mediaId: string; projectId: string; workflowId: string; fileName: string } | null;
      }
      const uploadTrackers: UploadTracker[] = [];
      const processedUploadSeqs = new Set<number>();
      const processedAs29sSeqs = new Set<number>();
      const as29sUrlsByMediaId = new Map<string, Set<string>>();
      let sawMalformedAs29s = false;

      const ingestObserverRecords = (records: readonly ObserverRecord[], contextRefKey: string): void => {
        for (const rec of records) {
          if (rec.seq > this.observerCursor) {
            this.observerCursor = rec.seq;
          }
          const rpcIds = extractBatchExecuteRpcIds(rec.url);
          const hasUploadRpc =
            rec.kind === "maseQ" ||
            rpcIds.has(FLOW_AGENT_CONTRACT.uploadRpcId) ||
            (rec.kind === "http_error" && rec.url.includes(FLOW_AGENT_CONTRACT.uploadRpcId));
          const hasMediaRpc =
            rec.kind === "as29s" ||
            rpcIds.has(FLOW_AGENT_CONTRACT.mediaRpcId) ||
            (rec.kind === "http_error" && rec.url.includes(FLOW_AGENT_CONTRACT.mediaRpcId));

          if (rec.kind === "http_error" && hasUploadRpc) {
            throw new FlowAgentError(
              "FLOW_RPC_CHANGED",
              "upload",
              `Flow upload RPC returned HTTP ${rec.status} for reference "${contextRefKey}"`,
              { flowBuildLabel: this.lastBuildLabel, rawSample: truncateSample(rec.body) }
            );
          }

          // Treat any as29s-bearing HTTP error independently of rec.kind so an HTTP 503
          // as29s failure (empty or unreadable body) blocks opaque-chip settlement (F56).
          if (rec.kind === "http_error" && hasMediaRpc) {
            processedAs29sSeqs.add(rec.seq);
            sawMalformedAs29s = true;
          }

          if (rec.kind !== "http_error" && hasUploadRpc && !processedUploadSeqs.has(rec.seq)) {
            processedUploadSeqs.add(rec.seq);
            if (rec.truncated) {
              throw new FlowAgentError(
                "FLOW_RPC_CHANGED",
                "upload",
                `Flow upload RPC "${FLOW_AGENT_CONTRACT.uploadRpcId}" response was truncated by observer while uploading "${contextRefKey}"; refusing partial upload correlation`,
                {
                  flowBuildLabel: this.lastBuildLabel,
                  expected: { projectId: expectedProjectId, truncated: false },
                  observed: { seq: rec.seq, truncated: true }
                }
              );
            }
            // Evaluate EVERY maseQ payload against ALL eligible tracked uploads so late
            // competing maseQ responses during check-chips or final drain are caught (F22, F57).
            const candidates = parseBatchExecuteUploadResponses(rec.body, this.lastBuildLabel);
            for (const tracker of uploadTrackers) {
              if (rec.seq <= tracker.cursorBeforeUpload) {
                continue;
              }
              if (tracker.nextSameFileCursor !== null && rec.seq > tracker.nextSameFileCursor) {
                continue;
              }
              for (const candidate of candidates) {
                if (candidate.projectId !== expectedProjectId) {
                  continue;
                }
                if (candidate.fileName !== tracker.safeFileName) {
                  continue;
                }
                tracker.seenMatchingMediaIds.add(candidate.mediaId);
                if (tracker.seenMatchingMediaIds.size > 1) {
                  throw new FlowAgentError(
                    "FLOW_RPC_CHANGED",
                    "upload",
                    `Ambiguous maseQ upload responses matched reference "${tracker.refKey}" (${tracker.safeFileName})`,
                    {
                      flowBuildLabel: this.lastBuildLabel,
                      expected: { fileName: tracker.safeFileName, projectId: expectedProjectId },
                      observed: [...tracker.seenMatchingMediaIds]
                    }
                  );
                }
                tracker.parsedUpload = candidate;
              }
            }
          }

          if (rec.kind !== "http_error" && hasMediaRpc && !processedAs29sSeqs.has(rec.seq)) {
            processedAs29sSeqs.add(rec.seq);
            if (rec.truncated || rec.unreadableBody) {
              sawMalformedAs29s = true;
            }
            const { entries: mediaInfos, malformedCount } = parseBatchExecuteMediaResponsesIsolated(
              rec.body,
              this.lastBuildLabel
            );
            // Distinguish an absent as29s request from an observed as29s response that
            // yielded zero readable entries (empty body, framing-only body, or unreadable XHR, F56).
            if (malformedCount > 0 || mediaInfos.length === 0) {
              sawMalformedAs29s = true;
            }
            for (const mediaInfo of mediaInfos) {
              if (mediaInfo.projectId === expectedProjectId) {
                let urls = as29sUrlsByMediaId.get(mediaInfo.mediaId);
                if (!urls) {
                  urls = new Set<string>();
                  as29sUrlsByMediaId.set(mediaInfo.mediaId, urls);
                }
                for (const url of mediaInfo.fifeUrls) {
                  urls.add(url);
                }
              }
            }
          }
        }
      };

      const readAndIngestObserver = async (sinceSeq: number, contextRefKey: string): Promise<ObserverReadout> => {
        const obs = await this.readObserverSince(sinceSeq, signal);
        // Check observer eviction against pre-read cursor BEFORE ingesting or advancing
        // observerCursor on EVERY read (initial, poll, post-settlement, final drain, F53).
        if ((obs.droppedThroughSeq ?? 0) > sinceSeq) {
          throw new FlowAgentError(
            "FLOW_RPC_CHANGED",
            "upload",
            `Flow observer evicted upload/media RPC records through seq ${obs.droppedThroughSeq} while uploading "${contextRefKey}"`,
            {
              flowBuildLabel: this.lastBuildLabel,
              observed: { droppedThroughSeq: obs.droppedThroughSeq, sinceSeq }
            }
          );
        }
        ingestObserverRecords(obs.records, contextRefKey);
        return obs;
      };

      const verifyOpaqueChipCorrelation = (mediaId: string, normalizedCandidate: string): boolean => {
        if (sawMalformedAs29s) {
          return false;
        }
        const correlatedFifeUrls = [...(as29sUrlsByMediaId.get(mediaId) ?? [])];
        if (correlatedFifeUrls.length === 0) {
          return true;
        }
        let candidateOrigin: string | null = null;
        try {
          candidateOrigin = new URL(normalizedCandidate).origin;
        } catch {
          candidateOrigin = null;
        }
        if (!candidateOrigin) {
          return false;
        }
        for (const correlatedUrl of correlatedFifeUrls) {
          let as29sOrigin: string | null = null;
          try {
            as29sOrigin = new URL(correlatedUrl).origin;
          } catch {
            as29sOrigin = null;
          }
          if (!as29sOrigin) {
            return false;
          }
          if (as29sOrigin === candidateOrigin) {
            const normalizedAs29s = normalizeFlowChipUrl(correlatedUrl);
            if (!normalizedAs29s || normalizedAs29s !== normalizedCandidate) {
              return false;
            }
          }
        }
        return true;
      };

      const drainInFlightMediaRequests = async (
        sinceSeq: number,
        maxWaitDeadline: number,
        contextRefKey: string
      ): Promise<void> => {
        let nextSince = sinceSeq;
        for (;;) {
          signal?.throwIfAborted();
          const drained = await readAndIngestObserver(nextSince, contextRefKey);
          nextSince = Math.max(nextSince, this.observerCursor);
          const inFlightMedia = drained.activeMediaRequests ?? 0;
          const inFlightUploads = drained.activeUploadRequests ?? 0;
          if (inFlightMedia <= 0 && inFlightUploads <= 0) {
            return;
          }
          if (Date.now() >= maxWaitDeadline) {
            if (inFlightUploads > 0) {
              throw new FlowAgentError(
                "FLOW_RPC_CHANGED",
                "upload",
                `Timed out waiting for in-flight Flow upload RPC "${FLOW_AGENT_CONTRACT.uploadRpcId}" while verifying "${contextRefKey}"`,
                {
                  flowBuildLabel: this.lastBuildLabel,
                  observed: { activeUploadRequests: inFlightUploads, activeMediaRequests: inFlightMedia }
                }
              );
            }
            sawMalformedAs29s = true;
            return;
          }
          await sleepWithSignal(100, signal);
        }
      };

      for (let i = 0; i < references.length; i += 1) {
        const ref = references[i]!;
        if (options?.shouldUploadRef && !options.shouldUploadRef(ref)) {
          continue;
        }
        const mime = detectImageMime(ref.bytes);
        const ext = extForImageMime(mime);
        const safeFileName = ref.filename ?? `nt-ref-${i + 1}-${Date.now().toString(36)}.${ext}`;
        const label = (ref.label ?? ref.key).trim();

        await readAndIngestObserver(this.observerCursor, ref.key);
        const cursorBeforeUpload = this.observerCursor;
        const expectedChipCount = uploaded.length + 1;

        let stageId: string | null = null;
        let skippedAfterStage = false;
        try {
          stageId = await stageBytesInTab(this.tab, ref.bytes, signal);
          // Re-check eligibility immediately after staging and before pasting (F8).
          if (options?.shouldUploadRef && !options.shouldUploadRef(ref)) {
            skippedAfterStage = true;
          } else {
            await this.evalTab(
              `/*nt:flow-agent:paste-ref*/ (() => {
                const pm = document.querySelector(${JSON.stringify(FLOW_AGENT_CONTRACT.editorSelector)});
                if (!pm) throw new Error("ProseMirror editor missing");
                const b64 = window.__ntStage && window.__ntStage[${JSON.stringify(stageId)}];
                if (typeof b64 !== "string") throw new Error("Staged reference bytes missing");
                const binary = atob(b64);
                delete window.__ntStage[${JSON.stringify(stageId)}];
                const data = Uint8Array.from(binary, (c) => c.charCodeAt(0));
                const file = new File([data], ${JSON.stringify(safeFileName)}, { type: ${JSON.stringify(mime)} });
                pm.focus();
                const dt = new DataTransfer();
                dt.items.add(file);
                pm.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
                return true;
              })()`,
              signal
            );
          }
        } finally {
          if (stageId) {
            // Best-effort cleanup of staged bytes independent of aborted signal (F15).
            try {
              await this.tab.evaluate(
                `/*nt:flow-agent:unstage-ref*/ (() => {
                  if (window.__ntStage && ${JSON.stringify(stageId)} in window.__ntStage) {
                    delete window.__ntStage[${JSON.stringify(stageId)}];
                  }
                  return true;
                })()`,
                5_000
              );
            } catch {
              // Ignore if tab closed.
            }
          }
        }
        if (skippedAfterStage) {
          continue;
        }

        // Bound any earlier tracker sharing the identical filename before registering
        // this reference's tracker so sequential same-filename uploads stay distinct
        // while late competing responses for distinct filenames remain caught through final drain (F57).
        for (const prev of uploadTrackers) {
          if (prev.safeFileName === safeFileName && prev.nextSameFileCursor === null) {
            prev.nextSameFileCursor = cursorBeforeUpload;
          }
        }
        const currentTracker: UploadTracker = {
          refKey: ref.key,
          safeFileName,
          cursorBeforeUpload,
          nextSameFileCursor: null,
          seenMatchingMediaIds: new Set<string>(),
          parsedUpload: null
        };
        uploadTrackers.push(currentTracker);

        // Wait for both `maseQ` RPC response (correlated by verified projectId + safeFileName, F22)
        // AND settled ingredient chip in DOM matching exact count and ID multiset (F10, F22).
        const deadline = Date.now() + this.uploadTimeoutMs;
        let recordedChipIdentity: string | null = null;
        let fifeUrl: string | undefined;
        let pollCursor = cursorBeforeUpload;
        let lastChipState: {
          total: number;
          settled: number;
          settledMediaIds?: string[];
          unreadableSettledCount?: number;
        } = {
          total: 0,
          settled: 0
        };

        while (Date.now() < deadline) {
          signal?.throwIfAborted();
          await readAndIngestObserver(pollCursor, ref.key);
          pollCursor = Math.max(pollCursor, this.observerCursor);

          const chipState = await this.evalTab<{
            total: number;
            settled: number;
            settledMediaIds?: string[];
            unreadableSettledCount?: number;
            snackbar: string | null;
          }>(
            `/*nt:flow-agent:check-chips*/ (() => {
              ${EXTRACT_FLOW_CHIP_ID_JS}
              const chips = [...document.querySelectorAll(${JSON.stringify(FLOW_AGENT_CONTRACT.imageIngredientChipSelector)})];
              const settledChips = chips.filter((chip) => {
                const btn = chip.querySelector("button.chip-container");
                const img = chip.querySelector("img");
                return btn && btn.getAttribute("aria-busy") === "false" && img && img.src && !img.src.startsWith("blob:");
              });
              const rawIds = settledChips.map(extractChipId);
              const settledMediaIds = rawIds.filter(Boolean);
              const unreadableSettledCount = rawIds.length - settledMediaIds.length;
              const snack = document.querySelector(".mat-mdc-snack-bar-container, [role=alert]");
              return {
                total: chips.length,
                settled: settledChips.length,
                settledMediaIds,
                unreadableSettledCount,
                snackbar: snack ? (snack.innerText || "").trim().slice(0, 200) : null
              };
            })()`,
            signal
          );
          lastChipState = chipState;

          if (chipState.snackbar && /failed|error|maximum|reached|unsupported/i.test(chipState.snackbar)) {
            throw new FlowAgentError(
              "POSTCONDITION_FAILED",
              "upload",
              `Google Flow rejected reference "${ref.key}": ${chipState.snackbar}`,
              { flowBuildLabel: this.lastBuildLabel, observed: chipState }
            );
          }

          if (chipState.total > expectedChipCount) {
            throw new FlowAgentError(
              "POSTCONDITION_FAILED",
              "upload",
              `Unexpected extra ingredient chip detected while uploading "${ref.key}" (observed=${chipState.total}, expected=${expectedChipCount})`,
              { flowBuildLabel: this.lastBuildLabel, expected: expectedChipCount, observed: chipState }
            );
          }

          if (
            currentTracker.parsedUpload &&
            chipState.total === expectedChipCount &&
            chipState.settled === expectedChipCount
          ) {
            // Re-drain observer AFTER check-chips (ingesting BOTH maseQ and as29s and checking
            // evictions) and wait for any already-in-flight as29s lookup before committing (F53, F57).
            await drainInFlightMediaRequests(pollCursor, deadline, ref.key);
            pollCursor = Math.max(pollCursor, this.observerCursor);
            const parsedUpload = currentTracker.parsedUpload;
            const correlatedFifeUrls = [...(as29sUrlsByMediaId.get(parsedUpload.mediaId) ?? [])];
            fifeUrl = correlatedFifeUrls[0];
            const priorChipIds = uploaded.map((u) => u.chipIdentity ?? u.mediaId);
            const observedIds = chipState.settledMediaIds ?? [];
            const unreadable =
              chipState.unreadableSettledCount ?? Math.max(0, chipState.settled - observedIds.length);
            // Subtract prior uploaded chip identities from observed multiset so we
            // identify the exact newly added chip (supporting both data-media-id UUIDs
            // and live opaque FIFE URLs like https://flow.google.com/asb/<token>, L1/F10/F22).
            let newlyAddedChipId: string | null = null;
            let multisetValid = unreadable === 0 && observedIds.length === expectedChipCount;
            if (multisetValid) {
              const remaining = [...observedIds];
              for (const priorId of priorChipIds) {
                const idx = remaining.indexOf(priorId);
                if (idx === -1) {
                  multisetValid = false;
                  break;
                }
                remaining.splice(idx, 1);
              }
              if (multisetValid && remaining.length === 1) {
                const candidateChipId = remaining[0]!;
                if (UUID_RE.test(candidateChipId)) {
                  // Chip exposed a UUID -> must match this upload's exact maseQ mediaId (F10, F22).
                  if (candidateChipId !== parsedUpload.mediaId) {
                    multisetValid = false;
                  } else {
                    newlyAddedChipId = candidateChipId;
                  }
                } else {
                  const normalizedCandidate = normalizeFlowChipUrl(candidateChipId);
                  if (normalizedCandidate && normalizedCandidate.startsWith("https://")) {
                    // Reject duplicate opaque FIFE identity across distinct maseQ mediaIds (F38)
                    // or any contradictory/malformed correlated as29s evidence (F47, F53, F56).
                    const existingOwner = opaqueChipOwner.get(normalizedCandidate);
                    if (
                      (existingOwner && existingOwner !== parsedUpload.mediaId) ||
                      !verifyOpaqueChipCorrelation(parsedUpload.mediaId, normalizedCandidate)
                    ) {
                      multisetValid = false;
                    } else {
                      newlyAddedChipId = normalizedCandidate;
                    }
                  } else {
                    multisetValid = false;
                  }
                }
              } else {
                multisetValid = false;
              }
            }
            if (!multisetValid || !newlyAddedChipId) {
              throw new FlowAgentError(
                "POSTCONDITION_FAILED",
                "upload",
                `Settled ingredient chip media IDs did not match uploaded reference "${ref.key}" (${parsedUpload.mediaId})`,
                {
                  flowBuildLabel: this.lastBuildLabel,
                  expected: [...priorChipIds, parsedUpload.mediaId],
                  observed: { observedIds, unreadableSettledCount: unreadable, total: chipState.total }
                }
              );
            }
            recordedChipIdentity = newlyAddedChipId;
            break;
          }
          await sleepWithSignal(250, signal);
        }

        const parsedUpload = currentTracker.parsedUpload;
        if (!parsedUpload) {
          throw new FlowAgentError(
            "FLOW_RPC_CHANGED",
            "upload",
            `Timed out waiting for Flow upload RPC "${FLOW_AGENT_CONTRACT.uploadRpcId}" matching "${safeFileName}" for reference "${ref.key}"`,
            { flowBuildLabel: this.lastBuildLabel, expected: { rpcId: FLOW_AGENT_CONTRACT.uploadRpcId, fileName: safeFileName, projectId: expectedProjectId } }
          );
        }

        if (lastChipState.settled !== expectedChipCount || lastChipState.total !== expectedChipCount) {
          throw new FlowAgentError(
            "POSTCONDITION_FAILED",
            "upload",
            `Reference "${ref.key}" (${parsedUpload.mediaId}) uploaded but ingredient chips did not match expected count (settled=${lastChipState.settled}, total=${lastChipState.total}, expected=${expectedChipCount})`,
            { flowBuildLabel: this.lastBuildLabel, expected: expectedChipCount, observed: lastChipState }
          );
        }

        if (recordedChipIdentity && recordedChipIdentity.startsWith("https://")) {
          opaqueChipOwner.set(recordedChipIdentity, parsedUpload.mediaId);
        }
        uploaded.push({
          key: ref.key,
          label,
          mediaId: parsedUpload.mediaId,
          projectId: parsedUpload.projectId,
          workflowId: parsedUpload.workflowId,
          fileName: parsedUpload.fileName || safeFileName,
          fifeUrl,
          chipIdentity: recordedChipIdentity ?? parsedUpload.mediaId
        });
      }

      // Final postcondition: exact DOM ingredient chip count AND recorded chip identity multiset match uploaded refs (L1, F10).
      const finalChipState = await this.evalTab<{
        total: number;
        mediaIds: string[];
        unreadableCount: number;
      } | number>(
        `/*nt:flow-agent:final-chip-count*/ (() => {
          ${EXTRACT_FLOW_CHIP_ID_JS}
          const chips = [...document.querySelectorAll(${JSON.stringify(FLOW_AGENT_CONTRACT.ingredientChipSelector)})];
          const rawIds = chips.map(extractChipId);
          const mediaIds = rawIds.filter(Boolean);
          return { total: chips.length, mediaIds, unreadableCount: rawIds.length - mediaIds.length };
        })()`,
        signal
      );
      const expectedUploadedChipIds = uploaded.map((u) => u.chipIdentity ?? u.mediaId);
      const finalTotal = typeof finalChipState === "number" ? finalChipState : finalChipState.total;
      const finalMediaIds = typeof finalChipState === "number" ? [] : finalChipState.mediaIds;
      const finalUnreadable =
        typeof finalChipState === "number"
          ? finalTotal
          : (finalChipState.unreadableCount ?? Math.max(0, finalTotal - finalMediaIds.length));
      if (
        finalTotal !== uploaded.length ||
        finalUnreadable > 0 ||
        !equalIdMultiset(expectedUploadedChipIds, finalMediaIds)
      ) {
        throw new FlowAgentError(
          "POSTCONDITION_FAILED",
          "upload",
          `Expected attached ingredient chips matching uploaded media IDs (count=${uploaded.length}), observed count=${finalTotal}, unreadable=${finalUnreadable}`,
          {
            flowBuildLabel: this.lastBuildLabel,
            expected: expectedUploadedChipIds,
            observed: finalChipState
          }
        );
      }

      // Final correlation drain & re-verification across all uploaded refs (F53, F56, F57).
      if (uploaded.length > 0) {
        await drainInFlightMediaRequests(
          this.observerCursor,
          Date.now() + Math.min(2_000, this.uploadTimeoutMs),
          uploaded[uploaded.length - 1]!.key
        );
        for (let idx = 0; idx < uploaded.length; idx += 1) {
          const item = uploaded[idx]!;
          const chipId = item.chipIdentity ?? item.mediaId;
          if (chipId.startsWith("https://") && !verifyOpaqueChipCorrelation(item.mediaId, chipId)) {
            throw new FlowAgentError(
              "POSTCONDITION_FAILED",
              "upload",
              `Late or malformed as29s correlation contradicted uploaded reference "${item.key}" (${item.mediaId})`,
              {
                flowBuildLabel: this.lastBuildLabel,
                expected: chipId,
                observed: [...(as29sUrlsByMediaId.get(item.mediaId) ?? [])]
              }
            );
          }
          if (!item.fifeUrl) {
            const lateUrl = [...(as29sUrlsByMediaId.get(item.mediaId) ?? [])][0];
            if (lateUrl) {
              uploaded[idx] = { ...item, fifeUrl: lateUrl };
            }
          }
        }
      }

      return uploaded;
    } finally {
      if (installedHere) {
        await this.releaseObserver();
      }
    }
  }

  /**
   * Paste the structured multi-frame batch prompt with inline ProseMirror
   * `<span class="mention-chip">` references and strictly validate that every
   * mention rendered as valid (`contenteditable="false"`, exact `data-media-id`,
   * zero `.mention-chip-invalid`).
   */
  async composeBatchPrompt(
    mediaType: FlowMediaType,
    items: readonly FlowBatchItemRequest[],
    uploadedRefs: readonly UploadedFlowReference[],
    signal?: AbortSignal,
    options?: { readonly expectedOwnedFingerprint?: ComposedEditorFingerprint }
  ): Promise<ComposedBatchPrompt> {
    const composed = buildBatchPromptHtml(mediaType, items, uploadedRefs);
    const expectedUploadedChipIds = uploadedRefs.map((r) => r.chipIdentity ?? r.mediaId);
    const expectedOwnedFingerprint = options?.expectedOwnedFingerprint ?? null;

    const equalIdMultiset = (expected: readonly string[], observed: readonly string[]): boolean => {
      if (expected.length !== observed.length) {
        return false;
      }
      const counts = new Map<string, number>();
      for (const id of expected) {
        counts.set(id, (counts.get(id) ?? 0) + 1);
      }
      for (const id of observed) {
        const n = counts.get(id) ?? 0;
        if (n <= 0) {
          return false;
        }
        counts.set(id, n - 1);
      }
      return true;
    };

    const pasted = await this.evalTab<{
      editorFound: boolean;
      isStreaming?: boolean;
      existingTextLength?: number;
      ownershipMismatch?: boolean;
      ingredientCount?: number;
      observedIngredientIds?: string[];
      unreadableIngredientCount?: number;
      unexpectedIngredientIds?: string[];
    }>(
      `/*nt:flow-agent:compose-batch*/ (() => {
        const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
        const expectedIds = ${JSON.stringify(expectedUploadedChipIds)};
        const expectedIdSet = new Set(expectedIds);
        const expectedFingerprint = ${JSON.stringify(expectedOwnedFingerprint)};
        const isVisible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
        };
        const stopEl = document.querySelector(c.stopButtonSelector);
        if (stopEl && isVisible(stopEl)) {
          return { editorFound: true, isStreaming: true, existingTextLength: 0 };
        }
        const pm = document.querySelector(c.editorSelector);
        if (!pm) return { editorFound: false };

        // Verify exact attached ingredient chips, readable IDs, and multiset equality before composing (L1, F10, F41).
        ${EXTRACT_FLOW_CHIP_ID_JS}
        const chips = [...document.querySelectorAll(c.ingredientChipSelector)];
        const rawChipIds = chips.map(extractChipId);
        const observedIngredientIds = rawChipIds.filter(Boolean);
        const unreadableIngredientCount = rawChipIds.length - observedIngredientIds.length;
        const unexpectedIds = observedIngredientIds.filter((id) => !expectedIdSet.has(id));
        const multisetMatches = (() => {
          if (chips.length !== expectedIds.length || unreadableIngredientCount > 0) return false;
          const counts = new Map();
          for (const id of expectedIds) counts.set(id, (counts.get(id) || 0) + 1);
          for (const id of observedIngredientIds) {
            const n = counts.get(id) || 0;
            if (n <= 0) return false;
            counts.set(id, n - 1);
          }
          return true;
        })();
        if (!multisetMatches) {
          return {
            editorFound: true,
            isStreaming: false,
            existingTextLength: 0,
            ingredientCount: chips.length,
            observedIngredientIds,
            unreadableIngredientCount,
            unexpectedIngredientIds: unexpectedIds
          };
        }

        const readNormalizedEditorText = (root) => {
          const parts = [];
          const walk = (node) => {
            if (!node) return;
            if (node.nodeType === 3) {
              parts.push(node.nodeValue || "");
            } else if (node.nodeType === 1) {
              const tag = node.tagName ? node.tagName.toUpperCase() : "";
              if (tag === "BR") {
                parts.push(" ");
                return;
              }
              const isBlock = tag === "P" || tag === "DIV" || tag === "LI";
              if (isBlock && parts.length > 0) parts.push(" ");
              for (const child of node.childNodes) walk(child);
              if (isBlock) parts.push(" ");
            }
          };
          walk(root);
          return parts.join("").replace(/\\s+/g, " ").trim();
        };

        const liveNormalized = readNormalizedEditorText(pm);
        if (expectedFingerprint) {
          // Verify ownership fingerprint unconditionally — even if live editor text was
          // cleared to empty by a user before recomposition (F24).
          const liveMentionIds = [...pm.querySelectorAll(c.mentionChipSelector)].map(
            (el) => (el.dataset && el.dataset.mediaId) || el.getAttribute("data-media-id") || ""
          );
          const mentionMatch =
            liveMentionIds.length === expectedFingerprint.mentionMediaIds.length &&
            liveMentionIds.every((id, idx) => id === expectedFingerprint.mentionMediaIds[idx]);
          if (liveNormalized !== expectedFingerprint.normalizedText || !mentionMatch) {
            return {
              editorFound: true,
              isStreaming: false,
              existingTextLength: liveNormalized.length,
              ownershipMismatch: true,
              ingredientCount: chips.length,
              observedIngredientIds,
              unreadableIngredientCount
            };
          }
          if (liveNormalized.length > 0) {
            pm.focus();
            document.execCommand("selectAll", false, null);
            document.execCommand("delete", false, null);
          }
        } else if (liveNormalized.length > 0) {
          return {
            editorFound: true,
            isStreaming: false,
            existingTextLength: liveNormalized.length,
            ingredientCount: chips.length,
            observedIngredientIds,
            unreadableIngredientCount
          };
        }
        pm.focus();
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(pm.firstChild || pm);
          range.collapse(false);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        const dt = new DataTransfer();
        dt.setData("text/html", ${JSON.stringify(composed.html)});
        dt.setData("text/plain", ${JSON.stringify(composed.plainText)});
        pm.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: dt }));
        return {
          editorFound: true,
          isStreaming: false,
          existingTextLength: 0,
          ingredientCount: chips.length,
          observedIngredientIds,
          unreadableIngredientCount
        };
      })()`,
      signal
    );

    if (!pasted?.editorFound) {
      throw new FlowAgentError(
        "FLOW_DOM_CHANGED",
        "compose",
        `ProseMirror editor disappeared before composing batch prompt (${FLOW_AGENT_CONTRACT.editorSelector})`,
        { flowBuildLabel: this.lastBuildLabel }
      );
    }
    if (pasted.isStreaming) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "compose",
        "Google Flow Agent started streaming before composing batch prompt",
        { flowBuildLabel: this.lastBuildLabel, observed: { isStreaming: true } }
      );
    }
    const observedIngredientIds = pasted.observedIngredientIds;
    const unreadableIngredientCount =
      pasted.unreadableIngredientCount ??
      (pasted.ingredientCount !== undefined && observedIngredientIds !== undefined
        ? Math.max(0, pasted.ingredientCount - observedIngredientIds.length)
        : 0);
    if (
      (pasted.ingredientCount !== undefined && pasted.ingredientCount !== uploadedRefs.length) ||
      unreadableIngredientCount > 0 ||
      (pasted.unexpectedIngredientIds && pasted.unexpectedIngredientIds.length > 0) ||
      (observedIngredientIds !== undefined && !equalIdMultiset(expectedUploadedChipIds, observedIngredientIds))
    ) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "compose",
        `Unexpected attached ingredient chips in Flow Agent composer before composing (expected=${uploadedRefs.length}, observed=${pasted.ingredientCount ?? observedIngredientIds?.length ?? "unknown"}, unreadable=${unreadableIngredientCount})`,
        {
          flowBuildLabel: this.lastBuildLabel,
          expected: { count: uploadedRefs.length, mediaIds: expectedUploadedChipIds },
          observed: {
            count: pasted.ingredientCount,
            observedIngredientIds,
            unreadableIngredientCount,
            unexpectedIngredientIds: pasted.unexpectedIngredientIds
          }
        }
      );
    }
    if (pasted.ownershipMismatch) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "compose",
        "Google Flow Agent composer content changed since NodeTool composed it; refusing to overwrite user edits",
        { flowBuildLabel: this.lastBuildLabel, observed: { existingTextLength: pasted.existingTextLength } }
      );
    }
    if ((pasted.existingTextLength ?? 0) > 0) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "compose",
        "Google Flow Agent composer is no longer empty before composing batch prompt; refusing to overwrite draft",
        { flowBuildLabel: this.lastBuildLabel, observed: { existingTextLength: pasted.existingTextLength } }
      );
    }

    await sleepWithSignal(250, signal);

    const readComposeVerification = () =>
      this.evalTab<{
        editorFound: boolean;
        chips: { mediaId: string; mentionId: string; text: string; contentEditable: string | null; isInvalid: boolean }[];
        submitDisabled: boolean;
        editorTextLength: number;
        normalizedText?: string;
      }>(
        `/*nt:flow-agent:verify-compose*/ (() => {
          const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
          const pm = document.querySelector(c.editorSelector);
          if (!pm) return { editorFound: false, chips: [], submitDisabled: true, editorTextLength: 0, normalizedText: "" };
          const chips = [...pm.querySelectorAll(c.mentionChipSelector)].map((el) => ({
            mediaId: el.dataset.mediaId || "",
            mentionId: el.dataset.mentionId || "",
            text: (el.textContent || "").trim(),
            contentEditable: el.getAttribute("contenteditable"),
            isInvalid: el.classList.contains(c.invalidMentionClass)
          }));
          const submitBtn = document.querySelector(c.submitButtonSelector);
          const readNormalizedEditorText = (root) => {
            const parts = [];
            const walk = (node) => {
              if (!node) return;
              if (node.nodeType === 3) {
                parts.push(node.nodeValue || "");
              } else if (node.nodeType === 1) {
                const tag = node.tagName ? node.tagName.toUpperCase() : "";
                if (tag === "BR") {
                  parts.push(" ");
                  return;
                }
                const isBlock = tag === "P" || tag === "DIV" || tag === "LI";
                if (isBlock && parts.length > 0) parts.push(" ");
                for (const child of node.childNodes) walk(child);
                if (isBlock) parts.push(" ");
              }
            };
            walk(root);
            return parts.join("").replace(/\\s+/g, " ").trim();
          };
          const normalizedText = readNormalizedEditorText(pm);
          return {
            editorFound: true,
            chips,
            submitDisabled: !submitBtn || Boolean(submitBtn.disabled),
            editorTextLength: normalizedText.length,
            normalizedText
          };
        })()`,
        signal
      );

    let verification = await readComposeVerification();
    const enableDeadline = Date.now() + 3_000;
    while (verification.editorFound && verification.submitDisabled && Date.now() < enableDeadline) {
      await sleepWithSignal(200, signal);
      verification = await readComposeVerification();
    }

    if (!verification.editorFound) {
      throw new FlowAgentError(
        "FLOW_DOM_CHANGED",
        "compose",
        `ProseMirror editor disappeared before composing batch prompt (${FLOW_AGENT_CONTRACT.editorSelector})`,
        { flowBuildLabel: this.lastBuildLabel }
      );
    }

    if (verification.editorTextLength === 0) {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "compose",
        "Pasting batch prompt into Flow ProseMirror editor left the editor empty",
        { flowBuildLabel: this.lastBuildLabel }
      );
    }

    if (verification.chips.length !== composed.expectedMentions.length) {
      throw new FlowAgentError(
        "FLOW_MENTION_SCHEMA_CHANGED",
        "compose",
        `Expected ${composed.expectedMentions.length} inline mention chips in ProseMirror, observed ${verification.chips.length}`,
        {
          flowBuildLabel: this.lastBuildLabel,
          expected: composed.expectedMentions.map((m) => m.mediaId),
          observed: verification.chips
        }
      );
    }

    for (let i = 0; i < composed.expectedMentions.length; i += 1) {
      const expected = composed.expectedMentions[i]!;
      const actual = verification.chips[i]!;
      if (
        actual.isInvalid ||
        actual.contentEditable !== "false" ||
        actual.mediaId !== expected.mediaId ||
        actual.mentionId !== expected.mediaId
      ) {
        throw new FlowAgentError(
          "FLOW_MENTION_SCHEMA_CHANGED",
          "compose",
          `Inline mention chip #${i + 1} (${expected.label}) failed ProseMirror validation (isInvalid=${actual.isInvalid}, mediaId=${actual.mediaId})`,
          {
            flowBuildLabel: this.lastBuildLabel,
            expected,
            observed: actual
          }
        );
      }
    }

    if (verification.submitDisabled) {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "compose",
        "Flow submit button remained disabled after composing batch prompt",
        { flowBuildLabel: this.lastBuildLabel }
      );
    }

    // Require verified live editor text to match the expected composed prompt
    // representation before adopting it as the trusted ownership fingerprint (F24).
    const expectedTextForms = composed.expectedNormalizedTexts ?? [
      composed.plainText.replace(/\s+/g, " ").trim()
    ];
    if (
      typeof verification.normalizedText !== "string" ||
      !expectedTextForms.includes(verification.normalizedText)
    ) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "compose",
        "Google Flow Agent composer text did not match NodeTool's pasted prompt; refusing to claim ownership",
        {
          flowBuildLabel: this.lastBuildLabel,
          expected: expectedTextForms,
          observed: verification.normalizedText ?? null
        }
      );
    }

    const ownershipFingerprint: ComposedEditorFingerprint = {
      normalizedText: verification.normalizedText,
      mentionMediaIds: verification.chips.map((c) => c.mediaId)
    };

    return { ...composed, ownershipFingerprint };
  }

  /**
   * Dispatch the trusted submit click for a composed batch prompt and verify
   * that Flow enters streaming mode or opens the BrowserChannel stream.
   * Re-checks expected projectId (F27), composer ownership fingerprint (F24),
   * and active-item membership right at the click boundary (F8) before invoking
   * `onSubmitted` and clicking.
   */
  private async submitComposedPrompt(
    signal?: AbortSignal,
    options?: {
      readonly onSubmitted?: () => void;
      readonly expectedProjectId?: string | null;
      readonly expectedOwnedFingerprint?: ComposedEditorFingerprint;
      readonly shouldRecomposeBeforeClick?: () => boolean;
    }
  ): Promise<{
    startCursor: number;
    flowBuildLabel: string | null;
    projectId: string;
    needsRecompose?: boolean;
  }> {
    const expectedProjectId = options?.expectedProjectId ?? null;
    await this.installObserver(signal);
    const snapshot = await this.probeContract(
      { allowOwnedComposer: true, expectedProjectId },
      signal
    );
    if (snapshot.isStreaming) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "submit",
        "Google Flow Agent is already streaming a generation turn before submission",
        { flowBuildLabel: snapshot.flowBuildLabel, observed: { isStreaming: true } }
      );
    }
    const targetProjectId = expectedProjectId ?? snapshot.projectId;

    const beforeObs = await this.readObserverSince(this.observerCursor, signal);
    const startCursor =
      beforeObs.records.length > 0
        ? beforeObs.records[beforeObs.records.length - 1]!.seq
        : this.observerCursor;

    await this.assertNoUnexpectedDialog("submit", signal);

    const expectedFingerprint = options?.expectedOwnedFingerprint ?? null;
    const submitCoords = await this.evalTab<{
      x: number;
      y: number;
      disabled: boolean;
      isStreaming?: boolean;
      ownershipMismatch?: boolean;
      projectMismatch?: boolean;
      liveProjectId?: string | null;
    } | null>(
      `/*nt:flow-agent:submit-rect*/ (() => {
        const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
        const expectedFingerprint = ${JSON.stringify(expectedFingerprint)};
        const targetProjectId = ${JSON.stringify(targetProjectId)};
        const pathMatch = /^\\/project\\/([^/?#]+)/.exec(location.pathname || "");
        const liveProjectId = pathMatch ? pathMatch[1] : null;
        if (targetProjectId && liveProjectId !== targetProjectId) {
          return {
            x: 0,
            y: 0,
            disabled: true,
            isStreaming: false,
            ownershipMismatch: false,
            projectMismatch: true,
            liveProjectId
          };
        }
        const isVisible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
        };
        const stopEl = document.querySelector(c.stopButtonSelector);
        if (stopEl && isVisible(stopEl)) {
          return { x: 0, y: 0, disabled: true, isStreaming: true };
        }
        if (expectedFingerprint) {
          const pm = document.querySelector(c.editorSelector);
          if (!pm) {
            return { x: 0, y: 0, disabled: true, isStreaming: false, ownershipMismatch: true };
          }
          const readNormalizedEditorText = (root) => {
            const parts = [];
            const walk = (node) => {
              if (!node) return;
              if (node.nodeType === 3) {
                parts.push(node.nodeValue || "");
              } else if (node.nodeType === 1) {
                const tag = node.tagName ? node.tagName.toUpperCase() : "";
                if (tag === "BR") {
                  parts.push(" ");
                  return;
                }
                const isBlock = tag === "P" || tag === "DIV" || tag === "LI";
                if (isBlock && parts.length > 0) parts.push(" ");
                for (const child of node.childNodes) walk(child);
                if (isBlock) parts.push(" ");
              }
            };
            walk(root);
            return parts.join("").replace(/\\s+/g, " ").trim();
          };
          const liveNormalized = readNormalizedEditorText(pm);
          const liveMentionIds = [...pm.querySelectorAll(c.mentionChipSelector)].map(
            (el) => (el.dataset && el.dataset.mediaId) || el.getAttribute("data-media-id") || ""
          );
          const mentionMatch =
            liveMentionIds.length === expectedFingerprint.mentionMediaIds.length &&
            liveMentionIds.every((id, idx) => id === expectedFingerprint.mentionMediaIds[idx]);
          if (liveNormalized !== expectedFingerprint.normalizedText || !mentionMatch) {
            return { x: 0, y: 0, disabled: true, isStreaming: false, ownershipMismatch: true };
          }
        }
        const btn = document.querySelector(c.submitButtonSelector);
        if (!btn) return null;
        const r = btn.getBoundingClientRect();
        return {
          x: Math.round(r.x + r.width / 2),
          y: Math.round(r.y + r.height / 2),
          disabled: Boolean(btn.disabled),
          isStreaming: false,
          ownershipMismatch: false,
          projectMismatch: false,
          liveProjectId
        };
      })()`,
      signal
    );

    if (
      submitCoords?.projectMismatch ||
      (submitCoords?.liveProjectId !== undefined && submitCoords.liveProjectId !== targetProjectId)
    ) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "submit",
        `Google Flow tab navigated away from expected project "${targetProjectId}" (live="${submitCoords?.liveProjectId ?? "none"}") before submit click`,
        {
          flowBuildLabel: snapshot.flowBuildLabel,
          expected: targetProjectId,
          observed: submitCoords?.liveProjectId ?? null
        }
      );
    }

    if (submitCoords?.isStreaming) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "submit",
        "Google Flow Agent started streaming before submit click",
        { flowBuildLabel: snapshot.flowBuildLabel, observed: { isStreaming: true } }
      );
    }

    if (submitCoords?.ownershipMismatch) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "submit",
        "Google Flow Agent composer content changed before submission; refusing to submit modified draft",
        { flowBuildLabel: snapshot.flowBuildLabel }
      );
    }

    if (!submitCoords || submitCoords.disabled) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "submit",
        "Flow Agent submit button is missing or disabled",
        { flowBuildLabel: snapshot.flowBuildLabel, observed: submitCoords }
      );
    }

    // Revalidate active item membership right at the click boundary (F8):
    // if an item aborted during submit preparation, abort this click attempt
    // so caller can rebuild the verified owned prompt before clicking.
    if (options?.shouldRecomposeBeforeClick?.()) {
      return {
        startCursor,
        flowBuildLabel: snapshot.flowBuildLabel,
        projectId: snapshot.projectId,
        needsRecompose: true
      };
    }

    // Dispatch submit click with full pre-attempt and pre-synthetic-fallback
    // safety guards (project, ownership, streaming, dialogs, elementFromPoint,
    // active-item membership) so foreground retry never submits a cancelled,
    // modified, or cross-project turn (F2, F36, F37).
    const clickOutcome = await this.trustedClickCoords(
      submitCoords.x,
      submitCoords.y,
      FLOW_AGENT_CONTRACT.submitButtonSelector,
      signal,
      {
        phase: "submit",
        submitGuard: {
          expectedProjectId: targetProjectId,
          expectedOwnedFingerprint: expectedFingerprint,
          checkStreaming: true
        },
        shouldAbortForRecompose: options?.shouldRecomposeBeforeClick,
        onBeforeDispatch: options?.onSubmitted
      }
    );
    if (clickOutcome.needsRecompose) {
      return {
        startCursor,
        flowBuildLabel: snapshot.flowBuildLabel,
        projectId: snapshot.projectId,
        needsRecompose: true
      };
    }

    // Postcondition 1: verify Flow entered streaming state or opened the stream channel.
    const startDeadline = Date.now() + this.submitStartTimeoutMs;
    let streamStarted = false;
    while (Date.now() < startDeadline) {
      signal?.throwIfAborted();
      const obs = await this.readObserverSince(startCursor, signal);
      const pageState = await this.evalTab<{
        isStreaming: boolean;
        captchaVisible: boolean;
        blockingDialog: string | null;
        snackbar: string | null;
      }>(
        `/*nt:flow-agent:start-check*/ (() => {
          const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
          ${buildDialogGuardHelpersJs({ allowSettingsPopover: false, allowDefaultsDialog: false })}
          const stopEl = document.querySelector(c.stopButtonSelector);
          const captchaVisible = isCaptchaVisible();
          const dlg = findBlockingDialog();
          const snack = document.querySelector(".mat-mdc-snack-bar-container, [role=alert]");
          return {
            isStreaming: Boolean(stopEl && isVisible(stopEl)),
            captchaVisible,
            blockingDialog: dlg ? describeDialog(dlg).slice(0, 240) : null,
            snackbar: snack ? (snack.innerText || "").trim().slice(0, 240) : null
          };
        })()`,
        signal
      );

      if (pageState.captchaVisible) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          "submit",
          "Google Flow requested a CAPTCHA after submit. Complete it in Chrome and try again",
          { flowBuildLabel: this.lastBuildLabel, submitted: true }
        );
      }
      if (pageState.blockingDialog) {
        throw new FlowAgentError(
          "FLOW_CHALLENGE_DETECTED",
          "submit",
          `Google Flow displayed a blocking dialog after submit: "${pageState.blockingDialog.split("\n")[0]}"`,
          { flowBuildLabel: this.lastBuildLabel, submitted: true }
        );
      }
      if (
        pageState.isStreaming ||
        obs.activeStreams > 0 ||
        obs.records.some(
          (r) =>
            r.kind === "stream" ||
            r.kind === "stream_end" ||
            (r.kind === "http_error" && r.streamId !== undefined)
        )
      ) {
        streamStarted = true;
        break;
      }
      if (pageState.snackbar && /error|failed|limit|quota|too fast/i.test(pageState.snackbar)) {
        throw new FlowAgentError(
          "FLOW_AGENT_STREAM_ERROR",
          "submit",
          `Google Flow rejected batch submission: ${pageState.snackbar}`,
          { flowBuildLabel: this.lastBuildLabel, submitted: true }
        );
      }
      await sleepWithSignal(250, signal);
    }

    if (!streamStarted) {
      if (clickOutcome.delivery === "unknown") {
        throw new FlowAgentError(
          "POSTCONDITION_FAILED",
          "submit",
          "Flow Agent submit click delivery was uncertain and no generation stream started; refusing automatic retry to prevent duplicate generation",
          {
            flowBuildLabel: this.lastBuildLabel,
            expected: FLOW_AGENT_CONTRACT.streamChannelPath,
            submitted: true
          }
        );
      }
      throw new FlowAgentError(
        "FLOW_STREAM_CHANGED",
        "submit",
        "Submitting the batch prompt neither entered streaming UI nor opened the expected Flow Agent stream channel",
        {
          flowBuildLabel: this.lastBuildLabel,
          expected: FLOW_AGENT_CONTRACT.streamChannelPath,
          submitted: true
        }
      );
    }

    return { startCursor, flowBuildLabel: snapshot.flowBuildLabel, projectId: snapshot.projectId };
  }

  /**
   * Observe an already-submitted BrowserChannel stream + `as29s` media responses
   * + gallery DOM until completion, using stateful per-stream incremental frame
   * decoding so split chunks are never dropped.
   */
  private async observeSubmittedStream(params: {
    readonly startCursor: number;
    readonly projectId?: string | null;
    readonly mediaType: FlowMediaType;
    readonly items: readonly FlowBatchItemRequest[];
    readonly uploadedRefs: readonly UploadedFlowReference[];
    readonly composed: ComposedBatchPrompt;
    readonly timeoutMs?: number;
  }, signal?: AbortSignal): Promise<{
    readonly items: readonly CorrelatedBatchItem[];
    readonly unexpectedMediaIds: readonly string[];
    readonly warnings: readonly string[];
  }> {
    const expectedProjectId = params.projectId ?? this.lastProjectId ?? null;
    if (!expectedProjectId || !UUID_RE.test(expectedProjectId)) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "observe",
        "Expected Flow projectId is required to observe batch generation media responses",
        { flowBuildLabel: this.lastBuildLabel, observed: { expectedProjectId }, submitted: true }
      );
    }

    const timeoutMs = params.timeoutMs ?? this.defaultBatchTimeoutMs;
    const deadline = Date.now() + timeoutMs;
    let cursor = params.startCursor;
    const allMucEvents: FlowMucEvent[] = [];
    const fifeUrlByMediaId = new Map<string, string>();
    const verifiedRpcUrlByMediaId = new Map<string, string>();
    const rpcInputMediaIdsByMediaId = new Map<string, readonly string[]>();
    const recordRpcInputMediaIds = (mediaId: string, inputIds: readonly string[]): void => {
      if (inputIds.length === 0) {
        return;
      }
      const existing = rpcInputMediaIdsByMediaId.get(mediaId) ?? [];
      rpcInputMediaIdsByMediaId.set(mediaId, [...new Set([...existing, ...inputIds])]);
    };
    const decoders = new Map<number, BrowserChannelStreamDecoder>();
    const lookupWarnings: string[] = [];
    let totalStreamFrames = 0;
    let totalRecognizedEvents = 0;
    let totalUnrecognizedFrames = 0;
    let totalUnknownEvents = 0;
    let unconsumedTrailingStreams = 0;
    let droppedRecordsDetected = false;
    let droppedThroughSeqObserved = 0;
    let streamDoneSignal = false;
    let completedTurn = false;
    let rawStreamSample = "";
    let terminalObserveError: FlowAgentError | null = null;

    const recordTerminalError = (err: FlowAgentError): void => {
      if (!terminalObserveError) {
        terminalObserveError = err;
      }
    };
    const isUnresolvedPendingOrScheduled = (m: FlowMucEvent): boolean => {
      if (m.status === "pending") {
        return true;
      }
      if (m.status === "scheduled") {
        // For video batches, Flow ends the chat turn with Muc status "scheduled"
        // and delivers the completed MP4 URL asynchronously via project-matched
        // as29s RPC (never a DOM gallery thumbnail alone, L13, F63).
        return !(params.mediaType === "video" && verifiedRpcUrlByMediaId.has(m.mediaId));
      }
      return false;
    };
    let lastScheduledRpcPollAt = 0;
    const scheduledRpcPollIntervalMs = Math.min(3_000, Math.max(this.pollIntervalMs, 10));

    const consumeParsedChunk = (parsedChunk: ParsedStreamChunk): number => {
      totalStreamFrames += parsedChunk.frameCount;
      totalRecognizedEvents += parsedChunk.recognizedEventCount;
      totalUnrecognizedFrames += parsedChunk.unrecognizedFrameCount;
      totalUnknownEvents += parsedChunk.unknownEventCount;
      if ((parsedChunk.unconsumedTrailingBytes ?? 0) > 0) {
        unconsumedTrailingStreams += 1;
      }
      if (parsedChunk.done) {
        streamDoneSignal = true;
      }
      for (const ev of parsedChunk.events) {
        if (ev.kind === "muc") {
          allMucEvents.push(ev.muc);
        } else if (ev.kind === "error") {
          recordTerminalError(
            new FlowAgentError(
              "FLOW_AGENT_STREAM_ERROR",
              "observe",
              `Google Flow Agent stream error: ${ev.message}`,
              { flowBuildLabel: this.lastBuildLabel, observed: ev, submitted: true }
            )
          );
        } else if (ev.kind === "permission_card" || ev.kind === "plan_card" || ev.kind === "question_card") {
          recordTerminalError(
            new FlowAgentError(
              "FLOW_AGENT_STALLED_ON_CARD",
              "observe",
              `Google Flow Agent paused on an unexpected ${ev.kind} instead of generating`,
              { flowBuildLabel: this.lastBuildLabel, observed: ev, submitted: true }
            )
          );
        }
      }
      return parsedChunk.events.length + parsedChunk.frameCount;
    };

    const processRecord = (rec: ObserverRecord): number => {
      cursor = rec.seq;
      this.observerCursor = Math.max(this.observerCursor, rec.seq);

      if (rec.kind === "http_error") {
        // Record HTTP error without throwing mid-batch so all already-received
        // Muc/as29s records in the same read are still correlated into partialItems (F21, F28).
        recordTerminalError(
          new FlowAgentError(
            "FLOW_AGENT_STREAM_ERROR",
            "observe",
            `Google Flow returned HTTP ${rec.status} during batch generation`,
            { flowBuildLabel: this.lastBuildLabel, rawSample: truncateSample(rec.body), submitted: true }
          )
        );
        return 0;
      }

      if (
        rec.kind === "as29s" ||
        (rec.kind === "maseQ" && extractBatchExecuteRpcIds(rec.url).has(FLOW_AGENT_CONTRACT.mediaRpcId))
      ) {
        let accepted = 0;
        const { entries: mediaInfos } = parseBatchExecuteMediaResponsesIsolated(rec.body, this.lastBuildLabel);
        // Require strict verified projectId equality with zero bypass (F17) and
        // report non-zero activity so settlement restarts on trailing media lookups (F11, F47, F52).
        for (const mediaInfo of mediaInfos) {
          if (mediaInfo.projectId === expectedProjectId) {
            recordRpcInputMediaIds(mediaInfo.mediaId, mediaInfo.inputMediaIds);
            const selectedUrl = selectFlowMediaUrlForType(mediaInfo.fifeUrls, params.mediaType);
            if (selectedUrl) {
              fifeUrlByMediaId.set(mediaInfo.mediaId, selectedUrl);
              verifiedRpcUrlByMediaId.set(mediaInfo.mediaId, selectedUrl);
              accepted += 1;
            }
          }
        }
        return accepted;
      }

      if (rec.kind === "stream") {
        if (!rawStreamSample && rec.body.trim().length > 0) {
          rawStreamSample = truncateSample(rec.body, 400);
        }
        const sid = rec.streamId ?? 0;
        let decoder = decoders.get(sid);
        if (!decoder) {
          decoder = new BrowserChannelStreamDecoder(this.lastBuildLabel);
          decoders.set(sid, decoder);
        }
        try {
          const count = consumeParsedChunk(decoder.push(rec.body));
          return Math.max(count, rec.body.trim().length > 0 ? 1 : 0);
        } catch (err) {
          if (err instanceof FlowAgentError) {
            recordTerminalError(err);
            return 0;
          }
          if (droppedRecordsDetected) {
            return 0;
          }
          throw err;
        }
      }

      if (rec.kind === "stream_end") {
        const sid = rec.streamId ?? 0;
        const decoder = decoders.get(sid);
        if (decoder) {
          decoders.delete(sid);
          try {
            return consumeParsedChunk(decoder.finish());
          } catch (err) {
            if (err instanceof FlowAgentError) {
              recordTerminalError(err);
              return 0;
            }
            if (droppedRecordsDetected) {
              return 0;
            }
            throw err;
          }
        }
      }

      return 0;
    };

    const recordNonCancelFailure = (err: unknown): void => {
      signal?.throwIfAborted();
      if (err instanceof Error && err.name === "AbortError" && signal?.aborted) {
        throw err;
      }
      if (err instanceof FlowAgentError) {
        recordTerminalError(err);
      } else {
        recordTerminalError(
          new FlowAgentError(
            "POSTCONDITION_FAILED",
            "observe",
            err instanceof Error ? err.message : String(err),
            { flowBuildLabel: this.lastBuildLabel, submitted: true }
          )
        );
      }
    };

    while (Date.now() < deadline) {
      signal?.throwIfAborted();
      const readCursor = cursor;
      let obs: ObserverReadout;
      try {
        obs = await this.readObserverSince(readCursor, signal);
      } catch (err) {
        recordNonCancelFailure(err);
        break;
      }
      if ((obs.droppedThroughSeq ?? 0) > readCursor) {
        droppedRecordsDetected = true;
        droppedThroughSeqObserved = Math.max(droppedThroughSeqObserved, obs.droppedThroughSeq ?? 0);
      }
      for (const rec of obs.records) {
        processRecord(rec);
      }
      // Once eviction OR a terminal observation error is detected, exit straight
      // to centralized finalization so partialItems are always correlated and attached (F21, F28).
      if (droppedRecordsDetected || terminalObserveError) {
        break;
      }

      // Check DOM for runtime blockers, stall cards, streaming state, and gallery fallback URLs.
      let domState: {
        isStreaming: boolean;
        captchaVisible: boolean;
        unexpectedCards: { kind: string; text: string }[];
        galleryMediaUrls: Record<string, string>;
        failedTileTexts?: string[];
      };
      try {
        domState = await this.evalTab<{
          isStreaming: boolean;
          captchaVisible: boolean;
          unexpectedCards: { kind: string; text: string }[];
          galleryMediaUrls: Record<string, string>;
          failedTileTexts?: string[];
        }>(
          `/*nt:flow-agent:poll-dom*/ (() => {
            const c = ${JSON.stringify(FLOW_AGENT_CONTRACT)};
            const isVisible = (el) => {
              if (!el) return false;
              const r = el.getBoundingClientRect();
              return r.width > 0 && r.height > 0 && getComputedStyle(el).display !== "none";
            };
            const stopEl = document.querySelector(c.stopButtonSelector);
            const captchaVisible = [...document.querySelectorAll('iframe[src*="recaptcha"]')].some((f) =>
              (f.getAttribute("src") || "").includes("bframe") && isVisible(f)
            );
            const unexpectedCards = [];
            for (const [kind, sel] of [
              ["permission", c.permissionCardSelector],
              ["plan", c.planCardSelector],
              ["question", c.questionCardSelector]
            ]) {
              for (const el of document.querySelectorAll(sel)) {
                if (isVisible(el)) {
                  unexpectedCards.push({ kind, text: (el.innerText || "").trim().slice(0, 200) });
                }
              }
            }
            const galleryMediaUrls = {};
            for (const img of document.querySelectorAll('img[data-media-id]')) {
              const id = img.getAttribute("data-media-id");
              const src = img.getAttribute("src") || "";
              if (id && src.startsWith("https://")) {
                galleryMediaUrls[id] = src;
              }
            }
            // Only the chat turn that carries this batch's markers. The message is
            // visually hidden in small tiles, so read textContent, never innerText.
            const markers = ${JSON.stringify(params.composed.itemMarkers)};
            const failedTileTexts = [];
            for (const turn of document.querySelectorAll(c.chatTurnSelector)) {
              const turnText = turn.textContent || "";
              if (!markers.some((m) => turnText.includes(m))) continue;
              for (const tile of turn.querySelectorAll(c.failedTileSelector)) {
                const read = (sel) => {
                  const el = tile.querySelector(sel);
                  if (!el) return "";
                  const copy = el.cloneNode(true);
                  for (const link of copy.querySelectorAll("a, button")) link.remove();
                  return (copy.textContent || "").replace(/\\s+/g, " ").trim();
                };
                failedTileTexts.push(
                  [read(".error-message-text"), read(".disclaimer-message")].filter(Boolean).join(" ").slice(0, 500)
                );
              }
            }
            return {
              isStreaming: Boolean(stopEl && isVisible(stopEl)),
              captchaVisible,
              unexpectedCards,
              galleryMediaUrls,
              failedTileTexts
            };
          })()`,
          signal
        );
      } catch (err) {
        recordNonCancelFailure(err);
        break;
      }

      for (const [mediaId, url] of Object.entries(domState.galleryMediaUrls)) {
        if (!fifeUrlByMediaId.has(mediaId)) {
          fifeUrlByMediaId.set(mediaId, url);
        }
      }

      if (domState.captchaVisible) {
        recordTerminalError(
          new FlowAgentError(
            "FLOW_CHALLENGE_DETECTED",
            "observe",
            "Google Flow requested a CAPTCHA during batch generation",
            { flowBuildLabel: this.lastBuildLabel, submitted: true }
          )
        );
        break;
      }
      if (domState.unexpectedCards.length > 0) {
        const first = domState.unexpectedCards[0]!;
        recordTerminalError(
          new FlowAgentError(
            "FLOW_AGENT_STALLED_ON_CARD",
            "observe",
            `Google Flow Agent stalled on a ${first.kind} card: "${first.text}"`,
            { flowBuildLabel: this.lastBuildLabel, observed: domState.unexpectedCards, submitted: true }
          )
        );
        break;
      }

      // A scheduled video can fail after the chat stream ended. Flow then says so
      // only on the result tile, and drops the text on the next page load. A tile
      // names no media id, so wait until the failed tiles cover every open item.
      const failedTileTexts = domState.failedTileTexts ?? [];
      if (failedTileTexts.length > 0) {
        const known = [...reduceMucEvents(allMucEvents).values()];
        const open = known.filter(isUnresolvedPendingOrScheduled);
        const alreadyFailed = known.filter((m) => m.status === "failed").length;
        if (open.length > 0 && failedTileTexts.length >= open.length + alreadyFailed) {
          const reason = [...new Set(failedTileTexts.filter(Boolean))].join(" ");
          for (const m of open) {
            allMucEvents.push({
              ...m,
              status: "failed",
              errorMessage: `Google Flow generation failed${reason ? `: ${reason}` : ""}`
            });
          }
        }
      }

      const reduced = reduceMucEvents(allMucEvents);
      const anyDecoderPending = [...decoders.values()].some((d) => d.hasPendingData());

      // L13 + F63 + F65: For video batches, once the chat turn is idle and only
      // "scheduled" video generations remain without a verified project-matched
      // as29s RPC URL, poll fetchMediaUrlByRpc strictly bounded by remaining deadline.
      if (
        params.mediaType === "video" &&
        !domState.isStreaming &&
        !anyDecoderPending &&
        !terminalObserveError &&
        [...reduced.values()].every((m) => m.status !== "pending")
      ) {
        const unresolvedScheduled = [...reduced.values()].filter(
          (m) => m.status === "scheduled" && !verifiedRpcUrlByMediaId.has(m.mediaId)
        );
        const now = Date.now();
        if (unresolvedScheduled.length > 0 && now - lastScheduledRpcPollAt >= scheduledRpcPollIntervalMs) {
          lastScheduledRpcPollAt = now;
          for (const m of unresolvedScheduled) {
            signal?.throwIfAborted();
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) {
              break;
            }
            try {
              const fetched = await this.fetchMediaDetailsByRpc(
                m.mediaId,
                signal,
                expectedProjectId,
                remainingMs,
                params.mediaType
              );
              if (fetched) {
                recordRpcInputMediaIds(m.mediaId, fetched.inputMediaIds);
                if (fetched.fifeUrl) {
                  fifeUrlByMediaId.set(m.mediaId, fetched.fifeUrl);
                  verifiedRpcUrlByMediaId.set(m.mediaId, fetched.fifeUrl);
                }
              }
            } catch (lookupErr) {
              signal?.throwIfAborted();
              if (lookupErr instanceof Error && lookupErr.name === "AbortError" && signal?.aborted) {
                throw lookupErr;
              }
              // Never swallow cross-media or cross-project spoofing errors.
              if (
                lookupErr instanceof FlowAgentError &&
                lookupErr.code === "FLOW_RPC_CHANGED" &&
                /mismatched (?:mediaId|projectId)/i.test(lookupErr.message)
              ) {
                recordTerminalError(lookupErr);
                break;
              }
            }
          }
          if (terminalObserveError) {
            break;
          }
        }
      }

      const anyPending = [...reduced.values()].some(isUnresolvedPendingOrScheduled);
      const interimCorrelated = correlateBatchResponses({
        mediaType: params.mediaType,
        items: params.items,
        itemMarkers: params.composed.itemMarkers,
        uploadedRefs: params.uploadedRefs,
        mucByMediaId: reduced,
        fifeUrlByMediaId,
        verifiedRpcUrlByMediaId,
        rpcInputMediaIdsByMediaId
      });
      const matchedTerminalCount = interimCorrelated.items.filter(
        (it) => it.status === "succeeded" || it.status === "failed"
      ).length;
      const allExpectedAccounted = matchedTerminalCount >= params.items.length && !anyPending;

      // Separate transport closure from semantic turn completion (F11, L8):
      // Flow's BrowserChannel is a persistent long-polling stream that often
      // stays open (activeStreams === 1) after a turn finishes. Do not block
      // completion on activeStreams === 0 once the UI is idle, no Muc items or
      // partial frames are pending, and either Flow signalled turn-done or all
      // requested items reached terminal outcomes.
      const hasHardIntegrityError =
        droppedRecordsDetected ||
        totalUnrecognizedFrames > 0 ||
        unconsumedTrailingStreams > 0;
      const hasClosedUnknownOnlyDrift =
        obs.activeStreams === 0 &&
        totalUnknownEvents > 0 &&
        totalRecognizedEvents === 0;
      const turnComplete =
        !domState.isStreaming &&
        !anyPending &&
        !anyDecoderPending &&
        (streamDoneSignal ||
          allExpectedAccounted ||
          hasHardIntegrityError ||
          hasClosedUnknownOnlyDrift);

      if (turnComplete) {
        const missingUrls = [...reduced.values()].filter(
          (m) => m.status === "success" && !fifeUrlByMediaId.has(m.mediaId)
        );
        const needsSettle =
          !hasHardIntegrityError &&
          !hasClosedUnknownOnlyDrift &&
          (missingUrls.length > 0 || matchedTerminalCount < params.items.length);
        if (needsSettle) {
          const settleBudgetMs = Math.max(0, deadline - Date.now());
          const settleSleepMs = Math.min(1_500, Math.max(20, this.pollIntervalMs * 2), settleBudgetMs);
          if (settleSleepMs > 0) {
            await sleepWithSignal(settleSleepMs, signal);
          }
          const settleCursor = cursor;
          let trailingObs: ObserverReadout;
          try {
            trailingObs = await this.readObserverSince(settleCursor, signal);
          } catch (err) {
            recordNonCancelFailure(err);
            break;
          }
          if ((trailingObs.droppedThroughSeq ?? 0) > settleCursor) {
            droppedRecordsDetected = true;
            droppedThroughSeqObserved = Math.max(
              droppedThroughSeqObserved,
              trailingObs.droppedThroughSeq ?? 0
            );
          }
          let settleActivity = 0;
          for (const rec of trailingObs.records) {
            settleActivity += processRecord(rec);
          }
          if (droppedRecordsDetected || terminalObserveError) {
            break;
          }
          const afterSettle = reduceMucEvents(allMucEvents);
          const stillHasPending = [...afterSettle.values()].some(isUnresolvedPendingOrScheduled);
          const settleDecoderPending = [...decoders.values()].some((d) => d.hasPendingData());
          const afterSettleCorrelated = correlateBatchResponses({
            mediaType: params.mediaType,
            items: params.items,
            itemMarkers: params.composed.itemMarkers,
            uploadedRefs: params.uploadedRefs,
            mucByMediaId: afterSettle,
            fifeUrlByMediaId,
            verifiedRpcUrlByMediaId,
            rpcInputMediaIdsByMediaId
          });
          const afterSettleMatchedTerminal = afterSettleCorrelated.items.filter(
            (it) => it.status === "succeeded" || it.status === "failed"
          ).length;
          // Restart settlement on ANY new stream/media activity, pending item,
          // incomplete decoder state, or an open stream that has neither signalled
          // turn-done nor accounted for all requested items (F11, L8).
          if (
            stillHasPending ||
            settleActivity > 0 ||
            settleDecoderPending ||
            (trailingObs.activeStreams > 0 &&
              !streamDoneSignal &&
              afterSettleMatchedTerminal < params.items.length)
          ) {
            continue;
          }

          // Actively look up any remaining succeeded mediaIds via Flow's own as29s RPC
          // (tiles below the viewport fold in a 24-frame batch do not auto-trigger as29s).
          const remainingMissingUrls = [...afterSettle.values()].filter(
            (m) => m.status === "success" && !fifeUrlByMediaId.has(m.mediaId)
          );
          for (const m of remainingMissingUrls) {
            signal?.throwIfAborted();
            const remainingMs = deadline - Date.now();
            if (remainingMs <= 0) {
              break;
            }
            try {
              const fetched = await this.fetchMediaDetailsByRpc(
                m.mediaId,
                signal,
                expectedProjectId,
                remainingMs,
                params.mediaType
              );
              if (fetched) {
                recordRpcInputMediaIds(m.mediaId, fetched.inputMediaIds);
                if (fetched.fifeUrl) {
                  fifeUrlByMediaId.set(m.mediaId, fetched.fifeUrl);
                  verifiedRpcUrlByMediaId.set(m.mediaId, fetched.fifeUrl);
                }
              }
            } catch (lookupErr) {
              signal?.throwIfAborted();
              if (lookupErr instanceof Error && lookupErr.name === "AbortError" && signal?.aborted) {
                throw lookupErr;
              }
              lookupWarnings.push(
                `Media ${m.mediaId} URL lookup rejected: ${lookupErr instanceof Error ? lookupErr.message : String(lookupErr)}`
              );
            }
          }
        }
        signal?.throwIfAborted();
        completedTurn = true;
        break;
      }

      const sleepBudgetMs = deadline - Date.now();
      if (sleepBudgetMs <= 0) {
        break;
      }
      await sleepWithSignal(Math.min(this.pollIntervalMs, sleepBudgetMs), signal);
    }

    // Flush any decoders that did not see an explicit stream_end (e.g. idle keep-alive socket).
    // When exiting early due to an external terminal error (e.g. observer loss after reload),
    // do not let an interrupted partial frame overwrite that terminal error with FLOW_STREAM_CHANGED (F31).
    const forcedInterruption = terminalObserveError !== null;
    for (const decoder of decoders.values()) {
      try {
        const flushed = decoder.finish();
        if (forcedInterruption && (flushed.unconsumedTrailingBytes ?? 0) > 0 && flushed.events.length === 0) {
          continue;
        }
        consumeParsedChunk(flushed);
      } catch (err) {
        if (err instanceof FlowAgentError) {
          recordTerminalError(err);
        } else if (!droppedRecordsDetected && !terminalObserveError) {
          throw err;
        }
      }
    }
    decoders.clear();

    const reduced = reduceMucEvents(allMucEvents);
    const correlated = correlateBatchResponses({
      mediaType: params.mediaType,
      items: params.items,
      itemMarkers: params.composed.itemMarkers,
      uploadedRefs: params.uploadedRefs,
      mucByMediaId: reduced,
      fifeUrlByMediaId,
      verifiedRpcUrlByMediaId,
      rpcInputMediaIdsByMediaId
    });

    // Drift & integrity detection: always report observer buffer eviction,
    // malformed frames, or truncated trailing bytes (F3/F21). Additive unknown
    // Puc event tags (>= 9) are normal in live Flow turns (L7) and only escalate
    // to FLOW_STREAM_CHANGED when no recognized events arrived or requested
    // items remain unaccounted.
    const finalMatchedTerminalCount = correlated.items.filter(
      (it) => it.status === "succeeded" || it.status === "failed"
    ).length;
    const hasHardIntegrityError =
      droppedRecordsDetected ||
      totalUnrecognizedFrames > 0 ||
      unconsumedTrailingStreams > 0;
    const hasUnknownEventDrift =
      totalUnknownEvents > 0 &&
      (totalRecognizedEvents === 0 || finalMatchedTerminalCount < params.items.length);
    if (hasHardIntegrityError || hasUnknownEventDrift) {
      throw new FlowAgentError(
        "FLOW_STREAM_CHANGED",
        "observe",
        droppedRecordsDetected
          ? `Flow Agent observer evicted stream records through seq ${droppedThroughSeqObserved} before they were read`
          : `Flow Agent stream integrity/schema failure (frames=${totalStreamFrames}, recognized=${totalRecognizedEvents}, unrecognizedFrames=${totalUnrecognizedFrames}, unknownEvents=${totalUnknownEvents}, truncatedStreams=${unconsumedTrailingStreams})`,
        {
          flowBuildLabel: this.lastBuildLabel,
          observed: {
            droppedRecordsDetected,
            droppedThroughSeq: droppedThroughSeqObserved,
            totalStreamFrames,
            totalRecognizedEvents,
            totalUnrecognizedFrames,
            totalUnknownEvents,
            unconsumedTrailingStreams
          },
          rawSample: rawStreamSample,
          submitted: true,
          partialItems: correlated.items,
          unexpectedMediaIds: correlated.unexpectedMediaIds
        }
      );
    }

    const streamWarnings: string[] = [];
    if (totalUnknownEvents > 0) {
      streamWarnings.push(
        `Observed ${totalUnknownEvents} additive unknown Flow stream Puc event tag(s) alongside ${finalMatchedTerminalCount}/${params.items.length} correlated terminal item(s)`
      );
    }

    // Centralized terminal observation error finalization (F28): preserve original
    // typed error while attaching correlated partialItems & unexpectedMediaIds.
    if (terminalObserveError) {
      const te: FlowAgentError = terminalObserveError;
      throw new FlowAgentError(te.code, te.phase, te.message, {
        ...te.diagnostics,
        flowBuildLabel: te.diagnostics.flowBuildLabel ?? this.lastBuildLabel,
        submitted: true,
        partialItems: correlated.items,
        unexpectedMediaIds: correlated.unexpectedMediaIds
      });
    }

    signal?.throwIfAborted();
    const stillPending = [...reduced.values()].filter(isUnresolvedPendingOrScheduled);
    if (stillPending.length > 0 || !completedTurn) {
      throw new FlowAgentError(
        "POSTCONDITION_FAILED",
        "observe",
        stillPending.length > 0
          ? `Timed out after ${Math.round(timeoutMs / 1000)}s with ${stillPending.length} Flow generation(s) still pending`
          : `Timed out after ${Math.round(timeoutMs / 1000)}s waiting for Google Flow Agent turn completion`,
        {
          flowBuildLabel: this.lastBuildLabel,
          observed:
            stillPending.length > 0
              ? stillPending.map((m) => ({ mediaId: m.mediaId, status: m.status }))
              : { completedTurn, matchedItems: correlated.items.filter((i) => i.status !== "missing").length },
          submitted: true,
          partialItems: correlated.items,
          unexpectedMediaIds: correlated.unexpectedMediaIds
        }
      );
    }

    signal?.throwIfAborted();
    return {
      items: correlated.items,
      unexpectedMediaIds: correlated.unexpectedMediaIds,
      warnings: [...correlated.warnings, ...lookupWarnings, ...streamWarnings]
    };
  }

  /**
   * Submit the composed batch prompt via trusted click, observe the BrowserChannel
   * stream + `as29s` media responses + gallery DOM until completion, and return
   * correlated results.
   */
  async submitAndObserve(params: {
    readonly mediaType: FlowMediaType;
    readonly items: readonly FlowBatchItemRequest[];
    readonly uploadedRefs: readonly UploadedFlowReference[];
    readonly composed: ComposedBatchPrompt;
    readonly projectId?: string | null;
    readonly timeoutMs?: number;
    readonly onSubmitted?: () => void;
  }, signal?: AbortSignal): Promise<{
    readonly items: readonly CorrelatedBatchItem[];
    readonly unexpectedMediaIds: readonly string[];
    readonly warnings: readonly string[];
  }> {
    const installedHere = !this.ownsObserver;
    await this.installObserver(signal);
    try {
      const submitted = await this.submitComposedPrompt(signal, {
        onSubmitted: params.onSubmitted,
        expectedProjectId: params.projectId ?? null,
        expectedOwnedFingerprint: params.composed.ownershipFingerprint
      });
      const verifiedProjectId = params.projectId ?? submitted.projectId;
      return await this.observeSubmittedStream(
        { ...params, projectId: verifiedProjectId, startCursor: submitted.startCursor },
        signal
      );
    } finally {
      if (installedHere) {
        await this.releaseObserver();
      }
    }
  }

  /**
   * Fetch a single media item's FIFE URL directly via Flow's `as29s` batchexecute RPC
   * inside the signed-in tab. Strictly verifies the returned `mediaId` AND verified
   * `expectedProjectId` (derived from argument or probed project) so another project's
   * or generation's URL can never be attached (F17).
   */
  async fetchMediaUrlByRpc(
    mediaId: string,
    signal?: AbortSignal,
    expectedProjectId?: string | null,
    timeoutMs?: number,
    mediaType?: FlowMediaType
  ): Promise<string | null> {
    const details = await this.fetchMediaDetailsByRpc(mediaId, signal, expectedProjectId, timeoutMs, mediaType);
    return details?.fifeUrl ?? null;
  }

  private async fetchMediaDetailsByRpc(
    mediaId: string,
    signal?: AbortSignal,
    expectedProjectId?: string | null,
    timeoutMs?: number,
    mediaType?: FlowMediaType
  ): Promise<{ readonly fifeUrl: string | null; readonly inputMediaIds: readonly string[] } | null> {
    const resolvedProjectId = expectedProjectId ?? this.lastProjectId ?? null;
    if (!resolvedProjectId || !UUID_RE.test(resolvedProjectId)) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "observe",
        "Expected Flow projectId is required for media RPC lookup (probe the project first or pass expectedProjectId)",
        { flowBuildLabel: this.lastBuildLabel, expected: "UUID projectId", observed: { resolvedProjectId } }
      );
    }
    signal?.throwIfAborted();
    if (timeoutMs !== undefined && timeoutMs <= 0) {
      return null;
    }

    const boundedMs = timeoutMs !== undefined ? Math.max(1, Math.floor(timeoutMs)) : undefined;
    const deadlineController = boundedMs !== undefined ? new AbortController() : null;
    let deadlineTimer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let onCallerAbort: (() => void) | undefined;
    let onRaceAbort: (() => void) | undefined;
    if (deadlineController && signal) {
      onCallerAbort = () => deadlineController.abort(signal.reason ?? new Error("Aborted"));
      signal.addEventListener("abort", onCallerAbort, { once: true });
    }

    let rawBody: string | null;
    try {
      const evalSignal = deadlineController ? deadlineController.signal : signal;
      const evalPromise = this.evalTab<string | null>(
        `/*nt:flow-agent:fetch-as29s*/ (async () => {
          const w = window.WIZ_global_data || {};
          const bl = (window.__ntFlowAgentObserver && window.__ntFlowAgentObserver.buildLabel) || w.cfb2h || "";
          const fsid = w.FdrFJe || "";
          const at = w.SNlM0e || "";
          if (!at) return null;
          const params = new URLSearchParams({
            rpcids: ${JSON.stringify(FLOW_AGENT_CONTRACT.mediaRpcId)},
            "source-path": location.pathname,
            bl,
            "f.sid": String(fsid),
            hl: "en",
            _reqid: String(Math.floor(100000 + Math.random() * 899999)),
            rt: "c"
          });
          const fReq = JSON.stringify([[[${JSON.stringify(FLOW_AGENT_CONTRACT.mediaRpcId)}, JSON.stringify([${JSON.stringify(mediaId)}]), null, "generic"]]]);
          const body = new URLSearchParams({ "f.req": fReq, at }).toString();
          const fetchTimeoutMs = ${JSON.stringify(boundedMs ?? null)};
          const fetchCtrl = fetchTimeoutMs !== null && typeof AbortController === "function" ? new AbortController() : null;
          const fetchTimer = fetchCtrl ? setTimeout(() => fetchCtrl.abort(), fetchTimeoutMs) : null;
          try {
            const resp = await fetch("/_/AiSandboxAngularFrontend/data/batchexecute?" + params.toString(), {
              method: "POST",
              credentials: "include",
              headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "x-same-domain": "1" },
              body,
              ...(fetchCtrl ? { signal: fetchCtrl.signal } : {})
            });
            if (!resp.ok) return null;
            return await resp.text();
          } catch {
            return null;
          } finally {
            if (fetchTimer !== null) clearTimeout(fetchTimer);
          }
        })()`,
        evalSignal,
        boundedMs
      );
      const raceParticipants: Promise<string | null>[] = [evalPromise];
      if (signal) {
        raceParticipants.push(
          new Promise<never>((_, reject) => {
            onRaceAbort = () => {
              const reason = signal.reason;
              if (reason instanceof Error) {
                reject(reason);
                return;
              }
              const abortErr = new Error(typeof reason === "string" && reason ? reason : "Aborted");
              abortErr.name = "AbortError";
              reject(abortErr);
            };
            signal.addEventListener("abort", onRaceAbort, { once: true });
          })
        );
      }
      if (boundedMs !== undefined && deadlineController) {
        raceParticipants.push(
          new Promise<null>((resolve) => {
            deadlineTimer = setTimeout(() => {
              timedOut = true;
              deadlineController.abort(new Error("RPC deadline exceeded"));
              resolve(null);
            }, boundedMs);
            deadlineTimer.unref?.();
          })
        );
      }
      if (raceParticipants.length > 1) {
        evalPromise.catch(() => undefined);
        rawBody = await Promise.race(raceParticipants);
      } else {
        rawBody = await evalPromise;
      }
    } catch (err) {
      if (timedOut && !signal?.aborted) {
        return null;
      }
      throw err;
    } finally {
      if (deadlineTimer !== undefined) {
        clearTimeout(deadlineTimer);
      }
      if (onCallerAbort && signal) {
        signal.removeEventListener("abort", onCallerAbort);
      }
      if (onRaceAbort && signal) {
        signal.removeEventListener("abort", onRaceAbort);
      }
    }
    signal?.throwIfAborted();
    if (!rawBody) {
      return null;
    }
    const parsed = parseBatchExecuteMediaResponses(rawBody, this.lastBuildLabel)[0]!;
    if (parsed.mediaId !== mediaId) {
      throw new FlowAgentError(
        "FLOW_RPC_CHANGED",
        "observe",
        `Flow media RPC "${FLOW_AGENT_CONTRACT.mediaRpcId}" returned mismatched mediaId "${parsed.mediaId}" for requested "${mediaId}"`,
        {
          flowBuildLabel: this.lastBuildLabel,
          expected: { mediaId, projectId: resolvedProjectId },
          observed: { mediaId: parsed.mediaId, projectId: parsed.projectId },
          submitted: true
        }
      );
    }
    if (parsed.projectId !== resolvedProjectId) {
      throw new FlowAgentError(
        "FLOW_RPC_CHANGED",
        "observe",
        `Flow media RPC "${FLOW_AGENT_CONTRACT.mediaRpcId}" returned mismatched projectId "${parsed.projectId}" for requested media "${mediaId}"`,
        {
          flowBuildLabel: this.lastBuildLabel,
          expected: { mediaId, projectId: resolvedProjectId },
          observed: { mediaId: parsed.mediaId, projectId: parsed.projectId },
          submitted: true
        }
      );
    }
    return {
      fifeUrl: mediaType ? selectFlowMediaUrlForType(parsed.fifeUrls, mediaType) : parsed.fifeUrl,
      inputMediaIds: parsed.inputMediaIds
    };
  }

  /** Download a completed media item via the browser tab and validate its magic bytes. */
  async downloadMedia(
    mediaId: string,
    downloadUrl: string,
    mediaType: FlowMediaType,
    signal?: AbortSignal
  ): Promise<{ bytes: Uint8Array; mimeType: string }> {
    assertValidFlowMediaUrl(downloadUrl, "download", this.lastBuildLabel);
    const bytes = await this.tab.download(downloadUrl, this.downloadTimeoutMs, signal);
    const mimeType = validateDownloadedMediaBytes(bytes, mediaType, mediaId, this.lastBuildLabel);
    return { bytes, mimeType };
  }

  /**
   * Focus-sensitive preparation and submission phase of a Flow Agent batch.
   * Callers coordinating multiple tabs (such as `GoogleFlowProvider`) run this
   * inside the serialized submit lock, then release the lock before calling
   * `observeAndDownloadBatch`.
   */
  async prepareAndSubmitBatch(
    request: FlowBatchRequest,
    signal?: AbortSignal
  ): Promise<PreparedFlowBatch> {
    validateBatchRequest(request);
    const probeOptions: ProbeContractOptions = {
      requireCleanComposer: !request.allowResetComposer,
      allowOwnedComposer: Boolean(request.allowResetComposer),
      expectedProjectId: request.expectedProjectId ?? null
    };
    const probeWithTransientSettle = async (
      opts: ProbeContractOptions,
      maxAttempts: number,
      retryAnyDomMissing = false
    ): Promise<FlowContractSnapshot> => {
      const stepMs = Math.min(Math.max(this.pollIntervalMs, 10), 250);
      for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
        try {
          return await this.probeContract(opts, signal);
        } catch (err) {
          const missing =
            err instanceof FlowAgentError && err.code === "FLOW_DOM_CHANGED" && err.phase === "probe"
              ? err.diagnostics.missingSelectors
              : undefined;
          const isTransientSubmitFlicker =
            Array.isArray(missing) && missing.length === 1 && missing[0] === "submitOrStopButton";
          const canRetry =
            attempt + 1 < maxAttempts &&
            (isTransientSubmitFlicker ||
              (retryAnyDomMissing && err instanceof FlowAgentError && err.code === "FLOW_DOM_CHANGED" && err.phase === "probe"));
          if (!canRetry) {
            throw err;
          }
          await sleepWithSignal(stepMs, signal);
        }
      }
      return this.probeContract(opts, signal);
    };

    // Require a clean idle composer on the claimed project by default so active
    // user drafts, running turns, or cross-project tabs are never touched (F10, F40).
    // Tolerate brief Stop -> Start button swap right after a prior turn finishes (L11).
    let contract = await probeWithTransientSettle(probeOptions, 8, false);
    if (contract.isStreaming) {
      throw new FlowAgentError(
        "PRECONDITION_FAILED",
        "probe",
        "Google Flow Agent is already streaming a generation turn",
        { flowBuildLabel: contract.flowBuildLabel, observed: { isStreaming: true } }
      );
    }

    // L10 + L14: If an idle, clean tab is sitting on an existing chat thread
    // (/project/<id>/chat/<uuid>), navigate to /project/<id>/chat/new BEFORE
    // installObserver() so we get a fresh Agent chat with a new BrowserChannel XHR.
    if (!contract.isStreaming && !contract.composerDirty && isExistingAgentChatUrl(contract.href)) {
      const boundId = request.expectedProjectId ?? contract.projectId;
      await this.tab.navigate(`https://${FLOW_AGENT_HOST}/project/${boundId}/chat/new`, signal);
      contract = await probeWithTransientSettle(
        {
          ...probeOptions,
          expectedProjectId: boundId
        },
        40,
        true
      );
      if (contract.isStreaming) {
        throw new FlowAgentError(
          "PRECONDITION_FAILED",
          "probe",
          "Google Flow Agent is already streaming a generation turn",
          { flowBuildLabel: contract.flowBuildLabel, observed: { isStreaming: true } }
        );
      }
    }

    let settingsChange: FlowSettingsChangeRecord = {
      previousConfirm: null,
      changedConfirm: false,
      projectId: contract.projectId
    };
    let submitted = false;
    await this.installObserver(signal);
    try {
      if (request.allowResetComposer && contract.composerDirty) {
        await this.resetComposer(signal);
      }

      const configuredChange = await this.configureSettingsInternal(
        {
          mediaType: request.mediaType,
          confirmBeforeGenerating: request.settings?.confirmBeforeGenerating ?? "never",
          allowDisableConfirmation: request.settings?.allowDisableConfirmation,
          projectCreatedByNodeTool: request.settings?.projectCreatedByNodeTool,
          outputCount: request.settings?.outputCount ?? 1,
          allowMultipleOutputs: request.settings?.allowMultipleOutputs,
          modelLabel: request.settings?.modelLabel,
          aspectRatio: request.settings?.aspectRatio,
          resolution: request.settings?.resolution,
          thinkingLevel: request.settings?.thinkingLevel,
          mode: request.settings?.mode
        },
        signal,
        false,
        (record) => {
          settingsChange = {
            previousConfirm: record.previousConfirm ?? settingsChange.previousConfirm,
            changedConfirm: record.changedConfirm || settingsChange.changedConfirm,
            projectId: record.projectId ?? settingsChange.projectId
          };
        },
        contract.projectId
      );
      settingsChange = {
        previousConfirm: configuredChange.previousConfirm ?? settingsChange.previousConfirm,
        changedConfirm: configuredChange.changedConfirm || settingsChange.changedConfirm,
        projectId: configuredChange.projectId ?? settingsChange.projectId
      };

      const computeActiveItems = (): {
        indexMap: number[];
        items: FlowBatchItemRequest[];
        neededRefKeys: Set<string>;
      } => {
        const indexMap: number[] = [];
        const items: FlowBatchItemRequest[] = [];
        const neededRefKeys = new Set<string>();
        for (let idx = 0; idx < request.items.length; idx += 1) {
          const item = request.items[idx]!;
          if (item.signal?.aborted) {
            continue;
          }
          indexMap.push(idx);
          // Assign canonical default itemId from original request index BEFORE compaction (F30).
          items.push({
            ...item,
            id: item.id ?? `item-${idx + 1}`
          });
          for (const key of collectItemReferenceKeys(item)) {
            neededRefKeys.add(key);
          }
        }
        return { indexMap, items, neededRefKeys };
      };

      const initialActive = computeActiveItems();
      if (initialActive.items.length === 0) {
        const abortErr = new Error("All batch items were aborted before submission");
        abortErr.name = "AbortError";
        throw abortErr;
      }
      const initialReferences =
        initialActive.items.length < request.items.length
          ? (request.references ?? []).filter((ref) => initialActive.neededRefKeys.has(ref.key))
          : (request.references ?? []);

      // Re-check active membership before each remaining reference upload (F8).
      const uploadedReferences = await this.attachReferences(initialReferences, signal, {
        expectedProjectId: contract.projectId,
        shouldUploadRef: (ref) => {
          const current = computeActiveItems();
          if (current.items.length === 0) {
            return false;
          }
          if (current.items.length === request.items.length) {
            return true;
          }
          return current.neededRefKeys.has(ref.key);
        }
      });

      // Converge composition + submission right up to the click boundary (F8, F24):
      // whenever an item cancels during compose or async submit checks, verify our
      // composer ownership fingerprint, rebuild the prompt without the cancelled item,
      // and repeat until active membership is unchanged at the click boundary.
      const indexMapsEqual = (a: readonly number[], b: readonly number[]): boolean =>
        a.length === b.length && a.every((val, idx) => val === b[idx]);

      let composed: ComposedBatchPrompt | null = null;
      let composedIndexMap: number[] = [];
      let startCursor = 0;
      let flowBuildLabel: string | null = null;
      let submittedConfirmed = false;

      for (let attempt = 0; attempt <= request.items.length + 1; attempt += 1) {
        const currentActive = computeActiveItems();
        if (currentActive.items.length === 0) {
          const abortErr = new Error("All batch items were aborted before submission");
          abortErr.name = "AbortError";
          throw abortErr;
        }

        if (!composed || !indexMapsEqual(composedIndexMap, currentActive.indexMap)) {
          composed = await this.composeBatchPrompt(
            request.mediaType,
            currentActive.items,
            uploadedReferences,
            signal,
            composed?.ownershipFingerprint
              ? { expectedOwnedFingerprint: composed.ownershipFingerprint }
              : undefined
          );
          composedIndexMap = currentActive.indexMap;
        }

        const afterComposeActive = computeActiveItems();
        if (!indexMapsEqual(composedIndexMap, afterComposeActive.indexMap)) {
          continue;
        }

        const submitResult = await this.submitComposedPrompt(signal, {
          onSubmitted: () => {
            submitted = true;
            request.onSubmitted?.();
          },
          expectedProjectId: contract.projectId,
          expectedOwnedFingerprint: composed.ownershipFingerprint,
          shouldRecomposeBeforeClick: () => !indexMapsEqual(composedIndexMap, computeActiveItems().indexMap)
        });
        if (submitResult.needsRecompose) {
          continue;
        }

        startCursor = submitResult.startCursor;
        flowBuildLabel = submitResult.flowBuildLabel;
        submittedConfirmed = true;
        break;
      }

      if (!composed || !submittedConfirmed) {
        const abortErr = new Error("All batch items were aborted before submission");
        abortErr.name = "AbortError";
        throw abortErr;
      }

      // Perform bounded confirmation restoration attempts EXCLUSIVELY while still
      // under the caller's submit-focus lock (never unlocked in observeAndDownloadBatch.finally).
      // If restoration cannot be verified, flag `confirmRestorationPending` so the
      // provider quarantines ordinary submissions while this batch still observes (F18).
      let confirmRestorationPending = false;
      if (settingsChange.changedConfirm) {
        let restored = false;
        for (let attempt = 0; attempt < 2 && !restored; attempt += 1) {
          if (attempt > 0) {
            await sleepWithSignal(250);
          }
          restored = await this.restoreSettings(settingsChange, { expectedProjectId: contract.projectId });
        }
        if (restored) {
          settingsChange = { previousConfirm: settingsChange.previousConfirm, changedConfirm: false };
        } else {
          confirmRestorationPending = true;
          request.onConfirmRestorationPending?.(settingsChange.previousConfirm ?? "always");
        }
      }

      return {
        request,
        projectId: contract.projectId,
        flowBuildLabel: flowBuildLabel ?? this.lastBuildLabel,
        uploadedReferences,
        composed,
        startCursor,
        settingsChange,
        submitted,
        activeItemIndexMap: composedIndexMap,
        confirmRestorationPending
      };
    } catch (err) {
      if (settingsChange.changedConfirm) {
        let restored = false;
        for (let attempt = 0; attempt < 2 && !restored; attempt += 1) {
          if (attempt > 0) {
            await sleepWithSignal(250);
          }
          restored = await this.restoreSettings(settingsChange, { expectedProjectId: contract.projectId });
        }
        if (!restored) {
          request.onConfirmRestorationPending?.(settingsChange.previousConfirm ?? "always");
        }
      }
      await this.releaseObserver();
      throw err;
    }
  }

  /**
   * Observe a previously submitted batch, download each succeeded item
   * independently (preserving all other succeeded items if one download fails
   * or a later download hits a blocker), and release the passive observer.
   * Temporary confirmation restoration is never performed here unlocked (F18).
   */
  async observeAndDownloadBatch(
    prepared: PreparedFlowBatch,
    signal?: AbortSignal
  ): Promise<FlowAgentBatchResult> {
    const { request } = prepared;
    const activeItemIndexMap =
      prepared.activeItemIndexMap ?? request.items.map((_, idx) => idx);
    const canonicalItemId = (origIdx: number): string =>
      request.items[origIdx]?.id ?? `item-${origIdx + 1}`;
    const activeItems = activeItemIndexMap.map((origIdx) => {
      const reqItem = request.items[origIdx]!;
      return {
        ...reqItem,
        id: canonicalItemId(origIdx)
      };
    });

    const expandToOriginalItems = (
      activeResolved: readonly CorrelatedBatchItem[]
    ): CorrelatedBatchItem[] => {
      if (activeItemIndexMap.length === request.items.length) {
        return activeResolved.map((it, i) => {
          const origIdx = activeItemIndexMap[i]!;
          return { ...it, itemIndex: origIdx, itemId: canonicalItemId(origIdx) };
        });
      }
      const byOrigIdx = new Map<number, CorrelatedBatchItem>();
      for (let i = 0; i < activeResolved.length; i += 1) {
        const origIdx = activeItemIndexMap[i]!;
        byOrigIdx.set(origIdx, {
          ...activeResolved[i]!,
          itemIndex: origIdx,
          itemId: canonicalItemId(origIdx)
        });
      }
      return request.items.map((reqItem, origIdx) => {
        const existing = byOrigIdx.get(origIdx);
        if (existing) {
          return existing;
        }
        return {
          itemIndex: origIdx,
          itemId: canonicalItemId(origIdx),
          requestedPrompt: reqItem.prompt,
          expectedReferenceMediaIds: [],
          status: "failed",
          matchConfidence: "unmatched",
          mediaId: null,
          workflowId: null,
          generatedPrompt: null,
          observedReferenceMediaIds: [],
          referenceMismatch: false,
          downloadUrl: null,
          errorMessage: "Aborted"
        };
      });
    };

    try {
      let observed: Awaited<ReturnType<FlowAgentClient["observeSubmittedStream"]>>;
      try {
        observed = await this.observeSubmittedStream(
          {
            startCursor: prepared.startCursor,
            projectId: prepared.projectId,
            mediaType: request.mediaType,
            items: activeItems,
            uploadedRefs: prepared.uploadedReferences,
            composed: prepared.composed,
            timeoutMs: request.timeoutMs
          },
          signal
        );
      } catch (obsErr) {
        // Expand compacted active-item partialItems back to the full original request
        // layout so cancelled items never absorb a sibling's generated mediaId (F23).
        if (
          obsErr instanceof FlowAgentError &&
          Array.isArray(obsErr.diagnostics.partialItems) &&
          obsErr.diagnostics.partialItems.length > 0
        ) {
          throw new FlowAgentError(obsErr.code, obsErr.phase, obsErr.message, {
            ...obsErr.diagnostics,
            partialItems: expandToOriginalItems(obsErr.diagnostics.partialItems)
          });
        }
        throw obsErr;
      }

      const finalActiveItems: CorrelatedBatchItem[] = [];
      const downloadWarnings = [...observed.warnings];

      for (let idx = 0; idx < observed.items.length; idx += 1) {
        const item = observed.items[idx]!;
        const origIdx = activeItemIndexMap[item.itemIndex] ?? item.itemIndex;
        const itemSignal = request.items[origIdx]?.signal;
        if (itemSignal?.aborted) {
          finalActiveItems.push({
            ...item,
            status: "failed",
            errorMessage: "Aborted"
          });
          continue;
        }
        if (request.download && item.status === "succeeded" && item.mediaId && item.downloadUrl) {
          let downloaded: { bytes: Uint8Array; mimeType: string } | null = null;
          let lastDownloadErr: unknown = null;
          let itemAborted = false;

          const throwPreservedDownloadFailure = (
            code: FlowAgentErrorCode,
            message: string,
            extraDiagnostics?: Partial<FlowAgentError["diagnostics"]>
          ): never => {
            const preserved: CorrelatedBatchItem[] = [
              ...finalActiveItems,
              {
                ...item,
                status: "failed",
                errorMessage: message
              },
              ...observed.items.slice(idx + 1).map((rem) => ({
                ...rem,
                status: "failed" as const,
                errorMessage: `Skipped download after terminal error: ${message}`
              }))
            ];
            throw new FlowAgentError(code, "download", message, {
              ...extraDiagnostics,
              flowBuildLabel: this.lastBuildLabel,
              submitted: true,
              partialItems: expandToOriginalItems(preserved),
              unexpectedMediaIds: observed.unexpectedMediaIds
            });
          };

          // Link shared batch signal and per-item signal so cancelling one item
          // aborts its in-flight download and retry delay without aborting siblings (F8).
          const linkController = itemSignal ? new AbortController() : null;
          const onBatchAbort = (): void => linkController?.abort(signal?.reason ?? new Error("Aborted"));
          const onItemAbort = (): void => linkController?.abort(itemSignal?.reason ?? new Error("Aborted"));
          if (linkController) {
            if (signal?.aborted) linkController.abort(signal.reason ?? new Error("Aborted"));
            else signal?.addEventListener("abort", onBatchAbort, { once: true });
            if (itemSignal?.aborted) linkController.abort(itemSignal.reason ?? new Error("Aborted"));
            else itemSignal?.addEventListener("abort", onItemAbort, { once: true });
          }
          const downloadSignal = linkController ? linkController.signal : signal;

          try {
            for (let attempt = 0; attempt < 2; attempt += 1) {
              if (itemSignal?.aborted) {
                itemAborted = true;
                break;
              }
              signal?.throwIfAborted();
              try {
                downloaded = await this.downloadMedia(
                  item.mediaId,
                  item.downloadUrl,
                  request.mediaType,
                  downloadSignal
                );
                break;
              } catch (err) {
                if (itemSignal?.aborted) {
                  itemAborted = true;
                  break;
                }
                if (signal?.aborted) {
                  throw err;
                }
                if (
                  err instanceof FlowAgentError &&
                  (err.code === "FLOW_CHALLENGE_DETECTED" || err.code === "FLOW_NOT_SIGNED_IN")
                ) {
                  // Stop further downloads on challenge/auth blocker while preserving
                  // all previously succeeded items and remaining media IDs (F2).
                  throwPreservedDownloadFailure(err.code, err.message, err.diagnostics);
                }
                if (err instanceof Error && err.name === "AbortError") {
                  // Transport-level abort with neither shared nor item signal aborted:
                  // preserve completed downloads and remaining media IDs through the
                  // common terminal error path instead of discarding paid work (F2).
                  throwPreservedDownloadFailure(
                    "POSTCONDITION_FAILED",
                    err.message || `Download transport aborted for generated media ${item.mediaId}`
                  );
                }
                lastDownloadErr = err;
                if (attempt === 0) {
                  try {
                    await sleepWithSignal(400, downloadSignal);
                  } catch (sleepErr) {
                    if (itemSignal?.aborted) {
                      itemAborted = true;
                      break;
                    }
                    if (signal?.aborted) {
                      throw sleepErr;
                    }
                    throwPreservedDownloadFailure(
                      "POSTCONDITION_FAILED",
                      sleepErr instanceof Error ? sleepErr.message : String(sleepErr)
                    );
                  }
                }
              }
            }
          } finally {
            if (linkController) {
              signal?.removeEventListener("abort", onBatchAbort);
              itemSignal?.removeEventListener("abort", onItemAbort);
            }
          }

          if (itemAborted) {
            finalActiveItems.push({
              ...item,
              status: "failed",
              errorMessage: "Aborted"
            });
          } else if (downloaded) {
            finalActiveItems.push({ ...item, bytes: downloaded.bytes, mimeType: downloaded.mimeType });
          } else {
            const errMsg = lastDownloadErr instanceof Error ? lastDownloadErr.message : String(lastDownloadErr);
            downloadWarnings.push(`Item ${origIdx + 1} (${item.mediaId}) download failed after generation: ${errMsg}`);
            // Preserve mediaId and downloadUrl for reconciliation; never discard sibling items (F2).
            finalActiveItems.push({
              ...item,
              status: "failed",
              errorMessage: `Download failed for generated media ${item.mediaId}: ${errMsg}`
            });
          }
        } else {
          finalActiveItems.push(item);
        }
      }

      const finalItems = expandToOriginalItems(finalActiveItems);

      if (request.strict) {
        const failures = finalItems.filter((item) => item.status !== "succeeded");
        const mismatches = finalItems.filter((item) => item.referenceMismatch);
        const missingUrls = finalItems.filter((item) => item.status === "succeeded" && !item.downloadUrl);
        if (failures.length > 0 || mismatches.length > 0 || missingUrls.length > 0 || observed.unexpectedMediaIds.length > 0) {
          throw new FlowAgentError(
            "POSTCONDITION_FAILED",
            "correlate",
            `Flow batch strict postcondition failed: failed/missing=${failures.length}, refMismatch=${mismatches.length}, missingUrl=${missingUrls.length}, unexpectedExtra=${observed.unexpectedMediaIds.length}`,
            {
              flowBuildLabel: this.lastBuildLabel,
              submitted: true,
              partialItems: finalItems,
              unexpectedMediaIds: observed.unexpectedMediaIds,
              observed: {
                failures: failures.map((f) => ({ itemId: f.itemId, status: f.status, mediaId: f.mediaId, error: f.errorMessage })),
                mismatches: mismatches.map((m) => ({
                  itemId: m.itemId,
                  expected: m.expectedReferenceMediaIds,
                  observed: m.observedReferenceMediaIds
                })),
                unexpectedMediaIds: observed.unexpectedMediaIds
              }
            }
          );
        }
      }

      return {
        batchTag: prepared.composed.batchTag,
        projectId: prepared.projectId,
        flowBuildLabel: this.lastBuildLabel ?? prepared.flowBuildLabel,
        uploadedReferences: prepared.uploadedReferences,
        items: finalItems,
        unexpectedMediaIds: observed.unexpectedMediaIds,
        warnings: downloadWarnings
      };
    } finally {
      // Never run unlocked settings clicks here (F18): confirmation restoration
      // runs exclusively under the submit-focus lock inside prepareAndSubmitBatch.
      await this.releaseObserver();
    }
  }

  /**
   * Full end-to-end shielded batch workflow with strict precondition and
   * postcondition checks at every phase.
   */
  async runBatch(request: FlowBatchRequest, signal?: AbortSignal): Promise<FlowAgentBatchResult> {
    const prepared = await this.prepareAndSubmitBatch(request, signal);
    return this.observeAndDownloadBatch(prepared, signal);
  }
}
