import {
	type Ctx,
	callerKeyOf,
	contribute,
	defineFacet,
	invalid,
	type PiRoamPrincipal,
	type Reference,
} from "@earendil-works/pi-roam/v1";
import { Http, thingServer } from "@earendil-works/pi-roam/v1/server";
import { ConnectService, type ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { TimelineKind } from "./contract.ts";
import { messages } from "./messages.ts";
import { timelinePlugin } from "./plugin.ts";
import { emptyCut } from "./sequence/edit.ts";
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

function isMissingService(error: unknown): boolean {
	if (!error || typeof error !== "object") {
		return false;
	}
	const code = "code" in error ? String((error as { code?: unknown }).code) : "";
	const msg = error instanceof Error ? error.message.toLowerCase() : "";
	return (
		code === "not_found" ||
		code === "unavailable" ||
		msg.includes("not found") ||
		msg.includes("not registered") ||
		msg.includes("no provider")
	);
}

function isForbidden(error: unknown): boolean {
	if (!error || typeof error !== "object") {
		return false;
	}
	const code = "code" in error ? String((error as { code?: unknown }).code) : "";
	return code === "forbidden";
}

async function withConnect<T>(
	ctx: Ctx<PiRoamPrincipal>,
	fn: (connect: Reference<typeof ConnectService>) => Promise<T>,
): Promise<T | null> {
	let ref: Reference<typeof ConnectService> | undefined;
	try {
		ref = await ctx.get(ConnectService, {}, { readyTimeout: 250 });
	} catch (error) {
		if (isMissingService(error)) {
			return null;
		}
		throw error;
	}
	try {
		return await fn(ref);
	} catch (error) {
		if (isMissingService(error)) {
			return null;
		}
		throw error;
	} finally {
		ref.release();
	}
}

async function requireConnect<T>(
	ctx: Ctx<PiRoamPrincipal>,
	fn: (connect: Reference<typeof ConnectService>) => Promise<T>,
): Promise<T> {
	const result = await withConnect(ctx, fn);
	if (result === null) {
		throw invalid("args", "NodeTool is offline or not configured", { message: messages.message("connectOffline") });
	}
	return result;
}

export default defineFacet((host) => {
	serveStore(host);
	// The browser plays object URLs for local media and same-origin signed URLs for NodeTool media.
	contribute(host, timelinePlugin.id("preview"), (self) =>
		self.contribute(Http, { csp: { "img-src": ["blob:"], "media-src": ["blob:"] } }),
	);
	thingServer(host, TimelineKind, {
		implement: ({ workspace, thing: timeline, caller, self, granted }) => {
			const store = self.get(Store, {});
			const actor = callerKeyOf(caller);
			const current = self.liveQuery(store.current.ofTimeline, { timeline }, { first: 1 });
			const canStep = (direction: "undo" | "redo") =>
				self.derive([current], ([{ rows }]) => granted.has("edit") && rows[0]?.[direction] === actor);
			const step = (direction: "undo" | "redo", expectedRevision: number) => ({
				timeline,
				actor,
				direction,
				expectedRevision,
			});
			return {
				sequence: () => self.derive([current], ([{ rows }]) => rows[0]?.sequence ?? { revision: 0, ...emptyCut() }),
				canUndo: () => canStep("undo"),
				canRedo: () => canStep("redo"),
				apply: (args, ctx) => store.apply({ ...args, timeline, actor }, ctx),
				undo: ({ expectedRevision }, ctx) => store.step(step("undo", expectedRevision), ctx),
				redo: ({ expectedRevision }, ctx) => store.step(step("redo", expectedRevision), ctx),
				uploadMediaChunk: (chunk, ctx) => store.uploadChunk({ timeline, actor, chunk }, ctx),
				importMedia: (file, ctx) => store.importMedia({ timeline, actor, file }, ctx),
				importNodeToolMedia: (file, ctx) => store.importNodeToolMedia({ timeline, actor, file }, ctx),
				readMedia: (args, ctx) => store.readMedia({ timeline, ...args }, ctx),
				connectStatus: async (_args, ctx) => {
					const status = await withConnect(ctx, (connect) => connect.status({ workspace }, ctx));
					return status ?? OFFLINE_STATUS;
				},
				issueUploadUrl: (_args, ctx) =>
					requireConnect(ctx, (connect) =>
						connect.issueUploadUrl({ workspace, thing: timeline, lasts: "hour" }, ctx),
					),
				issueMediaUrl: async ({ mediaId, variant }, ctx) => {
					const { assetRef } = await store.getAssetRef({ timeline, mediaId }, ctx);
					return requireConnect(ctx, (connect) =>
						connect.issueMediaUrl(
							{ workspace, thing: timeline, media: assetRef, variant: variant ?? "original", lasts: "hour" },
							ctx,
						),
					);
				},
				ensureProject: ({ name }, ctx) =>
					requireConnect(ctx, (connect) => connect.ensureProject({ workspace, name }, ctx)),
				listModels: ({ mode }, ctx) =>
					requireConnect(ctx, (connect) => connect.listModels({ workspace, mode }, ctx)),
				estimateCost: (args, ctx) =>
					requireConnect(ctx, (connect) => connect.estimateCost({ workspace, ...args }, ctx)),
				generateClip: async (args, ctx) =>
					requireConnect(ctx, async (connect) => {
						const generation = {
							workspace,
							thing: timeline,
							mode: args.mode,
							provider: args.provider,
							model: args.model,
							prompt: args.prompt,
							params: args.params,
						};
						try {
							const run = await connect.startGeneration(generation, ctx);
							return {
								run,
								requestId: run.requestId,
								autoApproved: true,
								estimatedUsd: run.estimatedUsd,
							};
						} catch (error) {
							if (!isForbidden(error)) {
								throw error;
							}
							const proposal = await connect.proposeRun(
								{
									workspace,
									thing: timeline,
									kind: "generation",
									summary: `Generate ${args.mode}: ${args.prompt.slice(0, 120)}`,
									generation,
								},
								ctx,
							);
							return {
								run: proposal.run,
								requestId: proposal.requestId,
								autoApproved: proposal.autoApproved,
								estimatedUsd: proposal.estimatedUsd,
							};
						}
					}),
				listRuns: async ({ limit }, ctx) => {
					const result = await withConnect(ctx, (connect) =>
						connect.listRuns({ workspace, thing: timeline, limit }, ctx),
					);
					return result ?? { runs: [] };
				},
			};
		},
		deleted: async (timeline, ctx) => {
			await (await ctx.get(Store, {})).drop({ timeline }, ctx);
		},
	});
});
