import { Buffer } from "node:buffer";
import { isDeepStrictEqual } from "node:util";
import { arr, bool, int, invalid, nullable, obj, type Static, str } from "@earendil-works/pi-roam/v1";
import {
	type Applied,
	type Card,
	type CardChange,
	CardContent,
	CardId,
	MAX_CARDS,
	MAX_IMAGES_BYTES,
} from "../contract.ts";
import { messages } from "../messages.ts";
import { type CardIndex, indexCard } from "./pages.ts";
import { branchHistory, MAX_HISTORY_BYTES, retainHistory } from "./retention.ts";

export { MAX_HISTORY } from "./retention.ts";

const MAX_LIVE_BYTES = 4 * 1_024 * 1_024;

/** Undo restores a logical stamp, but the externally visible version always advances. */
export const Snapshot = obj({ stamp: int(), z: int(), content: CardContent });
type Snapshot = Static<typeof Snapshot>;
export const Targets = arr(nullable(Snapshot));
export type Targets = Static<typeof Targets>;
const Check = obj({ id: CardId, z: int(), expected: nullable(int()), target: nullable(int()) });
const Step = obj({
	id: int(),
	actor: str(),
	redo: bool(),
	bytes: int(),
	checks: arr(Check),
	images: arr(CardId),
	countDelta: int(),
	byteDelta: int(),
});
export type Step = Static<typeof Step>;
const Media = obj({ id: CardId, bytes: int(), uses: int() });
export type Media = Static<typeof Media>;
export const Metadata = obj({
	revision: int(),
	nextZ: int(),
	bytes: int(),
	history: arr(Step),
	media: arr(Media),
});
export type Metadata = Static<typeof Metadata> & { order: CardIndex };

export function emptyBoard(): Metadata {
	return { revision: 0, nextZ: 0, bytes: 0, history: [], media: [], order: [] };
}

export function invalidEdit(reason: "changed" | "tooMany" | "invalidCard") {
	return invalid("args", `Canvas edit refused: ${reason}`, { message: messages.message(reason) });
}

export type Action =
	| { kind: "apply"; changes: CardChange[]; image?: { id: string; bytes: number } }
	| { kind: "undo" | "redo" };
export interface LiveCard {
	version: number;
	state: Snapshot;
}

function mediaOf(snapshot: Snapshot | null): string | undefined {
	const body = snapshot?.content.body;
	return body?.kind === "image" && body.storage !== "nodetool" ? body.mediaId : undefined;
}

function bytesOf(snapshot: Snapshot | null): number {
	return snapshot === null ? 0 : Buffer.byteLength(JSON.stringify(snapshot));
}

/** Project only actionable heads. A collaborator can restore a stamp, making a blocked head usable again. */
function availability(history: Step[], live: ReadonlyMap<number, CardIndex[number]>, bytes: number) {
	const undo = new Map<string, Step>();
	const redo = new Map<string, Step>();
	for (const step of history) {
		if (!step.redo) {
			undo.set(step.actor, step);
		} else if (!redo.has(step.actor)) {
			redo.set(step.actor, step);
		}
	}
	function eligible(heads: Map<string, Step>) {
		return [...heads.values()]
			.filter(
				(step) =>
					live.size + step.countDelta <= MAX_CARDS &&
					bytes + step.byteDelta <= MAX_LIVE_BYTES &&
					step.checks.every(({ z, expected }) => (live.get(z)?.stamp ?? null) === expected),
			)
			.map((step) => step.actor);
	}
	return { undo: eligible(undo), redo: eligible(redo) };
}

interface Plan {
	meta: Metadata;
	writes: Map<string, Snapshot | null>;
	entry?: { id: number; targets: Targets };
	discarded: number[];
	heads: ReturnType<typeof availability>;
	expired: string[];
	result: Applied;
}

