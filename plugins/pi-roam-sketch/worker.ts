import { Buffer } from "node:buffer";
import { agentTool, defineFacet, obj, opt, str, Workspace, WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	getThingWith,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import {
	Change,
	HEIGHT,
	MAX_BATCH,
	MAX_PAGE,
	Page,
	Paper,
	pageParams,
	Revision,
	SketchId,
	SketchKind,
	WIDTH,
} from "./contract.ts";

const source = `Use a sketch ID from make or ${agentTool(Workspace.name, "things")}.`;

function tools(here: SessionObjects["here"]) {
	const make = defineTool({
		name: "make",
		description: `Create a blank sketch in this session or another workspace (${WORKSPACE_FROM}). Returns its sketch ID. ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), name: str({ min: 1, max: 200 }) }),
		structuredOutputSchema: obj({ sketch: SketchId }),
		execute: async ({ workspace, name }, _api, context) =>
			answered({
				sketch: await chord((ctx) => makeAsAgents(here, workspace, SketchKind, { name, input: {} }, ctx), context),
			}),
	});
	const read = defineTool({
		name: "read",
		description: `Read the revision, all layers in bottom-to-top order and up to ${MAX_PAGE} strokes. Pass next as after for the next page. Imported images are marked on their layer. ${source}`,
		parameters: obj({ sketch: SketchId, ...pageParams }),
		structuredOutputSchema: Page,
		replay: "safe",
		execute: async ({ sketch, ...page }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const reader = await getThingWith(SketchKind, sketch, "read", ctx);
					return reader.readPage(page, ctx);
				}, context),
			),
	});
	const edit = defineTool({
		name: "edit",
		description: `Edit a layer or paint up to ${MAX_BATCH} strokes together on a visible layer. Use expectedRevision from read.paper or the last edit. Returns the new paper with revision and layer IDs. Removing the last layer leaves a blank one. ${source}`,
		parameters: obj({ sketch: SketchId, expectedRevision: Revision, change: Change }),
		structuredOutputSchema: Paper,
		execute: async ({ sketch, ...args }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const writer = await getThingWith(SketchKind, sketch, "edit", ctx);
					return writer.apply(args, ctx);
				}, context),
			),
	});
	return [make, read, edit];
}

export default defineFacet((_host, self) => {
	thingTools(self, SketchKind, {
		description: "Create, read and paint on shared layered sketches.",
		instructions: [
			`Read before editing, and again if the sketch changed. Use integer pixel coordinates on ${WIDTH} × ${HEIGHT} paper, with (0,0) at top left and y increasing down.`,
			"Color is #RRGGBB. Size is in pixels. Opacity and optional pressure are percentages from 1 to 100. Use one point for a dot. An eraser affects only its own layer.",
			"Add a layer for a new element. New layers appear on top. Removing a layer deletes its strokes and reference image.",
		].join(" "),
		tools: ({ here }) => tools(here),
	});
	thingMention(self, SketchKind, {
		expand: async (ref, budget, ctx) => {
			const reader = withTicks(ref, "read");
			if (!reader) {
				return { kind: "unavailable" };
			}
			const { paper } = await reader.readPage({ limit: 1 }, ctx);
			const lines = [
				JSON.stringify({ width: WIDTH, height: HEIGHT, revision: paper.revision }),
				...paper.layers.map((layer) => JSON.stringify(layer)),
			];
			const included: string[] = [];
			let remaining = budget.bytes;
			for (const line of lines) {
				const cost = Buffer.byteLength(line) + Number(included.length > 0);
				if (cost > remaining || included.length >= budget.lines) {
					break;
				}
				included.push(line);
				remaining -= cost;
			}
			return {
				kind: "expanded",
				content: included.length ? [{ type: "text", text: included.join("\n") }] : [],
				...(included.length < lines.length && {
					cut: `Read the remaining layers with ${agentTool(SketchKind.name, "read")}.`,
				}),
			};
		},
	});
});
