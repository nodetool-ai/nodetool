import {
	type Camera as CoreCamera,
	type Size as CoreSize,
	inViewport,
	placeCamera as placeCameraRects,
	scenePoint,
	screenPoint,
	type ZoomLimits,
	zoomAt as zoomCameraAt,
} from "@nodetool-ai/canvas-core/camera";
import { type CanvasPoint, strokeGeometry } from "@nodetool-ai/canvas-core/gestures";
import {
	type CanvasBox,
	type CoordinateLimits,
	clampCoordinate as clampCoreCoordinate,
	clampExtent as clampCoreExtent,
	fitSize,
	placeItemBeside,
} from "@nodetool-ai/canvas-core/layout";
import type { Card, CardContent, Palette } from "../contract.ts";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "./limits.ts";

export type Position = Readonly<CanvasPoint>;
export type Size = Readonly<CoreSize>;
export type Camera = Readonly<CoreCamera>;
export type Writing = "note" | "text" | "frame";
export type Drawing = "ink" | "arrow";
export type Tool = Drawing | "select" | "pan";

// Leave enough zoom range for the full coordinate span on a phone.
export const MIN_ZOOM = 0.00001;
export const MAX_ZOOM = 5;
export const INTERACTIVE_MIN_ZOOM = 0.1;

const ZOOM_LIMITS: ZoomLimits = {
	minZoom: MIN_ZOOM,
	interactiveMinZoom: INTERACTIVE_MIN_ZOOM,
	maxZoom: MAX_ZOOM,
};

const BOARD_LIMITS: CoordinateLimits = {
	minCoordinate: MIN_COORDINATE,
	maxCoordinate: MAX_COORDINATE,
	minExtent: MIN_EXTENT,
	maxExtent: MAX_EXTENT,
};

export { inViewport, scenePoint, screenPoint };

export function zoomAt(camera: Camera, factor: number, cursor: Position): Camera {
	return zoomCameraAt(camera, factor, cursor, ZOOM_LIMITS);
}

export function center(size: Size): Position {
	return { x: size.width / 2, y: size.height / 2 };
}

export function placeCamera(cards: readonly Card[], size: Size): Camera {
	return placeCameraRects(cards, size, { minZoom: MIN_ZOOM, maxZoom: 1 });
}

/** Versions and stacking order are assigned by the board store. */
export function content({ x, y, width, height, color, body }: CardContent): CardContent {
	return { x, y, width, height, color, body };
}

/** Both free arrows and ink move with a frame without blocking placement. */
export function cardBox({ id, x, y, width, height, body }: Card): CanvasBox {
	return { id, x, y, width, height, type: body.kind === "arrow" ? "ink" : body.kind };
}

function clamp(value: number, min: number, max: number): number {
	return Math.max(min, Math.min(max, value));
}

function clampCoordinate(value: number): number {
	return clampCoreCoordinate(value, BOARD_LIMITS);
}

function clampExtent(value: number, min = MIN_EXTENT): number {
	return clampCoreExtent(value, { minExtent: min, maxExtent: MAX_EXTENT });
}

export function placeCard(at: Position, size: Size, cards: readonly Card[]) {
	const width = clampExtent(size.width);
	const height = clampExtent(size.height);
	const anchor = {
		x: clampCoordinate(at.x - width / 2),
		y: clampCoordinate(at.y - height / 2),
		width: 0,
		height: 0,
	};
	const placed = placeItemBeside(anchor, { width, height }, cards.map(cardBox));
	return {
		x: clampCoordinate(placed.x),
		y: clampCoordinate(placed.y),
		width: clampExtent(placed.width),
		height: clampExtent(placed.height),
	};
}

export function imageSize(size: Size): Size {
	const { width, height } = fitSize(size.width, size.height, 420);
	return { width: Math.max(1, width), height: Math.max(1, height) };
}

const writingSize: Record<Writing, Size> = {
	note: { width: 240, height: 168 },
	text: { width: 300, height: 96 },
	frame: { width: 560, height: 380 },
};

export function newCard(kind: Writing, at: Position, cards: readonly Card[], color: Palette): CardContent {
	return { ...placeCard(at, writingSize[kind], cards), color, body: { kind, text: "" } };
}

/** Normalized points let the same path survive a card resize. */
export function buildStroke(tool: Drawing, points: readonly Position[], color: Palette): CardContent | null {
	const first = points[0],
		last = points.at(-1);
	if (!first || !last) {
		return null;
	}
	const raw = tool === "arrow" ? [first, last] : points;
	if (raw.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) {
		return null;
	}
	let minX = clampCoordinate(raw[0].x);
	let maxX = minX;
	let minY = clampCoordinate(raw[0].y);
	let maxY = minY;
	const path = raw.map((p) => {
		const x = clamp(clampCoordinate(p.x), maxX - MAX_EXTENT, minX + MAX_EXTENT);
		const y = clamp(clampCoordinate(p.y), maxY - MAX_EXTENT, minY + MAX_EXTENT);
		minX = Math.min(minX, x);
		maxX = Math.max(maxX, x);
		minY = Math.min(minY, y);
		maxY = Math.max(maxY, y);
		return { x, y };
	});
	const origin = path[0];
	if (!path.some((p) => Math.hypot(p.x - origin.x, p.y - origin.y) > 0.5)) {
		return null;
	}
	const bounds = strokeGeometry(path.map((point) => [point.x, point.y]));
	if (!bounds) {
		return null;
	}
	const x = clampCoordinate(bounds.x);
	const y = clampCoordinate(bounds.y);
	const width = clampExtent(bounds.width);
	const height = clampExtent(bounds.height);
	const units = bounds.points.map(([u, v]) => ({
		x: clamp(u / width, 0, 1),
		y: clamp(v / height, 0, 1),
	}));
	const body =
		tool === "ink"
			? { kind: tool, points: units, width: 3 }
			: { kind: tool, from: units[0], to: units[units.length - 1], width: 3 };
	return { x, y, width, height, color, body };
}
