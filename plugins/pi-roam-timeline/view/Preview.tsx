import { Button } from "@earendil-works/elanor-react";
import { useMessages } from "@earendil-works/pi-roam/v1/web";
import { DEFAULT_TEXT_CLIP_COLOR, DEFAULT_TEXT_CLIP_FONT_SIZE_PX } from "@nodetool-ai/timeline-core/defaults";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { Cut, Media } from "../contract.ts";
import { messages } from "../messages.ts";
import { clipEnd } from "../sequence/edit.ts";
import { TITLE_BACKGROUND } from "../sequence/export.ts";
import type { TimelinePort } from "../sequence/ports.ts";
import styles from "./timeline.module.css";

interface PreviewProps {
	readonly cut: Cut;
	readonly time: number;
	readonly playing: boolean;
	readonly readMedia: TimelinePort["readMedia"];
	readonly resolveMediaUrl?: TimelinePort["resolveMediaUrl"];
	readonly empty: ReactNode;
}

/** Cache raw files only for this reader and cut. Each mounted player owns its own object URL. */
function sourcesFor(read: TimelinePort["readMedia"]) {
	const files = new Map<string, Promise<Blob | null>>();
	return {
		read(id: string) {
			const cached = files.get(id);
			if (cached) {
				return cached;
			}
			const pending = read(id);
			files.set(id, pending);
			return pending;
		},
		forget: (id: string) => files.delete(id),
		retain(clips: Cut["clips"]) {
			const live = new Set(clips.flatMap(({ body }) => (body.kind === "text" ? [] : [body.mediaId])));
			for (const id of files.keys()) {
				if (!live.has(id)) {
					files.delete(id);
				}
			}
		},
	};
}

interface SourceProps {
	readonly media: Media;
	readonly time: number;
	readonly playing: boolean;
	readonly sources: ReturnType<typeof sourcesFor>;
	readonly resolveMediaUrl?: TimelinePort["resolveMediaUrl"];
}

function Source({ media, time, playing, sources, resolveMediaUrl }: SourceProps) {
	const { t } = useMessages(messages);
	const { mediaId, storage } = media;
	const [attempt, retry] = useState(0);
	const [url, setUrl] = useState<string>();
	const [failed, setFailed] = useState(false);
	const player = useRef<HTMLMediaElement | null>(null);
	useEffect(() => {
		const controller = new AbortController();
		let objectUrl: string | undefined;
		const load = async () => {
			if (storage === "nodetool" && resolveMediaUrl) {
				const signedUrl = await resolveMediaUrl(mediaId);
				if (controller.signal.aborted) {
					return;
				}
				if (!signedUrl) {
					setFailed(true);
					return;
				}
				setUrl(signedUrl);
				return;
			}
			const file = await sources.read(mediaId);
			if (controller.signal.aborted) {
				return;
			}
			if (!file) {
				setFailed(true);
				return;
			}
			objectUrl = URL.createObjectURL(file);
			setUrl(objectUrl);
		};
		if (attempt) {
			sources.forget(mediaId);
		}
		void load().catch(() => {
			if (!controller.signal.aborted) {
				setFailed(true);
			}
		});
		return () => {
			controller.abort();
			if (objectUrl) {
				URL.revokeObjectURL(objectUrl);
			}
		};
	}, [sources, mediaId, storage, resolveMediaUrl, attempt]);

	const seconds = time / 1000;
	useEffect(() => {
		const element = player.current;
		if (element && (element.paused || Math.abs(element.currentTime - seconds) > 0.12)) {
			element.currentTime = seconds;
		}
	}, [seconds]);
	useEffect(() => {
		const element = player.current;
		if (!element || !url || !playing || failed) {
			return;
		}
		const abort = new AbortController();
		void element.play().catch(() => {
			if (!abort.signal.aborted) {
				setFailed(true);
			}
		});
		return () => {
			abort.abort();
			element.pause();
		};
	}, [url, playing, failed]);

	if (failed) {
		return (
			<div className={styles.mediaMessage} role="alert">
				{t("mediaError")}
				<Button
					density="compact"
					onClick={() => {
						setFailed(false);
						setUrl(undefined);
						retry(attempt + 1);
					}}
				>
					{t("retry")}
				</Button>
			</div>
		);
	}
	if (!url) {
		return <output className={styles.mediaMessage}>{t("loading")}</output>;
	}
	const onError = () => setFailed(true);
	if (media.kind === "image") {
		return <img className={styles.picture} src={url} alt={media.name} onError={onError} />;
	}
	const Player = media.kind;
	return (
		<Player
			ref={(node) => {
				player.current = node;
			}}
			src={url}
			className={media.kind === "video" ? styles.picture : undefined}
			aria-label={media.name}
			playsInline
			preload="auto"
			onError={onError}
			onLoadedMetadata={(event) => {
				event.currentTarget.currentTime = seconds;
			}}
		/>
	);
}

export function Preview({ cut, time, playing, readMedia, resolveMediaUrl, empty }: PreviewProps) {
	const { t } = useMessages(messages);
	const sources = useMemo(() => sourcesFor(readMedia), [readMedia]);
	useEffect(() => sources.retain(cut.clips), [sources, cut.clips]);
	const layers = cut.tracks
		.filter((track) => track.visible)
		.reverse()
		.flatMap((track) => {
			const active = cut.clips.find(
				(clip) => clip.trackId === track.id && clip.startMs <= time && time < clipEnd(clip),
			);
			if (!active) {
				return [];
			}
			const { body } = active;
			if (body.kind === "text") {
				return (
					<div className={styles.title} key={active.id} data-position={body.position}>
						<span
							style={{
								backgroundColor: TITLE_BACKGROUND.color,
								color: DEFAULT_TEXT_CLIP_COLOR,
								fontSize: `${DEFAULT_TEXT_CLIP_FONT_SIZE_PX / 19.2}cqw`,
								padding: `${TITLE_BACKGROUND.paddingPx / 19.2}cqw`,
							}}
						>
							{body.text}
						</span>
					</div>
				);
			}
			return (
				<Source
					key={`${track.id}:${body.mediaId}`}
					media={body}
					playing={playing}
					time={body.inPointMs + time - active.startMs}
					sources={sources}
					resolveMediaUrl={resolveMediaUrl}
				/>
			);
		});
	return (
		<section className={styles.monitor} aria-label={t("preview")} data-preview="">
			{cut.clips.length === 0 ? empty : <div className={styles.screen}>{layers}</div>}
		</section>
	);
}
