import assert from "node:assert/strict";
import { it } from "node:test";
import { type CardContent, MAX_IMAGE_BYTES, MAX_IMAGES_BYTES } from "../contract.ts";
import { type Action, emptyBoard, type LiveCard, MAX_HISTORY, planEdit, type Targets } from "../server/history.ts";

/** Exercise retention with the production transaction planner and small image handles. */
function board() {
	let meta = emptyBoard();
	const live = new Map<string, LiveCard>();
	const journal = new Map<number, Targets>();
	const reads: number[] = [];
	const content: CardContent = {
		x: 0,
		y: 0,
		width: 40,
		height: 20,
		color: "neutral",
		body: { kind: "text", text: "One" },
	};
	const edit = async (action: Action, actor = "first") => {
		const plan = await planEdit(
			meta,
			actor,
			action,
			async (id) => live.get(id),
			async (id) => {
				reads.push(id);
				return journal.get(id);
			},
		);
		if (plan.entry) {
			journal.set(plan.entry.id, plan.entry.targets);
		}
		for (const id of plan.discarded) {
			journal.delete(id);
		}
		meta = plan.meta;
		for (const [id, state] of plan.writes) {
			if (state) {
				live.set(id, { state, version: meta.revision });
			} else {
				live.delete(id);
			}
		}
		return plan;
	};
	return {
		edit,
		reads,
		journal,
		add: (id: string, actor?: string) =>
			edit({ kind: "apply", changes: [{ id, expectedVersion: 0, card: content }] }, actor),
		image: (id: string) =>
			edit({
				kind: "apply",
				image: { id, bytes: MAX_IMAGE_BYTES },
				changes: [{ id, expectedVersion: 0, card: { ...content, body: { kind: "image", mediaId: id, alt: "" } } }],
			}),
		update: (id: string, card: CardContent | null, actor?: string) =>
			edit({ kind: "apply", changes: [{ id, expectedVersion: live.get(id)!.version, card }] }, actor),
		content,
	};
}

it("returns the stored cards in request order without writing or branching for an unchanged batch", async () => {
	const canvas = board();
	const [a] = (await canvas.add("a", "second")).result.cards;
	const [b] = (await canvas.add("b", "second")).result.cards;
	await canvas.add("c");
	const before = await canvas.edit({ kind: "undo" });
	const journal = structuredClone(canvas.journal);
	const { body, ...layout } = canvas.content;
	const unchanged = await canvas.edit({
		kind: "apply",
		changes: [b, a].map(({ id, version }) => ({ id, expectedVersion: version, card: { body, ...layout } })),
	});
	assert.deepEqual(unchanged.result.cards, [b, a]);
	assert.equal(unchanged.writes.size, 0);
	assert.equal(unchanged.entry, undefined);
	assert.deepEqual(unchanged.discarded, []);
	assert.deepEqual(unchanged.expired, []);
	assert.deepEqual(unchanged.meta, before.meta);
	assert.deepEqual(unchanged.heads, before.heads);
	assert.deepEqual(canvas.journal, journal);
});

it("discards unreachable redos transitively but preserves independent journal entries", async () => {
	const canvas = board();
	await canvas.add("c");
	await canvas.update("c", { ...canvas.content, x: 10 });
	await canvas.update("c", { ...canvas.content, x: 20 }, "second");
	await canvas.update("c", { ...canvas.content, x: 30 }, "third");
	await canvas.add("d", "second");
	await canvas.edit({ kind: "undo" }, "third");
	await canvas.edit({ kind: "undo" }, "second");
	await canvas.edit({ kind: "undo" }, "second");
	await canvas.edit({ kind: "undo" });
	assert.equal(canvas.journal.size, 5);
	const branch = await canvas.add("x");
	assert.deepEqual(branch.discarded, [2, 3, 4]);
	assert.deepEqual([...canvas.journal.keys()], [1, 5, branch.meta.revision]);
	assert.deepEqual(branch.heads.redo, ["second"]);
	assert.equal((await canvas.edit({ kind: "redo" }, "second")).result.cards[0].id, "d");
	await assert.rejects(canvas.edit({ kind: "redo" }, "third"));
});

it("keeps a collaborator's redo from the same live card stamp when an author branches", async () => {
	const canvas = board();
	await canvas.add("c");
	await canvas.update("c", { ...canvas.content, x: 11 }, "second");
	await canvas.edit({ kind: "undo" }, "second");
	await canvas.update("c", { ...canvas.content, x: 22 });
	await canvas.edit({ kind: "undo" });
	await assert.rejects(canvas.add("c"));
	assert.equal(canvas.journal.size, 3);
	const branch = await canvas.add("x");
	assert.deepEqual(branch.discarded, [4]);
	assert.deepEqual(branch.heads.redo, ["second"]);
	const replay = await canvas.edit({ kind: "redo" }, "second");
	assert.equal(replay.result.cards[0].x, 11);
});

