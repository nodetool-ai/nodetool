import { Button } from "@earendil-works/elanor-react";
import { ErrorLine, SheetFrame, useMessages } from "@earendil-works/pi-roam/v1/web";
import type {
	ConnectCostEstimate,
	ConnectGeneratorMode,
	ConnectModelInfo,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import { useEffect, useMemo, useState } from "react";
import { createCard, updateCard } from "../board/changes.ts";
import { type Position, placeCard } from "../board/geometry.ts";
import type { BoardPort } from "../board/ports.ts";
import type { Card, MediaKind } from "../contract.ts";
import { messages } from "../messages.ts";
import styles from "./board.module.css";

const MODES: readonly {
	value: ConnectGeneratorMode;
	labelKey: "modeImage" | "modeVideo" | "modeAudio" | "modeMusic";
}[] = [
	{ value: "image", labelKey: "modeImage" },
	{ value: "video", labelKey: "modeVideo" },
	{ value: "audio", labelKey: "modeAudio" },
	{ value: "music", labelKey: "modeMusic" },
];

function modeToMediaKind(mode: ConnectGeneratorMode): MediaKind {
	if (mode === "video" || mode === "audio_to_video" || mode === "video_edit" || mode === "video_extend") {
		return "video";
	}
	if (mode === "audio" || mode === "music") {
		return "audio";
	}
	return "image";
}

export function GenerateSheet({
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
	const [mode, setMode] = useState<ConnectGeneratorMode>("image");
	const [models, setModels] = useState<ConnectModelInfo[]>([]);
	const [selectedModelId, setSelectedModelId] = useState("");
	const [prompt, setPrompt] = useState("");
	const [estimate, setEstimate] = useState<ConnectCostEstimate | null>(null);
	const [running, setRunning] = useState(false);
	const [elapsedSec, setElapsedSec] = useState(0);
	const [feedback, setFeedback] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	useEffect(() => {
		if (!running) {
			setElapsedSec(0);
			return;
		}
		const startedAt = Date.now();
		setElapsedSec(0);
		const timer = setInterval(() => {
			setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		}, 1_000);
		return () => clearInterval(timer);
	}, [running]);

	const referenceMediaIds = useMemo(
		() =>
			selectedCards.flatMap((c) =>
				c.body.kind === "image" && c.body.storage === "nodetool" ? [c.body.mediaId] : [],
			),
		[selectedCards],
	);

	useEffect(() => {
		if (!connect?.listModels) {
			return;
		}
		let active = true;
		setModels([]);
		setSelectedModelId("");
		setEstimate(null);
		void connect.listModels(mode).then((list) => {
			if (!active) {
				return;
			}
			setModels(list);
			if (list[0]) {
				setSelectedModelId(list[0].id);
			}
		});
		return () => {
			active = false;
		};
	}, [connect, mode]);

	const selectedModel = models.find((m) => m.id === selectedModelId);

	useEffect(() => {
		if (!connect?.estimateCost || !selectedModel) {
			setEstimate(null);
			return;
		}
		let active = true;
		void connect.estimateCost({ provider: selectedModel.provider, model: selectedModel.id, mode }).then((res) => {
			if (active) {
				setEstimate(res);
			}
		});
		return () => {
			active = false;
		};
	}, [connect, selectedModel, mode]);

	const budgetRemaining = connect?.status?.budgetRemainingUsd;

	async function handleRun(asProposal: boolean) {
		if (!connect || !port.edit || !selectedModel || running) {
			return;
		}
		setRunning(true);
		setError(null);
		setFeedback(null);
		try {
			const input = {
				mode,
				provider: selectedModel.provider,
				model: selectedModel.id,
				...(prompt.trim() && { prompt: prompt.trim() }),
				...(referenceMediaIds.length > 0 && { referenceMediaIds }),
			};
			if (asProposal && connect.proposeRun) {
				const proposal = await connect.proposeRun({
					kind: "generation",
					summary: `Generate ${mode} with ${selectedModel.name}`,
					generation: input,
				});
				if (!proposal) {
					setError(t("runFailed"));
					return;
				}
				setFeedback(t("proposalSent"));
				connect.refreshStatus();
				return;
			}
			if (!connect.startGeneration) {
				return;
			}
			const placeholderId = port.id();
			const mediaKind = modeToMediaKind(mode);
			const size = mediaKind === "audio" ? { width: 320, height: 120 } : { width: 360, height: 270 };
			const box = placeCard(anchor, size, port.cards);
			await port.edit.apply([
				createCard(placeholderId, {
					...box,
					color: "blue",
					body: { kind: "note", text: `${t("running")} ${selectedModel.name}` },
				}),
			]);

			const run = await connect.startGeneration(input);
			connect.refreshStatus();
			if (!run || run.state === "failed" || run.state === "cancelled") {
				setError(run?.error ?? t("runFailed"));
				return;
			}
			if (run.outputMediaIds.length > 0) {
				const firstMediaId = run.outputMediaIds[0];
				const placeholderCard: Card = {
					id: placeholderId,
					...box,
					color: "blue",
					z: 0,
					version: 1,
					body: { kind: "note", text: "" },
				};
				const changes = [
					updateCard(placeholderCard, {
						color: "neutral",
						body: {
							kind: "image",
							mediaId: firstMediaId,
							alt: prompt.trim() || selectedModel.name,
							storage: "nodetool",
							mediaKind,
						},
					}),
				];
				for (const extraMediaId of run.outputMediaIds.slice(1)) {
					const nextBox = placeCard({ x: box.x + size.width + 24, y: box.y }, size, port.cards);
					changes.push(
						createCard(port.id(), {
							...nextBox,
							color: "neutral",
							body: {
								kind: "image",
								mediaId: extraMediaId,
								alt: prompt.trim() || selectedModel.name,
								storage: "nodetool",
								mediaKind,
							},
						}),
					);
				}
				await port.edit.apply(changes);
			}
			close();
		} finally {
			setRunning(false);
		}
	}

	return (
		<SheetFrame title={t("generate")} onClose={() => !running && close()}>
			<form
				className={styles.composer}
				data-canvas-generate-sheet=""
				onSubmit={(e) => {
					e.preventDefault();
					void handleRun(false);
				}}
			>
				<div className={styles.field}>
					<label htmlFor="nt-gen-mode">{t("mode")}</label>
					<select
						id="nt-gen-mode"
						value={mode}
						disabled={running}
						onChange={(e) => setMode(e.target.value as ConnectGeneratorMode)}
					>
						{MODES.map((m) => (
							<option key={m.value} value={m.value}>
								{t(m.labelKey)}
							</option>
						))}
					</select>
				</div>
				<div className={styles.field}>
					<label htmlFor="nt-gen-model">{t("model")}</label>
					<select
						id="nt-gen-model"
						value={selectedModelId}
						disabled={running || models.length === 0}
						onChange={(e) => setSelectedModelId(e.target.value)}
					>
						{models.length === 0 ? (
							<option value="">{t("noModels")}</option>
						) : (
							models.map((m) => (
								<option key={m.id} value={m.id}>
									{m.name} ({m.provider})
								</option>
							))
						)}
					</select>
				</div>
				<div className={styles.field}>
					<label htmlFor="nt-gen-prompt">{t("prompt")}</label>
					<textarea
						id="nt-gen-prompt"
						value={prompt}
						readOnly={running}
						placeholder={t("promptPlaceholder")}
						onChange={(e) => setPrompt(e.target.value)}
					/>
				</div>
				{referenceMediaIds.length > 0 && (
					<p className={styles.muted}>
						{t("references")}: {referenceMediaIds.length}
					</p>
				)}
				<p className={styles.muted}>
					{t("estimate")}:{" "}
					{estimate?.estimatedUsd !== null && estimate?.estimatedUsd !== undefined
						? `$${estimate.estimatedUsd.toFixed(4)}`
						: "—"}
					{budgetRemaining !== null && budgetRemaining !== undefined
						? ` · $${budgetRemaining.toFixed(2)} ${t("budgetRemaining")}`
						: ""}
				</p>
				{running && selectedModel && (
					<output className={styles.muted}>
						Generating… · {selectedModel.provider}/{selectedModel.id} · {elapsedSec}s
					</output>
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
							disabled={running || !selectedModel}
							onClick={() => void handleRun(true)}
						>
							{t("propose")}
						</Button>
					)}
					<Button type="submit" hierarchy="primary" pending={running} disabled={!selectedModel}>
						{t("run")}
					</Button>
				</div>
			</form>
		</SheetFrame>
	);
}
