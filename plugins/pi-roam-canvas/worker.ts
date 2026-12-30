import { agentTool, defineFacet, obj, opt, str, WorkspaceId, withTicks } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import {
	answered,
	defineTool,
	MAKER_NOTE,
	makeAsAgents,
	type SessionObjects,
	thingTools,
	WORKSPACE_FROM,
} from "@earendil-works/pi-roam/v1/worker/harness";
import { thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import { CanvasId, CanvasKind, MAX_PAGE } from "./contract.ts";
import { edit } from "./worker/edit.ts";
import { mentionText, read } from "./worker/read.ts";

export default defineFacet((_host, self) => {
	thingTools(self, CanvasKind, {
		description: "Create and edit shared canvases of notes, frames, images and drawings.",
		instructions: [
			"Use read before editing. Coordinates start at a card's top left, with x increasing right and y down.",
			"Arrow endpoints and ink points range from 0 to 1 within their card. Images use a mediaId from the same board.",
			"Supply a card's latest version as expectedVersion when changing or erasing it. Read again after a conflict.",
		].join(" "),
		tools: ({ here }) => [make(here), read(), edit()],
	});
	thingMention(self, CanvasKind, {
		expand: async (ref, budget, ctx) => {
			const reader = withTicks(ref, "read");
			if (!reader) {
				return { kind: "unavailable" };
			}
			const page = await reader.readPage({ limit: Math.max(1, Math.min(MAX_PAGE, budget.lines)) }, ctx);
			const { text, more: clipped, shortened } = mentionText(page.cards, budget);
			const more = clipped + page.more;
			const omitted = [];
			if (shortened) {
				omitted.push("full labels");
			}
			if (more > 0) {
				omitted.push(`the remaining ${more} ${more === 1 ? "card" : "cards"}`);
			}
			return {
				kind: "expanded",
				content: text ? [{ type: "text", text }] : [],
				...(omitted.length > 0 && {
					cut: `Read ${omitted.join(" and ")} with ${agentTool(CanvasKind.name, "read")}.`,
				}),
			};
		},
	});
});

function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description: `Creates an empty canvas in this session or another workspace (${WORKSPACE_FROM}). Returns its board ID. ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), name: str({ min: 1, max: 200 }) }),
		structuredOutputSchema: obj({ board: CanvasId }),
		execute: async ({ workspace, name }, _api, context) =>
			answered({
				board: await chord((ctx) => makeAsAgents(here, workspace, CanvasKind, { name, input: {} }, ctx), context),
			}),
	});
}