it("reclaims a discarded import and dependent image move before reserving IDs", async () => {
	const canvas = board();
	const { body } = (await canvas.image("c")).result.cards[0];
	await canvas.update("c", { ...canvas.content, body, x: 20 }, "second");
	await canvas.edit({ kind: "undo" }, "second");
	await canvas.edit({ kind: "undo" });
	await assert.rejects(canvas.add("c", "third"));
	const replacement = await canvas.add("c");
	assert.deepEqual(replacement.discarded, [1, 2]);
	assert.deepEqual(replacement.expired, ["c"]);
	assert.deepEqual(replacement.meta.media, []);
	assert.deepEqual([...canvas.journal.keys()], [replacement.meta.revision]);
	assert.deepEqual(replacement.heads.redo, []);
});

it("keeps the next redo usable as another writer fills the history", async () => {
	const canvas = board();
	await canvas.add("a");
	await canvas.update("a", { ...canvas.content, x: 5 });
	await canvas.edit({ kind: "undo" });
	await canvas.edit({ kind: "undo" });
	for (let i = 0; i < MAX_HISTORY - 1; i++) {
		await canvas.add(String(i), "second");
	}
	const redone = await canvas.edit({ kind: "redo" });
	assert.equal(redone.result.cards[0].x, 0);
});

it("keeps card payloads out of board metadata and reads only the selected journal entry", async () => {
	const canvas = board();
	await canvas.add("one");
	for (let i = 0; i < 30; i++) {
		const result = await canvas.update("one", {
			...canvas.content,
			x: i + 1,
			body: { kind: "note", text: "X".repeat(4_000) },
		});
		assert.ok(!JSON.stringify(result.meta).includes("X".repeat(100)));
	}
	assert.equal(canvas.journal.size, 31);
	assert.deepEqual(canvas.reads, []);
	await canvas.edit({ kind: "undo" });
	assert.deepEqual(canvas.reads, [31]);
	await canvas.update("one", canvas.content);
	assert.equal(canvas.journal.size, 31);
	assert.ok(!canvas.journal.has(31));
	assert.deepEqual(canvas.reads, [31]);
});

it("evicts the oldest eligible endpoint, not the newest redo of an older branch", async () => {
	const canvas = board();
	await canvas.add("a");
	await canvas.add("b", "second");
	await canvas.add("c");
	await canvas.edit({ kind: "undo" });
	await canvas.edit({ kind: "undo" });
	for (let i = 0; i < MAX_HISTORY - 2; i++) {
		await canvas.add(String(i), "third");
	}
	assert.equal((await canvas.edit({ kind: "redo" })).result.cards[0].id, "a");
	assert.equal((await canvas.edit({ kind: "redo" })).result.cards[0].id, "c");
	await assert.rejects(canvas.edit({ kind: "undo" }, "second"));
	assert.equal(canvas.journal.size, MAX_HISTORY);
});

it("reclaims history-only images when a full board receives a replacement", async () => {
	const canvas = board();
	await canvas.add("unrelated", "second");
	for (let i = 0; i < MAX_IMAGES_BYTES / MAX_IMAGE_BYTES; i++) {
		await canvas.image(String(i));
	}
	await assert.rejects(canvas.image("overflow"));
	await canvas.update("0", null);
	const replacement = await canvas.image("replacement");
	assert.deepEqual(replacement.expired, ["0"]);
	assert.equal(replacement.meta.media.length, MAX_IMAGES_BYTES / MAX_IMAGE_BYTES);
	assert.equal(replacement.result.cards[0].id, "replacement");
	assert.equal(replacement.meta.history.length, 1 + MAX_IMAGES_BYTES / MAX_IMAGE_BYTES);
	assert.equal(canvas.journal.size, replacement.meta.history.length);
	assert.deepEqual((await canvas.edit({ kind: "undo" }, "second")).result.cards, []);
	assert.deepEqual((await canvas.edit({ kind: "undo" })).result.cards, []);
	for (let i = MAX_IMAGES_BYTES / MAX_IMAGE_BYTES - 1; i > 0; i--) {
		const result = await canvas.edit({ kind: "undo" });
		assert.ok(result.writes.has(String(i)));
	}
	await assert.rejects(canvas.edit({ kind: "undo" }));
});
