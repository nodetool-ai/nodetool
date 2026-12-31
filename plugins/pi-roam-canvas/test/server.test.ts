import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type PluginName,
	type Reference,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	type PagePerson,
	person,
	refused,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import {
	type CanvasId,
	CanvasKind,
	type CardChange,
	type CardContent,
	MAX_CARDS,
	MAX_CHANGES,
	MAX_IMAGE_BYTES,
	MAX_POINTS,
	MAX_TEXT,
} from "../contract.ts";
import { MAX_HISTORY } from "../server/history.ts";
import { Store } from "../server/store.ts";
import { type StagedPlugin, stagePlugin } from "./stage.ts";

let staged: StagedPlugin;
let server: TestServer;
let workspace: WorkspaceId;
let alice: PagePerson;
let bob: PagePerson;
let viewer: PagePerson;
const maker = { kind: "plugin", plugin: "nodetool.canvas" as PluginName } as const;

before(async () => {
	staged = await stagePlugin();
	server = await testServer({ plugins: [staged.dir] }, context);
	workspace = (await thingsStore(server.host, context)).pi;
	alice = await owner(server, context);
	bob = await person(server, { name: "Bob", role: "participant", in: [workspace] }, context);
	viewer = await person(server, { name: "Viewer", role: "viewer", in: [workspace] }, context);
});

after(async () => {
	try {
		await server?.close(context);
		if (server) {
			assert.deepEqual(server.errors, []);
		}
	} finally {
		await staged?.cleanup();
	}
});

const board = (): Promise<CanvasId> =>
	server.host.root(async (ctx) => {
		const things = await ctx.get(Things, {});
		const result = await makeThing(
			things,
			CanvasKind,
			{
				workspace,
				name: "Canvas",
				input: {},
				by: maker,
			},
			ctx,
		);
		return result.thing;
	}, context);

