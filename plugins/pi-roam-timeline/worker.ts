import { Buffer } from "node:buffer";
import {
	agentTool,
	arr,
	defineFacet,
	int,
	obj,
	opt,
	str,
	Workspace,
	WorkspaceId,
	withTicks,
} from "@earendil-works/pi-roam/v1";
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
import { type Budget, thingMention } from "@earendil-works/pi-roam/v1/worker/mentions";
import {
	Clip,
	editArgs,
	MAX_CLIPS,
	MAX_EDITS,
	Revision,
	type Sequence,
	TimelineId,
	TimelineKind,
	Track,
} from "./contract.ts";

const FROM = `Use a timeline ID from make or ${agentTool(Workspace.name, "things")}.`;
const PAGE = 10;

export default defineFacet((_host, self) => {
	thingTools(self, TimelineKind, {
		description: "Cut a shared timeline of video, stills, audio and text.",
		instructions: [
			"Read before editing. Times are integer milliseconds. Use a unique ID of letters, digits, _ or - for each new clip and track.",
			"Add text to overlay tracks. Images and videos use video tracks, sound uses audio tracks. People import files in the editor.",
			"Clips must last at least 100 ms and cannot overlap on one track. Set inPointMs for a source trim. Split at absolute atMs.",
			"Use the latest revision as expectedRevision. Read again if it changed, including between pages.",
		].join(" "),
		tools: ({ here }) => [make(here), read(), edit()],
	});
	thingMention(self, TimelineKind, {
		expand: async (ref, budget) => {
			const reader = withTicks(ref, "read");
			if (!reader) {
				return { kind: "unavailable" };
			}
			const { text, cut } = mention(reader.sequence.value, budget);
			return {
				kind: "expanded",
				content: text ? [{ type: "text", text }] : [],
				...(cut && { cut: `Read the full timeline with ${agentTool(TimelineKind.name, "read")}.` }),
			};
		},
	});
});

export function mention(sequence: Sequence, budget: Budget) {
	const entries: string[] = [];
	let remaining = budget.bytes;
	const { revision, tracks, clips } = sequence;
	for (const entry of [{ revision, tracks: tracks.length, clips: clips.length }, ...tracks, ...clips]) {
		const line = JSON.stringify(entry);
		remaining -= Buffer.byteLength(line) + Number(entries.length > 0);
		if (remaining < 0 || entries.length >= budget.lines) {
			return { text: entries.join("\n"), cut: true };
		}
		entries.push(line);
	}
	return { text: entries.join("\n"), cut: false };
}

function make(here: SessionObjects["here"]) {
	return defineTool({
		name: "make",
		description: `Create an empty timeline in this session or another workspace (${WORKSPACE_FROM}). ${MAKER_NOTE}`,
		parameters: obj({ workspace: opt(WorkspaceId), name: str({ min: 1, max: 200 }) }),
		structuredOutputSchema: obj({ timeline: TimelineId }),
		execute: async ({ workspace, name }, _api, context) =>
			answered({
				timeline: await chord(
					(ctx) => makeAsAgents(here, workspace, TimelineKind, { name, input: {} }, ctx),
					context,
				),
			}),
	});
}

function read() {
	return defineTool({
		name: "read",
		description: `Read tracks and clips by start time without media bytes. ${FROM} Pass next as offset for another page.`,
		parameters: obj({
			timeline: TimelineId,
			offset: opt(int({ min: 0, max: MAX_CLIPS })),
			limit: opt(int({ min: 1, max: PAGE })),
		}),
		structuredOutputSchema: obj({ revision: int(), tracks: arr(Track), clips: arr(Clip), next: opt(int()) }),
		replay: "safe",
		execute: async ({ timeline, offset = 0, limit = PAGE }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const reader = await getThingWith(TimelineKind, timeline, "read", ctx);
					const { revision, tracks, clips } = reader.sequence.value;
					const end = offset + limit;
					return { revision, tracks, clips: clips.slice(offset, end), ...(end < clips.length && { next: end }) };
				}, context),
			),
	});
}

function edit() {
	return defineTool({
		name: "edit",
		description: `Apply up to ${MAX_EDITS} edits together. ${FROM} A stale revision or invalid operation cancels the entire batch.`,
		parameters: obj({ timeline: TimelineId, ...editArgs }),
		structuredOutputSchema: Revision,
		execute: async ({ timeline, ...args }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const writer = await getThingWith(TimelineKind, timeline, "edit", ctx);
					return writer.apply(args, ctx);
				}, context),
			),
	});
}
