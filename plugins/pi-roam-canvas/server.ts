import { callerKeyOf, constant, defineFacet } from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { CanvasKind } from "./contract.ts";
import { createCanvasConnect } from "./server/connect.ts";
import { Store, serveStore } from "./server/store.ts";

export default defineFacet((host) => {
	serveStore(host);
	thingServer(host, CanvasKind, {
		implement: ({ thing, workspace, caller, self, granted }) => {
			const store = self.get(Store, {});
			const connect = createCanvasConnect({
				store,
				workspace,
				thing,
			});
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
				readMediaUrl: ({ mediaId, variant }, ctx) => connect.readMediaUrl(mediaId, variant, ctx),
				readPage: (page, ctx) => store.readPage({ ...board, ...page }, ctx),
				undo: (_args, ctx) => store.step({ ...board, actor, direction: "undo" }, ctx),
				redo: (_args, ctx) => store.step({ ...board, actor, direction: "redo" }, ctx),
				connectStatus: (_args, ctx) => connect.connectStatus(ctx),
				listRuns: ({ limit }, ctx) => connect.listRuns(limit, ctx),
				issueUploadUrl: (_args, ctx) => connect.issueUploadUrl(ctx),
				listModels: ({ mode }, ctx) => connect.listModels(mode, ctx),
				listWorkflows: (args, ctx) => connect.listWorkflows(args, ctx),
				workflowInterface: ({ workflowId }, ctx) => connect.workflowInterface(workflowId, ctx),
				estimateCost: (args, ctx) => connect.estimateCost(args, ctx),
				preflightWorkflow: (args, ctx) => connect.preflightWorkflow(args, ctx),
				startGeneration: (input, ctx) => connect.startGeneration(input, ctx),
				startWorkflowRun: (input, ctx) => connect.startWorkflowRun(input, ctx),
				proposeRun: (input, ctx) => connect.proposeRun(input, ctx),
				cancelRun: ({ runId }, ctx) => connect.cancelRun(runId, ctx),
			};
		},
		deleted: async (board, ctx) => {
			await (await ctx.get(Store, {})).drop({ board }, ctx);
		},
	});
});
