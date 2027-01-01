import { IconButton } from "@earendil-works/elanor-react";
import { useMessages, VisibilityIcon, VisibilityOffIcon } from "@earendil-works/pi-roam/v1/web";
import { type DragEvent, type PointerEvent, useEffect, useRef, useState } from "react";
import type { Clip, Edit, Sequence, Track } from "../contract.ts";
import { messages } from "../messages.ts";
import { type DragMode, dragClip, timecode } from "../sequence/time.ts";
import styles from "./timeline.module.css";

interface TracksProps {
	readonly sequence: Sequence;
	readonly selected?: string;
	readonly time: number;
	readonly span: number;
	readonly zoom: number;
	readonly editable: boolean;
	readonly busy: boolean;
	select(id: string | undefined, at: number): void;
	inspect(clip: Clip): void;
	rename(track: Track): void;
	commit(revision: number, edit: Edit, startMs?: number): void;
	drop(file: File, time: number, trackId: string): void;
}

interface Drag {
	readonly pointer: number;
	readonly sequence: Sequence;
	readonly clip: Clip;
	readonly mode: DragMode;
	readonly x: number;
	readonly msPerPixel: number;
	readonly edit?: ReturnType<typeof dragClip>;
}

function at(element: Element, x: number, span: number): number {
	const bounds = element.getBoundingClientRect();
	const ratio = bounds.width ? (x - bounds.left) / bounds.width : 0;
	return Math.max(0, Math.min(span, Math.round(ratio * span)));
}

function Segment({ clip, props }: { clip: Clip; props: TracksProps }) {
	const [drag, setDrag] = useState<Drag>();
	const { selected, span, editable, busy, sequence } = props;
	const current = drag?.edit ?? clip;
	const label = clip.body.kind === "text" ? clip.body.text : clip.body.name;
	const begin = (event: PointerEvent<HTMLButtonElement>) => {
		const lane = event.currentTarget.parentElement;
		if (event.button !== 0 || !lane || drag) {
			return;
		}
		const target = event.target;
		const edge = target instanceof HTMLElement ? target.dataset.edge : undefined;
		const mode = edge === "start" || edge === "end" ? edge : "move";
		const time = Math.max(clip.startMs, Math.min(clip.startMs + clip.durationMs - 1, at(lane, event.clientX, span)));
		props.select(clip.id, time);
		if (!editable || busy) {
			return;
		}
		event.currentTarget.setPointerCapture?.(event.pointerId);
		setDrag({
			sequence,
			clip,
			mode,
			pointer: event.pointerId,
			x: event.clientX,
			msPerPixel: span / lane.getBoundingClientRect().width,
		});
	};
	const move = (event: PointerEvent<HTMLButtonElement>) => {
		if (!drag || drag.pointer !== event.pointerId) {
			return;
		}
		const delta = event.clientX - drag.x;
		if (Math.abs(delta) < 3 && !drag.edit) {
			return;
		}
		const ms = Math.round((delta * drag.msPerPixel) / 10) * 10;
		setDrag({ ...drag, edit: dragClip(drag.sequence, drag.clip, drag.mode, ms) });
	};
	const end = (event: PointerEvent<HTMLButtonElement>) => {
		if (event.pointerId !== drag?.pointer) {
			return;
		}
		setDrag(undefined);
		const edit = drag.edit;
		if (edit && (edit.startMs !== drag.clip.startMs || edit.durationMs !== drag.clip.durationMs)) {
			props.commit(drag.sequence.revision, edit, edit.startMs);
		}
	};
	return (
		<button
			type="button"
			className={styles.clip}
			style={{ left: `${(current.startMs / span) * 100}%`, width: `${(current.durationMs / span) * 100}%` }}
			aria-label={label}
			title={`${label} · ${timecode(current.startMs)} – ${timecode(current.startMs + current.durationMs)}`}
			aria-pressed={selected === clip.id}
			data-clip={clip.id}
			data-kind={clip.body.kind}
			data-start={current.startMs}
			data-duration={current.durationMs}
			data-drag={drag?.mode}
			onPointerDown={begin}
			onPointerMove={move}
			onPointerUp={end}
			onLostPointerCapture={(e) => {
				if (drag?.pointer === e.pointerId) {
					setDrag(undefined);
				}
			}}
			onPointerCancel={() => setDrag(undefined)}
			onClick={(event) => {
				if (event.detail === 0) {
					props.select(clip.id, clip.startMs);
				}
			}}
			onDoubleClick={() => props.inspect(clip)}
			onKeyDown={(event) => {
				if (event.key === "Escape" && drag) {
					event.stopPropagation();
					setDrag(undefined);
				}
			}}
		>
			{editable && <span data-edge="start" />}
			<span className={styles.clipLabel}>{label}</span>
			<span className={styles.clipLength} aria-hidden="true">
				{(current.durationMs / 1000).toFixed(2)}s
			</span>
			{editable && <span data-edge="end" />}
		</button>
	);
}

