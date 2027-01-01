import { Button, Input } from "@earendil-works/elanor-react";
import { SheetFrame, useMessages } from "@earendil-works/pi-roam/v1/web";
import type {
	ConnectCostEstimate,
	ConnectGeneratorMode,
	ConnectModelInfo,
} from "@nodetool-ai/pi-roam-shared/connect.ts";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { type Clip, type Edit, MAX_MS, MAX_NAME, MAX_TEXT, MIN_CLIP_MS, type Track } from "../contract.ts";
import { messages } from "../messages.ts";
import { trackType } from "../sequence/edit.ts";
import { asTimeline, subtitles } from "../sequence/export.ts";
import type { TimelinePort } from "../sequence/ports.ts";
import { freeStart } from "../sequence/time.ts";
import styles from "./timeline.module.css";

export type Draft =
	| { kind: "clip"; revision: number; initial: Clip; adding: boolean }
	| { kind: "track"; revision: number; initial?: Track }
	| { kind: "generate"; atMs: number }
	| { kind: "export" };

interface EditorProps {
	readonly port: TimelinePort;
	readonly error: ReactNode;
	close(): void;
	save(edit: Edit, selection?: { id: string; startMs: number }): void;
}

function seconds(value: string): number {
	return /^\d+(?:[.,]\d{1,3})?$/.test(value) ? Math.round(Number(value.replace(",", ".")) * 1000) : Number.NaN;
}

