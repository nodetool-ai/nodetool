import assert from "node:assert/strict";
import { it } from "node:test";
import type { Change, Ink } from "../contract.ts";
import { type Book, editBook, emptyBook, headsOf, MAX_HISTORY, paperOf } from "../server/history.ts";

const ink: Ink = { tool: "brush", color: "#222222", size: 5, opacity: 100, points: [{ x: 1, y: 2 }] };
function draw(book: Book, actor: string, layer = 0) {
	return editBook(book, actor, { kind: "draw", draw: { id: `line-${book.revision}`, layer, ink } }).book;
}
function apply(book: Book, change: Change, actor = "Alice") {
	return editBook(book, actor, { kind: "apply", change, expectedRevision: book.revision }).book;
}
function step(book: Book, kind: "undo" | "redo", actor = "Alice") {
	return editBook(book, actor, { kind, expectedRevision: book.revision }).book;
}

it("never hides a collaborator's work when undo removes a layer", () => {
	const added = apply(emptyBook(), { op: "add", name: "Ink" });
	const painted = draw(added, "Bob", 1);
	assert.deepEqual(headsOf(painted).undo, ["Bob"]);
	assert.throws(() => step(painted, "undo"), /changed/);
	const restored = step(painted, "undo", "Bob");
	const undone = step(restored, "undo");
	assert.deepEqual(headsOf(undone).redo, ["Alice"]);
	assert.throws(() => step(undone, "redo", "Bob"), /changed/);
	const redone = step(step(undone, "redo"), "redo", "Bob");
	assert.deepEqual(redone.stack, painted.stack);
});

it("preserves strokes during layer reorder, rename, opacity and visibility edits", () => {
	let book = apply(emptyBook(), { op: "add", name: "Top" });
	book = apply(book, { op: "opacity", layer: 1, opacity: 55 });
	book = apply(book, { op: "move", layer: 1, direction: "down" });
	book = apply(book, { op: "rename", layer: 1, name: "Sky" });
	book = apply(book, { op: "visibility", layer: 1, visible: false });
	assert.throws(() => draw(book, "Bob", 1), /hidden/);
	book = step(book, "undo");
	book = draw(book, "Bob", 1);
	for (let i = 0; i < 3; i++) {
		book = step(book, "undo");
	}
	assert.deepEqual(paperOf(book).layers[1], {
		id: 1,
		name: "Top",
		opacity: 100,
		visible: true,
		image: false,
		strokes: 1,
	});
	assert.throws(() => step(book, "undo"), /changed/);
});

it("guards redo of a deletion, then recovers after the extra mark is undone", () => {
	const painted = draw(emptyBook(), "Bob");
	const removed = apply(painted, { op: "remove", layer: 0 });
	const restored = step(removed, "undo");
	assert.deepEqual(restored.stack, painted.stack);
	const changed = draw(restored, "Bob");
	assert.throws(() => step(changed, "redo"), /changed/);
	const redone = step(step(changed, "undo", "Bob"), "redo");
	assert.deepEqual(redone.stack, removed.stack);
});

it("drops only abandoned history rows and bounds undo retention", () => {
	let book = draw(draw(emptyBook(), "Alice"), "Bob");
	book = step(step(book, "undo"), "undo", "Bob");
	const noChange = apply(book, { op: "visibility", layer: 0, visible: true });
	assert.equal(book, noChange);
	const { after, book: next } = editBook(book, "Alice", { kind: "draw", draw: { id: "branch", layer: 0, ink } });
	assert.deepEqual([...after.strokes], ["branch", "line-1"]);
	assert.deepEqual(headsOf(next).redo, ["Bob"]);
	book = step(next, "redo", "Bob");
	for (let i = 0; i < MAX_HISTORY + 2; i++) {
		book = draw(book, "Bob");
	}
	assert.equal(book.history.length, MAX_HISTORY);
	for (let i = 0; i < MAX_HISTORY; i++) {
		book = step(book, "undo", "Bob");
	}
	assert.equal(book.stack.layers[0].marks.length, 4);
	assert.throws(() => step(book, "undo", "Bob"), /changed/);
});
