import {
	type Ctx,
	callerKeyOf,
	constant,
	defineFacet,
	invalid,
	type PiRoamPrincipal,
	type Reference,
} from "@earendil-works/pi-roam/v1";
import { thingServer } from "@earendil-works/pi-roam/v1/server";
import { ConnectService, type ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { MAX_NAME, SketchKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { emptyBook, paperOf, refused } from "./server/history.ts";
import { Store, serveStore } from "./server/store.ts";

const OFFLINE_STATUS: ConnectStatus = {
	configured: false,
	online: false,
	connectionId: null,
	serverVersion: null,
	minVersion: "0.0.0",
	versionTooOld: false,
	paidRunsEnabled: false,
	dailyBudgetUsd: null,
	spentTodayUsd: 0,
	reservedTodayUsd: 0,
	budgetRemainingUsd: null,
	autoApproveCapUsd: null,
	lastCheckedAt: null,
	lastError: null,
};

async function withConnect<T>(
	ctx: Ctx<PiRoamPrincipal>,
	fn: (connect: Reference<typeof ConnectService>) => Promise<T>,
): Promise<T | null> {
	let ref: Reference<typeof ConnectService>;
	try {
		ref = await ctx.get(ConnectService, {}, { readyTimeout: 250 });
	} catch {
		return null;
	}
	try {
		return await fn(ref);
	} finally {
		ref.release();
	}
}

function connectUnavailable() {
	return invalid("args", "NodeTool connection is unavailable", { message: messages.message("connectOffline") });
}

export default defineFacet((host) => {
	serveStore(host);
	thingServer(host, SketchKind, {
		implement: ({ workspace, thing, caller, self, granted }) => {
			const store = self.get(Store, {});
			const drawing = { drawing: thing };
			const writer = { ...drawing, actor: callerKeyOf(caller) };
			const page = self.liveQuery(store.pages.onDrawing, drawing, { first: 1 });
			const can = (direction: "undo" | "redo") =>
				granted.has("edit")
					? self.derive([page], ([{ rows }]) => rows[0]?.[direction].includes(writer.actor) ?? false)
					: constant(false);
			return {
				paper: () => self.derive([page], ([{ rows }]) => rows[0]?.paper ?? paperOf(emptyBook())),
				strokes: () => self.list("strokes", [[store.strokes.onDrawing, drawing]]).value,
				canUndo: () => can("undo"),
				canRedo: () => can("redo"),
				draw: (draw, ctx) => store.draw({ ...writer, draw }, ctx),
				apply: (args, ctx) => store.apply({ ...writer, ...args }, ctx),
				importImage: (image, ctx) => store.importImage({ ...writer, image }, ctx),
				readImage: async (args, ctx) => {
					const result = await store.readImage({ ...drawing, ...args }, ctx);
					if (result.src.startsWith("nodetool:")) {
						const media = result.src.slice("nodetool:".length);
						const issued = await withConnect(ctx, (connect) =>
							connect.issueMediaUrl({ workspace, thing, media, variant: "original", lasts: "hour" }, ctx),
						);
						if (!issued) {
							throw refused("badImage");
						}
						return { src: issued.url };
					}
					return result;
				},
				readPage: (args, ctx) => store.readPage({ ...drawing, ...args }, ctx),
				undo: (args, ctx) => store.step({ ...writer, direction: "undo", ...args }, ctx),
				redo: (args, ctx) => store.step({ ...writer, direction: "redo", ...args }, ctx),
				connectStatus: async (_args, ctx) => {
					const status = await withConnect(ctx, (connect) => connect.status({ workspace }, ctx));
					return status ?? OFFLINE_STATUS;
				},
				issueUploadUrl: async (args, ctx) => {
					const issued = await withConnect(ctx, (connect) =>
						connect.issueUploadUrl({ workspace, thing, lasts: args.lasts ?? "once" }, ctx),
					);
					if (!issued) {
						throw connectUnavailable();
					}
					return issued;
				},
				listModels: async (args, ctx) => {
					const res = await withConnect(ctx, (connect) => connect.listModels({ workspace, mode: args.mode }, ctx));
					return res ?? { models: [] };
				},
				estimateCost: async (args, ctx) => {
					const res = await withConnect(ctx, (connect) =>
						connect.estimateCost(
							{
								workspace,
								provider: args.provider,
								model: args.model,
								mode: args.mode,
								params: args.params,
							},
							ctx,
						),
					);
					if (!res) {
						throw connectUnavailable();
					}
					return res;
				},
				generateLayer: async (args, ctx) => {
					const layerName = (args.name?.trim() || args.prompt.trim() || "Generated").slice(0, MAX_NAME);
					const generationInput = {
						workspace,
						thing,
						...(args.sessionId ? { sessionId: args.sessionId } : {}),
						mode: args.mode,
						provider: args.provider,
						model: args.model,
						prompt: args.prompt,
						...(args.sourceMediaId ? { sourceMediaId: args.sourceMediaId } : {}),
						...(args.maskMediaId ? { maskMediaId: args.maskMediaId } : {}),
					};
					const res = await withConnect(ctx, async (connect) => {
						if (args.propose) {
							const proposal = await connect.proposeRun(
								{
									workspace,
									thing,
									...(args.sessionId ? { sessionId: args.sessionId } : {}),
									kind: "generation",
									summary: `Sketch ${args.mode}: ${layerName}`,
									generation: generationInput,
								},
								ctx,
							);
							const outputMediaId = proposal.run?.outputMediaIds[0];
							if (proposal.autoApproved && outputMediaId) {
								const paper = await store.importImage(
									{
										...writer,
										image: {
											expectedRevision: args.expectedRevision,
											name: layerName,
											mediaId: outputMediaId,
										},
									},
									ctx,
								);
								return {
									paper,
									run: proposal.run,
									requestId: proposal.requestId,
									autoApproved: proposal.autoApproved,
									estimatedUsd: proposal.estimatedUsd,
								};
							}
							return {
								run: proposal.run,
								requestId: proposal.requestId,
								autoApproved: proposal.autoApproved,
								estimatedUsd: proposal.estimatedUsd,
							};
						}
						const run = await connect.startGeneration(generationInput, ctx);
						const outputMediaId = run.outputMediaIds[0];
						if (outputMediaId) {
							const paper = await store.importImage(
								{
									...writer,
									image: {
										expectedRevision: args.expectedRevision,
										name: layerName,
										mediaId: outputMediaId,
									},
								},
								ctx,
							);
							return {
								paper,
								run,
								requestId: null,
								autoApproved: true,
								estimatedUsd: run.estimatedUsd,
							};
						}
						return {
							run,
							requestId: null,
							autoApproved: true,
							estimatedUsd: run.estimatedUsd,
						};
					});
					if (!res) {
						throw connectUnavailable();
					}
					return res;
				},
				listRuns: async (args, ctx) => {
					const res = await withConnect(ctx, (connect) =>
						connect.listRuns({ workspace, thing, limit: args.limit }, ctx),
					);
					return res ?? { runs: [] };
				},
			};
		},
		deleted: async (drawing, ctx) => {
			await (await ctx.get(Store, {})).drop({ drawing }, ctx);
		},
	});
});