/** Validate the whole group before storing any row. Snapshot payloads stay in one journal row per action. */
export async function planEdit(
	meta: Metadata,
	actor: string,
	action: Action,
	read: (id: string) => Promise<LiveCard | undefined>,
	readTargets: (id: number) => Promise<Targets | undefined>,
): Promise<Plan> {
	const media = new Map(meta.media.map((record) => [record.id, { ...record }]));
	const writes = new Map<string, Snapshot | null>();
	const ordered = new Map(meta.order.map((entry) => [entry.z, entry]));
	const history = action.kind === "apply" ? branchHistory(meta.history, actor, ordered) : [...meta.history];
	const checks: Step["checks"] = [];
	const targets: Targets = [];
	const images = new Set<string>();
	const version = meta.revision + 1;
	const cards: Card[] = [];
	let { nextZ, bytes } = meta;
	let cost = 0;

	function remember(id: string, before: Snapshot | null, after: Snapshot | null) {
		const state = after ?? before;
		if (writes.has(id) || !state) {
			throw invalidEdit("invalidCard");
		}
		const previousBytes = bytesOf(before);
		const nextBytes = bytesOf(after);
		bytes += nextBytes - previousBytes;
		// Reserve room for either direction so an undo always fits its history slot.
		cost += Math.max(previousBytes, nextBytes) + Buffer.byteLength(JSON.stringify(id)) + 64;
		const oldImage = mediaOf(before);
		const newImage = mediaOf(after);
		if (oldImage) {
			images.add(oldImage);
			media.get(oldImage)!.uses--;
		}
		if (newImage) {
			const record = media.get(newImage);
			if (!record) {
				throw invalidEdit("invalidCard");
			}
			record.uses++;
		}
		if (after) {
			const card = { id, z: after.z, version, ...after.content };
			cards.push(card);
			ordered.set(after.z, indexCard(card, after.stamp));
		} else {
			ordered.delete(state.z);
		}
		writes.set(id, after);
		checks.push({ id, z: state.z, expected: after?.stamp ?? null, target: before?.stamp ?? null });
		targets.push(before);
	}

	let position = history.length;
	if (action.kind === "apply") {
		if (action.image) {
			if (media.has(action.image.id)) {
				throw invalidEdit("invalidCard");
			}
			media.set(action.image.id, { ...action.image, uses: 0 });
		}
		const reserved = new Set(history.flatMap((step) => step.checks.map((entry) => entry.id)));
		const current = new Map<string, LiveCard | undefined>();
		const unchanged: Card[] = [];
		for (const { id, expectedVersion, card } of action.changes) {
			const live = await read(id);
			if (expectedVersion !== (live?.version ?? 0) || (!live && reserved.has(id))) {
				throw invalidEdit("changed");
			}
			if (current.has(id)) {
				throw invalidEdit("invalidCard");
			}
			if (live && unchanged.length === current.size && isDeepStrictEqual(live.state.content, card)) {
				unchanged.push({ id, z: live.state.z, version: live.version, ...live.state.content });
			}
			current.set(id, live);
		}
		// A repeated save must not abandon the author's redo or block another author's undo.
		// Mixed edits still share a version and an undo step across every requested card.
		if (unchanged.length > 0 && unchanged.length === action.changes.length) {
			return {
				meta,
				writes,
				discarded: [],
				heads: availability(meta.history, ordered, meta.bytes),
				expired: [],
				result: { cards: unchanged },
			};
		}
		for (const { id, card } of action.changes) {
			const live = current.get(id);
			remember(
				id,
				live?.state ?? null,
				card ? { stamp: version, z: live?.state.z ?? nextZ++, content: card } : null,
			);
		}
	} else {
		const redo = action.kind === "redo";
		const eligible = (step: Step) => step.actor === actor && step.redo === redo;
		position = redo ? history.findIndex(eligible) : history.findLastIndex(eligible);
		const step = history[position];
		if (!step) {
			throw invalidEdit("invalidCard");
		}
		const stored = await readTargets(step.id);
		if (!stored || stored.length !== step.checks.length) {
			throw invalidEdit("invalidCard");
		}
		for (const [index, entry] of step.checks.entries()) {
			const live = await read(entry.id);
			if ((live?.state.stamp ?? null) !== entry.expected) {
				throw invalidEdit("changed");
			}
			remember(entry.id, live?.state ?? null, stored[index]);
		}
	}

	const activeImages = [...media.values()].reduce((sum, record) => sum + (record.uses ? record.bytes : 0), 0);
	if (
		ordered.size > MAX_CARDS ||
		bytes > MAX_LIVE_BYTES ||
		cost > MAX_HISTORY_BYTES ||
		activeImages > MAX_IMAGES_BYTES
	) {
		throw invalidEdit("tooMany");
	}
	const id = history[position]?.id ?? version;
	history[position] = {
		id,
		actor,
		redo: action.kind === "undo",
		bytes: cost,
		checks,
		images: [...images],
		countDelta: meta.order.length - ordered.size,
		byteDelta: meta.bytes - bytes,
	};
	const retained = retainHistory(history, media, ordered);
	const ids = new Set(retained.history.map((step) => step.id));
	return {
		meta: {
			revision: version,
			nextZ,
			bytes,
			history: retained.history,
			media: [...media.values()],
			order: [...ordered.values()].sort((a, b) => a.z - b.z),
		},
		writes,
		...(ids.has(id) && { entry: { id, targets } }),
		discarded: meta.history.filter((step) => !ids.has(step.id)).map((step) => step.id),
		heads: availability(retained.history, ordered, bytes),
		expired: retained.expired,
		result: { cards },
	};
}
