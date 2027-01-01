import assert from "node:assert/strict";
import { after, before, it } from "node:test";
import { BACKGROUND_CONTEXT as context, epochNow, epochPlus, sessionOf, Workspace } from "@earendil-works/pi-roam/v1";
import { thingMentionType } from "@earendil-works/pi-roam/v1/mentions";
import {
	builtInPlugin,
	owner,
	ROOT_CONVERSATION,
	TEST_MODEL_PROVIDER,
	type TestHarness,
	type TestServer,
	testHarness,
	testServer,
} from "@earendil-works/pi-roam/v1/testing";
import { fauxAssistantMessage, fauxText, fauxToolCall } from "@earendil-works/pi-roam/v1/worker";
import { Expansion } from "@earendil-works/pi-roam/v1/worker/mentions";
import { SketchKind } from "../contract.ts";
import { type StagedPlugin, stagePlugin } from "./stage.ts";

let staged: StagedPlugin;
let server: TestServer;
let harness: TestHarness;

before(async () => {
	staged = await stagePlugin();
	server = await testServer({ plugins: [staged.dir, TEST_MODEL_PROVIDER] }, context);
	harness = await testHarness(server, { plugins: [staged.dir, builtInPlugin("mentions")] }, context);
});

after(async () => {
	try {
		await harness?.close(context);
	} finally {
		try {
			await server?.close(context);
			if (server) {
				assert.deepEqual(server.errors, []);
			}
		} finally {
			await staged?.cleanup();
		}
	}
});

async function run(code: string, fails = false) {
	harness.respond([
		fauxAssistantMessage([fauxToolCall("codemode", { code })], { stopReason: "toolUse" }),
		fauxAssistantMessage([fauxText("Done.")]),
	]);
	assert.equal((await harness.ask("Draw on the sketch.", context)).status, "done");
	const result = harness
		.results()
		.filter(({ tool }) => tool === "codemode")
		.at(-1);
	assert.ok(result);
	assert.equal(Boolean(result.isError), fails, result.text);
	return result.text;
}

const setup = `
	const { sketch } = await tools.nodetool__sketch__drawing__make({ name: "Study" });
	const read = await tools.nodetool__sketch__drawing__read({ sketch });
	const created = await tools.nodetool__sketch__drawing__edit({
		sketch, expectedRevision: read.paper.revision, change: { op: "add", name: "Ink" }
	});
	const layer = created.layers[1].id;
	const stroke = { tool: "brush", color: "#cc4400", size: 12, opacity: 73, points: [{ x: 1, y: 1 }, { x: 50, y: 80 }] };
	const edit = { sketch, expectedRevision: created.revision, change: { op: "paint", layer, strokes: [stroke,{ ...stroke,tool:"eraser" }] } };
	const painted = await tools.nodetool__sketch__drawing__edit(edit);
`;

it("creates a sketch, reads full strokes in order and rejects stale edits", async () => {
	const answer = await run(`${setup}
		let refused = false;
		try { await tools.nodetool__sketch__drawing__edit(edit); } catch { refused = true; }
		const first = await tools.nodetool__sketch__drawing__read({ sketch, limit: 1 });
		const last = await tools.nodetool__sketch__drawing__read({ sketch, after: first.next });
		return { refused, count: last.paper.layers[1].strokes, same: first.strokes[0].layer === layer, points: first.strokes[0].ink.points, end: last.strokes[0].ink.tool };
	`);
	assert.deepEqual(JSON.parse(answer.slice(answer.indexOf("{"))), {
		refused: true,
		count: 2,
		same: true,
		points: [
			{ x: 1, y: 1 },
			{ x: 50, y: 80 },
		],
		end: "eraser",
	});
});

it("expands a sketch mention to the current layer summary", async () => {
	const answer = await run(`${setup} return { sketch };`);
	const { sketch } = JSON.parse(answer.slice(answer.indexOf("{")));
	const {
		mentions: [entry],
	} = await harness.host.root(async (ctx) => {
		const expansion = await ctx.get(Expansion, {});
		return expansion.expand(
			{
				conversation: ROOT_CONVERSATION,
				text: "@Study",
				mentions: [
					{
						type: thingMentionType(SketchKind).name,
						label: "Study",
						at: 0,
						end: 6,
						subject: { workspace: harness.workspace, thing: sketch },
					},
				],
				deadline: epochPlus(epochNow(), 10000),
			},
			ctx,
		);
	}, context);
	assert.equal(entry.mention.outcome, "expanded");
	const text = entry.content.map((block) => (block.type === "text" ? block.text : "")).join("");
	assert.match(text, /"name":"Ink"/);
	assert.match(text, /"strokes":2/);
	assert.doesNotMatch(text, /points/);
});

it("checks edit access again after the agent becomes a viewer", async () => {
	const answer = await run(`${setup} return { sketch, layer };`);
	const { sketch, layer } = JSON.parse(answer.slice(answer.indexOf("{")));
	const party = { kind: "agent", session: sessionOf(harness.workspace) } as const;
	const principal = await owner(server, context);
	const role = (role: "viewer" | "editor") =>
		server.host.root(
			async (ctx) => {
				const workspace = await ctx.get(Workspace, { workspace: harness.workspace });
				await workspace.setRole!({ party, role }, ctx);
			},
			context,
			{ principal },
		);
	await role("viewer");
	try {
		const args = { sketch, expectedRevision: 2, change: { op: "remove", layer } };
		const refused = await run(`return await tools.nodetool__sketch__drawing__edit(${JSON.stringify(args)});`, true);
		assert.match(refused, /may read .* but not edit/i);
	} finally {
		await role("editor");
	}
});
