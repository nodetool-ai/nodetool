import { callerKeyOf, constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CanvasKind } from "./contract.ts";
import { Store, serveStore } from "./server/store.ts";

export default defineFacet((host) => {
	serveStore(host);
	thingServer(host, CanvasKind, {
		implement: ({ thing, caller, self, granted }) => {
			const store = self.get(Store, {});
			const board = { board: thing };
			const actor = callerKeyOf(caller);
			const history = granted.has("edit") ? self.liveQuery(store.history.onBoard, board, { first: 1 }) : undefined;
			const available = (direction: "undo" | "redo") =>
				history
					? self.derive([history], ([{ rows }]) => rows[0]?.[direction].includes(actor) ?? false)
					: constant(false);
			return {
				cards: () => self.list("cards", [[store.cards.onBoard, board]]).value,
				canUndo: () => available("undo"),
				canRedo: () => available("redo"),
				apply: ({ changes }, ctx) => store.apply({ ...board, actor, changes }, ctx),
				importImage: (image, ctx) => store.importImage({ ...board, actor, image }, ctx),
				readImage: ({ mediaId }, ctx) => store.readImage({ ...board, mediaId }, ctx),
				readPage: (page, ctx) => store.readPage({ ...board, ...page }, ctx),
				undo: (_args, ctx) => store.step({ ...board, actor, direction: "undo" }, ctx),
				redo: (_args, ctx) => store.step({ ...board, actor, direction: "redo" }, ctx),
			};
		},
		deleted: async (board, ctx) => {
			await (await ctx.get(Store, {})).drop({ board }, ctx);
		},
	});
});
