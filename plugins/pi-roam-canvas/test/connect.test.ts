import assert from "node:assert/strict";
import test from "node:test";
import type { Context, EpochMs, Reference, WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConnectRun, ConnectService, ConnectStatus } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { createCanvasConnect, OFFLINE_CONNECT_STATUS } from "../server/connect.ts";
import { emptyBoard, planEdit } from "../server/history.ts";
import type { Store } from "../server/store.ts";
import { formatRunSummary } from "../worker/connect.ts";

const WORKSPACE = "ws_test" as WorkspaceId;
const BOARD = "board_test";
const CTX = {} as Context;

function makeNotFoundError() {
	return Object.assign(new Error("service not_found"), { code: "not_found" });
}

test("degrades cleanly to offline status when nodetool.connect is absent", async () => {
	const connect = {
		status: async () => {
			throw makeNotFoundError();
		},
		listRuns: async () => {
			throw makeNotFoundError();
		},
		issueMediaUrl: async () => {
			throw makeNotFoundError();
		},
		issueUploadUrl: async () => {
			throw makeNotFoundError();
		},
	} as unknown as Reference<typeof ConnectService>;

	const store = {
		readImage: async ({ mediaId }: { mediaId: string }) => {
			if (mediaId === "local_img") {
				return { src: "data:image/png;base64,AAAA" };
			}
			throw new Error("missing");
		},
	} as unknown as Reference<typeof Store>;

	const api = createCanvasConnect({ connect, store, workspace: WORKSPACE, thing: BOARD });
	const status = await api.connectStatus(CTX);
	assert.deepEqual(status, OFFLINE_CONNECT_STATUS);

	const runs = await api.listRuns(10, CTX);
	assert.deepEqual(runs, { runs: [] });

	const localMedia = await api.readMediaUrl("local_img", "original", CTX);
	assert.deepEqual(localMedia, { url: "data:image/png;base64,AAAA", storage: "local" });

	await assert.rejects(() => api.issueUploadUrl(CTX), /not available/);
});

test("delegates to ConnectService when nodetool.connect is online", async () => {
	const onlineStatus: ConnectStatus = {
		...OFFLINE_CONNECT_STATUS,
		configured: true,
		online: true,
		connectionId: "conn_1",
		serverVersion: "0.9.0",
		paidRunsEnabled: true,
		dailyBudgetUsd: 5,
		budgetRemainingUsd: 4.5,
	};
	const fakeRun: ConnectRun = {
		runId: "run_1",
		connectionId: "conn_1",
		workspace: WORKSPACE,
		thing: BOARD,
		sessionId: null,
		kind: "generation",
		state: "done",
		requestId: "req_1",
		jobId: null,
		provider: "fal",
		model: "flux",
		workflowId: null,
		summary: "Generate image",
		estimatedUsd: 0.05,
		finalUsd: 0.05,
		outputMediaIds: ["asset_1"],
		error: null,
		createdBy: "user_1",
		createdAt: 1_700_000_000_000 as EpochMs,
		sentAt: 1_700_000_000_100 as EpochMs,
		completedAt: 1_700_000_002_000 as EpochMs,
	};

	const connect = {
		status: async () => onlineStatus,
		listRuns: async () => ({ runs: [fakeRun] }),
		issueMediaUrl: async ({ media, variant }: { media: string; variant: string }) => ({
			url: `/x/nodetool.connect/media/${WORKSPACE}/${BOARD}/${media}/${variant}?token=sig`,
			expiresAt: 1_700_003_600_000,
		}),
		issueUploadUrl: async () => ({
			url: `/x/nodetool.connect/upload/${WORKSPACE}/${BOARD}?token=sig`,
			expiresAt: 1_700_003_600_000,
		}),
		startGeneration: async () => fakeRun,
		proposeRun: async () => ({
			requestId: "pi_req_1",
			autoApproved: false,
			estimatedUsd: 0.05,
		}),
	} as unknown as Reference<typeof ConnectService>;

	const store = {
		readImage: async () => {
			throw new Error("not local");
		},
	} as unknown as Reference<typeof Store>;

	const api = createCanvasConnect({ connect, store, workspace: WORKSPACE, thing: BOARD });
	assert.equal((await api.connectStatus(CTX)).online, true);

	const media = await api.readMediaUrl("asset_1", "original", CTX);
	assert.equal(media.storage, "nodetool");
	assert.match(media.url, /^\/x\/nodetool\.connect\/media\//);

	const upload = await api.issueUploadUrl(CTX);
	assert.match(upload.url, /^\/x\/nodetool\.connect\/upload\//);

	const started = await api.startGeneration(
		{ mode: "image", provider: "fal", model: "flux", prompt: "a red shoe" },
		CTX,
	);
	assert.equal(started.runId, "run_1");

	const proposed = await api.proposeRun(
		{
			kind: "generation",
			summary: "Generate red shoe",
			generation: { mode: "image", provider: "fal", model: "flux", prompt: "a red shoe" },
		},
		CTX,
	);
	assert.equal(proposed.requestId, "pi_req_1");

	const summary = formatRunSummary([fakeRun]);
	assert.match(summary, /Recent runs:/);
	assert.match(summary, /run_1 \[done\] generation:flux/);
	assert.match(summary, /outputs=\[asset_1\]/);
});

test("allows NodeTool-backed media cards in history without local SQLite image bytes", async () => {
	const plan = await planEdit(
		emptyBoard(),
		"user_1",
		{
			kind: "apply",
			changes: [
				{
					id: "card_nt_video",
					expectedVersion: 0,
					card: {
						x: 10,
						y: 20,
						width: 360,
						height: 270,
						color: "neutral",
						body: {
							kind: "image",
							mediaId: "nt_asset_42",
							alt: "Demo clip",
							storage: "nodetool",
							mediaKind: "video",
						},
					},
				},
			],
		},
		async () => undefined,
		async () => undefined,
	);
	assert.equal(plan.result.cards.length, 1);
	assert.equal(plan.result.cards[0]?.id, "card_nt_video");
	assert.equal(plan.meta.media.length, 0);
});
