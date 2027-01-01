import { Button, IconButton } from "@earendil-works/elanor-react";
import {
	AddIcon,
	CloseIcon,
	DeleteIcon,
	DownloadIcon,
	EditIcon,
	ErrorLine,
	OpenInFullIcon,
	RedoIcon,
	TitleIcon,
	UndoIcon,
	UploadFileIcon,
	useMessages,
} from "@earendil-works/pi-roam/v1/web";
import { DEFAULT_TEXT_CLIP_DURATION_MS } from "@nodetool-ai/timeline-core/defaults";
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import { type Clip, type Edit, MAX_MS, MAX_TRACKS, MIN_CLIP_MS } from "../contract.ts";
import { messages } from "../messages.ts";
import { clipEnd, durationOf } from "../sequence/edit.ts";
import type { TimelinePort } from "../sequence/ports.ts";
import { dragClip, freeStart, timecode } from "../sequence/time.ts";
import { ACCEPT, prepareFile } from "./media.ts";
import { Preview } from "./Preview.tsx";
import { ClipSheet, type Draft, ExportSheet, GenerateSheet, TrackSheet } from "./Sheets.tsx";
import { Tracks } from "./Tracks.tsx";
import styles from "./timeline.module.css";
import { usePlayback } from "./usePlayback.ts";

const paths = {
	play: "M7 4 20 12 7 20Z",
	pause: "M8 5v14m8-14v14",
	start: "M5 5v14M19 5 8 12l11 7z",
	split: "M4 5h4v14H4zm12 0h4v14h-4zM12 2v20",
	duplicate: "M9 9h11v11H9zM15 6V4H4v11h2",
	plus: "M5 12h14M12 5v14",
	minus: "M5 12h14",
};

function Glyph({ icon }: { icon: keyof typeof paths }) {
	return (
		<svg
			width="20"
			height="20"
			viewBox="0 0 24 24"
			fill={icon === "play" ? "currentColor" : "none"}
			aria-hidden="true"
			stroke="currentColor"
			strokeWidth="2"
			strokeLinejoin="round"
			strokeLinecap="round"
		>
			<path d={paths[icon]} />
		</svg>
	);
}

interface ActionProps {
	readonly children: ReactNode;
	readonly label: string;
	readonly disabled?: boolean;
	readonly hint?: string;
	run(): void;
}

function Action({ label, hint, children, disabled, run }: ActionProps) {
	return (
		<IconButton
			title={hint || label}
			aria-label={label}
			density="compact"
			hierarchy="tertiary"
			disabled={disabled}
			onClick={run}
		>
			{children}
		</IconButton>
	);
}

