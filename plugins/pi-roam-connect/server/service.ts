// Cross-plugin Chord remote service implementation for `nodetool.connect` v1 (`ConnectService`).

import {
	callerKeyOf,
	type EpochMs,
	type FacetHost,
	forbidden,
	invalid,
	type PiRoamPrincipal,
} from "@earendil-works/pi-roam/v1";
import { callerOfPrincipal, Things } from "@earendil-works/pi-roam/v1/server";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { ConnectService, type ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { compareSemver, MIN_NODETOOL_VERSION } from "../nodetool/index.ts";
import {
	ensureWorkspaceProject,
	issueSignedMediaUrl,
	issueSignedUploadUrl,
	resolveEffectiveConnection,
	withNodeToolClient,
} from "./media-route.ts";
import { RunDispatcher } from "./runs.ts";
import { buildConnectionStatus, ConnectStore, toConnectRun } from "./store.ts";

export function serveConnectService(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ConnectService, (_params, caller, self) => {
		const store = self.get(ConnectStore, {});
		const secrets = self.get(Secrets, {});
		const things = self.get(Things, {});
		const dispatcher = self.get(RunDispatcher, {});
		const signIns = self.get(SignIns, {});
		const actorKey = callerKeyOf(callerOfPrincipal(caller));

		return {
			status: async ({ workspace }, ctx): Promise<ConnectStatus> => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (!resolved) {
					return {
						configured: false,
						online: false,
						connectionId: null,
						serverVersion: null,
						minVersion: MIN_NODETOOL_VERSION,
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
				}
				const ledger = await store.getDailyLedger({ connectionId: resolved.connectionId }, ctx);
				const versionTooOld =
					resolved.row.lastVersion !== null &&
					compareSemver(resolved.row.lastVersion, MIN_NODETOOL_VERSION) === -1;
				const status = buildConnectionStatus(resolved.row, ledger, versionTooOld);
				return {
					...status,
					connectionId: resolved.connectionId,
				};
			},

			ensureProject: async ({ workspace, name }, ctx) => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (!resolved) {
					throw invalid("args", "NodeTool connection is not configured");
				}
				return ensureWorkspaceProject(store, secrets, ctx, resolved.row, workspace, name);
			},

			issueUploadUrl: async ({ workspace, thing, lasts }, ctx) => {
				if (!caller) {
					throw forbidden("Authentication required to issue upload URL");
				}
				const res = await issueSignedUploadUrl(signIns, caller, workspace, thing, lasts ?? "hour", ctx);
				return { url: res.url, expiresAt: res.expiresAt as EpochMs };
			},

			issueMediaUrl: async ({ workspace, thing, media, variant, lasts }, ctx) => {
				if (!caller) {
					throw forbidden("Authentication required to issue media URL");
				}
				const res = await issueSignedMediaUrl(
					signIns,
					caller,
					workspace,
					thing,
					media,
					variant,
					lasts ?? "hour",
					ctx,
				);
				return { url: res.url, expiresAt: res.expiresAt as EpochMs };
			},

			listModels: async ({ workspace, mode }, ctx) => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (!resolved) {
					throw invalid("args", "NodeTool connection is not configured");
				}
				const models = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
					client.listModels(mode, ctx.abortSignal),
				);
				return {
					models: models.map((m) => ({
						id: m.id,
						name: m.name,
						provider: m.provider ?? "unknown",
						...(m.description ? { description: m.description } : {}),
						...(m.supported_tasks ? { supportedTasks: m.supported_tasks } : {}),
						...(m.durations ? { durations: m.durations } : {}),
						...(m.resolutions ? { resolutions: m.resolutions } : {}),
						...(m.aspect_ratios ? { aspectRatios: m.aspect_ratios } : {}),
						...(m.voices ? { voices: m.voices } : {}),
						...(m.languages ? { languages: m.languages } : {}),
						...(m.unitPriceUsd !== undefined ? { unitPriceUsd: m.unitPriceUsd } : {}),
						...(m.billingUnit !== undefined ? { billingUnit: m.billingUnit } : {}),
						...(m.currency !== undefined ? { currency: m.currency } : {}),
					})),
				};
			},

			listWorkflows: async ({ workspace, limit, cursor }, ctx) => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (!resolved) {
					throw invalid("args", "NodeTool connection is not configured");
				}
				const res = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
					client.listWorkflows(
						{ ...(limit !== undefined ? { limit } : {}), ...(cursor !== undefined ? { cursor } : {}) },
						ctx.abortSignal,
					),
				);
				return {
					workflows: res.workflows.map((w) => ({
						id: w.id,
						name: w.name,
						...(w.description ? { description: w.description } : {}),
						...(w.updated_at ? { updatedAt: w.updated_at } : {}),
						...(w.etag ? { etag: w.etag } : {}),
					})),
					next: res.next,
				};
			},

			workflowInterface: async ({ workspace, workflowId }, ctx) => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (!resolved) {
					throw invalid("args", "NodeTool connection is not configured");
				}
				const iface = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
					client.getWorkflowInterface(workflowId, ctx.abortSignal),
				);
				return {
					workflowId: iface.workflow_id || workflowId,
					name: iface.name,
					...(iface.description ? { description: iface.description } : {}),
					...(iface.etag ? { etag: iface.etag } : {}),
					inputs: (iface.inputs ?? []).map((p) => ({
						name: p.name,
						type: p.type,
						...(p.description ? { description: p.description } : {}),
						...(p.required !== undefined ? { required: p.required } : {}),
					})),
					outputs: (iface.outputs ?? []).map((p) => ({
						name: p.name,
						type: p.type,
						...(p.description ? { description: p.description } : {}),
					})),
				};
			},

			estimateCost: async ({ workspace, provider, model, mode, params }, ctx) => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (!resolved) {
					throw invalid("args", "NodeTool connection is not configured");
				}
				return withNodeToolClient(secrets, ctx, resolved.row, (client) =>
					client.estimateCost(
						{
							provider,
							model,
							...(mode ? { kind: mode } : {}),
							...(params as Record<string, unknown> | undefined),
						},
						ctx.abortSignal,
					),
				);
			},

			preflightWorkflow: async ({ workspace, workflowId, params, mediaInputs }, ctx) => {
				const resolved = await resolveEffectiveConnection(store, things, ctx, workspace);
				if (!resolved) {
					throw invalid("args", "NodeTool connection is not configured");
				}
				const resolvedParams: Record<string, unknown> = { ...(params ?? {}) };
				for (const [port, mediaId] of Object.entries(mediaInputs ?? {})) {
					const m = await store.getMedia({ workspace, thing: "", mediaId }, ctx);
					if (m && !m.deleted) {
						resolvedParams[port] = { asset_id: m.assetId };
					}
				}
				const res = await withNodeToolClient(secrets, ctx, resolved.row, (client) =>
					client.preflightWorkflow({ workflow_id: workflowId, params: resolvedParams }, ctx.abortSignal),
				);
				return {
					ok: Boolean(res.ok),
					estimatedUsd: res.estimatedUsd ?? res.estimated_usd ?? null,
					currency: res.currency ?? "USD",
					warnings: res.warnings ?? [],
					errors: res.errors ?? [],
					...(res.etag ? { etag: res.etag } : {}),
				};
			},

			startGeneration: async (input, ctx) => dispatcher.startGeneration({ input, createdBy: actorKey }, ctx),

			startWorkflowRun: async (input, ctx) => dispatcher.startWorkflowRun({ input, createdBy: actorKey }, ctx),

			proposeRun: async (input, ctx) => dispatcher.proposeRun({ ...input, createdBy: actorKey }, ctx),

			cancelRun: async ({ workspace, runId }, ctx) => dispatcher.cancelRun({ workspace, runId }, ctx),

			listRuns: async ({ workspace, thing, limit }, ctx) => {
				const rows = await store.listRuns(
					{
						workspace,
						...(thing !== undefined ? { thing } : {}),
						...(limit !== undefined ? { limit } : {}),
					},
					ctx,
				);
				return { runs: rows.map(toConnectRun) };
			},
		};
	});
}
