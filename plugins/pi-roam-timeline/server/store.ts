import { Buffer } from "node:buffer";
import {
	arr,
	eq,
	evolveTable,
	type FacetHost,
	int,
	invalid,
	json,
	lit,
	method,
	nullable,
	obj,
	oneOf,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	type Static,
	str,
	type Tx,
	union,
} from "@earendil-works/pi-roam/v1";
import { changeJournal, emptyJournal, type Journal } from "@nodetool-ai/pi-roam-shared/history.ts";
import { createTimeOrderedUuid, mediaTypeForContentType } from "@nodetool-ai/timeline-core/defaults";
import {
	Cut,
	type Edit,
	editArgs,
	FORMATS,
	ImportMedia,
	ImportNodeToolMedia,
	MAX_CLIPS,
	MAX_FILE_BYTES,
	MAX_MS,
	MAX_NAME,
	MAX_TEXT,
	MAX_TRACKS,
	MEDIA_CHUNK_BYTES,
	MediaChunk,
	MediaData,
	MIN_CLIP_MS,
	Revision,
	Sequence,
	TimelineId,
	Track,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { timelinePlugin } from "../plugin.ts";
import { applyEdits, type EditError, emptyCut, InvalidEdit, insertMedia } from "../sequence/edit.ts";
import { fitMedia, retained, validContainer } from "./media.ts";

const Entry = obj({ actor: str(), document: Cut });
const JournalData = obj({ revision: int(), document: Cut, undo: arr(Entry), redo: arr(Entry) });
const Current = obj({ sequence: Sequence, undo: nullable(str()), redo: nullable(str()) });
const Timeline = obj({ timeline: TimelineId });
const writer = { timeline: TimelineId, actor: str() };

const UPLOAD_TTL_MS = 5 * 60 * 1000;
const MAX_STAGED_UPLOADS = 16;
const MAX_UPLOADS_PER_TIMELINE = 4;

interface StagedUpload {
	readonly timeline: TimelineId;
	readonly total: number;
	readonly chunks: Map<number, Uint8Array>;
	bytes: number;
	updatedAt: number;
}

export const Store = timelinePlugin.local("store", {
	version: 1,
	params: {},
	members: {
		current: queries(Current, { ofTimeline: Timeline }),
		apply: method(obj({ ...writer, ...editArgs }), Revision),
		step: method(obj({ ...writer, expectedRevision: int(), direction: oneOf("undo", "redo") }), Revision),
		uploadChunk: method(obj({ ...writer, chunk: MediaChunk }), obj({ received: int() })),
		importMedia: method(obj({ ...writer, file: ImportMedia }), Revision),
		importNodeToolMedia: method(obj({ ...writer, file: ImportNodeToolMedia }), Revision),
		readMedia: method(
			obj({
				timeline: TimelineId,
				mediaId: str(),
				offset: opt(int({ min: 0, max: MAX_FILE_BYTES })),
				length: opt(int({ min: 1, max: MEDIA_CHUNK_BYTES })),
			}),
			MediaData,
		),
		getAssetRef: method(obj({ timeline: TimelineId, mediaId: str() }), obj({ assetRef: str() })),
		drop: method(Timeline),
	},
});

const v1Id = str({ min: 1, max: 64, pattern: "^[A-Za-z0-9_-]+$" });
const v1Time = int({ min: 0, max: MAX_MS });
const v1Duration = int({ min: MIN_CLIP_MS, max: MAX_MS });
const v1Media = obj({
	kind: oneOf("image", "video", "audio"),
	mediaId: v1Id,
	name: str({ min: 1, max: MAX_NAME }),
	inPointMs: v1Time,
	sourceDurationMs: v1Time,
	byteLength: int({ min: 1, max: MAX_FILE_BYTES }),
});
const v1Clip = obj({
	id: v1Id,
	trackId: v1Id,
	startMs: v1Time,
	durationMs: v1Duration,
	body: union([
		obj({ kind: lit("text"), text: str({ min: 1, max: MAX_TEXT }), position: oneOf("top", "center", "bottom") }),
		v1Media,
	]),
});
const CutV1 = obj({ tracks: arr(Track, { min: 3, max: MAX_TRACKS }), clips: arr(v1Clip, { max: MAX_CLIPS }) });
const EntryV1 = obj({ actor: str(), document: CutV1 });
const JournalDataV1 = obj({ revision: int(), document: CutV1, undo: arr(EntryV1), redo: arr(EntryV1) });

const SequencesV1 = timelinePlugin.table("sequences", {
	version: 1,
	columns: { timeline: TimelineId, journal: json(JournalDataV1, { version: 1 }) },
	key: ["timeline"],
});
const Sequences = evolveTable(SequencesV1, (t) =>
	t.json("journal", json(JournalData, { version: 2, migrate: (old) => old as Static<typeof JournalData> })),
);
const Files = timelinePlugin.table("files", {
	version: 1,
	columns: { timeline: TimelineId, mediaId: str(), mime: json(oneOf(...FORMATS), { version: 1 }), base64: str() },
	key: ["timeline", "mediaId"],
});

type Action =
	| { kind: "edit"; edits: Edit[] }
	| { kind: "import"; file: Omit<ImportMedia, "data" | "uploadId"> & { data: Uint8Array } }
	| { kind: "importNodeTool"; file: ImportNodeToolMedia }
	| { kind: "undo" | "redo" };

function problem(reason: EditError | "badFile" | "tooBig" | "mediaFull" | "changed") {
	return invalid("args", `Timeline edit refused: ${reason}`, { message: messages.message(reason) });
}

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(Store, (_params, self) => {
		const sequences = self.table(Sequences);
		const files = self.table(Files);
		const uploads = new Map<string, StagedUpload>();

		function uploadKey(timeline: TimelineId, actor: string, uploadId: string): string {
			return `${timeline}:${actor}:${uploadId}`;
		}

		function pruneUploads(now = Date.now()) {
			for (const [key, entry] of uploads) {
				if (now - entry.updatedAt > UPLOAD_TTL_MS) {
					uploads.delete(key);
				}
			}
		}

		function stageChunk(timeline: TimelineId, actor: string, chunk: MediaChunk): { received: number } {
			const now = Date.now();
			pruneUploads(now);
			if (chunk.index >= chunk.total || chunk.data.byteLength === 0 || chunk.data.byteLength > MEDIA_CHUNK_BYTES) {
				throw problem("badFile");
			}
			const key = uploadKey(timeline, actor, chunk.uploadId);
			let entry = uploads.get(key);
			if (!entry) {
				let forTimeline = 0;
				for (const existing of uploads.values()) {
					if (existing.timeline === timeline) {
						forTimeline++;
					}
				}
				if (uploads.size >= MAX_STAGED_UPLOADS || forTimeline >= MAX_UPLOADS_PER_TIMELINE) {
					throw problem("tooBig");
				}
				entry = { timeline, total: chunk.total, chunks: new Map(), bytes: 0, updatedAt: now };
				uploads.set(key, entry);
			} else if (entry.total !== chunk.total) {
				throw problem("badFile");
			}
			const previous = entry.chunks.get(chunk.index)?.byteLength ?? 0;
			const nextBytes = entry.bytes - previous + chunk.data.byteLength;
			if (nextBytes > MAX_FILE_BYTES) {
				uploads.delete(key);
				throw problem("tooBig");
			}
			entry.chunks.set(chunk.index, new Uint8Array(chunk.data));
			entry.bytes = nextBytes;
			entry.updatedAt = now;
			return { received: entry.chunks.size };
		}

		function consumeUpload(timeline: TimelineId, actor: string, file: ImportMedia): Uint8Array {
			const hasInline = file.data !== undefined;
			const hasUpload = file.uploadId !== undefined;
			if (hasInline === hasUpload) {
				throw problem("badFile");
			}
			if (file.data) {
				return file.data;
			}
			pruneUploads();
			const key = uploadKey(timeline, actor, file.uploadId!);
			const entry = uploads.get(key);
			uploads.delete(key);
			if (!entry || entry.chunks.size !== entry.total || entry.bytes < 1 || entry.bytes > MAX_FILE_BYTES) {
				throw problem("badFile");
			}
			const assembled = new Uint8Array(entry.bytes);
			let offset = 0;
			for (let index = 0; index < entry.total; index++) {
				const part = entry.chunks.get(index);
				if (!part) {
					throw problem("badFile");
				}
				assembled.set(part, offset);
				offset += part.byteLength;
			}
			return assembled;
		}

		async function change(tx: Tx, timeline: TimelineId, actor: string, expected: number, action: Action) {
			const previous = (await tx.get(sequences, { timeline }))?.journal ?? emptyJournal(emptyCut());
			if (previous.revision !== expected) {
				throw problem("changed");
			}
			function plan() {
				if (action.kind === "edit") {
					return { kind: "edit", document: applyEdits(previous.document, action.edits) } as const;
				}
				if (action.kind === "importNodeTool") {
					const { id, trackId, durationMs, startMs, name, kind, assetRef, byteLength } = action.file;
					const mediaId = createTimeOrderedUuid();
					const document = insertMedia(previous.document, {
						id,
						trackId,
						durationMs,
						startMs,
						body: {
							kind,
							mediaId,
							name,
							inPointMs: 0,
							sourceDurationMs: kind === "image" ? 0 : durationMs,
							byteLength,
							storage: "nodetool",
							assetRef,
						},
					});
					return { kind: "edit", document } as const;
				}
				if (action.kind !== "import") {
					return action;
				}
				const { id, trackId, durationMs, startMs, name, mime, data } = action.file;
				const kind = mediaTypeForContentType(mime);
				if (!kind || !validContainer({ mime, data })) {
					throw problem("badFile");
				}
				const mediaId = createTimeOrderedUuid();
				const document = insertMedia(previous.document, {
					id,
					trackId,
					durationMs,
					startMs,
					body: {
						kind,
						mediaId,
						name,
						inPointMs: 0,
						sourceDurationMs: kind === "image" ? 0 : durationMs,
						byteLength: data.byteLength,
						storage: "local",
					},
				});
				tx.put(files, { timeline, mediaId, mime, base64: Buffer.from(data).toString("base64") });
				return { kind: "edit", document } as const;
			}
			let next: Journal<Cut> | undefined;
			try {
				const result = changeJournal(previous, actor, expected, plan());
				if (!result.ok) {
					throw problem(result.reason);
				}
				next = action.kind === "import" ? fitMedia(result.journal) : result.journal;
			} catch (error) {
				if (error instanceof InvalidEdit) {
					throw problem(error.reason);
				}
				throw error;
			}
			if (!next) {
				throw problem("mediaFull");
			}
			if (next !== previous) {
				const keep = retained(next);
				for (const mediaId of retained(previous).keys()) {
					if (!keep.has(mediaId)) {
						tx.delete(files, { timeline, mediaId });
					}
				}
				tx.put(sequences, { timeline, journal: next });
			}
			return { revision: next.revision };
		}

		return {
			current: self.queries(
				sequences,
				{
					reads: ["journal"],
					map: ({ journal }) => ({
						sequence: { revision: journal.revision, ...journal.document },
						undo: journal.undo.at(-1)?.actor ?? null,
						redo: journal.redo.at(-1)?.actor ?? null,
					}),
				},
				{
					ofTimeline: ({ timeline }: { timeline: TimelineId }) =>
						query(Sequences).where((row) => eq(row.timeline, timeline)),
				},
			),
			apply: ({ timeline, actor, expectedRevision, edits }, ctx) =>
				self.tx((tx) => change(tx, timeline, actor, expectedRevision, { kind: "edit", edits }), ctx),
			step: ({ timeline, actor, expectedRevision, direction }, ctx) =>
				self.tx((tx) => change(tx, timeline, actor, expectedRevision, { kind: direction }), ctx),
			uploadChunk: async ({ timeline, actor, chunk }) => stageChunk(timeline, actor, chunk),
			importMedia: ({ timeline, actor, file }, ctx) => {
				const data = consumeUpload(timeline, actor, file);
				const { data: _inline, uploadId: _staged, ...meta } = file;
				return self.tx(
					(tx) => change(tx, timeline, actor, file.expectedRevision, { kind: "import", file: { ...meta, data } }),
					ctx,
				);
			},
			importNodeToolMedia: ({ timeline, actor, file }, ctx) =>
				self.tx((tx) => change(tx, timeline, actor, file.expectedRevision, { kind: "importNodeTool", file }), ctx),
			getAssetRef: ({ timeline, mediaId }, ctx) =>
				self.tx(async (tx) => {
					const sequence = await tx.get(sequences, { timeline });
					const clip = sequence?.journal.document.clips.find(
						({ body }) => body.kind !== "text" && body.mediaId === mediaId,
					);
					if (!clip || clip.body.kind === "text" || clip.body.storage !== "nodetool" || !clip.body.assetRef) {
						throw problem("missing");
					}
					return { assetRef: clip.body.assetRef };
				}, ctx),
			readMedia: ({ timeline, mediaId, offset, length }, ctx) =>
				self.tx(async (tx) => {
					const sequence = await tx.get(sequences, { timeline });
					if (
						!sequence?.journal.document.clips.some(({ body }) => body.kind !== "text" && body.mediaId === mediaId)
					) {
						throw problem("missing");
					}
					const file = await tx.get(files, { timeline, mediaId });
					if (!file) {
						throw problem("missing");
					}
					const full = Buffer.from(file.base64, "base64");
					if (offset !== undefined || length !== undefined) {
						const start = offset ?? 0;
						const size = length ?? MEDIA_CHUNK_BYTES;
						if (start >= full.byteLength) {
							throw problem("invalid");
						}
						return {
							mime: file.mime,
							data: full.subarray(start, Math.min(full.byteLength, start + size)),
							totalBytes: full.byteLength,
						};
					}
					return { mime: file.mime, data: full, totalBytes: full.byteLength };
				}, ctx),
			drop: ({ timeline }, ctx) => {
				for (const [key, entry] of uploads) {
					if (entry.timeline === timeline) {
						uploads.delete(key);
					}
				}
				return self.tx((tx) => {
					tx.deleteWhere(files, (row) => eq(row.timeline, timeline));
					tx.delete(sequences, { timeline });
					return null;
				}, ctx);
			},
		};
	});
}
