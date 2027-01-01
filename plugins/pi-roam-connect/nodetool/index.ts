// Portable NodeTool client facade (HTTP, tRPC, storage Range/ETag, MsgPack /ws).
// Contains zero Pi imports so any host or standalone harness can use it directly.

import { NodeToolHttpClient } from "./http.ts";
import type {
	CancelGenerationRecordResult,
	CancelGenerationsResult,
	CancelJobInput,
	CancelJobResult,
	CreateNodeToolProjectInput,
	CreateNodeToolTimelineInput,
	DeleteNodeToolAssetResult,
	EnsureNodeToolThumbnailResult,
	EstimateNodeToolCostInput,
	EstimateNodeToolCostResult,
	GenerateMediaInput,
	GenerateMediaResult,
	GetNodeToolAssetOptions,
	ListNodeToolAssetsInput,
	ListNodeToolAssetsResult,
	ListNodeToolGenerationsInput,
	ListNodeToolGenerationsResult,
	ListNodeToolModelPricesResult,
	ListNodeToolWorkflowsInput,
	ListNodeToolWorkflowsResult,
	LookupGenerationsResult,
	NodeToolAsset,
	NodeToolClientOptions,
	NodeToolCompatibilityResult,
	NodeToolGenerationRecord,
	NodeToolHealthResponse,
	NodeToolJobRecord,
	NodeToolMediaOptions,
	NodeToolMediaOptionsInput,
	NodeToolModel,
	NodeToolModelMode,
	NodeToolModelSearchKind,
	NodeToolProject,
	NodeToolProviderInfo,
	NodeToolStorageFetchOptions,
	NodeToolStorageResponse,
	NodeToolTimelineSequence,
	NodeToolWorkflowInterface,
	NodeToolWsRequestOptions,
	PreflightWorkflowInput,
	PreflightWorkflowResult,
	ReconnectJobInput,
	ReconnectJobResult,
	RunJobInput,
	RunJobResult,
	UpdateNodeToolAssetInput,
	UploadNodeToolAssetInput,
} from "./types.ts";
import { NodeToolWsSession, type NodeToolWsSessionOptions } from "./ws.ts";

export {
	compareSemver,
	MIN_NODETOOL_VERSION,
	modeToModelSearchKinds,
	NodeToolHttpClient,
	normalizeBaseUrl,
	parseSemver,
} from "./http.ts";
export { decodeMsgPack, encodeMsgPack, type MsgPackExt } from "./msgpack.ts";
export * from "./types.ts";
export {
	buildGenerateMediaPayload,
	buildNodeToolWsUrl,
	NodeToolWsSession,
	type NodeToolWsSessionOptions,
} from "./ws.ts";

export interface NodeToolClient {
	readonly baseUrl: string;
	readonly http: NodeToolHttpClient;

	health(signal?: AbortSignal): Promise<NodeToolHealthResponse>;
	probeCompatibility(signal?: AbortSignal): Promise<NodeToolCompatibilityResult>;

	// Projects
	listProjects(signal?: AbortSignal): Promise<NodeToolProject[]>;
	createProject(input: CreateNodeToolProjectInput, signal?: AbortSignal): Promise<NodeToolProject>;
	ensureProject(id: string, name: string, kind?: string, signal?: AbortSignal): Promise<NodeToolProject>;

	// Assets & Storage
	getAsset(
		id: string,
		projectIdOrOptions?: string | GetNodeToolAssetOptions,
		signal?: AbortSignal,
	): Promise<NodeToolAsset>;
	listAssets(input?: ListNodeToolAssetsInput, signal?: AbortSignal): Promise<ListNodeToolAssetsResult>;
	uploadAsset(input: UploadNodeToolAssetInput, signal?: AbortSignal): Promise<NodeToolAsset>;
	updateAsset(input: UpdateNodeToolAssetInput, signal?: AbortSignal): Promise<NodeToolAsset>;
	deleteAsset(id: string, signal?: AbortSignal): Promise<DeleteNodeToolAssetResult>;
	ensureThumbnail(assetId: string, signal?: AbortSignal): Promise<EnsureNodeToolThumbnailResult>;
	ensureAssetThumbnail(id: string, signal?: AbortSignal): Promise<EnsureNodeToolThumbnailResult>;
	fetchStorage(pathOrUrl: string, options?: NodeToolStorageFetchOptions): Promise<NodeToolStorageResponse>;
	headStorage(pathOrUrl: string, options?: NodeToolStorageFetchOptions): Promise<NodeToolStorageResponse>;

