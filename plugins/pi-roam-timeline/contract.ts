import {
	arr,
	bool,
	bytes,
	EpochMs,
	editor,
	type IdOf,
	int,
	type JsonValue,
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
import { timelinePlugin } from "./plugin.ts";

export { messages } from "./messages.ts";

export const MAX_TRACKS = 12;
export const MAX_CLIPS = 256;
export const MAX_TEXT = 512;
export const MAX_NAME = 100;
export const MAX_MS = 3_600_000;
export const MIN_CLIP_MS = 100;
export const MAX_EDITS = 32;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_NODETOOL_FILE_BYTES = 2 * 1024 * 1024 * 1024;
export const MAX_MEDIA_BYTES = 64 * 1024 * 1024;
export const MEDIA_CHUNK_BYTES = 512 * 1024;
export const MAX_MEDIA_CHUNKS = Math.ceil(MAX_FILE_BYTES / MEDIA_CHUNK_BYTES);

const Id = str({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });
const Time = int({ min: 0, max: MAX_MS });
const Duration = int({ min: MIN_CLIP_MS, max: MAX_MS });
const Name = str({ min: 1, max: MAX_NAME });
const Text = str({ min: 1, max: MAX_TEXT });
const Position = oneOf("top", "center", "bottom");
const TrackType = oneOf("video", "overlay", "audio");
const JsonObject = map(unknown() as Schema<JsonValue>);
export const MediaStorage = oneOf("local", "nodetool");
export type MediaStorage = Static<typeof MediaStorage>;
export const Track = obj({ id: Id, type: TrackType, name: str({ max: MAX_NAME }), visible: bool() });
export type Track = Static<typeof Track>;

const timing = { id: Id, trackId: Id, startMs: Time, durationMs: Duration };
const Media = obj({
	kind: oneOf("image", "video", "audio"),
	mediaId: Id,
	name: Name,
	inPointMs: Time,
	sourceDurationMs: Time,
	byteLength: int({ min: 1, max: MAX_NODETOOL_FILE_BYTES }),
	storage: opt(MediaStorage),
	assetRef: opt(str({ min: 1, max: 128 })),
});
export type Media = Static<typeof Media>;
export const Clip = obj({
	...timing,
	body: union([obj({ kind: lit("text"), text: Text, position: Position }), Media]),
});
export type Clip = Static<typeof Clip>;

const tracks = arr(Track, { min: 3, max: MAX_TRACKS });
const clips = arr(Clip, { max: MAX_CLIPS });
const revision = int({ min: 0 });
export const Cut = obj({ tracks, clips });
export type Cut = Static<typeof Cut>;
export const Sequence = obj({ revision, tracks, clips });
export type Sequence = Static<typeof Sequence>;

export const Edit = union([
	obj({ op: lit("addText"), ...timing, text: Text, position: opt(Position) }),
	obj({
		op: lit("update"),
		id: Id,
		trackId: opt(Id),
		startMs: opt(Time),
		durationMs: opt(Duration),
		inPointMs: opt(Time),
		text: opt(Text),
		position: opt(Position),
		name: opt(Name),
	}),
	obj({ op: lit("split"), id: Id, atMs: Time, rightId: Id }),
	obj({ op: lit("duplicate"), id: Id, copyId: Id, startMs: Time, trackId: opt(Id) }),
	obj({ op: lit("delete"), id: Id }),
	obj({ op: lit("addTrack"), id: Id, type: TrackType, name: Name }),
	obj({ op: lit("updateTrack"), id: Id, visible: opt(bool()), name: opt(Name) }),
	obj({ op: lit("deleteTrack"), id: Id }),
]);
export type Edit = Static<typeof Edit>;
export const editArgs = { expectedRevision: revision, edits: arr(Edit, { min: 1, max: MAX_EDITS }) };
export const Revision = obj({ revision });
export const Step = obj({ expectedRevision: revision });
export const FORMATS = [
	"image/png",
	"video/mp4",
	"video/webm",
	"audio/mpeg",
	"audio/wav",
	"audio/mp4",
	"audio/webm",
	"audio/ogg",
] as const;
const Mime = oneOf(...FORMATS);
export const MediaData = obj({
	mime: Mime,
	data: bytes({ min: 1, max: MAX_FILE_BYTES }),
	totalBytes: opt(int({ min: 1, max: MAX_FILE_BYTES })),
});
export type MediaData = Static<typeof MediaData>;
export const MediaChunk = obj({
	uploadId: Id,
	index: int({ min: 0, max: MAX_MEDIA_CHUNKS - 1 }),
	total: int({ min: 1, max: MAX_MEDIA_CHUNKS }),
	data: bytes({ min: 1, max: MEDIA_CHUNK_BYTES }),
});
export type MediaChunk = Static<typeof MediaChunk>;
export const ImportMedia = obj({
	expectedRevision: revision,
	...timing,
	name: Name,
	mime: Mime,
	data: opt(bytes({ min: 1, max: MAX_FILE_BYTES })),
	uploadId: opt(Id),
});
export type ImportMedia = Static<typeof ImportMedia>;
export type PreparedMedia = Omit<ImportMedia, "data" | "uploadId"> & { data: Uint8Array };
export const ReadMediaArgs = obj({
	mediaId: Id,
	offset: opt(int({ min: 0, max: MAX_FILE_BYTES })),
	length: opt(int({ min: 1, max: MEDIA_CHUNK_BYTES })),
});

export const ImportNodeToolMedia = obj({
	expectedRevision: revision,
	...timing,
	name: Name,
	kind: oneOf("image", "video", "audio"),
	assetRef: str({ min: 1, max: 128 }),
	byteLength: int({ min: 1, max: MAX_NODETOOL_FILE_BYTES }),
});
export type ImportNodeToolMedia = Static<typeof ImportNodeToolMedia>;

const MediaVariant = oneOf("preview", "original");
const GeneratorMode = oneOf(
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
const RunKind = oneOf("generation", "workflow");
const RunState = oneOf("queued", "sent", "done", "failed", "cancelled");

const ConnectStatusSchema = obj({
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

const ConnectModelInfoSchema = obj({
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

const ConnectCostEstimateSchema = obj({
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

const ConnectRunSchema = obj({
	runId: str(),
	connectionId: str(),
	workspace: WorkspaceId,
	thing: str(),
	sessionId: nullable(str()),
	kind: RunKind,
	state: RunState,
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

export const GenerateClipArgs = obj({
	mode: GeneratorMode,
	provider: str({ min: 1, max: 128 }),
	model: str({ min: 1, max: 256 }),
	prompt: str({ min: 1, max: 16_000 }),
	params: opt(JsonObject),
});
export type GenerateClipArgs = Static<typeof GenerateClipArgs>;

export const GenerateClipResult = obj({
	run: opt(ConnectRunSchema),
	requestId: nullable(str()),
	autoApproved: bool(),
	estimatedUsd: num(),
});
export type GenerateClipResult = Static<typeof GenerateClipResult>;

export const SignedUrlResult = obj({
	url: str(),
	expiresAt: int(),
});

export const TimelineView = timelinePlugin.view("editor");
export const TimelineKind = timelinePlugin.thing("sequence", {
	version: 1,
	make: { atLeast: editor },
	input: obj({}),
	state: { sequence: Sequence, canUndo: bool(), canRedo: bool() },
	methods: {
		apply: method(obj(editArgs), Revision),
		uploadMediaChunk: method(MediaChunk, obj({ received: int() })),
		importMedia: method(ImportMedia, Revision),
		importNodeToolMedia: method(ImportNodeToolMedia, Revision),
		readMedia: method(ReadMediaArgs, MediaData),
		undo: method(Step, Revision),
		redo: method(Step, Revision),
		connectStatus: method(obj({}), ConnectStatusSchema),
		issueUploadUrl: method(obj({}), SignedUrlResult),
		issueMediaUrl: method(obj({ mediaId: Id, variant: opt(MediaVariant) }), SignedUrlResult),
		ensureProject: method(obj({ name: opt(Name) }), obj({ projectId: str(), created: bool() })),
		listModels: method(obj({ mode: GeneratorMode }), obj({ models: arr(ConnectModelInfoSchema) })),
		estimateCost: method(
			obj({
				provider: str({ min: 1, max: 128 }),
				model: str({ min: 1, max: 256 }),
				mode: opt(GeneratorMode),
				params: opt(JsonObject),
			}),
			ConnectCostEstimateSchema,
		),
		generateClip: method(GenerateClipArgs, GenerateClipResult),
		listRuns: method(obj({ limit: opt(int({ min: 1, max: 50 })) }), obj({ runs: arr(ConnectRunSchema) })),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["sequence", "canUndo", "canRedo", "readMedia", "connectStatus", "issueMediaUrl", "listRuns"],
			atLeast: viewer,
		},
		edit: {
			label: messages.message("tickEdit"),
			gives: [
				"read",
				"apply",
				"uploadMediaChunk",
				"importMedia",
				"importNodeToolMedia",
				"undo",
				"redo",
				"issueUploadUrl",
				"ensureProject",
				"listModels",
				"estimateCost",
				"generateClip",
			],
			atLeast: participant,
		},
	},
});
export type TimelineId = IdOf<typeof TimelineKind>;
export const TimelineId = str<TimelineId>();
