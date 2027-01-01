import {
	DEFAULT_BRUSH_SETTINGS,
	DEFAULT_ERASER_SETTINGS,
	DEFAULT_PENCIL_SETTINGS,
	type DirtyRectTracker,
	drawBrushStroke,
	drawEraserStroke,
	drawPencilStroke,
	type PaintSurface,
} from "@nodetool-ai/image-editor/painting.js";
import { type Draw, HEIGHT, type Ink, type Layer, WIDTH } from "../contract.ts";

interface Raster {
	readonly ctx: CanvasRenderingContext2D;
	readonly image?: HTMLImageElement;
	readonly ids: string[];
}

function buffer(): CanvasRenderingContext2D {
	const canvas = document.createElement("canvas");
	canvas.width = WIDTH;
	canvas.height = HEIGHT;
	const context = canvas.getContext("2d");
	if (!context) {
		throw new Error("Cannot create the sketch canvas.");
	}
	return context;
}

/** Lay individual dabs onto a mask. Apply opacity to the whole stroke exactly once. */
function mask(ctx: CanvasRenderingContext2D, ink: Ink, stamps: Map<string, PaintSurface>) {
	const brush = { ...DEFAULT_BRUSH_SETTINGS, size: ink.size, color: ink.color };
	const pencil = { ...DEFAULT_PENCIL_SETTINGS, size: ink.size, color: ink.color };
	const eraser = { ...DEFAULT_ERASER_SETTINGS, size: ink.size };
	const dirty: DirtyRectTracker = { current: null };
	const state = { hasStamped: false, distanceToNextDab: 0 };
	let count = 0;
	return {
		extend() {
			for (; count < ink.points.length; count++) {
				const to = ink.points[count],
					from = ink.points[count - 1] ?? to;
				const pressure = to.pressure ? to.pressure / 100 : undefined;
				if (stamps.size > 48) {
					stamps.clear();
				}
				switch (ink.tool) {
					case "brush":
						drawBrushStroke(from, to, brush, ctx, pressure, dirty, stamps, state);
						break;
					case "pencil":
						drawPencilStroke(from, to, pencil, ctx, pressure, dirty, state);
						break;
					case "eraser":
						drawEraserStroke(from, to, eraser, brush, pencil, ctx, pressure, dirty, stamps, state);
						break;
				}
			}
		},
		paint(layer: CanvasRenderingContext2D) {
			if (!dirty.current) {
				return;
			}
			const { minX: x, minY: y, maxX, maxY } = dirty.current;
			layer.save();
			layer.globalAlpha = ink.opacity / 100;
			layer.globalCompositeOperation = ink.tool === "eraser" ? "destination-out" : "source-over";
			layer.drawImage(ctx.canvas, x, y, maxX - x, maxY - y, x, y, maxX - x, maxY - y);
			layer.restore();
		},
		clear() {
			if (dirty.current) {
				const { minX: x, minY: y, maxX, maxY } = dirty.current;
				ctx.clearRect(x, y, maxX - x, maxY - y);
			}
		},
	};
}

function raster(image?: HTMLImageElement): Raster {
	const ctx = buffer();
	if (image) {
		const scale = Math.min(WIDTH / image.naturalWidth, HEIGHT / image.naturalHeight);
		const width = image.naturalWidth * scale,
			height = image.naturalHeight * scale;
		ctx.drawImage(image, (WIDTH - width) / 2, (HEIGHT - height) / 2, width, height);
	}
	return { ctx, image, ids: [] };
}

/** Each view owns its rasters. Additions paint the suffix. Undo rebuilds only the affected layer. */
export function createPainter(canvas: HTMLCanvasElement) {
	const output = canvas.getContext("2d");
	if (!output) {
		return null;
	}
	const stamps = new Map<string, PaintSurface>();
	const layers = new Map<number, Raster>();
	const scratch = buffer(),
		preview = buffer(),
		active = buffer();
	let stack: readonly Layer[] = [];
	let draft: { draw: Draw; mask: ReturnType<typeof mask> } | undefined;
	function composite() {
		if (!output) {
			return;
		}
		output.fillStyle = "#ffffff";
		output.fillRect(0, 0, WIDTH, HEIGHT);
		for (const layer of stack) {
			const source = layers.get(layer.id);
			if (!source || !layer.visible) {
				continue;
			}
			output.globalAlpha = layer.opacity / 100;
			if (draft?.draw.layer === layer.id) {
				preview.clearRect(0, 0, WIDTH, HEIGHT);
				preview.drawImage(source.ctx.canvas, 0, 0);
				draft.mask.paint(preview);
				output.drawImage(preview.canvas, 0, 0);
			} else {
				output.drawImage(source.ctx.canvas, 0, 0);
			}
		}
		output.globalAlpha = 1;
	}

	return {
		render(
			next: readonly Layer[],
			strokes: readonly Draw[],
			images: ReadonlyMap<number, HTMLImageElement>,
			thumbnails: ReadonlyMap<number, HTMLCanvasElement>,
		) {
			stack = next;
			for (const id of layers.keys()) {
				if (!next.some((layer) => layer.id === id)) {
					layers.delete(id);
				}
			}
			for (const { id } of stack) {
				const image = images.get(id);
				const marks = strokes.filter((stroke) => stroke.layer === id);
				let layer = layers.get(id);
				if (!layer || layer.image !== image || layer.ids.some((key, i) => key !== marks[i]?.id)) {
					layer = raster(image);
					layers.set(id, layer);
				}
				for (let i = layer.ids.length; i < marks.length; i++) {
					const stroke = marks[i];
					const paint = mask(scratch, stroke.ink, stamps);
					paint.extend();
					paint.paint(layer.ctx);
					paint.clear();
					layer.ids.push(stroke.id);
				}
				const thumbnail = thumbnails.get(id);
				const thumb = thumbnail?.getContext("2d");
				if (thumb && thumbnail) {
					thumb.clearRect(0, 0, thumbnail.width, thumbnail.height);
					thumb.drawImage(layer.ctx.canvas, 0, 0, thumbnail.width, thumbnail.height);
				}
			}
			composite();
		},
		preview(draw?: Draw) {
			if (draft?.draw !== draw) {
				draft?.mask.clear();
				draft = draw ? { draw, mask: mask(active, draw.ink, stamps) } : undefined;
			}
			draft?.mask.extend();
			composite();
		},
	};
}
