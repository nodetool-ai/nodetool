// Portable MsgPack WebSocket RPC session for NodeTool /ws commands
// (generate_media, lookup_generations, cancel_generation).

import { normalizeBaseUrl } from "./http.ts";
import { decodeMsgPack, encodeMsgPack } from "./msgpack.ts";
import {
	type CancelGenerationsResult,
	type CancelJobInput,
	type CancelJobResult,
	type GenerateMediaImageReference,
	type GenerateMediaInput,
	type GenerateMediaResult,
	type GenerateMediaVideoReference,
	type LookupGenerationsResult,
	type NodeToolClientOptions,
	NodeToolError,
	type NodeToolReferenceAsset,
	type NodeToolWebSocketFactory,
	type NodeToolWebSocketLike,
	type NodeToolWsAuthMode,
	type NodeToolWsRequestOptions,
	type NodeToolWsRpcResponse,
	type ReconnectJobInput,
	type ReconnectJobResult,
	type RunJobInput,
	type RunJobResult,
} from "./types.ts";

const WS_OPEN = 1;

interface PendingRequest {
	readonly command: string;
	readonly resolve: (value: Record<string, unknown>) => void;
	readonly reject: (error: Error) => void;
	readonly cleanup: () => void;
}

export interface NodeToolWsSessionOptions extends NodeToolClientOptions {
	/** Optional callback for non-RPC server push messages received on /ws. */
	onEvent?: (message: Record<string, unknown>) => void;
	/** Optional callback fired when the underlying socket closes. */
	onClose?: (info: { code?: number; reason?: string }) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Build the NodeTool /ws URL from an HTTP(S) base URL and optional query auth mode. */
export function buildNodeToolWsUrl(
	baseUrl: string,
	token?: string | null,
	authMode: NodeToolWsAuthMode = "header",
): string {
	const normalized = normalizeBaseUrl(baseUrl);
	const parsed = new URL("ws", `${normalized}/`);
	parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
	const trimmedToken = token?.trim();
	if (trimmedToken && authMode === "query") {
		parsed.searchParams.set("api_key", trimmedToken);
	}
	return parsed.toString();
}

function defaultCreateWebSocket(url: string, options?: { headers?: Record<string, string> }): NodeToolWebSocketLike {
	const GlobalWs = globalThis.WebSocket as unknown as new (
		wsUrl: string,
		init?: { headers?: Record<string, string> },
	) => NodeToolWebSocketLike;
	if (typeof GlobalWs !== "function") {
		throw new NodeToolError("Global WebSocket constructor is unavailable in this runtime", {
			code: "WS_UNAVAILABLE",
		});
	}
	if (options?.headers && Object.keys(options.headers).length > 0) {
		return new GlobalWs(url, { headers: options.headers });
	}
	return new GlobalWs(url);
}

async function decodeWsPayload(data: unknown): Promise<unknown> {
	if (data instanceof Uint8Array) {
		return decodeMsgPack(data);
	}
	if (data instanceof ArrayBuffer) {
		return decodeMsgPack(data);
	}
	if (ArrayBuffer.isView(data)) {
		return decodeMsgPack(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
	}
	if (typeof Blob !== "undefined" && data instanceof Blob) {
		return decodeMsgPack(await data.arrayBuffer());
	}
	if (typeof data === "string") {
		return JSON.parse(data) as unknown;
	}
	throw new Error("Unsupported WebSocket message payload type");
}

function createRequestId(): string {
	return globalThis.crypto.randomUUID();
}

const PARAM_KEY_MAP: Readonly<Record<string, string>> = {
	aspectRatio: "aspect_ratio",
	aspect_ratio: "aspect_ratio",
	resolution: "resolution",
	width: "width",
	height: "height",
	duration: "duration",
	durationSec: "duration",
	duration_seconds: "duration",
	variations: "variations",
	count: "variations",
	seed: "seed",
	strength: "strength",
	scale: "scale",
	voice: "voice",
	speed: "speed",
	language: "language",
	instructions: "instructions",
	audioFormat: "audio_format",
	audio_format: "audio_format",
	numInferenceSteps: "num_inference_steps",
	num_inference_steps: "num_inference_steps",
	useReferenceVideoAudio: "use_reference_video_audio",
	use_reference_video_audio: "use_reference_video_audio",
	extensionMode: "extension_mode",
	extension_mode: "extension_mode",
	negativePrompt: "negative_prompt",
	negative_prompt: "negative_prompt",
	capability: "capability",
};

const HIGH_LEVEL_ONLY_KEYS = new Set([
	"projectId",
	"requestId",
	"params",
	"referenceAssetIds",
	"referenceAssets",
	"sourceAssetId",
	"audioAssetId",
	"maskAssetId",
]);

function dedupeStrings(values: readonly string[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const raw of values) {
		const trimmed = raw.trim();
		if (!trimmed || seen.has(trimmed)) {
			continue;
		}
		seen.add(trimmed);
		out.push(trimmed);
	}
	return out;
}

function classifyRefKind(contentType: string | undefined): "image" | "video" | "audio" {
	const lower = (contentType ?? "").toLowerCase();
	if (lower.startsWith("video/")) {
		return "video";
	}
	if (lower.startsWith("audio/")) {
		return "audio";
	}
	return "image";
}

function dedupeImageRefs(refs: readonly GenerateMediaImageReference[]): GenerateMediaImageReference[] {
	const seen = new Set<string>();
	const out: GenerateMediaImageReference[] = [];
	for (const ref of refs) {
		const key = ref.asset_id ? `id:${ref.asset_id}` : ref.uri ? `uri:${ref.uri}` : "";
		if (!key || seen.has(key)) {
			continue;
		}
		seen.add(key);
		out.push({ type: "image", ...ref });
	}
	return out;
}

function dedupeVideoRefs(refs: readonly GenerateMediaVideoReference[]): GenerateMediaVideoReference[] {
	const seen = new Set<string>();
	const out: GenerateMediaVideoReference[] = [];
	for (const ref of refs) {
		const key = ref.asset_id ? `id:${ref.asset_id}` : ref.uri ? `uri:${ref.uri}` : "";
		if (!key || seen.has(key)) {
			continue;
		}
		seen.add(key);
		out.push({ type: "video", ...ref });
	}
	return out;
}

/**
 * Translate a high-level GenerateMediaInput (camelCase aliases, params bag, referenceAssetIds /
 * referenceAssets) into NodeTool's exact generate_media wire payload across image, video, audio,
 * and music modes.
 */
export function buildGenerateMediaPayload(input: GenerateMediaInput): Record<string, unknown> {
	const payload: Record<string, unknown> = {};

	// 1. Apply normalized params bag first so explicit top-level properties take precedence.
	if (input.params && isRecord(input.params)) {
		for (const [key, value] of Object.entries(input.params)) {
			if (value === undefined || value === null) {
				continue;
			}
			const mapped = PARAM_KEY_MAP[key] ?? key;
			payload[mapped] = value;
		}
	}

	// 2. Copy direct wire properties while excluding high-level helper fields.
	for (const [key, value] of Object.entries(input)) {
		if (value === undefined || HIGH_LEVEL_ONLY_KEYS.has(key)) {
			continue;
		}
		payload[key] = value;
	}

	const projectId = input.project_id ?? input.projectId;
	if (projectId !== undefined) {
		payload.project_id = projectId;
	}
	const explicitSource = input.source_asset_id ?? input.sourceAssetId;
	if (explicitSource !== undefined) {
		payload.source_asset_id = explicitSource;
	}
	const explicitAudio = input.audio_asset_id ?? input.audioAssetId;
	if (explicitAudio !== undefined) {
		payload.audio_asset_id = explicitAudio;
	}
	const explicitMask = input.mask_asset_id ?? input.maskAssetId;
	if (explicitMask !== undefined) {
		payload.mask_asset_id = explicitMask;
	}

	// 3. Collect typed references from referenceAssets + referenceAssetIds.
	const collectedRefs: NodeToolReferenceAsset[] = [];
	if (input.referenceAssets) {
		for (const ref of input.referenceAssets) {
			if (ref.assetId.trim()) {
				collectedRefs.push({ ...ref, assetId: ref.assetId.trim() });
			}
		}
	}
	if (input.referenceAssetIds) {
		const alreadySeen = new Set(collectedRefs.map((ref) => ref.assetId));
		for (const id of dedupeStrings(input.referenceAssetIds)) {
			if (!alreadySeen.has(id)) {
				collectedRefs.push({ assetId: id });
			}
		}
	}

	const mode = input.mode;
	if (mode === "audio" || mode === "music") {
		delete payload.reference_images;
		delete payload.reference_videos;
		delete payload.reference_asset_ids;
		delete payload.capability;
		delete payload.use_reference_video_audio;
		delete payload.source_asset_id;
		return payload;
	}

	if (collectedRefs.length === 0) {
		if (Array.isArray(payload.reference_images)) {
			payload.reference_images = dedupeImageRefs(payload.reference_images as GenerateMediaImageReference[]);
		}
		if (Array.isArray(payload.reference_videos)) {
			payload.reference_videos = dedupeVideoRefs(payload.reference_videos as GenerateMediaVideoReference[]);
		}
		return payload;
	}

	const imageRefs: GenerateMediaImageReference[] = Array.isArray(payload.reference_images)
		? [...(payload.reference_images as GenerateMediaImageReference[])]
		: [];
	const videoRefs: GenerateMediaVideoReference[] = Array.isArray(payload.reference_videos)
		? [...(payload.reference_videos as GenerateMediaVideoReference[])]
		: [];
	const audioRefIds: string[] = [];

	if (mode === "image") {
		if (typeof payload.source_asset_id === "string" && payload.source_asset_id.trim()) {
			imageRefs.unshift({ type: "image", asset_id: payload.source_asset_id.trim() });
			delete payload.source_asset_id;
		}
		for (const ref of collectedRefs) {
			if (classifyRefKind(ref.contentType) === "image") {
				imageRefs.push({ type: "image", asset_id: ref.assetId });
			}
		}
		const deduped = dedupeImageRefs(imageRefs);
		if (deduped.length > 0) {
			payload.reference_images = deduped;
		}
		delete payload.reference_asset_ids;
		return payload;
	}

	if (mode === "image_edit" || mode === "inpaint" || mode === "upscale" || mode === "outpaint") {
		const sourceCandidate =
			(typeof payload.source_asset_id === "string" && payload.source_asset_id.trim()) ||
			collectedRefs.find((ref) => ref.role === "source")?.assetId ||
			collectedRefs[0]?.assetId;
		if (sourceCandidate) {
			payload.source_asset_id = sourceCandidate;
		}
		if (mode === "image_edit") {
			for (const ref of collectedRefs) {
				if (ref.assetId !== sourceCandidate && classifyRefKind(ref.contentType) === "image") {
					imageRefs.push({ type: "image", asset_id: ref.assetId });
				}
			}
			const deduped = dedupeImageRefs(imageRefs);
			if (deduped.length > 0) {
				payload.reference_images = deduped;
			}
		}
		return payload;
	}

	if (mode === "audio_to_video") {
		for (const ref of collectedRefs) {
			const kind = classifyRefKind(ref.contentType);
			if (kind === "audio") {
				audioRefIds.push(ref.assetId);
			} else if (kind === "image" && !payload.source_asset_id) {
				payload.source_asset_id = ref.assetId;
			}
		}
		if (!payload.audio_asset_id && audioRefIds[0]) {
			payload.audio_asset_id = audioRefIds[0];
		}
		return payload;
	}

	if (mode === "video_edit" || mode === "video_extend") {
		const sourceCandidate =
			(typeof payload.source_asset_id === "string" && payload.source_asset_id.trim()) ||
			collectedRefs.find((ref) => ref.role === "source")?.assetId ||
			collectedRefs.find((ref) => classifyRefKind(ref.contentType) === "video")?.assetId ||
			collectedRefs[0]?.assetId;
		if (sourceCandidate) {
			payload.source_asset_id = sourceCandidate;
		}
		if (mode === "video_edit") {
			for (const ref of collectedRefs) {
				if (ref.assetId !== sourceCandidate && classifyRefKind(ref.contentType) === "image") {
					imageRefs.push({ type: "image", asset_id: ref.assetId });
				}
			}
			const deduped = dedupeImageRefs(imageRefs);
			if (deduped.length > 0) {
				payload.reference_images = deduped;
			}
		}
		return payload;
	}

	// mode === "video"
	for (const ref of collectedRefs) {
		const kind = classifyRefKind(ref.contentType);
		if (kind === "video") {
			videoRefs.push({ type: "video", asset_id: ref.assetId });
		} else if (kind === "image") {
			imageRefs.push({ type: "image", asset_id: ref.assetId });
		}
	}
	const dedupedImages = dedupeImageRefs(imageRefs);
	const dedupedVideos = dedupeVideoRefs(videoRefs);
	const explicitRefToVideo = payload.capability === "reference_to_video";
	const sourceId = typeof payload.source_asset_id === "string" ? payload.source_asset_id.trim() : "";

	if (
		explicitRefToVideo ||
		dedupedVideos.length > 0 ||
		dedupedImages.length > 1 ||
		(sourceId && dedupedImages.length > 0 && dedupedImages.some((r) => r.asset_id !== sourceId))
	) {
		const mergedImages = sourceId
			? dedupeImageRefs([{ type: "image", asset_id: sourceId }, ...dedupedImages])
			: dedupedImages;
		delete payload.source_asset_id;
		payload.capability = "reference_to_video";
		if (mergedImages.length > 0) {
			payload.reference_images = mergedImages;
		}
		if (dedupedVideos.length > 0) {
			payload.reference_videos = dedupedVideos;
		}
		return payload;
	}

	// Single image input -> image_to_video via source_asset_id (broadest provider/model support).
	if (!sourceId && dedupedImages.length === 1 && dedupedImages[0]?.asset_id) {
		payload.source_asset_id = dedupedImages[0].asset_id;
	}
	delete payload.reference_images;
	delete payload.reference_videos;
	return payload;
}

export class NodeToolWsSession {
	private readonly socket: NodeToolWebSocketLike;
	private readonly pending = new Map<string, PendingRequest>();
	private readonly defaultTimeoutMs: number | undefined;
	private readonly onEvent: ((message: Record<string, unknown>) => void) | undefined;
	private readonly onClose: ((info: { code?: number; reason?: string }) => void) | undefined;
	private closed = false;

	private constructor(
		socket: NodeToolWebSocketLike,
		defaultTimeoutMs: number | undefined,
		onEvent: ((message: Record<string, unknown>) => void) | undefined,
		onClose: ((info: { code?: number; reason?: string }) => void) | undefined,
	) {
		this.socket = socket;
		this.defaultTimeoutMs = defaultTimeoutMs;
		this.onEvent = onEvent;
		this.onClose = onClose;

		this.socket.onmessage = (event) => {
			void this.handleMessage(event.data);
		};
		this.socket.onclose = (event) => {
			this.handleDisconnect(event.code, event.reason);
		};
		this.socket.onerror = () => {
			// onclose always follows onerror for WebSockets; keep pending rejection on close.
		};
	}

	/** Open and await an authenticated binary MsgPack WebSocket connection to NodeTool /ws. */
	static async connect(options: NodeToolWsSessionOptions, signal?: AbortSignal): Promise<NodeToolWsSession> {
		const authMode: NodeToolWsAuthMode = options.wsAuthMode ?? "header";
		const token = options.token?.trim() || null;
		const url = buildNodeToolWsUrl(options.baseUrl, token, authMode);
		const factory: NodeToolWebSocketFactory = options.createWebSocket ?? defaultCreateWebSocket;
		const headers = token && authMode === "header" ? { Authorization: `Bearer ${token}` } : undefined;

		if (signal?.aborted) {
			throw new NodeToolError("WebSocket connection aborted", {
				code: "ABORTED",
				cause: signal.reason,
			});
		}

		const socket = factory(url, headers ? { headers } : undefined);
		socket.binaryType = "arraybuffer";

		await new Promise<void>((resolve, reject) => {
			let settled = false;
			let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

			const cleanup = (): void => {
				if (timeoutHandle !== undefined) {
					clearTimeout(timeoutHandle);
					timeoutHandle = undefined;
				}
				signal?.removeEventListener("abort", onAbort);
			};

			const fail = (error: Error): void => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup();
				try {
					socket.close();
				} catch {
					// Ignore close errors while failing connect.
				}
				reject(error);
			};

			const onAbort = (): void => {
				fail(
					new NodeToolError("WebSocket connection aborted", {
						code: "ABORTED",
						cause: signal?.reason,
					}),
				);
			};

			if (signal) {
				signal.addEventListener("abort", onAbort, { once: true });
			}
			if (options.timeoutMs !== undefined && options.timeoutMs > 0) {
				timeoutHandle = setTimeout(() => {
					fail(
						new NodeToolError(`Timed out connecting to NodeTool /ws after ${options.timeoutMs}ms`, {
							code: "WS_CONNECT_TIMEOUT",
							retryable: true,
						}),
					);
				}, options.timeoutMs);
			}

			socket.onopen = () => {
				if (settled) {
					return;
				}
				settled = true;
				cleanup();
				resolve();
			};
			socket.onerror = (event) => {
				fail(
					new NodeToolError("Failed to connect to NodeTool /ws", {
						code: "WS_CONNECT_ERROR",
						retryable: true,
						cause: event,
					}),
				);
			};
			socket.onclose = (event) => {
				fail(
					new NodeToolError(
						`NodeTool /ws closed before opening (code ${event.code ?? "unknown"}${event.reason ? `: ${event.reason}` : ""})`,
						{
							code: "WS_CONNECT_CLOSED",
							retryable: true,
						},
					),
				);
			};
		});

		return new NodeToolWsSession(socket, options.timeoutMs, options.onEvent, options.onClose);
	}

	get isOpen(): boolean {
		return !this.closed && this.socket.readyState === WS_OPEN;
	}

	private async handleMessage(rawData: unknown): Promise<void> {
		let parsed: unknown;
		try {
			parsed = await decodeWsPayload(rawData);
		} catch {
			return;
		}
		if (!isRecord(parsed)) {
			return;
		}
		if (parsed.type === "rpc_response" && typeof parsed.request_id === "string") {
			const response = parsed as unknown as NodeToolWsRpcResponse;
			const entry = this.pending.get(response.request_id);
			if (!entry) {
				return;
			}
			this.pending.delete(response.request_id);
			entry.cleanup();
			if (response.error) {
				entry.reject(
					new NodeToolError(response.error.message || `NodeTool RPC ${entry.command} failed`, {
						code: response.error.code ?? response.error.trpcCode ?? "RPC_ERROR",
						apiCode: response.error.apiCode,
						retryable: response.error.retryable ?? false,
						requestId: response.request_id,
					}),
				);
				return;
			}
			entry.resolve(isRecord(response.result) ? response.result : {});
			return;
		}
		this.onEvent?.(parsed);
	}

	private handleDisconnect(code?: number, reason?: string): void {
		if (this.closed) {
			return;
		}
		this.closed = true;
		const suffix = reason ? `: ${reason}` : "";
		for (const [requestId, entry] of this.pending) {
			entry.cleanup();
			entry.reject(
				new NodeToolError(
					`NodeTool /ws disconnected while waiting for ${entry.command} (code ${code ?? "unknown"}${suffix})`,
					{
						code: "WS_DISCONNECTED",
						retryable: true,
						requestId,
					},
				),
			);
		}
		this.pending.clear();
		this.onClose?.({ code, reason });
	}

	/** Send a MsgPack RPC command and wait for its correlated rpc_response frame. */
	request<TResult = Record<string, unknown>>(
		command: string,
		data: Record<string, unknown>,
		options: NodeToolWsRequestOptions = {},
	): Promise<TResult> {
		const requestId = options.requestId?.trim() || createRequestId();
		if (!this.isOpen) {
			return Promise.reject(
				new NodeToolError(`NodeTool /ws is not open for ${command}`, {
					code: "WS_CLOSED",
					retryable: true,
					requestId,
				}),
			);
		}
		if (this.pending.has(requestId)) {
			return Promise.reject(
				new NodeToolError(`Duplicate in-flight request_id on this session: ${requestId}`, {
					code: "DUPLICATE_REQUEST_ID",
					requestId,
				}),
			);
		}
		if (options.signal?.aborted) {
			return Promise.reject(
				new NodeToolError(`NodeTool RPC ${command} aborted before send`, {
					code: "ABORTED",
					requestId,
					cause: options.signal.reason,
				}),
			);
		}

		const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
		const frame = encodeMsgPack({
			command,
			request_id: requestId,
			data,
		});

		return new Promise<TResult>((resolve, reject) => {
			let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

			const cleanup = (): void => {
				if (timeoutHandle !== undefined) {
					clearTimeout(timeoutHandle);
					timeoutHandle = undefined;
				}
				options.signal?.removeEventListener("abort", onAbort);
			};

			const onAbort = (): void => {
				const entry = this.pending.get(requestId);
				if (!entry) {
					return;
				}
				this.pending.delete(requestId);
				entry.cleanup();
				entry.reject(
					new NodeToolError(`NodeTool RPC ${command} aborted`, {
						code: "ABORTED",
						requestId,
						cause: options.signal?.reason,
					}),
				);
			};

			if (options.signal) {
				options.signal.addEventListener("abort", onAbort, { once: true });
			}
			if (timeoutMs !== undefined && timeoutMs > 0) {
				timeoutHandle = setTimeout(() => {
					const entry = this.pending.get(requestId);
					if (!entry) {
						return;
					}
					this.pending.delete(requestId);
					entry.cleanup();
					entry.reject(
						new NodeToolError(`NodeTool RPC ${command} timed out after ${timeoutMs}ms`, {
							code: "RPC_TIMEOUT",
							retryable: true,
							requestId,
						}),
					);
				}, timeoutMs);
			}

			this.pending.set(requestId, {
				command,
				resolve: (value) => resolve(value as TResult),
				reject,
				cleanup,
			});

			try {
				this.socket.send(frame);
			} catch (error) {
				this.pending.delete(requestId);
				cleanup();
				reject(
					new NodeToolError(`Failed to send NodeTool RPC ${command}`, {
						code: "WS_SEND_ERROR",
						retryable: true,
						requestId,
						cause: error,
					}),
				);
			}
		});
	}

	/** Send generate_media over /ws. Pass a persisted requestId so disconnects can recover via lookupGenerations. */
	generateMedia(input: GenerateMediaInput, options?: NodeToolWsRequestOptions): Promise<GenerateMediaResult> {
		const requestId = options?.requestId ?? input.requestId;
		const rpcOptions: NodeToolWsRequestOptions =
			requestId !== undefined ? { ...options, requestId } : (options ?? {});
		return this.request<GenerateMediaResult>("generate_media", buildGenerateMediaPayload(input), rpcOptions);
	}

	/** Query generation status and asset_ids by client request_ids after a disconnect or restart. */
	lookupGenerations(
		requestIds: readonly string[],
		options?: NodeToolWsRequestOptions,
	): Promise<LookupGenerationsResult> {
		return this.request<LookupGenerationsResult>("lookup_generations", { request_ids: [...requestIds] }, options);
	}

	/** Cancel in-flight or detached generations by their original generate_media request_ids. */
	cancelGenerations(
		requestIds: readonly string[],
		options?: NodeToolWsRequestOptions,
	): Promise<CancelGenerationsResult> {
		return this.request<CancelGenerationsResult>("cancel_generation", { request_ids: [...requestIds] }, options);
	}

	/** Start a workflow job over /ws. Pass a persisted job_id before writing to /ws. */
	runJob(input: RunJobInput, options?: NodeToolWsRequestOptions): Promise<RunJobResult> {
		return this.request<RunJobResult>("run_job", { ...input }, options);
	}

	/** Reconnect to an existing workflow job with optional last_seq replay. */
	reconnectJob(input: ReconnectJobInput, options?: NodeToolWsRequestOptions): Promise<ReconnectJobResult> {
		return this.request<ReconnectJobResult>("reconnect_job", { ...input }, options);
	}

	/** Cancel a running workflow job over /ws. */
	cancelJob(input: CancelJobInput, options?: NodeToolWsRequestOptions): Promise<CancelJobResult> {
		return this.request<CancelJobResult>("cancel_job", { ...input }, options);
	}

	/** Close the WebSocket session cleanly. */
	close(code = 1000, reason = "client_close"): void {
		if (this.closed) {
			return;
		}
		this.handleDisconnect(code, reason);
		try {
			this.socket.close(code, reason);
		} catch {
			// Ignore close errors if the underlying socket already closed.
		}
	}
}