export function ClipSheet({
	draft,
	port,
	close,
	save,
	error,
}: EditorProps & { draft: Extract<Draft, { kind: "clip" }> }) {
	const { t } = useMessages(messages);
	const { initial, adding } = draft;
	const field = useId();
	const { body } = initial;
	const timed = body.kind === "video" || body.kind === "audio";
	const [label, setLabel] = useState(body.kind === "text" ? body.text : body.name);
	const [position, setPosition] = useState(body.kind === "text" ? body.position : "center");
	const [start, setStart] = useState(String(initial.startMs / 1000));
	const [duration, setDuration] = useState(String(initial.durationMs / 1000));
	const [offset, setOffset] = useState(String(timed ? body.inPointMs / 1000 : 0));
	const [trackId, setTrack] = useState(initial.trackId);
	const text = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		text.current?.focus();
		text.current?.select();
	}, []);
	const stale = draft.revision !== port.sequence.revision;
	const tracks = port.sequence.tracks.filter(({ type }) => type === trackType(body.kind));
	const startMs = seconds(start);
	const durationMs = seconds(duration);
	const inPointMs = seconds(offset);
	const invalid = !(startMs >= 0 && durationMs >= MIN_CLIP_MS && startMs + durationMs <= MAX_MS)
		? "invalid"
		: timed && !(inPointMs >= 0 && inPointMs + durationMs <= body.sourceDurationMs)
			? "sourceRange"
			: undefined;
	const allowed = !port.busy && !invalid && !!label.trim() && (!stale || body.kind === "text");
	const submit = () => {
		if (!allowed) {
			return;
		}
		if (body.kind === "text" && (adding || stale)) {
			const id = stale ? port.id() : initial.id;
			const lane = tracks.find(({ id }) => id === trackId) ?? tracks[0];
			const at = stale ? freeStart(port.sequence, lane.id, startMs, durationMs) : startMs;
			save(
				{ op: "addText", id, trackId: lane.id, startMs: at, durationMs, text: label, position },
				{ id, startMs: at },
			);
			return;
		}
		const content = body.kind === "text" ? { text: label, position } : { name: label, ...(timed && { inPointMs }) };
		save({ op: "update", id: initial.id, trackId, startMs, durationMs, ...content }, { id: initial.id, startMs });
	};
	return (
		<SheetFrame title={t(adding ? "addText" : "edit")} onClose={close}>
			<form
				className={styles.sheet}
				data-clip-editor=""
				onKeyDown={(e) => {
					if (!e.nativeEvent.isComposing && e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						submit();
					}
				}}
				onSubmit={(e) => {
					e.preventDefault();
					submit();
				}}
			>
				{body.kind === "text" ? (
					<>
						<label>
							{t("text")}
							<textarea
								ref={text}
								readOnly={port.busy}
								maxLength={MAX_TEXT}
								value={label}
								onChange={(e) => setLabel(e.currentTarget.value)}
							/>
						</label>
						<fieldset className={styles.choices} disabled={port.busy}>
							<legend>{t("position")}</legend>
							{(["top", "center", "bottom"] as const).map((value) => (
								<Button
									key={value}
									type="button"
									density="compact"
									aria-pressed={position === value}
									hierarchy={position === value ? "secondary" : "tertiary"}
									onClick={() => setPosition(value)}
								>
									{t(value)}
								</Button>
							))}
						</fieldset>
					</>
				) : (
					<label htmlFor={field}>
						{t("clipName")}
						<Input
							id={field}
							value={label}
							maxLength={MAX_NAME}
							readOnly={port.busy}
							onChange={(e) => setLabel(e.currentTarget.value)}
						/>
					</label>
				)}
				<div className={styles.timing}>
					<label htmlFor={`${field}-start`}>
						{t("start")}
						<Input
							id={`${field}-start`}
							inputMode="decimal"
							readOnly={port.busy}
							value={start}
							onChange={(e) => setStart(e.currentTarget.value)}
						/>
					</label>
					<label htmlFor={`${field}-duration`}>
						{t("duration")}
						<Input
							id={`${field}-duration`}
							inputMode="decimal"
							readOnly={port.busy}
							value={duration}
							onChange={(e) => setDuration(e.currentTarget.value)}
						/>
					</label>
					{timed && (
						<label htmlFor={`${field}-in`}>
							{t("inPoint")}
							<Input
								id={`${field}-in`}
								inputMode="decimal"
								readOnly={port.busy}
								value={offset}
								onChange={(e) => setOffset(e.currentTarget.value)}
							/>
						</label>
					)}
				</div>
				{tracks.length > 1 && (
					<fieldset className={styles.choices} disabled={port.busy}>
						<legend>{t("track")}</legend>
						{tracks.map(({ id, name, type }) => (
							<Button
								key={id}
								type="button"
								density="compact"
								aria-pressed={id === trackId}
								hierarchy={id === trackId ? "secondary" : "tertiary"}
								onClick={() => setTrack(id)}
							>
								{name || t(type)}
							</Button>
						))}
					</fieldset>
				)}
				{invalid && <span role="alert">{t(invalid)}</span>}
				{stale && <span role="alert">{t("changed")}</span>}
				{error}
				<div className={styles.actions}>
					<Button type="button" hierarchy="tertiary" disabled={port.busy} onClick={close}>
						{t("cancel")}
					</Button>
					<Button type="submit" hierarchy="primary" disabled={!allowed} pending={port.busy}>
						{t(stale && body.kind === "text" ? "saveCopy" : "save")}
					</Button>
				</div>
			</form>
		</SheetFrame>
	);
}

