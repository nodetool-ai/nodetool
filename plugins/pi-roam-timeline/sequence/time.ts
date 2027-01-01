import { type Clip, type Cut, type Edit, MAX_MS, MIN_CLIP_MS } from "../contract.ts";
import { clipEnd } from "./edit.ts";

export function timecode(ms: number): string {
	const minutes = Math.floor(ms / 60_000);
	const seconds = Math.floor((ms % 60_000) / 1000);
	return `${[minutes, seconds].map((n) => String(n).padStart(2, "0")).join(":")}.${String(ms % 1000).padStart(3, "0")}`;
}

/** Clips are sorted by start time. Placing one over another advances to the next free interval. */
export function freeStart(cut: Cut, trackId: string, startMs: number, durationMs: number): number {
	let start = startMs;
	for (const clip of cut.clips) {
		if (start + durationMs <= clip.startMs) {
			break;
		}
		if (clip.trackId === trackId) {
			start = Math.max(start, clipEnd(clip));
		}
	}
	return start;
}

export type DragMode = "move" | "start" | "end";
type TimingEdit = Extract<Edit, { op: "update" }> & { startMs: number; durationMs: number };

/** A single drag stays between its neighbours, inside the source and at least one minimum clip long. */
export function dragClip(cut: Cut, clip: Clip, mode: DragMode, deltaMs: number): TimingEdit {
	let left = 0;
	let right = MAX_MS;
	for (const sibling of cut.clips) {
		if (sibling.trackId !== clip.trackId || sibling.id === clip.id) {
			continue;
		}
		if (sibling.startMs < clip.startMs) {
			left = Math.max(left, clipEnd(sibling));
		} else {
			right = Math.min(right, sibling.startMs);
		}
	}
	const { id, startMs, durationMs, body } = clip;
	const endMs = clipEnd(clip);
	const change = { op: "update", id, startMs, durationMs } as const;
	if (mode === "move") {
		return { ...change, startMs: Math.max(left, Math.min(right - durationMs, startMs + deltaMs)) };
	}
	const timed = body.kind === "audio" || body.kind === "video";
	if (mode === "start") {
		const earliest = timed ? Math.max(left, startMs - body.inPointMs) : left;
		const start = Math.max(earliest, Math.min(startMs + deltaMs, endMs - MIN_CLIP_MS));
		return {
			...change,
			startMs: start,
			durationMs: endMs - start,
			...(timed && { inPointMs: body.inPointMs + start - startMs }),
		};
	}
	const latest = timed ? Math.min(right - startMs, body.sourceDurationMs - body.inPointMs) : right - startMs;
	return { ...change, durationMs: Math.min(latest, Math.max(MIN_CLIP_MS, durationMs + deltaMs)) };
}
