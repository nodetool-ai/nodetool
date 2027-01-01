// Public Chord contracts for `nodetool.connect` (data only: every facet imports this).

import {
	admin,
	arr,
	bool,
	EpochMs,
	editor,
	first,
	type IdOf,
	int,
	method,
	nullable,
	num,
	obj,
	opt,
	participant,
	type Static,
	str,
	viewer,
} from "@earendil-works/pi-roam/v1";
import { ConnectRunSchema } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { messages } from "./messages.ts";
import { connectPlugin } from "./plugin.ts";

/** Maximum upload size accepted by `POST /x/nodetool.connect/upload/:workspace/:thing` (2 GiB). */
export const UPLOAD_BYTES_MAX = 2 * 1024 * 1024 * 1024;

/** Default loopback NodeTool origin when none is configured. */
export const DEFAULT_NODETOOL_ORIGIN = "http://127.0.0.1:7777";

/** Primary view for `ConnectionKind`. */
export const ConnectionView = connectPlugin.view("connection");

/** Non-secret connection status visible to Viewers and above. */
export const ConnectionStatus = obj({
	configured: bool(),
	online: bool(),
	serverVersion: nullable(str()),
	minVersion: str(),
	versionTooOld: bool(),
	paidRunsEnabled: bool(),
	dailyBudgetUsd: nullable(num()),
	spentTodayUsd: num(),
	reservedTodayUsd: num(),
	budgetRemainingUsd: nullable(num()),
	autoApproveCapUsd: nullable(num()),
	lastCheckedAt: nullable(EpochMs),
	lastError: nullable(str()),
});
export type ConnectionStatus = Static<typeof ConnectionStatus>;

/** Admin-only connection details (still never exposes raw secret token). */
export const ConnectionDetails = obj({
	baseUrl: str(),
	hasToken: bool(),
	dailyBudgetUsd: nullable(num()),
	autoApproveCapUsd: nullable(num()),
	status: ConnectionStatus,
});
export type ConnectionDetails = Static<typeof ConnectionDetails>;

/** Result of probing the configured NodeTool server. */
export const TestConnectionResult = obj({
	ok: bool(),
	reachable: bool(),
	authenticated: bool(),
	version: nullable(str()),
	minVersion: str(),
	versionTooOld: bool(),
	message: str(),
});
export type TestConnectionResult = Static<typeof TestConnectionResult>;

/**
 * NodeTool connection configuration thing (`nodetool.connect.connection`).
 * Configured once in Global and inherited by every project and session via
 * `inEffectOf` / `inEffectAt`, or overridden per project.
 */
export const ConnectionKind = connectPlugin.thing("connection", {
	version: 1,
	make: { atLeast: admin, for: "people" },
	state: {
		status: ConnectionStatus,
	},
	methods: {
		/** Admin-only: stores NodeTool URL, optional token in Pi Secrets, and budget caps. */
		configure: method(
			obj({
				baseUrl: str({ min: 1, max: 500 }),
				token: opt(str({ min: 1, max: 4096 })),
				dailyBudgetUsd: opt(nullable(num({ min: 0, max: 100_000 }))),
				autoApproveCapUsd: opt(nullable(num({ min: 0, max: 10_000 }))),
			}),
			ConnectionDetails,
		),
		/** Admin-only: removes any stored secret token for this connection. */
		clearToken: method(obj({}), ConnectionDetails),
		/** Admin-only: reads connection settings (never returns the raw token). */
		details: method(obj({}), ConnectionDetails),
		/** Admin-only: probes `/health` and protected tRPC `projects.list` when a token is set. */
		testConnection: method(obj({}), TestConnectionResult),
		/** Admin-only: starts a `pi.auth` sign-in attempt bound to this connection. */
		startSignIn: method(obj({ method: str({ min: 1, max: 64 }) }), str()),
		/** Admin-only: adopts a finished `pi.auth` sign-in attempt into Pi Secrets and probes health. */
		adoptSignIn: method(obj({ attempt: str({ min: 1, max: 256 }) }), ConnectionDetails),
		/** Viewers+: lists recent and active runs for this connection (non-secret). */
		listRuns: method(obj({ limit: opt(int({ min: 1, max: 50 })) }), arr(ConnectRunSchema)),
		/** Admin-only: cancels an active run belonging to this connection. */
		cancelRun: method(obj({ runId: str({ min: 1, max: 128 }) }), ConnectRunSchema),
	},
	ticks: {
		read: {
			label: messages.message("tickRead"),
			gives: ["status", "listRuns"],
			atLeast: viewer,
		},
		manage: {
			label: messages.message("tickManage"),
			for: "people",
			atLeast: admin,
			gives: [
				"read",
				"configure",
				"clearToken",
				"details",
				"testConnection",
				"startSignIn",
				"adoptSignIn",
				"cancelRun",
			],
		},
		propose: {
			label: messages.message("tickPropose"),
			gives: ["read"],
			atLeast: participant,
		},
		run: {
			label: messages.message("tickRun"),
			gives: ["propose"],
			atLeast: { people: editor, agents: admin },
		},
	},
});

export type ConnectionId = IdOf<typeof ConnectionKind>;
export const ConnectionId = str<ConnectionId>();

/** Primary sign-in method: browser OAuth 2.0 + PKCE against the NodeTool server. */
export const OAUTH_METHOD = "oauth";

/** Secondary sign-in method: manual `ntk_...` API token paste. */
export const API_TOKEN_METHOD = "api_token";

/** Pi Request type raised when a Participant or Session Agent proposes a paid run. */
export const ApproveRunRequest = connectPlugin.request("approve-run", {
	version: 1,
	title: messages.message("requestRunTitle"),
	input: obj({
		runProposalId: str(),
		kind: str(),
		summary: str(),
		estimatedUsd: num(),
		thing: str(),
	}),
	answer: obj({
		approved: bool(),
		note: opt(str({ max: 500 })),
	}),
	answeredBy: { atLeast: editor },
	resolve: first(),
	lasts: 24 * 60 * 60 * 1000,
	workerRaise: true,
});