export function TrackSheet({
	draft,
	port,
	close,
	save,
	error,
}: EditorProps & { draft: Extract<Draft, { kind: "track" }> }) {
	const { t } = useMessages(messages);
	const { initial } = draft;
	const field = useId();
	const { tracks, clips } = port.sequence;
	const [name, setName] = useState(initial ? initial.name || t(initial.type) : "");
	const [type, setType] = useState<Track["type"]>(initial?.type ?? "video");
	const stale = draft.revision !== port.sequence.revision;
	const sameType = tracks.filter((track) => track.type === type).length;
	const inUse = clips.some((clip) => clip.trackId === initial?.id);
	const fallback = `${t(type)} ${sameType + 1}`;
	const allowed = !port.busy && !stale && (!initial || !!name.trim());
	return (
		<SheetFrame title={t(initial ? "editTrack" : "addTrack")} onClose={close}>
			<form
				className={styles.sheet}
				data-track-editor=""
				onSubmit={(event) => {
					event.preventDefault();
					if (allowed) {
						save(
							initial
								? { op: "updateTrack", id: initial.id, name: name.trim() }
								: { op: "addTrack", id: port.id(), name: name.trim() || fallback, type },
						);
					}
				}}
			>
				{!initial && (
					<fieldset className={styles.choices} disabled={port.busy}>
						<legend>{t("trackType")}</legend>
						{(["overlay", "video", "audio"] as const).map((value) => (
							<Button
								key={value}
								type="button"
								density="compact"
								aria-pressed={type === value}
								hierarchy={type === value ? "secondary" : "tertiary"}
								onClick={() => setType(value)}
							>
								{t(value)}
							</Button>
						))}
					</fieldset>
				)}
				<label htmlFor={field}>
					{t("trackName")}
					<Input
						id={field}
						maxLength={MAX_NAME}
						placeholder={fallback}
						readOnly={port.busy}
						value={name}
						onChange={(event) => setName(event.currentTarget.value)}
					/>
				</label>
				{stale && <span role="alert">{t("changed")}</span>}
				{initial && sameType > 1 && inUse && <span>{t("trackInUse")}</span>}
				{error}
				<div className={styles.actions}>
					{initial && sameType > 1 && !inUse && (
						<Button
							type="button"
							hierarchy="tertiary"
							semantic="negative"
							disabled={!allowed}
							onClick={() => save({ op: "deleteTrack", id: initial.id })}
						>
							{t("removeTrack")}
						</Button>
					)}
					<Button type="button" hierarchy="tertiary" disabled={port.busy} onClick={close}>
						{t("cancel")}
					</Button>
					<Button type="submit" hierarchy="primary" disabled={!allowed} pending={port.busy}>
						{t("save")}
					</Button>
				</div>
			</form>
		</SheetFrame>
	);
}

export function ExportSheet({ port, close }: Pick<EditorProps, "port" | "close">) {
	const { t } = useMessages(messages);
	const [download, setDownload] = useState("");
	const [sending, setSending] = useState(false);
	const [sentInfo, setSentInfo] = useState("");
	const [sendError, setSendError] = useState("");
	const { name, sequence, connect } = port;
	const online = !!connect?.status.online;
	const hasText = sequence.clips.some(
		({ body, trackId }) =>
			body.kind === "text" && sequence.tracks.some(({ id, visible }) => visible && id === trackId),
	);
	const save = (format: "json" | "srt" | "vtt") => {
		const link = document.createElement("a");
		const text =
			format === "json" ? JSON.stringify(asTimeline(sequence, name), null, 2) : subtitles(sequence, format);
		const type = format === "json" ? "application/json" : "text/plain;charset=utf-8";
		const url = URL.createObjectURL(new Blob([text], { type }));
		link.download = `${name.replace(/[^\p{L}\p{N}._ -]/gu, "_")}.${format}`;
		link.href = url;
		try {
			link.click();
		} finally {
			setTimeout(() => URL.revokeObjectURL(url), 30_000);
		}
		setDownload(link.download);
	};
	const sendToNodeTool = async () => {
		if (!connect || !online || sending) {
			return;
		}
		setSending(true);
		setSendError("");
		setSentInfo("");
		try {
			const res = await connect.sendToNodeTool(name);
			if (res) {
				setSentInfo(`${t("sentToNodeTool")} · ${res.mediaId}`);
			} else {
				setSendError(t("connectOffline"));
			}
		} catch (err) {
			setSendError(err instanceof Error ? err.message : t("connectOffline"));
		} finally {
			setSending(false);
		}
	};
	return (
		<SheetFrame title={t("export")} onClose={close}>
			<div className={styles.sheet} data-export="">
				<span>{t("exportHelp")}</span>
				{(["json", "srt", "vtt"] as const).map((format) => (
					<Button
						type="button"
						hierarchy="secondary"
						key={format}
						disabled={format !== "json" && !hasText}
						onClick={() => save(format)}
					>
						{t(format)}
					</Button>
				))}
				{download && (
					<output>
						{t("exported")} · {download}
					</output>
				)}
				{connect && (
					<Button
						type="button"
						hierarchy="primary"
						disabled={!online || sending || port.busy}
						pending={sending}
						title={online ? t("sendToNodeTool") : t("sendToNodeToolOffline")}
						onClick={() => void sendToNodeTool()}
					>
						{sending ? t("sendingToNodeTool") : t("sendToNodeTool")}
					</Button>
				)}
				{connect && !online && <span>{t("sendToNodeToolOffline")}</span>}
				{sentInfo && <output>{sentInfo}</output>}
				{sendError && <span role="alert">{sendError}</span>}
			</div>
		</SheetFrame>
	);
}

