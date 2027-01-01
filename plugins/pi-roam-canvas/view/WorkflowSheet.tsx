import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, SheetFrame, useMessages } from "@earendil-works/pi-roam/v1/web";
import type {
	ConnectPreflightResult,
	ConnectWorkflowInterface,
	ConnectWorkflowSummary,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import { useEffect, useMemo, useState } from "react";
import { createCard } from "../board/changes.ts";
import { type Position, placeCard } from "../board/geometry.ts";
import type { BoardPort } from "../board/ports.ts";
import type { Card, CardChange } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./board.module.css";

function isMediaPortType(portType: string): boolean {
	const lower = portType.toLowerCase();
	return lower.includes("image") || lower.includes("video") || lower.includes("audio") || lower.includes("media");
}

export function WorkflowSheet({
	port,
	selectedCards,
	anchor,
	close,
}: {
	port: BoardPort;
	selectedCards: readonly Card[];
	anchor: Position;
	close(): void;
}) {
	const { t } = useMessages(messages);
	const connect = port.connect;
	const [workflows, setWorkflows] = useState<ConnectWorkflowSummary[]>([]);
	const [workflowId, setWorkflowId] = useState("");
	const [iface, setIface] = useState<ConnectWorkflowInterface | null>(null);
	const [paramValues, setParamValues] = useState<Record<string, string>>({});
	const [mediaValues, setMediaValues] = useState<Record<string, string>>({});
	const [preflight, setPreflight] = useState<ConnectPreflightResult | null>(null);
	const [running, setRunning] = useState(false);
	const [feedback, setFeedback] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const availableMediaCards = useMemo(
		() =>
			selectedCards.filter(
				(
					c,
				): c is Card & { body: { kind: "image"; mediaId: string; alt: string; storage?: "local" | "nodetool" } } =>
					c.body.kind === "image" && c.body.storage === "nodetool",
			),
		[selectedCards],
	);

	useEffect(() => {
		if (!connect?.listWorkflows) {
			return;
		}
		let active = true;
		void connect.listWorkflows().then((list) => {
			if (!active) {
				return;
			}
			setWorkflows(list);
			if (list[0]) {
				setWorkflowId(list[0].id);
			}
		});
		return () => {
			active = false;
		};
	}, [connect]);

	useEffect(() => {
		if (!connect?.workflowInterface || !workflowId) {
			setIface(null);
			setPreflight(null);
			return;
		}
		let active = true;
		void connect.workflowInterface(workflowId).then((res) => {
			if (!active) {
				return;
			}
			setIface(res);
			const nextParams: Record<string, string> = {};
			const nextMedia: Record<string, string> = {};
			let mediaIdx = 0;
			for (const input of res?.inputs ?? []) {
				if (isMediaPortType(input.type)) {
					const card = availableMediaCards[mediaIdx];
					if (card) {
						nextMedia[input.name] = card.body.mediaId;
						mediaIdx += 1;
					}
				} else if (input.defaultValue !== undefined && input.defaultValue !== null) {
					nextParams[input.name] = String(input.defaultValue);
				}
			}
			setParamValues(nextParams);
			setMediaValues(nextMedia);
		});
		return () => {
			active = false;
		};
	}, [connect, workflowId, availableMediaCards]);

	useEffect(() => {
		if (!connect?.preflightWorkflow || !workflowId) {
			setPreflight(null);
			return;
		}
		let active = true;
		void connect
			.preflightWorkflow({
				workflowId,
				params: paramValues,
				mediaInputs: mediaValues,
			})
			.then((res) => {
				if (active) {
					setPreflight(res);
				}
			});
		return () => {
			active = false;
		};
	}, [connect, workflowId, paramValues, mediaValues]);

	const budgetRemaining = connect?.status?.budgetRemainingUsd;

	async function handleRun(asProposal: boolean) {
		if (!connect || !port.edit || !workflowId || running) {
			return;
		}
		setRunning(true);
		setError(null);
		setFeedback(null);
		try {
			const input = {
				workflowId,
				params: paramValues,
				...(Object.keys(mediaValues).length > 0 && { mediaInputs: mediaValues }),
			};
			if (asProposal && connect.proposeRun) {
				const proposal = await connect.proposeRun({
					kind: "workflow",
					summary: `Run workflow ${iface?.name ?? workflowId}`,
					workflow: input,
				});
				if (!proposal) {
					setError(t("runFailed"));
					return;
				}
				setFeedback(t("proposalSent"));
				connect.refreshStatus();
				return;
			}
			if (!connect.startWorkflowRun) {
				return;
			}
			const run = await connect.startWorkflowRun(input);
			connect.refreshStatus();
			if (!run || run.state === "failed" || run.state === "cancelled") {
				setError(run?.error ?? t("runFailed"));
				return;
			}

			// Place output media cards inside a labelled frame, and text outputs as note cards.
			const changes: CardChange[] = [];
			const mediaIds = run.outputMediaIds;
			const textOutputs = Object.entries(run.outputs ?? {}).filter(
				([, v]) => typeof v === "string" && v.trim() !== "",
			);
			const itemCount = mediaIds.length + textOutputs.length;
			if (itemCount > 0) {
				const cols = Math.min(3, itemCount);
				const rows = Math.ceil(itemCount / cols);
				const cardW = 320;
				const cardH = 240;
				const pad = 24;
				const header = 44;
				const frameW = cols * cardW + (cols + 1) * pad;
				const frameH = rows * cardH + (rows + 1) * pad + header;
				const frameBox = placeCard(anchor, { width: frameW, height: frameH }, port.cards);
				changes.push(
					createCard(port.id(), {
						...frameBox,
						color: "blue",
						body: { kind: "frame", text: iface?.name ?? workflowId },
					}),
				);
				let idx = 0;
				for (const mediaId of mediaIds) {
					const col = idx % cols;
					const row = Math.floor(idx / cols);
					changes.push(
						createCard(port.id(), {
							x: frameBox.x + pad + col * (cardW + pad),
							y: frameBox.y + header + pad + row * (cardH + pad),
							width: cardW,
							height: cardH,
							color: "neutral",
							body: {
								kind: "image",
								mediaId,
								alt: `${iface?.name ?? workflowId} #${idx + 1}`,
								storage: "nodetool",
								mediaKind: "image",
							},
						}),
					);
					idx += 1;
				}
				for (const [key, value] of textOutputs) {
					const col = idx % cols;
					const row = Math.floor(idx / cols);
					changes.push(
						createCard(port.id(), {
							x: frameBox.x + pad + col * (cardW + pad),
							y: frameBox.y + header + pad + row * (cardH + pad),
							width: cardW,
							height: cardH,
							color: "yellow",
							body: { kind: "note", text: `${key}: ${String(value)}` },
						}),
					);
					idx += 1;
				}
				await port.edit.apply(changes);
			}
			close();
		} finally {
			setRunning(false);
		}
	}

	return (
		<SheetFrame title={t("runWorkflow")} onClose={() => !running && close()}>
			<form
				className={styles.composer}
				data-canvas-workflow-sheet=""
				onSubmit={(e) => {
					e.preventDefault();
					void handleRun(false);
				}}
			>
				<div className={styles.field}>
					<label htmlFor="nt-wf-select">{t("workflow")}</label>
					<select
						id="nt-wf-select"
						value={workflowId}
						disabled={running || workflows.length === 0}
						onChange={(e) => setWorkflowId(e.target.value)}
					>
						{workflows.length === 0 ? (
							<option value="">{t("noWorkflows")}</option>
						) : (
							workflows.map((wf) => (
								<option key={wf.id} value={wf.id}>
									{wf.name}
								</option>
							))
						)}
					</select>
				</div>
				{iface?.inputs.map((portDef) =>
					isMediaPortType(portDef.type) ? (
						<div key={portDef.name} className={styles.field}>
							<label htmlFor={`nt-wf-media-${portDef.name}`}>
								{portDef.name} ({portDef.type})
							</label>
							<select
								id={`nt-wf-media-${portDef.name}`}
								value={mediaValues[portDef.name] ?? ""}
								disabled={running}
								onChange={(e) => setMediaValues((prev) => ({ ...prev, [portDef.name]: e.target.value }))}
							>
								<option value="">—</option>
								{availableMediaCards.map((c) => (
									<option key={c.id} value={c.body.mediaId}>
										{c.body.alt || c.body.mediaId}
									</option>
								))}
							</select>
						</div>
					) : (
						<div key={portDef.name} className={styles.field}>
							<label htmlFor={`nt-wf-param-${portDef.name}`}>
								{portDef.name} ({portDef.type})
							</label>
							<input
								id={`nt-wf-param-${portDef.name}`}
								type="text"
								value={paramValues[portDef.name] ?? ""}
								readOnly={running}
								onChange={(e) => setParamValues((prev) => ({ ...prev, [portDef.name]: e.target.value }))}
							/>
						</div>
					),
				)}
				<p className={styles.muted}>
					{t("estimate")}:{" "}
					{preflight?.estimatedUsd !== null && preflight?.estimatedUsd !== undefined
						? `$${preflight.estimatedUsd.toFixed(4)}`
						: "—"}
					{budgetRemaining !== null && budgetRemaining !== undefined
						? ` · $${budgetRemaining.toFixed(2)} ${t("budgetRemaining")}`
						: ""}
				</p>
				{preflight && !preflight.ok && preflight.errors.length > 0 && (
					<ErrorLine text={preflight.errors.join("; ")} />
				)}
				{error && <ErrorLine text={error} />}
				{feedback && <output>{feedback}</output>}
				<div className={styles.actions}>
					<Button type="button" hierarchy="tertiary" disabled={running} onClick={close}>
						{t("cancel")}
					</Button>
					{connect?.proposeRun && (
						<Button
							type="button"
							hierarchy="secondary"
							disabled={running || !workflowId}
							onClick={() => void handleRun(true)}
						>
							{t("propose")}
						</Button>
					)}
					<Button
						type="submit"
						hierarchy="primary"
						pending={running}
						disabled={!workflowId || (preflight !== null && !preflight.ok)}
					>
						{t("run")}
					</Button>
				</div>
			</form>
		</SheetFrame>
	);
}
