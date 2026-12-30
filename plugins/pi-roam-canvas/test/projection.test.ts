import assert from "node:assert/strict";
import { it } from "node:test";
import {
	applyCanvasCommand,
	type CanvasBox,
	type CanvasItem,
	emptyDocument,
	placeItemBeside,
} from "@nodetool-ai/canvas-core";
import { beginMove, moved } from "../board/changes.ts";
import { cardBox, placeCard } from "../board/geometry.ts";
import type { Card } from "../contract.ts";

const frame = { id: "frame", x: 0, y: 0, width: 600, height: 500 };
const photo = { id: "__proto__", x: 25, y: 75, width: 320, height: 200 };
const webItems: [CanvasItem, CanvasItem] = [
	{ ...frame, type: "frame", title: "Studies", createdBy: "agent" },
	{ ...photo, type: "image", mediaKey: "indexed-db-image", createdBy: "user" },
];
const cards: readonly [Card, Card] = [
	{ ...frame, z: 8, version: 3, color: "neutral", body: { kind: "frame", text: "Studies" } },
	{ ...photo, z: 9, version: 6, color: "pink", body: { kind: "image", alt: "Portrait", mediaId: "board-photo" } },
];

it("keeps Pi content, media and storage fields outside layout calculations", () => {
	const boxes: CanvasBox[] = cards.map(cardBox);
	assert.deepEqual(boxes, [
		{ ...frame, type: "frame" },
		{ ...photo, type: "image" },
	]);
});

it("places beside an image like Web, with space for captions and no obstruction from drawings", () => {
	const anchor = { x: 40, y: 80, width: 0, height: 0 };
	const size = { width: 100, height: 100 };
	const point = { x: 90, y: 130 };
	const arrow: Card = {
		...cards[0],
		id: "pointer",
		body: { kind: "arrow", width: 3, from: { x: 0, y: 0 }, to: { x: 1, y: 1 } },
	};
	const expected = placeItemBeside(anchor, size, [webItems[1]]);
	assert.deepEqual(placeCard(point, size, [cards[1], arrow]), expected);
	assert.ok(expected.y > photo.y + photo.height);
});

it("moves the same frame and contents as Web while retaining Pi versions and image references", () => {
	const next = applyCanvasCommand(
		{ ...emptyDocument("test"), items: webItems },
		{
			type: "move",
			ids: [frame.id],
			dx: 4,
			dy: -9,
		},
	);
	const changes = moved(beginMove(cards, [frame.id]), { x: 4, y: -9 });
	assert.deepEqual(
		changes,
		next.items.map(({ id, x, y, width, height }, index) => {
			const card = cards[index];
			assert.ok(card);
			const { version, color, body } = card;
			return { id, expectedVersion: version, card: { x, y, width, height, color, body } };
		}),
	);
});
