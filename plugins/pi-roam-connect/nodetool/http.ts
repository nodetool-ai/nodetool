// Portable HTTP, tRPC, asset upload, and Range/ETag storage client for NodeTool.

import {
	type CancelGenerationRecordResult,
	type CreateNodeToolProjectInput,
	type CreateNodeToolTimelineInput,
	type DeleteNodeToolAssetResult,
	type EnsureNodeToolThumbnailResult,
	type EstimateNodeToolCostInput,
	type EstimateNodeToolCostResult,
	type GetNodeToolAssetOptions,
	type ListNodeToolAssetsInput,
	type ListNodeToolAssetsResult,
	type ListNodeToolGenerationsInput,
	type ListNodeToolGenerationsResult,
	type ListNodeToolModelPricesResult,
	type ListNodeToolWorkflowsInput,
	type ListNodeToolWorkflowsResult,
	type NodeToolAsset,
	type NodeToolClientOptions,
	type NodeToolCompatibilityResult,
	NodeToolError,
	type NodeToolGenerationRecord,
	type NodeToolHealthResponse,
	type NodeToolJobRecord,
	type NodeToolMediaOptions,
	type NodeToolMediaOptionsInput,
	type NodeToolModel,
	type NodeToolModelMode,
	type NodeToolModelPrice,
	type NodeToolModelSearchKind,
	type NodeToolProject,
	type NodeToolProviderInfo,
	type NodeToolStorageFetchOptions,
	type NodeToolStorageResponse,
	type NodeToolTimelineSequence,
	type NodeToolWorkflowInterface,
	type PreflightWorkflowInput,
	type PreflightWorkflowResult,
	type UpdateNodeToolAssetInput,
	type UploadNodeToolAssetInput,
} from "./types.ts";

const DIRECT_MODEL_SEARCH_KINDS: ReadonlySet<NodeToolModelSearchKind> = new Set([
	"text_generation",
	"embedding",
	"text_to_image",
	"image_to_image",
	"text_to_speech",
	"text_to_music",
	"audio_to_audio",
	"speech_to_text",
	"text_to_video",
	"image_to_video",
	"video_to_video",
	"reference_to_video",
]);

const FAL_VARIANT_PREFIXES = [
	"fal-ai/topaz/upscale/image",
	"fal-ai/topaz/upscale/video",
	"fal-ai/birefnet/v2/video",
] as const;

function lookupModelPrice(
	index: ReadonlyMap<string, NodeToolModelPrice>,
	provider: string | null | undefined,
	modelId: string,
): NodeToolModelPrice | undefined {
	if (!provider) {
		return undefined;
	}
	const exact = index.get(`${provider}::${modelId}`);
	if (exact) {
		return exact;
	}
	if (provider === "fal_ai") {
		const folded = FAL_VARIANT_PREFIXES.find((prefix) => modelId.startsWith(`${prefix}/`));
		if (folded) {
			return index.get(`fal_ai::${folded}`);
		}
	}
	return undefined;
}

function isDirectModelSearchKind(mode: NodeToolModelMode): mode is NodeToolModelSearchKind {
	return DIRECT_MODEL_SEARCH_KINDS.has(mode as NodeToolModelSearchKind);
}

/** Map a high-level generation mode (or direct search kind) to NodeTool's models.availableForKind kinds. */
export function modeToModelSearchKinds(mode: NodeToolModelMode): NodeToolModelSearchKind[] {
	if (isDirectModelSearchKind(mode)) {
		return [mode];
	}
	switch (mode) {
		case "image":
			return ["text_to_image"];
		case "image_edit":
		case "inpaint":
		case "outpaint":
		case "upscale":
			return ["image_to_image"];
		case "video":
			return ["text_to_video", "image_to_video"];
		case "audio_to_video":
			return ["image_to_video", "video_to_video"];
		case "video_edit":
		case "video_extend":
			return ["video_to_video", "image_to_video"];
		case "audio":
			return ["text_to_speech"];
		case "music":
			return ["text_to_music"];
	}
}

