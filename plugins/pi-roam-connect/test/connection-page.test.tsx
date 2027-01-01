import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { BACKGROUND_CONTEXT as context, type EpochMs } from "@earendil-works/pi-roam/v1";
import { ids } from "@earendil-works/pi-roam/v1/testing";
import { type PageStandIns, pageStandIns, standIn, standInValue } from "@earendil-works/pi-roam/v1/testing/page";
import { PageView, usePageView } from "@earendil-works/pi-roam/v1/web";
import { ConnectionKind, type ConnectionStatus, ConnectionView } from "../contract.ts";
import { connectPlugin } from "../plugin.ts";
import connectWeb from "../web.tsx";

const ws = ids.workspace("ws");
const conn = ids.thing("c1", ConnectionKind);

function Page() {
	return <PageView current page={usePageView()} />;
}

describe("ConnectionPage", () => {
	let page: PageStandIns | undefined;

	afterEach(async () => {
		await page?.close(context);
		page = undefined;
	});

	it("shows non-secret status to Viewers without exposing admin configuration inputs", async () => {
		const initialStatus: ConnectionStatus = {
			configured: true,
			online: true,
			serverVersion: "0.8.21",
			minVersion: "0.8.21",
			versionTooOld: false,
			paidRunsEnabled: true,
			dailyBudgetUsd: 5,
			spentTodayUsd: 1.25,
			reservedTodayUsd: 0,
			budgetRemainingUsd: 3.75,
			autoApproveCapUsd: 0.1,
			lastCheckedAt: Date.now() as EpochMs,
			lastError: null,
		};
		const status = standInValue<ConnectionStatus>(initialStatus);

		page = await pageStandIns(
			{
				tree: {
					workspace: ws,
					kind: ids.kind("pi.things.pi"),
					name: "Home",
					things: [{ thing: conn, kind: ConnectionKind.name, name: "NodeTool", ticks: ["read"] }],
				},
				serve: [
					standIn(ConnectionKind, ({ self }) => ({
						status: () => status.watch(self),
						details: async () => ({
							baseUrl: "http://127.0.0.1:7777",
							hasToken: false,
							dailyBudgetUsd: 5,
							autoApproveCapUsd: 0.1,
							status: initialStatus,
						}),
						configure: async () => ({
							baseUrl: "http://127.0.0.1:7777",
							hasToken: false,
							dailyBudgetUsd: 5,
							autoApproveCapUsd: 0.1,
							status: initialStatus,
						}),
						clearToken: async () => ({
							baseUrl: "http://127.0.0.1:7777",
							hasToken: false,
							dailyBudgetUsd: 5,
							autoApproveCapUsd: 0.1,
							status: initialStatus,
						}),
						testConnection: async () => ({
							ok: true,
							reachable: true,
							authenticated: true,
							version: "0.8.21",
							minVersion: "0.8.21",
							versionTooOld: false,
							message: "OK",
						}),
						startSignIn: async () => "attempt-1",
						adoptSignIn: async () => ({
							baseUrl: "http://127.0.0.1:7777",
							hasToken: true,
							dailyBudgetUsd: 5,
							autoApproveCapUsd: 0.1,
							status: initialStatus,
						}),
						listRuns: async () => [
							{
								runId: "run-1",
								connectionId: conn,
								workspace: ws,
								thing: "thing-1",
								sessionId: null,
								kind: "generation" as const,
								state: "done" as const,
								requestId: "req-1",
								jobId: null,
								provider: "fal",
								model: "flux-schnell",
								workflowId: null,
								summary: "A red fox in snow",
								estimatedUsd: 0.02,
								finalUsd: 0.02,
								outputMediaIds: ["m1"],
								error: null,
								createdBy: "user-1",
								createdAt: (Date.now() - 12_000) as EpochMs,
								sentAt: (Date.now() - 12_000) as EpochMs,
								completedAt: Date.now() as EpochMs,
							},
						],
						cancelRun: async ({ runId }) => ({
							runId,
							connectionId: conn,
							workspace: ws,
							thing: "thing-1",
							sessionId: null,
							kind: "generation" as const,
							state: "cancelled" as const,
							requestId: "req-1",
							jobId: null,
							provider: "fal",
							model: "flux-schnell",
							workflowId: null,
							summary: "A red fox in snow",
							estimatedUsd: 0.02,
							finalUsd: 0,
							outputMediaIds: [],
							error: "Cancelled by user",
							createdBy: "user-1",
							createdAt: (Date.now() - 12_000) as EpochMs,
							sentAt: (Date.now() - 12_000) as EpochMs,
							completedAt: Date.now() as EpochMs,
						}),
					})),
				],
				builtIns: ["things", "preferences"],
				facets: [{ name: connectPlugin.name, facet: connectWeb }],
				address: `/w/${ws}/t/${conn}?view=${ConnectionView}`,
			},
			context,
		);
		page.render(<Page />);

		await page.screen.findByText(/Connected/);
		assert.ok(page.screen.getByText(/0\.8\.21/));
		assert.ok(page.screen.getByText(/\$3\.75 remaining of \$5\.00\/day/));
		await page.screen.findByText(/fal\/flux-schnell/);
		assert.ok(page.screen.getByText(/done · 12s · \$0\.02/));
		assert.equal(page.screen.queryByLabelText("NodeTool server URL"), null);
		assert.equal(page.screen.queryByLabelText("Access token"), null);
	});
});
