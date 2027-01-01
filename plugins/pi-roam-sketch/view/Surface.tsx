import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { paintPressureForEngine } from "@nodetool-ai/image-editor/painting.js";
import { type KeyboardEvent, type PointerEvent, type RefObject, useEffect, useRef, useState } from "react";
import { type Draw, HEIGHT, type Layer, MAX_POINTS, type Point, WIDTH } from "../contract.ts";
import { messages } from "../messages.ts";
import { Zoom } from "./Controls.tsx";
import type { Tip } from "./ports.ts";
import styles from "./sketch.module.css";

interface SurfaceProps {
	canvas: RefObject<HTMLCanvasElement | null>;
	layer: Layer;
	tip: Tip;
	pan: boolean;
	editable: boolean;
	empty: boolean;
	footer: string;
	status: string;
	keygen?: () => string;
	preview(stroke?: Draw): void;
	submit(stroke: Draw): void;
}

interface XY {
	x: number;
	y: number;
}
interface Camera extends XY {
	zoom: number;
}
type Gesture =
	| { type: "pan"; start: XY; camera: Camera }
	| { type: "pinch"; center: XY; distance: number; camera: Camera }
	| { type: "ink"; stroke: Draw; keyboard: boolean };

const fit: Camera = { x: 0, y: 0, zoom: 1 };
const arrows = new Map<string, XY>([
	["ArrowLeft", { x: -1, y: 0 }],
	["ArrowRight", { x: 1, y: 0 }],
	["ArrowUp", { x: 0, y: -1 }],
	["ArrowDown", { x: 0, y: 1 }],
]);
const clamp = (x: number, max: number, min = 0) => Math.min(max, Math.max(min, x));
const docPoint = (x: number, y: number): Point => ({
	x: clamp(Math.round(x), WIDTH - 1),
	y: clamp(Math.round(y), HEIGHT - 1),
});

export function pointAt(
	event: Pick<globalThis.PointerEvent, "clientX" | "clientY" | "pressure" | "pointerType">,
	rect: DOMRect,
): Point {
	const pressure = paintPressureForEngine(event.pressure, event.pointerType);
	return {
		...docPoint(
			((event.clientX - rect.left) * WIDTH) / rect.width,
			((event.clientY - rect.top) * HEIGHT) / rect.height,
		),
		...(pressure && { pressure: clamp(Math.round(100 * pressure), 100, 1) }),
	};
}

export function append(stroke: Draw, point: Point, line = false): Draw {
	const { points } = stroke.ink;
	const last = points.at(-1);
	if (last && last.x === point.x && last.y === point.y) {
		return stroke;
	}
	if (line || points.length >= MAX_POINTS) {
		// Redraw the mask when replacing the previous line endpoint or thinning a long path.
		const kept = line ? [points[0]] : points.filter((_, index) => index % 2 === 0);
		return { ...stroke, ink: { ...stroke.ink, points: [...kept, point] } };
	}
	points.push(point);
	return stroke;
}

function separation([a, b]: XY[]) {
	return {
		center: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
		distance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
	};
}

