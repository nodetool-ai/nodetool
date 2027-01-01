import { isDeepStrictEqual } from "node:util";
import { arr, bool, int, invalid, lit, obj, type Static, str, union, uuidv7 } from "@earendil-works/pi-roam/v1";
import {
	type Change,
	type Draw,
	type Ink,
	layerFields,
	MAX_BATCH,
	MAX_LAYERS,
	type Paper,
	type Stroke,
	StrokeId,
} from "../contract.ts";
import { messages } from "../messages.ts";

export const MAX_HISTORY = 64;
const MAX_STROKES = 2048;
const MAX_COST = 4 * 1024 * 1024;
const MAX_IMAGES = 16;

export function refused(reason: "changed" | "invalid" | "full" | "hidden" | "badImage") {
	return invalid("args", `Sketch edit refused: ${reason}`, { message: messages.message(reason) });
}

// History only stores references to immutable stroke and image rows.
const Mark = obj({ id: StrokeId, order: int(), cost: int() });
type Mark = Static<typeof Mark>;
const StoredLayer = obj({ ...layerFields, marks: arr(Mark) });
type StoredLayer = Static<typeof StoredLayer>;
const Stack = obj({ stamp: int(), layers: arr(StoredLayer) });
type Stack = Static<typeof Stack>;
const Delta = union([
	obj({ kind: lit("ink"), layer: int(), marks: arr(Mark) }),
	obj({ kind: lit("stack"), expected: int(), target: Stack, leaving: arr(StrokeId) }),
]);
type Delta = Static<typeof Delta>;
const Step = obj({ actor: str(), redo: bool(), delta: Delta });
type Step = Static<typeof Step>;
export const Book = obj({ revision: int(), stack: Stack, history: arr(Step) });
export type Book = Static<typeof Book>;

function newLayer(id: number, name: string, image = false): StoredLayer {
	return { id, name, visible: true, opacity: 100, image, marks: [] };
}

export function emptyBook(): Book {
	return { revision: 0, stack: { stamp: 0, layers: [newLayer(0, "Layer 1")] }, history: [] };
}

export function paperOf({ revision, stack }: Book): Paper {
	return { revision, layers: stack.layers.map(({ marks, ...info }) => ({ ...info, strokes: marks.length })) };
}

function removed(layers: StoredLayer[], kept: StoredLayer[]): string[] {
	const live = new Set(kept.map((layer) => layer.id));
	return layers.flatMap(({ id, marks }) => (live.has(id) ? [] : marks.map((mark) => mark.id)));
}

// Preserve other people's strokes on surviving layers. A removed layer is restorable
// only while toggling the edit cannot discard any newly painted strokes.
function inverse(before: Stack, after: Stack): Delta {
	const kept = new Set(after.layers.map((layer) => layer.id));
	const layers = before.layers.map((layer) => (kept.has(layer.id) ? { ...layer, marks: [] } : layer));
	return {
		kind: "stack",
		expected: after.stamp,
		target: { stamp: before.stamp, layers },
		leaving: removed(after.layers, before.layers),
	};
}

function eligible(stack: Stack, { delta, redo }: Step): boolean {
	if (delta.kind === "stack") {
		return (
			stack.stamp === delta.expected && isDeepStrictEqual(removed(stack.layers, delta.target.layers), delta.leaving)
		);
	}
	const layer = stack.layers.find(({ id }) => id === delta.layer);
	if (!layer) {
		return false;
	}
	const live = new Set(layer.marks.map(({ id }) => id));
	return delta.marks.every(({ id }) => live.has(id) !== redo);
}

export function headsOf({ stack, history }: Book) {
	const undo = new Map<string, Step>();
	const redo = new Map<string, Step>();
	for (const step of history) {
		if (!step.redo) {
			undo.set(step.actor, step);
		} else if (!redo.has(step.actor)) {
			redo.set(step.actor, step);
		}
	}
	const available = (heads: Map<string, Step>) =>
		[...heads.values()].filter((step) => eligible(stack, step)).map((step) => step.actor);
	return { undo: available(undo), redo: available(redo) };
}

function toggle(stack: Stack, { delta, redo }: Step): Stack {
	if (delta.kind === "stack") {
		const marks = new Map(stack.layers.map((layer) => [layer.id, layer.marks]));
		const layers = delta.target.layers.map((layer) => ({ ...layer, marks: marks.get(layer.id) ?? layer.marks }));
		return { stamp: delta.target.stamp, layers };
	}
	const ids = new Set(delta.marks.map(({ id }) => id));
	const layers = stack.layers.map((layer) => {
		if (layer.id !== delta.layer) {
			return layer;
		}
		const marks = redo
			? [...layer.marks, ...delta.marks].sort((a, b) => a.order - b.order)
			: layer.marks.filter(({ id }) => !ids.has(id));
		return { ...layer, marks };
	});
	return { ...stack, layers };
}

