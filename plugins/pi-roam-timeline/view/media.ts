import { DEFAULT_MEDIA_CLIP_DURATION_MS, mediaTypeForContentType } from "@nodetool-ai/timeline-core/defaults";
import {
	FORMATS,
	MAX_FILE_BYTES,
	MAX_MS,
	MAX_NAME,
	MAX_NODETOOL_FILE_BYTES,
	MIN_CLIP_MS,
	type PreparedMedia,
	type Sequence,
} from "../contract.ts";
import { trackType } from "../sequence/edit.ts";
import type { PreparedNodeToolMedia } from "../sequence/ports.ts";
import { freeStart } from "../sequence/time.ts";

const MAX_RAW_IMAGE_BYTES = 24 * 1024 * 1024;
const MIME_ALIASES: Record<string, string> = {
	"audio/x-wav": "audio/wav",
	"audio/wave": "audio/wav",
	"audio/vnd.wave": "audio/wav",
	"audio/x-m4a": "audio/mp4",
	"audio/m4a": "audio/mp4",
	"audio/mp3": "audio/mpeg",
	"audio/x-mpeg": "audio/mpeg",
	"application/ogg": "audio/ogg",
	"video/x-m4v": "video/mp4",
	"video/quicktime": "video/mp4",
};
const EXTENSION_MIME: Record<string, string> = {
	png: "image/png",
	jpg: "image/jpeg",
	jpeg: "image/jpeg",
	webp: "image/webp",
	mp4: "video/mp4",
	m4v: "video/mp4",
	mov: "video/mp4",
	webm: "video/webm",
	mp3: "audio/mpeg",
	wav: "audio/wav",
	m4a: "audio/mp4",
	ogg: "audio/ogg",
};

export const ACCEPT = [
	...FORMATS,
	"image/jpeg",
	"image/webp",
	"audio/x-wav",
	"audio/x-m4a",
	"video/quicktime",
	...Object.keys(EXTENSION_MIME).map((ext) => `.${ext}`),
].join(",");

function resolveType(file: File): string {
	const raw = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
	if (raw && raw !== "application/octet-stream") {
		return MIME_ALIASES[raw] ?? raw;
	}
	const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
	return EXTENSION_MIME[ext] ?? "";
}

async function png(file: File, signal: AbortSignal): Promise<Blob> {
	const bitmap = await createImageBitmap(file);
	try {
		signal.throwIfAborted();
		let scale = Math.min(1, 1920 / bitmap.width, 1080 / bitmap.height);
		const canvas = document.createElement("canvas");
		const context = canvas.getContext("2d");
		if (!context) {
			throw new Error("Missing canvas");
		}
		let last: Blob | undefined;
		for (let attempt = 0; attempt < 5; attempt++) {
			signal.throwIfAborted();
			canvas.width = Math.max(1, Math.round(bitmap.width * scale));
			canvas.height = Math.max(1, Math.round(bitmap.height * scale));
			context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
			const blob = await new Promise<Blob>((resolve, reject) => {
				canvas.toBlob(
					(encoded) => (encoded ? resolve(encoded) : reject(new Error("Cannot encode image"))),
					"image/png",
				);
			});
			if (blob.size <= MAX_FILE_BYTES) {
				return blob;
			}
			last = blob;
			scale *= 0.8;
		}
		return last ?? new Blob();
	} finally {
		bitmap.close();
	}
}

async function probe(file: File, kind: "audio" | "video", signal: AbortSignal): Promise<number> {
	const player = document.createElement(kind);
	const url = URL.createObjectURL(file);
	const stop = AbortSignal.any([signal, AbortSignal.timeout(15_000)]);
	try {
		return await new Promise<number>((resolve, reject) => {
			stop.throwIfAborted();
			player.preload = "metadata";
			const failed = () => reject(new Error("Cannot read media"));
			stop.addEventListener("abort", failed, { once: true });
			player.onerror = failed;
			player.onloadedmetadata = () => {
				stop.removeEventListener("abort", failed);
				resolve(Math.round(player.duration * 1000));
			};
			player.src = url;
		});
	} finally {
		player.onloadedmetadata = player.onerror = null;
		player.removeAttribute("src");
		player.load();
		URL.revokeObjectURL(url);
	}
}

type ImportResult =
	| { file: PreparedMedia }
	| { remote: PreparedNodeToolMedia }
	| { error: "badFile" | "tooBig" | "invalid" | "allHidden" };

export async function prepareFile(
	file: File,
	sequence: Sequence,
	atMs: number,
	preferredTrack: string | undefined,
	id: string,
	signal: AbortSignal,
	connectOnline = false,
): Promise<ImportResult> {
	const label = resolveType(file);
	const image = ["image/jpeg", "image/png", "image/webp"].includes(label);
	const maxBytes = connectOnline ? MAX_NODETOOL_FILE_BYTES : image ? MAX_RAW_IMAGE_BYTES : MAX_FILE_BYTES;
	if (file.size > maxBytes) {
		return { error: "tooBig" };
	}
	const mime = FORMATS.find((entry) => entry === (image ? "image/png" : label));
	const kind = mediaTypeForContentType(mime);
	if (!mime || !kind) {
		return { error: "badFile" };
	}
	const tracks = sequence.tracks.filter(({ type, visible }) => type === trackType(kind) && visible);
	const track = tracks.find(({ id }) => id === preferredTrack) ?? tracks[0];
	if (!track) {
		return { error: "allHidden" };
	}
	const blob = image && !connectOnline ? await png(file, signal) : file;
	if (blob.size === 0) {
		return { error: "badFile" };
	}
	if (!connectOnline && blob.size > MAX_FILE_BYTES) {
		return { error: "tooBig" };
	}
	const durationMs = kind === "image" ? DEFAULT_MEDIA_CLIP_DURATION_MS : await probe(file, kind, signal);
	if (!Number.isFinite(durationMs) || durationMs < MIN_CLIP_MS) {
		return { error: "badFile" };
	}
	const startMs = freeStart(sequence, track.id, atMs, durationMs);
	if (startMs + durationMs > MAX_MS) {
		return { error: "invalid" };
	}
	signal.throwIfAborted();
	if (connectOnline) {
		return {
			remote: {
				id,
				expectedRevision: sequence.revision,
				trackId: track.id,
				startMs,
				durationMs,
				name: file.name.trim().slice(0, MAX_NAME) || mime,
				mime: image ? label : mime,
				kind,
				blob,
			},
		};
	}
	return {
		file: {
			id,
			expectedRevision: sequence.revision,
			trackId: track.id,
			startMs,
			durationMs,
			name: file.name.trim().slice(0, MAX_NAME) || mime,
			mime,
			data: new Uint8Array(await blob.arrayBuffer()),
		},
	};
}
