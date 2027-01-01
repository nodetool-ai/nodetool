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
import {
	type Edit,
	MAX_CLIPS,
	MEDIA_CHUNK_BYTES,
	type PreparedMedia,
	type TimelineId,
	TimelineKind,
} from "../contract.ts";
import { type StagedPlugin, stagePlugin } from "./stage.ts";

let staged: StagedPlugin;
let server: TestServer;
let workspace: WorkspaceId;
let alice: PagePerson;
let bob: PagePerson;
let viewer: PagePerson;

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

async function create() {
	return server.host.root(async (ctx) => {
		const { thing } = await makeThing(
			await ctx.get(Things, {}),
			TimelineKind,
			{
				workspace,
				name: "Visit",
				input: {},
				by: { kind: "person", person: alice.person },
			},
			ctx,
		);
		return thing;
	}, context);
}

function open<T>(
	thing: TimelineId,
	principal: PagePerson,
	visit: (ref: Reference<typeof TimelineKind.contract>, ctx: Ctx<PiRoamPrincipal>) => Promise<T>,
): Promise<T> {
	return server.host.root(
		async (ctx) => {
			const ref = await ctx.get(TimelineKind.contract, { workspace, thing });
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

const title: Edit = { op: "addText", text: "Visit", id: "greet", trackId: "titles", startMs: 500, durationMs: 2_500 };
const apply = (thing: TimelineId, expectedRevision: number, edits: Edit[], principal = alice) =>
	open(thing, principal, (ref, ctx) => ref.apply!({ expectedRevision, edits }, ctx));

it("streams a participant's accepted edit to viewers without granting mutations", async () => {
	const timeline = await create();
	await open(timeline, viewer, async (read, ctx) => {
		assert.equal(read.sequence!.value.revision, 0);
		assert.equal(read.apply, undefined);
		assert.equal(read.importMedia, undefined);
		assert.equal(read.undo, undefined);
		assert.equal(read.redo, undefined);
		assert.equal(read.canUndo!.value, false);
		assert.deepEqual(await apply(timeline, 0, [title], bob), { revision: 1 });
		const live = await until(read.sequence!, ({ revision }) => revision === 1, within("live title", ctx));
		assert.deepEqual(live.clips[0].body, { kind: "text", text: "Visit", position: "center" });
	});
});

it("serializes concurrent edits and keeps stale or invalid batches out of history", async () => {
	const timeline = await create();
	await apply(timeline, 0, [title]);
	const writes = await Promise.allSettled(
		["Dawn", "Dusk"].map((text) => apply(timeline, 1, [{ op: "update", id: "greet", text }])),
	);
	assert.equal(writes.filter(({ status }) => status === "fulfilled").length, 1);
	await assert.rejects(
		apply(timeline, 2, [
			{ op: "delete", id: "greet" },
			{ op: "delete", id: "missing" },
		]),
	);
	await assert.rejects(apply(timeline, 2, []));
	await assert.rejects(
		apply(
			timeline,
			2,
			Array.from({ length: MAX_CLIPS }, () => title),
		),
	);
	await open(timeline, bob, async (ref, ctx) => {
		assert.equal(ref.canUndo!.value, false);
		await assert.rejects(ref.undo!({ expectedRevision: 2 }, ctx));
	});
	await open(timeline, alice, async (ref, ctx) => {
		assert.equal(ref.sequence!.value.clips.length, 1);
		assert.equal(ref.canUndo!.value, true);
		assert.deepEqual(await ref.undo!({ expectedRevision: 2 }, ctx), { revision: 3 });
		assert.deepEqual(await ref.redo!({ expectedRevision: 3 }, ctx), { revision: 4 });
		await assert.rejects(ref.undo!({ expectedRevision: 2 }, ctx));
	});
});

it("isolates immutable media across timelines and hides removed files until undo", async () => {
	const timeline = await create();
	const other = await create();
	const file: PreparedMedia = {
		expectedRevision: 0,
		id: "field",
		name: "Field.wav",
		mime: "audio/wav",
		data: new TextEncoder().encode("RIFF....WAVEfmt "),
		startMs: 0,
		durationMs: 5000,
		trackId: "audio",
	};
	await open(timeline, alice, async (ref, ctx) => {
		await assert.rejects(ref.importMedia!({ ...file, mime: "image/png", trackId: "picture" }, ctx));
		await assert.rejects(ref.importMedia!({ ...file, trackId: "titles" }, ctx));
		assert.deepEqual(await ref.importMedia!(file, ctx), { revision: 1 });
		const sequence = await until(ref.sequence!, (item) => item.revision === 1, within("clip", ctx));
		const body = sequence.clips[0].body;
		assert.ok(body.kind === "audio");
		assert.ok(!("data" in body));
		const input = { mediaId: body.mediaId };
		await open(other, alice, async (foreign, ctx) => {
			await assert.rejects(foreign.readMedia!(input, ctx));
		});
		await open(timeline, viewer, async (read, ctx) => {
			const stored = await read.readMedia!(input, ctx);
			assert.equal(stored.mime, file.mime);
			assert.deepEqual([...stored.data], [...file.data]);
		});
		await ref.apply!({ expectedRevision: 1, edits: [{ op: "delete", id: file.id }] }, ctx);
		await assert.rejects(ref.readMedia!(input, ctx));
		await ref.undo!({ expectedRevision: 2 }, ctx);
		assert.deepEqual([...(await ref.readMedia!(input, ctx)).data], [...file.data]);
	});
});

it("transfers multi-chunk uploads with actor scoping and reads back in bounded slices", async () => {
	const timeline = await create();
	const totalBytes = MEDIA_CHUNK_BYTES * 2 + 1234;
	const wav = new Uint8Array(totalBytes);
	wav.set(new TextEncoder().encode("RIFF"), 0);
	wav.set(new TextEncoder().encode("WAVEfmt "), 8);
	for (let i = 44; i < totalBytes; i++) {
		wav[i] = i % 251;
	}
	await open(timeline, alice, async (ref, ctx) => {
		const uploadId = "chunked-upload-1";
		const total = Math.ceil(totalBytes / MEDIA_CHUNK_BYTES);
		assert.equal(total, 3);
		for (let index = 0; index < total; index++) {
			const start = index * MEDIA_CHUNK_BYTES;
			const data = wav.subarray(start, Math.min(totalBytes, start + MEDIA_CHUNK_BYTES));
			const ack = await ref.uploadMediaChunk!({ uploadId, index, total, data }, ctx);
			assert.equal(ack.received, index + 1);
		}
		// Another participant cannot commit Alice's staged upload.
		await open(timeline, bob, async (other, bobCtx) => {
			await assert.rejects(
				other.importMedia!(
					{
						expectedRevision: 0,
						id: "stolen",
						name: "Stolen.wav",
						mime: "audio/wav",
						uploadId,
						startMs: 0,
						durationMs: 4000,
						trackId: "audio",
					},
					bobCtx,
				),
			);
		});
		assert.deepEqual(
			await ref.importMedia!(
				{
					expectedRevision: 0,
					id: "large-wav",
					name: "Large.wav",
					mime: "audio/wav",
					uploadId,
					startMs: 0,
					durationMs: 4000,
					trackId: "audio",
				},
				ctx,
			),
			{ revision: 1 },
		);
		const sequence = await until(ref.sequence!, (item) => item.revision === 1, within("chunked clip", ctx));
		const body = sequence.clips[0].body;
		assert.equal(body.kind, "audio");
		// Read back in bounded chunks and confirm byte-for-byte equality.
		const assembled = new Uint8Array(totalBytes);
		let offset = 0;
		while (offset < totalBytes) {
			const slice = await ref.readMedia!({ mediaId: body.mediaId, offset, length: MEDIA_CHUNK_BYTES }, ctx);
			assert.equal(slice.mime, "audio/wav");
			assert.equal(slice.totalBytes, totalBytes);
			assembled.set(slice.data, offset);
			offset += slice.data.byteLength;
		}
		assert.deepEqual(assembled, wav);
	});
});

it("degrades cleanly when nodetool.connect is absent and stores large NodeTool-backed clips without local bytes", async () => {
	const timeline = await create();
	await open(timeline, viewer, async (read, ctx) => {
		const status = await read.connectStatus!({}, ctx);
		assert.equal(status.configured, false);
		assert.equal(status.online, false);
		const runs = await read.listRuns!({}, ctx);
		assert.deepEqual(runs.runs, []);
	});
	await open(timeline, alice, async (ref, ctx) => {
		await assert.rejects(ref.issueUploadUrl!({}, ctx));
		const largeBytes = 120 * 1024 * 1024;
		assert.deepEqual(
			await ref.importNodeToolMedia!(
				{
					expectedRevision: 0,
					id: "nt-clip-1",
					trackId: "picture",
					startMs: 0,
					durationMs: 10_000,
					name: "BigShot.mp4",
					kind: "video",
					assetRef: "nt-media-123",
					byteLength: largeBytes,
				},
				ctx,
			),
			{ revision: 1 },
		);
		const sequence = await until(ref.sequence!, (item) => item.revision === 1, within("nodetool clip", ctx));
		const body = sequence.clips[0].body;
		assert.equal(body.kind, "video");
		assert.equal(body.storage, "nodetool");
		assert.equal(body.assetRef, "nt-media-123");
		assert.equal(body.byteLength, largeBytes);
		// issueMediaUrl fails gracefully when nodetool.connect is absent
		await assert.rejects(ref.issueMediaUrl!({ mediaId: body.mediaId }, ctx));
	});
});
