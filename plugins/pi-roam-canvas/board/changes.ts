import { beginCanvasDrag, type CanvasDrag, resolveCanvasDrag } from "@nodetool-ai/canvas-core/gestures";
import { type CoordinateLimits, clampCoordinate, clampExtent, clampGroupDelta } from "@nodetool-ai/canvas-core/layout";
import type { Card, CardChange, CardContent } from "../contract.ts";
import { cardBox, content, type Position } from "./geometry.ts";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "./limits.ts";

const BOARD_LIMITS: CoordinateLimits = {
	minCoordinate: MIN_COORDINATE,
	maxCoordinate: MAX_COORDINATE,
	minExtent: MIN_EXTENT,
	maxExtent: MAX_EXTENT,
};

export function createCard(id: string, card: CardContent): CardChange {
	return { id, expectedVersion: 0, card };
}

export function updateCard(card: Card, patch: Partial<CardContent>): CardChange {
	return { id: card.id, expectedVersion: card.version, card: { ...content(card), ...patch } };
}

export function eraseCard(card: Card): CardChange {
	return { id: card.id, expectedVersion: card.version, card: null };
}

export interface Move {
	readonly drag: CanvasDrag;
	readonly originals: readonly Card[];
}

/** Take versions at pointer down so a remote edit during a drag is preserved. */
export function beginMove(cards: readonly Card[], ids: readonly string[]): Move {
	const drag = beginCanvasDrag(cards.map(cardBox), ids);
	return { drag, originals: cards.filter((card) => Object.hasOwn(drag.origins, card.id)) };
}

export function moved({ drag, originals }: Move, delta: Position): CardChange[] {
	if (originals.length === 0) {
		return [];
	}
	const { x: dx, y: dy } = clampGroupDelta(
		originals.map((card) => drag.origins[card.id]),
		delta,
		BOARD_LIMITS,
	);
	if (dx === 0 && dy === 0) {
		return [];
	}
	const targets = Object.fromEntries(
		drag.ids.map((id) => {
			const p = drag.origins[id];
			return [
				id,
				{
					x: clampCoordinate(p.x + dx, BOARD_LIMITS),
					y: clampCoordinate(p.y + dy, BOARD_LIMITS),
				},
			];
		}),
	);
	const positions = resolveCanvasDrag(drag, targets);
	return originals.flatMap((card) =>
		Object.hasOwn(positions, card.id) ? [updateCard(card, positions[card.id])] : [],
	);
}

export function resized(card: Card, delta: Position): CardChange[] {
	if (!Number.isFinite(delta.x) || !Number.isFinite(delta.y)) {
		return [];
	}
	const limits: CoordinateLimits = {
		minExtent: card.body.kind === "ink" || card.body.kind === "arrow" ? MIN_EXTENT : 40,
		maxExtent: MAX_EXTENT,
	};
	const width = clampExtent(card.width + delta.x, limits);
	const height = clampExtent(card.height + delta.y, limits);
	return width === card.width && height === card.height ? [] : [updateCard(card, { width, height })];
}
