// Server facet for `nodetool.connect`:
// - SQLite store (`ConnectStore`)
// - Streaming HTTP media & upload routes (`serveMediaRoutes`)
// - Connection-wide run ledger, budget, and crash recovery (`serveRunDispatcher`)
// - Cross-plugin Chord service (`ConnectService` v1)
// - `ConnectionKind` override configuration thing (`thingServer`)

import { type Context, defineFacet, forbidden, invalid } from "@earendil-works/pi-roam/v1";
import type { AttemptId } from "@earendil-works/pi-roam/v1/auth";
import { serveRequestTypes, thingServer } from "@earendil-works/pi-roam/v1/server";
import { CredentialSignIns, saveSignInCredential } from "@earendil-works/pi-roam/v1/server/auth";
import { Secrets } from "@earendil-works/pi-roam/v1/server/secrets";
import {
	ApproveRunRequest,
	type ConnectionDetails,
	ConnectionKind,
	DEFAULT_NODETOOL_ORIGIN,
	type TestConnectionResult,
} from "./contract.ts";
import { compareSemver, MIN_NODETOOL_VERSION } from "./nodetool/index.ts";
import { CONNECTION_SIGN_IN_FLOW, serveConnectAuth, validateStoredCredential } from "./server/auth.ts";
import { serveMediaRoutes, withNodeToolClient } from "./server/media-route.ts";
import { parseNodeToolOrigin } from "./server/origin.ts";
import { RunDispatcher, serveRunDispatcher } from "./server/runs.ts";
import { serveConnectService } from "./server/service.ts";
import { buildConnectionStatus, ConnectStore, serveStore, toConnectRun } from "./server/store.ts";