const INTERVALS = [
	50, 100, 200, 500, 1000, 2000, 5000, 10_000, 15_000, 30_000, 60_000, 120_000, 300_000, 600_000, 900_000, 1_800_000,
];

export function Tracks(props: TracksProps) {
	const { t } = useMessages(messages);
	const { sequence, span, time, zoom, busy, editable } = props;
	const scroll = useRef<HTMLDivElement>(null);
	const ruler = useRef<HTMLDivElement>(null);
	const [width, setWidth] = useState(0);
	useEffect(() => {
		const node = ruler.current;
		if (!node || typeof ResizeObserver === "undefined") {
			return;
		}
		const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
		observer.observe(node);
		return () => observer.disconnect();
	}, []);
	const playhead = time / span;
	useEffect(() => {
		const area = scroll.current;
		if (area && width) {
			const position = width * playhead;
			const viewport = area.clientWidth - (area.scrollWidth - width);
			if (position < area.scrollLeft || position > area.scrollLeft + viewport) {
				area.scrollLeft = Math.max(0, position - viewport / 3);
			}
		}
	}, [playhead, width]);
	const interval = width ? (INTERVALS.find((ms) => (ms * width) / span >= 64) ?? span) : span;
	const ticks = Array.from({ length: Math.ceil(span / interval) }, (_, i) => i * interval);
	const percent = `${(interval * 100) / span}%`;
	const drop = (event: DragEvent<HTMLFieldSetElement>, track: Track) => {
		const file = event.dataTransfer.files[0];
		if (!file) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		props.drop(file, at(event.currentTarget, event.clientX, span), track.id);
	};
	return (
		<div className={styles.scroll} ref={scroll} data-timeline-scroll="">
			<div
				className={styles.rows}
				style={{ width: `calc(var(--track-width) + (100% - var(--track-width)) * ${zoom})` }}
			>
				<div className={styles.ruler}>
					<div className={styles.corner}>{t("tracks")}</div>
					<div ref={ruler} className={styles.scale} style={{ backgroundSize: `${percent} 100%` }}>
						{ticks.map((tick) => (
							<span aria-hidden="true" key={tick} style={{ left: `${(tick * 100) / span}%` }}>
								{timecode(tick).slice(0, interval < 1000 ? 8 : 5)}
							</span>
						))}
						<input
							type="range"
							min={0}
							max={span}
							step={1}
							value={time}
							aria-label={t("seek")}
							aria-valuetext={timecode(time)}
							onChange={(event) => props.select(props.selected, event.currentTarget.valueAsNumber)}
						/>
						<div className={styles.head} style={{ left: `${playhead * 100}%` }} />
					</div>
				</div>
				{sequence.tracks.map((track) => {
					const name = track.name || t(track.type);
					const voice = track.type === "audio";
					const toggle = t(voice ? (track.visible ? "mute" : "unmute") : track.visible ? "hide" : "show");
					return (
						<div className={styles.row} data-track={track.id} data-type={track.type} key={track.id}>
							<div className={styles.track}>
								{editable ? (
									<>
										<button
											type="button"
											className={styles.trackName}
											aria-label={`${t("editTrack")} · ${name}`}
											title={name}
											onClick={() => props.rename(track)}
											disabled={busy}
										>
											{name}
										</button>
										<IconButton
											aria-label={`${toggle} · ${name}`}
											title={toggle}
											hierarchy="tertiary"
											density="compact"
											disabled={busy}
											onClick={() =>
												props.commit(sequence.revision, {
													op: "updateTrack",
													id: track.id,
													visible: !track.visible,
												})
											}
										>
											{track.visible ? <VisibilityIcon /> : <VisibilityOffIcon />}
										</IconButton>
									</>
								) : (
									<span className={styles.trackName} title={name}>
										{name}
									</span>
								)}
							</div>
							<fieldset
								aria-label={name}
								className={styles.lane}
								data-muted={!track.visible}
								style={{ backgroundSize: `${percent} 100%` }}
								onDrop={(event) => drop(event, track)}
							>
								{sequence.clips
									.filter((clip) => clip.trackId === track.id)
									.map((clip) => (
										<Segment key={clip.id} clip={clip} props={props} />
									))}
								<span className={styles.cursor} style={{ left: `${playhead * 100}%` }} />
							</fieldset>
						</div>
					);
				})}
			</div>
		</div>
	);
}
