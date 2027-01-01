import {
	type Context,
	type Ctx,
	invalid,
	type PiRoamPrincipal,
	type Reference,
	type WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	type ConnectMediaVariant,
	ConnectService,
	type ConnectStatus,
	type StartGenerationInput,
	type StartWorkflowRunInput,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import type { BoardGenerationInput, BoardProposeRunInput, BoardWorkflowRunInput, MediaUrlResult } from "../contract.ts";
import type { Store } from "./store.ts";

export const OFFLINE_CONNECT_STATUS: ConnectStatus = {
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

export function isConnectUnavailableError(error: unknown): boolean {
	if (!error || typeof error !== "object") {
		return false;
	}
	const code = "code" in error ? String((error as { code?: unknown }).code) : "";
	const message = "message" in error ? String((error as { message?: unknown }).message) : "";
	return (
		code === "not_found" ||
		code === "unavailable" ||
		message.includes("not_found") ||
		message.includes("nodetool.connect")
	);
}

export function createCanvasConnect(opts: {
	connect?: Reference<typeof ConnectService>;
	store: Reference<typeof Store>;
	workspace: WorkspaceId;
	thing: string;
}) {
	const { connect: injectedConnect, store, workspace, thing } = opts;

	async function withConnect<T>(
		ctx: Context,
		fn: (connect: Reference<typeof ConnectService>) => Promise<T>,
	): Promise<T | null> {
		if (injectedConnect) {
			try {
				return await fn(injectedConnect);
			} catch (error) {
				if (isConnectUnavailableError(error)) {
					return null;
				}
				throw error;
			}
		}
		let ref: Reference<typeof ConnectService>;
		try {
			ref = await (ctx as Ctx<PiRoamPrincipal>).get(ConnectService, {}, { readyTimeout: 250 });
		} catch {
			return null;
		}
		try {
			return await fn(ref);
		} catch (error) {
			if (isConnectUnavailableError(error)) {
				return null;
			}
			throw error;
		} finally {
			ref.release();
		}
	}

	async function requireConnect<T>(
		ctx: Context,
		fn: (connect: Reference<typeof ConnectService>) => Promise<T>,
	): Promise<T> {
		const result = await withConnect(ctx, fn);
		if (result === null) {
			throw invalid("args", "nodetool.connect is not available");
		}
		return result;
	}

	function toGenerationInput(input: BoardGenerationInput): StartGenerationInput {
		return {
			workspace,
			thing,
			mode: input.mode,
			provider: input.provider,
			model: input.model,
			...(input.sessionId !== undefined && { sessionId: input.sessionId }),
			...(input.prompt !== undefined && { prompt: input.prompt }),
			...(input.params !== undefined && { params: input.params }),
			...(input.referenceMediaIds !== undefined && { referenceMediaIds: input.referenceMediaIds }),
			...(input.sourceMediaId !== undefined && { sourceMediaId: input.sourceMediaId }),
			...(input.audioMediaId !== undefined && { audioMediaId: input.audioMediaId }),
			...(input.maskMediaId !== undefined && { maskMediaId: input.maskMediaId }),
		};
	}

	function toWorkflowInput(input: BoardWorkflowRunInput): StartWorkflowRunInput {
		return {
			workspace,
			thing,
			workflowId: input.workflowId,
			...(input.sessionId !== undefined && { sessionId: input.sessionId }),
			...(input.params !== undefined && { params: input.params }),
			...(input.mediaInputs !== undefined && { mediaInputs: input.mediaInputs }),
		};
	}

	return {
		async connectStatus(ctx: Context): Promise<ConnectStatus> {
			try {
				return (await withConnect(ctx, (connect) => connect.status({ workspace }, ctx))) ?? OFFLINE_CONNECT_STATUS;
			} catch (error) {
				return {
					...OFFLINE_CONNECT_STATUS,
					lastError: error instanceof Error ? error.message : String(error),
				};
			}
		},

		async listRuns(limit: number | undefined, ctx: Context) {
			return (
				(await withConnect(ctx, (connect) =>
					connect.listRuns({ workspace, thing, ...(limit !== undefined && { limit }) }, ctx),
				)) ?? { runs: [] }
			);
		},

		async readMediaUrl(
			mediaId: string,
			variant: ConnectMediaVariant | undefined,
			ctx: Context,
		): Promise<MediaUrlResult> {
			try {
				const local = await store.readImage({ board: thing as never, mediaId }, ctx);
				return { url: local.src, storage: "local" };
			} catch {
				// Not in local SQLite image store; fall through to nodetool.connect signed media URL.
			}
			const issued = await requireConnect(ctx, (connect) =>
				connect.issueMediaUrl({ workspace, thing, media: mediaId, variant: variant ?? "original" }, ctx),
			);
			return { url: issued.url, storage: "nodetool" };
		},

		issueUploadUrl: (ctx: Context) =>
			requireConnect(ctx, (connect) => connect.issueUploadUrl({ workspace, thing }, ctx)),

		listModels: (mode: BoardGenerationInput["mode"], ctx: Context) =>
			requireConnect(ctx, (connect) => connect.listModels({ workspace, mode }, ctx)),

		listWorkflows: (args: { limit?: number; cursor?: string }, ctx: Context) =>
			requireConnect(ctx, (connect) => connect.listWorkflows({ workspace, ...args }, ctx)),

		workflowInterface: (workflowId: string, ctx: Context) =>
			requireConnect(ctx, (connect) => connect.workflowInterface({ workspace, workflowId }, ctx)),

		estimateCost: (
			args: {
				provider: string;
				model: string;
				mode?: BoardGenerationInput["mode"];
				params?: BoardGenerationInput["params"];
			},
			ctx: Context,
		) => requireConnect(ctx, (connect) => connect.estimateCost({ workspace, ...args }, ctx)),

		preflightWorkflow: (
			args: {
				workflowId: string;
				params?: BoardWorkflowRunInput["params"];
				mediaInputs?: BoardWorkflowRunInput["mediaInputs"];
			},
			ctx: Context,
		) => requireConnect(ctx, (connect) => connect.preflightWorkflow({ workspace, ...args }, ctx)),

		startGeneration: (input: BoardGenerationInput, ctx: Context) =>
			requireConnect(ctx, (connect) => connect.startGeneration(toGenerationInput(input), ctx)),

		startWorkflowRun: (input: BoardWorkflowRunInput, ctx: Context) =>
			requireConnect(ctx, (connect) => connect.startWorkflowRun(toWorkflowInput(input), ctx)),

		proposeRun: (input: BoardProposeRunInput, ctx: Context) =>
			requireConnect(ctx, (connect) =>
				connect.proposeRun(
					{
						workspace,
						thing,
						kind: input.kind,
						summary: input.summary,
						...(input.sessionId !== undefined && { sessionId: input.sessionId }),
						...(input.generation !== undefined && { generation: toGenerationInput(input.generation) }),
						...(input.workflow !== undefined && { workflow: toWorkflowInput(input.workflow) }),
					},
					ctx,
				),
			),

		cancelRun: (runId: string, ctx: Context) =>
			requireConnect(ctx, (connect) => connect.cancelRun({ workspace, runId }, ctx)),
	};
}