export default defineFacet((host, self) => {
	serveStore(host);
	serveMediaRoutes(host);
	serveRunDispatcher(host);
	serveConnectService(host);
	serveConnectAuth(host);
	serveRequestTypes(self, [ApproveRunRequest]);

	thingServer(host, ConnectionKind, {
		implement: ({ thing: connection, self: thingSelf }) => {
			const store = thingSelf.get(ConnectStore, {});
			const secrets = thingSelf.get(Secrets, {});
			const dispatcher = thingSelf.get(RunDispatcher, {});
			const current = thingSelf.liveQuery(store.connectionRows.byId, { connection }, { first: 1 });

			async function readDetails(ctx: Context): Promise<ConnectionDetails> {
				const row = await store.getConnection({ connection }, ctx);
				const ledger = await store.getDailyLedger({ connectionId: connection }, ctx);
				const versionTooOld =
					row?.lastVersion !== null &&
					row?.lastVersion !== undefined &&
					compareSemver(row.lastVersion, MIN_NODETOOL_VERSION) === -1;
				return {
					baseUrl: row?.baseUrl ?? DEFAULT_NODETOOL_ORIGIN,
					hasToken: (row?.tokenHandle ?? "") !== "",
					dailyBudgetUsd: row?.dailyBudgetUsd ?? null,
					autoApproveCapUsd: row?.autoApproveCapUsd ?? null,
					status: buildConnectionStatus(row, ledger, versionTooOld),
				};
			}

			return {
				status: () =>
					thingSelf.derive([current], ([{ rows }]) => {
						const row = rows[0] ?? null;
						const versionTooOld =
							row?.lastVersion !== null &&
							row?.lastVersion !== undefined &&
							compareSemver(row.lastVersion, MIN_NODETOOL_VERSION) === -1;
						return buildConnectionStatus(row, null, versionTooOld);
					}),

				details: async (_args, ctx) => readDetails(ctx),

				configure: async ({ baseUrl, token, dailyBudgetUsd, autoApproveCapUsd }, ctx) => {
					const normalizedUrl = parseNodeToolOrigin(baseUrl);
					const existing = await store.getConnection({ connection }, ctx);
					let tokenHandle = existing?.tokenHandle ?? "";
					let createdHandle: string | undefined;
					if (token !== undefined && token.trim() !== "") {
						const encoded = new TextEncoder().encode(token.trim());
						try {
							createdHandle = await secrets.put({ thing: connection, value: encoded }, ctx);
							tokenHandle = createdHandle;
						} finally {
							encoded.fill(0);
						}
					}
					const { previousTokenHandle } = await store.configureConnection(
						{
							connection,
							baseUrl: normalizedUrl,
							tokenHandle,
							dailyBudgetUsd: dailyBudgetUsd !== undefined ? dailyBudgetUsd : (existing?.dailyBudgetUsd ?? null),
							autoApproveCapUsd:
								autoApproveCapUsd !== undefined ? autoApproveCapUsd : (existing?.autoApproveCapUsd ?? null),
						},
						ctx,
					);
					if (createdHandle !== undefined && previousTokenHandle !== "" && previousTokenHandle !== createdHandle) {
						await secrets.remove({ thing: connection, token: previousTokenHandle }, ctx).catch(() => {});
					}
					return readDetails(ctx);
				},

				clearToken: async (_args, ctx) => {
					const { previousTokenHandle } = await store.clearConnectionToken({ connection }, ctx);
					if (previousTokenHandle !== "") {
						await secrets.remove({ thing: connection, token: previousTokenHandle }, ctx).catch(() => {});
					}
					return readDetails(ctx);
				},

				testConnection: async (_args, ctx): Promise<TestConnectionResult> => {
					const existing = (await store.getConnection({ connection }, ctx)) ?? {
						connection,
						baseUrl: DEFAULT_NODETOOL_ORIGIN,
						tokenHandle: "",
						dailyBudgetUsd: null,
						autoApproveCapUsd: null,
						lastCheckedAt: null,
						lastOnline: false,
						lastVersion: null,
						lastError: null,
						updatedAt: 0,
					};
					const probe = await withNodeToolClient(secrets, ctx, existing, (client) =>
						client.probeCompatibility(ctx.abortSignal),
					);
					await store.recordConnectionHealth(
						{
							connection,
							online: probe.ok,
							version: probe.version,
							error: probe.ok ? null : probe.message,
						},
						ctx,
					);
					return {
						ok: probe.ok,
						reachable: probe.reachable,
						authenticated: probe.authenticated,
						version: probe.version,
						minVersion: probe.minVersion,
						versionTooOld: probe.versionTooOld,
						message: probe.message,
					};
				},

				startSignIn: async ({ method }, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") {
						throw forbidden("Only a signed-in person may start NodeTool sign-in.");
					}
					const signIns = await ctx.get(CredentialSignIns, { person: principal.person });
					return signIns.start(
						{
							flow: CONNECTION_SIGN_IN_FLOW,
							method,
							thing: connection,
							...(ctx.admittedOrigin ? { browserOrigin: ctx.admittedOrigin } : {}),
						},
						ctx,
					);
				},

				adoptSignIn: async ({ attempt }, ctx) => {
					const principal = ctx.principal;
					if (principal?.kind !== "person") {
						throw forbidden("Only a signed-in person may adopt NodeTool sign-in.");
					}
					const saved = await saveSignInCredential(
						{
							person: principal.person,
							attempt: attempt as AttemptId,
							flow: CONNECTION_SIGN_IN_FLOW,
							thing: connection,
							binding: "thing",
						},
						(credential) => ({
							value: validateStoredCredential(credential),
							metadata: {},
						}),
						ctx,
					);
					const existing = await store.getConnection({ connection }, ctx);
					const baseUrl = existing?.baseUrl ?? DEFAULT_NODETOOL_ORIGIN;
					const { previousTokenHandle } = await store.configureConnection(
						{
							connection,
							baseUrl,
							tokenHandle: saved.token,
							dailyBudgetUsd: existing?.dailyBudgetUsd ?? null,
							autoApproveCapUsd: existing?.autoApproveCapUsd ?? null,
						},
						ctx,
					);
					if (previousTokenHandle !== "" && previousTokenHandle !== saved.token) {
						await secrets.remove({ thing: connection, token: previousTokenHandle }, ctx).catch(() => {});
					}
					const updated = await store.getConnection({ connection }, ctx);
					if (updated) {
						const probe = await withNodeToolClient(secrets, ctx, updated, (client) =>
							client.probeCompatibility(ctx.abortSignal),
						).catch(() => null);
						if (probe) {
							await store.recordConnectionHealth(
								{
									connection,
									online: probe.ok,
									version: probe.version,
									error: probe.ok ? null : probe.message,
								},
								ctx,
							);
						}
					}
					return readDetails(ctx);
				},

				listRuns: async ({ limit }, ctx) => {
					const rows = await store.listConnectionRuns({ connectionId: connection, limit: limit ?? 15 }, ctx);
					return rows.map(toConnectRun);
				},

				cancelRun: async ({ runId }, ctx) => {
					const runRow = await store.getRun({ runId }, ctx);
					if (!runRow || runRow.connectionId !== connection) {
						throw invalid("args", `Run not found: ${runId}`);
					}
					return dispatcher.cancelRun({ workspace: runRow.workspace, runId }, ctx);
				},
			};
		},
	});
});
