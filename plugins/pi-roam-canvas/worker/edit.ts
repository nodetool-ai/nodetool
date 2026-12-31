import { arr, int, lit, obj, type Static, union, uuidv7 } from "@earendil-works/pi-roam/v1";
import { chord } from "@earendil-works/pi-roam/v1/worker";
import { answered, defineTool, getThingWith } from "@earendil-works/pi-roam/v1/worker/harness";
import { CanvasId, CanvasKind, type CardChange, CardContent, CardId, MAX_CHANGES } from "../contract.ts";
import { BOARD_FROM } from "./read.ts";

const existing = { id: CardId, expectedVersion: int({ min: 1 }) };
const Change = union([
	obj({ op: lit("add"), card: CardContent }),
	obj({ op: lit("change"), ...existing, card: CardContent }),
	obj({ op: lit("erase"), ...existing }),
]);

function toChange(change: Static<typeof Change>): CardChange {
	if (change.op === "add") return { id: uuidv7(), expectedVersion: 0, card: change.card };
	return {
		id: change.id,
		expectedVersion: change.expectedVersion,
		card: change.op === "erase" ? null : change.card,
	};
}

export function edit() {
	return defineTool({
		name: "edit",
		description: `Applies up to ${MAX_CHANGES} changes as one edit. ${BOARD_FROM} Supply complete card content for add or change. For change and erase use the id and version from read or edit. A stale version cancels the entire batch.`,
		parameters: obj({ board: CanvasId, changes: arr(Change, { min: 1, max: MAX_CHANGES }) }),
		structuredOutputSchema: obj({ cards: arr(obj({ id: CardId, version: int(), z: int() })), erased: arr(CardId) }),
		execute: async ({ board, changes }, _api, context) =>
			answered(
				await chord(async (ctx) => {
					const writer = await getThingWith(CanvasKind, board, "edit", ctx);
					const batch = changes.map(toChange);
					const { cards } = await writer.apply({ changes: batch }, ctx);
					return {
						cards: cards.map(({ id, version, z }) => ({ id, version, z })),
						erased: batch.filter(({ card }) => card === null).map(({ id }) => id),
					};
				}, context),
			),
	});
}