	// Models
	listProviders(signal?: AbortSignal): Promise<NodeToolProviderInfo[]>;
	listModels(mode: NodeToolModelMode, signal?: AbortSignal): Promise<NodeToolModel[]>;
	listModelPrices(providers?: readonly string[], signal?: AbortSignal): Promise<ListNodeToolModelPricesResult>;
	listModelsForKind(kind: NodeToolModelSearchKind, signal?: AbortSignal): Promise<NodeToolModel[]>;
	listAllModels(signal?: AbortSignal): Promise<NodeToolModel[]>;
	getMediaOptions(input: NodeToolMediaOptionsInput, signal?: AbortSignal): Promise<NodeToolMediaOptions>;

	// Generations (HTTP tRPC)
	estimateCost(input: EstimateNodeToolCostInput, signal?: AbortSignal): Promise<EstimateNodeToolCostResult>;
	getGeneration(id: string, projectId?: string, signal?: AbortSignal): Promise<NodeToolGenerationRecord>;
	listGenerations(input?: ListNodeToolGenerationsInput, signal?: AbortSignal): Promise<ListNodeToolGenerationsResult>;
	cancelGenerationRecord(id: string, projectId?: string, signal?: AbortSignal): Promise<CancelGenerationRecordResult>;

	// SDK v1 Workflows, Preflight, Jobs & Timeline
	listWorkflows(input?: ListNodeToolWorkflowsInput, signal?: AbortSignal): Promise<ListNodeToolWorkflowsResult>;
	getWorkflowInterface(workflowId: string, signal?: AbortSignal): Promise<NodeToolWorkflowInterface>;
	preflightWorkflow(input: PreflightWorkflowInput, signal?: AbortSignal): Promise<PreflightWorkflowResult>;
	getJob(jobId: string, signal?: AbortSignal): Promise<NodeToolJobRecord>;
	createTimeline(input: CreateNodeToolTimelineInput, signal?: AbortSignal): Promise<NodeToolTimelineSequence>;

	// Generations & Jobs (MsgPack /ws)
	openWs(
		overrides?: Partial<Omit<NodeToolWsSessionOptions, "baseUrl">>,
		signal?: AbortSignal,
	): Promise<NodeToolWsSession>;
	generateMedia(input: GenerateMediaInput, options?: NodeToolWsRequestOptions): Promise<GenerateMediaResult>;
	lookupGenerations(
		requestIds: readonly string[],
		options?: NodeToolWsRequestOptions,
	): Promise<LookupGenerationsResult>;
	cancelGenerations(
		requestIds: readonly string[],
		options?: NodeToolWsRequestOptions,
	): Promise<CancelGenerationsResult>;
	runJob(input: RunJobInput, options?: NodeToolWsRequestOptions): Promise<RunJobResult>;
	reconnectJob(input: ReconnectJobInput, options?: NodeToolWsRequestOptions): Promise<ReconnectJobResult>;
	cancelJob(input: CancelJobInput, options?: NodeToolWsRequestOptions): Promise<CancelJobResult>;
}

