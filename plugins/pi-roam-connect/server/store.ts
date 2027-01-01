// SQLite persistence for `nodetool.connect`:
// - Connection settings & health status
// - One NodeTool project per Pi workspace
// - Media registry (mapping Pi media IDs to NodeTool asset IDs, never exposed to browsers)
// - Connection-wide Run Ledger & atomic daily USD budget accounting

import {
	arr,
	bool,
	type EpochMs,
	eq,
	type FacetHost,
	int,
	invalid,
	type JsonValue,
	json,
	map,
	method,
	nullable,
	num,
	obj,
	opt,
	type PiRoamPrincipal,
	queries,
	query,
	type Schema,
	type Static,
	str,
	unknown,
	WorkspaceId,
} from "@earendil-works/pi-roam/v1";
import {
	type ConnectRun,
	ConnectRunKind,
	ConnectRunSchema,
	ConnectRunState,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import { ConnectionId, type ConnectionStatus, DEFAULT_NODETOOL_ORIGIN } from "../contract.ts";
import { MIN_NODETOOL_VERSION } from "../nodetool/index.ts";
import { connectPlugin } from "../plugin.ts";
import { utcDayKey } from "./origin.ts";

const JsonObjectSchema = map(unknown() as Schema<JsonValue>);

export const StoredConnectionRowSchema = obj({
	connection: ConnectionId,
	baseUrl: str(),
	tokenHandle: str(),
	dailyBudgetUsd: nullable(num()),
	autoApproveCapUsd: nullable(num()),
	lastCheckedAt: nullable(int()),
	lastOnline: bool(),
	lastVersion: nullable(str()),
	lastError: nullable(str()),
	updatedAt: int(),
});
export type StoredConnectionRow = Static<typeof StoredConnectionRowSchema>;

export const StoredWorkspaceProjectSchema = obj({
	workspace: WorkspaceId,
	projectId: str(),
	name: str(),
	createdAt: int(),
});
export type StoredWorkspaceProject = Static<typeof StoredWorkspaceProjectSchema>;

export const StoredMediaRowSchema = obj({
	key: str(),
	workspace: WorkspaceId,
	thing: str(),
	mediaId: str(),
	assetId: str(),
	contentType: str(),
	name: str(),
	size: nullable(int()),
	width: nullable(int()),
	height: nullable(int()),
	duration: nullable(num()),
	etag: nullable(str()),
	thumbUrl: nullable(str()),
	getUrl: nullable(str()),
	deleted: bool(),
	createdAt: int(),
});
export type StoredMediaRow = Static<typeof StoredMediaRowSchema>;

export const StoredRunRowSchema = obj({
	runId: str(),
	connectionId: str(),
	workspace: WorkspaceId,
	thing: str(),
	sessionId: nullable(str()),
	kind: ConnectRunKind,
	state: ConnectRunState,
	requestId: nullable(str()),
	jobId: nullable(str()),
	lastSeq: int(),
	provider: nullable(str()),
	model: nullable(str()),
	workflowId: nullable(str()),
	summary: str(),
	estimatedUsd: num(),
	finalUsd: nullable(num()),
	outputMediaIds: arr(str()),
	outputs: opt(JsonObjectSchema),
	error: nullable(str()),
	createdBy: str(),
	dayKey: str(),
	createdAt: int(),
	sentAt: nullable(int()),
	completedAt: nullable(int()),
});
export type StoredRunRow = Static<typeof StoredRunRowSchema>;

export const StoredDailyLedgerSchema = obj({
	key: str(),
	connectionId: str(),
	dayKey: str(),
	reservedUsd: num(),
	spentUsd: num(),
});
export type StoredDailyLedger = Static<typeof StoredDailyLedgerSchema>;

const ConnectionsTable = connectPlugin.table("connections", {
	version: 1,
	columns: {
		connection: ConnectionId,
		row: json(StoredConnectionRowSchema, { version: 1 }),
	},
	key: ["connection"],
});

const WorkspaceProjectsTable = connectPlugin.table("workspace-projects", {
	version: 1,
	columns: {
		workspace: WorkspaceId,
		row: json(StoredWorkspaceProjectSchema, { version: 1 }),
	},
	key: ["workspace"],
});

const MediaTable = connectPlugin.table("media", {
	version: 1,
	columns: {
		key: str(),
		row: json(StoredMediaRowSchema, { version: 1 }),
	},
	key: ["key"],
});

const RunsTable = connectPlugin.table("runs", {
	version: 1,
	columns: {
		runId: str(),
		row: json(StoredRunRowSchema, { version: 1 }),
	},
	key: ["runId"],
});

const DailyLedgerTable = connectPlugin.table("daily-ledger", {
	version: 1,
	columns: {
		key: str(),
		row: json(StoredDailyLedgerSchema, { version: 1 }),
	},
	key: ["key"],
});

export function mediaKey(workspace: WorkspaceId, thing: string, mediaId: string): string {
	return `${workspace}:${thing}:${mediaId}`;
}

export function ledgerKey(connectionId: string, dayKey: string): string {
	return `${connectionId}:${dayKey}`;
}

export function toConnectRun(row: StoredRunRow): ConnectRun {
	return {
		runId: row.runId,
		connectionId: row.connectionId,
		workspace: row.workspace,
		thing: row.thing,
		sessionId: row.sessionId,
		kind: row.kind,
		state: row.state,
		requestId: row.requestId,
		jobId: row.jobId,
		provider: row.provider,
		model: row.model,
		workflowId: row.workflowId,
		summary: row.summary,
		estimatedUsd: row.estimatedUsd,
		finalUsd: row.finalUsd,
		outputMediaIds: row.outputMediaIds,
		...(row.outputs !== undefined ? { outputs: row.outputs } : {}),
		error: row.error,
		createdBy: row.createdBy,
		createdAt: row.createdAt as EpochMs,
		sentAt: row.sentAt as EpochMs | null,
		completedAt: row.completedAt as EpochMs | null,
	};
}

export function buildConnectionStatus(
	row: StoredConnectionRow | null,
	ledger: StoredDailyLedger | null,
	versionTooOld: boolean,
): ConnectionStatus {
	const spentTodayUsd = ledger?.spentUsd ?? 0;
	const reservedTodayUsd = ledger?.reservedUsd ?? 0;
	const dailyBudgetUsd = row?.dailyBudgetUsd ?? null;
	const budgetRemainingUsd =
		dailyBudgetUsd !== null
			? Math.max(0, Number((dailyBudgetUsd - spentTodayUsd - reservedTodayUsd).toFixed(6)))
			: null;
	return {
		configured: row !== null,
		online: row?.lastOnline ?? false,
		serverVersion: row?.lastVersion ?? null,
		minVersion: MIN_NODETOOL_VERSION,
		versionTooOld,
		paidRunsEnabled: dailyBudgetUsd !== null && dailyBudgetUsd > 0,
		dailyBudgetUsd,
		spentTodayUsd,
		reservedTodayUsd,
		budgetRemainingUsd,
		autoApproveCapUsd: row?.autoApproveCapUsd ?? null,
		lastCheckedAt: (row?.lastCheckedAt ?? null) as EpochMs | null,
		lastError: row?.lastError ?? null,
	};
}

export const ConnectStore = connectPlugin.local("store", {
	version: 1,
	params: {},
	members: {
		connectionRows: queries(StoredConnectionRowSchema, {
			all: obj({}),
			byId: obj({ connection: ConnectionId }),
		}),
		getConnection: method(obj({ connection: ConnectionId }), nullable(StoredConnectionRowSchema)),
		listConnections: method(obj({}), arr(StoredConnectionRowSchema)),
		configureConnection: method(
			obj({
				connection: ConnectionId,
				baseUrl: str(),
				tokenHandle: str(),
				dailyBudgetUsd: nullable(num()),
				autoApproveCapUsd: nullable(num()),
			}),
			obj({
				row: StoredConnectionRowSchema,
				previousTokenHandle: str(),
			}),
		),
		clearConnectionToken: method(
			obj({ connection: ConnectionId }),
			obj({
				row: StoredConnectionRowSchema,
				previousTokenHandle: str(),
			}),
		),
		recordConnectionHealth: method(
			obj({
				connection: ConnectionId,
				online: bool(),
				version: nullable(str()),
				error: nullable(str()),
			}),
			nullable(StoredConnectionRowSchema),
		),
		deleteConnection: method(obj({ connection: ConnectionId }), obj({ deleted: bool() })),

		getWorkspaceProject: method(obj({ workspace: WorkspaceId }), nullable(StoredWorkspaceProjectSchema)),
		setWorkspaceProject: method(
			obj({ workspace: WorkspaceId, projectId: str(), name: str() }),
			StoredWorkspaceProjectSchema,
		),

		putMedia: method(StoredMediaRowSchema, StoredMediaRowSchema),
		getMedia: method(obj({ workspace: WorkspaceId, thing: str(), mediaId: str() }), nullable(StoredMediaRowSchema)),
		updateMediaCache: method(
			obj({
				workspace: WorkspaceId,
				thing: str(),
				mediaId: str(),
				etag: opt(nullable(str())),
				thumbUrl: opt(nullable(str())),
				getUrl: opt(nullable(str())),
				deleted: opt(bool()),
			}),
			nullable(StoredMediaRowSchema),
		),

		getDailyLedger: method(obj({ connectionId: str(), dayKey: opt(str()) }), StoredDailyLedgerSchema),
		reserveAndMarkSent: method(
			obj({
				runId: str(),
				connectionId: str(),
				workspace: WorkspaceId,
				thing: str(),
				sessionId: nullable(str()),
				kind: ConnectRunKind,
				requestId: nullable(str()),
				jobId: nullable(str()),
				provider: nullable(str()),
				model: nullable(str()),
				workflowId: nullable(str()),
				summary: str(),
				estimatedUsd: num(),
				createdBy: str(),
				dayKey: opt(str()),
			}),
			StoredRunRowSchema,
		),
		updateRunSeq: method(obj({ runId: str(), lastSeq: int() }), obj({ ok: bool() })),
		completeRun: method(
			obj({
				runId: str(),
				state: ConnectRunState,
				finalUsd: nullable(num()),
				outputMediaIds: arr(str()),
				outputs: opt(JsonObjectSchema),
				error: nullable(str()),
			}),
			obj({
				run: ConnectRunSchema,
				transitioned: bool(),
			}),
		),
		getRun: method(obj({ runId: str() }), nullable(StoredRunRowSchema)),
		listRuns: method(obj({ workspace: WorkspaceId, thing: opt(str()), limit: opt(int()) }), arr(StoredRunRowSchema)),
		listConnectionRuns: method(obj({ connectionId: str(), limit: opt(int()) }), arr(StoredRunRowSchema)),
		listInFlightRuns: method(obj({}), arr(StoredRunRowSchema)),
	},
});

export function serveStore(host: FacetHost<PiRoamPrincipal>): void {
	host.serve(ConnectStore, (_params, self) => {
		const connections = self.table(ConnectionsTable);
		const workspaceProjects = self.table(WorkspaceProjectsTable);
		const media = self.table(MediaTable);
		const runs = self.table(RunsTable);
		const dailyLedger = self.table(DailyLedgerTable);

		const connectionQueries = self.queries(
			connections,
			{
				reads: ["row"],
				map: ({ row }) => row,
			},
			{
				all: (_args: Record<string, never>) => query(ConnectionsTable),
				byId: ({ connection }: { connection: ConnectionId }) =>
					query(ConnectionsTable).where((r) => eq(r.connection, connection)),
			},
		);

		const runQueries = self.queries(
			runs,
			{
				reads: ["row"],
				map: ({ row }) => row,
			},
			{
				all: () => query(RunsTable),
			},
		);

		return {
			connectionRows: connectionQueries,

			getConnection: async ({ connection }, ctx) => (await connections.get({ connection }, ctx))?.row ?? null,

			listConnections: async (_args, ctx) => (await connectionQueries.all.page({}, 200, ctx)).items,

			configureConnection: ({ connection, baseUrl, tokenHandle, dailyBudgetUsd, autoApproveCapUsd }, ctx) =>
				self.tx(async (tx) => {
					const existing = (await tx.get(connections, { connection }))?.row;
					const previousTokenHandle = existing?.tokenHandle ?? "";
					const row: StoredConnectionRow = {
						connection,
						baseUrl,
						tokenHandle,
						dailyBudgetUsd,
						autoApproveCapUsd,
						lastCheckedAt: existing?.lastCheckedAt ?? null,
						lastOnline: existing?.lastOnline ?? false,
						lastVersion: existing?.lastVersion ?? null,
						lastError: existing?.lastError ?? null,
						updatedAt: Date.now(),
					};
					await tx.put(connections, { connection, row });
					return { row, previousTokenHandle };
				}, ctx),

			clearConnectionToken: ({ connection }, ctx) =>
				self.tx(async (tx) => {
					const existing = (await tx.get(connections, { connection }))?.row;
					const previousTokenHandle = existing?.tokenHandle ?? "";
					const row: StoredConnectionRow = {
						connection,
						baseUrl: existing?.baseUrl ?? DEFAULT_NODETOOL_ORIGIN,
						tokenHandle: "",
						dailyBudgetUsd: existing?.dailyBudgetUsd ?? null,
						autoApproveCapUsd: existing?.autoApproveCapUsd ?? null,
						lastCheckedAt: existing?.lastCheckedAt ?? null,
						lastOnline: existing?.lastOnline ?? false,
						lastVersion: existing?.lastVersion ?? null,
						lastError: existing?.lastError ?? null,
						updatedAt: Date.now(),
					};
					await tx.put(connections, { connection, row });
					return { row, previousTokenHandle };
				}, ctx),

			recordConnectionHealth: ({ connection, online, version, error }, ctx) =>
				self.tx(async (tx) => {
					const existing = (await tx.get(connections, { connection }))?.row;
					if (!existing) return null;
					const updated: StoredConnectionRow = {
						...existing,
						lastCheckedAt: Date.now(),
						lastOnline: online,
						lastVersion: version ?? existing.lastVersion,
						lastError: error,
						updatedAt: Date.now(),
					};
					await tx.put(connections, { connection, row: updated });
					return updated;
				}, ctx),

			deleteConnection: ({ connection }, ctx) =>
				self.tx(async (tx) => {
					const existed = (await tx.get(connections, { connection })) !== undefined;
					if (existed) {
						await tx.delete(connections, { connection });
					}
					return { deleted: existed };
				}, ctx),

			getWorkspaceProject: async ({ workspace }, ctx) =>
				(await workspaceProjects.get({ workspace }, ctx))?.row ?? null,

			setWorkspaceProject: ({ workspace, projectId, name }, ctx) =>
				self.tx(async (tx) => {
					const row: StoredWorkspaceProject = {
						workspace,
						projectId,
						name,
						createdAt: Date.now(),
					};
					await tx.put(workspaceProjects, { workspace, row });
					return row;
				}, ctx),

			putMedia: (row, ctx) =>
				self.tx(async (tx) => {
					await tx.put(media, { key: row.key, row });
					return row;
				}, ctx),

			getMedia: async ({ workspace, thing, mediaId }, ctx) =>
				(await media.get({ key: mediaKey(workspace, thing, mediaId) }, ctx))?.row ?? null,

			updateMediaCache: ({ workspace, thing, mediaId, etag, thumbUrl, getUrl, deleted }, ctx) =>
				self.tx(async (tx) => {
					const key = mediaKey(workspace, thing, mediaId);
					const existing = (await tx.get(media, { key }))?.row;
					if (!existing) return null;
					const updated: StoredMediaRow = {
						...existing,
						...(etag !== undefined ? { etag } : {}),
						...(thumbUrl !== undefined ? { thumbUrl } : {}),
						...(getUrl !== undefined ? { getUrl } : {}),
						...(deleted !== undefined ? { deleted } : {}),
					};
					await tx.put(media, { key, row: updated });
					return updated;
				}, ctx),

			getDailyLedger: async ({ connectionId, dayKey }, ctx) => {
				const day = dayKey ?? utcDayKey();
				const key = ledgerKey(connectionId, day);
				return (
					(await dailyLedger.get({ key }, ctx))?.row ?? {
						key,
						connectionId,
						dayKey: day,
						reservedUsd: 0,
						spentUsd: 0,
					}
				);
			},

			reserveAndMarkSent: (input, ctx) =>
				self.tx(async (tx) => {
					const conn = (await tx.get(connections, { connection: input.connectionId as ConnectionId }))?.row;
					if (!conn) {
						throw invalid("args", "NodeTool connection is not configured");
					}
					const estimated = Math.max(0, Number(input.estimatedUsd.toFixed(6)));
					if (estimated > 0 && (conn.dailyBudgetUsd === null || conn.dailyBudgetUsd <= 0)) {
						throw invalid("args", "Paid runs are disabled: no daily USD budget is configured on this connection");
					}
					const day = input.dayKey ?? utcDayKey();
					const lKey = ledgerKey(input.connectionId, day);
					const ledger = (await tx.get(dailyLedger, { key: lKey }))?.row ?? {
						key: lKey,
						connectionId: input.connectionId,
						dayKey: day,
						reservedUsd: 0,
						spentUsd: 0,
					};
					if (estimated > 0 && conn.dailyBudgetUsd !== null) {
						const projected = Number((ledger.spentUsd + ledger.reservedUsd + estimated).toFixed(6));
						if (projected > conn.dailyBudgetUsd + 1e-9) {
							const remaining = Math.max(
								0,
								Number((conn.dailyBudgetUsd - ledger.spentUsd - ledger.reservedUsd).toFixed(4)),
							);
							throw invalid(
								"args",
								`Daily USD budget exceeded: estimated $${estimated.toFixed(4)}, remaining $${remaining.toFixed(4)}`,
							);
						}
					}
					const now = Date.now();
					await tx.put(dailyLedger, {
						key: lKey,
						row: {
							...ledger,
							reservedUsd: Number((ledger.reservedUsd + estimated).toFixed(6)),
						},
					});
					const run: StoredRunRow = {
						runId: input.runId,
						connectionId: input.connectionId,
						workspace: input.workspace,
						thing: input.thing,
						sessionId: input.sessionId,
						kind: input.kind,
						state: "sent",
						requestId: input.requestId,
						jobId: input.jobId,
						lastSeq: 0,
						provider: input.provider,
						model: input.model,
						workflowId: input.workflowId,
						summary: input.summary,
						estimatedUsd: estimated,
						finalUsd: null,
						outputMediaIds: [],
						error: null,
						createdBy: input.createdBy,
						dayKey: day,
						createdAt: now,
						sentAt: now,
						completedAt: null,
					};
					await tx.put(runs, { runId: input.runId, row: run });
					return run;
				}, ctx),

			updateRunSeq: ({ runId, lastSeq }, ctx) =>
				self.tx(async (tx) => {
					const existing = (await tx.get(runs, { runId }))?.row;
					if (!existing || lastSeq <= existing.lastSeq) return { ok: false };
					await tx.put(runs, { runId, row: { ...existing, lastSeq } });
					return { ok: true };
				}, ctx),

			completeRun: ({ runId, state, finalUsd, outputMediaIds, outputs, error }, ctx) =>
				self.tx(async (tx) => {
					const existing = (await tx.get(runs, { runId }))?.row;
					if (!existing) {
						throw invalid("args", `Run not found: ${runId}`);
					}
					if (existing.state === "done" || existing.state === "failed" || existing.state === "cancelled") {
						return { run: toConnectRun(existing), transitioned: false };
					}
					const lKey = ledgerKey(existing.connectionId, existing.dayKey);
					const ledger = (await tx.get(dailyLedger, { key: lKey }))?.row ?? {
						key: lKey,
						connectionId: existing.connectionId,
						dayKey: existing.dayKey,
						reservedUsd: 0,
						spentUsd: 0,
					};
					const settledCost =
						finalUsd !== null
							? Math.max(0, Number(finalUsd.toFixed(6)))
							: state === "done"
								? existing.estimatedUsd
								: 0;
					const nextReserved = Math.max(0, Number((ledger.reservedUsd - existing.estimatedUsd).toFixed(6)));
					const nextSpent = Number((ledger.spentUsd + settledCost).toFixed(6));
					await tx.put(dailyLedger, {
						key: lKey,
						row: {
							...ledger,
							reservedUsd: nextReserved,
							spentUsd: nextSpent,
						},
					});
					const updated: StoredRunRow = {
						...existing,
						state,
						finalUsd: settledCost,
						outputMediaIds,
						...(outputs !== undefined ? { outputs } : {}),
						error,
						completedAt: Date.now(),
					};
					await tx.put(runs, { runId, row: updated });
					return { run: toConnectRun(updated), transitioned: true };
				}, ctx),

			getRun: async ({ runId }, ctx) => (await runs.get({ runId }, ctx))?.row ?? null,

			listRuns: async ({ workspace, thing, limit }, ctx) => {
				const max = limit ?? 50;
				const rows = (await runQueries.all.page({}, 500, ctx)).items.filter(
					(r) => r.workspace === workspace && (!thing || r.thing === thing),
				);
				rows.sort((a, b) => b.createdAt - a.createdAt);
				return rows.slice(0, max);
			},

			listConnectionRuns: async ({ connectionId, limit }, ctx) => {
				const max = limit ?? 15;
				const rows = (await runQueries.all.page({}, 500, ctx)).items.filter((r) => r.connectionId === connectionId);
				rows.sort((a, b) => b.createdAt - a.createdAt);
				return rows.slice(0, max);
			},

			listInFlightRuns: async (_args, ctx) =>
				(await runQueries.all.page({}, 500, ctx)).items.filter((r) => r.state === "sent" || r.state === "queued"),
		};
	});
}
