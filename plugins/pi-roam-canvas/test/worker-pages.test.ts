import assert from "node:assert/strict";
import { it } from "node:test";
import type { Card } from "../contract.ts";
import { mentionText } from "../worker/read.ts";

function card(z: number, body: Card["body"]): Card {
	return { id: String(z), z, version: 1, x: z, y: 0, width: 120, height: 80, color: "neutral", body };
}

it("keeps a mentioned board within the text line and UTF-8 byte budget", () => {
	const image = card(1, { kind: "image", mediaId: "media", alt: "Über den Hügel" });
	const note = card(3, { kind: "note", text: "A\nB" });
	const budget = { lines: 1, bytes: 4096, images: 0 };
	const first = mentionText([image, note], budget);
	assert.equal(first.more, 1);
	assert.match(first.text, /Über den Hügel/);
	assert.doesNotMatch(first.text, /mediaId/);
	const bytes = Buffer.byteLength(first.text);
	const clipped = mentionText([image], { ...budget, bytes: bytes - 1 });
	assert.ok(Buffer.byteLength(clipped.text) < bytes);
	assert.match(JSON.parse(clipped.text).label, /^Über.*…$/);
	assert.deepEqual(mentionText([image], { ...budget, bytes: 1 }), { text: "", more: 1 });
	assert.deepEqual(mentionText([image], { ...budget, bytes }), { text: first.text, more: 0 });
	assert.equal(mentionText([image, note], { ...budget, lines: 2 }).text.split("\n").length, 2);
});

it("preserves geometry and subsequent cards when a mention starts with a long label", () => {
	const rows = [
		card(1, { kind: "note", text: '📝"\n'.repeat(800) }),
		card(2, { kind: "image", mediaId: "photo", alt: "Hügel".repeat(800) }),
		card(3, { kind: "frame", text: "Short" }),
	];
	const result = mentionText(rows, { lines: 3, bytes: 480, images: 0 });
	assert.ok(Buffer.byteLength(result.text) <= 480);
	const records = result.text.split("\n").map((line) => JSON.parse(line));
	assert.deepEqual(
		records.map((record) => record.id),
		["1", "2", "3"],
	);
	assert.equal(records[0].width, 120);
	assert.match(records[0].label, /^📝.*…$/s);
	assert.doesNotMatch(records[0].label, /[\ud800-\udfff]/u);
	assert.match(records[1].label, /^Hügel.*…$/);
	assert.equal(records[2].label, "Short");
	assert.equal(result.more, 0);
});

it("keeps a readable prefix of the board when only the geometry would fit", () => {
	const rows = ["Choose a subject", "Sketch alternatives", "Pick a favourite"].map((text, i) =>
		card(i + 1, { kind: "note", text }),
	);
	const result = mentionText(rows, { lines: 3, bytes: 251, images: 0 });
	assert.ok(Buffer.byteLength(result.text) <= 251);
	assert.deepEqual(
		result.text.split("\n").map((line) => JSON.parse(line).label),
		["Choose a subject", "Sketch alternatives"],
	);
	assert.equal(result.more, 1);
});
