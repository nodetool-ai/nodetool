// Versioned Chord remote service contract for `nodetool.connect` (v1).
// Sibling plugins (Canvas, Timeline, Sketch) import this module to call
// `nodetool.connect` when present without declaring a hard dependency in plugin.json.

import {
	arr,
	bool,
	EpochMs,
	int,
	type JsonValue,
	map,
	method,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	plugin,
	type Schema,
	Server,
	type Static,
	str,
	unknown,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";

/** Plugin identity for `nodetool.connect`. */
export const ConnectPlugin = plugin("nodetool.connect");

const JsonObjectSchema = map(unknown() as Schema<JsonValue>);

/** Media delivery variant: `preview` (thumbnail / fallback) or `original` bytes. */
export const ConnectMediaVariant = oneOf("preview", "original");
export type ConnectMediaVariant = Static<typeof ConnectMediaVariant>;

/** URL token lifetime requested for a signed media or upload route link. */
export const ConnectTokenLasts = oneOf("once", "hour", "day");
export type ConnectTokenLasts = Static<typeof ConnectTokenLasts>;

/** High-level media generation modes exposed by NodeTool. */
export const ConnectGeneratorMode = oneOf(
	"image",
	"image_edit",
	"inpaint",
	"upscale",
	"outpaint",
	"video",
	"audio_to_video",
	"video_edit",
	"video_extend",
	"audio",
	"music",
);
export type ConnectGeneratorMode = Static<typeof ConnectGeneratorMode>;

/** Kind of run tracked in the connection-wide run ledger. */
export const ConnectRunKind = oneOf("generation", "workflow");
export type ConnectRunKind = Static<typeof ConnectRunKind>;

/** Lifecycle state of a run in the connection-wide run ledger. */
export const ConnectRunState = oneOf("queued", "sent", "done", "failed", "cancelled");
export type ConnectRunState = Static<typeof ConnectRunState>;

/** Non-secret connection status visible to Viewers and above. */
export const ConnectStatusSchema = obj({
	configured: bool(),
	online: bool(),
	connectionId: nullable(str()),
	serverVersion: nullable(str()),
	minVersion: str(),
	versionTooOld: bool(),
	paidRunsEnabled: bool(),
	dailyBudgetUsd: nullable(num()),
	spentTodayUsd: num(),
	reservedTodayUsd: num(),
	budgetRemainingUsd: nullable(num()),
	autoApproveCapUsd: nullable(num()),
	lastCheckedAt: nullable(EpochMs),
	lastError: nullable(str()),
});
export type ConnectStatus = Static<typeof ConnectStatusSchema>;

/** Summary of a NodeTool model available for a generation mode. */
export const ConnectModelInfoSchema = obj({
	id: str(),
	name: str(),
	provider: str(),
	description: opt(str()),
	supportedTasks: opt(arr(str())),
	durations: opt(arr(num())),
	resolutions: opt(arr(str())),
	aspectRatios: opt(arr(str())),
	voices: opt(arr(str())),
	languages: opt(arr(str())),
	unitPriceUsd: opt(nullable(num())),
	billingUnit: opt(nullable(str())),
	currency: opt(nullable(str())),
});
export type ConnectModelInfo = Static<typeof ConnectModelInfoSchema>;

/** Summary of a saved NodeTool workflow. */
export const ConnectWorkflowSummarySchema = obj({
	id: str(),
	name: str(),
	description: opt(str()),
	updatedAt: opt(str()),
	etag: opt(str()),
});
export type ConnectWorkflowSummary = Static<typeof ConnectWorkflowSummarySchema>;

/** Typed input or output port of a saved NodeTool workflow. */
export const ConnectWorkflowPortSchema = obj({
	name: str(),
	type: str(),
	description: opt(str()),
	required: opt(bool()),
	defaultValue: opt(unknown() as Schema<JsonValue>),
});
export type ConnectWorkflowPort = Static<typeof ConnectWorkflowPortSchema>;

/** Typed interface of a saved NodeTool workflow. */
export const ConnectWorkflowInterfaceSchema = obj({
	workflowId: str(),
	name: str(),
	description: opt(str()),
	etag: opt(str()),
	inputs: arr(ConnectWorkflowPortSchema),
	outputs: arr(ConnectWorkflowPortSchema),
});
export type ConnectWorkflowInterface = Static<typeof ConnectWorkflowInterfaceSchema>;

/** Preflight cost estimate for a media generation. */
export const ConnectCostEstimateSchema = obj({
	estimatedUsd: nullable(num()),
	unitPriceUsd: nullable(num()),
	billingUnit: nullable(str()),
	currency: str(),
	priceSource: nullable(str()),
	breakdown: nullable(str()),
	assumptions: arr(str()),
	warnings: arr(str()),
	declinedReason: nullable(str()),
});
export type ConnectCostEstimate = Static<typeof ConnectCostEstimateSchema>;

/** Preflight check result for running a saved NodeTool workflow. */
export const ConnectPreflightResultSchema = obj({
	ok: bool(),
	estimatedUsd: nullable(num()),
	currency: str(),
	warnings: arr(str()),
	errors: arr(str()),
	etag: opt(str()),
});
export type ConnectPreflightResult = Static<typeof ConnectPreflightResultSchema>;

/** Connection-wide run record (generation or workflow). */
export const ConnectRunSchema = obj({
	runId: str(),
	connectionId: str(),
	workspace: WorkspaceId,
	thing: str(),
	sessionId: nullable(str()),
	kind: ConnectRunKind,
	state: ConnectRunState,
	requestId: nullable(str()),
	jobId: nullable(str()),
	provider: nullable(str()),
	model: nullable(str()),
	workflowId: nullable(str()),
	summary: str(),
	estimatedUsd: num(),
	finalUsd: nullable(num()),
	outputMediaIds: arr(str()),
	outputs: opt(JsonObjectSchema),
	error: nullable(str()),
	createdBy: str(),
	createdAt: EpochMs,
	sentAt: nullable(EpochMs),
	completedAt: nullable(EpochMs),
});
export type ConnectRun = Static<typeof ConnectRunSchema>;

/** Input payload for starting a media generation run. */
export const StartGenerationInputSchema = obj({
	workspace: WorkspaceId,
	thing: str({ min: 1, max: 128 }),
	sessionId: opt(str({ min: 1, max: 128 })),
	mode: ConnectGeneratorMode,
	provider: str({ min: 1, max: 128 }),
	model: str({ min: 1, max: 256 }),
	prompt: opt(str({ max: 16_000 })),
	params: opt(JsonObjectSchema),
	referenceMediaIds: opt(arr(str({ min: 1, max: 128 }))),
	sourceMediaId: opt(str({ min: 1, max: 128 })),
	audioMediaId: opt(str({ min: 1, max: 128 })),
	maskMediaId: opt(str({ min: 1, max: 128 })),
});
export type StartGenerationInput = Static<typeof StartGenerationInputSchema>;

/** Input payload for starting a saved workflow run. */
export const StartWorkflowRunInputSchema = obj({
	workspace: WorkspaceId,
	thing: str({ min: 1, max: 128 }),
	sessionId: opt(str({ min: 1, max: 128 })),
	workflowId: str({ min: 1, max: 128 }),
	params: opt(JsonObjectSchema),
	mediaInputs: opt(map(str({ min: 1, max: 128 }))),
});
export type StartWorkflowRunInput = Static<typeof StartWorkflowRunInputSchema>;

/** Result of proposing a run (auto-approved or waiting on a Pi Request). */
export const ConnectProposalResultSchema = obj({
	requestId: nullable(str()),
	autoApproved: bool(),
	estimatedUsd: num(),
	run: opt(ConnectRunSchema),
});
export type ConnectProposalResult = Static<typeof ConnectProposalResultSchema>;

/**
 * Versioned Chord remote service contract for `nodetool.connect` (v1).
 * Bound by name and version across plugins.
 */
export const ConnectService = ConnectPlugin.remote("service", {
	version: 1,
	params: {},
	hostAddress: () => Server({}),
	methods: {
		/** Non-secret connection & budget status for a workspace. */
		status: method(obj({ workspace: WorkspaceId }), ConnectStatusSchema),

		/** Ensures one NodeTool project exists for the given Pi workspace. */
		ensureProject: method(
			obj({
				workspace: WorkspaceId,
				name: opt(str({ min: 1, max: 200 })),
			}),
			obj({
				projectId: str(),
				created: bool(),
			}),
		),

		/** Issues a signed upload URL for `POST /x/nodetool.connect/upload/:workspace/:thing`. */
		issueUploadUrl: method(
			obj({
				workspace: WorkspaceId,
				thing: str({ min: 1, max: 128 }),
				lasts: opt(ConnectTokenLasts),
			}),
			obj({
				url: str(),
				expiresAt: EpochMs,
			}),
		),

		/** Issues a signed media URL for `GET /x/nodetool.connect/media/:workspace/:thing/:media/:variant`. */
		issueMediaUrl: method(
			obj({
				workspace: WorkspaceId,
				thing: str({ min: 1, max: 128 }),
				media: str({ min: 1, max: 128 }),
				variant: ConnectMediaVariant,
				lasts: opt(ConnectTokenLasts),
			}),
			obj({
				url: str(),
				expiresAt: EpochMs,
			}),
		),

		/** Lists available NodeTool models for a generation mode. */
		listModels: method(
			obj({
				workspace: WorkspaceId,
				mode: ConnectGeneratorMode,
			}),
			obj({
				models: arr(ConnectModelInfoSchema),
			}),
		),

		/** Lists saved NodeTool workflows. */
		listWorkflows: method(
			obj({
				workspace: WorkspaceId,
				limit: opt(int({ min: 1, max: 200 })),
				cursor: opt(str({ min: 1, max: 256 })),
			}),
			obj({
				workflows: arr(ConnectWorkflowSummarySchema),
				next: nullable(str()),
			}),
		),

		/** Fetches the typed input/output interface of a saved NodeTool workflow. */
		workflowInterface: method(
			obj({
				workspace: WorkspaceId,
				workflowId: str({ min: 1, max: 128 }),
			}),
			ConnectWorkflowInterfaceSchema,
		),

		/** Estimates USD cost for a media generation call. */
		estimateCost: method(
			obj({
				workspace: WorkspaceId,
				provider: str({ min: 1, max: 128 }),
				model: str({ min: 1, max: 256 }),
				mode: opt(ConnectGeneratorMode),
				params: opt(JsonObjectSchema),
			}),
			ConnectCostEstimateSchema,
		),

		/** Preflights a saved NodeTool workflow for validation and cost estimation. */
		preflightWorkflow: method(
			obj({
				workspace: WorkspaceId,
				workflowId: str({ min: 1, max: 128 }),
				params: opt(JsonObjectSchema),
				mediaInputs: opt(map(str({ min: 1, max: 128 }))),
			}),
			ConnectPreflightResultSchema,
		),

		/** Starts a paid media generation run directly (Editor+ people, Admin agents). */
		startGeneration: method(StartGenerationInputSchema, ConnectRunSchema),

		/** Starts a paid saved workflow run directly (Editor+ people, Admin agents). */
		startWorkflowRun: method(StartWorkflowRunInputSchema, ConnectRunSchema),

		/** Proposes a paid run (auto-approves under cap or raises a Pi Request). */
		proposeRun: method(
			obj({
				workspace: WorkspaceId,
				thing: str({ min: 1, max: 128 }),
				sessionId: opt(str({ min: 1, max: 128 })),
				kind: ConnectRunKind,
				summary: str({ min: 1, max: 500 }),
				generation: opt(StartGenerationInputSchema),
				workflow: opt(StartWorkflowRunInputSchema),
			}),
			ConnectProposalResultSchema,
		),

		/** Cancels an active run. */
		cancelRun: method(
			obj({
				workspace: WorkspaceId,
				runId: str({ min: 1, max: 128 }),
			}),
			ConnectRunSchema,
		),

		/** Lists recent runs for a workspace (optionally filtered to one thing). */
		listRuns: method(
			obj({
				workspace: WorkspaceId,
				thing: opt(str({ min: 1, max: 128 })),
				limit: opt(int({ min: 1, max: 200 })),
			}),
			obj({
				runs: arr(ConnectRunSchema),
			}),
		),
	},
});