export function Surface({
	canvas,
	layer,
	tip,
	pan,
	editable,
	empty,
	footer,
	status,
	keygen,
	preview,
	submit,
}: SurfaceProps) {
	const { t } = useMessages(messages);
	const [camera, setCamera] = useState(fit);
	const [cursor, setCursor] = useState<Point>();
	const [keyboard, setKeyboard] = useState(false);
	const gesture = useRef<Gesture | undefined>(undefined);
	const pointers = useRef(new Map<number, XY>());
	const frame = useRef<number | undefined>(undefined);
	const usingHand = pan || !editable;
	const blocked = !usingHand && (!layer.visible || !keygen);

	useEffect(
		() => () => {
			if (frame.current !== undefined) {
				cancelAnimationFrame(frame.current);
			}
		},
		[],
	);
	function show() {
		if (frame.current === undefined) {
			frame.current = requestAnimationFrame(() => {
				frame.current = undefined;
				const action = gesture.current;
				if (action?.type === "ink") {
					preview(action.stroke);
				}
			});
		}
	}
	function finish(commit: boolean) {
		const action = gesture.current;
		gesture.current = undefined;
		if (action?.type === "ink") {
			preview();
			if (commit) {
				submit(action.stroke);
			}
		}
	}
	function start(point: Point, keyboard: boolean) {
		if (!keygen || !layer.visible || usingHand) {
			return;
		}
		const stroke = { id: keygen(), layer: layer.id, ink: { ...tip, points: [point] } };
		gesture.current = { type: "ink", stroke, keyboard };
		preview(stroke);
	}
	function moveCamera({ x, y, zoom }: Camera) {
		const dx = ((canvas.current?.offsetWidth ?? 0) * (zoom - 1)) / 2;
		const dy = ((canvas.current?.offsetHeight ?? 0) * (zoom - 1)) / 2;
		setCamera({ x: clamp(x, dx, -dx), y: clamp(y, dy, -dy), zoom });
	}
	function zoom(factor: number) {
		const next = clamp(camera.zoom * factor, 8, 1);
		moveCamera({ x: (camera.x * next) / camera.zoom, y: (camera.y * next) / camera.zoom, zoom: next });
	}

	function down(event: PointerEvent<HTMLDivElement>) {
		if (!canvas.current || event.button !== 0 || pointers.current.size >= 2) {
			return;
		}
		if (pointers.current.size && event.pointerType !== "touch") {
			return;
		}
		event.preventDefault();
		canvas.current.focus({ preventScroll: true });
		setKeyboard(false);
		event.currentTarget.setPointerCapture(event.pointerId);
		const startAt = { x: event.clientX, y: event.clientY };
		pointers.current.set(event.pointerId, startAt);
		if (pointers.current.size === 2) {
			finish(false);
			setCursor(undefined);
			gesture.current = { type: "pinch", ...separation([...pointers.current.values()]), camera };
		} else if (usingHand || event.target !== canvas.current) {
			gesture.current = { type: "pan", start: startAt, camera };
		} else if (!blocked) {
			const point = pointAt(event.nativeEvent, canvas.current.getBoundingClientRect());
			setCursor(event.pointerType === "touch" ? undefined : point);
			start(point, false);
		}
	}
	function move(event: PointerEvent<HTMLDivElement>) {
		if (!canvas.current) {
			return;
		}
		const rect = canvas.current.getBoundingClientRect();
		const action = gesture.current;
		if (!pointers.current.has(event.pointerId)) {
			if (!action && event.pointerType !== "touch") {
				setCursor(event.target === canvas.current ? pointAt(event.nativeEvent, rect) : undefined);
				setKeyboard(false);
			}
			return;
		}
		pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
		if (action?.type === "pinch") {
			const { center, distance } = separation([...pointers.current.values()]);
			const zoom = clamp((action.camera.zoom * distance) / action.distance, 8, 1);
			const ratio = zoom / action.camera.zoom;
			const viewport = event.currentTarget.getBoundingClientRect();
			const x = viewport.x + viewport.width / 2,
				y = viewport.y + viewport.height / 2;
			moveCamera({
				x: center.x - x + (x + action.camera.x - action.center.x) * ratio,
				y: center.y - y + (y + action.camera.y - action.center.y) * ratio,
				zoom,
			});
		} else if (action?.type === "pan") {
			moveCamera({
				x: action.camera.x + event.clientX - action.start.x,
				y: action.camera.y + event.clientY - action.start.y,
				zoom: action.camera.zoom,
			});
		} else if (action?.type === "ink") {
			const samples = event.nativeEvent.getCoalescedEvents?.();
			for (const sample of samples?.length ? samples : [event.nativeEvent]) {
				action.stroke = append(action.stroke, pointAt(sample, rect), event.shiftKey);
			}
			setCursor(event.pointerType === "touch" ? undefined : action.stroke.ink.points.at(-1));
			show();
		}
	}
	function end(event: PointerEvent<HTMLDivElement>) {
		if (!pointers.current.delete(event.pointerId)) {
			return;
		}
		const action = gesture.current;
		if (pointers.current.size && action?.type === "pinch") {
			gesture.current = { type: "pan", start: [...pointers.current.values()][0], camera };
			return;
		}
		if (event.type === "pointerup" && action?.type === "ink" && canvas.current) {
			const point = pointAt(event.nativeEvent, canvas.current.getBoundingClientRect());
			const pressure = action.stroke.ink.points.at(-1)?.pressure;
			action.stroke = append(action.stroke, pressure ? { ...point, pressure } : point, event.shiftKey);
		}
		finish(event.type === "pointerup");
	}

	function keyDown(event: KeyboardEvent<HTMLCanvasElement>) {
		if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) {
			return;
		}
		const action = gesture.current;
		const delta = arrows.get(event.key);
		if (event.key === "Escape") {
			finish(false);
		} else if (event.key === "+" || event.key === "=" || event.key === "-") {
			zoom(event.key === "-" ? 1 / 1.5 : 1.5);
		} else if (event.key === "0") {
			setCamera(fit);
		} else if (pointers.current.size) {
			return;
		} else if (delta && usingHand) {
			moveCamera({ ...camera, x: camera.x - delta.x * 32, y: camera.y - delta.y * 32 });
		} else if (!usingHand && !blocked && (delta || event.key === "Enter" || event.key === " ")) {
			setKeyboard(true);
			const point = cursor ?? { x: WIDTH / 2, y: HEIGHT / 2 };
			if (delta) {
				const step = event.shiftKey ? 32 : 8;
				const next = docPoint(point.x + delta.x * step, point.y + delta.y * step);
				setCursor(next);
				if (action?.type === "ink") {
					action.stroke = append(action.stroke, next);
					show();
				}
			} else if (!event.repeat) {
				if (action?.type === "ink") {
					finish(true);
				} else {
					setCursor(point);
					start(point, true);
					if (event.key === " ") {
						finish(true);
					}
				}
			}
		} else {
			return;
		}
		event.preventDefault();
	}

	return (
		<>
			<div
				className={styles.stage}
				data-pan={usingHand}
				data-blocked={blocked}
				onPointerDown={down}
				onPointerMove={move}
				onPointerUp={end}
				onPointerCancel={end}
				onLostPointerCapture={end}
				onPointerLeave={() => {
					if (!gesture.current && !keyboard) {
						setCursor(undefined);
					}
				}}
			>
				<div className={styles.frame}>
					<div
						className={styles.paper}
						style={{ transform: `translate(${camera.x}px,${camera.y}px) scale(${camera.zoom})` }}
					>
						<canvas
							ref={canvas}
							width={WIDTH}
							height={HEIGHT}
							data-sketch-surface=""
							aria-label={t("paper")}
							aria-description={t(usingHand ? "viewerHint" : "keyboard")}
							tabIndex={0}
							onKeyDown={keyDown}
							onFocus={(event) => {
								if (event.target.matches(":focus-visible")) {
									setKeyboard(true);
									setCursor({ x: WIDTH / 2, y: HEIGHT / 2 });
								}
							}}
							onBlur={() => {
								if (gesture.current?.type === "ink" && gesture.current.keyboard) {
									finish(true);
								}
								setKeyboard(false);
								setCursor(undefined);
							}}
						/>
						{cursor && !usingHand && !blocked && (
							<span
								aria-hidden="true"
								className={styles.cursor}
								style={{
									left: `${(cursor.x * 100) / WIDTH}%`,
									top: `${(cursor.y * 100) / HEIGHT}%`,
									width: `${(tip.size * 100) / WIDTH}%`,
									borderRadius: tip.tool === "pencil" ? 0 : undefined,
								}}
							/>
						)}
					</div>
				</div>
			</div>
			<div className={styles.footer}>
				<span className={styles.dimensions}>
					{WIDTH} × {HEIGHT}
				</span>
				<span className={styles.hint}>
					{keyboard ? t(usingHand ? "viewerHint" : "keyboard") : empty && editable ? t("hint") : footer}
				</span>
				<output className={styles.status}>{status}</output>
				<Zoom zoom={camera.zoom} step={zoom} fit={() => setCamera(fit)} />
			</div>
		</>
	);
}