/** Create a portable NodeTool client for HTTP, tRPC, storage, and MsgPack /ws operations. */
export function createNodeToolClient(options: NodeToolClientOptions): NodeToolClient {
	const http = new NodeToolHttpClient(options);

	const openWs = (
		overrides?: Partial<Omit<NodeToolWsSessionOptions, "baseUrl">>,
		signal?: AbortSignal,
	): Promise<NodeToolWsSession> =>
		NodeToolWsSession.connect(
			{
				...options,
				...overrides,
				baseUrl: http.baseUrl,
			},
			signal,
		);

	async function withWs<T>(
		signal: AbortSignal | undefined,
		fn: (session: NodeToolWsSession) => Promise<T>,
	): Promise<T> {
		const session = await openWs(undefined, signal);
		try {
			return await fn(session);
		} finally {
			session.close();
		}
	}

	return {
		baseUrl: http.baseUrl,
		http,
		health: (signal) => http.health(signal),
		probeCompatibility: (signal) => http.probeCompatibility(signal),

		listProjects: (signal) => http.listProjects(signal),
		createProject: (input, signal) => http.createProject(input, signal),
		ensureProject: (id, name, kind, signal) => http.ensureProject(id, name, kind, signal),

		getAsset: (id, projectIdOrOptions, signal) => http.getAsset(id, projectIdOrOptions, signal),
		listAssets: (input, signal) => http.listAssets(input, signal),
		uploadAsset: (input, signal) => http.uploadAsset(input, signal),
		updateAsset: (input, signal) => http.updateAsset(input, signal),
		deleteAsset: (id, signal) => http.deleteAsset(id, signal),
		ensureThumbnail: (assetId, signal) => http.ensureThumbnail(assetId, signal),
		ensureAssetThumbnail: (id, signal) => http.ensureAssetThumbnail(id, signal),
		fetchStorage: (pathOrUrl, fetchOptions) => http.fetchStorage(pathOrUrl, fetchOptions),
		headStorage: (pathOrUrl, fetchOptions) => http.headStorage(pathOrUrl, fetchOptions),

		listProviders: (signal) => http.listProviders(signal),
		listModels: (mode, signal) => http.listModels(mode, signal),
		listModelPrices: (providers, signal) => http.listModelPrices(providers, signal),
		listModelsForKind: (kind, signal) => http.listModelsForKind(kind, signal),
		listAllModels: (signal) => http.listAllModels(signal),
		getMediaOptions: (input, signal) => http.getMediaOptions(input, signal),

		estimateCost: (input, signal) => http.estimateCost(input, signal),
		getGeneration: (id, projectId, signal) => http.getGeneration(id, projectId, signal),
		listGenerations: (input, signal) => http.listGenerations(input, signal),
		cancelGenerationRecord: (id, projectId, signal) => http.cancelGenerationRecord(id, projectId, signal),

		listWorkflows: (input, signal) => http.listWorkflows(input, signal),
		getWorkflowInterface: (workflowId, signal) => http.getWorkflowInterface(workflowId, signal),
		preflightWorkflow: (input, signal) => http.preflightWorkflow(input, signal),
		getJob: (jobId, signal) => http.getJob(jobId, signal),
		createTimeline: (input, signal) => http.createTimeline(input, signal),

		openWs,
		generateMedia: (input, rpcOptions) =>
			withWs(rpcOptions?.signal, (session) => session.generateMedia(input, rpcOptions)),
		lookupGenerations: (requestIds, rpcOptions) =>
			withWs(rpcOptions?.signal, (session) => session.lookupGenerations(requestIds, rpcOptions)),
		cancelGenerations: (requestIds, rpcOptions) =>
			withWs(rpcOptions?.signal, (session) => session.cancelGenerations(requestIds, rpcOptions)),
		runJob: (input, rpcOptions) => withWs(rpcOptions?.signal, (session) => session.runJob(input, rpcOptions)),
		reconnectJob: (input, rpcOptions) =>
			withWs(rpcOptions?.signal, (session) => session.reconnectJob(input, rpcOptions)),
		cancelJob: (input, rpcOptions) => withWs(rpcOptions?.signal, (session) => session.cancelJob(input, rpcOptions)),
	};
}
