import { Buffer } from "node:buffer";
import type { Journal } from "@nodetool-ai/pi-roam-shared/history.ts";
import { type Cut, MAX_MEDIA_BYTES, type MediaData } from "../contract.ts";

/** Check the container before accepting browser media. No supplied URL or MIME parameter is rendered. */
export function validContainer({ mime, data }: MediaData): boolean {
	const bytes = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
	if (bytes.length < 12) {
		return false;
	}
	const starts = (text: string, start = 0) => bytes.toString("latin1", start, start + text.length) === text;
	switch (mime) {
		case "image/png": {
			if (
				!starts("\x89PNG\r\n\x1a\n") ||
				bytes.length < 45 ||
				bytes.readUInt32BE(8) !== 13 ||
				!starts("IHDR", 12) ||
				!starts("IEND", bytes.length - 8)
			) {
				return false;
			}
			const pixels = bytes.readUInt32BE(16) * bytes.readUInt32BE(20);
			return pixels > 0 && pixels <= 1920 * 1080;
		}
		case "audio/wav":
			return starts("RIFF") && starts("WAVE", 8);
		case "audio/mpeg":
			return starts("ID3") || (bytes.readUInt16BE(0) & 0xffe0) === 0xffe0;
		case "audio/ogg":
			return starts("OggS");
		case "video/webm":
		case "audio/webm":
			return bytes.readUInt32BE(0) === 0x1a45dfa3;
		case "audio/mp4":
		case "video/mp4":
			return starts("ftyp", 4) && bytes.readUInt32BE(0) <= bytes.length;
	}
}

function sources(document: Cut, found: Map<string, number>): number {
	let bytes = 0;
	for (const { body } of document.clips) {
		if (body.kind !== "text" && body.storage !== "nodetool" && !found.has(body.mediaId)) {
			found.set(body.mediaId, body.byteLength);
			bytes += body.byteLength;
		}
	}
	return bytes;
}

export function retained(journal: Journal<Cut>): ReadonlyMap<string, number> {
	const ids = new Map<string, number>();
	sources(journal.document, ids);
	for (const { document } of [...journal.undo, ...journal.redo]) {
		sources(document, ids);
	}
	return ids;
}

/** An import clears redo. Discard only the oldest undo snapshots to make room for a new file. */
export function fitMedia(journal: Journal<Cut>): Journal<Cut> | undefined {
	const ids = new Map<string, number>();
	let bytes = sources(journal.document, ids);
	if (bytes > MAX_MEDIA_BYTES) {
		return;
	}
	for (let i = journal.undo.length - 1; i >= 0; i--) {
		bytes += sources(journal.undo[i].document, ids);
		if (bytes > MAX_MEDIA_BYTES) {
			return { ...journal, undo: journal.undo.slice(i + 1) };
		}
	}
	return journal;
}
