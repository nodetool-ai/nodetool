import { Buffer } from "node:buffer";
import { agentTool, obj, Workspace } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import type { Budget } from "@earendil-works/pi-roam/v1/worker/mentions";
import { CanvasId, CanvasKind, type Card, CardPage, readPageParams } from "../contract.ts";

export const BOARD_FROM = `Use a board ID from make or ${agentTool(Workspace.name, "things")}.`;

const LABEL_PREVIEW_BYTES = 24;
const labelBytes = (text: string) => Buffer.byteLength(JSON.stringify(text)) - 2;

function labelWithin(label: string, extra: number): string {
	const fits = (value: string) => labelBytes(value) <= extra;
	if (fits(label)) {
		return label;
	}
	if (!fits("…")) {
		return "";
	}
	// Slice on code point boundaries and budget the escaped JSON, including quotes and newlines.
	const chars = Array.from(label);
	let start = 0;
	let end = chars.length;
	while (start + 1 < end) {
		const mid = Math.floor((start + end) / 2);
		if (fits(`${chars.slice(0, mid).join("")}…`)) {
			start = mid;
		} else {
			end = mid;
		}
	}
	return `${chars.slice(0, start).join("")}…`;
}

/** Keep a prefix in stacking order, reserving room for each non-empty label. */
export function mentionText(rows: readonly Card[], budget: Budget) {
	const entries = [];
	const labels = [];
	let extra = budget.bytes;
	let reserved = 0;
	for (const { id, version, x, y, width, height, body } of rows) {
		if (entries.length >= budget.lines) {
			break;
		}
		const label = "text" in body ? body.text : body.kind === "image" ? body.alt : undefined;
		const record = { id, version, x, y, width, height, kind: body.kind, label: label === undefined ? undefined : "" };
		const size = Buffer.byteLength(JSON.stringify(record)) + Number(entries.length > 0);
		const bytes = label ? labelBytes(label) : 0;
		const preview = Math.min(bytes, LABEL_PREVIEW_BYTES);
		if (size > extra || (entries.length > 0 && size + reserved + preview > extra)) {
			break;
		}
		extra -= size;
		entries.push(record);
		if (label) {
			labels.push({ record, label, bytes });
			reserved += preview;
		}
	}

	// Fit the shorter labels first so that a long one can use their spare bytes.
	labels.sort((a, b) => a.bytes - b.bytes);
	let shortened = false;
	for (const [i, { record, label }] of labels.entries()) {
		record.label = labelWithin(label, Math.floor(extra / (labels.length - i)));
		shortened ||= record.label !== label;
		extra -= labelBytes(record.label);
	}
	const text = entries.map((record) => JSON.stringify(record)).join("\n");
	return { text, more: rows.length - entries.length, ...(shortened && { shortened }) };
}

export function read() {
	return defineTool({
		name: "read",
		description: `Reads cards by stacking order, with geometry, content and versions. ${BOARD_FROM} Pass next as after for another page. Images have a mediaId and alt text only.`,
		parameters: obj({ board: CanvasId, ...readPageParams }),
		structuredOutputSchema: CardPage,
		replay: "safe",
		execute: async ({ board, ...page }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const reader = await getThingWith(CanvasKind, board, "read", ctx);
					return reader.readPage(page, ctx);
				}, context),
			),
	});
}
