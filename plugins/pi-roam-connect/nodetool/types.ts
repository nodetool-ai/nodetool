// Portable types for the NodeTool HTTP, tRPC, storage, and MsgPack WebSocket client.
// This package has zero Pi imports so it can run from any Node or browser host.

export type NodeToolWsAuthMode = "header" | "query";

export interface NodeToolWebSocketLike {
	binaryType: string;
	readonly readyState: number;
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onerror: ((event: unknown) => void) | null;
	onclose: ((event: { code?: number; reason?: string }) => void) | null;
	send(data: Uint8Array | ArrayBuffer | string): void;
	close(code?: number, reason?: string): void;
}

export type NodeToolWebSocketFactory = (
	url: string,
	options?: { headers?: Record<string, string> },
) => NodeToolWebSocketLike;

export interface NodeToolClientOptions {
	/** Base URL of the NodeTool server, e.g. "http://127.0.0.1:7777". */
	baseUrl: string;
	/** Optional bearer token (for example an ntk_ access token or OAuth bearer). */
	token?: string | null;
	/** Optional custom fetch implementation (defaults to globalThis.fetch). */
	fetch?: typeof globalThis.fetch;
	/** Optional custom WebSocket factory (defaults to globalThis.WebSocket). */
	createWebSocket?: NodeToolWebSocketFactory;
	/**
	 * How to send the bearer token on /ws upgrades.
	 * "header" sends Authorization: Bearer <token> (default, supported by Node 26 WebSocket).
	 * "query" appends ?api_key=<token> for browser WebSockets that cannot set headers.
	 */
	wsAuthMode?: NodeToolWsAuthMode;
	/** Default request timeout in milliseconds when a caller does not specify one. */
	timeoutMs?: number;
}

export interface NodeToolErrorOptions {
	code: string;
	status?: number;
	apiCode?: string;
	retryable?: boolean;
	requestId?: string;
	cause?: unknown;
}

export class NodeToolError extends Error {
	readonly code: string;
	readonly status: number | undefined;
	readonly apiCode: string | undefined;
	readonly retryable: boolean;
	readonly requestId: string | undefined;

	constructor(message: string, options: NodeToolErrorOptions) {
		super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
		this.name = "NodeToolError";
		this.code = options.code;
		this.status = options.status;
		this.apiCode = options.apiCode;
		this.retryable = options.retryable ?? false;
		this.requestId = options.requestId;
	}
}

export interface NodeToolHealthResponse {
	status: string;
	version?: string;
	[key: string]: unknown;
}

export interface NodeToolCompatibilityResult {
	ok: boolean;
	reachable: boolean;
	authenticated: boolean;
	version: string | null;
	minVersion: string;
	versionTooOld: boolean;
	missingCapabilities: string[];
	message: string;
}

// ── Projects ────────────────────────────────────────────────────────────────

export interface NodeToolProjectFolder {
	workspace_id: string;
	path: string | null;
	origin: "created" | "adopted";
	is_accessible: boolean;
	on_delete: "trash" | "remove" | "keep";
	moving?: { done: number; total: number } | null;
}

export interface NodeToolProject {
	id: string;
	name: string;
	kind: string;
	isPersonal?: boolean;
	archivedAt: string | null;
	threadId: string | null;
	folder: NodeToolProjectFolder | null;
	createdAt: string;
	updatedAt: string;
}

export interface CreateNodeToolProjectInput {
	/** Optional client-chosen id for idempotent creation (must not be "default" or blank). */
	id?: string;
	name: string;
	kind?: string;
	location?: string;
}

// ── Assets & Storage ────────────────────────────────────────────────────────

export type NodeToolVideoProxyStatus = "none" | "queued" | "running" | "ready" | "failed";
export type NodeToolThumbnailStatus = "none" | "queued" | "running" | "ready" | "failed";

export interface NodeToolAsset {
	id: string;
	user_id: string;
	workflow_id: string | null;
	parent_id: string | null;
	name: string;
	content_type: string;
	size: number | null;
	metadata: Record<string, unknown> | null;
	sketch_document_id: string | null;
	created_at: string;
	updated_at?: string;
	get_url: string | null;
	thumb_url: string | null;
	duration: number | null;
	node_id: string | null;
	job_id: string | null;
	timeline_id?: string | null;
	project_id?: string;
	favorite?: boolean;
	offline?: boolean;
	linked?: boolean;
	workspace_path?: string;
	proxy_status?: NodeToolVideoProxyStatus;
	proxy_url?: string | null;
	local_path?: string | null;
	/** Strong storage ETag populated by getAsset via HEAD /api/storage/... when available. */
	etag?: string | null;
	/** Natural pixel width extracted from asset metadata when present. */
	width?: number | null;
	/** Natural pixel height extracted from asset metadata when present. */
	height?: number | null;
}

