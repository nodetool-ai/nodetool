import assert from "node:assert/strict";
import { it } from "node:test";
import {
	buildStroke,
	content,
	inViewport,
	MAX_ZOOM,
	MIN_ZOOM,
	newCard,
	placeCamera,
	placeCard,
	scenePoint,
	screenPoint,
	zoomAt,
} from "../board/geometry.ts";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "../board/limits.ts";
import type { Card } from "../contract.ts";

const note: Card = {
	id: "a",
	x: 0,
	y: 0,
	width: 240,
	height: 160,
	z: 2,
	version: 5,
	color: "yellow",
	body: { kind: "note", text: "Mood" },
};

it("keeps the cursor over the same point at every zoom", () => {
	const camera = { x: 22, y: -12, zoom: 1.75 };
	const p = { x: 272, y: 422 };
	const scene = scenePoint(camera, p);
	const back = screenPoint(camera, scene);
	assert.ok(Math.abs(back.x - p.x) < 1e-8 && Math.abs(back.y - p.y) < 1e-8);
	for (const step of [-1, 0, 0.01, 0.5, 2, 100]) {
		const next = zoomAt(camera, step, p);
		const after = scenePoint(next, p);
		assert.ok(Math.abs(after.x - scene.x) < 1e-8 && Math.abs(after.y - scene.y) < 1e-8);
		assert.ok(next.zoom >= MIN_ZOOM && next.zoom <= MAX_ZOOM);
	}
});

it("fits cards away from the origin and uses NodeTool placement to avoid collisions", () => {
	const camera = placeCamera([{ ...note, x: 4000, y: -8000 }], { width: 800, height: 600 });
	assert.deepEqual(scenePoint(camera, { x: 400, y: 300 }), { x: 4120, y: -7920 });
	const card = newCard("note", { x: 120, y: 80 }, [note], "blue");
	assert.ok(card.x >= note.width || card.y >= note.height || card.x + card.width <= 0 || card.y + card.height <= 0);
	assert.equal(content(note).body, note.body);
	assert.ok(!("version" in content(note)));
});

it("preserves backwards gestures and skips zero-length dots", () => {
	const points = [
		{ x: 120, y: 225 },
		{ x: 20, y: 25 },
	];
	assert.deepEqual(buildStroke("arrow", points, "blue")?.body, {
		kind: "arrow",
		from: { x: 1, y: 1 },
		to: { x: 0, y: 0 },
		width: 3,
	});
	assert.equal(
		buildStroke(
			"ink",
			[
				{ x: 2, y: 3 },
				{ x: 2, y: 3 },
			],
			"blue",
		),
		null,
	);
	assert.equal(buildStroke("ink", points, "pink")?.height, 200);
});

it("culls cards outside a fixed screen margin at any zoom", () => {
	for (const zoom of [MIN_ZOOM, 0.1, 1, MAX_ZOOM]) {
		const visible = inViewport({ x: 20, y: 30, zoom }, { width: 400, height: 300 });
		assert.equal(visible({ ...note, x: (400 + 159 - 20) / zoom }), true);
		assert.equal(visible({ ...note, x: (400 + 161 - 20) / zoom }), false);
		assert.equal(visible({ ...note, y: (300 + 161 - 30) / zoom }), false);
	}
});

it("keeps a board visible when the cards are far apart on a phone", () => {
	const size = { width: 390, height: 600 };
	for (const distance of [5_000, 1_000_000]) {
		const cards = [
			{ ...note, x: -distance },
			{ ...note, id: "b", x: distance },
		];
		const camera = placeCamera(cards, size);
		const visible = inViewport(camera, size);
		for (const card of cards) {
			assert.ok(visible(card));
			assert.ok(card.x * camera.zoom + camera.x >= 0);
			assert.ok((card.x + card.width) * camera.zoom + camera.x <= size.width);
		}
		const next = zoomAt(camera, 1.25, { x: 195, y: 300 });
		assert.equal(next.zoom, camera.zoom * 1.25);
	}
});

it("stops interactive zoom at ten percent without jumping an already fitted overview", () => {
	const cursor = { x: 120, y: 80 };
	const zoom = (start: number, step: number) => zoomAt({ x: 0, y: 0, zoom: start }, step, cursor).zoom;
	assert.equal(zoom(1, 0.00001), 0.1);
	assert.equal(zoom(0.1, 0.5), 0.1);
	assert.equal(zoom(0.005, 0.5), 0.005);
	assert.equal(zoom(0.005, 2), 0.01);
	assert.equal(zoom(1, Number.NaN), 1);
	assert.equal(zoom(1, Number.POSITIVE_INFINITY), 1);
	assert.equal(zoom(1, 0), 1);
	assert.equal(zoom(1, -2), 1);
});

it("clamps placement and strokes to shared coordinate and extent limits at extreme zoom", () => {
	const far = placeCard({ x: MAX_COORDINATE * 3, y: MIN_COORDINATE * 3 }, { width: 240, height: 168 }, []);
	assert.equal(far.x, MAX_COORDINATE);
	assert.equal(far.y, MIN_COORDINATE);
	const edgeCard: Card = { ...note, x: MAX_COORDINATE, y: MAX_COORDINATE };
	const crowded = placeCard({ x: MAX_COORDINATE, y: MAX_COORDINATE }, { width: 240, height: 168 }, [edgeCard]);
	assert.ok(crowded.x >= MIN_COORDINATE && crowded.x <= MAX_COORDINATE);
	assert.ok(crowded.y >= MIN_COORDINATE && crowded.y <= MAX_COORDINATE);

	const zoomedOut = { x: 0, y: 0, zoom: MIN_ZOOM };
	const start = scenePoint(zoomedOut, { x: 0, y: 0 });
	const end = scenePoint(zoomedOut, { x: 20, y: -20 });
	const arrow = buildStroke("arrow", [start, end], "blue");
	assert.ok(arrow);
	assert.ok(arrow.x >= MIN_COORDINATE && arrow.x <= MAX_COORDINATE);
	assert.ok(arrow.y >= MIN_COORDINATE && arrow.y <= MAX_COORDINATE);
	assert.equal(arrow.width, MAX_EXTENT);
	assert.equal(arrow.height, MAX_EXTENT);
	assert.equal(arrow.body.kind, "arrow");
	assert.ok(arrow.body.from.x >= 0 && arrow.body.from.x <= 1);
	assert.ok(arrow.body.to.x >= 0 && arrow.body.to.x <= 1);

	const ink = buildStroke(
		"ink",
		[
			{ x: -60_000, y: 0 },
			{ x: 60_000, y: 0 },
			{ x: -70_000, y: 150_000 },
		],
		"pink",
	);
	assert.ok(ink);
	assert.ok(ink.width >= MIN_EXTENT && ink.width <= MAX_EXTENT);
	assert.ok(ink.height >= MIN_EXTENT && ink.height <= MAX_EXTENT);
	assert.equal(ink.body.kind, "ink");
	for (const pt of ink.body.points) {
		assert.ok(pt.x >= 0 && pt.x <= 1 && pt.y >= 0 && pt.y <= 1);
	}

	assert.equal(
		buildStroke(
			"ink",
			[
				{ x: MAX_COORDINATE + 50, y: 0 },
				{ x: MAX_COORDINATE + 500, y: 0 },
			],
			"green",
		),
		null,
	);
});
