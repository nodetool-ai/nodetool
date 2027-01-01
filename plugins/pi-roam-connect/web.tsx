// Web facet for `nodetool.connect`:
// - Renders non-secret connection & budget status for Viewers+
// - Renders Admin-only configuration form (URL, optional pi.secrets token, daily USD budget,
//   optional agent auto-approve cap, Test connection, Sign in with NodeTool)

import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import type { AttemptId, FlowName } from "@earendil-works/pi-roam/v1/auth";
import {
	ActionRow,
	CheckIcon,
	CloudIcon,
	CloudOffIcon,
	DeleteIcon,
	ErrorLine,
	InfoIcon,
	InputRow,
	KeyIcon,
	RefreshIcon,
	RowHeading,
	RowList,
	RowNote,
	SettingsIcon,
	type ThingViewProps,
	thingPage,
	useAction,
	ValueRow,
} from "@earendil-works/pi-roam/v1/web";
import { SignInForm } from "@earendil-works/pi-roam/v1/web/auth";
import type { ConnectRun } from "@nodetool-ai/pi-roam-shared/connect.ts";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
	type ConnectionDetails,
	ConnectionKind,
	ConnectionView,
	DEFAULT_NODETOOL_ORIGIN,
	type TestConnectionResult,
} from "./contract.ts";
import { messages } from "./messages.ts";

const CONNECTION_READ = ["status"] as const;
const CONNECTION_SIGN_IN_FLOW = ConnectionKind.name as unknown as FlowName;

function isActiveRunState(state: string): boolean {
	return state === "queued" || state === "sent" || state === "running" || state === "pending_approval";
}

function formatRunState(state: string): string {
	return state === "sent" ? "running" : state;
}

function formatRunDuration(run: ConnectRun, nowMs: number): string {
	const start = run.sentAt ?? run.createdAt;
	if (isActiveRunState(run.state)) {
		const elapsedSec = Math.max(0, Math.floor((nowMs - start) / 1000));
		return `${elapsedSec}s…`;
	}
	const end = run.completedAt ?? start;
	const totalSec = Math.max(0, Math.round((end - start) / 1000));
	return `${totalSec}s`;
}

function formatRunTarget(run: ConnectRun): string {
	if (run.provider && run.model) return `${run.provider}/${run.model}`;
	if (run.model) return run.model;
	if (run.workflowId) return `workflow:${run.workflowId}`;
	return run.kind;
}

function formatRunValue(run: ConnectRun, nowMs: number): string {
	const parts: string[] = [formatRunState(run.state), formatRunDuration(run, nowMs)];
	const cost = run.finalUsd ?? (isActiveRunState(run.state) ? run.estimatedUsd : 0);
	if (cost > 0) {
		parts.push(`$${cost.toFixed(cost < 0.01 ? 4 : 2)}`);
	}
	if (run.state === "failed" && run.error) {
		parts.push(run.error);
	}
	return parts.join(" · ");
}