export interface GetNodeToolAssetOptions {
	projectId?: string;
	/** Set false to skip the best-effort HEAD /api/storage/... ETag probe (default true). */
	includeEtag?: boolean;
}

export interface ListNodeToolAssetsInput {
	parent_id?: string;
	project_id?: string;
	content_type?: string;
	workflow_id?: string;
	node_id?: string;
	job_id?: string;
	timeline_id?: string;
	favorite?: boolean;
	cursor?: string;
	page_size?: number;
}

export interface ListNodeToolAssetsResult {
	assets: NodeToolAsset[];
	next: string | null;
}

export interface UploadNodeToolAssetInput {
	/** File bytes or Blob to upload to POST /api/assets. */
	data: Uint8Array | ArrayBuffer | Blob;
	name: string;
	contentType: string;
	parentId?: string;
	projectId?: string;
	directory?: string;
	metadata?: Record<string, unknown>;
}

export interface UpdateNodeToolAssetInput {
	id: string;
	name?: string;
	content_type?: string;
	parent_id?: string;
	metadata?: Record<string, unknown>;
	expected_metadata?: Record<string, unknown> | null;
	expected_updated_at?: string;
	favorite?: boolean;
	tags?: string[];
	size?: number;
	data?: string | null;
	data_encoding?: "base64" | "utf-8" | null;
}

export interface DeleteNodeToolAssetResult {
	deleted_asset_ids: string[];
}

export interface EnsureNodeToolThumbnailResult {
	status: NodeToolThumbnailStatus;
	thumb_url: string | null;
}

export interface NodeToolStorageFetchOptions {
	range?: string;
	ifNoneMatch?: string;
	ifRange?: string;
	ifMatch?: string;
	signal?: AbortSignal;
}

export interface NodeToolStorageResponse {
	readonly status: number;
	readonly ok: boolean;
	readonly etag: string | null;
	readonly contentType: string | null;
	readonly contentLength: number | null;
	readonly contentRange: string | null;
	readonly acceptRanges: string | null;
	readonly cacheControl: string | null;
	readonly headers: Headers;
	readonly body: ReadableStream<Uint8Array> | null;
	arrayBuffer(): Promise<ArrayBuffer>;
	bytes(): Promise<Uint8Array>;
}

// ── Models ──────────────────────────────────────────────────────────────────

export type NodeToolModelSearchKind =
	| "text_generation"
	| "embedding"
	| "text_to_image"
	| "image_to_image"
	| "text_to_speech"
	| "text_to_music"
	| "audio_to_audio"
	| "speech_to_text"
	| "text_to_video"
	| "image_to_video"
	| "video_to_video"
	| "reference_to_video";

export type NodeToolModelMode = GenerateMediaMode | NodeToolModelSearchKind;

export interface EstimateNodeToolCostInput {
	provider: string;
	model: string;
	kind?: string;
	count?: number;
	quantity?: number;
	durationSec?: number;
	resolution?: string;
	width?: number;
	height?: number;
	withAudio?: boolean;
	tier?: string;
	referenceImages?: number;
	referenceVideoSeconds?: number;
	megapixels?: number;
	characters?: number;
}

export interface EstimateNodeToolCostResult {
	estimatedUsd: number | null;
	unitPriceUsd: number | null;
	billingUnit: string | null;
	currency: string;
	priceSource: string | null;
	breakdown: string | null;
	assumptions: string[];
	warnings: string[];
	declinedReason: string | null;
}

export interface NodeToolModelPrice {
	provider: string;
	model: string;
	unitPriceUsd: number;
	billingUnit: string | null;
	currency: string;
	priceSource: string | null;
}

export interface ListNodeToolModelPricesResult {
	prices: NodeToolModelPrice[];
}

export interface NodeToolModel {
	id: string;
	name: string;
	type?: string | null;
	provider?: string | null;
	description?: string | null;
	supported_tasks?: string[] | null;
	capabilities?: string[] | null;
	durations?: number[] | null;
	resolutions?: string[] | null;
	aspect_ratios?: string[] | null;
	voices?: string[] | null;
	languages?: string[] | null;
	inpaint_modes?: Array<"replace" | "layer" | "extract"> | null;
	unitPriceUsd?: number | null;
	billingUnit?: string | null;
	currency?: string | null;
	priceSource?: string | null;
	[key: string]: unknown;
}

