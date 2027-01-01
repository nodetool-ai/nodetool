import {
	DEFAULT_TEXT_CLIP_COLOR,
	DEFAULT_TEXT_CLIP_FONT_SIZE_PX,
	makeClip,
	makeSequence,
	makeTrack,
} from "@nodetool-ai/timeline-core/defaults";
import { formatSubtitles, type SubtitleFormat } from "@nodetool-ai/timeline-core/subtitles";
import type { TimelineSequence } from "@nodetool-ai/timeline-core/types";
import type { Cut } from "../contract.ts";
import { clipEnd, durationOf } from "./edit.ts";

export function subtitles(cut: Cut, format: SubtitleFormat): string {
	const visible = new Set(cut.tracks.filter((track) => track.visible).map((track) => track.id));
	const cues = cut.clips.flatMap((clip) => {
		if (clip.body.kind !== "text" || !visible.has(clip.trackId)) {
			return [];
		}
		const text = clip.body.text.trim().replace(/\r?\n\s*\n/g, "\n");
		return [{ startMs: clip.startMs, endMs: clipEnd(clip), text }];
	});
	return formatSubtitles(cues, format);
}

export const TITLE_BACKGROUND = { color: "#00000099", paddingPx: 16 };

type DocumentFields = "tracks" | "clips" | "markers";
type TimelineFile = Omit<TimelineSequence, DocumentFields> & { document: Pick<TimelineSequence, DocumentFields> };

export function asTimeline(cut: Cut, name: string, assetMap?: ReadonlyMap<string, string>): TimelineFile {
	const { tracks, clips, markers, ...settings } = makeSequence({
		name,
		durationMs: durationOf(cut),
		tracks: cut.tracks.map((track, index) =>
			makeTrack({
				...track,
				name: track.name || track.type,
				index,
				muted: !track.visible,
			}),
		),
		clips: cut.clips.map(({ body, ...timing }) => {
			if (body.kind === "text") {
				return makeClip({
					...timing,
					name: body.text.split("\n")[0],
					mediaType: "text",
					sourceType: "imported",
					status: "generated",
					textStyle: {
						text: body.text,
						fontSizePx: DEFAULT_TEXT_CLIP_FONT_SIZE_PX,
						color: DEFAULT_TEXT_CLIP_COLOR,
						background: TITLE_BACKGROUND,
						align: "center",
						verticalAlign: body.position === "center" ? "middle" : body.position,
					},
				});
			}
			return makeClip({
				...timing,
				name: body.name,
				mediaType: body.kind,
				sourceType: "imported",
				status: "generated",
				currentAssetId: assetMap?.get(body.mediaId) ?? body.assetRef ?? body.mediaId,
				...(body.kind !== "image" && { inPointMs: body.inPointMs, outPointMs: body.inPointMs + timing.durationMs }),
			});
		}),
	});
	return { ...settings, document: { tracks, clips, markers } };
}
