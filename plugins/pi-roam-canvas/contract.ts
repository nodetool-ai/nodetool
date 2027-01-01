import {
	arr,
	bool,
	EpochMs,
	editor,
	type IdOf,
	int,
	type JsonValue,
	listOf,
	lit,
	map,
	method,
	nullable,
	num,
	obj,
	oneOf,
	opt,
	participant,
	type Schema,
	type Static,
	str,
	union,
	unknown,
	viewer,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "./board/limits.ts";
import { messages } from "./messages.ts";
import { canvasPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

const JsonObject = map(unknown() as Schema<JsonValue>);
export const ConnectMediaVariant = oneOf("preview", "original");
export type ConnectMediaVariant = Static<typeof ConnectMediaVariant>;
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
export const ConnectRunKind = oneOf("generation", "workflow");
export type ConnectRunKind = Static<typeof ConnectRunKind>;
export const ConnectRunState = oneOf("queued", "sent", "done", "failed", "cancelled");
export type ConnectRunState = Static<typeof ConnectRunState>;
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
export const ConnectWorkflowSummarySchema = obj({
	id: str(),
	name: str(),
	description: opt(str()),
	updatedAt: opt(str()),
	etag: opt(str()),
});
export type ConnectWorkflowSummary = Static<typeof ConnectWorkflowSummarySchema>;
export const ConnectWorkflowPortSchema = obj({
	name: str(),
	type: str(),
	description: opt(str()),
	required: opt(bool()),
	defaultValue: opt(unknown() as Schema<JsonValue>),
});
export type ConnectWorkflowPort = Static<typeof ConnectWorkflowPortSchema>;
export const ConnectWorkflowInterfaceSchema = obj({
	workflowId: str(),
	name: str(),
	description: opt(str()),
	etag: opt(str()),
	inputs: arr(ConnectWorkflowPortSchema),
	outputs: arr(ConnectWorkflowPortSchema),
});
export type ConnectWorkflowInterface = Static<typeof ConnectWorkflowInterfaceSchema>;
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
export const ConnectPreflightResultSchema = obj({
	ok: bool(),
	estimatedUsd: nullable(num()),
	currency: str(),
	warnings: arr(str()),
	errors: arr(str()),
	etag: opt(str()),
});
export type ConnectPreflightResult = Static<typeof ConnectPreflightResultSchema>;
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
	outputs: opt(JsonObject),
	error: nullable(str()),
	createdBy: str(),
	createdAt: EpochMs,
	sentAt: nullable(EpochMs),
	completedAt: nullable(EpochMs),
});
export type ConnectRun = Static<typeof ConnectRunSchema>;
export const ConnectProposalResultSchema = obj({
	requestId: nullable(str()),
	autoApproved: bool(),
	estimatedUsd: num(),
	run: opt(ConnectRunSchema),
});
export type ConnectProposalResult = Static<typeof ConnectProposalResultSchema>;

export const MAX_CARDS = 1_000;
export const MAX_CHANGES = 64;
export const MAX_POINTS = 2_048;
export const MAX_TEXT = 4_000;
export const MAX_IMAGE_BYTES = 512 * 1_024;
export const MAX_IMAGE_PIXELS = 16_777_216;
export const MAX_IMAGES_BYTES = 16 * 1_024 * 1_024;

export const Palette = oneOf("neutral", "yellow", "blue", "green", "pink", "purple");
export type Palette = Static<typeof Palette>;
export const CardId = str({ min: 1, max: 96 });
export type CardId = Static<typeof CardId>;
export const MediaStorage = oneOf("local", "nodetool");
export type MediaStorage = Static<typeof MediaStorage>;
export const MediaKind = oneOf("image", "video", "audio");
export type MediaKind = Static<typeof MediaKind>;
const unit = num({ min: 0, max: 1 });
/** Local coordinates scale with the card when a drawing is resized. */
export const Point = obj({ x: unit, y: unit });
export type Point = Static<typeof Point>;
const stroke = num({ min: 0.25, max: 64 });
const text = str({ max: MAX_TEXT });

export const CardBody = union([
	obj({ kind: lit("note"), text }),
	obj({ kind: lit("text"), text }),
	obj({ kind: lit("frame"), text }),
	obj({ kind: lit("ink"), points: arr(Point, { min: 2, max: MAX_POINTS }), width: stroke }),
	obj({ kind: lit("arrow"), from: Point, to: Point, width: stroke }),
	obj({
		kind: lit("image"),
		mediaId: CardId,
		alt: text,
		storage: opt(MediaStorage),
		mediaKind: opt(MediaKind),
	}),
]);
export type CardBody = Static<typeof CardBody>;

const coordinate = num({ min: MIN_COORDINATE, max: MAX_COORDINATE });
const extent = num({ min: MIN_EXTENT, max: MAX_EXTENT });
const layout = { x: coordinate, y: coordinate, width: extent, height: extent, color: Palette };
export const CardContent = obj({ ...layout, body: CardBody });
export type CardContent = Static<typeof CardContent>;
export const Card = obj({ ...layout, body: CardBody, id: CardId, z: int(), version: int({ min: 1 }) });
export type Card = Static<typeof Card>;

