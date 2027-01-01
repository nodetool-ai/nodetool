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
import { TimelineKind } from "../contract.ts";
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
	assert.equal((await harness.ask("Update the timeline.", context)).status, "done");
	const result = harness
		.results()
		.filter(({ tool }) => tool === "codemode")
		.at(-1);
	assert.ok(result);
	assert.equal(Boolean(result.isError), fails, result.text);
	return result.text;
}

const setup = `
	const {timeline} = await tools.nodetool__timeline__sequence__make({name:"Cut"});
	const {revision,tracks} = await tools.nodetool__timeline__sequence__read({timeline});
	const edit = await tools.nodetool__timeline__sequence__edit({timeline, expectedRevision:revision, edits:[
		{op:"addText", id:"scene", text:"Nightfall", startMs:1000, durationMs:3000, trackId:tracks[0].id},
		{op:"split", id:"scene", atMs:2000, rightId:"part2"}
	]});`;

it("edits a cut through the worker, pages through the split and reports times on mention", async () => {
	const output = await run(`${setup}
		const first = await tools.nodetool__timeline__sequence__read({timeline,limit:1});
		const second = await tools.nodetool__timeline__sequence__read({timeline,offset:first.next});
		let rejected = false;
		try {
			await tools.nodetool__timeline__sequence__edit({timeline, expectedRevision:revision, edits:[{op:"delete",id:"scene"}]});
		} catch { rejected = true; }
		return {timeline, first:first.clips[0].durationMs, second:second.clips[0].startMs, rejected};
	`);
	const { timeline, ...details } = JSON.parse(output.slice(output.indexOf("{")));
	assert.deepEqual(details, { first: 1000, second: 2000, rejected: true });
	const answer = await harness.host.root(async (ctx) => {
		const expansion = await ctx.get(Expansion, {});
		return expansion.expand(
			{
				conversation: ROOT_CONVERSATION,
				text: "@Cut",
				mentions: [
					{
						type: thingMentionType(TimelineKind).name,
						label: "Cut",
						at: 0,
						end: 4,
						subject: { workspace: harness.workspace, thing: timeline },
					},
				],
				deadline: epochPlus(epochNow(), 10000),
			},
			ctx,
		);
	}, context);
	const [entry] = answer.mentions;
	assert.equal(entry.mention.outcome, "expanded");
	const text = entry.content.map((block) => (block.type === "text" ? block.text : "")).join("");
	assert.match(text, /Nightfall/);
	assert.match(text, /"startMs":2000/);
});

it("checks the agent's current grant at each write", async () => {
	const output = await run(`${setup} return {timeline};`);
	const { timeline } = JSON.parse(output.slice(output.indexOf("{")));
	const principal = await owner(server, context);
	const party = { kind: "agent", session: sessionOf(harness.workspace) } as const;
	const permit = (role: "editor" | "viewer") =>
		server.host.root(
			async (ctx) => {
				const workspace = await ctx.get(Workspace, { workspace: harness.workspace });
				await workspace.setRole!({ party, role }, ctx);
			},
			context,
			{ principal },
		);
	await permit("viewer");
	try {
		const args = { timeline, expectedRevision: 1, edits: [{ op: "delete", id: "scene" }] };
		const text = await run(`return await tools.nodetool__timeline__sequence__edit(${JSON.stringify(args)});`, true);
		assert.match(text, /may read .* but not edit/i);
	} finally {
		await permit("editor");
	}
});
