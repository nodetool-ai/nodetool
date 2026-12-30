import assert from "node:assert/strict";
import { it } from "node:test";
import { beginMove, moved, resized } from "../board/changes.ts";
import { MAX_COORDINATE, MAX_EXTENT, MIN_COORDINATE, MIN_EXTENT } from "../board/limits.ts";
import type { Card } from "../contract.ts";

const frame: Card = {
	id: "frame",
	x: 0,
	y: 0,
	width: 500,
	height: 400,
	color: "blue",
	version: 2,
	z: 1,
	body: { kind: "frame", text: "Look" },
};
const note: Card = {
	...frame,
	id: "note",
	version: 7,
	width: 50,
	height: 80,
	x: 42,
	y: 70,
	z: 2,
	body: { kind: "text", text: "light" },
};
it("moves frame contents once using the versions seen at drag start", () => {
	const drag = beginMove([frame, note, { ...note, id: "out", x: 800 }], ["frame"]);
	const edits = moved(drag, { x: 10, y: -20 });
	assert.deepEqual(
		edits.map((c) => [c.id, c.card?.x, c.card?.y, c.expectedVersion]),
		[
			["frame", 10, -20, 2],
			["note", 52, 50, 7],
		],
	);
	assert.deepEqual(moved(drag, { x: 0, y: 0 }), []);
	assert.equal(note.x, 42);
	assert.equal(moved(beginMove([frame, note], ["frame", "note"]), { x: 1, y: 0 })[1]?.card?.x, 43);
});
it("clamps a resize and does not send an unchanged card", () => {
	assert.deepEqual(resized(note, { x: 0, y: 0 }), []);
	const change = resized(note, { x: -100, y: 10 })[0];
	assert.equal(change?.card?.width, 40);
	assert.equal(change?.card?.height, 90);
	assert.equal(change?.expectedVersion, 7);

	const maxed = resized(note, { x: MAX_EXTENT * 2, y: MAX_EXTENT * 2 })[0];
	assert.equal(maxed?.card?.width, MAX_EXTENT);
	assert.equal(maxed?.card?.height, MAX_EXTENT);
	assert.deepEqual(resized({ ...note, width: MAX_EXTENT, height: MAX_EXTENT }, { x: 500, y: 500 }), []);

	const ink: Card = {
		...note,
		id: "ink",
		width: 10,
		height: 10,
		body: {
			kind: "ink",
			points: [
				{ x: 0, y: 0 },
				{ x: 1, y: 1 },
			],
			width: 3,
		},
	};
	const tiny = resized(ink, { x: -50, y: -50 })[0];
	assert.equal(tiny?.card?.width, MIN_EXTENT);
	assert.equal(tiny?.card?.height, MIN_EXTENT);
});

it("clamps group and frame movement without distorting relative positions", () => {
	const nearEdgeFrame: Card = { ...frame, x: MAX_COORDINATE - 200, y: MIN_COORDINATE + 50 };
	const child: Card = { ...note, x: MAX_COORDINATE - 40, y: MIN_COORDINATE + 120 };
	const drag = beginMove([nearEdgeFrame, child], [nearEdgeFrame.id]);
	const edits = moved(drag, { x: 500, y: -500 });
	assert.deepEqual(
		edits.map((c) => [c.id, c.card?.x, c.card?.y]),
		[
			[nearEdgeFrame.id, MAX_COORDINATE - 160, MIN_COORDINATE],
			[child.id, MAX_COORDINATE, MIN_COORDINATE + 70],
		],
	);
	assert.equal((edits[1]?.card?.x ?? 0) - (edits[0]?.card?.x ?? 0), child.x - nearEdgeFrame.x);
	assert.equal((edits[1]?.card?.y ?? 0) - (edits[0]?.card?.y ?? 0), child.y - nearEdgeFrame.y);

	const pinned: Card = { ...note, id: "pinned", x: MAX_COORDINATE, y: MIN_COORDINATE };
	const companion: Card = { ...note, id: "companion", x: MAX_COORDINATE - 100, y: MIN_COORDINATE + 100 };
	assert.deepEqual(moved(beginMove([pinned, companion], ["pinned", "companion"]), { x: 25, y: -25 }), []);
	assert.deepEqual(moved(drag, { x: Number.NaN, y: 10 }), []);
	assert.deepEqual(moved(drag, { x: 10, y: Number.POSITIVE_INFINITY }), []);
	assert.deepEqual(resized(note, { x: Number.NaN, y: 10 }), []);
});
