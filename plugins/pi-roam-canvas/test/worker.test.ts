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
import { type CanvasId, CanvasKind } from "../contract.ts";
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
			if (server) assert.deepEqual(server.errors, []);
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
	assert.equal((await harness.ask("Update the board.", context)).status, "done");
	const result = harness
		.results()
		.filter(({ tool }) => tool === "codemode")
		.at(-1);
	assert.ok(result);
	assert.equal(Boolean(result.isError), fails, result.text);
	return result.text;
}

const setup = `
	const { board } = await tools.nodetool__canvas__board__make({ name: "Study" });
	const note = { x: 0, y: 1, width: 120, height: 48, color: "yellow", body: { kind: "note", text: "First" } };
	const right = { ...note, x: 180, body: { kind: "text", text: "Second" } };
	const result = await tools.nodetool__canvas__board__edit({
		board, changes: [{ op: "add", card: note }, { op: "add", card: right }]
	});
	const [a, b] = result.cards;`;

it("makes, pages, changes and erases cards through the installed worker", async () => {
	const answer = await run(`${setup}
		const one = await tools.nodetool__canvas__board__read({ board, limit: 1 });
		const two = await tools.nodetool__canvas__board__read({ board, after: one.next, limit: 1 });
		const edit = await tools.nodetool__canvas__board__edit({ board, changes: [
			{ op: "change", id: a.id, expectedVersion: a.version, card: { ...note, y: 57 } },
			{ op: "erase", id: b.id, expectedVersion: b.version }
		] });
		const after = await tools.nodetool__canvas__board__read({ board });
		return {
			first: [one.cards[0].body.text, one.cards[0].width, one.more, one.next === a.z],
			second: [two.cards[0].body.text, two.cards[0].x, two.more],
			updated: [after.cards.length, after.cards[0].y, after.cards[0].version > a.version],
			erased: edit.erased[0] === b.id
		};
	`);
	assert.deepEqual(JSON.parse(answer.slice(answer.indexOf("{"))), {
		first: ["First", 120, 1, true],
		second: ["Second", 180, 0],
		updated: [1, 57, true],
		erased: true,
	});
});

it("rejects a stale batch without applying the earlier changes", async () => {
	const answer = await run(`${setup}
		await tools.nodetool__canvas__board__edit({ board, changes: [
			{ op: "change", id: b.id, expectedVersion: b.version, card: { ...right, x: 182 } }
		] });
		let refused = false;
		try {
			await tools.nodetool__canvas__board__edit({ board, changes: [
				{ op: "erase", id: a.id, expectedVersion: a.version },
				{ op: "change", id: b.id, expectedVersion: b.version, card: right }
			] });
		} catch { refused = true; }
		const { cards } = await tools.nodetool__canvas__board__read({ board });
		return { refused, positions: cards.map(c => c.x) };
	`);
	assert.deepEqual(JSON.parse(answer.slice(answer.indexOf("{"))), { refused: true, positions: [0, 182] });
});

async function expandBoard(board: CanvasId, count = 1) {
	const label = "Study";
	const mention = `@${label}`;
	const {
		mentions: [entry],
	} = await harness.host.root(async (ctx) => {
		const expansion = await ctx.get(Expansion, {});
		return expansion.expand(
			{
				conversation: ROOT_CONVERSATION,
				text: Array(count).fill(mention).join(" "),
				mentions: Array.from({ length: count }, (_, i) => {
					const at = i * (mention.length + 1);
					return {
						type: thingMentionType(CanvasKind).name,
						label,
						at,
						end: at + mention.length,
						subject: { workspace: harness.workspace, thing: board },
					};
				}),
				deadline: epochPlus(epochNow(), 10000),
			},
			ctx,
		);
	}, context);
	assert.ok(entry);
	assert.ok(entry.content.every((block) => block.type === "text"));
	return { outcome: entry.mention.outcome, text: entry.content.map((block) => block.text).join("") };
}

it("expands a canvas mention through the worker as labels and positions", async () => {
	const answer = await run(`${setup} return { board };`);
	const { board } = JSON.parse(answer.slice(answer.indexOf("{")));
	const { outcome, text } = await expandBoard(board);
	assert.equal(outcome, "expanded");
	assert.match(text, /"label":"First"/);
	assert.match(text, /"label":"Second"/);
	assert.match(text, /"x":180/);
});

it("marks a mention cut when its byte budget shortens labels but fits every card", async () => {
	const answer = await run(`${setup}
		const card = { ...note, body: { kind: "note", text: "é".repeat(3500) } };
		await tools.nodetool__canvas__board__edit({
			board, changes: Array.from({ length: 6 }, () => ({ op: "add", card }))
		});
		return { board };
	`);
	const { board } = JSON.parse(answer.slice(answer.indexOf("{")));
	const { outcome, text } = await expandBoard(board, 6);
	assert.equal(text.match(/"label":/g)?.length, 8);
	assert.ok(text.includes("…"));
	assert.equal(outcome, "cut");
	assert.ok(text.includes("nodetool__canvas__board__read"));
});

it("checks the agents' current edit permission at each call", async () => {
	const answer = await run(`${setup} return { board, id: a.id, expectedVersion: a.version };`);
	const { board, id, expectedVersion } = JSON.parse(answer.slice(answer.indexOf("{")));
	const party = { kind: "agent", session: sessionOf(harness.workspace) } as const;
	const principal = await owner(server, context);
	const role = (role: "viewer" | "editor") =>
		server.host.root(
			async (ctx) => {
				const here = await ctx.get(Workspace, { workspace: harness.workspace });
				await here.setRole!({ party, role }, ctx);
			},
			context,
			{ principal },
		);
	await role("viewer");
	try {
		const denied = await run(
			`return await tools.nodetool__canvas__board__edit(${JSON.stringify({
				board,
				changes: [{ op: "erase", id, expectedVersion }],
			})});`,
			true,
		);
		assert.match(denied, /may read .* but not edit/i);
	} finally {
		await role("editor");
	}
});