export interface NodeToolProviderInfo {
	provider: string;
	capabilities: string[];
	access?: "in_process" | "local_service" | "remote_api";
	display_name?: string;
}

export interface NodeToolMediaOptionsInput {
	provider: string;
	model: string;
	task: "image" | "video";
}

export interface NodeToolMediaOptions {
	aspectRatios: string[];
	resolutions: string[];
	durations?: number[] | null;
}

// ── Generations (tRPC + WS) ─────────────────────────────────────────────────

export type GenerateMediaMode =
	| "image"
	| "image_edit"
	| "inpaint"
	| "upscale"
	| "outpaint"
	| "video"
	| "audio_to_video"
	| "video_edit"
	| "video_extend"
	| "audio"
	| "music";

export interface GenerateMediaImageReference {
	type?: "image";
	asset_id?: string | null;
	uri?: string;
}

export interface GenerateMediaVideoReference {
	type?: "video";
	asset_id?: string | null;
	uri?: string;
}

/** High-level reference asset passed by a caller (mapped to NodeTool's mode-specific wire fields). */
export interface NodeToolReferenceAsset {
	assetId: string;
	contentType?: string;
	role?: "reference" | "source";
}

export interface GenerateMediaInput {
	mode: GenerateMediaMode;
	provider: string;
	model: string;
	prompt?: string;
	negative_prompt?: string;
	/** High-level camelCase alias for project_id. */
	projectId?: string;
	project_id?: string;
	thread_id?: string;
	/** Optional persisted request_id (sent on the outer WS RPC envelope, never duplicated inside data). */
	requestId?: string;
	/** Optional camelCase or snake_case model parameters bag (aspectRatio, resolution, durationSec, count, etc.). */
	params?: Record<string, unknown>;
	/** High-level ordered reference asset IDs (mapped to reference_images / source_asset_id / reference_to_video). */
	referenceAssetIds?: readonly string[];
	/** High-level typed reference assets with optional contentType and role ("source" | "reference"). */
	referenceAssets?: readonly NodeToolReferenceAsset[];
	/** High-level camelCase alias for source_asset_id. */
	sourceAssetId?: string;
	/** High-level camelCase alias for audio_asset_id. */
	audioAssetId?: string;
	/** High-level camelCase alias for mask_asset_id. */
	maskAssetId?: string;
	capability?: "reference_to_video";
	width?: number;
	height?: number;
	aspect_ratio?: string;
	resolution?: string;
	duration?: number;
	variations?: number;
	seed?: number;
	strength?: number;
	scale?: number;
	num_inference_steps?: number;
	source_asset_id?: string;
	audio_asset_id?: string;
	mask_asset_id?: string;
	reference_asset_ids?: string[];
	reference_images?: GenerateMediaImageReference[];
	reference_videos?: GenerateMediaVideoReference[];
	use_reference_video_audio?: boolean;
	voice?: string;
	speed?: number;
	language?: string;
	instructions?: string;
	audio_format?: string;
	[key: string]: unknown;
}

export interface GenerateMediaResult {
	asset_ids: string[];
	existing_generation_id?: string;
	[key: string]: unknown;
}

export interface LookupGenerationItem {
	request_id: string;
	generation_id: string;
	status: string;
	asset_ids: string[];
	error: string | null;
	submission_status?: string | null;
	provider_status?: string | null;
	output_status?: string | null;
	attachment_status?: string | null;
	submission_error?: string | null;
	provider_error?: string | null;
	output_error?: string | null;
	attachment_error?: string | null;
	[key: string]: unknown;
}

export interface LookupGenerationsResult {
	generations: LookupGenerationItem[];
}

export interface CancelGenerationItem {
	request_id: string | null;
	generation_id: string;
	status: string;
}

export interface CancelGenerationsResult {
	aborted: string[];
	generations: CancelGenerationItem[];
}

export interface NodeToolGenerationRecord {
	generation_id: string;
	project_id: string | null;
	thread_id: string | null;
	request_id: string | null;
	workflow_id: string | null;
	job_id: string | null;
	status: string;
	provider: string;
	model: string;
	capability: string | null;
	prompt: string | null;
	asset_ids: string[];
	cost: number | null;
	currency: string | null;
	billing_unit: string | null;
	quantity: number | null;
	unit_price: number | null;
	price_source: string | null;
	started_at: string | null;
	completed_at: string | null;
	generation_error: string | null;
	submission_error: string | null;
	provider_error: string | null;
	output_error: string | null;
	attachment_error: string | null;
	submission_status: string | null;
	provider_status: string | null;
	output_status: string | null;
	attachment_status: string | null;
	cancellation_requested: boolean;
	can_cancel: boolean;
}

