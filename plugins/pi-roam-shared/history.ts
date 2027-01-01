import { Buffer } from "node:buffer";
import { isDeepStrictEqual } from "node:util";

const MAX_STEPS = 64;
const MAX_DOCUMENT_BYTES = 512 * 1_024;
const MAX_HISTORY_BYTES = 2 * 1_024 * 1_024;
const ENVELOPE_BYTES = Buffer.byteLength(JSON.stringify({ revision: Number.MAX_SAFE_INTEGER, document: null, undo: [], redo: [] }));

interface Entry<T> {
	readonly actor: string;
	readonly document: T;
}

export interface Journal<T> {
	readonly revision: number;
	readonly document: T;
	readonly undo: Entry<T>[];
	readonly redo: Entry<T>[];
}

type Direction = "undo" | "redo";
type Result<T> = { ok: true; journal: Journal<T> } | { ok: false; reason: "changed" | "tooLarge" };

export function emptyJournal<T>(document: T): Journal<T> {
	return { revision: 0, document, undo: [], redo: [] };
}

/** Call inside the same transaction that reads and writes this document. */
export function changeJournal<T>(
	journal: Journal<T>,
	actor: string,
	expectedRevision: number,
	action: { kind: "edit"; document: T } | { kind: Direction },
): Result<T> {
	if (journal.revision !== expectedRevision) {
		return { ok: false, reason: "changed" };
	}
	const revision = journal.revision + 1;
	const current = { actor, document: journal.document };
	if (action.kind !== "edit") {
		// Replacing an entire document can only reverse the last writer's change.
		const previous = journal[action.kind].at(-1);
		if (!previous || previous.actor !== actor) {
			return { ok: false, reason: "changed" };
		}
		const undoing = action.kind === "undo";
		return {
			ok: true,
			journal: {
				revision,
				document: previous.document,
				undo: undoing ? journal.undo.slice(0, -1) : [...journal.undo, current],
				redo: undoing ? [...journal.redo, current] : journal.redo.slice(0, -1),
			},
		};
	}
	if (isDeepStrictEqual(action.document, journal.document)) {
		return { ok: true, journal };
	}
	const bytes = Buffer.byteLength(JSON.stringify(action.document));
	if (bytes > MAX_DOCUMENT_BYTES) {
		return { ok: false, reason: "tooLarge" };
	}
	// Keep the newest contiguous suffix. Undo/redo swap snapshots without changing their total size.
	const undo = [...journal.undo, current];
	let remaining = MAX_HISTORY_BYTES - bytes - ENVELOPE_BYTES;
	let start = undo.length;
	while (start > 0 && undo.length - start < MAX_STEPS) {
		remaining -= Buffer.byteLength(JSON.stringify(undo[start - 1])) + 1;
		if (remaining < 0) {
			break;
		}
		start--;
	}
	return {
		ok: true,
		journal: { revision, document: action.document, undo: undo.slice(start), redo: [] },
	};
}
