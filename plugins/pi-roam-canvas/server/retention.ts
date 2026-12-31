import { MAX_IMAGES_BYTES } from "../contract.ts";
import type { Media, Step } from "./history.ts";
import type { CardIndex } from "./pages.ts";

export const MAX_HISTORY = 100;
export const MAX_HISTORY_BYTES = 2 * 1_024 * 1_024;

type LiveIndex = ReadonlyMap<number, CardIndex[number]>;

/** Build the reverse stamp index only when an edit actually drops a journal entry. */
function indexDependents(steps: Set<Step>) {
	const dependents = new Map<string, Step[]>();
	for (const step of steps) {
		for (const { z, expected } of step.checks) {
			const key = `${z}/${expected}`;
			const users = dependents.get(key) ?? [];
			users.push(step);
			dependents.set(key, users);
		}
	}
	return dependents;
}

/** Drop a step and the actions that need its now unreachable target stamp.
 * A live target still satisfies those actions without this transition. */
function createDiscard(steps: Set<Step>, live: LiveIndex, removed?: (step: Step) => void) {
	let dependents: Map<string, Step[]> | undefined;
	return function discard(step: Step) {
		if (!steps.delete(step)) {
			return;
		}
		removed?.(step);
		dependents ??= indexDependents(steps);
		for (const { z, target } of step.checks) {
			if ((live.get(z)?.stamp ?? null) !== target) {
				for (const dependent of dependents.get(`${z}/${target}`) ?? []) {
					discard(dependent);
				}
			}
		}
	};
}

/** A new edit forks the author's history before any retained card IDs are reserved. */
export function branchHistory(history: Step[], actor: string, live: LiveIndex): Step[] {
	const retained = new Set(history);
	const discard = createDiscard(retained, live);
	for (const step of history) {
		if (step.actor === actor && step.redo) {
			discard(step);
		}
	}
	return [...retained];
}

/** An undo chain sheds its first edit. A redo chain sheds the last edit it could replay. */
function oldestEndpoint(steps: Set<Step>): Step | undefined {
	const farthest = new Map<string, Step>();
	for (const step of steps) {
		if (step.redo) {
			farthest.set(step.actor, step);
		}
	}
	for (const step of steps) {
		if (!step.redo || farthest.get(step.actor) === step) {
			return step;
		}
	}
}

/** Retain per-actor chains within the board's entry, snapshot and image budgets. */
export function retainHistory(history: Step[], media: Map<string, Media>, live: LiveIndex) {
	const retained = new Set(history);
	const refs = new Map<string, Set<Step>>();
	let bytes = 0;
	for (const step of history) {
		bytes += step.bytes;
		for (const id of step.images) {
			const set = refs.get(id) ?? new Set<Step>();
			set.add(step);
			refs.set(id, set);
		}
	}

	let imageBytes = 0;
	for (const [id, record] of media) {
		if (record.uses || refs.get(id)?.size) {
			imageBytes += record.bytes;
		}
	}

	const discard = createDiscard(retained, live, (step) => {
		bytes -= step.bytes;
		for (const id of step.images) {
			const steps = refs.get(id)!;
			steps.delete(step);
			const record = media.get(id)!;
			if (!steps.size && !record.uses) {
				imageBytes -= record.bytes;
			}
		}
	});

	for (const [id, record] of media) {
		if (imageBytes <= MAX_IMAGES_BYTES) {
			break;
		}
		if (!record.uses) {
			for (const step of refs.get(id) ?? []) {
				discard(step);
			}
		}
	}
	while (retained.size > MAX_HISTORY || bytes > MAX_HISTORY_BYTES) {
		const step = oldestEndpoint(retained);
		if (!step) {
			break;
		}
		discard(step);
	}
	const expired: string[] = [];
	for (const [id, record] of media) {
		if (!record.uses && !refs.get(id)?.size) {
			media.delete(id);
			expired.push(id);
		}
	}
	return { history: [...retained], expired };
}