/** Minimum NodeTool server version required by this client (matches packages/websocket/package.json). */
export const MIN_NODETOOL_VERSION = "0.8.21";

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

/** Parse a semantic version string (major.minor.patch) into numeric components, or null if invalid. */
export function parseSemver(raw: string): readonly [number, number, number] | null {
	const match = SEMVER_PATTERN.exec(raw.trim());
	if (!match) {
		return null;
	}
	return [Number.parseInt(match[1]!, 10), Number.parseInt(match[2]!, 10), Number.parseInt(match[3]!, 10)];
}

/** Compare two semver strings: returns -1 if a < b, 0 if equal, 1 if a > b, or null if unparseable. */
export function compareSemver(a: string, b: string): -1 | 0 | 1 | null {
	const left = parseSemver(a);
	const right = parseSemver(b);
	if (!left || !right) {
		return null;
	}
	for (let i = 0; i < 3; i += 1) {
		if (left[i]! < right[i]!) {
			return -1;
		}
		if (left[i]! > right[i]!) {
			return 1;
		}
	}
	return 0;
}

/** Normalize and validate a NodeTool HTTP(S) base URL without a trailing slash. */
export function normalizeBaseUrl(rawUrl: string): string {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch (error) {
		throw new NodeToolError(`Invalid NodeTool base URL: ${rawUrl}`, {
			code: "INVALID_URL",
			cause: error,
		});
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new NodeToolError(`NodeTool base URL must use http or https: ${rawUrl}`, {
			code: "INVALID_URL",
		});
	}
	parsed.search = "";
	parsed.hash = "";
	const normalized = parsed.toString();
	return normalized.replace(/\/+$/, "");
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseContentLength(raw: string | null): number | null {
	if (!raw) {
		return null;
	}
	const parsed = Number.parseInt(raw, 10);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function combineSignals(signal: AbortSignal | undefined, timeoutMs: number | undefined): AbortSignal | undefined {
	if (!signal && !timeoutMs) {
		return undefined;
	}
	if (signal && !timeoutMs) {
		return signal;
	}
	const timeoutSignal = AbortSignal.timeout(timeoutMs!);
	if (!signal) {
		return timeoutSignal;
	}
	return AbortSignal.any([signal, timeoutSignal]);
}

async function readErrorDetails(response: Response): Promise<{ message: string; code: string; apiCode?: string }> {
	const fallbackMessage = `NodeTool HTTP ${response.status} ${response.statusText}`.trim();
	const contentType = response.headers.get("content-type") ?? "";
	if (!contentType.includes("application/json")) {
		const text = await response.text().catch(() => "");
		return {
			message: text.trim() || fallbackMessage,
			code: `HTTP_${response.status}`,
		};
	}
	const body: unknown = await response.json().catch(() => null);
	if (isRecord(body)) {
		if (isRecord(body.error)) {
			const data = isRecord(body.error.data) ? body.error.data : null;
			const message = typeof body.error.message === "string" ? body.error.message : fallbackMessage;
			const code = typeof data?.code === "string" ? data.code : `HTTP_${response.status}`;
			const apiCode = typeof data?.apiCode === "string" ? data.apiCode : undefined;
			return apiCode ? { message, code, apiCode } : { message, code };
		}
		if (typeof body.detail === "string") {
			return { message: body.detail, code: `HTTP_${response.status}` };
		}
		if (typeof body.message === "string") {
			return { message: body.message, code: `HTTP_${response.status}` };
		}
		if (typeof body.error === "string") {
			return { message: body.error, code: `HTTP_${response.status}` };
		}
	}
	return { message: fallbackMessage, code: `HTTP_${response.status}` };
}

function isRetryableHttpStatus(status: number): boolean {
	return status === 408 || status === 429 || status >= 500;
}

export class NodeToolHttpClient {
	readonly baseUrl: string;
	private readonly origin: string;
	private readonly token: string | null;
	private readonly fetchImpl: typeof globalThis.fetch;
	private readonly timeoutMs: number | undefined;

	constructor(options: NodeToolClientOptions) {
		this.baseUrl = normalizeBaseUrl(options.baseUrl);
		this.origin = new URL(this.baseUrl).origin;
		this.token = options.token?.trim() || null;
		this.fetchImpl = options.fetch ?? globalThis.fetch;
		this.timeoutMs = options.timeoutMs;
	}

	private buildAuthHeaders(targetUrl: URL, extra?: HeadersInit): Headers {
		const headers = new Headers(extra);
		// Only attach the NodeTool bearer token to same-origin NodeTool requests.
		if (this.token && targetUrl.origin === this.origin && !headers.has("authorization")) {
			headers.set("authorization", `Bearer ${this.token}`);
		}
		return headers;
	}

	private resolveStorageTarget(pathOrUrl: string): URL {
		if (pathOrUrl.startsWith("/") && !pathOrUrl.startsWith("//")) {
			return new URL(pathOrUrl, `${this.baseUrl}/`);
		}
		let parsed: URL;
		try {
			parsed = new URL(pathOrUrl);
		} catch (error) {
			throw new NodeToolError(`Invalid NodeTool storage path or URL: ${pathOrUrl}`, {
				code: "INVALID_URL",
				cause: error,
			});
		}
		if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
			throw new NodeToolError(`Unsupported storage URL protocol: ${parsed.protocol}`, {
				code: "INVALID_URL",
			});
		}
		return parsed;
	}

	/** Check NodeTool server health via GET /health. */
	async health(signal?: AbortSignal): Promise<NodeToolHealthResponse> {
		const url = new URL("health", `${this.baseUrl}/`);
		const response = await this.fetchImpl(url, {
			method: "GET",
			headers: this.buildAuthHeaders(url),
			signal: combineSignals(signal, this.timeoutMs),
		});
		if (!response.ok) {
			const details = await readErrorDetails(response);
			throw new NodeToolError(details.message, {
				status: response.status,
				code: details.code,
				apiCode: details.apiCode,
				retryable: isRetryableHttpStatus(response.status),
			});
		}
		return (await response.json()) as NodeToolHealthResponse;
	}

	/**
	 * Probe NodeTool reachability, server version, authentication, and required M2/M3 pricing
	 * capabilities without throwing on offline, older, or unauthenticated servers.
	 */
	async probeCompatibility(signal?: AbortSignal): Promise<NodeToolCompatibilityResult> {
		let healthPayload: NodeToolHealthResponse;
		try {
			healthPayload = await this.health(signal);
		} catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			return {
				ok: false,
				reachable: false,
				authenticated: false,
				version: null,
				minVersion: MIN_NODETOOL_VERSION,
				versionTooOld: false,
				missingCapabilities: [],
				message: `NodeTool is not reachable: ${detail}`,
			};
		}

		let version: string | null =
			typeof healthPayload.version === "string" &&
			healthPayload.version.trim() !== "" &&
			healthPayload.version.trim().toLowerCase() !== "unknown"
				? healthPayload.version.trim()
				: null;

		if (version === null) {
			try {
				const apiHealthUrl = new URL("api/health", `${this.baseUrl}/`);
				const res = await this.fetchImpl(apiHealthUrl, {
					method: "GET",
					headers: this.buildAuthHeaders(apiHealthUrl, { accept: "application/json" }),
					signal: combineSignals(signal, this.timeoutMs),
				});
				if (res.ok) {
					const body: unknown = await res.json().catch(() => null);
					if (
						isRecord(body) &&
						typeof body.version === "string" &&
						body.version.trim() !== "" &&
						body.version.trim().toLowerCase() !== "unknown"
					) {
						version = body.version.trim();
					}
				}
			} catch {
				// Best-effort version probe on /api/health.
			}
		}

		const semverComparison = version !== null ? compareSemver(version, MIN_NODETOOL_VERSION) : null;
		const versionTooOld = semverComparison !== null && semverComparison < 0;
		let authenticated = true;
		const missingCapabilities: string[] = [];

		const isAuthFailure = (error: unknown): boolean =>
			error instanceof NodeToolError &&
			(error.status === 401 || error.status === 403 || error.code === "UNAUTHORIZED" || error.code === "FORBIDDEN");

		const isMissingProcedure = (error: unknown): boolean =>
			error instanceof NodeToolError && (error.status === 404 || error.code === "NOT_FOUND");

		try {
			await this.trpcQuery<EstimateNodeToolCostResult>(
				"generations.estimateCost",
				{ provider: "fake", model: "fake-image" },
				signal,
			);
		} catch (error) {
			if (isAuthFailure(error)) {
				authenticated = false;
			} else if (isMissingProcedure(error)) {
				missingCapabilities.push("generations.estimateCost");
			}
		}

		if (authenticated) {
			try {
				await this.listModelPrices(["comfy_cloud"], signal);
			} catch (error) {
				if (isAuthFailure(error)) {
					authenticated = false;
				} else if (isMissingProcedure(error)) {
					missingCapabilities.push("generations.listModelPrices");
				}
			}
		}

		if (!authenticated) {
			return {
				ok: false,
				reachable: true,
				authenticated: false,
				version,
				minVersion: MIN_NODETOOL_VERSION,
				versionTooOld,
				missingCapabilities,
				message: "NodeTool rejected authentication credentials.",
			};
		}

		if (versionTooOld) {
			const message =
				version !== null
					? `NodeTool ${version} is too old. Upgrade NodeTool to ${MIN_NODETOOL_VERSION} or newer.`
					: `NodeTool is too old. Upgrade NodeTool to ${MIN_NODETOOL_VERSION} or newer.`;
			return {
				ok: false,
				reachable: true,
				authenticated: true,
				version,
				minVersion: MIN_NODETOOL_VERSION,
				versionTooOld: true,
				missingCapabilities,
				message,
			};
		}

		return {
			ok: true,
			reachable: true,
			authenticated: true,
			version,
			minVersion: MIN_NODETOOL_VERSION,
			versionTooOld: false,
			missingCapabilities,
			message: version ? `NodeTool ${version} is compatible.` : "NodeTool is compatible.",
		};
	}

	/** Call a plain-JSON tRPC query procedure over HTTP GET /trpc/<procedure>. */
	async trpcQuery<TOut>(procedure: string, input?: unknown, signal?: AbortSignal): Promise<TOut> {
		const url = new URL(`trpc/${procedure}`, `${this.baseUrl}/`);
		if (input !== undefined) {
			url.searchParams.set("input", JSON.stringify(input));
		}
		const response = await this.fetchImpl(url, {
			method: "GET",
			headers: this.buildAuthHeaders(url, { accept: "application/json" }),
			signal: combineSignals(signal, this.timeoutMs),
		});
		return this.parseTrpcResponse<TOut>(response);
	}

	/** Call a plain-JSON tRPC mutation procedure over HTTP POST /trpc/<procedure>. */
	async trpcMutation<TOut>(procedure: string, input?: unknown, signal?: AbortSignal): Promise<TOut> {
		const url = new URL(`trpc/${procedure}`, `${this.baseUrl}/`);
		const headers = this.buildAuthHeaders(url, {
			accept: "application/json",
			"content-type": "application/json",
		});
		const response = await this.fetchImpl(url, {
			method: "POST",
			headers,
			body: JSON.stringify(input ?? {}),
			signal: combineSignals(signal, this.timeoutMs),
		});
		return this.parseTrpcResponse<TOut>(response);
	}

	private async parseTrpcResponse<TOut>(response: Response): Promise<TOut> {
		if (!response.ok) {
			const details = await readErrorDetails(response);
			throw new NodeToolError(details.message, {
				status: response.status,
				code: details.code,
				apiCode: details.apiCode,
				retryable: isRetryableHttpStatus(response.status),
			});
		}
		const payload: unknown = await response.json();
		if (isRecord(payload) && isRecord(payload.result) && "data" in payload.result) {
			return payload.result.data as TOut;
		}
		throw new NodeToolError("Unexpected tRPC response envelope", {
			status: response.status,
			code: "INVALID_RESPONSE",
		});
	}

	// ── Projects ────────────────────────────────────────────────────────────

	listProjects(signal?: AbortSignal): Promise<NodeToolProject[]> {
		return this.trpcQuery<NodeToolProject[]>("projects.list", {}, signal);
	}

	createProject(input: CreateNodeToolProjectInput, signal?: AbortSignal): Promise<NodeToolProject> {
		return this.trpcMutation<NodeToolProject>("projects.create", input, signal);
	}

	/**
	 * Idempotently ensure a NodeTool project exists for a caller-chosen id.
	 * NodeTool's projects.create returns the existing row when the caller already owns `id`.
	 */
	ensureProject(id: string, name: string, kind = "creative-canvas", signal?: AbortSignal): Promise<NodeToolProject> {
		return this.createProject({ id, name, kind }, signal);
	}

	// ── Assets ──────────────────────────────────────────────────────────────

	/**
	 * Fetch one NodeTool asset by ID via tRPC assets.get, extracting metadata width/height
	 * and (by default) probing HEAD on get_url to include its storage ETag.
	 */
	async getAsset(
		id: string,
		projectIdOrOptions?: string | GetNodeToolAssetOptions,
		signal?: AbortSignal,
	): Promise<NodeToolAsset> {
		const options: GetNodeToolAssetOptions =
			typeof projectIdOrOptions === "string" ? { projectId: projectIdOrOptions } : (projectIdOrOptions ?? {});
		const input = options.projectId !== undefined ? { id, project_id: options.projectId } : { id };
		const asset = await this.trpcQuery<NodeToolAsset>("assets.get", input, signal);
		const meta = asset.metadata;
		const width =
			meta && typeof meta.width === "number" && Number.isFinite(meta.width) && meta.width > 0 ? meta.width : null;
		const height =
			meta && typeof meta.height === "number" && Number.isFinite(meta.height) && meta.height > 0
				? meta.height
				: null;
		let etag: string | null = null;
		let size = asset.size;
		if (options.includeEtag !== false && asset.get_url) {
			try {
				const head = await this.headStorage(asset.get_url, { signal });
				if (head.ok) {
					etag = head.etag;
					if (size === null && head.contentLength !== null) {
						size = head.contentLength;
					}
				}
			} catch {
				// Best-effort ETag enrichment: keep the asset metadata if storage HEAD is offline or mocked out.
			}
		}
		return {
			...asset,
			size,
			etag,
			width,
			height,
		};
	}

	listAssets(input: ListNodeToolAssetsInput = {}, signal?: AbortSignal): Promise<ListNodeToolAssetsResult> {
		return this.trpcQuery<ListNodeToolAssetsResult>("assets.list", input, signal);
	}

	/** Upload binary asset bytes via multipart POST /api/assets. */
	async uploadAsset(input: UploadNodeToolAssetInput, signal?: AbortSignal): Promise<NodeToolAsset> {
		const url = new URL("api/assets", `${this.baseUrl}/`);
		const form = new FormData();
		const metadata: Record<string, unknown> = {
			name: input.name,
			content_type: input.contentType,
		};
		if (input.parentId !== undefined) {
			metadata.parent_id = input.parentId;
		}
		if (input.projectId !== undefined) {
			metadata.project_id = input.projectId;
		}
		if (input.directory !== undefined) {
			metadata.directory = input.directory;
		}
		if (input.metadata !== undefined) {
			metadata.metadata = input.metadata;
		}
		form.append("json", JSON.stringify(metadata));

		let blob: Blob;
		if (input.data instanceof Blob) {
			blob = input.data;
		} else if (input.data instanceof Uint8Array) {
			const copy = new Uint8Array(input.data.byteLength);
			copy.set(input.data);
			blob = new Blob([copy], { type: input.contentType });
		} else {
			blob = new Blob([input.data], { type: input.contentType });
		}
		form.append("file", blob, input.name);

		const response = await this.fetchImpl(url, {
			method: "POST",
			headers: this.buildAuthHeaders(url),
			body: form,
			signal: combineSignals(signal, this.timeoutMs),
		});
		if (!response.ok) {
			const details = await readErrorDetails(response);
			throw new NodeToolError(details.message, {
				status: response.status,
				code: details.code,
				apiCode: details.apiCode,
				retryable: isRetryableHttpStatus(response.status),
			});
		}
		return (await response.json()) as NodeToolAsset;
	}

	updateAsset(input: UpdateNodeToolAssetInput, signal?: AbortSignal): Promise<NodeToolAsset> {
		return this.trpcMutation<NodeToolAsset>("assets.update", input, signal);
	}

	/** Delete an asset row and its stored bytes + thumbnail via tRPC assets.delete. */
	deleteAsset(id: string, signal?: AbortSignal): Promise<DeleteNodeToolAssetResult> {
		return this.trpcMutation<DeleteNodeToolAssetResult>("assets.delete", { id }, signal);
	}

	ensureThumbnail(assetId: string, signal?: AbortSignal): Promise<EnsureNodeToolThumbnailResult> {
		return this.trpcMutation<EnsureNodeToolThumbnailResult>("assets.ensureThumbnail", { id: assetId }, signal);
	}

	ensureAssetThumbnail(id: string, signal?: AbortSignal): Promise<EnsureNodeToolThumbnailResult> {
		return this.ensureThumbnail(id, signal);
	}

	// ── Storage (Range + ETag) ──────────────────────────────────────────────

	/** Fetch stored bytes from a NodeTool get_url / thumb_url, forwarding Range and ETag headers. */
	async fetchStorage(
		pathOrUrl: string,
		options: NodeToolStorageFetchOptions = {},
		method: "GET" | "HEAD" = "GET",
	): Promise<NodeToolStorageResponse> {
		const target = this.resolveStorageTarget(pathOrUrl);
		const headers = this.buildAuthHeaders(target);
		if (options.range) {
			headers.set("range", options.range);
		}
		if (options.ifNoneMatch) {
			headers.set("if-none-match", options.ifNoneMatch);
		}
		if (options.ifRange) {
			headers.set("if-range", options.ifRange);
		}
		if (options.ifMatch) {
			headers.set("if-match", options.ifMatch);
		}

		const response = await this.fetchImpl(target, {
			method,
			headers,
			signal: combineSignals(options.signal, this.timeoutMs),
		});

		// 304 Not Modified, 412 Precondition Failed, and 416 Range Not Satisfiable are meaningful
		// cache / range outcomes that callers may inspect without throwing.
		if (!response.ok && response.status !== 304 && response.status !== 412 && response.status !== 416) {
			const details = await readErrorDetails(response);
			throw new NodeToolError(details.message, {
				status: response.status,
				code: details.code,
				apiCode: details.apiCode,
				retryable: isRetryableHttpStatus(response.status),
			});
		}

		return {
			status: response.status,
			ok: response.ok,
			etag: response.headers.get("etag"),
			contentType: response.headers.get("content-type"),
			contentLength: parseContentLength(response.headers.get("content-length")),
			contentRange: response.headers.get("content-range"),
			acceptRanges: response.headers.get("accept-ranges"),
			cacheControl: response.headers.get("cache-control"),
			headers: response.headers,
			body: response.body,
			arrayBuffer: () => response.arrayBuffer(),
			bytes: async () => new Uint8Array(await response.arrayBuffer()),
		};
	}

	headStorage(pathOrUrl: string, options: NodeToolStorageFetchOptions = {}): Promise<NodeToolStorageResponse> {
		return this.fetchStorage(pathOrUrl, options, "HEAD");
	}

	// ── Models ──────────────────────────────────────────────────────────────

	listProviders(signal?: AbortSignal): Promise<NodeToolProviderInfo[]> {
		return this.trpcQuery<NodeToolProviderInfo[]>("models.providers", undefined, signal);
	}

	listModelsForKind(kind: NodeToolModelSearchKind, signal?: AbortSignal): Promise<NodeToolModel[]> {
		return this.trpcQuery<NodeToolModel[]>("models.availableForKind", { kind }, signal);
	}

	/**
	 * List available models for a high-level generation mode (or direct search kind), deduplicated
	 * by provider+id and enriched with catalog unit prices in a single round-trip (gracefully
	 * degrading to unitPriceUsd: null on servers without generations.listModelPrices).
	 */
	async listModels(mode: NodeToolModelMode, signal?: AbortSignal): Promise<NodeToolModel[]> {
		const kinds = modeToModelSearchKinds(mode);
		const lists =
			kinds.length === 1
				? [await this.listModelsForKind(kinds[0]!, signal)]
				: await Promise.all(kinds.map((kind) => this.listModelsForKind(kind, signal)));
		const seen = new Set<string>();
		const out: NodeToolModel[] = [];
		const providers = new Set<string>();
		for (const list of lists) {
			for (const model of list) {
				const key = `${model.provider ?? ""}::${model.id}`;
				if (seen.has(key)) {
					continue;
				}
				seen.add(key);
				out.push(model);
				if (model.provider) {
					providers.add(model.provider);
				}
			}
		}

		const priceIndex = new Map<string, NodeToolModelPrice>();
		if (out.length > 0 && providers.size > 0) {
			try {
				const catalog = await this.listModelPrices([...providers], signal);
				for (const entry of catalog.prices) {
					priceIndex.set(`${entry.provider}::${entry.model}`, entry);
				}
			} catch {
				// Graceful fallback when talking to an older NodeTool server without listModelPrices.
			}
		}

		return out.map((model) => {
			const hit = lookupModelPrice(priceIndex, model.provider, model.id);
			return {
				...model,
				unitPriceUsd: hit ? hit.unitPriceUsd : null,
				billingUnit: hit ? hit.billingUnit : null,
				currency: hit ? hit.currency : "USD",
				priceSource: hit ? hit.priceSource : null,
			};
		});
	}

	/** Fetch bundled catalog model unit prices in one round-trip, optionally filtered by providers. */
	listModelPrices(providers?: readonly string[], signal?: AbortSignal): Promise<ListNodeToolModelPricesResult> {
		const input = providers && providers.length > 0 ? { providers: [...providers] } : undefined;
		return this.trpcQuery<ListNodeToolModelPricesResult>("generations.listModelPrices", input, signal);
	}

	listAllModels(signal?: AbortSignal): Promise<NodeToolModel[]> {
		return this.trpcQuery<NodeToolModel[]>("models.all", undefined, signal);
	}

	getMediaOptions(input: NodeToolMediaOptionsInput, signal?: AbortSignal): Promise<NodeToolMediaOptions> {
		return this.trpcQuery<NodeToolMediaOptions>("models.mediaOptions", input, signal);
	}

	// ── Generations (tRPC read/estimate/cancel) ─────────────────────────────

	async estimateCost(input: EstimateNodeToolCostInput, signal?: AbortSignal): Promise<EstimateNodeToolCostResult> {
		try {
			return await this.trpcQuery<EstimateNodeToolCostResult>("generations.estimateCost", input, signal);
		} catch (error) {
			if (error instanceof NodeToolError && (error.status === 404 || error.code === "NOT_FOUND")) {
				return {
					estimatedUsd: null,
					unitPriceUsd: null,
					billingUnit: null,
					currency: "USD",
					priceSource: null,
					breakdown: null,
					assumptions: [],
					warnings: [],
					declinedReason: null,
				};
			}
			throw error;
		}
	}

	getGeneration(id: string, projectId?: string, signal?: AbortSignal): Promise<NodeToolGenerationRecord> {
		const input = projectId !== undefined ? { id, project_id: projectId } : { id };
		return this.trpcQuery<NodeToolGenerationRecord>("generations.get", input, signal);
	}

	listGenerations(
		input: ListNodeToolGenerationsInput = {},
		signal?: AbortSignal,
	): Promise<ListNodeToolGenerationsResult> {
		return this.trpcQuery<ListNodeToolGenerationsResult>("generations.list", input, signal);
	}

	cancelGenerationRecord(id: string, projectId?: string, signal?: AbortSignal): Promise<CancelGenerationRecordResult> {
		const input = projectId !== undefined ? { id, project_id: projectId } : { id };
		return this.trpcMutation<CancelGenerationRecordResult>("generations.cancel", input, signal);
	}

	// ── SDK v1 Workflows, Preflight, Jobs & Timeline ────────────────────────

	private async sdkJson<T>(path: string, init: RequestInit, signal?: AbortSignal): Promise<T> {
		const target = new URL(path, `${this.baseUrl}/`);
		const headers = this.buildAuthHeaders(target, init.headers);
		const combined = combineSignals(signal, this.timeoutMs);
		let response: Response;
		try {
			response = await this.fetchImpl(target, { ...init, headers, ...(combined ? { signal: combined } : {}) });
		} catch (error) {
			throw new NodeToolError(`NodeTool request failed: ${path}`, {
				code: "NETWORK_ERROR",
				retryable: true,
				cause: error,
			});
		}
		if (!response.ok) {
			const details = await readErrorDetails(response);
			throw new NodeToolError(details.message, {
				code: details.code,
				status: response.status,
				...(details.apiCode ? { apiCode: details.apiCode } : {}),
				retryable: isRetryableHttpStatus(response.status),
			});
		}
		return (await response.json()) as T;
	}

	async listWorkflows(
		input: ListNodeToolWorkflowsInput = {},
		signal?: AbortSignal,
	): Promise<ListNodeToolWorkflowsResult> {
		const query = new URLSearchParams();
		if (input.limit !== undefined) query.set("limit", String(input.limit));
		if (input.cursor !== undefined) query.set("cursor", input.cursor);
		const qs = query.toString();
		const path = qs ? `/api/sdk/v1/workflows?${qs}` : "/api/sdk/v1/workflows";
		const res = await this.sdkJson<Record<string, unknown>>(path, { method: "GET" }, signal);
		const workflows = Array.isArray(res.workflows)
			? (res.workflows as ListNodeToolWorkflowsResult["workflows"])
			: Array.isArray(res.items)
				? (res.items as ListNodeToolWorkflowsResult["workflows"])
				: [];
		const next =
			typeof res.next === "string" ? res.next : typeof res.next_cursor === "string" ? res.next_cursor : null;
		return { workflows, next };
	}

	getWorkflowInterface(workflowId: string, signal?: AbortSignal): Promise<NodeToolWorkflowInterface> {
		return this.sdkJson<NodeToolWorkflowInterface>(
			`/api/sdk/v1/workflows/${encodeURIComponent(workflowId)}/interface`,
			{ method: "GET" },
			signal,
		);
	}

	preflightWorkflow(input: PreflightWorkflowInput, signal?: AbortSignal): Promise<PreflightWorkflowResult> {
		return this.sdkJson<PreflightWorkflowResult>(
			"/api/sdk/v1/preflight",
			{
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(input),
			},
			signal,
		);
	}

	getJob(jobId: string, signal?: AbortSignal): Promise<NodeToolJobRecord> {
		return this.trpcQuery<NodeToolJobRecord>("jobs.get", { id: jobId }, signal);
	}

	createTimeline(input: CreateNodeToolTimelineInput, signal?: AbortSignal): Promise<NodeToolTimelineSequence> {
		return this.trpcMutation<NodeToolTimelineSequence>("timeline.create", input, signal);
	}
}
