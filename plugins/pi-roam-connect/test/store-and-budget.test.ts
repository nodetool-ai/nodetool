import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import type { ConnectionId } from "../contract.ts";
import { buildConnectionStatus, ledgerKey, mediaKey, toConnectRun } from "../server/store.ts";

describe("store helpers & budget status", () => {
	it("computes remaining daily budget and disables paid runs when dailyBudgetUsd is null", () => {
		const unconfigured = buildConnectionStatus(null, null, false);
		assert.equal(unconfigured.configured, false);
		assert.equal(unconfigured.paidRunsEnabled, false);
		assert.equal(unconfigured.budgetRemainingUsd, null);

		const noBudget = buildConnectionStatus(
			{
				connection: "c1" as ConnectionId,
				baseUrl: "http://127.0.0.1:7777",
				tokenHandle: "",
				dailyBudgetUsd: null,
				autoApproveCapUsd: null,
				lastCheckedAt: 1000,
				lastOnline: true,
				lastVersion: "0.8.21",
				lastError: null,
				updatedAt: 1000,
			},
			null,
			false,
		);
		assert.equal(noBudget.configured, true);
		assert.equal(noBudget.paidRunsEnabled, false);
		assert.equal(noBudget.budgetRemainingUsd, null);

		const withBudget = buildConnectionStatus(
			{
				connection: "c1" as ConnectionId,
				baseUrl: "http://127.0.0.1:7777",
				tokenHandle: "tok-1",
				dailyBudgetUsd: 5.0,
				autoApproveCapUsd: 0.25,
				lastCheckedAt: 2000,
				lastOnline: true,
				lastVersion: "0.8.21",
				lastError: null,
				updatedAt: 2000,
			},
			{
				key: ledgerKey("c1", "2027-01-01"),
				connectionId: "c1",
				dayKey: "2027-01-01",
				reservedUsd: 0.5,
				spentUsd: 1.25,
			},
			false,
		);
		assert.equal(withBudget.paidRunsEnabled, true);
		assert.equal(withBudget.budgetRemainingUsd, 3.25);
		assert.equal(withBudget.spentTodayUsd, 1.25);
		assert.equal(withBudget.reservedTodayUsd, 0.5);
	});

	it("formats composite media and ledger keys and converts run rows", () => {
		const ws = "ws-1" as WorkspaceId;
		assert.equal(mediaKey(ws, "thing-1", "media-1"), "ws-1:thing-1:media-1");
		assert.equal(ledgerKey("conn-1", "2027-01-01"), "conn-1:2027-01-01");

		const run = toConnectRun({
			runId: "r-1",
			connectionId: "conn-1",
			workspace: ws,
			thing: "thing-1",
			sessionId: "sess-1",
			kind: "generation",
			state: "sent",
			requestId: "req-1",
			jobId: null,
			lastSeq: 0,
			provider: "fal_ai",
			model: "flux",
			workflowId: null,
			summary: "test prompt",
			estimatedUsd: 0.05,
			finalUsd: null,
			outputMediaIds: [],
			error: null,
			createdBy: "person:p1",
			dayKey: "2027-01-01",
			createdAt: 1000,
			sentAt: 1000,
			completedAt: null,
		});
		assert.equal(run.runId, "r-1");
		assert.equal(run.state, "sent");
		assert.equal(run.requestId, "req-1");
	});
});
