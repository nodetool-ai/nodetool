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
import { messages } from "./messages.ts";
import { sketchPlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const WIDTH = 1280;
export const HEIGHT = 960;
export const MAX_LAYERS = 12;
export const MAX_SIZE = 160;
export const MAX_NAME = 64;
export const MAX_POINTS = 1024;
export const MAX_BATCH = 16;
export const MAX_PAGE = 8;
export const MAX_IMAGE_BYTES = 768 * 1024;
export const LayerNumber = int({ min: 0 });
export const Revision = int({ min: 0 });
export const StrokeId = str({ min: 1, max: 64 });
const name = str({ min: 1, max: MAX_NAME });
const percent = int({ min: 1, max: 100 });

export const Point = obj({
	x: int({ min: 0, max: WIDTH - 1 }),
	y: int({ min: 0, max: HEIGHT - 1 }),
	pressure: opt(percent),
});
export type Point = Static<typeof Point>;

export const Ink = obj({
	tool: oneOf("brush", "pencil", "eraser"),
	size: int({ min: 1, max: MAX_SIZE }),
	color: str({ min: 7, max: 7, pattern: "^#[a-fA-F0-9]{6}$" }),
	opacity: percent,
	points: arr(Point, { min: 1, max: MAX_POINTS }),
});
export type Ink = Static<typeof Ink>;
export const Draw = obj({ id: StrokeId, layer: LayerNumber, ink: Ink });
export type Draw = Static<typeof Draw>;
export const Stroke = obj({ id: StrokeId, layer: LayerNumber, ink: Ink, order: int() });
export type Stroke = Static<typeof Stroke>;

export const layerFields = { id: LayerNumber, name, visible: bool(), opacity: percent, image: bool() };
export const Layer = obj({ ...layerFields, strokes: int({ min: 0 }) });
export type Layer = Static<typeof Layer>;
export const Paper = obj({ revision: Revision, layers: arr(Layer, { min: 1, max: MAX_LAYERS }) });
export type Paper = Static<typeof Paper>;

const layer = LayerNumber;
export const Change = union([
	obj({ op: lit("paint"), layer, strokes: arr(Ink, { min: 1, max: MAX_BATCH }) }),
	obj({ op: lit("add"), name }),
	obj({ op: lit("rename"), layer, name }),
	obj({ op: lit("visibility"), layer, visible: bool() }),
	obj({ op: lit("opacity"), layer, opacity: percent }),
	obj({ op: lit("move"), layer, direction: oneOf("up", "down") }),
	obj({ op: lit("remove"), layer }),
]);
export type Change = Static<typeof Change>;

const src = str({ min: 1, max: Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 22 });
const JsonObjectSchema = map(unknown() as Schema<JsonValue>);
const SketchTokenLasts = oneOf("once", "hour", "day");
const SketchGeneratorMode = oneOf(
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
const SketchConnectStatusSchema = obj({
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
const SketchModelInfoSchema = obj({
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
const SketchCostEstimateSchema = obj({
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
const SketchRunSchema = obj({
	runId: str(),
	connectionId: str(),
	workspace: WorkspaceId,
	thing: str(),
	sessionId: nullable(str()),
	kind: oneOf("generation", "workflow"),
	state: oneOf("queued", "sent", "done", "failed", "cancelled"),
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
export const ImageInput = obj({
	expectedRevision: Revision,
	name,
	src: opt(src),
	mediaId: opt(str({ min: 1, max: 128 })),
});
export type ImageInput = Static<typeof ImageInput>;
export const ImageData = obj({ src });
export const GenerateLayerInput = obj({
	expectedRevision: Revision,
	name: opt(name),
	mode: oneOf("image", "image_edit", "inpaint"),
	provider: str({ min: 1, max: 128 }),
	model: str({ min: 1, max: 256 }),
	prompt: str({ min: 1, max: 16_000 }),
	sourceMediaId: opt(str({ min: 1, max: 128 })),
	maskMediaId: opt(str({ min: 1, max: 128 })),
	propose: opt(bool()),
	sessionId: opt(str({ min: 1, max: 128 })),
});
export type GenerateLayerInput = Static<typeof GenerateLayerInput>;
export const GenerateLayerResult = obj({
	paper: opt(Paper),
	run: opt(SketchRunSchema),
	requestId: nullable(str()),
	autoApproved: bool(),
	estimatedUsd: num(),
});
export type GenerateLayerResult = Static<typeof GenerateLayerResult>;
export const pageParams = { after: opt(int({ min: 0 })), limit: opt(int({ min: 1, max: MAX_PAGE })) };
export const Page = obj({ paper: Paper, strokes: arr(Stroke), next: opt(int()) });
export type Page = Static<typeof Page>;

export const SketchView = sketchPlugin.view("paper");
export const SketchKind = sketchPlugin.thing("drawing", {
	version: 1,
	make: { atLeast: editor },
	input: obj({}),
	state: { paper: Paper, strokes: listOf(Stroke), canUndo: bool(), canRedo: bool() },
	methods: {
		readPage: method(obj(pageParams), Page),
		readImage: method(obj({ layer }), ImageData),
		// A live pen can append to a visible layer without waiting for earlier strokes.
		draw: method(Draw, Paper),
		apply: method(obj({ expectedRevision: Revision, change: Change }), Paper),
		importImage: method(ImageInput, Paper),
		undo: method(obj({ expectedRevision: Revision }), Paper),
		redo: method(obj({ expectedRevision: Revision }), Paper),
		connectStatus: method(obj({}), SketchConnectStatusSchema),
		issueUploadUrl: method(obj({ lasts: opt(SketchTokenLasts) }), obj({ url: str(), expiresAt: EpochMs })),
		listModels: method(obj({ mode: SketchGeneratorMode }), obj({ models: arr(SketchModelInfoSchema) })),
		estimateCost: method(
			obj({
				provider: str({ min: 1, max: 128 }),
				model: str({ min: 1, max: 256 }),
				mode: opt(SketchGeneratorMode),
				params: opt(JsonObjectSchema),
			}),
			SketchCostEstimateSchema,
		),
		generateLayer: method(GenerateLayerInput, GenerateLayerResult),
		listRuns: method(obj({ limit: opt(int({ min: 1, max: 50 })) }), obj({ runs: arr(SketchRunSchema) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["paper", "strokes", "canUndo", "canRedo", "readImage", "readPage", "connectStatus", "listRuns"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: [
				"read",
				"draw",
				"apply",
				"importImage",
				"undo",
				"redo",
				"issueUploadUrl",
				"listModels",
				"estimateCost",
				"generateLayer",
			],
			atLeast: participant,
		},
	},
});
export type SketchId = IdOf<typeof SketchKind>;
export const SketchId = str<SketchId>();