const GENERATE_MODES: readonly {
	mode: ConnectGeneratorMode;
	label: "modeVideo" | "modeImage" | "modeAudio" | "modeMusic";
	mediaKind: "video" | "image" | "audio";
}[] = [
	{ mode: "video", label: "modeVideo", mediaKind: "video" },
	{ mode: "image", label: "modeImage", mediaKind: "image" },
	{ mode: "audio", label: "modeAudio", mediaKind: "audio" },
	{ mode: "music", label: "modeMusic", mediaKind: "audio" },
];

export function GenerateSheet({
	draft,
	port,
	close,
	error,
	onInserted,
}: Pick<EditorProps, "port" | "close" | "error"> & {
	draft: Extract<Draft, { kind: "generate" }>;
	onInserted(selection: { id: string; startMs: number }): void;
}) {
	const { t } = useMessages(messages);
	const field = useId();
	const connect = port.connect;
	const [mode, setMode] = useState<ConnectGeneratorMode>("video");
	const [models, setModels] = useState<ConnectModelInfo[]>([]);
	const [modelKey, setModelKey] = useState("");
	const [prompt, setPrompt] = useState("");
	const [duration, setDuration] = useState("5");
	const [estimate, setEstimate] = useState<ConnectCostEstimate | null>(null);
	const [submitting, setSubmitting] = useState(false);
	const [elapsedSec, setElapsedSec] = useState(0);
	const [statusText, setStatusText] = useState("");
	const [localError, setLocalError] = useState("");

	useEffect(() => {
		if (!submitting) {
			setElapsedSec(0);
			return;
		}
		const startedAt = Date.now();
		setElapsedSec(0);
		const timer = setInterval(() => {
			setElapsedSec(Math.max(0, Math.floor((Date.now() - startedAt) / 1000)));
		}, 1_000);
		return () => clearInterval(timer);
	}, [submitting]);

	const modeEntry = GENERATE_MODES.find((item) => item.mode === mode) ?? GENERATE_MODES[0];
	const selectedModel = models.find((m) => `${m.provider}:${m.id}` === modelKey) ?? models[0];
	const durationMs = seconds(duration);
	const matchingTrack = port.sequence.tracks.find(
		({ type, visible }) => type === trackType(modeEntry.mediaKind) && visible,
	);

	useEffect(() => {
		if (!connect) {
			return;
		}
		let active = true;
		setModels([]);
		setModelKey("");
		setEstimate(null);
		void connect.listModels(mode).then((list) => {
			if (!active) {
				return;
			}
			setModels(list);
			if (list[0]) {
				setModelKey(`${list[0].provider}:${list[0].id}`);
			}
		});
		return () => {
			active = false;
		};
	}, [connect, mode]);

	useEffect(() => {
		if (!connect || !selectedModel) {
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

	const allowed =
		!!connect?.status.online &&
		!!selectedModel &&
		!!matchingTrack &&
		!!prompt.trim() &&
		durationMs >= MIN_CLIP_MS &&
		!submitting &&
		!port.busy;

	const submit = async () => {
		if (!allowed || !connect || !selectedModel || !matchingTrack) {
			return;
		}
		setSubmitting(true);
		setLocalError("");
		setStatusText(t("generating"));
		try {
			const res = await connect.generateClip({
				mode,
				provider: selectedModel.provider,
				model: selectedModel.id,
				prompt: prompt.trim(),
			});
			if (!res) {
				setLocalError(t("generateFailed"));
				return;
			}
			if (!res.autoApproved && res.requestId) {
				setStatusText(t("proposedRun"));
				return;
			}
			let run = res.run;
			if (run && (run.state === "queued" || run.state === "sent")) {
				for (let attempt = 0; attempt < 30; attempt++) {
					await new Promise((resolve) => setTimeout(resolve, 1000));
					const runs = await connect.listRuns(20);
					const updated = runs.find((item) => item.runId === run?.runId);
					if (updated && updated.state !== "queued" && updated.state !== "sent") {
						run = updated;
						break;
					}
				}
			}
			const assetRef = run?.outputMediaIds[0];
			if (!run || run.state !== "done" || !assetRef) {
				setLocalError(run?.error || t("generateFailed"));
				return;
			}
			const clipId = port.id();
			const startMs = freeStart(port.sequence, matchingTrack.id, draft.atMs, durationMs);
			const ok = await connect.insertGeneratedClip({
				expectedRevision: port.sequence.revision,
				id: clipId,
				trackId: matchingTrack.id,
				startMs,
				durationMs,
				name: prompt.trim().slice(0, MAX_NAME) || selectedModel.name,
				kind: modeEntry.mediaKind,
				assetRef,
				byteLength: 1024,
			});
			if (ok) {
				onInserted({ id: clipId, startMs });
				close();
			}
		} catch (err) {
			setLocalError(err instanceof Error ? err.message : t("generateFailed"));
		} finally {
			setSubmitting(false);
		}
	};

	const budgetRemaining = connect?.status.budgetRemainingUsd;
	return (
		<SheetFrame title={t("generate")} onClose={close}>
			<form
				className={styles.sheet}
				data-generate-sheet=""
				onSubmit={(event) => {
					event.preventDefault();
					void submit();
				}}
			>
				<fieldset className={styles.choices} disabled={submitting}>
					<legend>{t("generateMode")}</legend>
					{GENERATE_MODES.map((entry) => (
						<Button
							key={entry.mode}
							type="button"
							density="compact"
							aria-pressed={mode === entry.mode}
							hierarchy={mode === entry.mode ? "secondary" : "tertiary"}
							onClick={() => setMode(entry.mode)}
						>
							{t(entry.label)}
						</Button>
					))}
				</fieldset>
				<label htmlFor={`${field}-model`}>
					{t("model")}
					{models.length > 0 ? (
						<select
							id={`${field}-model`}
							value={modelKey}
							disabled={submitting}
							onChange={(event) => setModelKey(event.currentTarget.value)}
						>
							{models.map((item) => (
								<option key={`${item.provider}:${item.id}`} value={`${item.provider}:${item.id}`}>
									{item.name} ({item.provider})
								</option>
							))}
						</select>
					) : (
						<span>{t("noModels")}</span>
					)}
				</label>
				<label htmlFor={`${field}-prompt`}>
					{t("prompt")}
					<textarea
						id={`${field}-prompt`}
						readOnly={submitting}
						maxLength={MAX_TEXT}
						value={prompt}
						onChange={(event) => setPrompt(event.currentTarget.value)}
					/>
				</label>
				<label htmlFor={`${field}-duration`}>
					{t("duration")}
					<Input
						id={`${field}-duration`}
						inputMode="decimal"
						readOnly={submitting}
						value={duration}
						onChange={(event) => setDuration(event.currentTarget.value)}
					/>
				</label>
				{estimate && estimate.estimatedUsd !== null && (
					<span>
						{t("costEstimate")}: ${estimate.estimatedUsd.toFixed(2)}
						{budgetRemaining !== null && budgetRemaining !== undefined
							? ` · ${t("budgetRemaining")}: $${budgetRemaining.toFixed(2)}`
							: ""}
					</span>
				)}
				{!matchingTrack && <span role="alert">{t("allHidden")}</span>}
				{submitting && selectedModel ? (
					<output>
						Generating… · {selectedModel.provider}/{selectedModel.id} · {elapsedSec}s
					</output>
				) : (
					statusText && <output>{statusText}</output>
				)}
				{localError && <span role="alert">{localError}</span>}
				{error}
				<div className={styles.actions}>
					<Button type="button" hierarchy="tertiary" disabled={submitting} onClick={close}>
						{t("cancel")}
					</Button>
					<Button type="submit" hierarchy="primary" disabled={!allowed} pending={submitting}>
						{t("runGenerate")}
					</Button>
				</div>
			</form>
		</SheetFrame>
	);
}