export function Timeline({ port }: { port: TimelinePort }) {
	const { t } = useMessages(messages);
	const { edit, sequence } = port;
	const { clips, tracks, revision } = sequence;
	const [draft, setDraft] = useState<Draft>();
	const [id, setId] = useState<string>();
	const [zoom, setZoom] = useState(1);
	const [preparing, setPreparing] = useState(false);
	const [notice, setNotice] = useState("");
	const input = useRef<HTMLInputElement>(null);
	const pending = useRef<AbortController | undefined>(undefined);
	useEffect(() => () => pending.current?.abort(), []);
	const busy = port.busy || preparing;
	const selected = clips.find((clip) => clip.id === id);
	const duration = durationOf(sequence);
	const player = usePlayback(duration);
	const span = Math.min(MAX_MS, Math.max(10_000, Math.ceil((duration + 1000) / 1000) * 1000));
	const time = Math.min(player.time, span);
	const canSplit = selected && time >= selected.startMs + MIN_CLIP_MS && time <= clipEnd(selected) - MIN_CLIP_MS;
	const clear = () => {
		setNotice("");
		port.dismiss();
	};
	const select = (id: string | undefined, at: number) => {
		player.seek(at);
		setId(id);
	};
	const apply = async (version: number, change: Edit, selection?: { id: string; startMs: number }) => {
		if (!edit || busy) {
			return;
		}
		player.pause();
		clear();
		if (await edit.apply(version, [change])) {
			if (selection) {
				select(selection.id, selection.startMs);
			}
			setDraft(undefined);
		}
	};
	const history = (direction: "undo" | "redo") => {
		if (!edit || busy || !(direction === "undo" ? port.canUndo : port.canRedo)) {
			return;
		}
		clear();
		player.pause();
		void edit.step(direction);
	};
	const show = (next: Draft) => {
		clear();
		player.pause();
		setDraft(next);
	};
	const inspect = (clip: Clip) => {
		if (edit && !busy) {
			show({ kind: "clip", revision, initial: clip, adding: false });
		}
	};
	const addText = () => {
		const track = tracks.find((track) => track.visible && track.type === "overlay");
		if (!track) {
			setNotice(t("allHidden"));
			return;
		}
		const durationMs = DEFAULT_TEXT_CLIP_DURATION_MS;
		const startMs = freeStart(sequence, track.id, time, durationMs);
		const initial: Clip = {
			id: port.id(),
			startMs,
			durationMs,
			trackId: track.id,
			body: { kind: "text", text: "", position: "center" },
		};
		show({ kind: "clip", initial, revision, adding: true });
	};
	const duplicate = () => {
		if (!selected) {
			return;
		}
		const id = port.id();
		const startMs = freeStart(sequence, selected.trackId, clipEnd(selected), selected.durationMs);
		void apply(revision, { op: "duplicate", id: selected.id, copyId: id, startMs }, { id, startMs });
	};
	const split = () => {
		if (selected && canSplit) {
			const rightId = port.id();
			void apply(revision, { op: "split", id: selected.id, rightId, atMs: time }, { id: rightId, startMs: time });
		}
	};
	const remove = () => {
		if (selected) {
			void apply(revision, { op: "delete", id: selected.id });
		}
	};
	const importFile = async (file: File, at = time, trackId?: string) => {
		if (!edit || busy || draft || pending.current) {
			return;
		}
		player.pause();
		clear();
		setPreparing(true);
		const controller = new AbortController();
		pending.current = controller;
		const connectOnline = !!port.connect?.status.online;
		try {
			const result = await prepareFile(file, sequence, at, trackId, port.id(), controller.signal, connectOnline);
			controller.signal.throwIfAborted();
			if ("error" in result) {
				setNotice(t(result.error));
			} else if ("remote" in result && port.connect) {
				if (await port.connect.importNodeToolMedia(result.remote)) {
					select(result.remote.id, result.remote.startMs);
				}
			} else if ("file" in result && (await edit.importMedia(result.file))) {
				select(result.file.id, result.file.startMs);
			}
		} catch {
			if (!controller.signal.aborted) {
				setNotice(t("badFile"));
			}
		} finally {
			pending.current = undefined;
			setPreparing(false);
		}
	};

	const key = (event: KeyboardEvent<HTMLElement>) => {
		if (
			draft ||
			event.nativeEvent.isComposing ||
			!(event.target instanceof Element) ||
			!event.currentTarget.contains(event.target) ||
			event.target.closest("input,textarea,[contenteditable=true]")
		) {
			return;
		}
		const command = event.metaKey || event.ctrlKey;
		const onClip = !!event.target.closest("[data-clip]");
		if (command && event.key.toLowerCase() === "z" && edit) {
			history(event.shiftKey ? "redo" : "undo");
		} else if (command || event.altKey) {
			return;
		} else if (event.key === "Escape") {
			setId(undefined);
			clear();
		} else if (event.key === " " && (onClip || !event.target.closest("button"))) {
			player.toggle();
		} else if (onClip && selected && edit && !busy) {
			if (event.key === "Enter") {
				inspect(selected);
			} else if (event.key === "Delete" || event.key === "Backspace") {
				remove();
			} else if (event.key.toLowerCase() === "s") {
				split();
			} else if (event.key === "ArrowRight" || event.key === "ArrowLeft") {
				const delta = (event.shiftKey ? 1000 : 100) * (event.key === "ArrowRight" ? 1 : -1);
				const change = dragClip(sequence, selected, "move", delta);
				void apply(revision, change, change);
			} else {
				return;
			}
		} else {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
	};

	const message = notice || port.error;
	const error = message && (
		<div className={styles.error} role="alert">
			<ErrorLine text={message} />
			<Action label={t("dismiss")} run={clear}>
				<CloseIcon />
			</Action>
		</div>
	);
	const sheet = {
		port,
		error,
		close: () => {
			if (!busy) {
				setDraft(undefined);
				clear();
			}
		},
		save: (change: Edit, selection?: { id: string; startMs: number }) => {
			void apply(revision, change, selection);
		},
	};
	const choose = () => input.current?.click();
	return (
		<section
			className={styles.root}
			data-timeline=""
			data-revision={revision}
			aria-busy={busy}
			aria-label={t("kindTitle")}
			onKeyDown={key}
			onDragOver={(event) => {
				if (event.dataTransfer.types.includes("Files")) {
					event.preventDefault();
					event.dataTransfer.dropEffect = edit && !busy ? "copy" : "none";
				}
			}}
			onDrop={(event) => {
				event.preventDefault();
				const file = event.dataTransfer.files[0];
				if (file) {
					void importFile(file);
				}
			}}
		>
			<div className={styles.workspace}>
				<fieldset className={styles.toolbar} aria-label={t("tools")}>
					{edit ? (
						<>
							<input
								type="file"
								ref={input}
								hidden
								accept={ACCEPT}
								aria-label={t("importMedia")}
								onChange={(event) => {
									const file = event.currentTarget.files?.[0];
									if (file) {
										void importFile(file);
									}
									event.currentTarget.value = "";
								}}
							/>
							<Button
								hierarchy="primary"
								density="compact"
								aria-label={t("importMedia")}
								title={t("importMedia")}
								onClick={choose}
								disabled={busy}
							>
								<UploadFileIcon />
								<span className={styles.label}>{t("importMedia")}</span>
							</Button>
							<Button
								density="compact"
								hierarchy="tertiary"
								aria-label={t("addText")}
								title={t("addText")}
								onClick={addText}
								disabled={busy}
							>
								<TitleIcon />
								<span>{t("addText")}</span>
							</Button>
							<Button
								density="compact"
								hierarchy="tertiary"
								aria-label={t("addTrack")}
								title={t("addTrack")}
								onClick={() => show({ kind: "track", revision })}
								disabled={busy || tracks.length >= MAX_TRACKS}
							>
								<AddIcon />
								<span className={styles.label}>{t("addTrack")}</span>
							</Button>
							{port.connect && (
								<Button
									density="compact"
									hierarchy="tertiary"
									aria-label={t("generate")}
									title={port.connect.status.online ? t("generate") : t("generateOffline")}
									onClick={() => show({ kind: "generate", atMs: time })}
									disabled={busy || !port.connect.status.online}
								>
									<span>{t("generate")}</span>
								</Button>
							)}
							<span className={styles.rule} />
							<Action label={t("undo")} run={() => history("undo")} disabled={busy || !port.canUndo}>
								<UndoIcon />
							</Action>
							<Action label={t("redo")} run={() => history("redo")} disabled={busy || !port.canRedo}>
								<RedoIcon />
							</Action>
						</>
					) : (
						<span>{t("readOnly")}</span>
					)}
					<output className={styles.status}>{busy && t("saving")}</output>
					<Button
						density="compact"
						hierarchy="secondary"
						aria-label={t("export")}
						title={t("export")}
						disabled={busy || clips.length === 0}
						onClick={() => show({ kind: "export" })}
					>
						<DownloadIcon />
						<span className={styles.label}>{t("export")}</span>
					</Button>
				</fieldset>
				{!draft && error}
				<Preview
					cut={sequence}
					time={time === duration ? Math.max(time - 1, 0) : time}
					playing={player.playing}
					readMedia={port.readMedia}
					resolveMediaUrl={port.resolveMediaUrl}
					empty={
						<div className={styles.empty}>
							{edit ? (
								<>
									<strong>{t("emptyTitle")}</strong>
									<span>{t("mediaHelp")}</span>
									<Button onClick={choose} hierarchy="secondary" disabled={busy}>
										<UploadFileIcon />
										{t("importMedia")}
									</Button>
								</>
							) : (
								t("emptyRead")
							)}
						</div>
					}
				/>
				<div className={styles.transport}>
					<div className={styles.controls}>
						<Action label={t("restart")} run={() => player.seek(0)}>
							<Glyph icon="start" />
						</Action>
						<Action label={t(player.playing ? "pause" : "play")} run={player.toggle} disabled={!duration}>
							<Glyph icon={player.playing ? "pause" : "play"} />
						</Action>
						<span className={styles.time} data-time={time}>
							{timecode(time)} <span>/ {timecode(duration)}</span>
						</span>
					</div>
					{edit && (
						<div className={styles.controls}>
							<Action label={t("edit")} disabled={busy || !selected} run={() => selected && inspect(selected)}>
								<EditIcon />
							</Action>
							<Action
								label={t("split")}
								hint={canSplit ? "" : t("splitHint")}
								disabled={busy || !canSplit}
								run={split}
							>
								<Glyph icon="split" />
							</Action>
							<Action label={t("duplicate")} disabled={busy || !selected} run={duplicate}>
								<Glyph icon="duplicate" />
							</Action>
							<Action label={t("remove")} disabled={busy || !selected} run={remove}>
								<DeleteIcon />
							</Action>
						</div>
					)}
					<div className={styles.controls}>
						<Action label={t("zoomOut")} disabled={zoom === 1} run={() => setZoom(zoom / 2)}>
							<Glyph icon="minus" />
						</Action>
						<Action label={t("fit")} run={() => setZoom(1)}>
							<OpenInFullIcon />
						</Action>
						<Action label={t("zoomIn")} disabled={zoom === 64} run={() => setZoom(zoom * 2)}>
							<Glyph icon="plus" />
						</Action>
					</div>
				</div>
				<Tracks
					sequence={sequence}
					selected={selected?.id}
					time={time}
					span={span}
					zoom={zoom}
					editable={!!edit}
					busy={busy}
					select={select}
					inspect={inspect}
					rename={(initial) => show({ kind: "track", revision, initial })}
					commit={(expected, change, at) => {
						void apply(expected, change, at === undefined ? undefined : { id: change.id, startMs: at });
					}}
					drop={(file, at, trackId) => {
						void importFile(file, at, trackId);
					}}
				/>
			</div>
			{draft?.kind === "export" && <ExportSheet {...sheet} />}
			{draft?.kind === "clip" && <ClipSheet {...sheet} draft={draft} />}
			{draft?.kind === "track" && <TrackSheet {...sheet} draft={draft} />}
			{draft?.kind === "generate" && (
				<GenerateSheet
					{...sheet}
					draft={draft}
					onInserted={(selection) => select(selection.id, selection.startMs)}
				/>
			)}
		</section>
	);
}