export function ConnectionPage({ held, thing }: ThingViewProps<typeof ConnectionKind, typeof CONNECTION_READ>) {
	const read = held.can.read;
	const manage = held.can.manage;
	const canManage = manage !== undefined;
	const { overlap: readOverlap } = useAction(read);
	const { overlap } = useAction(manage);
	const status = held.data.status;

	const [details, setDetails] = useState<ConnectionDetails | null>(null);
	const [recentRuns, setRecentRuns] = useState<readonly ConnectRun[]>([]);
	const [nowMs, setNowMs] = useState(() => Date.now());
	const [cancellingRunId, setCancellingRunId] = useState<string | null>(null);
	const [baseUrl, setBaseUrl] = useState(DEFAULT_NODETOOL_ORIGIN);
	const [token, setToken] = useState("");
	const [dailyBudget, setDailyBudget] = useState("");
	const [autoApproveCap, setAutoApproveCap] = useState("");
	const [busy, setBusy] = useState(false);
	const [notice, setNotice] = useState<string | null>(null);
	const [probeResult, setProbeResult] = useState<TestConnectionResult | null>(null);

	const hasActiveRun = useMemo(() => recentRuns.some((r) => isActiveRunState(r.state)), [recentRuns]);

	const refreshRuns = useCallback(async () => {
		if (!read) return;
		const result = await readOverlap((ctx) => read.listRuns({ limit: 15 }, ctx));
		if (result.kind === "done") {
			setRecentRuns(result.value);
			setNowMs(Date.now());
		}
	}, [read, readOverlap]);

	useEffect(() => {
		void refreshRuns();
	}, [refreshRuns]);

	useEffect(() => {
		if (!hasActiveRun) return;
		const poll = setInterval(() => {
			void refreshRuns();
		}, 2_000);
		const tick = setInterval(() => {
			setNowMs(Date.now());
		}, 1_000);
		return () => {
			clearInterval(poll);
			clearInterval(tick);
		};
	}, [hasActiveRun, refreshRuns]);

	useEffect(() => {
		if (!manage) return;
		let cancelled = false;
		void overlap((ctx) => manage.details({}, ctx)).then((result) => {
			if (cancelled || result.kind !== "done") return;
			const res = result.value;
			setDetails(res);
			setBaseUrl(res.baseUrl);
			setDailyBudget(res.dailyBudgetUsd !== null ? String(res.dailyBudgetUsd) : "");
			setAutoApproveCap(res.autoApproveCapUsd !== null ? String(res.autoApproveCapUsd) : "");
		});
		return () => {
			cancelled = true;
		};
	}, [manage, overlap]);

	const handleSave = async () => {
		if (!manage) return;
		setBusy(true);
		setNotice(null);
		try {
			const parsedBudget = dailyBudget.trim() === "" ? null : Number(dailyBudget);
			const parsedCap = autoApproveCap.trim() === "" ? null : Number(autoApproveCap);
			const result = await overlap((ctx) =>
				manage.configure(
					{
						baseUrl: baseUrl.trim(),
						...(token.trim() !== "" ? { token: token.trim() } : {}),
						dailyBudgetUsd: parsedBudget !== null && Number.isFinite(parsedBudget) ? parsedBudget : null,
						autoApproveCapUsd: parsedCap !== null && Number.isFinite(parsedCap) ? parsedCap : null,
					},
					ctx,
				),
			);
			if (result.kind === "done") {
				setDetails(result.value);
				setToken("");
				setNotice("Connection settings saved.");
			} else if (result.kind === "failed") {
				setNotice(result.error || "Failed to save connection");
			}
		} finally {
			setBusy(false);
		}
	};

	const handleTest = async () => {
		if (!manage) return;
		setBusy(true);
		setNotice(null);
		try {
			const result = await overlap((ctx) => manage.testConnection({}, ctx));
			if (result.kind === "done") {
				setProbeResult(result.value);
				setNotice(result.value.message);
			} else if (result.kind === "failed") {
				setNotice(result.error || "Connection test failed");
			}
		} finally {
			setBusy(false);
		}
	};

	const handleClearToken = async () => {
		if (!manage) return;
		setBusy(true);
		setNotice(null);
		try {
			const result = await overlap((ctx) => manage.clearToken({}, ctx));
			if (result.kind === "done") {
				setDetails(result.value);
				setNotice("Stored token cleared.");
			} else if (result.kind === "failed") {
				setNotice(result.error || "Failed to clear token");
			}
		} finally {
			setBusy(false);
		}
	};

	const handleAdoptSignIn = async (attempt: AttemptId) => {
		if (!manage) return;
		setBusy(true);
		setNotice(null);
		try {
			const result = await overlap((ctx) => manage.adoptSignIn({ attempt }, ctx));
			if (result.kind === "done") {
				setDetails(result.value);
				setNotice("Signed in to NodeTool.");
			} else if (result.kind === "failed") {
				setNotice(result.error || "Failed to finish sign-in");
			}
		} finally {
			setBusy(false);
		}
	};

	const forThing = useMemo(
		() =>
			manage
				? {
						thing,
						start: async (method: string, ctx: Parameters<typeof manage.startSignIn>[1]) => {
							const trimmedUrl = baseUrl.trim();
							if (trimmedUrl && trimmedUrl !== details?.baseUrl) {
								const parsedBudget = dailyBudget.trim() === "" ? null : Number(dailyBudget);
								const parsedCap = autoApproveCap.trim() === "" ? null : Number(autoApproveCap);
								const saved = await manage.configure(
									{
										baseUrl: trimmedUrl,
										dailyBudgetUsd:
											parsedBudget !== null && Number.isFinite(parsedBudget) ? parsedBudget : null,
										autoApproveCapUsd: parsedCap !== null && Number.isFinite(parsedCap) ? parsedCap : null,
									},
									ctx,
								);
								setDetails(saved);
							}
							return (await manage.startSignIn({ method }, ctx)) as AttemptId;
						},
					}
				: undefined,
		[thing, manage, baseUrl, details?.baseUrl, dailyBudget, autoApproveCap],
	);

	const handleCancelRun = async (runId: string) => {
		if (!manage) return;
		setCancellingRunId(runId);
		setNotice(null);
		try {
			const result = await overlap((ctx) => manage.cancelRun({ runId }, ctx));
			if (result.kind === "done") {
				setRecentRuns((prev) => prev.map((r) => (r.runId === runId ? result.value : r)));
				setNotice("Run cancelled.");
			} else if (result.kind === "failed") {
				setNotice(result.error || "Failed to cancel run");
			}
		} finally {
			setCancellingRunId(null);
		}
	};

	const statusText = !status.configured ? "Not configured" : status.online ? "Connected" : "Offline";
	const budgetText =
		status.dailyBudgetUsd === null
			? "Paid runs disabled (no daily budget set)"
			: `$${status.budgetRemainingUsd?.toFixed(2) ?? "0.00"} remaining of $${status.dailyBudgetUsd.toFixed(2)}/day`;

	return (
		<>
			<RowHeading>Connection status</RowHeading>
			<RowList>
				<ValueRow Icon={status.online ? CloudIcon : CloudOffIcon} label="Status" value={statusText} />
				{status.serverVersion && (
					<ValueRow
						label="Server version"
						value={`${status.serverVersion}${status.versionTooOld ? ` (requires >= ${status.minVersion})` : ""}`}
					/>
				)}
				<ValueRow label="Daily budget" value={budgetText} />
			</RowList>
			{status.lastError && <ErrorLine text={status.lastError} />}

			<RowHeading>Recent runs</RowHeading>
			{recentRuns.length === 0 ? (
				<RowNote Icon={InfoIcon}>No recent runs.</RowNote>
			) : (
				<RowList>
					{recentRuns.map((run) => {
						const active = isActiveRunState(run.state);
						const target = formatRunTarget(run);
						const value = formatRunValue(run, nowMs);
						return (
							<div key={run.runId}>
								<ValueRow label={target} description={run.summary || undefined} value={value} />
								{active && canManage && (
									<ActionRow
										Icon={DeleteIcon}
										label="Cancel run"
										danger
										disabled={cancellingRunId === run.runId}
										onChoose={() => void handleCancelRun(run.runId)}
									/>
								)}
							</div>
						);
					})}
				</RowList>
			)}

			{canManage && (
				<>
					<RowHeading>Server configuration</RowHeading>
					<RowList>
						<InputRow
							label="NodeTool server URL"
							value={baseUrl}
							onChange={setBaseUrl}
							onSubmit={() => void handleSave()}
							placeholder={DEFAULT_NODETOOL_ORIGIN}
						/>
						<InputRow
							label="Access token"
							description={
								details?.hasToken ? "Stored in Pi Secrets — token configured" : "Stored in Pi Secrets"
							}
							value={token}
							onChange={setToken}
							onSubmit={() => void handleSave()}
							placeholder={details?.hasToken ? "Leave blank to keep existing token" : "ntk_... (optional)"}
							secret
						/>
						<InputRow
							label="Daily USD budget"
							description="Blank disables paid runs"
							value={dailyBudget}
							onChange={setDailyBudget}
							onSubmit={() => void handleSave()}
							placeholder="e.g. 5.00"
						/>
						<InputRow
							label="Agent auto-approve cap USD"
							description="Optional per-run cap"
							value={autoApproveCap}
							onChange={setAutoApproveCap}
							onSubmit={() => void handleSave()}
							placeholder="e.g. 0.10"
						/>
					</RowList>

					<RowList>
						<ActionRow
							Icon={CheckIcon}
							label="Save connection"
							disabled={busy}
							onChoose={() => void handleSave()}
						/>
						<ActionRow
							Icon={RefreshIcon}
							label="Test connection"
							disabled={busy}
							onChoose={() => void handleTest()}
						/>
						{details?.hasToken && (
							<ActionRow
								Icon={DeleteIcon}
								label="Clear token"
								danger
								disabled={busy}
								onChoose={() => void handleClearToken()}
							/>
						)}
					</RowList>

					{forThing && (
						<>
							<RowHeading>Sign in</RowHeading>
							<SignInForm
								flow={CONNECTION_SIGN_IN_FLOW}
								forThing={forThing}
								Icon={KeyIcon}
								label={details?.hasToken ? "Sign in again" : "Sign in"}
								name="NodeTool"
								onDone={(attempt) => void handleAdoptSignIn(attempt)}
							/>
						</>
					)}
				</>
			)}

			{notice && (
				<RowNote Icon={InfoIcon}>
					<output>{notice}</output>
				</RowNote>
			)}
			{probeResult && (
				<RowNote data={{ "data-testid": "probe-result" }}>
					{probeResult.ok ? "OK" : "Failed"}: {probeResult.message}
				</RowNote>
			)}
		</>
	);
}

export default defineFacet((_host, self) => {
	const title = messages.message("kindTitle");
	thingPage(self, ConnectionKind, {
		title,
		icon: SettingsIcon,
		configuration: true,
		views: [{ id: ConnectionView, title, area: "main", component: ConnectionPage, read: CONNECTION_READ }],
	});
	self.contribute(Translations, messages.translations);
});
