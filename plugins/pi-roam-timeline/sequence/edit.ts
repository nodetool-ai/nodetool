import { clipFitsTrack, trackTypeForMediaType } from "@nodetool-ai/timeline-core/defaults";
import { type Clip, type Cut, type Edit, MAX_CLIPS, MAX_MS, MAX_TRACKS, MIN_CLIP_MS, type Track } from "../contract.ts";

export function emptyCut(): Cut {
	return {
		tracks: [
			{ id: "titles", type: "overlay", name: "", visible: true },
			{ id: "picture", type: "video", name: "", visible: true },
			{ id: "audio", type: "audio", name: "", visible: true },
		],
		clips: [],
	};
}

export type EditError = "missing" | "invalid" | "overlap" | "tooLarge" | "trackInUse" | "lastTrack" | "sourceRange";

export class InvalidEdit extends Error {
	readonly reason: EditError;

	constructor(reason: EditError) {
		super(reason);
		this.name = "InvalidEdit";
		this.reason = reason;
	}
}

export function clipEnd(clip: Clip): number {
	return clip.startMs + clip.durationMs;
}

export function durationOf(cut: Cut): number {
	return cut.clips.reduce((end, clip) => Math.max(end, clipEnd(clip)), 0);
}

export function trackType(kind: Clip["body"]["kind"]): Track["type"] {
	return kind === "text" ? "overlay" : trackTypeForMediaType(kind);
}

function validate(cut: Cut): Cut {
	if (cut.tracks.length > MAX_TRACKS || cut.clips.length > MAX_CLIPS) {
		throw new InvalidEdit("tooLarge");
	}
	const tracks = new Map(cut.tracks.map((track) => [track.id, track]));
	const ends = new Map<string, number>();
	const ids = new Set<string>();
	for (const clip of cut.clips) {
		const { id, trackId, startMs, durationMs, body } = clip;
		const track = tracks.get(trackId);
		if (
			!track ||
			!clipFitsTrack(body.kind, track.type) ||
			trackType(body.kind) !== track.type ||
			ids.has(id) ||
			startMs < 0 ||
			durationMs < MIN_CLIP_MS ||
			clipEnd(clip) > MAX_MS ||
			!(body.kind === "text" ? body.text : body.name).trim()
		) {
			throw new InvalidEdit("invalid");
		}
		if (body.kind === "audio" || body.kind === "video") {
			if (body.inPointMs + durationMs > body.sourceDurationMs) {
				throw new InvalidEdit("sourceRange");
			}
		}
		if (startMs < (ends.get(trackId) ?? 0)) {
			throw new InvalidEdit("overlap");
		}
		ids.add(id);
		ends.set(trackId, clipEnd(clip));
	}
	return cut;
}

function updateClip(clip: Clip, edit: Extract<Edit, { op: "update" }>): Clip {
	const { body } = clip;
	const updated = {
		id: clip.id,
		trackId: edit.trackId ?? clip.trackId,
		startMs: edit.startMs ?? clip.startMs,
		durationMs: edit.durationMs ?? clip.durationMs,
	};
	if (body.kind === "text") {
		if (edit.name !== undefined || edit.inPointMs !== undefined) {
			throw new InvalidEdit("invalid");
		}
		return { ...updated, body: { ...body, text: edit.text ?? body.text, position: edit.position ?? body.position } };
	}
	if (
		edit.text !== undefined ||
		edit.position !== undefined ||
		(body.kind === "image" && edit.inPointMs !== undefined)
	) {
		throw new InvalidEdit("invalid");
	}
	return { ...updated, body: { ...body, name: edit.name ?? body.name, inPointMs: edit.inPointMs ?? body.inPointMs } };
}

function editTrack(
	tracks: Track[],
	clips: Clip[],
	edit: Extract<Edit, { op: "addTrack" | "updateTrack" | "deleteTrack" }>,
): void {
	const index = tracks.findIndex(({ id }) => id === edit.id);
	if (edit.op === "addTrack") {
		if (index !== -1 || !edit.name.trim()) {
			throw new InvalidEdit("invalid");
		}
		// Lower track indices are painted on top in NodeTool.
		const first = tracks.findIndex(({ type }) => type === edit.type);
		tracks.splice(first, 0, { id: edit.id, name: edit.name, type: edit.type, visible: true });
		return;
	}
	if (index === -1) {
		throw new InvalidEdit("missing");
	}
	const track = tracks[index];
	if (edit.op === "updateTrack") {
		if (edit.name !== undefined && !edit.name.trim()) {
			throw new InvalidEdit("invalid");
		}
		tracks[index] = { ...track, name: edit.name ?? track.name, visible: edit.visible ?? track.visible };
		return;
	}
	if (clips.some(({ trackId }) => trackId === track.id)) {
		throw new InvalidEdit("trackInUse");
	}
	if (!tracks.some(({ id, type }) => id !== track.id && type === track.type)) {
		throw new InvalidEdit("lastTrack");
	}
	tracks.splice(index, 1);
}

/** Only an import can introduce media. Splits and duplicates share the immutable source. */
export function insertMedia(cut: Cut, clip: Clip): Cut {
	return validate({ tracks: cut.tracks, clips: [...cut.clips, clip].sort((a, b) => a.startMs - b.startMs) });
}

/** Check collisions at the end so a batch can swap two adjacent clips without trimming either. */
export function applyEdits(cut: Cut, edits: readonly Edit[]): Cut {
	const tracks = [...cut.tracks];
	const clips = [...cut.clips];
	for (const edit of edits) {
		if (edit.op === "addTrack" || edit.op === "updateTrack" || edit.op === "deleteTrack") {
			editTrack(tracks, clips, edit);
			continue;
		}
		if (edit.op === "addText") {
			const { id, trackId, startMs, durationMs, text, position = "center" } = edit;
			clips.push({ id, trackId, startMs, durationMs, body: { kind: "text", text, position } });
			continue;
		}
		const index = clips.findIndex(({ id }) => id === edit.id);
		const clip = clips[index];
		if (!clip) {
			throw new InvalidEdit("missing");
		}
		switch (edit.op) {
			case "delete":
				clips.splice(index, 1);
				break;
			case "update":
				clips[index] = updateClip(clip, edit);
				break;
			case "duplicate":
				clips.push({ ...clip, id: edit.copyId, trackId: edit.trackId ?? clip.trackId, startMs: edit.startMs });
				break;
			case "split": {
				const leftMs = edit.atMs - clip.startMs;
				const rightMs = clip.durationMs - leftMs;
				if (leftMs < MIN_CLIP_MS || rightMs < MIN_CLIP_MS) {
					throw new InvalidEdit("invalid");
				}
				const { body } = clip;
				clips[index] = { ...clip, durationMs: leftMs };
				clips.push({
					...clip,
					id: edit.rightId,
					startMs: edit.atMs,
					durationMs: rightMs,
					body:
						body.kind === "video" || body.kind === "audio"
							? { ...body, inPointMs: body.inPointMs + leftMs }
							: body,
				});
				break;
			}
		}
	}
	return validate({ tracks, clips: clips.sort((a, b) => a.startMs - b.startMs) });
}