function open<T>(
	thing: CanvasId,
	principal: PagePerson,
	visit: (ref: Reference<typeof CanvasKind.contract>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return server.host.root(
		async (ctx) => {
			const ref = await ctx.get(CanvasKind.contract, { workspace, thing });
			try {
				return await visit(ref, ctx);
			} finally {
				ref.release();
			}
		},
		context,
		{ principal },
	);
}

const content: CardContent = {
	x: 20,
	y: 30,
	width: 120,
	height: 100,
	color: "yellow",
	body: { kind: "note", text: "A" },
};
const change = (id: string, expectedVersion = 0, card: CardContent | null = content): CardChange => ({
	id,
	expectedVersion,
	card,
});
const apply = (id: CanvasId, changes: CardChange[], who = alice) =>
	open(id, who, (ref, ctx) => ref.apply!({ changes }, ctx));

it("grants viewers the live list without any mutation methods", async () => {
	const id = await board();
	await open(id, viewer, async (read, ctx) => {
		assert.ok(read.granted.has("read"));
		assert.equal(read.apply, undefined);
		assert.equal(read.importImage, undefined);
		assert.equal(read.undo, undefined);
		assert.equal(read.redo, undefined);
		assert.equal(read.canUndo!.value, false);
		assert.equal(read.canRedo!.value, false);
		(await read.cards!.watch(ctx)).start(async () => {});
		assert.equal(read.cards!.value.rows.length, 0);
		const result = await apply(id, [change("card")], bob);
		const live = await until(read.cards!, ({ rows }) => rows.length === 1, within("participant edit", ctx));
		assert.deepEqual(live.rows, result.cards);
	});
});

it("revokes a participant on an open board and invalidates their existing hold", async () => {
	const thing = await board();
	const access = await thingsStore(server.host, context);
	const outsider = await person(server, { name: "Outside" }, context);
	await refused(open(thing, outsider, async () => {}));
	await open(thing, bob, async (held, ctx) => {
		const [existing] = (await held.apply!({ changes: [change("before")] }, ctx)).cards;
		await access.setRole(
			{
				workspace,
				thing,
				party: { kind: "person", person: bob.person },
				role: "none",
				source: maker,
				by: maker,
			},
			ctx,
		);
		await until(
			held.state,
			(state) => state.kind === "failed" && state.cause.kind === "denied",
			within("lost access", ctx),
		);
		await assert.rejects(held.apply!({ changes: [change("after")] }, ctx));
		await assert.rejects(held.readPage!({}, ctx));
		await open(thing, alice, async (mine, ownerCtx) => {
			const { rows } = await until(mine.cards!, () => true, within("owner sees only earlier writes", ownerCtx));
			assert.deepEqual(rows, [existing]);
		});
	});
	await refused(open(thing, bob, async () => {}));
});

it("keeps both authors' history when one submits the other's unchanged card", async () => {
	const id = await board();
	const [b] = (await apply(id, [change("b")], bob)).cards;
	await apply(id, [change("a")]);
	await open(id, alice, (mine, ctx) => mine.undo!({}, ctx));
	const same = change("b", b.version);
	await assert.rejects(apply(id, []));
	await assert.rejects(apply(id, [same, same]));
	await assert.rejects(apply(id, [change("b", 0)]));
	await assert.rejects(apply(id, [change("b", b.version + 1)]));
	await assert.rejects(apply(id, [change("missing", 0, null)]));
	assert.deepEqual((await apply(id, [same])).cards, [b]);
	await open(id, alice, async (mine, ctx) => {
		assert.equal(mine.canRedo!.value, true);
		assert.equal(mine.canUndo!.value, false);
		const [restored] = (await mine.redo!({}, ctx)).cards;
		assert.equal(restored.id, "a");
		assert.equal(restored.version, 4);
	});
	await open(id, bob, async (other, ctx) => {
		assert.equal(other.canUndo!.value, true);
		assert.deepEqual(await other.undo!({}, ctx), { cards: [] });
	});
});

it("preserves unchanged members of a mixed batch in its version and undo", async () => {
	const id = await board();
	const [a, b] = (await apply(id, [change("a"), change("b")])).cards;
	const changes = [change("a", a.version), change("b", b.version, { ...content, x: 54 })];
	const { cards } = await apply(id, changes);
	assert.deepEqual(cards, [
		{ ...a, version: 2 },
		{ ...b, x: 54, version: 2 },
	]);
	const undone = await open(id, alice, (mine, ctx) => mine.undo!({}, ctx));
	assert.deepEqual(undone.cards, [
		{ ...a, version: 3 },
		{ ...b, version: 3 },
	]);
});

it("commits transforms atomically and refuses stale or duplicate changes", async () => {
	const id = await board();
	const [a, b] = (await apply(id, [change("a"), change("b")])).cards;
	const [edited] = (await apply(id, [change("b", b.version, { ...content, y: 42 })], bob)).cards;
	const moveA = change("a", a.version, { ...content, x: -18 });
	await assert.rejects(apply(id, [moveA, change("b", b.version)]));
	await assert.rejects(apply(id, [moveA, moveA]));
	const moved = await apply(id, [moveA, change("b", edited.version, { ...content, x: 50 })]);
	assert.deepEqual(
		moved.cards.map((card) => card.x),
		[-18, 50],
	);
	assert.ok(moved.cards[0].version > a.version);
	assert.equal(moved.cards[1].z, b.z);
	await assert.rejects(apply(id, [change("a", 0)]));
});

it("reads bounded, current pages across gaps and keeps a large drawing intact", async () => {
	const id = await board();
	const points = Array.from({ length: MAX_POINTS }, (_, i) => ({ x: i / MAX_POINTS, y: 1 - i / MAX_POINTS }));
	const [ink, gap, note] = (
		await apply(id, [
			change("stroke", 0, { ...content, body: { kind: "ink", width: 4, points } }),
			change("gap"),
			change("note"),
		])
	).cards;
	await open(id, viewer, async (read, ctx) => {
		const first = await read.readPage!({}, ctx);
		assert.deepEqual(first, { cards: [ink], next: ink.z, more: 2 });
		const [changed, other] = (
			await apply(id, [
				change("gap", gap.version, null),
				change("note", note.version, { ...content, x: 73 }),
				change("other"),
			])
		).cards;
		const second = await read.readPage!({ after: first.next, limit: 1 }, ctx);
		assert.deepEqual(second, { cards: [changed], next: changed.z, more: 1 });
		assert.deepEqual(await read.readPage!({ after: second.next }, ctx), { cards: [other], more: 0 });
		assert.deepEqual(await read.readPage!({ after: other.z }, ctx), { cards: [], more: 0 });
		await assert.rejects(read.readPage!({ limit: 0 }, ctx));
		await assert.rejects(read.readPage!({ limit: 65 }, ctx));
	});
});

it("limits read pages by encoded UTF-8 bytes before the requested count", async () => {
	const id = await board();
	const note = { ...content, body: { kind: "text" as const, text: "字".repeat(MAX_TEXT) } };
	const { cards } = await apply(
		id,
		Array.from({ length: 8 }, (_, index) => change(String(index), 0, note)),
	);
	await open(id, alice, async (mine, ctx) => {
		const page = await mine.readPage!({ limit: 8 }, ctx);
		assert.ok(page.cards.length > 0 && page.cards.length < cards.length);
		assert.ok(Buffer.byteLength(JSON.stringify(page.cards)) <= 48 * 1024);
		assert.equal(page.more, cards.length - page.cards.length);
		assert.deepEqual(page.cards, cards.slice(0, page.cards.length));
	});
});

it("serializes competing writes to the same version", async () => {
	const id = await board();
	const [card] = (await apply(id, [change("a")])).cards;
	const results = await Promise.allSettled(
		[alice, bob].map((actor, index) => apply(id, [change("a", card.version, { ...content, x: index })], actor)),
	);
	assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
});

it("refuses a stale group undo without disturbing another author's cards", async () => {
	const id = await board();
	const [a, b] = (await apply(id, [change("a"), change("b")])).cards;
	await open(id, bob, async (other, ctx) => {
		assert.equal(other.canUndo!.value, false);
		await assert.rejects(other.undo!({}, ctx));
		const {
			cards: [changed],
		} = await other.apply!({ changes: [change("b", b.version, { ...content, y: 62 })] }, ctx);
		await open(id, alice, async (mine, aCtx) => {
			await assert.rejects(mine.undo!({}, aCtx));
			const { rows } = await until(mine.cards!, ({ rows }) => rows[1]?.y === 62, within("Bob's move", aCtx));
			assert.deepEqual(rows, [a, changed]);
		});
		const {
			cards: [restored],
		} = await other.undo!({}, ctx);
		assert.ok(restored.version > changed.version);
		await assert.rejects(other.apply!({ changes: [change("b", b.version)] }, ctx));
		assert.equal(restored.y, b.y);
	});
	await open(id, alice, async (mine, ctx) => {
		assert.deepEqual(await mine.undo!({}, ctx), { cards: [] });
		const { cards } = await mine.redo!({}, ctx);
		assert.deepEqual(
			cards.map(({ id, z }) => ({ id, z })),
			[
				{ id: "a", z: a.z },
				{ id: "b", z: b.z },
			],
		);
	});
});

it("preserves independent undo branches across edits and a server restart", async () => {
	const id = await board();
	const [card] = (await apply(id, [change("mine")])).cards;
	await apply(id, [change("mine", card.version, null)]);
	await open(id, alice, (mine, ctx) => mine.undo!({}, ctx));
	await apply(id, [change("theirs")], bob);
	await open(id, bob, (other, ctx) => other.undo!({}, ctx));
	assert.deepEqual(server.errors, []);
	server = await server.restart(context);
	await open(id, alice, async (mine, ctx) => {
		const { rows } = await until(mine.cards!, ({ rows }) => rows.length === 1, within("reopened board", ctx));
		assert.equal(rows[0].id, "mine");
		assert.equal(mine.canRedo!.value, true);
		await mine.apply!({ changes: [change("mine", rows[0].version, { ...content, y: 77 })] }, ctx);
		await assert.rejects(mine.redo!({}, ctx));
	});
	await open(id, bob, async (other, ctx) => {
		assert.equal(other.canRedo!.value, true);
		assert.equal((await other.redo!({}, ctx)).cards[0].id, "theirs");
	});
});

it("disables conflicted undo and redo only until the other editor restores the shared stamp", async () => {
	const id = await board();
	const [a, b] = (await apply(id, [change("a"), change("b")])).cards;
	await open(id, alice, async (mine, ctx) => {
		const canUndo = async (expected: boolean) =>
			until(mine.canUndo!, (value) => value === expected, within("undo availability", ctx));
		const canRedo = async (expected: boolean) =>
			until(mine.canRedo!, (value) => value === expected, within("redo availability", ctx));
		assert.equal(mine.canUndo!.value, true);
		await open(id, bob, async (other, theirCtx) => {
			await other.apply!({ changes: [change("b", b.version, { ...content, x: 73 })] }, theirCtx);
			const fresh = await open(id, alice, async (ref) => ref.canUndo!.value);
			assert.equal(fresh, false);
			await canUndo(false);
			const [restored] = (await other.undo!({}, theirCtx)).cards;
			await canUndo(true);
			await mine.apply!(
				{ changes: [change("a", a.version, { ...content, x: 12 }), change("b", restored.version)] },
				ctx,
			);
			const [again] = (await mine.undo!({}, ctx)).cards;
			await canRedo(true);
			await other.apply!({ changes: [change("a", again.version, { ...content, x: 23 })] }, theirCtx);
			await canRedo(false);
			await assert.rejects(mine.redo!({}, ctx));
			await other.undo!({}, theirCtx);
			await canRedo(true);
			assert.equal((await mine.redo!({}, ctx)).cards[0].x, 12);
		});
	});
});

const png =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const image = { id: "photo", x: 4, y: 5, width: 100, height: 100, color: "neutral" as const, alt: "Sky", src: png };

it("lets Bob redo an independent addition when Alice abandons an edit his earlier redo needed", async () => {
	const id = await board();
	const [created] = (await apply(id, [change("c")])).cards;
	const [changed] = (await apply(id, [change("c", created.version, { ...content, x: 10 })])).cards;
	await apply(id, [change("c", changed.version, { ...content, x: 20 })], bob);
	await apply(id, [change("d")], bob);
	await open(id, bob, async (other, ctx) => {
		await other.undo!({}, ctx);
		await other.undo!({}, ctx);
	});
	await open(id, alice, (mine, ctx) => mine.undo!({}, ctx));
	await apply(id, [change("x")]);
	await open(id, bob, async (other, ctx) => {
		assert.equal(other.canRedo!.value, true);
		const { cards } = await other.redo!({}, ctx);
		assert.deepEqual(
			cards.map((card) => card.id),
			["d"],
		);
		await assert.rejects(other.redo!({}, ctx));
		const page = await other.readPage!({}, ctx);
		assert.deepEqual(
			page.cards.map((card) => card.id),
			["c", "d", "x"],
		);
		assert.equal(page.cards[0].x, created.x);
	});
});

it("drops bytes held by a discarded image move and accepts a replacement with the same card ID", async () => {
	const id = await board();
	const [photo] = (await open(id, alice, (mine, ctx) => mine.importImage!(image, ctx))).cards;
	assert.equal(photo.body.kind, "image");
	const { mediaId } = photo.body;
	await apply(id, [change(photo.id, photo.version, { ...content, body: photo.body, x: 73 })], bob);
	await open(id, bob, (other, ctx) => other.undo!({}, ctx));
	await open(id, alice, async (mine, ctx) => {
		await mine.undo!({}, ctx);
		assert.equal((await mine.readImage!({ mediaId }, ctx)).src, png);
		const [replacement] = (await mine.apply!({ changes: [change(photo.id)] }, ctx)).cards;
		assert.equal(replacement.body.kind, "note");
		await assert.rejects(mine.readImage!({ mediaId }, ctx));
	});
	await open(id, bob, async (other, ctx) => {
		assert.equal(other.canRedo!.value, false);
		await assert.rejects(other.redo!({}, ctx));
	});
});

it("clears the board, history and image records on deletion, even when cleanup runs twice", async (t) => {
	const deleted = await board();
	const retained = await board();
	const [photo] = (await open(deleted, alice, (ref, ctx) => ref.importImage!(image, ctx))).cards;
	assert.equal(photo.body.kind, "image");
	const mediaId = photo.body.mediaId;
	await apply(retained, [change("photo")]);
	const access = await thingsStore(server.host, context);
	await server.host.root(async (ctx) => {
		const store = await ctx.get(Store, {});
		try {
			const cards = async (board: CanvasId) => (await store.cards.onBoard.page({ board }, 10, ctx)).items;
			const history = async (board: CanvasId) => (await store.history.onBoard.page({ board }, 1, ctx)).items;
			assert.equal((await cards(deleted)).length, 1);
			assert.equal((await history(deleted)).length, 1);
			assert.equal((await store.readImage({ board: deleted, mediaId }, ctx)).src, png);
			await access.remove({ workspace, thing: deleted }, context);
			// Pi runs the kind's deletion hook in its persisted retirement job.
			await t.waitFor(async () => assert.deepEqual(await cards(deleted), []));
			assert.deepEqual(await history(deleted), []);
			assert.deepEqual(await store.readPage({ board: deleted }, ctx), { cards: [], more: 0 });
			await assert.rejects(store.readImage({ board: deleted, mediaId }, ctx));
			await store.drop({ board: deleted }, ctx);
			assert.equal((await cards(retained)).length, 1);
			assert.equal((await history(retained)).length, 1);
		} finally {
			store.release();
		}
	}, context);
});

it("keeps image bytes on their board and out of live cards, transforms and undo", async () => {
	const id = await board();
	const another = await board();
	const [photo] = (await open(id, bob, (ref, ctx) => ref.importImage!(image, ctx))).cards;
	assert.equal(photo.body.kind, "image");
	const mediaId = photo.body.mediaId;
	assert.ok(!JSON.stringify(photo).includes("base64"));
	const [moved] = (await apply(id, [change(photo.id, photo.version, { ...content, x: -12, body: photo.body })])).cards;
	assert.deepEqual(moved.body, photo.body);
	await open(id, alice, async (mine, ctx) => {
		await mine.apply!({ changes: [change(photo.id, moved.version, null)] }, ctx);
		const {
			cards: [restored],
		} = await mine.undo!({}, ctx);
		assert.deepEqual(restored.body, photo.body);
		assert.ok(!JSON.stringify(restored).includes("base64"));
	});
	const data = await open(id, viewer, (read, ctx) => read.readImage!({ mediaId }, ctx));
	assert.deepEqual(data, { src: png });
	const page = await open(id, viewer, (read, ctx) => read.readPage!({}, ctx));
	assert.deepEqual(page.cards[0].body, photo.body);
	assert.ok(!JSON.stringify(page).includes("base64"));
	await assert.rejects(open(another, alice, (ref, ctx) => ref.readImage!({ mediaId }, ctx)));
	await assert.rejects(apply(another, [change("cross", 0, { ...content, body: photo.body })]));
});

it("rejects links, active formats, mislabeled and oversized image bytes", async () => {
	const id = await board();
	await open(id, alice, async (ref, ctx) => {
		for (const src of [
			"https://example.com/image.jpg",
			"data:image/svg+xml;base64,PHN2Zy8+",
			png.replace("png", "jpeg"),
			"data:image/png;base64,AAAA",
			`data:image/png;base64,${Buffer.alloc(MAX_IMAGE_BYTES + 1).toString("base64")}`,
		]) {
			await assert.rejects(ref.importImage!({ ...image, src }, ctx));
		}
		assert.equal(ref.canUndo!.value, false);
		await ref.importImage!(image, ctx);
	});
});

it("accepts each drawing kind and bounds text, geometry, points and batch length", async () => {
	const id = await board();
	const from = { x: 0, y: 0 };
	const to = { x: 1, y: 1 };
	const bodies: CardContent["body"][] = [
		{ kind: "note", text: "note" },
		{ kind: "text", text: "words" },
		{ kind: "frame", text: "scope" },
		{ kind: "ink", points: [from, to], width: 2 },
		{ kind: "arrow", from, to, width: 3 },
	];
	const result = await apply(
		id,
		bodies.map((body) => change(body.kind, 0, { ...content, body })),
	);
	assert.deepEqual(
		result.cards.map(({ body }) => body),
		bodies,
	);
	for (const card of [
		{ ...content, height: 0 },
		{ ...content, body: { kind: "text" as const, text: "x".repeat(MAX_TEXT + 1) } },
		{ ...content, body: { kind: "ink" as const, points: Array(MAX_POINTS + 1).fill(from), width: 2 } },
		{ ...content, body: { kind: "arrow" as const, from, to: { x: 1.5, y: 0 }, width: 2 } },
	]) {
		await assert.rejects(apply(id, [change("invalid", 0, card)]));
	}
	await assert.rejects(
		apply(
			id,
			Array.from({ length: MAX_CHANGES + 1 }, (_, i) => change(String(i))),
		),
	);
});

it("evicts expired image bytes and refuses a board past capacity", async () => {
	const id = await board();
	const [photo] = (await open(id, alice, (mine, ctx) => mine.importImage!(image, ctx))).cards;
	assert.equal(photo.body.kind, "image");
	const mediaId = photo.body.mediaId;
	await apply(id, [change(photo.id, photo.version, null)]);
	for (let i = 0; i < MAX_HISTORY; i++) {
		await apply(id, [change(String(i))], bob);
	}
	await open(id, alice, async (mine, ctx) => {
		assert.equal(mine.canUndo!.value, false);
		await assert.rejects(mine.readImage!({ mediaId }, ctx));
	});
	for (let i = MAX_HISTORY; i < MAX_CARDS; i += MAX_CHANGES) {
		await apply(
			id,
			Array.from({ length: Math.min(MAX_CHANGES, MAX_CARDS - i) }, (_, n) => change(String(i + n))),
		);
	}
	await assert.rejects(apply(id, [change("overflow")]));
	await open(id, alice, async (mine, ctx) => {
		const [first] = (await mine.readPage!({ limit: 1 }, ctx)).cards;
		await mine.apply!({ changes: [change(first.id, first.version, null)] }, ctx);
		await apply(id, [change("replacement")], bob);
		await until(mine.canUndo!, (value) => !value, within("undo would exceed board capacity", ctx));
		await assert.rejects(mine.undo!({}, ctx));
		await open(id, bob, (other, theirCtx) => other.undo!({}, theirCtx));
		await until(mine.canUndo!, (value) => value, within("space for undo", ctx));
		assert.equal((await mine.undo!({}, ctx)).cards[0].id, first.id);
	});
});
