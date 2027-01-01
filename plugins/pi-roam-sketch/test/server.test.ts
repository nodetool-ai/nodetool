import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import {
	type Ctx,
	BACKGROUND_CONTEXT as context,
	type PiRoamPrincipal,
	type Reference,
	until,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { makeThing, Things } from "@earendil-works/pi-roam/v1/server";
import {
	owner,
	type PagePerson,
	person,
	type TestServer,
	testServer,
	thingsStore,
	within,
} from "@earendil-works/pi-roam/v1/testing";
import { type Ink, MAX_POINTS, type SketchId, SketchKind } from "../contract.ts";
import { type StagedPlugin, stagePlugin } from "./stage.ts";

let staged: StagedPlugin;
let server: TestServer;
let workspace: WorkspaceId;
let alice: PagePerson;
let bob: PagePerson;
let viewer: PagePerson;
const ink: Ink = { tool: "brush", size: 15, color: "#7865aa", opacity: 77, points: [{ x: 25, y: 30, pressure: 56 }] };
const png =
	"data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFAAH/VscvDQAAAABJRU5ErkJggg==";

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

async function create(): Promise<SketchId> {
	return server.host.root(async (ctx) => {
		const { thing } = await makeThing(
			await ctx.get(Things, {}),
			SketchKind,
			{
				workspace,
				name: "Sketch",
				input: {},
				by: { kind: "person", person: alice.person },
			},
			ctx,
		);
		return thing;
	}, context);
}

function open<T>(
	thing: SketchId,
	principal: PagePerson,
	visit: (ref: Reference<typeof SketchKind.contract>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return server.host.root(
		async (ctx) => {
			const ref = await ctx.get(SketchKind.contract, { workspace, thing });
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

it("streams a participant's strokes to a viewer without granting any edits", async () => {
	const thing = await create();
	await open(thing, viewer, async (read, ctx) => {
		assert.ok(read.granted.has("read"));
		for (const method of ["draw", "apply", "undo", "redo", "importImage"] as const) {
			assert.equal(read[method], undefined);
		}
		assert.equal(read.canUndo!.value, false);
		assert.equal(read.canRedo!.value, false);
		(await read.strokes!.watch(ctx)).start(async () => {});
		const paper = await open(thing, bob, (edit, writer) => edit.draw!({ id: "first", layer: 0, ink }, writer));
		const { rows } = await until(read.strokes!, ({ rows }) => rows.length === 1, within("paint", ctx));
		assert.deepEqual(rows[0].ink, ink);
		assert.equal(paper.layers[0].strokes, 1);
		assert.deepEqual(read.paper!.value, paper);
	});
});

it("undoes only my strokes, preserving order, other edits and redo across restart", async () => {
	const thing = await create();
	await open(thing, alice, async (edit, ctx) => {
		await edit.draw!({ id: "mine", layer: 0, ink }, ctx);
		await open(thing, bob, (other, writer) => other.draw!({ id: "bob", layer: 0, ink }, writer));
		await assert.rejects(edit.draw!({ id: "mine", layer: 0, ink }, ctx));
		await assert.rejects(edit.undo!({ expectedRevision: 1 }, ctx));
		await edit.undo!({ expectedRevision: 2 }, ctx);
		assert.equal(edit.canRedo!.value, true);
		assert.deepEqual(
			(await edit.readPage!({}, ctx)).strokes.map(({ id }) => id),
			["bob"],
		);
	});
	assert.deepEqual(server.errors, []);
	server = await server.restart(context);
	await open(thing, alice, async (edit, ctx) => {
		assert.equal(edit.canRedo!.value, true);
		await edit.redo!({ expectedRevision: 3 }, ctx);
		const first = await edit.readPage!({ limit: 1 }, ctx);
		assert.equal(first.strokes[0].id, "mine");
		assert.equal(first.next, first.strokes[0].order);
		const last = await edit.readPage!({ after: first.next }, ctx);
		assert.equal(last.strokes[0].id, "bob");
		assert.equal(last.next, undefined);
	});
});

it("serializes competing layer edits and rejects stale or invalid batches atomically", async () => {
	const thing = await create();
	const results = await Promise.allSettled(
		[alice, bob].map((person, i) =>
			open(thing, person, (edit, ctx) =>
				edit.apply!({ expectedRevision: 0, change: { op: "add", name: `Layer ${i + 2}` } }, ctx),
			),
		),
	);
	assert.equal(results.filter((item) => item.status === "fulfilled").length, 1);
	await open(thing, alice, async (edit, ctx) => {
		const paint = (strokes: Ink[]) =>
			edit.apply!({ expectedRevision: 1, change: { op: "paint", layer: 1, strokes } }, ctx);
		for (const wrong of [
			{ ...ink, size: 0 },
			{ ...ink, color: "1234567" },
			{ ...ink, points: [{ x: -1, y: 0 }] },
			{ ...ink, points: Array.from({ length: MAX_POINTS + 1 }, () => ({ x: 1, y: 1 })) },
			{ ...ink, points: Array.from({ length: MAX_POINTS }, (_, i) => ({ x: i % 2 ? 1279 : 0, y: 0 })) },
		]) {
			await assert.rejects(paint([ink, wrong]));
		}
		assert.equal((await edit.readPage!({}, ctx)).strokes.length, 0);
		const paper = await paint([ink, { ...ink, tool: "eraser" }]);
		assert.equal(paper.layers[1].strokes, 2);
		assert.equal(paper.revision, 2);
		await assert.rejects(paint([ink]));
		const undone = await edit.undo!({ expectedRevision: 2 }, ctx);
		assert.equal(undone.layers[1].strokes, 0);
	});
});

it("validates and scopes imported images to their drawing and active layer", async () => {
	const thing = await create();
	const other = await create();
	await open(thing, alice, async (edit, ctx) => {
		const image = (src: string) => edit.importImage!({ expectedRevision: 0, name: "Reference", src }, ctx);
		for (const bad of ["https://example.org/ref", "data:image/svg+xml;base64,YQ==", png.slice(0, -8)]) {
			await assert.rejects(image(bad));
		}
		const paper = await image(png);
		assert.equal(paper.layers[1].image, true);
		const readImage = () => edit.readImage!({ layer: 1 }, ctx);
		assert.equal((await readImage()).src, png);
		await open(other, alice, async (otherRef, c) => assert.rejects(otherRef.readImage!({ layer: 1 }, c)));
		await edit.apply!({ expectedRevision: 1, change: { op: "remove", layer: 1 } }, ctx);
		await assert.rejects(readImage());
		await edit.undo!({ expectedRevision: 2 }, ctx);
		assert.equal((await readImage()).src, png);
	});
});

it("degrades cleanly to offline mode when nodetool.connect is absent", async () => {
	const thing = await create();
	await open(thing, alice, async (edit, ctx) => {
		const status = await edit.connectStatus!({}, ctx);
		assert.equal(status.configured, false);
		assert.equal(status.online, false);
		const models = await edit.listModels!({ mode: "image_edit" }, ctx);
		assert.deepEqual(models.models, []);
		const runs = await edit.listRuns!({}, ctx);
		assert.deepEqual(runs.runs, []);
		await assert.rejects(edit.issueUploadUrl!({}, ctx));
		await assert.rejects(
			edit.generateLayer!(
				{
					expectedRevision: 0,
					mode: "image_edit",
					provider: "fal",
					model: "flux",
					prompt: "watercolor study",
				},
				ctx,
			),
		);
		// Importing a NodeTool media reference still creates an undoable image layer.
		const paper = await edit.importImage!({ expectedRevision: 0, name: "Remote Ref", mediaId: "media-1" }, ctx);
		assert.equal(paper.layers[1].image, true);
		// Reading a remote media layer while nodetool.connect is absent fails cleanly.
		await assert.rejects(edit.readImage!({ layer: 1 }, ctx));
		const undone = await edit.undo!({ expectedRevision: 1 }, ctx);
		assert.equal(undone.layers.length, 1);
	});
});