/** Version zero creates a new ID. A null card removes an existing version. */
export const CardChange = obj({ id: CardId, expectedVersion: int({ min: 0 }), card: nullable(CardContent) });
export type CardChange = Static<typeof CardChange>;
export const Changes = arr(CardChange, { min: 1, max: MAX_CHANGES });
export const Applied = obj({ cards: arr(Card) });
export type Applied = Static<typeof Applied>;
export const MAX_PAGE = 64;
export const readPageParams = { after: opt(int()), limit: opt(int({ min: 1, max: MAX_PAGE })) };
export const CardPage = obj({ cards: arr(Card), more: int({ min: 0 }), next: opt(int()) });
export type CardPage = Static<typeof CardPage>;

const src = str({ min: 1, max: 4 * Math.ceil(MAX_IMAGE_BYTES / 3) + 32 });
export const ImageInput = obj({ id: CardId, ...layout, alt: text, src });
export type ImageInput = Static<typeof ImageInput>;
export const ImageData = obj({ src });
export const MediaUrlResult = obj({ url: str(), storage: MediaStorage });
export type MediaUrlResult = Static<typeof MediaUrlResult>;

export const BoardGenerationInput = obj({
	mode: ConnectGeneratorMode,
	provider: str({ min: 1, max: 128 }),
	model: str({ min: 1, max: 256 }),
	prompt: opt(str({ max: 16_000 })),
	params: opt(JsonObject),
	referenceMediaIds: opt(arr(str({ min: 1, max: 128 }))),
	sourceMediaId: opt(str({ min: 1, max: 128 })),
	audioMediaId: opt(str({ min: 1, max: 128 })),
	maskMediaId: opt(str({ min: 1, max: 128 })),
	sessionId: opt(str({ min: 1, max: 128 })),
});
export type BoardGenerationInput = Static<typeof BoardGenerationInput>;

export const BoardWorkflowRunInput = obj({
	workflowId: str({ min: 1, max: 128 }),
	params: opt(JsonObject),
	mediaInputs: opt(map(str({ min: 1, max: 128 }))),
	sessionId: opt(str({ min: 1, max: 128 })),
});
export type BoardWorkflowRunInput = Static<typeof BoardWorkflowRunInput>;

export const BoardProposeRunInput = obj({
	kind: ConnectRunKind,
	summary: str({ min: 1, max: 500 }),
	generation: opt(BoardGenerationInput),
	workflow: opt(BoardWorkflowRunInput),
	sessionId: opt(str({ min: 1, max: 128 })),
});
export type BoardProposeRunInput = Static<typeof BoardProposeRunInput>;

export const CanvasView = canvasPlugin.view("board");
export const CanvasKind = canvasPlugin.thing("board", {
	version: 1,
	make: { atLeast: editor },
	input: obj({}),
	state: {
		cards: listOf(Card),
		canUndo: bool(),
		canRedo: bool(),
	},
	methods: {
		apply: method(obj({ changes: Changes }), Applied),
		importImage: method(ImageInput, Applied),
		readImage: method(obj({ mediaId: CardId }), ImageData),
		readMediaUrl: method(obj({ mediaId: CardId, variant: opt(ConnectMediaVariant) }), MediaUrlResult),
		readPage: method(obj(readPageParams), CardPage),
		undo: method(obj({}), Applied),
		redo: method(obj({}), Applied),
		connectStatus: method(obj({}), ConnectStatusSchema),
		listRuns: method(obj({ limit: opt(int({ min: 1, max: 50 })) }), obj({ runs: arr(ConnectRunSchema) })),
		issueUploadUrl: method(obj({}), obj({ url: str(), expiresAt: EpochMs })),
		listModels: method(obj({ mode: ConnectGeneratorMode }), obj({ models: arr(ConnectModelInfoSchema) })),
		listWorkflows: method(
			obj({ limit: opt(int({ min: 1, max: 200 })), cursor: opt(str({ min: 1, max: 256 })) }),
			obj({ workflows: arr(ConnectWorkflowSummarySchema), next: nullable(str()) }),
		),
		workflowInterface: method(obj({ workflowId: str({ min: 1, max: 128 }) }), ConnectWorkflowInterfaceSchema),
		estimateCost: method(
			obj({
				provider: str({ min: 1, max: 128 }),
				model: str({ min: 1, max: 256 }),
				mode: opt(ConnectGeneratorMode),
				params: opt(JsonObject),
			}),
			ConnectCostEstimateSchema,
		),
		preflightWorkflow: method(
			obj({
				workflowId: str({ min: 1, max: 128 }),
				params: opt(JsonObject),
				mediaInputs: opt(map(str({ min: 1, max: 128 }))),
			}),
			ConnectPreflightResultSchema,
		),
		startGeneration: method(BoardGenerationInput, ConnectRunSchema),
		startWorkflowRun: method(BoardWorkflowRunInput, ConnectRunSchema),
		proposeRun: method(BoardProposeRunInput, ConnectProposalResultSchema),
		cancelRun: method(obj({ runId: str({ min: 1, max: 128 }) }), ConnectRunSchema),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["cards", "canUndo", "canRedo", "readImage", "readMediaUrl", "readPage", "connectStatus", "listRuns"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: [
				"read",
				"apply",
				"importImage",
				"undo",
				"redo",
				"issueUploadUrl",
				"listModels",
				"listWorkflows",
				"workflowInterface",
				"estimateCost",
				"preflightWorkflow",
				"startGeneration",
				"startWorkflowRun",
				"proposeRun",
				"cancelRun",
			],
			atLeast: participant,
		},
	},
});
export type CanvasId = IdOf<typeof CanvasKind>;
export const CanvasId = str<CanvasId>();