function editLayers(stack: Stack, change: Exclude<Change, { op: "paint" }>, stamp: number, image: boolean): Stack {
	const layers = [...stack.layers];
	if ("name" in change && !change.name.trim()) {
		throw refused("invalid");
	}
	if (change.op === "add") {
		if (layers.length >= MAX_LAYERS) {
			throw refused("full");
		}
		return { stamp, layers: [...layers, newLayer(stamp, change.name.trim(), image)] };
	}
	const index = layers.findIndex((layer) => layer.id === change.layer);
	const layer = layers[index];
	if (!layer) {
		throw refused("changed");
	}
	switch (change.op) {
		case "move": {
			const next = index + (change.direction === "up" ? 1 : -1);
			if (!layers[next]) {
				throw refused("invalid");
			}
			[layers[index], layers[next]] = [layers[next], layer];
			break;
		}
		case "visibility":
			layers[index] = { ...layer, visible: change.visible };
			break;
		case "opacity":
			layers[index] = { ...layer, opacity: change.opacity };
			break;
		case "rename":
			layers[index] = { ...layer, name: change.name.trim() };
			break;
		case "remove":
			layers.splice(index, 1);
			if (!layers.length) {
				layers.push(newLayer(stamp, "Layer 1"));
			}
			break;
	}
	return isDeepStrictEqual(layers, stack.layers) ? stack : { stamp, layers };
}

// The point bound alone does not bound paint work. A pair of distant samples
// can require thousands of brush stamps during replay.
function paintCost({ points }: Ink): number {
	let distance = 0;
	for (let i = 1; i < points.length; i++) {
		distance += Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
	}
	if (distance > 32768) {
		throw refused("invalid");
	}
	return 256 + points.length * 48 + Math.ceil(distance * 8);
}

function collect({ stack, history }: Book) {
	const images = new Set<number>();
	const strokes = new Set<string>();
	let cost = 0;
	function addMarks(marks: Mark[]) {
		for (const { id, cost: work } of marks) {
			if (!strokes.has(id)) {
				strokes.add(id);
				cost += work;
			}
		}
	}
	function addLayers({ layers }: Stack) {
		for (const layer of layers) {
			if (layer.image) {
				images.add(layer.id);
			}
			addMarks(layer.marks);
		}
	}
	addLayers(stack);
	const visible = new Set(strokes);
	for (const { delta } of history) {
		if (delta.kind === "ink") {
			addMarks(delta.marks);
		} else {
			addLayers(delta.target);
		}
	}
	return { images, strokes, visible, full: images.size > MAX_IMAGES || strokes.size > MAX_STROKES || cost > MAX_COST };
}

export type Action =
	| { kind: "draw"; draw: Draw }
	| { kind: "apply"; expectedRevision: number; change: Change }
	| { kind: "image"; expectedRevision: number; name: string }
	| { kind: "undo" | "redo"; expectedRevision: number };

export function editBook(current: Book, actor: string, action: Action) {
	if ("expectedRevision" in action && current.revision !== action.expectedRevision) {
		throw refused("changed");
	}
	const before = collect(current);
	const revision = current.revision + 1;
	const paths: Stroke[] = [];
	let stack = current.stack;
	let history = [...current.history];

	if (action.kind === "apply" || action.kind === "image" || action.kind === "draw") {
		const change: Change =
			action.kind === "apply"
				? action.change
				: action.kind === "image"
					? { op: "add", name: action.name }
					: { op: "paint", layer: action.draw.layer, strokes: [action.draw.ink] };
		let delta: Delta;
		if (change.op === "paint") {
			const layer = stack.layers.find(({ id }) => id === change.layer);
			if (!layer) {
				throw refused("changed");
			}
			if (!layer.visible) {
				throw refused("hidden");
			}
			const marks = change.strokes.map((ink, i) => {
				const id = action.kind === "draw" ? action.draw.id : uuidv7();
				if (before.strokes.has(id)) {
					throw refused("changed");
				}
				const order = revision * MAX_BATCH + i;
				paths.push({ id, order, layer: layer.id, ink });
				return { id, order, cost: paintCost(ink) };
			});
			delta = { kind: "ink", layer: layer.id, marks };
			stack = toggle(stack, { actor, redo: true, delta });
		} else {
			stack = editLayers(stack, change, revision, action.kind === "image");
			if (stack === current.stack) {
				return { book: current, before, after: before, paths };
			}
			delta = inverse(current.stack, stack);
		}
		history = history.filter((step) => step.actor !== actor || !step.redo);
		history.push({ actor, redo: false, delta });
	} else {
		const redo = action.kind === "redo";
		const matches = (step: Step) => step.actor === actor && step.redo === redo;
		const index = redo ? history.findIndex(matches) : history.findLastIndex(matches);
		const step = history[index];
		if (!step || !eligible(stack, step)) {
			throw refused("changed");
		}
		stack = toggle(stack, step);
		const delta = step.delta.kind === "ink" ? step.delta : inverse(current.stack, stack);
		history[index] = { actor, redo: !redo, delta };
	}

	const book = { revision, stack, history };
	let after = collect(book);
	while (history.length > MAX_HISTORY || after.full) {
		if (history.length <= 1) {
			throw refused("full");
		}
		// If we drop a redo prerequisite, the rest of that redo branch cannot run.
		const first = history.shift();
		if (first?.redo) {
			book.history = history = history.filter((step) => !step.redo || step.actor !== first.actor);
		}
		after = collect(book);
	}
	return { book, before, after, paths };
}
