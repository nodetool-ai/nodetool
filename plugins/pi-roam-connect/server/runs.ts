// Connection-wide RunDispatcher, crash/restart recovery, Pi Request approval flow,
// and SessionControl completion notices for `nodetool.connect`.

import {
	BACKGROUND_CONTEXT,
	type Context,
	type FacetHost,
	invalid,
	type JsonValue,
	method,
	obj,
	opt,
	type PiRoamPrincipal,
	type Reference,
	reportError,
	str,
	uuidv7,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import { RequestOutcomeOf, raiseAsServer, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { SessionControl } from "@earendil-works/pi-roam/v1/sessions";
import {
	type ConnectProposalResult,
	ConnectProposalResultSchema,
	type ConnectRun,
	ConnectRunKind,
	ConnectRunSchema,
	type StartGenerationInput,
	StartGenerationInputSchema,
	type StartWorkflowRunInput,
	StartWorkflowRunInputSchema,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import { ApproveRunRequest } from "../contract.ts";
import { NodeToolError, type NodeToolWsSession } from "../nodetool/index.ts";
import { connectPlugin } from "../plugin.ts";
import { ensureWorkspaceProject, resolveEffectiveConnection, withNodeToolClient } from "./media-route.ts";
import { normalizeEtag } from "./origin.ts";
import {
	ConnectStore,
	mediaKey,
	type StoredConnectionRow,
	type StoredMediaRow,
	type StoredRunRow,
	toConnectRun,
} from "./store.ts";

const TRANSPORT_ERROR_CODES: ReadonlySet<string> = new Set([
	"WS_DISCONNECTED",
	"WS_CLOSED",
	"WS_SEND_ERROR",
	"WS_CONNECT_TIMEOUT",
	"WS_CONNECT_ERROR",
	"WS_CONNECT_CLOSED",
	"WS_UNAVAILABLE",
	"RPC_TIMEOUT",
	"ABORTED",
]);

function isDefinitiveRpcFailure(error: unknown): error is NodeToolError {
	return error instanceof NodeToolError && !TRANSPORT_ERROR_CODES.has(error.code) && error.retryable !== true;
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
	if (signal.aborted) return Promise.resolve(false);
	return new Promise((resolve) => {
		const timer = setTimeout(() => {
			signal.removeEventListener("abort", onAbort);
			resolve(true);
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			resolve(false);
		};
		signal.addEventListener("abort", onAbort, { once: true });
	});
}

async function registerOutputAssets(
	store: Reference<typeof ConnectStore>,
	secrets: Reference<typeof Secrets>,
	ctx: Context,
	row: StoredConnectionRow,
	workspace: WorkspaceId,
	thing: string,
	assetIds: readonly string[],
): Promise<string[]> {
	if (assetIds.length === 0) return [];
	const mediaIds: string[] = [];
	await withNodeToolClient(secrets, ctx, row, async (client) => {
		for (const assetId of assetIds) {
			try {
				const asset = await client.getAsset(assetId, { includeEtag: true }, ctx.abortSignal);
				const mediaId = uuidv7();
				const mediaRow: StoredMediaRow = {
					key: mediaKey(workspace, thing, mediaId),
					workspace,
					thing,
					mediaId,
					assetId: asset.id,
					contentType: asset.content_type || "application/octet-stream",
					name: asset.name || `output-${mediaId}`,
					size: asset.size ?? null,
					width: asset.width ?? null,
					height: asset.height ?? null,
					duration: asset.duration ?? null,
					etag: normalizeEtag(asset.etag),
					thumbUrl: asset.thumb_url ?? null,
					getUrl: asset.get_url ?? null,
					deleted: false,
					createdAt: Date.now(),
				};
				await store.putMedia(mediaRow, ctx);
				mediaIds.push(mediaId);
			} catch (err) {
				reportError("nodetool.connect: failed to register output asset", err, BACKGROUND_CONTEXT);
			}
		}
	});
	return mediaIds;
}

async function notifySessionCompletion(
	getSessionControl: (sessionId: string) => Reference<typeof SessionControl>,
	ctx: Context,
	run: ConnectRun,
): Promise<void> {
	if (!run.sessionId) return;
	try {
		const control = getSessionControl(run.sessionId);
		const costStr = run.finalUsd !== null ? ` ($${run.finalUsd.toFixed(4)})` : "";
		const text =
			run.state === "done"
				? `NodeTool ${run.kind} completed: ${run.summary}${costStr} — ${run.outputMediaIds.length} output(s).`
				: run.state === "cancelled"
					? `NodeTool ${run.kind} cancelled: ${run.summary}.`
					: `NodeTool ${run.kind} failed: ${run.summary} (${run.error ?? "unknown error"}).`;
		await (
			control as unknown as {
				send: (args: { parts: Array<{ kind: "text"; text: string }> }, ctx: Context) => Promise<unknown>;
			}
		).send({ parts: [{ kind: "text", text }] }, ctx);
	} catch {
		// Session may have closed or SessionControl may be unavailable in unit tests.
	}
}

export const RunDispatcher = connectPlugin.local("run-dispatcher", {
	version: 1,
	params: {},
	members: {
		startGeneration: method(
			obj({
				input: StartGenerationInputSchema,
				createdBy: str(),
			}),
			ConnectRunSchema,
		),
		startWorkflowRun: method(
			obj({
				input: StartWorkflowRunInputSchema,
				createdBy: str(),
			}),
			ConnectRunSchema,
		),
		proposeRun: method(
			obj({
				workspace: WorkspaceId,
				thing: str(),
				sessionId: opt(str()),
				kind: ConnectRunKind,
				summary: str(),
				generation: opt(StartGenerationInputSchema),
				workflow: opt(StartWorkflowRunInputSchema),
				createdBy: str(),
			}),
			ConnectProposalResultSchema,
		),
		cancelRun: method(
			obj({
				workspace: WorkspaceId,
				runId: str(),
			}),
			ConnectRunSchema,
		),
		recoverInFlightRuns: method(obj({}), obj({ recovered: str() })),
	},
});

export function serveRunDispatcher(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(RunDispatcher, (_params, self) => {
		const lifecycleController = new AbortController();
		const activeSessions = new Map<string, NodeToolWsSession>();

		const store = self.get(ConnectStore, {});
		const secrets = self.get(Secrets, {});
		const things = self.get(Things, {});
		const getSessionControl = (sessionId: string) => self.get(SessionControl, { session: sessionId as never });

		async function settleRun(
			ctx: Context,
			runRow: StoredRunRow,
			state: "done" | "failed" | "cancelled",
			finalUsd: number | null,
			outputMediaIds: string[],
			outputs: Record<string, JsonValue> | undefined,
			error: string | null,
		): Promise<ConnectRun> {
			const { run, transitioned } = await store.completeRun(
				{
					runId: runRow.runId,
					state,
					finalUsd,
					outputMediaIds,
					...(outputs !== undefined ? { outputs } : {}),
					error,
				},
				ctx,
			);
			if (transitioned) {
				const durationMs = Math.max(0, (run.completedAt ?? Date.now()) - runRow.createdAt);
				const target =
					runRow.kind === "workflow"
						? `workflow=${runRow.workflowId ?? "unknown"}`
						: `provider=${runRow.provider ?? "unknown"} model=${runRow.model ?? "unknown"}`;
				if (state === "failed") {
					console.warn(
						`[nodetool.connect] run ${state} runId=${runRow.runId} kind=${runRow.kind} ${target} durationMs=${durationMs} error=${JSON.stringify(error ?? "unknown")}`,
					);
				} else {
					console.info(
						`[nodetool.connect] run ${state} runId=${runRow.runId} kind=${runRow.kind} ${target} durationMs=${durationMs}${error ? ` error=${JSON.stringify(error)}` : ""}`,
					);
				}
				await notifySessionCompletion(getSessionControl, ctx, run);
			}
			return run;
		}

		async function recoverGenerationRun(
			ctx: Context,
			conn: StoredConnectionRow,
			runRow: StoredRunRow,
		): Promise<void> {
			if (!runRow.requestId) return;
			const signal = lifecycleController.signal;
			let delayMs = 1_000;
			const deadline = Date.now() + 60_000;
			while (!signal.aborted && Date.now() < deadline) {
				try {
					const lookup = await withNodeToolClient(secrets, ctx, conn, (client) =>
						client.lookupGenerations([runRow.requestId!], { signal, timeoutMs: 15_000 }),
					);
					const item = lookup.generations.find((g) => g.request_id === runRow.requestId);
					if (item) {
						const status = item.status.toLowerCase();
						if (status === "completed" || status === "done" || status === "succeeded") {
							let finalUsd: number | null = null;
							try {
								const rec = await withNodeToolClient(secrets, ctx, conn, (client) =>
									client.getGeneration(item.generation_id, undefined, signal),
								);
								finalUsd = rec.cost ?? null;
							} catch {
								// Keep reservation when cost lookup fails.
							}
							const mediaIds = await registerOutputAssets(
								store,
								secrets,
								ctx,
								conn,
								runRow.workspace,
								runRow.thing,
								item.asset_ids,
							);
							await settleRun(ctx, runRow, "done", finalUsd, mediaIds, undefined, null);
							return;
						}
						if (status === "failed" || status === "error") {
							await settleRun(ctx, runRow, "failed", 0, [], undefined, item.error ?? "Generation failed");
							return;
						}
						if (status === "cancelled" || status === "canceled") {
							await settleRun(ctx, runRow, "cancelled", 0, [], undefined, "Cancelled");
							return;
						}
					}
				} catch (err) {
					reportError("nodetool.connect: run error", err, BACKGROUND_CONTEXT);
				}
				const ok = await sleepWithAbort(delayMs, signal);
				if (!ok) return;
				delayMs = Math.min(delayMs * 2, 15_000);
			}
		}

		async function recoverWorkflowRun(ctx: Context, conn: StoredConnectionRow, runRow: StoredRunRow): Promise<void> {
			if (!runRow.jobId) return;
			const signal = lifecycleController.signal;
			let delayMs = 1_000;
			const deadline = Date.now() + 60_000;
			while (!signal.aborted && Date.now() < deadline) {
				try {
					try {
						await withNodeToolClient(secrets, ctx, conn, (client) =>
							client.reconnectJob(
								{
									job_id: runRow.jobId!,
									...(runRow.workflowId ? { workflow_id: runRow.workflowId } : {}),
									last_seq: runRow.lastSeq,
								},
								{ signal, timeoutMs: 10_000 },
							),
						);
					} catch {
						// Degrade to persisted job lookup below.
					}
					const job = await withNodeToolClient(secrets, ctx, conn, (client) =>
						client.getJob(runRow.jobId!, signal),
					);
					const status = job.status.toLowerCase();
					if (status === "completed" || status === "done" || status === "succeeded") {
						const mediaIds = await registerOutputAssets(
							store,
							secrets,
							ctx,
							conn,
							runRow.workspace,
							runRow.thing,
							job.asset_ids ?? [],
						);
						await settleRun(
							ctx,
							runRow,
							"done",
							job.cost ?? null,
							mediaIds,
							(job.outputs as Record<string, JsonValue> | undefined) ?? undefined,
							null,
						);
						return;
					}
					if (status === "failed" || status === "error") {
						await settleRun(ctx, runRow, "failed", job.cost ?? 0, [], undefined, job.error ?? "Workflow failed");
						return;
					}
					if (status === "cancelled" || status === "canceled") {
						await settleRun(ctx, runRow, "cancelled", job.cost ?? 0, [], undefined, "Cancelled");
						return;
					}
				} catch (err) {
					reportError("nodetool.connect: run error", err, BACKGROUND_CONTEXT);
				}
				const ok = await sleepWithAbort(delayMs, signal);
				if (!ok) return;
				delayMs = Math.min(delayMs * 2, 15_000);
			}
		}

		async function executeGeneration(
			ctx: Context,
			input: StartGenerationInput,
			createdBy: string,
		): Promise<ConnectRun> {
			const resolved = await resolveEffectiveConnection(store, things, ctx, input.workspace);
			if (!resolved) {
				throw invalid("args", "NodeTool connection is not configured");
			}

			const resolveMedia = async (mediaId: string | undefined): Promise<string | undefined> => {
				if (!mediaId) return undefined;
				const m = await store.getMedia({ workspace: input.workspace, thing: input.thing, mediaId }, ctx);
				if (!m || m.deleted) {
					throw invalid("args", `Media not found: ${mediaId}`);
				}
				return m.assetId;
			};

			const referenceAssetIds: string[] = [];
			for (const id of input.referenceMediaIds ?? []) {
				const assetId = await resolveMedia(id);
				if (assetId) referenceAssetIds.push(assetId);
			}
			const sourceAssetId = await resolveMedia(input.sourceMediaId);
			const audioAssetId = await resolveMedia(input.audioMediaId);
			const maskAssetId = await resolveMedia(input.maskMediaId);

			const estimate = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
				client.estimateCost(
					{
						provider: input.provider,
						model: input.model,
						kind: input.mode,
					},
					ctx.abortSignal,
				),
			);
			const estimatedUsd = estimate.estimatedUsd ?? 0;
			const { projectId } = await ensureWorkspaceProject(store, secrets, ctx, resolved.row, input.workspace);

			const runId = uuidv7();
			const requestId = uuidv7();

			// INVARIANT: Commit `state = "sent"` and reserve budget BEFORE writing to `/ws`.
			const runRow = await store.reserveAndMarkSent(
				{
					runId,
					connectionId: resolved.connectionId,
					workspace: input.workspace,
					thing: input.thing,
					sessionId: input.sessionId ?? null,
					kind: "generation",
					requestId,
					jobId: null,
					provider: input.provider,
					model: input.model,
					workflowId: null,
					summary: input.prompt?.slice(0, 120) || `${input.mode} (${input.model})`,
					estimatedUsd,
					createdBy,
				},
				ctx,
			);
			console.info(
				`[nodetool.connect] run start runId=${runId} kind=generation provider=${input.provider} model=${input.model}`,
			);

			void (async () => {
				try {
					const result = await withNodeToolClient(secrets, BACKGROUND_CONTEXT, resolved.row, async (client) => {
						const session = await client.openWs(undefined, lifecycleController.signal);
						activeSessions.set(runId, session);
						try {
							return await session.generateMedia(
								{
									mode: input.mode,
									provider: input.provider,
									model: input.model,
									...(input.prompt !== undefined ? { prompt: input.prompt } : {}),
									projectId,
									requestId,
									...(input.params ? { params: input.params as Record<string, unknown> } : {}),
									...(referenceAssetIds.length > 0 ? { referenceAssetIds } : {}),
									...(sourceAssetId ? { sourceAssetId } : {}),
									...(audioAssetId ? { audioAssetId } : {}),
									...(maskAssetId ? { maskAssetId } : {}),
								},
								{ requestId, signal: lifecycleController.signal },
							);
						} finally {
							activeSessions.delete(runId);
							session.close();
						}
					});
					let finalUsd: number | null = null;
					if (result.existing_generation_id) {
						try {
							const rec = await withNodeToolClient(secrets, BACKGROUND_CONTEXT, resolved.row, (client) =>
								client.getGeneration(result.existing_generation_id!, projectId, lifecycleController.signal),
							);
							finalUsd = rec.cost ?? null;
						} catch {
							// Keep reservation when cost lookup fails.
						}
					}
					const mediaIds = await registerOutputAssets(
						store,
						secrets,
						BACKGROUND_CONTEXT,
						resolved.row,
						input.workspace,
						input.thing,
						result.asset_ids ?? [],
					);
					await settleRun(BACKGROUND_CONTEXT, runRow, "done", finalUsd, mediaIds, undefined, null);
				} catch (error) {
					if (isDefinitiveRpcFailure(error)) {
						await settleRun(BACKGROUND_CONTEXT, runRow, "failed", 0, [], undefined, error.message);
					} else {
						await recoverGenerationRun(BACKGROUND_CONTEXT, resolved.row, runRow);
					}
				}
			})();

			return toConnectRun(runRow);
		}

		async function executeWorkflowRun(
			ctx: Context,
			input: StartWorkflowRunInput,
			createdBy: string,
		): Promise<ConnectRun> {
			const resolved = await resolveEffectiveConnection(store, things, ctx, input.workspace);
			if (!resolved) {
				throw invalid("args", "NodeTool connection is not configured");
			}
			const resolvedParams: Record<string, unknown> = { ...(input.params ?? {}) };
			for (const [port, mediaId] of Object.entries(input.mediaInputs ?? {})) {
				const m = await store.getMedia({ workspace: input.workspace, thing: input.thing, mediaId }, ctx);
				if (!m || m.deleted) {
					throw invalid("args", `Media not found for port "${port}": ${mediaId}`);
				}
				resolvedParams[port] = { asset_id: m.assetId };
			}

			const preflight = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
				client.preflightWorkflow({ workflow_id: input.workflowId, params: resolvedParams }, ctx.abortSignal),
			);
			if (!preflight.ok) {
				throw invalid(
					"args",
					`Workflow preflight failed: ${(preflight.errors ?? []).join("; ") || "invalid inputs"}`,
				);
			}
			const estimatedUsd = preflight.estimatedUsd ?? preflight.estimated_usd ?? 0;
			const { projectId } = await ensureWorkspaceProject(store, secrets, ctx, resolved.row, input.workspace);

			const runId = uuidv7();
			const jobId = uuidv7();

			// INVARIANT: Commit `state = "sent"` and reserve budget BEFORE writing to `/ws`.
			const runRow = await store.reserveAndMarkSent(
				{
					runId,
					connectionId: resolved.connectionId,
					workspace: input.workspace,
					thing: input.thing,
					sessionId: input.sessionId ?? null,
					kind: "workflow",
					requestId: null,
					jobId,
					provider: null,
					model: null,
					workflowId: input.workflowId,
					summary: `Workflow ${input.workflowId}`,
					estimatedUsd,
					createdBy,
				},
				ctx,
			);
			console.info(`[nodetool.connect] run start runId=${runId} kind=workflow workflow=${input.workflowId}`);

			void (async () => {
				try {
					await withNodeToolClient(secrets, BACKGROUND_CONTEXT, resolved.row, async (client) => {
						const session = await client.openWs(
							{
								onEvent: (msg) => {
									const seq = typeof msg.seq === "number" ? msg.seq : undefined;
									if (seq !== undefined) {
										void store.updateRunSeq({ runId, lastSeq: seq }, BACKGROUND_CONTEXT).catch(() => {});
									}
								},
							},
							lifecycleController.signal,
						);
						activeSessions.set(runId, session);
						try {
							await session.runJob(
								{
									job_id: jobId,
									workflow_id: input.workflowId,
									project_id: projectId,
									params: resolvedParams,
									...(preflight.etag ? { workflow_etag: preflight.etag } : {}),
								},
								{ signal: lifecycleController.signal },
							);
						} finally {
							activeSessions.delete(runId);
							session.close();
						}
					});
					await recoverWorkflowRun(BACKGROUND_CONTEXT, resolved.row, runRow);
				} catch (error) {
					if (isDefinitiveRpcFailure(error)) {
						await settleRun(BACKGROUND_CONTEXT, runRow, "failed", 0, [], undefined, error.message);
					} else {
						await recoverWorkflowRun(BACKGROUND_CONTEXT, resolved.row, runRow);
					}
				}
			})();

			return toConnectRun(runRow);
		}

		return {
			startGeneration: ({ input, createdBy }, ctx) => executeGeneration(ctx, input, createdBy),

			startWorkflowRun: ({ input, createdBy }, ctx) => executeWorkflowRun(ctx, input, createdBy),

			proposeRun: async (args, ctx): Promise<ConnectProposalResult> => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, args.workspace);
				if (!resolved) {
					throw invalid("args", "NodeTool connection is not configured");
				}
				let estimatedUsd = 0;
				if (args.kind === "generation" && args.generation) {
					const est = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
						client.estimateCost(
							{
								provider: args.generation!.provider,
								model: args.generation!.model,
								kind: args.generation!.mode,
							},
							ctx.abortSignal,
						),
					);
					estimatedUsd = est.estimatedUsd ?? 0;
				} else if (args.kind === "workflow" && args.workflow) {
					const pre = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
						client.preflightWorkflow(
							{ workflow_id: args.workflow!.workflowId, params: args.workflow!.params ?? {} },
							ctx.abortSignal,
						),
					);
					estimatedUsd = pre.estimatedUsd ?? pre.estimated_usd ?? 0;
				} else {
					throw invalid("args", "Proposal must include matching generation or workflow input");
				}

				const cap = resolved.row.autoApproveCapUsd;
				if (cap !== null && estimatedUsd <= cap) {
					const run =
						args.kind === "generation"
							? await executeGeneration(ctx, args.generation!, args.createdBy)
							: await executeWorkflowRun(ctx, args.workflow!, args.createdBy);
					return { requestId: null, autoApproved: true, estimatedUsd, run };
				}

				const proposalId = uuidv7();
				const { request } = await raiseAsServer(
					things,
					ApproveRunRequest,
					{
						workspace: args.workspace,
						input: {
							runProposalId: proposalId,
							kind: args.kind,
							summary: args.summary,
							estimatedUsd,
							thing: args.thing,
						},
						why: args.summary,
						by: { kind: "plugin", plugin: connectPlugin.name },
						key: `nodetool-run-${proposalId}`,
					},
					ctx,
				);

				void (async () => {
					try {
						const outcomeRef = self.get(RequestOutcomeOf, { request });
						const outcome = outcomeRef.outcome.value as
							| { kind: string; result?: { approved?: boolean } }
							| undefined;
						if (outcome && outcome.kind === "resolved" && outcome.result?.approved === true) {
							if (args.kind === "generation" && args.generation) {
								await executeGeneration(BACKGROUND_CONTEXT, args.generation, args.createdBy);
							} else if (args.kind === "workflow" && args.workflow) {
								await executeWorkflowRun(BACKGROUND_CONTEXT, args.workflow, args.createdBy);
							}
						}
					} catch (err) {
						reportError("nodetool.connect: run error", err, BACKGROUND_CONTEXT);
					}
				})();

				return { requestId: request, autoApproved: false, estimatedUsd };
			},

			cancelRun: async ({ workspace, runId }, ctx) => {
				const runRow = await store.getRun({ runId }, ctx);
				if (!runRow || runRow.workspace !== workspace) {
					throw invalid("args", `Run not found: ${runId}`);
				}
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (resolved) {
					try {
						await withNodeToolClient(secrets, ctx, resolved.row, async (client) => {
							if (runRow.kind === "generation" && runRow.requestId) {
								await client.cancelGenerations([runRow.requestId], { signal: ctx.abortSignal });
							} else if (runRow.kind === "workflow" && runRow.jobId) {
								await client.cancelJob({ job_id: runRow.jobId }, { signal: ctx.abortSignal });
							}
						});
					} catch (err) {
						reportError("nodetool.connect: run error", err, BACKGROUND_CONTEXT);
					}
				}
				const active = activeSessions.get(runId);
				if (active) {
					active.close(1000, "cancelled");
					activeSessions.delete(runId);
				}
				return settleRun(ctx, runRow, "cancelled", 0, [], undefined, "Cancelled by user");
			},

			recoverInFlightRuns: async (_args, ctx) => {
				const inFlight = await store.listInFlightRuns({}, ctx);
				for (const runRow of inFlight) {
					const conn = await store.getConnection({ connection: runRow.connectionId as never }, ctx);
					if (!conn) continue;
					if (runRow.kind === "generation") {
						void recoverGenerationRun(BACKGROUND_CONTEXT, conn, runRow);
					} else {
						void recoverWorkflowRun(BACKGROUND_CONTEXT, conn, runRow);
					}
				}
				return { recovered: String(inFlight.length) };
			},
		};
	});
}