export interface ListNodeToolGenerationsInput {
	project_id?: string;
	thread_id?: string;
	limit?: number;
	start_key?: string;
}

export interface ListNodeToolGenerationsResult {
	generations: NodeToolGenerationRecord[];
	next: string | null;
}

export interface CancelGenerationRecordResult {
	id: string;
	outcome: "aborted" | "closed" | "cancellation_requested" | "not_running";
}

// ── WS RPC Wire Frames ──────────────────────────────────────────────────────

export interface NodeToolWsRpcRequest {
	command: string;
	request_id: string;
	data: Record<string, unknown>;
}

export interface NodeToolWsRpcErrorPayload {
	code?: string;
	message: string;
	retryable?: boolean;
	apiCode?: string;
	trpcCode?: string;
}

export interface NodeToolWsRpcResponse<TResult = Record<string, unknown>> {
	type: "rpc_response";
	request_id: string;
	command: string;
	result?: TResult;
	error?: NodeToolWsRpcErrorPayload;
}

export interface NodeToolWsRequestOptions {
	/** Caller-chosen request_id persisted before send for A3 disconnect recovery. */
	requestId?: string;
	signal?: AbortSignal;
	timeoutMs?: number;
}

// ── SDK v1 Workflows, Preflight, Jobs & Timeline ────────────────────────────

export interface NodeToolWorkflowSummary {
	id: string;
	name: string;
	description?: string | null;
	updated_at?: string | null;
	etag?: string | null;
	[key: string]: unknown;
}

export interface ListNodeToolWorkflowsInput {
	limit?: number;
	cursor?: string;
}

export interface ListNodeToolWorkflowsResult {
	workflows: NodeToolWorkflowSummary[];
	next: string | null;
}

export interface NodeToolWorkflowPort {
	name: string;
	type: string;
	description?: string | null;
	required?: boolean;
	default?: unknown;
	[key: string]: unknown;
}

export interface NodeToolWorkflowInterface {
	workflow_id: string;
	name: string;
	description?: string | null;
	etag?: string | null;
	inputs: NodeToolWorkflowPort[];
	outputs: NodeToolWorkflowPort[];
	[key: string]: unknown;
}

export interface PreflightWorkflowInput {
	workflow_id: string;
	params?: Record<string, unknown>;
	[key: string]: unknown;
}

export interface PreflightWorkflowResult {
	ok: boolean;
	estimated_usd?: number | null;
	estimatedUsd?: number | null;
	currency?: string;
	warnings?: string[];
	errors?: string[];
	etag?: string | null;
	[key: string]: unknown;
}

export interface RunJobInput {
	job_id: string;
	workflow_id: string;
	project_id?: string;
	params?: Record<string, unknown>;
	workflow_etag?: string;
	[key: string]: unknown;
}

export interface RunJobResult {
	message?: string;
	job_id?: string;
	workflow_id?: string | null;
	error?: string;
	[key: string]: unknown;
}

export interface ReconnectJobInput {
	job_id: string;
	workflow_id?: string;
	last_seq?: number;
}

export interface ReconnectJobResult {
	message?: string;
	job_id?: string;
	workflow_id?: string | null;
	error?: string;
	[key: string]: unknown;
}

export interface CancelJobInput {
	job_id: string;
	workflow_id?: string;
}

export interface CancelJobResult {
	message?: string;
	job_id?: string;
	cancelled?: boolean;
	error?: string;
	[key: string]: unknown;
}

export interface NodeToolJobRecord {
	id: string;
	workflow_id?: string | null;
	status: string;
	cost?: number | null;
	error?: string | null;
	outputs?: Record<string, unknown> | null;
	asset_ids?: string[];
	started_at?: string | null;
	completed_at?: string | null;
	[key: string]: unknown;
}

export interface CreateNodeToolTimelineInput {
	name: string;
	project_id?: string;
	fps?: number;
	width?: number;
	height?: number;
	tracks?: unknown[];
	[key: string]: unknown;
}

export interface NodeToolTimelineSequence {
	id: string;
	name: string;
	[key: string]: unknown;
}
